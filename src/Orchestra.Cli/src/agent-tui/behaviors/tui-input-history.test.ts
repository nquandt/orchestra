import { describe, expect, test } from "bun:test";
import { createRingInputHistory, extractSeedHistoryFromTranscript } from "../input-history";

describe("tui/input-history", () => {
  test("ring history dedupes consecutive identical entries and supports up/down", () => {
    const h = createRingInputHistory({ capacity: 3 });

    h.push(" a ");
    h.push("a"); // consecutive duplicate -> ignored
    h.push("b");
    h.push("c");
    h.push("d"); // capacity -> drop oldest

    expect(h.entries()).toEqual(["b", "c", "d"]);

    // cursor=null => up() returns newest
    expect(h.up()).toBe("d");
    expect(h.up()).toBe("c");
    expect(h.up()).toBe("b");
    // further up stays at oldest
    expect(h.up()).toBe("b");

    // down() walks toward newer, past end => null (latest)
    expect(h.down()).toBe("c");
    expect(h.down()).toBe("d");
    expect(h.down()).toBeNull();

    // after reset, next up shows newest again
    h.reset();
    expect(h.up()).toBe("d");
  });
});

describe("tui/input-history seed", () => {
  test("extractSeedHistoryFromTranscript excludes slash commands", () => {
    const seed = extractSeedHistoryFromTranscript([
      { role: "user", content: "/help" },
      { role: "user", content: "  fix test " },
      { role: "assistant", content: "ok" },
      { role: "user", content: "" },
      { role: "user", content: "yes please" },
    ]);
    expect(seed).toEqual(["fix test", "yes please"]);
  });
});
