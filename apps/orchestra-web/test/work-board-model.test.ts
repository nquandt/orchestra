import { expect, test } from "bun:test";
import { workBoardColumns, workItemsForColumn } from "../src/work-board-model.ts";

const now = Date.parse("2026-12-15T12:00:00.000Z");
const items = [
  { id: "proposed", state: "proposed", updatedAt: "2026-12-15T11:00:00.000Z" },
  { id: "recent", state: "done", updatedAt: "2026-12-08T12:00:00.000Z" },
  { id: "old", state: "done", updatedAt: "2026-12-07T11:59:59.999Z" },
  { id: "cancelled", state: "cancelled", updatedAt: "2026-12-15T11:00:00.000Z" },
] as const;

test("the board hides cancelled items and keeps only the last seven days of Done", () => {
  expect(workBoardColumns(false)).toEqual(["proposed", "ready", "in_work", "in_review", "done"]);
  expect(workBoardColumns(true)).toContain("cancelled");
  expect(workItemsForColumn(items, "done", false, now).map(({ id }) => id)).toEqual(["recent"]);
  expect(workItemsForColumn(items, "done", true, now).map(({ id }) => id)).toEqual(["recent", "old"]);
  expect(workBoardColumns(true).at(-1)).toBe("cancelled");
});
