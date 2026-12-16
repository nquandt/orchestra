// The setup row of a transcript, rendered to markup: a failed setup step shows a warning, its count, and its message.
import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SessionStore } from "@orchestra/client-core/store.ts";
import type { Item, SessionSnapshot } from "@orchestra/client-core/types.ts";
import { SetupView } from "../src/components/transcript.tsx";

function storeOf(items: Item[]): SessionStore {
  const snapshot: SessionSnapshot = {
    session: {
      id: "session-1", title: "Thread", project: { id: "project-1", name: "Project", kind: "shared" }, repos: [], harness: "omp", harnessLabel: "OMP",
      backend: { id: "azure", kind: "azure", label: "Azure", state: "online" }, mode: "chat", status: "idle", attention: "none", unread: false,
      createdAt: 1, updatedAt: 1, capabilities: [], config: { model: "m", models: [] },
    },
    items, requests: [], queue: [], usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 }, failure: null, lastSeq: 1,
  };
  return new SessionStore(snapshot);
}

const failed: Item[] = [
  { kind: "notice", id: "s1", level: "info", text: "Making the sandbox." },
  { kind: "notice", id: "s2", level: "error", text: "The clone of acme/web failed: Could not resolve host" },
  { kind: "notice", id: "s3", level: "info", text: "Starting the agent." },
];
const render = (items: Item[], open: boolean) => renderToStaticMarkup(<SetupView ids={items.map((item) => item.id)} store={storeOf(items)} open={open} onToggle={() => {}} />);

test("a closed setup row with a failed step: warning glyph and tone, the count, and the message on one line", () => {
  const html = render(failed, false);
  expect(html).toContain('data-setup-tone="danger"');
  expect(html).toContain("Setup · 3 steps · 1 failed");
  expect(html).toContain('aria-label="A setup step failed"');
  expect(html).toContain("text-warn");
  expect(html).not.toContain("text-ok");
  expect(html).toMatch(/<div data-setup-problem="true" title="The clone of acme\/web failed: Could not resolve host" class="[^"]*\btruncate\b[^"]*\btext-danger\b/);
  expect(html).not.toContain("<ul");
});

test("an open setup row shows each step with its own state", () => {
  const html = render(failed, true);
  expect(html.match(/data-setup-step="info"/g)).toHaveLength(2);
  expect(html.match(/data-setup-step="error"/g)).toHaveLength(1);
  expect(html).toContain('aria-label="Failed"');
  expect(html).toContain('aria-label="Done"');
  // The list holds the message; there is no second copy under the row.
  expect(html).not.toContain("data-setup-problem");
});

test("a setup with no failure keeps the green check and the last line", () => {
  const html = render([failed[0]!, failed[2]!], false);
  expect(html).toContain('data-setup-tone="ok"');
  expect(html).toContain("Setup · 2 steps");
  expect(html).toContain("text-ok");
  expect(html).toContain("Starting the agent.");
  expect(html).not.toContain("data-setup-problem");
  expect(html).not.toContain("A setup step failed");
});
