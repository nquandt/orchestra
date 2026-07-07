import { afterEach, describe, expect, test } from "bun:test";
import {
  agentValidateCommand,
  agentValidateDryRunCommand,
  orcaCliCommand,
  orcaCliSelf,
} from "./orca-cli-self.js";

const ORIGINAL = process.env.ORCA_CLI_SELF;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.ORCA_CLI_SELF;
  else process.env.ORCA_CLI_SELF = ORIGINAL;
});

describe("orcaCliSelf", () => {
  test("defaults to orca when ORCA_CLI_SELF is unset", () => {
    delete process.env.ORCA_CLI_SELF;
    expect(orcaCliSelf()).toBe("orca");
  });

  test("uses ORCA_CLI_SELF from repo launcher", () => {
    process.env.ORCA_CLI_SELF = "./orca";
    expect(orcaCliSelf()).toBe("./orca");
    expect(orcaCliCommand("pipeline validate --context sandbox")).toBe(
      "./orca pipeline validate --context sandbox",
    );
    expect(agentValidateCommand()).toBe("./orca pipeline validate --context sandbox");
    expect(agentValidateDryRunCommand()).toBe(
      "./orca pipeline validate --context sandbox --dry-run",
    );
  });
});
