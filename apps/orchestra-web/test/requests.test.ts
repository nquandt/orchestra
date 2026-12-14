import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { OrchestraApi } from "../src/api.ts";
import { heldReasonText, requestKindText, WaitingForAnswer } from "../src/requests.tsx";

const request = { requestId: "req-1", kind: "plan", openedAt: "2026-12-01T10:00:00.000Z", escalated: false, parked: false };

test("the open request of a session says who answers and links to the session in Sand", () => {
  const api = { sandLink: (id: string) => `https://sand.example.test/app/s/${id}` } as unknown as OrchestraApi;
  const html = renderToStaticMarkup(createElement(WaitingForAnswer, {
    api, sessionId: "session-1", requests: [request, { ...request, requestId: "req-2", parked: true }], who: "The person who started the session",
  }));
  expect(html).toContain("Waiting for your answer");
  expect(html).toContain("The agent asks a plan to approve (2 open requests). The person who started the session answers it in Sand.");
  expect(html).toContain('href="https://sand.example.test/app/s/session-1"');
  expect(html).toContain("Answer in Sand");
});

test("without a Sand web link the request names the session, and no request renders nothing", () => {
  const api = { sandLink: () => null } as unknown as OrchestraApi;
  const html = renderToStaticMarkup(createElement(WaitingForAnswer, { api, sessionId: "session-1", requests: [{ ...request, parked: true }], who: "Alex" }));
  expect(html).toContain("The session is parked: the answer starts it again.");
  expect(html).toContain("Open session <code>session-1</code> in Sand to answer.");
  expect(renderToStaticMarkup(createElement(WaitingForAnswer, { api, sessionId: "session-1", requests: [], who: "Alex" }))).toBe("");
});

test("request kinds and held results have plain words with a next step", () => {
  expect(["permission", "question", "choice", "plan", "other"].map(requestKindText))
    .toEqual(["a permission", "a question", "a choice", "a plan to approve", "a question"]);
  expect(heldReasonText("deadline")).toContain("time limit");
  expect(heldReasonText("turn_limit")).toContain("turn limit");
  expect(heldReasonText("deadline")).toContain("resume the session");
  expect(heldReasonText("no_grant")).toContain("Settings → Services");
  expect(heldReasonText("harness_error")).toBeNull();
});
