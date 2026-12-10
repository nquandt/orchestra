import { expect, test } from "bun:test";
import { orchestraNavigationItems } from "../src/navigation.ts";
import { parseRoute } from "../src/route.ts";

test("Orchestra navigation includes Home, Sessions, New session, Sandboxes, Projects, Settings, and Sand console", () => {
  const home = orchestraNavigationItems(parseRoute("#/"), true, "https://sand.example.test/app/");
  expect(home.map(({ label }) => label)).toEqual(["Home", "Sessions", "New session", "Sandboxes", "Projects", "Settings", "Sand console"]);
  expect(home[0]?.active).toBe(true);
  expect(home.at(-1)).toMatchObject({ href: "https://sand.example.test/app/", external: true });

  const withoutSessionPermission = orchestraNavigationItems(parseRoute("#/"), false);
  expect(withoutSessionPermission.map(({ label }) => label)).toEqual(["Home", "Sessions", "Sandboxes", "Projects", "Settings"]);
  expect(orchestraNavigationItems(parseRoute("#/sessions"), true)[1]?.active).toBe(true);
  expect(orchestraNavigationItems(parseRoute("#/projects/p/work/w"), true).find(({ label }) => label === "Projects")?.active).toBe(true);
  expect(orchestraNavigationItems(parseRoute("#/sandboxes"), false).find(({ label }) => label === "Sandboxes")?.active).toBe(true);
});
