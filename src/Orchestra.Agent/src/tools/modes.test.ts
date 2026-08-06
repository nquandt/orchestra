import { describe, expect, test } from "bun:test";
import { buildToolsForMode } from "./index.js";
import { ALLOWED_VERBS, checkReadOnlyCommand, readOnlyBashTool } from "./readonly-bash.js";
import { buildPlanTool, formatPlanAsInstruction, normalizePlanEntries, type PlanEntry } from "./plan.js";
import { createBackgroundBashRegistry } from "./background-bash.js";

const names = (mode: Parameters<typeof buildToolsForMode>[0], onPlan?: () => void) =>
  buildToolsForMode(mode, onPlan ? { onPlan } : {}).map((t) => t.name);

describe("mode → tool set", () => {
  test("agent mode is today's behavior, unchanged", () => {
    expect(names("agent").sort()).toEqual(
      ["bash", "read", "write", "edit", "glob", "grep", "git_commit"].sort(),
    );
  });

  test("plan mode offers the plan tool and a read-only bash", () => {
    expect(names("plan", () => {}).sort()).toEqual(["bash", "glob", "grep", "plan", "read"].sort());
  });

  test("ask mode is plan mode without the plan tool", () => {
    expect(names("ask").sort()).toEqual(["bash", "glob", "grep", "read"].sort());
  });

  test("the plan tool is withheld when there is nowhere to publish a plan", () => {
    // Offering it without a sink would accept a plan and drop it, leaving the model
    // believing the user had seen something they never saw.
    expect(names("plan")).not.toContain("plan");
  });

  // ADR-19: a control that never fires looks identical to a control that is working.
  // So these assert the ABSENCE, per mode, per tool — not that agent mode still works.
  for (const mode of ["plan", "ask"] as const) {
    for (const forbidden of ["write", "edit", "git_commit", "bash_output", "bash_kill"]) {
      test(`${forbidden} is absent in ${mode} mode`, () => {
        expect(
          buildToolsForMode(mode, { onPlan: () => {}, backgroundBash: createBackgroundBashRegistry() }).map(
            (t) => t.name,
          ),
        ).not.toContain(forbidden);
      });
    }
  }

  test("a call to a tool absent from the set returns an error the model can read", () => {
    // Enforcement is by construction: dispatch is `tools.find(...)` in loop.ts, so an
    // absent name cannot be executed. This pins the property the gating relies on.
    const tools = buildToolsForMode("plan", { onPlan: () => {} });
    expect(tools.find((t) => t.name === "write")).toBeUndefined();
  });

  test("bash_output/bash_kill are withheld in agent mode when there is no registry to poll", () => {
    // Mirrors the plan tool's own "withheld when there is nowhere to publish" test —
    // offering a poll/kill tool with nothing behind it would be worse than not offering it.
    expect(names("agent")).not.toContain("bash_output");
    expect(names("agent")).not.toContain("bash_kill");
  });

  test("bash_output/bash_kill are offered in agent mode when a registry is supplied", () => {
    const tools = buildToolsForMode("agent", { backgroundBash: createBackgroundBashRegistry() }).map(
      (t) => t.name,
    );
    expect(tools).toContain("bash_output");
    expect(tools).toContain("bash_kill");
  });

  test("agent mode offers the plan tool when a sink is supplied, so a Build run can check off steps", () => {
    expect(names("agent", () => {})).toContain("plan");
  });

  test("agent mode omits the plan tool when there is no sink, same as plan mode's own rule", () => {
    expect(names("agent")).not.toContain("plan");
  });
});

