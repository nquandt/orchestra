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
  openCommandMenu: () => {}, openShortcutSheet: () => {}, closeOverlays: () => {}, newThread: () => {},
  newWorkItem: () => {}, createProject: () => {}, openProjectsListing: () => {}, openInbox: () => {}, openMyThreads: () => {},
  openWork: () => {}, focusFirstProject: () => {}, openSettings: () => {}, toggleSidebar: () => {}, openProject: () => {},
  openThread: () => {}, openProjectSettings: () => {}, openWorkItem: () => {}, workItemShortcut: () => {},
  chatShortcut: () => {},
};

const entries = createShortcutRegistry({
  projects: [{ id: "p1", name: "Alpha" }, { id: "p2", name: "Beta" }],
  threads: [{ id: "c1", projectId: "p1", title: "Need review" }],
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
  expect(filterCommandEntries(entries, "t need", "global").map(({ id }) => id)).toEqual(["thread:p1:c1"]);
  expect(filterCommandEntries(entries, "w sidebar", "project").map(({ id }) => id)).toEqual(["work-item:p1:w1"]);
  expect(filterCommandEntries(entries, "> settings", "global").map(({ id }) => id)).toEqual(["settings"]);
  expect(filterCommandEntries(entries, "w sidebar", "global")).toEqual([]);
});
test("focused work item shortcuts target only actions that apply", () => {
  const calls: string[] = [];
  const focused = createShortcutRegistry({
    projects: [], threads: [], workItems: [], currentProjectId: "p1",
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

test("thread list keys act on the focused row only while the list has focus", () => {
  const calls: string[] = [];
  const input = {
    projects: [], threads: [], workItems: [], currentProjectId: null,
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
    ["thread-list:open", ["Enter"]], ["thread-list:preview", ["Space"]], ["thread-list:archive", ["e"]],
  ]);

  const unfocused = createShortcutRegistry({ ...input, chatListFocused: false });
  expect(advanceShortcut(unfocused, { key: "j" }, "global").kind).toBe("none");
  expect(advanceShortcut(unfocused, { key: "e" }, "global").kind).toBe("none");
  const notMine = createShortcutRegistry({ ...input, chatListFocused: true, focusedChat: { ...input.focusedChat, canArchive: false } });
  expect(notMine.some(({ id }) => id === "thread-list:archive")).toBe(false);
  expect(advanceShortcut(notMine, { key: "e" }, "global").kind).toBe("none");
});

test("the open thread lists Stop, Rename, Archive and Shift+S in the command menu", () => {
  const calls: string[] = [];
  const registry = createShortcutRegistry({
    projects: [], threads: [], workItems: [], currentProjectId: "p1",
    currentChat: { id: "c1", projectId: "p1", title: "Need review", canArchive: true, canRename: true, canStop: true, visibility: "private" },
    actions: { ...actions, chatShortcut: (action: string) => calls.push(action) },
  });
  const listed = filterCommandEntries(registry, "", "project").filter(({ group }) => group === "Focused item");
  expect(listed.map(({ id, label, keys }) => [id, label, keys])).toEqual([
    ["current-thread:stop", "Stop the lead", ["Esc Esc"]],
    ["current-thread:rename", "Rename thread", []],
    ["current-thread:visibility", "Share thread with project", ["Shift+S"]],
    ["current-thread:archive", "Archive thread", []],
  ]);
  const share = advanceShortcut(registry, { key: "S", shiftKey: true }, "project");
  expect(share).toMatchObject({ kind: "matched", entry: { id: "current-thread:visibility" } });
  if (share.kind === "matched") share.entry.run();
  expect(calls).toEqual(["toggle-visibility"]);
  // Esc goes to the shell's Escape entry, which hands it to the thread view; "Esc Esc" is only listed.
  expect(advanceShortcut(registry, { key: "Escape" }, "project")).toMatchObject({ kind: "matched", entry: { id: "escape" } });

  const shared = createShortcutRegistry({
    projects: [], threads: [], workItems: [], currentProjectId: "p1",
    currentChat: { id: "c1", projectId: "p1", title: "Need review", canArchive: false, canRename: false, canStop: false, visibility: null },
    actions,
  });
  expect(shared.filter(({ id }) => id.startsWith("current-thread:"))).toEqual([]);
  expect(advanceShortcut(shared, { key: "S", shiftKey: true }, "project").kind).toBe("none");
});

test("Create, from any page: New work item and New thread use the given project; the menu lists them first", () => {
  const calls: string[] = [];
  const registry = createShortcutRegistry({
    projects: [{ id: "p1", name: "Alpha" }], threads: [], workItems: [], createProjectId: "p1", workProjectId: "p1",
    actions: {
      ...actions,
      newWorkItem: (projectId: string) => calls.push(`work:${projectId}`),
      newThread: (projectId?: string) => calls.push(`thread:${projectId}`),
      openWork: (projectId: string) => calls.push(`board:${projectId}`),
      openInbox: () => calls.push("inbox"),
      openMyThreads: () => calls.push("threads"),
    },
  });
  // No current project: the entries are global.
  const create = filterCommandEntries(registry, "", "global").filter(({ group }) => group === "Create, from any page");
  expect(create.map(({ id, keys }) => [id, keys])).toEqual([["new-work-item", ["c"]], ["new-thread", ["n"]], ["create-project", ["Enter"]]]);
  expect(filterCommandEntries(registry, "", "global")[0]?.id).toBe("new-work-item");
  for (const key of ["c", "n"]) {
    const match = advanceShortcut(registry, { key }, "global");
    if (match.kind === "matched") match.entry.run();
  }
  for (const second of ["i", "t", "w"]) {
    const first = advanceShortcut(registry, { key: "g" }, "global");
    expect(first.kind).toBe("pending");
    if (first.kind !== "pending") continue;
    const match = advanceShortcut(registry, { key: second }, "global", first.first);
    if (match.kind === "matched") match.entry.run();
  }
  expect(calls).toEqual(["work:p1", "thread:p1", "inbox", "threads", "board:p1"]);
  expect(filterCommandEntries(registry, "", "global").filter(({ group }) => group === "Go to").slice(0, 3).map(({ label }) => label))
    .toEqual(["Inbox", "My threads", "Work"]);
});

test("with no project to write to, New work item is not offered and New thread opens with no project", () => {
  const calls: (string | undefined)[] = [];
  const registry = createShortcutRegistry({ projects: [], threads: [], workItems: [], actions: { ...actions, newThread: (projectId?: string) => calls.push(projectId) } });
  expect(registry.some(({ id }) => id === "new-work-item" || id === "work")).toBe(false);
  const match = advanceShortcut(registry, { key: "n" }, "global");
  if (match.kind === "matched") match.entry.run();
  expect(calls).toEqual([undefined]);
  // The old chords are gone: g n and g c do nothing.
  const first = advanceShortcut(registry, { key: "g" }, "global");
  if (first.kind === "pending") {
    expect(advanceShortcut(registry, { key: "n" }, "global", first.first)).toMatchObject({ kind: "matched", entry: { id: "new-thread" } });
    expect(advanceShortcut(registry, { key: "c" }, "global", first.first).kind).toBe("none");
  }
});

test("Ctrl+K lists This work item first when the flyout is open", () => {
  const calls: string[] = [];
  const registry = createShortcutRegistry({
    projects: [], threads: [], workItems: [], currentProjectId: "p1", createProjectId: "p1",
    focusedWorkItem: { id: "w1", projectId: "p1", title: "Ready task", state: "ready", trackingMode: "workflow", canStartThread: true },
    workItemView: "flyout", canWriteFocusedWorkItem: true, dispatchEnabled: true,
    actions: { ...actions, workItemShortcut: (action) => calls.push(action) },
  });
  const listed = filterCommandEntries(registry, "", "project");
  expect(listed[0]!.group).toBe("This work item");
  expect(listed.filter(({ group }) => group === "This work item").map(({ label }) => label)).toEqual([
    "Start a thread about this", "Start agent run", "Change status to Cancelled", "Edit work item", "Copy link", "Close the flyout", "Open full page",
  ]);
  expect(listed.some(({ group }) => group === "Focused item")).toBe(false);
  // j/k still move to the next item while the flyout is open.
  const next = advanceShortcut(registry, { key: "j" }, "project");
  expect(next).toMatchObject({ kind: "matched", entry: { id: "focused-work:next" } });
  if (next.kind === "matched") next.entry.run();
  const thread = advanceShortcut(registry, { key: "l" }, "project");
  if (thread.kind === "matched") thread.entry.run();
  expect(calls).toEqual(["focus-next", "start-thread"]);
});

test("the work item page lists This work item with no flyout or list keys", () => {
  const registry = createShortcutRegistry({
    projects: [], threads: [], workItems: [], currentProjectId: "p1",
    focusedWorkItem: { id: "w1", projectId: "p1", title: "In review", state: "in_review", trackingMode: "workflow", canStartThread: false },
    workItemView: "page", canWriteFocusedWorkItem: true, dispatchEnabled: true,
    actions,
  });
  const ids = registry.filter(({ group }) => group === "This work item").map(({ id }) => id);
  expect(ids).toEqual(["focused-work:done", "focused-work:return", "focused-work:cancel", "focused-work:edit", "focused-work:copy-link"]);
  expect(advanceShortcut(registry, { key: "j" }, "project").kind).toBe("none");
  expect(advanceShortcut(registry, { key: " " }, "project").kind).toBe("none");
});

test("simple issues name the status Open or Closed, and a reader gets only Copy link", () => {
  const simple = createShortcutRegistry({
    projects: [], threads: [], workItems: [], currentProjectId: "p1",
    focusedWorkItem: { id: "w1", projectId: "p1", title: "Issue", state: "ready", trackingMode: "simple" },
    workItemView: "page", canWriteFocusedWorkItem: true, actions,
  });
  expect(simple.filter(({ group }) => group === "This work item").map(({ label }) => label)).toEqual(["Change status to Closed", "Edit work item", "Copy link"]);
  const reader = createShortcutRegistry({
    projects: [], threads: [], workItems: [], currentProjectId: "p1",
    focusedWorkItem: { id: "w1", projectId: "p1", title: "Issue", state: "ready", canStartThread: true },
    workItemView: "page", canWriteFocusedWorkItem: false, dispatchEnabled: true, actions,
  });
  expect(reader.filter(({ group }) => group === "This work item").map(({ id }) => id)).toEqual(["focused-work:copy-link"]);
});
