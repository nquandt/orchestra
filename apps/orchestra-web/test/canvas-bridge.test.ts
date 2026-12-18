// The security edge of a canvas: the sandbox, the CSP, the srcdoc, and the host side of the bridge.
import { describe, expect, test } from "bun:test";
import { acceptsEvent, CanvasBridgeHost, type BridgeHandlers, type HostEnvelope, type QueryResult } from "../src/canvas/bridge-host.ts";
import {
  CANVAS_CHANNEL,
  CANVAS_CSP,
  CANVAS_SANDBOX,
  FRAME_MAX_SUBSCRIPTIONS,
  FRAME_MESSAGE_MAX_BYTES,
  FRAME_MESSAGES_PER_SECOND,
  frameSrcdoc,
  jsonForScript,
} from "../src/canvas/protocol.ts";

describe("the frame", () => {
  test("the sandbox allows scripts only: no same origin, no top navigation, no popups, no forms", () => {
    const tokens = CANVAS_SANDBOX.split(/\s+/);
    expect(tokens).toEqual(["allow-scripts"]);
    expect(CANVAS_SANDBOX).not.toContain("allow-same-origin");
  });

  test("the CSP has no network: default none, connect none, images only from data and blob", () => {
    const directives = Object.fromEntries(CANVAS_CSP.split(";").map((part) => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values.join(" ")]));
    expect(directives["default-src"]).toBe("'none'");
    expect(directives["connect-src"]).toBe("'none'");
    expect(directives["script-src"]).toBe("'unsafe-inline'");
    expect(directives["style-src"]).toBe("'unsafe-inline'");
    expect(directives["img-src"]).toBe("data: blob:");
    expect(CANVAS_CSP).not.toMatch(/https?:|\*/);
  });

  test("the srcdoc puts the CSP first and the document as JSON that no tag can end", () => {
    const doc = frameSrcdoc("/*runtime*/", {
      name: "x</script><script>alert(1)</script>",
      markup: "<p>{{ a }}</p><!-- </script> -->",
      script: "export default { state() { return { s: '</script><script>bad()</script>' }; } };",
      needs: [],
    }, { dark: true });
    const csp = doc.indexOf("Content-Security-Policy");
    expect(csp).toBeGreaterThan(0);
    expect(csp).toBeLessThan(doc.indexOf("<script"));
    // The runtime looks up the root element when it starts.
    expect(doc.indexOf('<div id="root"></div>')).toBeLessThan(doc.indexOf("/*runtime*/"));
    // The only `</script>` are the ones that end the host's own four script elements.
    expect(doc.match(/<\/script>/gi)?.length).toBe(4);
    expect(doc).toContain("globalThis.__orchestraCanvas =");
    expect(doc).not.toContain("export default");
    expect(jsonForScript({ a: "</script>\u2028" })).toBe('{"a":"\\u003c/script>\\u2028"}');
  });
});

function harness(needs: string[], options: { now?: () => number } = {}) {
  const posted: HostEnvelope[] = [];
  const errors: string[] = [];
  const calls: { name: string; args: unknown[] }[] = [];
  const watches: { name: string; params: Record<string, unknown>; push: (result: QueryResult) => void; stopped: boolean }[] = [];
  let stopped: string | null = null;
  const handlers: BridgeHandlers = {
    query: (name, params, push) => {
      const watch = { name, params, push, stopped: false };
      watches.push(watch);
      return () => { watch.stopped = true; };
    },
    askLead: async (prompt, opts) => { calls.push({ name: "askLead", args: [prompt, opts] }); return { started: false }; },
    navigate: async (target) => { calls.push({ name: "navigate", args: [target] }); return null; },
    createWorkItem: async (fields) => { calls.push({ name: "createWorkItem", args: [fields] }); return { created: false }; },
    saveState: async (key, value) => { calls.push({ name: "saveState", args: [key, value] }); return null; },
    ready: () => calls.push({ name: "ready", args: [] }),
    height: (px) => calls.push({ name: "height", args: [px] }),
    error: (message) => errors.push(message),
    stopped: (reason) => { stopped = reason; },
  };
  let clock = 0;
  const now = options.now ?? (() => clock);
  const host = new CanvasBridgeHost(needs, (message) => posted.push(message), handlers, now);
  const send = (message: Record<string, unknown>) => host.receive({ channel: CANVAS_CHANNEL, ...message });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { host, posted, errors, calls, watches, send, settle, stopped: () => stopped, advance: (ms: number) => { clock += ms; } };
}

