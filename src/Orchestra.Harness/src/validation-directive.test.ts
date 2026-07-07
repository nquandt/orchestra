import { describe, expect, test } from "bun:test";
import { validationDirective } from "./validation-directive.js";

describe("validationDirective", () => {
  test("worker profile mentions pre-push gate and orca pipeline", () => {
    delete process.env.ORCA_CLI_SELF;
    const text = validationDirective("worker");
    expect(text).toContain("orca pipeline validate --context sandbox");
    expect(text).toContain("Pre-push validation");
  });

  test("uses ORCA_CLI_SELF when set by repo launcher", () => {
    process.env.ORCA_CLI_SELF = "./orca";
    const text = validationDirective("local-tui");
    expect(text).toContain("./orca pipeline validate --context sandbox");
    expect(text).not.toContain("or `./orca");
    delete process.env.ORCA_CLI_SELF;
  });

  test("local-tui profile mentions /validate for users", () => {
    const text = validationDirective("local-tui");
    expect(text).toContain("/validate");
    expect(text).toContain("orca pipeline validate");
  });
});
