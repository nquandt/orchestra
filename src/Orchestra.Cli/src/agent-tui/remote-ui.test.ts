import { describe, expect, test } from "bun:test";
import { isRemoteConnecting, remoteCommandAllowed, remoteInputEnabled } from "./remote-ui.js";

describe("isRemoteConnecting", () => {
  test("true for creating and provisioning", () => {
    expect(isRemoteConnecting("creating")).toBe(true);
    expect(isRemoteConnecting("provisioning")).toBe(true);
  });

  test("false otherwise", () => {
    expect(isRemoteConnecting("unstarted")).toBe(false);
    expect(isRemoteConnecting("connected")).toBe(false);
    expect(isRemoteConnecting("ended")).toBe(false);
    expect(isRemoteConnecting(null)).toBe(false);
  });
});

describe("remoteInputEnabled", () => {
  test("blocks while connecting or ended", () => {
    expect(remoteInputEnabled("creating", "idle")).toBe(false);
    expect(remoteInputEnabled("provisioning", "running")).toBe(false);
    expect(remoteInputEnabled("ended", "idle")).toBe(false);
  });

  test("allows first message when unstarted", () => {
    expect(remoteInputEnabled("unstarted", "idle")).toBe(true);
  });

  test("follows transcript status when connected", () => {
    expect(remoteInputEnabled("connected", "needs_human")).toBe(true);
    expect(remoteInputEnabled("connected", "error")).toBe(false);
  });
});

describe("remoteCommandAllowed", () => {
  test("blocks most commands while connecting", () => {
    expect(remoteCommandAllowed("creating", "pr")).toBe(false);
    expect(remoteCommandAllowed("provisioning", "continue")).toBe(false);
  });

  test("allows help and exit while connecting", () => {
    expect(remoteCommandAllowed("creating", "help")).toBe(true);
    expect(remoteCommandAllowed("provisioning", "exit")).toBe(true);
  });
});
