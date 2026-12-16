import { expect, test } from "bun:test";
import { LATEST_THRESHOLD, showLatest } from "../src/lib/follow.ts";

test("Latest hides when the transcript fits and nothing scrolls", () => {
  expect(showLatest({ scrollHeight: 300, scrollTop: 0, clientHeight: 800 })).toBe(false);
  expect(showLatest({ scrollHeight: 800, scrollTop: 0, clientHeight: 800 })).toBe(false);
  // A few px of overflow (rounding, padding) is not a scroll.
  expect(showLatest({ scrollHeight: 800 + LATEST_THRESHOLD, scrollTop: 0, clientHeight: 800 })).toBe(false);
});

test("Latest hides at the bottom and near it", () => {
  expect(showLatest({ scrollHeight: 3000, scrollTop: 2200, clientHeight: 800 })).toBe(false);
  expect(showLatest({ scrollHeight: 3000, scrollTop: 2200 - LATEST_THRESHOLD, clientHeight: 800 })).toBe(false);
});

test("Latest shows when the view is scrolled up by more than the threshold", () => {
  expect(showLatest({ scrollHeight: 3000, scrollTop: 2200 - LATEST_THRESHOLD - 1, clientHeight: 800 })).toBe(true);
  expect(showLatest({ scrollHeight: 3000, scrollTop: 0, clientHeight: 800 })).toBe(true);
});

test("a hidden transcript (no height) never shows Latest", () => {
  expect(showLatest({ scrollHeight: 3000, scrollTop: 0, clientHeight: 0 })).toBe(false);
});

test("the threshold can be set", () => {
  expect(showLatest({ scrollHeight: 1000, scrollTop: 0, clientHeight: 900 }, 200)).toBe(false);
  expect(showLatest({ scrollHeight: 1000, scrollTop: 0, clientHeight: 900 }, 50)).toBe(true);
});
