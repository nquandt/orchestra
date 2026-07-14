import { describe, expect, test } from "bun:test";
import {
  isRemoteConnecting,
  isRemoteReady,
  remoteCommandAllowed,
  remoteConnectionLabel,
  remoteInputEnabled,
} from "./remote-ui.js";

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

describe("isRemoteReady", () => {
  test("only true when connected", () => {
    expect(isRemoteReady("connected")).toBe(true);
    expect(isRemoteReady("provisioning")).toBe(false);
    expect(isRemoteReady("unstarted")).toBe(false);
  });
});

describe("remoteInputEnabled", () => {
  test("blocks until connected", () => {
    expect(remoteInputEnabled("creating", "idle")).toBe(false);
    expect(remoteInputEnabled("provisioning", "running")).toBe(false);
    expect(remoteInputEnabled("unstarted", "idle")).toBe(false);
    expect(remoteInputEnabled("ended", "idle")).toBe(false);
  });

  test("follows transcript status when connected", () => {
    expect(remoteInputEnabled("connected", "needs_human")).toBe(true);
    expect(remoteInputEnabled("connected", "error")).toBe(false);
  });
});

describe("remoteConnectionLabel", () => {
  test("describes phases", () => {
    expect(remoteConnectionLabel("creating")).toContain("connecting");
    expect(remoteConnectionLabel("provisioning", "abc123")).toContain("abc123");
    expect(remoteConnectionLabel("connected")).toBe("connected");
  });
});

describe("remoteCommandAllowed", () => {
  test("blocks most commands while connecting", () => {
    expect(remoteCommandAllowed("creating", "pr")).toBe(false);
    expect(remoteCommandAllowed("provisioning", "continue")).toBe(false);
  });

  test("allows help, exit, new, and end while connecting", () => {
    expect(remoteCommandAllowed("creating", "help")).toBe(true);
    expect(remoteCommandAllowed("provisioning", "exit")).toBe(true);
    expect(remoteCommandAllowed("provisioning", "new")).toBe(true);
    expect(remoteCommandAllowed("provisioning", "end")).toBe(true);
    expect(remoteCommandAllowed("ended", "end")).toBe(true);
  });
});
