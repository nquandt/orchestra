import { describe, expect, test } from "bun:test";
import { applyOrchestraPrefix } from "./git-commit.ts";

describe("applyOrchestraPrefix", () => {
  test("prefixes subject only when body is present", () => {
    expect(applyOrchestraPrefix("[orchestra]", "Fix commit flow\n\nAdds AI /commit.")).toBe(
      "[orchestra] Fix commit flow\n\nAdds AI /commit.",
    );
  });

  test("prefixes single-line messages", () => {
    expect(applyOrchestraPrefix("[orchestra]", "Fix commit flow")).toBe("[orchestra] Fix commit flow");
  });
});