describe("the bridge host", () => {
  test("only the frame's own window with the opaque origin counts", () => {
    const frame = {};
    expect(acceptsEvent({ source: frame, origin: "null" }, frame)).toBe(true);
    expect(acceptsEvent({ source: {}, origin: "null" }, frame)).toBe(false);
    expect(acceptsEvent({ source: frame, origin: "https://orchestra.example" }, frame)).toBe(false);
    expect(acceptsEvent({ source: null, origin: "null" }, null)).toBe(false);
    expect(acceptsEvent({ source: undefined, origin: "null" }, undefined)).toBe(false);
  });

  test("messages of another channel and unknown kinds do nothing", () => {
    const h = harness(["threads"]);
    h.host.receive({ channel: "other", t: "ready" });
    h.host.receive("ready");
    expect(h.calls).toEqual([]);
    h.send({ t: "fetch", url: "https://example.com" });
    expect(h.errors).toEqual(["the canvas sent an unknown message"]);
  });

  test("a query runs only when it is known, in needs, and its parameters are strict", () => {
    const h = harness(["threads"]);
    h.send({ t: "subscribe", sub: 1, name: "threads", params: { who: "all" } });
    expect(h.watches).toHaveLength(1);
    expect(h.watches[0]!.params).toEqual({ who: "all", state: "open", limit: 20 });

    h.send({ t: "subscribe", sub: 2, name: "workItems", params: {} });
    h.send({ t: "subscribe", sub: 3, name: "secrets", params: {} });
    h.send({ t: "subscribe", sub: 4, name: "threads", params: { projectId: "another-project" } });
    h.send({ t: "subscribe", sub: 5, name: "threads", params: { userId: "someone-else" } });
    h.send({ t: "subscribe", sub: 6, name: "threads", params: { limit: 100_000 } });
    expect(h.watches).toHaveLength(1);
    const refused = h.posted.filter((m) => m.t === "data" && !m.ok).map((m) => (m as { sub: number }).sub);
    expect(refused).toEqual([2, 3, 4, 5, 6]);
    expect(h.errors[0]).toContain('does not list "workItems"');
    expect(h.errors[1]).toContain('no query "secrets"');
  });

  test("data goes to the frame until it stops the watch", () => {
    const h = harness(["inbox"]);
    h.send({ t: "subscribe", sub: 7, name: "inbox" });
    h.watches[0]!.push({ ok: true, data: [{ title: "a" }] });
    expect(h.posted.at(-1)).toEqual({ channel: CANVAS_CHANNEL, t: "data", sub: 7, ok: true, data: [{ title: "a" }], loading: false });
    h.send({ t: "unsubscribe", sub: 7 });
    expect(h.watches[0]!.stopped).toBe(true);
    const count = h.posted.length;
    h.watches[0]!.push({ ok: true, data: [] });
    expect(h.posted.length).toBe(count);
  });

  test("a result that the handler pushes at once (from the cache) reaches the frame", () => {
    const posted: HostEnvelope[] = [];
    const handlers = { query: (_name: string, _params: unknown, push: (result: QueryResult) => void) => { push({ ok: true, data: [1] }); return () => {}; } } as unknown as BridgeHandlers;
    const host = new CanvasBridgeHost(["inbox"], (message) => posted.push(message), handlers, () => 0);
    host.receive({ channel: CANVAS_CHANNEL, t: "subscribe", sub: 1, name: "inbox" });
    expect(posted).toEqual([{ channel: CANVAS_CHANNEL, t: "data", sub: 1, ok: true, data: [1], loading: false }]);
  });

  test("a frame watches at most a fixed number of queries", () => {
    const h = harness(["inbox"]);
    for (let sub = 1; sub <= FRAME_MAX_SUBSCRIPTIONS + 1; sub++) h.send({ t: "subscribe", sub, name: "inbox" });
    expect(h.watches).toHaveLength(FRAME_MAX_SUBSCRIPTIONS);
    expect(h.errors.at(-1)).toContain("at most");
  });

  test("unknown calls and write calls are refused; nothing reaches a handler", async () => {
    const h = harness(["workItems"]);
    for (const method of ["fetch", "updateWorkItem", "deleteWorkItem", "createLeadThread", "api.call", "__proto__", "constructor", "query"]) {
      h.send({ t: "call", id: 1, method, args: [{}] });
    }
    await h.settle();
    expect(h.calls).toEqual([]);
    const answers = h.posted.filter((m) => m.t === "result");
    expect(answers).toHaveLength(8);
    expect(answers.every((m) => !(m as { ok: boolean }).ok)).toBe(true);
  });

  test("the allowed calls check their arguments; askLead and createWorkItem only reach the dialogs", async () => {
    const h = harness([]);
    h.send({ t: "call", id: 1, method: "askLead", args: ["Why is CI red?", { panel: true }] });
    h.send({ t: "call", id: 2, method: "askLead", args: [""] });
    h.send({ t: "call", id: 3, method: "createWorkItem", args: [{ title: "Fix it", state: "done" }] });
    h.send({ t: "call", id: 4, method: "createWorkItem", args: [{ title: "Fix it" }] });
    h.send({ t: "call", id: 5, method: "navigate", args: ["https://evil.example"] });
    h.send({ t: "call", id: 6, method: "navigate", args: [{ workItem: "w1" }] });
    h.send({ t: "call", id: 7, method: "state.save", args: ["lens", "all"] });
    h.send({ t: "call", id: 8, method: "state.save", args: ["../x", 1] });
    h.send({ t: "call", id: 9, method: "state.save", args: ["big", "x".repeat(5000)] });
    await h.settle();
    expect(h.calls).toEqual([
      { name: "askLead", args: ["Why is CI red?", { panel: true }] },
      { name: "createWorkItem", args: [{ title: "Fix it" }] },
      { name: "navigate", args: [{ workItem: "w1" }] },
      { name: "saveState", args: ["lens", "all"] },
    ]);
    const ok = Object.fromEntries(h.posted.filter((m) => m.t === "result").map((m) => [(m as { id: number }).id, (m as { ok: boolean }).ok]));
    expect(ok).toEqual({ 1: true, 2: false, 3: false, 4: true, 5: false, 6: true, 7: true, 8: false, 9: false });
  });

  test("a message over the size limit is dropped", () => {
    const h = harness(["inbox"]);
    h.send({ t: "subscribe", sub: 1, name: "inbox", params: { pad: "x".repeat(FRAME_MESSAGE_MAX_BYTES) } });
    expect(h.watches).toHaveLength(0);
    expect(h.errors[0]).toContain("bytes");
  });

  test("too many messages in a second are dropped, and the third time the frame stops", () => {
    const h = harness([]);
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < FRAME_MESSAGES_PER_SECOND + 5; i++) h.send({ t: "height", px: 100 });
      if (round < 2) {
        expect(h.calls.filter((c) => c.name === "height")).toHaveLength(FRAME_MESSAGES_PER_SECOND * (round + 1));
        h.advance(1000);
      }
    }
    expect(h.stopped()).toBe("it sent too many messages");
    h.send({ t: "ready" });
    expect(h.calls.some((c) => c.name === "ready")).toBe(false);
  });

  // The page calls tick once a second; `answer` makes the frame answer each ping at once.
  const run = (h: ReturnType<typeof harness>, seconds: number, options: { visible?: boolean; answer?: boolean } = {}) => {
    for (let i = 0; i < seconds; i++) {
      h.advance(1000);
      const before = h.posted.length;
      h.host.tick(options.visible ?? true);
      if (options.answer ?? true) for (const m of h.posted.slice(before)) if (m.t === "ping") h.send({ t: "pong", n: (m as { n: number }).n });
    }
  };

  test("the watchdog pings, and stops a frame that does not answer for 10 seconds while visible", () => {
    const h = harness(["inbox"]);
    h.send({ t: "subscribe", sub: 1, name: "inbox" });
    run(h, 30);
    expect(h.posted.filter((m) => m.t === "ping").length).toBe(15);
    expect(h.stopped()).toBeNull();
    run(h, 10, { answer: false });
    expect(h.stopped()).toBeNull();
    run(h, 2, { answer: false });
    expect(h.stopped()).toContain("did not answer");
    expect(h.watches[0]!.stopped).toBe(true);
  });

  test("a hidden page does not stop its frame", () => {
    const h = harness([]);
    run(h, 30, { visible: false, answer: false });
    run(h, 1);
    expect(h.stopped()).toBeNull();
  });

  test("a pause of the page itself (the computer slept) does not stop the frame", () => {
    const h = harness([]);
    run(h, 5);
    h.advance(3_600_000);
    h.host.tick(true);
    expect(h.stopped()).toBeNull();
    run(h, 30);
    expect(h.stopped()).toBeNull();
  });

  test("a hidden page whose timers run once a minute does not stop its frame when it shows again", () => {
    const h = harness([]);
    run(h, 5);
    for (let i = 0; i < 5; i++) {
      h.advance(60_000);
      h.host.tick(false);
    }
    h.advance(45_000);
    h.host.tick(true);
    expect(h.stopped()).toBeNull();
    run(h, 30);
    expect(h.stopped()).toBeNull();
  });

  test("after a pause, a frame that does not answer still stops", () => {
    const h = harness([]);
    run(h, 5);
    h.advance(3_600_000);
    h.host.tick(true);
    run(h, 12, { answer: false });
    expect(h.stopped()).toContain("did not answer");
  });

  test("a pong of a ping that was never sent does not count", () => {
    const h = harness([]);
    run(h, 3);
    run(h, 6, { answer: false }); // pings 3, 4 and 5 wait; the first one since second 5
    h.send({ t: "pong", n: 99 });
    run(h, 6, { answer: false });
    expect(h.stopped()).toBeNull();
    run(h, 1, { answer: false }); // second 16: 11 seconds after ping 3
    expect(h.stopped()).toContain("did not answer");
  });
});