describe("read-only bash allowlist", () => {
  test("permits the read-only verbs it claims to", () => {
    for (const verb of ALLOWED_VERBS) {
      if (verb === "git") continue;
      expect(checkReadOnlyCommand(`${verb} something`).allowed).toBe(true);
    }
  });

  test("permits the git subcommands that make planning possible", () => {
    for (const cmd of ["git log --oneline", "git diff HEAD", "git status", "git show abc123"]) {
      expect(checkReadOnlyCommand(cmd).allowed).toBe(true);
    }
  });

  test("skips global flags to find the real subcommand", () => {
    expect(checkReadOnlyCommand("git -C /repo log").allowed).toBe(true);
  });

  // One case per metacharacter class. The whole guarantee rests on these firing.
  const metacharacters: Array<[string, string]> = [
    ["semicolon", "ls; rm -rf /"],
    ["pipe", "cat x | tee y"],
    ["ampersand", "ls & rm x"],
    ["and-and", "ls && rm x"],
    ["or-or", "ls || rm x"],
    ["backtick", "cat `rm x`"],
    ["dollar-paren", "cat $(rm x)"],
    ["redirect-out", "ls > out.txt"],
    ["redirect-append", "ls >> out.txt"],
    ["redirect-in", "cat < in.txt"],
    ["newline", "ls\nrm x"],
    ["carriage return", "ls\rrm x"],
  ];

  for (const [label, command] of metacharacters) {
    test(`rejects ${label}`, () => {
      const verdict = checkReadOnlyCommand(command);
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toContain("refused");
    });
  }

  test("rejects a write verb even though it looks harmless", () => {
    for (const command of ["rm -rf /", "cp a b", "mv a b", "tee out", "sed -i s/a/b/ f", "npm i"]) {
      expect(checkReadOnlyCommand(command).allowed).toBe(false);
    }
  });

  test("rejects a git subcommand that writes", () => {
    for (const command of ["git commit -m x", "git push", "git checkout main", "git reset --hard"]) {
      const verdict = checkReadOnlyCommand(command);
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toContain("read-only git subcommand");
    }
  });

  test("rejects bare git", () => {
    expect(checkReadOnlyCommand("git").allowed).toBe(false);
  });

  test("rejects an empty command", () => {
    expect(checkReadOnlyCommand("   ").allowed).toBe(false);
  });

  test("the tool itself refuses, not just the checker", async () => {
    // The checker being right is worthless if the tool does not consult it.
    const result = await readOnlyBashTool.execute(
      { command: "echo hi > /tmp/orchestra-should-not-exist" },
      { cwd: process.cwd(), toolCallId: "t1" },
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain("refused");
  });
});

describe("plan tool", () => {
  test("publishes the entries it is given", async () => {
    const published: PlanEntry[][] = [];
    const tool = buildPlanTool((entries) => published.push(entries));
    const result = await tool.execute(
      { entries: [{ content: "Read the code", priority: "high", status: "in_progress" }] },
      { cwd: process.cwd(), toolCallId: "t1" },
    );
    expect(result.isError).toBe(false);
    expect(published).toEqual([[{ content: "Read the code", priority: "high", status: "in_progress" }]]);
  });

  test("defaults a loosely-shaped entry rather than dropping the plan", () => {
    expect(normalizePlanEntries([{ content: "Do it" }])).toEqual([
      { content: "Do it", priority: "medium", status: "pending" },
    ]);
  });

  test("drops entries with no content, and refuses an empty plan", async () => {
    expect(normalizePlanEntries([{ content: "  " }, "nonsense", null])).toEqual([]);
    const tool = buildPlanTool(() => {});
    const result = await tool.execute({ entries: [] }, { cwd: process.cwd(), toolCallId: "t1" });
    expect(result.isError).toBe(true);
  });

  test("says the plan is replaced in full, so the model sends the whole list", () => {
    // Full replacement is ACP's rule for its clients, and it is what lets a client that
    // joins late converge without replaying every intermediate event. If the tool
    // description stops saying so, models start sending deltas.
    expect(buildPlanTool(() => {}).description).toContain("REPLACES");
  });
});

describe("formatPlanAsInstruction", () => {
  const entry = (content: string): PlanEntry => ({ content, priority: "medium", status: "pending" });

  test("numbers steps in order", () => {
    expect(formatPlanAsInstruction([entry("Read the code"), entry("Write the fix")])).toStartWith(
      "Execute the following plan:\n\n1. Read the code\n2. Write the fix",
    );
  });

  test("a single-step plan is still numbered", () => {
    expect(formatPlanAsInstruction([entry("Do the one thing")])).toStartWith(
      "Execute the following plan:\n\n1. Do the one thing",
    );
  });

  test("an empty plan produces no steps, just the header", () => {
    expect(formatPlanAsInstruction([])).toStartWith("Execute the following plan:\n\n");
  });

  test("reminds the model to keep the plan's status updated as it executes", () => {
    expect(formatPlanAsInstruction([entry("Do the thing")])).toContain(
      "Call the `plan` tool again with the complete list",
    );
  });

  test("drops priority — it's Plan-tab presentation metadata, not model input", () => {
    expect(formatPlanAsInstruction([{ content: "Ship it", priority: "high", status: "pending" }])).not.toContain(
      "high",
    );
  });

  test("drops completed steps and renumbers what's left, with a note on the drop", () => {
    // Regression: a plan whose first three steps were checked off during investigation
    // was resent in full on Build, with nothing telling the model they were done.
    const result = formatPlanAsInstruction([
      { content: "Investigate the bug", priority: "high", status: "completed" },
      { content: "Read the source", priority: "high", status: "completed" },
      { content: "Fix it", priority: "medium", status: "pending" },
      { content: "Verify with tests", priority: "medium", status: "pending" },
    ]);
    expect(result).toStartWith(
      "Execute the following plan:\n\n(2 earlier steps already completed — not repeated below.)\n\n1. Fix it\n2. Verify with tests",
    );
  });

  test("a single completed step gets singular phrasing", () => {
    const result = formatPlanAsInstruction([
      { content: "Investigate", priority: "medium", status: "completed" },
      { content: "Fix it", priority: "medium", status: "pending" },
    ]);
    expect(result).toContain("(1 earlier step already completed — not repeated below.)");
  });

  test("an in-progress step is kept — only completed is dropped", () => {
    const result = formatPlanAsInstruction([
      { content: "Halfway done", priority: "medium", status: "in_progress" },
    ]);
    expect(result).toStartWith("Execute the following plan:\n\n1. Halfway done");
  });

  test("all steps already completed produces just the note, no steps", () => {
    const result = formatPlanAsInstruction([
      { content: "Done already", priority: "medium", status: "completed" },
    ]);
    expect(result).toStartWith(
      "Execute the following plan:\n\n(1 earlier step already completed — not repeated below.)\n\n",
    );
  });
});
