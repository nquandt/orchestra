import { describe, expect, test } from "bun:test";
import { formatPlanAsMarkdown } from "./plan-file.js";
import type { PlanEntry } from "./types.js";

const entry = (over: Partial<PlanEntry> = {}): PlanEntry => ({
  content: "Do the thing",
  priority: "medium",
  status: "pending",
  ...over,
});

describe("formatPlanAsMarkdown", () => {
  test("pending is an unchecked box", () => {
    expect(formatPlanAsMarkdown([entry({ content: "Read the code" })])).toBe(
      "# Plan\n\n- [ ] Read the code\n",
    );
  });

  test("completed is a checked box", () => {
    expect(formatPlanAsMarkdown([entry({ content: "Fix it", status: "completed" })])).toBe(
      "# Plan\n\n- [x] Fix it\n",
    );
  });

  test("in_progress is an unchecked box with a text suffix, not a third glyph", () => {
    // Non-standard checkbox glyphs render as literal text in GitHub/VS Code/most
    // markdown viewers this file might be opened in outside our own web UI.
    expect(formatPlanAsMarkdown([entry({ content: "Halfway there", status: "in_progress" })])).toBe(
      "# Plan\n\n- [ ] Halfway there (in progress)\n",
    );
  });

  test("priority is annotated only when it isn't medium", () => {
    const result = formatPlanAsMarkdown([
      entry({ content: "Normal", priority: "medium" }),
      entry({ content: "Urgent", priority: "high" }),
      entry({ content: "Whenever", priority: "low" }),
    ]);
    expect(result).toBe(
      "# Plan\n\n- [ ] Normal\n- [ ] Urgent _(high)_\n- [ ] Whenever _(low)_\n",
    );
  });

  test("an empty plan is just the header", () => {
    expect(formatPlanAsMarkdown([])).toBe("# Plan\n\n\n");
  });

  test("a plan with everything completed checks every box", () => {
    const result = formatPlanAsMarkdown([
      entry({ content: "One", status: "completed" }),
      entry({ content: "Two", status: "completed" }),
    ]);
    expect(result).toBe("# Plan\n\n- [x] One\n- [x] Two\n");
  });

  test("full replacement — the same call shape as harness.plan, not an append", () => {
    // Calling it twice with different entries produces independent output each time;
    // nothing carries over between calls (there's no hidden state to reset).
    const first = formatPlanAsMarkdown([entry({ content: "Step one" })]);
    const second = formatPlanAsMarkdown([entry({ content: "Step one", status: "completed" }), entry({ content: "Step two" })]);
    expect(first).not.toBe(second);
    expect(second).toContain("- [x] Step one");
    expect(second).toContain("- [ ] Step two");
  });
});
