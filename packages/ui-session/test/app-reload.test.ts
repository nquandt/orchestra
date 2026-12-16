import { expect, test } from "bun:test";
import { clearReloadQuery, hardReload } from "../src/lib/app-reload.ts";

function environment(href: string) {
  const replaced: string[] = [];
  const unregistered: string[] = [];
  const deleted: string[] = [];
  return {
    replaced, unregistered, deleted,
    env: {
      location: { href, replace: (url: string | URL) => { replaced.push(String(url)); } },
      serviceWorker: { getRegistrations: async () => [{ unregister: async () => { unregistered.push("worker"); return true; } }] },
      caches: { keys: async () => ["app-v1"], delete: async (name: string) => { deleted.push(name); return true; } },
      now: () => 42,
    },
  };
}

test("a hard reload keeps the route and adds only the cache-busting query", async () => {
  const e = environment("https://orchestra.test/app/?code=abc#/projects/p1/settings");
  await hardReload("/app/", e.env);
  expect(e.unregistered).toEqual(["worker"]);
  expect(e.deleted).toEqual(["app-v1"]);
  expect(e.replaced).toEqual(["https://orchestra.test/app/?reload=42#/projects/p1/settings"]);
});

test("a hard reload with no route loads the app root", async () => {
  const e = environment("https://orchestra.test/app/");
  await hardReload("/app/", e.env);
  expect(e.replaced).toEqual(["https://orchestra.test/app/?reload=42"]);
});

test("the new document removes only the reload query and keeps the route", () => {
  const states: string[] = [];
  const history = { replaceState: (_data: unknown, _title: string, url?: string | URL | null) => { states.push(String(url)); } };
  expect(clearReloadQuery({ href: "https://orchestra.test/app/?reload=42#/projects/p1/settings" }, history)).toBe(true);
  expect(states).toEqual(["/app/#/projects/p1/settings"]);
  expect(clearReloadQuery({ href: "https://orchestra.test/app/#/inbox" }, history)).toBe(false);
});
