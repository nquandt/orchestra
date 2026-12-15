import { expect, test } from "bun:test";
import { orchestraNavigationItems, sidebarFor } from "../src/navigation.ts";
import { parseRoute } from "../src/route.ts";

test("the rail has only Chats, Projects, and Settings", () => {
  const chats = orchestraNavigationItems(parseRoute("#/"));
  expect(chats.map(({ label }) => label)).toEqual(["Chats", "Projects", "Settings"]);
  expect(chats[0]?.active).toBe(true);
  expect(orchestraNavigationItems(parseRoute("#/new-chat/project-1"))[0]?.active).toBe(true);
  expect(orchestraNavigationItems(parseRoute("#/projects/p/work"))[1]?.active).toBe(true);
  expect(orchestraNavigationItems(parseRoute("#/settings"))[2]?.active).toBe(true);
});

test("the wide sidebar is the chat list for every route", () => {
  const routes = [
    "#/", "#/new-chat", "#/projects", "#/settings", "#/projects/p/work", "#/projects/p/chats",
    "#/projects/p/work/w", "#/projects/p/sessions/s", "#/projects/p/lead/t",
  ].map(parseRoute);
  expect(routes.map(sidebarFor)).toEqual(routes.map(() => "chats"));
});
