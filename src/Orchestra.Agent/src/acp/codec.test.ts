import { describe, expect, test } from "bun:test";
import { encodeFrame, NdjsonDecoder, type JsonRpcMessage } from "./codec.js";

const req = (id: number, method: string): JsonRpcMessage => ({ jsonrpc: "2.0", id, method });

function messages(decoder: NdjsonDecoder, chunk: string) {
  return decoder.push(chunk).map((r) => (r.ok ? r.message : { error: r.error }));
}

describe("NDJSON codec", () => {
  test("one frame per line, newline-terminated", () => {
    expect(encodeFrame(req(1, "initialize"))).toBe(
      '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n',
    );
  });

  test("a string containing a newline stays on one line", () => {
    // The whole frame delimiter rests on this: JSON.stringify escapes newlines, so a
    // multi-line tool result can never be mistaken for two frames.
    const frame = encodeFrame({ jsonrpc: "2.0", id: 1, method: "x", params: { s: "a\nb" } });
    expect(frame.split("\n").filter(Boolean)).toHaveLength(1);
    expect(frame).toContain("a\\nb");
  });

  test("decodes several frames from one chunk", () => {
    const decoder = new NdjsonDecoder();
    const out = messages(decoder, encodeFrame(req(1, "a")) + encodeFrame(req(2, "b")));
    expect(out).toHaveLength(2);
    expect((out[1] as { method: string }).method).toBe("b");
  });

  test("reassembles a frame split across chunks", () => {
    const decoder = new NdjsonDecoder();
    const frame = encodeFrame(req(7, "session/prompt"));
    const cut = Math.floor(frame.length / 2);

    expect(messages(decoder, frame.slice(0, cut))).toHaveLength(0);
    expect(decoder.pending).toBeGreaterThan(0);

    const out = messages(decoder, frame.slice(cut));
    expect(out).toHaveLength(1);
    expect((out[0] as { id: number }).id).toBe(7);
    expect(decoder.pending).toBe(0);
  });

  test("survives a frame split one byte at a time", () => {
    // The pipe-buffer case, taken to its limit. A decoder that assumes a chunk is a
    // message passes every other test in this file and fails this one.
    const decoder = new NdjsonDecoder();
    const frame = encodeFrame({
      jsonrpc: "2.0",
      id: 1,
      method: "session/update",
      params: { big: "x".repeat(5000) },
    });

    const collected: JsonRpcMessage[] = [];
    for (const ch of frame) {
      for (const r of decoder.push(ch)) if (r.ok) collected.push(r.message);
    }

    expect(collected).toHaveLength(1);
    expect(((collected[0] as { params: { big: string } }).params.big).length).toBe(5000);
  });

  test("handles a chunk boundary that lands exactly on the newline", () => {
    const decoder = new NdjsonDecoder();
    const frame = encodeFrame(req(3, "a"));
    expect(messages(decoder, frame.slice(0, -1))).toHaveLength(0);
    expect(messages(decoder, "\n")).toHaveLength(1);
  });

  test("flush() drains a final frame written without a newline", () => {
    // What a process writing its last message and exiting immediately produces.
    const decoder = new NdjsonDecoder();
    decoder.push(encodeFrame(req(1, "a")).trimEnd());
    const flushed = decoder.flush();
    expect(flushed).toHaveLength(1);
    expect(flushed[0].ok).toBe(true);
    expect(decoder.flush()).toHaveLength(0);
  });

  test("reports a malformed frame instead of throwing, and keeps decoding", () => {
    // One bad frame from a chatty agent must not take down a working session.
    const decoder = new NdjsonDecoder();
    const out = decoder.push(`{not json\n${encodeFrame(req(9, "ok"))}`);
    expect(out[0].ok).toBe(false);
    expect(out[1].ok).toBe(true);
  });

  test("rejects a JSON object that is not JSON-RPC 2.0", () => {
    const out = new NdjsonDecoder().push('{"id":1,"method":"x"}\n');
    expect(out[0].ok).toBe(false);
    expect(out[0].ok === false && out[0].error).toContain("jsonrpc");
  });

  test("ignores blank lines", () => {
    expect(new NdjsonDecoder().push("\n\n  \n")).toHaveLength(0);
  });
});
