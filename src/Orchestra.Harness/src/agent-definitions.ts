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

/** Minimal scalar-only frontmatter parser — agent defs only need flat string/bool fields. */
function parseFrontmatter(raw: string): { fields: Record<string, string>; body: string } | null {
  const match = FRONTMATTER_RE.exec(raw);
  if (!match) return null;
  const [, block, body] = match;
  const fields: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const sep = trimmed.indexOf(":");
    if (sep === -1) continue;
    const key = trimmed.slice(0, sep).trim();
    let value = trimmed.slice(sep + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
  }
  return { fields, body: body.trim() };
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
  const { fields, body } = parsed;
  if (!fields.id) return { filePath, message: "Missing required frontmatter field: id" };
  if (!fields.model) return { filePath, message: "Missing required frontmatter field: model" };
  if (!body) return { filePath, message: "Empty prompt body" };

  return {
    id: fields.id,
    name: fields.name ?? fields.id,
    model: fields.model,
    description: fields.description,
    overridePrompt: fields.overridePrompt === "true",
    systemPrompt: body,
    scope,
    sourcePath: filePath,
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
