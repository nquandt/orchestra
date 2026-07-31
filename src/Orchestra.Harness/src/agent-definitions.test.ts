import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyAgentDefinitionPrompt,
  loadAgentDefinitions,
  parseAgentDefinitionFile,
  resolveAgentDefinition,
} from "./agent-definitions.js";

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), "agent-defs-"));
}

function writeAgentFile(dir: string, name: string, content: string): string {
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, name);
  writeFileSync(filePath, content);
  return filePath;
}

const ARCHITECT_MD = `---
id: architect
name: Architect
model: gpt-5-high
description: Strong reasoning model for design work.
---

You are operating as an Architect. Favor design review over implementation.
`;

describe("agent-definitions: parseAgentDefinitionFile", () => {
  test("parses a well-formed file", () => {
    const dir = tmpRoot();
    const filePath = writeAgentFile(dir, "architect.md", ARCHITECT_MD);
    const result = parseAgentDefinitionFile(filePath, "repo");
    expect("message" in result).toBe(false);
    if ("message" in result) return;
    expect(result.id).toBe("architect");
    expect(result.name).toBe("Architect");
    expect(result.model).toBe("gpt-5-high");
    expect(result.overridePrompt).toBe(false);
    expect(result.systemPrompt).toContain("Architect");
    rmSync(dir, { recursive: true, force: true });
  });

  test("overridePrompt: true is parsed as a boolean flag", () => {
    const dir = tmpRoot();
    const filePath = writeAgentFile(
      dir,
      "worker.md",
      "---\nid: worker\nname: Worker\nmodel: gpt-5-nano\noverridePrompt: true\n---\n\nYou are a worker.\n",
    );
    const result = parseAgentDefinitionFile(filePath, "repo");
    expect("message" in result).toBe(false);
    if ("message" in result) return;
    expect(result.overridePrompt).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("missing frontmatter is a warning, not a throw", () => {
    const dir = tmpRoot();
    const filePath = writeAgentFile(dir, "bad.md", "Just some text, no frontmatter.\n");
    const result = parseAgentDefinitionFile(filePath, "repo");
    expect("message" in result).toBe(true);
    rmSync(dir, { recursive: true, force: true });
  });

  test("missing required field (model) is a warning", () => {
    const dir = tmpRoot();
    const filePath = writeAgentFile(dir, "bad.md", "---\nid: incomplete\nname: Incomplete\n---\n\nBody.\n");
    const result = parseAgentDefinitionFile(filePath, "repo");
    expect("message" in result).toBe(true);
    if ("message" in result) expect(result.message).toContain("model");
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("agent-definitions: loadAgentDefinitions", () => {
  test("discovers repo and user scope, merges by id", () => {
    const cwd = tmpRoot();
    const home = tmpRoot();
    writeAgentFile(join(cwd, ".orchestra", "agents"), "architect.md", ARCHITECT_MD);
    writeAgentFile(
      join(home, ".orchestra", "agents"),
      "worker.md",
      "---\nid: worker\nname: Worker\nmodel: gpt-5-nano\n---\n\nYou are a worker.\n",
    );

    const { definitions, warnings } = loadAgentDefinitions(cwd, home);
    expect(warnings).toEqual([]);
    const ids = definitions.map((d) => d.id).sort();
    expect(ids).toEqual(["architect", "worker"]);

    rmSync(cwd, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  test("repo definition shadows a user definition with the same id", () => {
    const cwd = tmpRoot();
    const home = tmpRoot();
    writeAgentFile(
      join(home, ".orchestra", "agents"),
      "architect.md",
      "---\nid: architect\nname: User Architect\nmodel: gpt-5-nano\n---\n\nUser version.\n",
    );
    writeAgentFile(join(cwd, ".orchestra", "agents"), "architect.md", ARCHITECT_MD);

    const { definitions } = loadAgentDefinitions(cwd, home);
    expect(definitions).toHaveLength(1);
    expect(definitions[0].scope).toBe("repo");
    expect(definitions[0].name).toBe("Architect");

    rmSync(cwd, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  test("missing directories are silently ignored", () => {
    const cwd = tmpRoot();
    const home = tmpRoot();
    const { definitions, warnings } = loadAgentDefinitions(cwd, home);
    expect(definitions).toEqual([]);
    expect(warnings).toEqual([]);
    rmSync(cwd, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  test("malformed file is skipped and reported as a warning, valid ones still load", () => {
    const cwd = tmpRoot();
    const home = tmpRoot();
    const agentsDir = join(cwd, ".orchestra", "agents");
    writeAgentFile(agentsDir, "architect.md", ARCHITECT_MD);
    writeAgentFile(agentsDir, "broken.md", "no frontmatter here\n");

    const { definitions, warnings } = loadAgentDefinitions(cwd, home);
    expect(definitions.map((d) => d.id)).toEqual(["architect"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].filePath).toContain("broken.md");

    rmSync(cwd, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
});

describe("agent-definitions: resolveAgentDefinition / applyAgentDefinitionPrompt", () => {
  test("resolveAgentDefinition finds by id", () => {
    const defs = [
      { id: "a", name: "A", model: "m", overridePrompt: false, systemPrompt: "prompt-a", scope: "repo" as const, sourcePath: "a.md" },
      { id: "b", name: "B", model: "m", overridePrompt: false, systemPrompt: "prompt-b", scope: "repo" as const, sourcePath: "b.md" },
    ];
    expect(resolveAgentDefinition(defs, "b")?.systemPrompt).toBe("prompt-b");
    expect(resolveAgentDefinition(defs, "missing")).toBeUndefined();
  });

  test("applyAgentDefinitionPrompt appends by default", () => {
    const def = { id: "a", name: "A", model: "m", overridePrompt: false, systemPrompt: "AGENT BODY", scope: "repo" as const, sourcePath: "a.md" };
    const result = applyAgentDefinitionPrompt("BASE PROMPT", def);
    expect(result).toContain("BASE PROMPT");
    expect(result).toContain("AGENT BODY");
    expect(result.indexOf("BASE PROMPT")).toBeLessThan(result.indexOf("AGENT BODY"));
  });

  test("applyAgentDefinitionPrompt replaces when overridePrompt is true", () => {
    const def = { id: "a", name: "A", model: "m", overridePrompt: true, systemPrompt: "AGENT BODY", scope: "repo" as const, sourcePath: "a.md" };
    const result = applyAgentDefinitionPrompt("BASE PROMPT", def);
    expect(result).toBe("AGENT BODY");
  });
});

const SECURITY_AUDITOR_MD = `---
id: security-auditor
name: Security Auditor
model: gpt-5-high
identity:
  scope: tenant
  role: viewer
  capabilities: [task.create, pr.comment]
  limits:
    periodDays: 7
    limitUsd: 25
    maxJobsPerDay: 40
---

You are a security-focused reviewer.
`;

describe("agent-definitions: identity declarations", () => {
  test("parses the spec's example identity block", () => {
    const dir = tmpRoot();
    const filePath = writeAgentFile(dir, "security-auditor.md", SECURITY_AUDITOR_MD);
    const result = parseAgentDefinitionFile(filePath, "repo");
    expect("message" in result).toBe(false);
    if ("message" in result) return;

    expect(result.id).toBe("security-auditor");
    expect(result.model).toBe("gpt-5-high");
    expect(result.identity).toBeDefined();
    expect(result.identity!.scope).toBe("tenant");
    expect(result.identity!.role).toBe("viewer");
    expect(result.identity!.capabilities).toEqual(["task.create", "pr.comment"]);
    expect(result.identity!.limits).toEqual({
      periodDays: 7,
      limitUsd: 25,
      maxJobsPerDay: 40,
      maxConcurrentJobs: undefined,
      maxTokensPerMinute: undefined,
    });
    // The nested block must not leak into the flat scalar view the body/prompt fields use.
    expect(result.systemPrompt).toBe("You are a security-focused reviewer.");
    rmSync(dir, { recursive: true, force: true });
  });

  test("a definition without an identity block stays ungoverned, not malformed", () => {
    const dir = tmpRoot();
    const filePath = writeAgentFile(dir, "architect.md", ARCHITECT_MD);
    const result = parseAgentDefinitionFile(filePath, "repo");
    expect("message" in result).toBe(false);
    if ("message" in result) return;
    expect(result.identity).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });

  test("supports block-list capabilities as well as inline flow lists", () => {
    const dir = tmpRoot();
    const filePath = writeAgentFile(
      dir,
      "releaser.md",
      `---
id: releaser
model: gpt-5-high
identity:
  scope: project
  role: member
  capabilities:
    - pr.open
    - pr.merge
---

Release agent.
`,
    );
    const result = parseAgentDefinitionFile(filePath, "repo");
    expect("message" in result).toBe(false);
    if ("message" in result) return;
    expect(result.identity!.capabilities).toEqual(["pr.open", "pr.merge"]);
    rmSync(dir, { recursive: true, force: true });
  });

  test("a malformed identity block is a warning, never a silently ungoverned agent", () => {
    const dir = tmpRoot();
    const filePath = writeAgentFile(
      dir,
      "broken.md",
      `---
id: broken
model: gpt-5-high
identity:
  scope: galaxy
  role: viewer
---

Body.
`,
    );
    const result = parseAgentDefinitionFile(filePath, "repo");
    expect("message" in result).toBe(true);
    if (!("message" in result)) return;
    expect(result.message).toContain("identity.scope");
  });

  test("tenant scope with a write role is refused at authoring time", () => {
    const dir = tmpRoot();
    const filePath = writeAgentFile(
      dir,
      "overreach.md",
      `---
id: overreach
model: gpt-5-high
identity:
  scope: tenant
  role: admin
---

Body.
`,
    );
    const result = parseAgentDefinitionFile(filePath, "repo");
    expect("message" in result).toBe(true);
    if (!("message" in result)) return;
    expect(result.message).toContain("restricted to role 'viewer'");
  });
});
