import { describe, expect, test } from "bun:test";
import type { HarnessEvent } from "@orchestra/harness";
import { createEmptyTranscript, reduceHarnessEvent } from "./event-reducer.js";
import type { TranscriptState } from "./transcript-types.js";

/** Feed events one at a time, which is how both the TUI and the portal drive this. */
function reduceAll(events: HarnessEvent[]): TranscriptState {
  return events.reduce(reduceHarnessEvent, createEmptyTranscript());
}

const start = (toolCallId: string, toolName: string, args: unknown): HarnessEvent =>
  ({ type: "tool_execution_start", toolCallId, toolName, args, timestamp: 1 }) as HarnessEvent;
const end = (toolCallId: string, toolName: string, result: string, isError = false): HarnessEvent =>
  ({ type: "tool_execution_end", toolCallId, toolName, result, isError, timestamp: 2 }) as HarnessEvent;

describe("tool call correlation across separate reduce calls", () => {
  /**
   * The regression this pins.
   *
   * `reduceHarnessEvent` takes one event per call, so the `toolsByCallId` map it
   * builds locally is gone before the next event arrives. `tool_execution_end`
   * therefore never found the message `tool_execution_start` had created, and
   * pushed a second one — so every tool call in the transcript appeared twice:
   * once with arguments and no result, once with a result and no arguments.
   *
   * It was visible in both the web portal and the TUI. The assistant-message path
   * in the same file already had a rebuild-from-state recovery for exactly this;
   * tool calls did not.
   */
  test("one tool call produces exactly one message", () => {
    const state = reduceAll([
      start("call_1", "bash", { command: "ls -la" }),
      end("call_1", "bash", "total 8\ndrwxr-xr-x 2 root root"),
    ]);
    const tools = state.messages.filter((m) => m.role === "tool");
    expect(tools).toHaveLength(1);
  });

  test("the surviving message keeps both the arguments and the result", () => {
    const state = reduceAll([
      start("call_1", "bash", { command: "ls -la" }),
      end("call_1", "bash", "total 8"),
    ]);
    const tool = state.messages.find((m) => m.role === "tool")!;
    expect(tool.toolArgs).toContain("ls -la");
    expect(tool.content).toBe("total 8");
    expect(tool.isStreaming).toBe(false);
  });

  test("streamed partial results accumulate onto the same message", () => {
    const state = reduceAll([
      start("call_1", "bash", {}),
      { type: "tool_execution_update", toolCallId: "call_1", toolName: "bash", partialResult: "abc" } as HarnessEvent,
      { type: "tool_execution_update", toolCallId: "call_1", toolName: "bash", partialResult: "def" } as HarnessEvent,
    ]);
    const tools = state.messages.filter((m) => m.role === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0].content).toBe("abcdef");
  });

  test("concurrent tool calls stay distinct", () => {
    const state = reduceAll([
      start("call_1", "bash", { command: "a" }),
      start("call_2", "read_file", { path: "b" }),
      end("call_2", "read_file", "contents of b"),
      end("call_1", "bash", "output of a"),
    ]);
    const tools = state.messages.filter((m) => m.role === "tool");
    expect(tools).toHaveLength(2);
    expect(tools.find((t) => t.toolCallId === "call_1")!.content).toBe("output of a");
    expect(tools.find((t) => t.toolCallId === "call_2")!.content).toBe("contents of b");
  });

  test("an end with no preceding start still records the call", () => {
    // Replay can begin mid-turn, so the start may simply not be in the log.
    const state = reduceAll([end("call_9", "bash", "orphan result", true)]);
    const tools = state.messages.filter((m) => m.role === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0].isError).toBe(true);
  });

  test("errors are carried onto the original message rather than a new one", () => {
    const state = reduceAll([start("call_1", "bash", {}), end("call_1", "bash", "boom", true)]);
    const tools = state.messages.filter((m) => m.role === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0].isError).toBe(true);
    expect(tools[0].content).toBe("boom");
  });
});
