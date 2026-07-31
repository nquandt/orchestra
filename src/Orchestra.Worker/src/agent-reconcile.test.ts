import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectDeclarations } from "./agent-reconcile.js";

function repoWithAgents(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "reconcile-"));
  const dir = join(root, ".orchestra", "agents");
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  return root;
}

describe("agent-reconcile: collectDeclarations", () => {
  test("collects definitions that declare an identity", () => {
    const root = repoWithAgents({
      "auditor.md": `---
id: security-auditor
name: Security Auditor
model: gpt-5-high
identity:
  scope: project
  role: viewer
  capabilities: [task.create, pr.comment]
  limits:
    periodDays: 7
    limitUsd: 25
---

Reviewer.
`,
    });

    const declarations = collectDeclarations(root);

    expect(declarations.length).toBe(1);
    expect(declarations[0].id).toBe("security-auditor");
    expect(declarations[0].scope).toBe("project");
    expect(declarations[0].role).toBe("viewer");
    expect(declarations[0].capabilities).toEqual(["task.create", "pr.comment"]);
    expect(declarations[0].periodDays).toBe(7);
    expect(declarations[0].limitUsd).toBe(25);
    rmSync(root, { recursive: true, force: true });
  });

  test("ignores definitions with no identity block", () => {
    const root = repoWithAgents({
      "plain.md": `---
id: plain
model: gpt-5-high
---

Just a persona, no governed identity.
`,
    });

    expect(collectDeclarations(root)).toEqual([]);
    rmSync(root, { recursive: true, force: true });
  });

  test("a repo with no .orchestra/agents directory yields nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "reconcile-empty-"));
    expect(collectDeclarations(root)).toEqual([]);
    rmSync(root, { recursive: true, force: true });
  });

  test("does not pick up user-scope definitions from the host machine", () => {
    // A definition in ~/.orchestra lives on whatever machine runs the job. Letting it declare
    // tenant authority would make authority depend on the runner, not on reviewed code.
    const root = repoWithAgents({
      "repo-agent.md": `---
id: repo-agent
model: gpt-5-high
identity:
  scope: project
  role: member
  capabilities: [pr.open]
---

Repo agent.
`,
    });

    const declarations = collectDeclarations(root);
    expect(declarations.length).toBe(1);
    expect(declarations[0].id).toBe("repo-agent");
    rmSync(root, { recursive: true, force: true });
  });
});
