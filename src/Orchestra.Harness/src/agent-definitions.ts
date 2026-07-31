import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Spec: spec/openspecs/agent-definitions.md
 * A named { model, systemPrompt } bundle authored as Markdown + YAML frontmatter,
 * discoverable at repo (`.orchestra/agents/`) and user (`~/.orchestra/agents/`) scope.
 */
export interface AgentDefinition {
  id: string;
  name: string;
  model: string;
  description?: string;
  /** When true, body replaces the profile system prompt instead of appending after it. */
  overridePrompt: boolean;
  /** Agent's system prompt text (the Markdown body, frontmatter stripped). */
  systemPrompt: string;
  scope: "repo" | "user";
  sourcePath: string;
  /** Present only when the file declares an `identity:` block. Absent = an ungoverned local definition. */
  identity?: AgentIdentityDeclaration;
}

/**
 * The `identity:` frontmatter block (spec/openspecs/access-control.md — "Agent identities").
 * Declaring it turns an agent definition into a governed principal: capabilities are default-deny,
 * so an identity holds exactly what it lists here and nothing else.
 *
 * The API decides whether a declaration may be honoured — a `team`/`tenant` scope is only accepted
 * from the tenant's central config repo, judged server-side. Parsing it here does not grant it.
 */
export interface AgentIdentityDeclaration {
  scope: "tenant" | "team" | "project";
  role: "admin" | "member" | "viewer";
  capabilities: string[];
  /** Only meaningful for `team` scope. */
  teamId?: string;
  limits?: {
    periodDays?: number;
    limitUsd?: number;
    maxJobsPerDay?: number;
    maxConcurrentJobs?: number;
    maxTokensPerMinute?: number;
  };
}

export interface AgentDefinitionWarning {
  filePath: string;
  message: string;
}

export interface LoadAgentDefinitionsResult {
  definitions: AgentDefinition[];
  warnings: AgentDefinitionWarning[];
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/** A parsed frontmatter value: a scalar, a list, or a nested block. */
type YamlNode = string | string[] | { [key: string]: YamlNode };

function unquote(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

/** Parses an inline flow list — `[a, b, c]` — which is how capabilities are conventionally written. */
function parseFlowList(value: string): string[] {
  const inner = value.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(",")
    .map((entry) => unquote(entry.trim()))
    .filter((entry) => entry.length > 0);
}

/**
 * Indentation-aware parser for the small YAML subset agent definitions use: scalars, one level of
 * nesting (`identity:` and its `limits:`), inline flow lists, and `- ` block lists.
 *
 * Deliberately not a general YAML implementation — pulling in a parser for this shape would be a
 * dependency for four fields. Anything it cannot represent is simply not supported syntax, and the
 * declaration falls back to the documented forms above.
 */
function parseBlock(lines: { indent: number; text: string }[], start: number, indent: number): { node: Record<string, YamlNode>; next: number } {
  const node: Record<string, YamlNode> = {};
  let i = start;

  while (i < lines.length) {
    const line = lines[i];
    if (line.indent < indent) break;

    // A deeper-indented line without a parent key is malformed; skip rather than misattribute it.
    if (line.indent > indent) {
      i++;
      continue;
    }

    const sep = line.text.indexOf(":");
    if (sep === -1) {
      i++;
      continue;
    }

    const key = line.text.slice(0, sep).trim();
    const rawValue = line.text.slice(sep + 1).trim();
    i++;

    if (rawValue.startsWith("[") && rawValue.endsWith("]")) {
      node[key] = parseFlowList(rawValue);
      continue;
    }

    if (rawValue) {
      node[key] = unquote(rawValue);
      continue;
    }

    // Empty value: either a nested block or a `- ` block list on following, deeper lines.
    if (i < lines.length && lines[i].indent > indent) {
      if (lines[i].text.startsWith("- ") || lines[i].text === "-") {
        const items: string[] = [];
        const listIndent = lines[i].indent;
        while (i < lines.length && lines[i].indent === listIndent && lines[i].text.startsWith("-")) {
          items.push(unquote(lines[i].text.replace(/^-\s*/, "").trim()));
          i++;
        }
        node[key] = items.filter((entry) => entry.length > 0);
        continue;
      }

      const nested = parseBlock(lines, i, lines[i].indent);
      node[key] = nested.node;
      i = nested.next;
      continue;
    }

    node[key] = "";
  }

  return { node, next: i };
}

function parseFrontmatter(
  raw: string,
): { fields: Record<string, string>; tree: Record<string, YamlNode>; body: string } | null {
  const match = FRONTMATTER_RE.exec(raw);
  if (!match) return null;
  const [, block, body] = match;

  const lines = block
    .split(/\r?\n/)
    .map((line) => ({ indent: line.length - line.trimStart().length, text: line.trim() }))
    .filter((line) => line.text.length > 0 && !line.text.startsWith("#"));

  const { node: tree } = parseBlock(lines, 0, 0);

  // Flat scalar view, preserved so existing callers keep the shape they were written against.
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(tree)) {
    if (typeof value === "string") fields[key] = value;
  }

  return { fields, tree, body: body.trim() };
}

function toNumber(value: YamlNode | undefined): number | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

const IDENTITY_SCOPES = new Set(["tenant", "team", "project"]);
const IDENTITY_ROLES = new Set(["admin", "member", "viewer"]);

/**
 * Reads the `identity:` block. Returns a warning message instead of a declaration when the block is
 * present but malformed — a typo in an authority declaration must be surfaced, never silently
 * treated as "no identity", which would leave the agent ungoverned rather than refused.
 */
function parseIdentity(tree: Record<string, YamlNode>): AgentIdentityDeclaration | { error: string } | undefined {
  const raw = tree.identity;
  if (raw === undefined) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { error: "`identity` must be a block with at least `scope` and `role`" };
  }

