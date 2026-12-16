import { expect, test } from "bun:test";
import { Children, isValidElement } from "react";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { Composer } from "../src/components/composer.tsx";
import { ApprovalModeSelect } from "../src/components/approval-mode-select.tsx";
import { SessionStore } from "@orchestra/client-core/store.ts";
import type { Item, PromptFailure, QueuedPrompt, SessionSnapshot } from "@orchestra/client-core/types.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { LEAD_ROLE_OPENING, leadPromptText, leadRolePrompt, leadSessionPrompt } from "@orchestra/orchestra-contract/lead-prompt.ts";
import { userMessageText, visibleFailure, visibleQueue, type PromptText } from "../src/lib/prompt-text.ts";
import type { SessionChatApi } from "../src/components/session-chat.tsx";

const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
const media = { matches: false, addEventListener: () => {}, removeEventListener: () => {} };
Object.defineProperty(globalThis, "window", { configurable: true, value: { matchMedia: () => media } });
Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { classList: { toggle: () => {}, contains: () => false } } } });
// Theme initialization reads browser globals, so load the moved chat module only after these test shims exist.
const { SessionConversation } = await import("../src/components/session-chat.tsx");
if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
else Reflect.deleteProperty(globalThis, "window");
if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
else Reflect.deleteProperty(globalThis, "document");

const snapshot: SessionSnapshot = {
  session: {
    id: "session-1",
    title: "Shared conversation",
    project: { id: "project-1", name: "Project", kind: "shared" },
    repos: [],
    harness: "omp",
    harnessLabel: "OMP",
    backend: { id: "azure", kind: "azure", label: "Azure", state: "online" },
    mode: "chat",
    status: "idle",
    attention: "none",
    unread: false,
    createdAt: 1,
    updatedAt: 1,
    capabilities: ["session.configure"],
    config: { model: "openai/gpt-5.1", models: [{ id: "openai/gpt-5.1", label: "GPT-5.1" }] },
  },
  items: [{ kind: "user_message", id: "item-1", text: "Show the shared chat." }],
  requests: [],
  queue: [],
  usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  failure: null,
  lastSeq: 1,
};

const sent: { id: string; text: string; intent: "queue" | "steer" }[] = [];
const api: SessionChatApi = {
  subscribe: () => () => {},
  markRead: async () => {},
  sendPrompt: async (id, text, intent) => { sent.push({ id, text, intent }); },
  cancelPrompt: async () => {},
  configure: async () => {},
  setApprovalMode: async () => {},
  retryPrompt: async () => {},
  answerRequest: async () => {},
};

test("the moved shared conversation sends composer prompts to its session", () => {
  const view = SessionConversation({ store: new SessionStore(snapshot), api, models: [] });
  const children = Children.toArray((view as ReactElement<{ children?: ReactNode }>).props.children);
  const composer = children.find((child) => isValidElement(child) && child.type === Composer) as ReactElement<ComponentProps<typeof Composer>> | undefined;

  expect(composer).toBeDefined();
  composer!.props.onSend("A shared prompt", "queue");
  expect(sent).toEqual([{ id: "session-1", text: "A shared prompt", intent: "queue" }]);
});
test("the approval selector exposes only Auto and Ask", () => {
  let selected = "";
  const control = ApprovalModeSelect({ value: "ask", onChange: (mode) => { selected = mode; } });
  const options = Children.toArray(control.props.children)
    .filter(isValidElement)
    .map((option) => (option as ReactElement<{ children: ReactNode }>).props.children);

  expect(control.props["aria-label"]).toBe("Approval mode");
  expect(control.props.value).toBe("ask");
  expect(options).toEqual(["Auto", "Ask"]);
  (control.props.onChange as (event: unknown) => void)({ currentTarget: { value: "auto" } });
  expect(selected).toBe("auto");
});


// The lead's role prompt (Orchestra): the app maps it to the person's request in every place that shows a prompt.
const role = leadSessionPrompt({ projectName: "Web", repos: ["acme/web"], tools: true, title: "Project lead thread", workItemId: null, initialPrompt: "Ship the billing page." });
const rolePromptText: PromptText = (prompt) => leadPromptText(prompt.text, { promptId: prompt.promptId, thread: { firstPromptId: "p1", initialPrompt: "Ship the billing page." } });

test("a queued or running role prompt shows only the person's request above the composer", () => {
  const queue: QueuedPrompt[] = [
    { id: "p1", text: role, intent: "queue", status: "processing" },
    { id: "p2", text: "Also the tests.", intent: "queue", status: "queued" },
    { id: "p3", text: leadRolePrompt({ projectName: "Web", repos: [], tools: false }), intent: "queue", status: "queued" },
  ];
  expect(visibleQueue(queue, rolePromptText)).toEqual([
    { id: "p1", text: "Ship the billing page.", intent: "queue", status: "processing" },
    { id: "p2", text: "Also the tests.", intent: "queue", status: "queued" },
  ]);
  expect(visibleQueue(queue)).toBe(queue);
  const html = renderToStaticMarkup(<Composer session={snapshot.session} queue={queue} promptText={rolePromptText} usage={snapshot.usage} models={[]}
    onSend={() => {}} onCancelQueued={() => {}} onModel={async () => {}} onApprovalMode={async () => {}} />);
  expect(html).toContain("Queued");
  expect(html).toContain("Ship the billing page.");
  expect(html).not.toContain(LEAD_ROLE_OPENING);
});

test("a failed role prompt and its transcript message show only the person's request", () => {
  const failure: PromptFailure = { promptId: "p1", content: role, error: "boom", recovery: "Retry." };
  const store = new SessionStore({ ...snapshot, items: [{ kind: "user_message", id: "u_p1", text: role, promptId: "p1" }], queue: [{ id: "p1", text: role, intent: "queue", status: "queued" }], failure });
  const view = SessionConversation({ store, api, models: [], promptText: rolePromptText });
  const children = Children.toArray((view as ReactElement<{ children?: ReactNode }>).props.children);
  const composer = children.find((child) => isValidElement(child) && child.type === Composer) as ReactElement<ComponentProps<typeof Composer>>;
  expect(composer.props.promptText).toBe(rolePromptText);
  const panel = composer.props.above as ReactElement<{ failure: PromptFailure }>;
  expect(panel.props.failure).toEqual({ ...failure, content: "Ship the billing page." });
  expect(visibleFailure(failure)).toBe(failure);
  const item = store.items.get("u_p1") as Extract<Item, { kind: "user_message" }>;
  expect(userMessageText(item, rolePromptText)).toBe("Ship the billing page.");
  expect(userMessageText({ kind: "user_message", id: "x", text: leadRolePrompt({ projectName: "Web", repos: [], tools: false }) }, rolePromptText)).toBeNull();
  expect(userMessageText(item)).toBe(role);
});
