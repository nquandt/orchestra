// Edit a canvas with the lead: the diff of a proposal against the draft, the older-server check, the API calls, and
// the reference that the lead reads (it must name the components and queries that the frame and the service have).
import { describe, expect, test } from "bun:test";
import {
  CANVAS_COMPONENTS,
  CANVAS_QUERY_NAMES,
  CANVAS_QUERY_PARAMS,
  CANVAS_QUERY_REFERENCE,
  canvasLanguageReference,
  type CanvasDocument,
  type CanvasProposalList,
} from "@orchestra/orchestra-contract";
import { CANVAS_HELPER_NAMES } from "@orchestra/orchestra-contract/canvas-markup.ts";
import { OrchestraApi, type Auth } from "../src/api.ts";
import { COMPONENT_TAGS } from "../src/canvas/frame/components.ts";
import { diffHunks, isMissingRoute, lineDiff, openProposals, pollProposals, proposalChanges } from "../src/canvas/proposal-model.ts";

const doc = (fields: Partial<CanvasDocument> = {}): CanvasDocument => ({ kind: "orchestra.canvas", version: 1, name: "Mine", markup: "<h1>Mine</h1>", needs: ["threads"], ...fields });

describe("lineDiff", () => {
  test("keeps the common lines and marks the removed and added ones in order", () => {
    expect(lineDiff("a\nb\nc\nd", "a\nc\nx\nd")).toEqual([
      { kind: "same", text: "a" }, { kind: "del", text: "b" }, { kind: "same", text: "c" }, { kind: "add", text: "x" }, { kind: "same", text: "d" },
    ]);
    expect(lineDiff("", "a\nb")).toEqual([{ kind: "add", text: "a" }, { kind: "add", text: "b" }]);
    expect(lineDiff("a\r\nb", "a\nb")).toEqual([{ kind: "same", text: "a" }, { kind: "same", text: "b" }]);
    expect(lineDiff("same", "same")).toEqual([{ kind: "same", text: "same" }]);
  });

  test("a very large change is not aligned: the old lines go, the new lines come", () => {
    const before = Array.from({ length: 1200 }, (_, i) => `old ${i}`).join("\n");
    const after = Array.from({ length: 1200 }, (_, i) => `new ${i}`).join("\n");
    const rows = lineDiff(`top\n${before}\nend`, `top\n${after}\nend`);
    expect(rows[0]).toEqual({ kind: "same", text: "top" });
    expect(rows.filter((row) => row.kind === "del")).toHaveLength(1200);
    expect(rows.filter((row) => row.kind === "add")).toHaveLength(1200);
    expect(rows.at(-1)).toEqual({ kind: "same", text: "end" });
  });

  test("diffHunks keeps two lines around each change and folds the rest", () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`);
    const after = [...before];
    after[10] = "changed";
    const items = diffHunks(lineDiff(before.join("\n"), after.join("\n")));
    expect(items).toEqual([
      { kind: "skip", count: 8 },
      { kind: "same", text: "l8" }, { kind: "same", text: "l9" },
      { kind: "del", text: "l10" }, { kind: "add", text: "changed" },
      { kind: "same", text: "l11" }, { kind: "same", text: "l12" },
      { kind: "skip", count: 7 },
    ]);
    expect(diffHunks(lineDiff("a", "a"))).toEqual([{ kind: "skip", count: 1 }]);
  });
});

describe("proposalChanges", () => {
  test("names the changed name, description and needs, and counts the lines of markup and script", () => {
    const draft = doc({ script: "export default {};" });
    const proposal = doc({ name: "PRs", description: "Open PRs", markup: "<h1>Mine</h1>\n<o-list items=\"{{pullRequests}}\"></o-list>", needs: ["pullRequests"] });
    const changes = proposalChanges(draft, proposal);
    expect(changes.name).toEqual({ from: "Mine", to: "PRs" });
    expect(changes.description).toBe(true);
    expect(changes.needsAdded).toEqual(["pullRequests"]);
    expect(changes.needsRemoved).toEqual(["threads"]);
    expect(changes.added).toBe(1);
    expect(changes.removed).toBe(1);
    expect(changes.script).toEqual([{ kind: "del", text: "export default {};" }]);
    expect(proposalChanges(draft, draft)).toMatchObject({ name: null, description: false, needsAdded: [], needsRemoved: [], added: 0, removed: 0 });
  });
});

describe("the proposal list", () => {
  const proposal = (id: string, state: "open" | "accepted" | "rejected") => ({
    id, canvasId: "cnv_1", threadId: "lth_1", baseVersion: 1, note: "", state, document: doc(), createdAt: "2026-12-15T10:00:00.000Z", decidedAt: null,
  });
  test("open proposals and when to ask again", () => {
    const list: CanvasProposalList = { items: [proposal("b", "open"), proposal("a", "accepted"), proposal("c", "open")], thread: { id: "lth_1", state: "open" } };
    expect(openProposals(list).map((item) => item.id)).toEqual(["b", "c"]);
    expect(openProposals(null)).toEqual([]);
    expect(pollProposals(list)).toBe(true);
    expect(pollProposals({ ...list, thread: { id: "lth_1", state: "starting" } })).toBe(true);
    expect(pollProposals({ ...list, thread: null })).toBe(false);
    expect(pollProposals(null)).toBe(false);
  });

  test("an older service: its router's 404 is a missing route, a missing canvas is not", () => {
    expect(isMissingRoute({ status: 404, message: "no such route" })).toBe(true);
    expect(isMissingRoute({ status: 404, message: "no such canvas" })).toBe(false);
    expect(isMissingRoute(new Error("no such route"))).toBe(false);
    expect(isMissingRoute(null)).toBe(false);
  });
});

describe("the API of edit with the lead", () => {
  const auth: Auth = {
    mode: "dev", signedIn: true, sandApiUrl: null, sandWebUrl: null, sandSessionConfigured: false,
    token: async () => "dev:test", silentSandToken: async () => null, sandToken: async () => null,
    connectSand: async () => {}, start: async () => {}, signOut: () => {},
  };
  async function withFetch(answer: (url: string, init?: RequestInit) => Response, run: (api: OrchestraApi, requests: { url: string; method: string; body?: string }[]) => Promise<void>) {
    const originalFetch = globalThis.fetch;
    const requests: { url: string; method: string; body?: string }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, method: init?.method ?? "GET", ...(typeof init?.body === "string" ? { body: init.body } : {}) });
      return answer(url, init);
    }) as typeof fetch;
    try {
      await run(new OrchestraApi(auth, () => {}), requests);
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  test("an older service gives null for the proposals; another 404 is an error", async () => {
    await withFetch(() => Response.json({ error: { code: "not_found", message: "no such route" } }, { status: 404 }), async (api) => {
      expect(await api.canvasProposals("prj_1", "cnv_1")).toBeNull();
    });
    await withFetch(() => Response.json({ error: { code: "not_found", message: "no such canvas" } }, { status: 404 }), async (api) => {
      await expect(api.canvasProposals("prj_1", "cnv_1")).rejects.toThrow("no such canvas");
    });
  });

  test("ask and decide use the canvas routes", async () => {
    await withFetch(() => Response.json({}), async (api, requests) => {
      await api.askCanvasLead("prj_1", "cnv_1", { prompt: "Show my PRs", clientId: "client-0001", document: doc() });
      await api.decideCanvasProposal("prj_1", "cnv_1", "cnp_1", "accepted");
      expect(requests.map((r) => [r.method, new URL(r.url, "http://localhost").pathname])).toEqual([
        ["POST", "/v1/projects/prj_1/canvases/cnv_1/lead"],
        ["POST", "/v1/projects/prj_1/canvases/cnv_1/proposals/cnp_1/decision"],
      ]);
      expect(JSON.parse(requests[0]!.body!)).toEqual({ prompt: "Show my PRs", clientId: "client-0001", document: doc() });
      expect(JSON.parse(requests[1]!.body!)).toEqual({ decision: "accepted" });
    });
  });
});

describe("the canvas reference of the lead", () => {
  test("names every component of the frame and every query with its parameters", () => {
    expect(CANVAS_COMPONENTS.map((component) => component.tag).sort()).toEqual([...COMPONENT_TAGS].sort());
    for (const name of CANVAS_QUERY_NAMES) {
      const params = Object.keys(CANVAS_QUERY_PARAMS[name].shape);
      const text = CANVAS_QUERY_REFERENCE[name].params;
      if (params.length === 0) expect(text).toBe("none");
      for (const param of params) expect(text).toContain(param);
    }
    const reference = canvasLanguageReference();
    for (const helper of CANVAS_HELPER_NAMES) expect(reference).toContain(helper);
    for (const name of CANVAS_QUERY_NAMES) expect(reference).toContain(`- ${name}(`);
    // Small: the reference goes in the first message of each canvas thread.
    expect(reference.length).toBeLessThan(6000);
  });

});