  const scope = typeof raw.scope === "string" ? raw.scope.trim().toLowerCase() : "";
  const role = typeof raw.role === "string" ? raw.role.trim().toLowerCase() : "";

  if (!IDENTITY_SCOPES.has(scope)) {
    return { error: `identity.scope must be one of tenant, team, project (got ${scope || "nothing"})` };
  }
  if (!IDENTITY_ROLES.has(role)) {
    return { error: `identity.role must be one of admin, member, viewer (got ${role || "nothing"})` };
  }
  // v1 restricts tenant scope to viewer; flagged here so the author sees it at authoring time
  // rather than only as a server-side warning after a sync.
  if (scope === "tenant" && role !== "viewer") {
    return { error: "identity.scope 'tenant' is restricted to role 'viewer' in v1" };
  }

  const capsRaw = raw.capabilities;
  const capabilities = Array.isArray(capsRaw) ? capsRaw : typeof capsRaw === "string" && capsRaw ? [capsRaw] : [];

  const limitsRaw = raw.limits;
  const limitsNode = typeof limitsRaw === "object" && !Array.isArray(limitsRaw) ? limitsRaw : undefined;
  const limits = limitsNode
    ? {
        periodDays: toNumber(limitsNode.periodDays),
        limitUsd: toNumber(limitsNode.limitUsd),
        maxJobsPerDay: toNumber(limitsNode.maxJobsPerDay),
        maxConcurrentJobs: toNumber(limitsNode.maxConcurrentJobs),
        maxTokensPerMinute: toNumber(limitsNode.maxTokensPerMinute),
      }
    : undefined;

  const teamId = typeof raw.teamId === "string" && raw.teamId ? raw.teamId : undefined;

  return {
    scope: scope as AgentIdentityDeclaration["scope"],
    role: role as AgentIdentityDeclaration["role"],
    capabilities,
    ...(teamId ? { teamId } : {}),
    ...(limits ? { limits } : {}),
  };
}

/** Structural-only validation (frontmatter shape). `model` is not checked against live deployments here — see spec. */
export function parseAgentDefinitionFile(
  filePath: string,
  scope: "repo" | "user",
): AgentDefinition | AgentDefinitionWarning {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (err) {
    return { filePath, message: `Could not read file: ${(err as Error).message}` };
  }
  const parsed = parseFrontmatter(raw);
  if (!parsed) {
    return { filePath, message: "Missing YAML frontmatter (expected --- ... --- block)" };
  }
  const { fields, tree, body } = parsed;
  if (!fields.id) return { filePath, message: "Missing required frontmatter field: id" };
  if (!fields.model) return { filePath, message: "Missing required frontmatter field: model" };
  if (!body) return { filePath, message: "Empty prompt body" };

  const identity = parseIdentity(tree);
  if (identity && "error" in identity) {
    return { filePath, message: `Invalid identity declaration: ${identity.error}` };
  }

  return {
    id: fields.id,
    name: fields.name ?? fields.id,
    model: fields.model,
    description: fields.description,
    overridePrompt: fields.overridePrompt === "true",
    systemPrompt: body,
    scope,
    sourcePath: filePath,
    ...(identity ? { identity } : {}),
  };
}

function isWarning(x: AgentDefinition | AgentDefinitionWarning): x is AgentDefinitionWarning {
  return "message" in x;
}

function loadDir(dir: string, scope: "repo" | "user"): { defs: AgentDefinition[]; warnings: AgentDefinitionWarning[] } {
  const defs: AgentDefinition[] = [];
  const warnings: AgentDefinitionWarning[] = [];
  if (!existsSync(dir)) return { defs, warnings };
  let entries: string[];
  try {
    entries = readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch {
    return { defs, warnings };
  }
  for (const entry of entries) {
    const filePath = join(dir, entry);
    const result = parseAgentDefinitionFile(filePath, scope);
    if (isWarning(result)) warnings.push(result);
    else defs.push(result);
  }
  return { defs, warnings };
}

/**
 * Discover agent definitions from repo (`<cwd>/.orchestra/agents/`) and user
 * (`~/.orchestra/agents/`) scope. Repo entries shadow user entries with the same `id`.
 */
export function loadAgentDefinitions(cwd: string, home: string = homedir()): LoadAgentDefinitionsResult {
  const repo = loadDir(join(cwd, ".orchestra", "agents"), "repo");
  const user = loadDir(join(home, ".orchestra", "agents"), "user");

  const byId = new Map<string, AgentDefinition>();
  for (const def of user.defs) byId.set(def.id, def);
  for (const def of repo.defs) byId.set(def.id, def); // repo wins on collision

  return {
    definitions: [...byId.values()],
    warnings: [...user.warnings, ...repo.warnings],
  };
}

export function resolveAgentDefinition(
  definitions: AgentDefinition[],
  id: string,
): AgentDefinition | undefined {
  return definitions.find((d) => d.id === id);
}

/** Apply an agent definition's prompt to a base (profile) system prompt per its overridePrompt flag. */
export function applyAgentDefinitionPrompt(baseSystemPrompt: string, def: AgentDefinition): string {
  if (def.overridePrompt) return def.systemPrompt;
  return `${baseSystemPrompt}\n\n${def.systemPrompt}`;
}
