import { expect, test } from "bun:test";
import {
  advanceShortcut,
  createShortcutRegistry,
  filterCommandEntries,
  isTextEntryTarget,
  parseKeySequence,
  shouldHandleShortcutInTarget,
  type ShortcutEntry,
} from "../src/shortcut-registry.ts";

const actions = {
  openCommandMenu: () => {}, openShortcutSheet: () => {}, closeOverlays: () => {}, newChat: () => {},
  newWorkItem: () => {}, createProject: () => {}, openProjectsListing: () => {}, openNeedsYou: () => {}, openChats: () => {},
  focusFirstProject: () => {}, openSettings: () => {}, toggleSidebar: () => {}, openProject: () => {},
  openChat: () => {}, openProjectSettings: () => {}, openWorkItem: () => {}, workItemShortcut: () => {},
  chatShortcut: () => {},
};

const entries = createShortcutRegistry({
  projects: [{ id: "p1", name: "Alpha" }, { id: "p2", name: "Beta" }],
  chats: [{ id: "c1", projectId: "p1", title: "Need review" }],
  workItems: [{ id: "w1", projectId: "p1", title: "Fix sidebar" }],
  currentProjectId: "p1",
  actions,
});

test("parses key sequences and modifier aliases", () => {
  expect(parseKeySequence("Mod+Shift+K g n")).toEqual([
    { key: "k", mod: true, ctrl: false, meta: false, shift: true, alt: false },
    { key: "g", mod: false, ctrl: false, meta: false, shift: false, alt: false },
    { key: "n", mod: false, ctrl: false, meta: false, shift: false, alt: false },
  ]);
  expect(parseKeySequence("Esc")[0]?.key).toBe("escape");
});

test("resolves g-then-x chords through one pending stroke", () => {
  const chord: ShortcutEntry = {
    id: "g-x", label: "Chord", keys: ["g x"], contexts: ["global"], group: "Go to", category: "command",
    menu: false, globalShortcut: true, run: () => {},
  };
  const first = advanceShortcut([chord], { key: "g" }, "global");
  expect(first.kind).toBe("pending");
  if (first.kind !== "pending") return;
  const second = advanceShortcut([chord], { key: "x" }, "global", first.first);
  expect(second).toMatchObject({ kind: "matched", entry: { id: "g-x" } });
});

test("only command menu and Escape keys pass through text fields", () => {
  const input = { tagName: "INPUT", isContentEditable: false, getAttribute: () => null };
  expect(isTextEntryTarget(input)).toBe(true);
  expect(isTextEntryTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
  const checkbox = { tagName: "INPUT", type: "checkbox" };
  expect(isTextEntryTarget(checkbox)).toBe(false);
  expect(shouldHandleShortcutInTarget({ key: "n" }, checkbox)).toBe(true);
  expect(shouldHandleShortcutInTarget({ key: " " }, checkbox)).toBe(false);
  const button = { tagName: "BUTTON", type: "button", getAttribute: () => null };
  expect(shouldHandleShortcutInTarget({ key: "Enter" }, button)).toBe(false);
  expect(shouldHandleShortcutInTarget({ key: " " }, button)).toBe(false);
  // A focused sidebar link opens on Enter by itself; Space reaches the chat list shortcut.
  const link = { tagName: "A", getAttribute: () => null };
  expect(shouldHandleShortcutInTarget({ key: "Enter" }, link)).toBe(false);
  expect(shouldHandleShortcutInTarget({ key: " " }, link)).toBe(true);
  expect(shouldHandleShortcutInTarget({ key: "j" }, input)).toBe(false);
  expect(shouldHandleShortcutInTarget({ key: "e" }, { tagName: "TEXTAREA" })).toBe(false);
  expect(shouldHandleShortcutInTarget({ key: "k", metaKey: true }, input)).toBe(true);
  expect(shouldHandleShortcutInTarget({ key: "Escape" }, input)).toBe(true);
  expect(shouldHandleShortcutInTarget({ key: "n" }, input)).toBe(false);
  expect(shouldHandleShortcutInTarget({ key: "?", shiftKey: true }, input)).toBe(false);
});

test("filters commands by context, category prefix, and label", () => {
  expect(filterCommandEntries(entries, "p alpha", "global").map(({ id }) => id)).toEqual(["project:p1"]);
  expect(filterCommandEntries(entries, "c need", "global").map(({ id }) => id)).toEqual(["chat:p1:c1"]);
  expect(filterCommandEntries(entries, "w sidebar", "project").map(({ id }) => id)).toEqual(["work-item:p1:w1"]);
  expect(filterCommandEntries(entries, "> settings", "global").map(({ id }) => id)).toEqual(["settings"]);
  expect(filterCommandEntries(entries, "w sidebar", "global")).toEqual([]);
});
test("focused work item shortcuts target only actions that apply", () => {
  const calls: string[] = [];
  const focused = createShortcutRegistry({
    projects: [], chats: [], workItems: [], currentProjectId: "p1",
    focusedWorkItem: { id: "w1", projectId: "p1", title: "Ready task", state: "ready", hasPullRequest: true },
    canWriteFocusedWorkItem: true, dispatchEnabled: true,
    actions: { ...actions, workItemShortcut: (action) => calls.push(action) },
  });
  const actionIds = focused.filter(({ group }) => group === "Focused item").map(({ id }) => id);
  expect(actionIds.slice(0, 4)).toEqual([
    "focused-work:peek", "focused-work:open", "focused-work:next", "focused-work:previous",
  ]);
  expect(actionIds).toContain("focused-work:start");
  expect(actionIds).toContain("focused-work:pull-request");
  expect(actionIds).not.toContain("focused-work:promote");
  expect(focused.find(({ id }) => id === "focused-work:start")?.keys).toEqual(["s"]);
  const match = advanceShortcut(focused, { key: "s" }, "project");
  expect(match).toMatchObject({ kind: "matched", entry: { id: "focused-work:start" } });
  if (match.kind === "matched") match.entry.run();
  const arrow = advanceShortcut(focused, { key: "ArrowDown" }, "project");
  expect(arrow).toMatchObject({ kind: "matched", entry: { id: "focused-work:next" } });
  if (arrow.kind === "matched") arrow.entry.run();
  expect(calls).toEqual(["start", "focus-next"]);
});

test("chat list keys act on the focused row only while the list has focus", () => {
  const calls: string[] = [];
  const input = {
    projects: [], chats: [], workItems: [], currentProjectId: null,
    focusedChat: { id: "c1", projectId: "p1", title: "Need review", canArchive: true },
    actions: { ...actions, chatShortcut: (action: string, chat: { id: string }) => calls.push(`${action}:${chat.id}`) },
  };
  const focused = createShortcutRegistry({ ...input, chatListFocused: true });
  for (const key of ["j", "ArrowDown", "k", "Enter", " ", "e"]) {
    const match = advanceShortcut(focused, { key }, "global");
    expect(match.kind).toBe("matched");
    if (match.kind === "matched") match.entry.run();
  }
  expect(calls).toEqual(["focus-next:c1", "focus-next:c1", "focus-previous:c1", "open:c1", "preview:c1", "archive:c1"]);
  // The command menu lists the row actions with their keys, but not the movement keys.
  const listed = filterCommandEntries(focused, "", "global").filter(({ group }) => group === "Focused item");
  expect(listed.map(({ id, keys }) => [id, keys])).toEqual([
    ["chat-list:open", ["Enter"]], ["chat-list:preview", ["Space"]], ["chat-list:archive", ["e"]],
  ]);

  const unfocused = createShortcutRegistry({ ...input, chatListFocused: false });
  expect(advanceShortcut(unfocused, { key: "j" }, "global").kind).toBe("none");
  expect(advanceShortcut(unfocused, { key: "e" }, "global").kind).toBe("none");
  const notMine = createShortcutRegistry({ ...input, chatListFocused: true, focusedChat: { ...input.focusedChat, canArchive: false } });
  expect(notMine.some(({ id }) => id === "chat-list:archive")).toBe(false);
  expect(advanceShortcut(notMine, { key: "e" }, "global").kind).toBe("none");
});

test("the open chat lists Stop, Rename, Archive and Shift+S in the command menu", () => {
  const calls: string[] = [];
  const registry = createShortcutRegistry({
    projects: [], chats: [], workItems: [], currentProjectId: "p1",
    currentChat: { id: "c1", projectId: "p1", title: "Need review", canArchive: true, canRename: true, canStop: true, visibility: "private" },
    actions: { ...actions, chatShortcut: (action: string) => calls.push(action) },
  });
  const listed = filterCommandEntries(registry, "", "project").filter(({ group }) => group === "Focused item");
  expect(listed.map(({ id, label, keys }) => [id, label, keys])).toEqual([
    ["current-chat:stop", "Stop the lead", ["Esc Esc"]],
    ["current-chat:rename", "Rename chat", []],
    ["current-chat:visibility", "Share chat with project", ["Shift+S"]],
    ["current-chat:archive", "Archive chat", []],
  ]);
  const share = advanceShortcut(registry, { key: "S", shiftKey: true }, "project");
  expect(share).toMatchObject({ kind: "matched", entry: { id: "current-chat:visibility" } });
  if (share.kind === "matched") share.entry.run();
  expect(calls).toEqual(["toggle-visibility"]);
  // Esc goes to the shell's Escape entry, which hands it to the chat view; "Esc Esc" is only listed.
  expect(advanceShortcut(registry, { key: "Escape" }, "project")).toMatchObject({ kind: "matched", entry: { id: "escape" } });

  const shared = createShortcutRegistry({
    projects: [], chats: [], workItems: [], currentProjectId: "p1",
    currentChat: { id: "c1", projectId: "p1", title: "Need review", canArchive: false, canRename: false, canStop: false, visibility: null },
    actions,
  });
  expect(shared.filter(({ id }) => id.startsWith("current-chat:"))).toEqual([]);
  expect(advanceShortcut(shared, { key: "S", shiftKey: true }, "project").kind).toBe("none");
});
