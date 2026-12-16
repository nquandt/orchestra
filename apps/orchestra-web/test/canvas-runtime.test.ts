// The frame runtime without a browser: the renderer, the components and the reactive runner.
import { describe, expect, test } from "bun:test";
import { parseCanvasMarkup, type CanvasNode } from "@orchestra/orchestra-contract/canvas-markup.ts";
import { validateCanvas } from "@orchestra/orchestra-contract";
import { BUILTIN_CANVAS, STARTER_CANVAS } from "../src/canvas/builtin.ts";
import { renderComponent } from "../src/canvas/frame/components.ts";
import { renderNodes, type FrameEvent, type RenderContext } from "../src/canvas/frame/render.ts";
import { CanvasRunner, type CanvasDefinition, type RunnerHost } from "../src/canvas/frame/runner.ts";

const nodes = (markup: string): CanvasNode[] => {
  const parsed = parseCanvasMarkup(markup);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.nodes;
};

function context() {
  const handlers = new Map<number, (event: FrameEvent) => void>();
  const invoked: { action: string; args: unknown[] }[] = [];
  let next = 1;
  const ctx: RenderContext = {
    on: (handler) => { handlers.set(next, handler); return next++; },
    invoke: (action, args) => invoked.push({ action, args }),
    component: (tag, props, slot, scope) => renderComponent(tag, props, slot, scope, ctx),
  };
  return { ctx, handlers, invoked };
}

const render = (markup: string, values: Record<string, unknown>) => {
  const c = context();
  const html = renderNodes(nodes(markup), (name) => (Object.prototype.hasOwnProperty.call(values, name) ? values[name] : undefined), c.ctx);
  return { html, ...c };
};

describe("the renderer", () => {
  test("data is escaped in text and attributes", () => {
    const { html } = render(`<p title="{{ t }}">{{ t }}</p>`, { t: `<img src=x onerror="alert(1)">"&` });
    expect(html).toBe(`<p title="&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&quot;&amp;">&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&quot;&amp;</p>`);
  });

  test("a script URL from the data is dropped, and so is an event attribute", () => {
    const { html } = render(`<a href="{{ url }}">x</a><a href="{{ ok }}">y</a>`, { url: " JaVaScRiPt:alert(1)", ok: "#top" });
    expect(html).toBe(`<a>x</a><a href="#top">y</a>`);
  });

  test("handlers become ids, and run with the values of the event", () => {
    const { html, handlers, invoked } = render(`<input on:input="$set('q', $value)"><for each="rows" as="r"><button on:click="pick(r.id)">{{ r.id }}</button></for>`, { rows: [{ id: "a" }, { id: "b" }] });
    expect(html).toBe(`<input data-o-on="input:1"><button data-o-on="click:2">a</button><button data-o-on="click:3">b</button>`);
    handlers.get(1)!({ value: "hello" });
    handlers.get(3)!({});
    expect(invoked).toEqual([{ action: "$set", args: ["q", "hello"] }, { action: "pick", args: ["b"] }]);
  });

  test("if, else and for with an index", () => {
    const markup = `<if test="$len(xs) == 0">none</if><else><for each="xs" as="x" index="i">{{ i }}:{{ x }} </for></else>`;
    expect(render(markup, { xs: [] }).html).toBe("none");
    expect(render(markup, { xs: ["a", "b"] }).html).toBe("0:a 1:b ");
  });

  test("a prototype key is refused, and only own properties are read", () => {
    for (const key of ["constructor", "__proto__", "prototype"]) expect(parseCanvasMarkup(`{{ o.${key} }}`).ok).toBe(false);
    expect(render(`{{ o.toString }}{{ o.a }}`, { o: { a: 1 } }).html).toBe("1");
  });
});

describe("the components", () => {
  test("o-chart draws SVG bars and lines with a label", () => {
    const rows = [{ start: "2026-11-30", count: 2 }, { start: "2026-12-07", count: 5 }];
    const bar = render(`<o-chart type="bar" data="{{ rows }}" x="start" y="count" label="Done"></o-chart>`, { rows }).html;
    expect(bar).toContain(`<svg viewBox="0 0 600 160" role="img" aria-label="Done"`);
    expect(bar.match(/<rect /g)).toHaveLength(2);
    expect(bar).toContain(">Nov 30</text>");
    expect(bar).toContain(">Dec 7</text>");
    const line = render(`<o-chart type="line" data="{{ rows }}" x="start" y="{{ ['count', 'other'] }}"></o-chart>`, { rows }).html;
    expect(line.match(/<polyline /g)).toHaveLength(2);
    expect(render(`<o-chart data="{{ none }}" empty="Nothing"></o-chart>`, {}).html).toContain("Nothing");
  });

  test("o-thread and o-work-item open their page with $navigate", () => {
    const { html, handlers, invoked } = render(`<o-thread thread="{{ t }}"></o-thread><o-work-item item="{{ w }}"></o-work-item>`, {
      t: { id: "t1", title: "<b>Plan</b>", state: "open", kind: "Quick", waiting: 1 },
      w: { id: "w1", title: "Fix", state: "in_review" },
    });
    expect(html).toContain("&lt;b&gt;Plan&lt;/b&gt;");
    expect(html).toContain("Needs you");
    expect(html).toContain("In review");
    for (const handler of handlers.values()) handler({});
    expect(invoked).toEqual([{ action: "$navigate", args: [{ thread: "t1" }] }, { action: "$navigate", args: [{ workItem: "w1" }] }]);
  });
  test("o-status renders a state glyph and escapes its visible label", () => {
    const html = render(`<o-status state="in-review" size="14"></o-status><o-status state="done" label="{{ label }}"></o-status><o-status state="running" time="{{ startedAt }}" width="112"></o-status>`, {
      label: "Done & confirmed", startedAt: "2026-12-16T12:00:00.000Z", $now: Date.parse("2026-12-16T12:04:00.000Z"),
    }).html;
    expect(html).toContain('width="14" height="14"');
    expect(html).toContain('aria-label="In review"');
    expect(html).toContain("color:var(--o-violet)");
    expect(html).toContain('aria-label="Done &amp; confirmed"');
    expect(html).toContain("<span>Done &amp; confirmed</span>");
    expect(html).toContain("<span>Running 4 min</span>");
  });

  test("built-in Overview markup validates with its canvas controls", () => {
    expect(validateCanvas(BUILTIN_CANVAS).ok).toBe(true);
  });

  test("o-ask-lead is not a form (the sandbox has no allow-forms, so a form would never submit)", () => {
    const { html } = render(`<o-ask-lead prompt="Ask the {{ p }} lead…"></o-ask-lead>`, { p: "<x>" });
    expect(html).not.toContain("<form");
    expect(html).toContain('data-o-ask-submit="1"');
    expect(html).toContain('placeholder="Ask the &lt;x&gt; lead…"');
  });

  test("o-panel shows only when it is open", () => {
    const markup = `<o-panel name="detail" title="Detail">{{ $panel.props.id }}</o-panel>`;
    expect(render(markup, { $panel: null }).html).toBe("");
    expect(render(markup, { $panel: { name: "detail", props: { id: "x" } } }).html).toContain(">x</aside>");
  });
});

function fakeHost() {
  const subs: { sub: number; name: string; params: unknown; open: boolean }[] = [];
  const calls: { method: string; args: unknown[] }[] = [];
  const errors: string[] = [];
  const queue: (() => void)[] = [];
  let html = "";
  let handlers = new Map<number, (event: FrameEvent) => void>();
  let next = 1;
  const host: RunnerHost = {
    subscribe: (name, params) => { subs.push({ sub: next, name, params, open: true }); return next++; },
    unsubscribe: (sub) => { const s = subs.find((x) => x.sub === sub); if (s) s.open = false; },
    call: async (method, args) => { calls.push({ method, args }); return null; },
    render: (out, map) => { html = out; handlers = map; },
    schedule: (run) => queue.push(run),
    error: (message) => errors.push(message),
  };
  const drain = () => { while (queue.length) queue.shift()!(); };
  return { host, subs, calls, errors, drain, html: () => html, handlers: () => handlers };
}

describe("the runner", () => {
  test("a markup-only canvas watches its needs with the default parameters", () => {
    const h = fakeHost();
    const runner = new CanvasRunner(nodes(`<for each="workItems" as="w">{{ w.title }};</for>`), {}, ["workItems"], h.host);
    runner.start({ state: {}, now: 0, me: null });
    expect(h.subs.map((s) => [s.name, s.params])).toEqual([["workItems", {}]]);
    runner.onData(1, { ok: true, data: [{ title: "a" }, { title: "b" }] });
    h.drain();
    expect(h.html()).toBe("a;b;");
  });

  test("a state change runs the query again with the new parameters", () => {
    const h = fakeHost();
    const definition: CanvasDefinition = {
      state: () => ({ lens: "mine" }),
      queries: { threads: { query: "threads", params: (ctx) => ({ who: ctx.state.lens }) } },
      computed: { count: (ctx) => (ctx.threads as unknown[] | undefined)?.length ?? 0 },
    };
    const runner = new CanvasRunner(nodes(`<button on:click="$save('lens', 'all')">{{ lens }} {{ count }}</button>`), definition, ["threads"], h.host);
    runner.start({ state: {}, now: 0, me: null });
    expect(h.html()).toBe(`<button data-o-on="click:1">mine 0</button>`);
    runner.onData(1, { ok: true, data: [1, 2] });
    h.drain();
    expect(h.html()).toContain("mine 2");
    h.handlers().get(1)!({});
    h.drain();
    expect(h.subs.map((s) => [s.name, s.params, s.open])).toEqual([["threads", { who: "mine" }, false], ["threads", { who: "all" }, true]]);
    expect(h.calls).toEqual([{ method: "state.save", args: ["lens", "all"] }]);
    expect(h.html()).toContain("all");
  });

  test("the saved state wins over the defaults of the script", () => {
    const h = fakeHost();
    const runner = new CanvasRunner(nodes(`{{ lens }}`), { state: () => ({ lens: "mine" }) }, [], h.host);
    runner.start({ state: { lens: "all" }, now: 0, me: null });
    expect(h.html()).toBe("all");
  });

  test("actions of the script and the bridge calls; an unknown action is an error", async () => {
    const h = fakeHost();
    const definition: CanvasDefinition = {
      actions: {
        draft(ctx, title) { return ctx.createWorkItem({ title: String(title) }); },
        boom() { throw new Error("no"); },
      },
    };
    const runner = new CanvasRunner(nodes(`x`), definition, [], h.host);
    runner.start({ state: {}, now: 0, me: null });
    runner.invoke("draft", ["Fix CI"]);
    runner.invoke("$askLead", ["Why?"]);
    runner.invoke("$navigate", ["inbox"]);
    runner.invoke("boom", []);
    runner.invoke("toString", []);
    expect(h.calls).toEqual([
      { method: "createWorkItem", args: [{ title: "Fix CI" }] },
      { method: "askLead", args: ["Why?", {}] },
      { method: "navigate", args: ["inbox"] },
    ]);
    expect(h.errors).toEqual(["boom(): no", 'there is no action "toString"']);
  });

  test("panels open and close", () => {
    const h = fakeHost();
    const runner = new CanvasRunner(nodes(`<o-panel name="p" title="P">{{ $panel.props }}</o-panel>`), {}, [], h.host);
    runner.start({ state: {}, now: 0, me: null });
    expect(h.html()).toBe("");
    runner.invoke("$openPanel", ["p", "hello"]);
    h.drain();
    expect(h.html()).toContain("hello");
    runner.invoke("$closePanel", []);
    h.drain();
    expect(h.html()).toBe("");
  });

  test("the built-in Overview is a valid canvas and renders before and after its data", () => {
    expect(validateCanvas(BUILTIN_CANVAS).ok).toBe(true);
    expect(validateCanvas(STARTER_CANVAS).ok).toBe(true);
    const h = fakeHost();
    const definition = new Function(`const globalThis = {}; ${BUILTIN_CANVAS.script!.replace("export default", "globalThis.d =")}; return globalThis.d;`)() as CanvasDefinition;
    const runner = new CanvasRunner(nodes(BUILTIN_CANVAS.markup), definition, BUILTIN_CANVAS.needs, h.host);
    runner.start({ state: {}, now: Date.parse("2026-12-15T12:00:00Z"), me: { id: "u1", login: "dev" }, project: { id: "p1", name: "Platform" } });
    expect(h.errors).toEqual([]);
    expect(h.html()).toContain("Ask the Platform lead");
    expect(h.html()).toContain("My threads");
    const sub = (name: string) => h.subs.find((s) => s.name === name && s.open)!.sub;
    expect(h.subs.find((s) => s.name === "threads")!.params).toEqual({ who: "mine", limit: 8 });
    expect(h.subs.find((s) => s.name === "workItems")!.params).toEqual({ state: "ready", limit: 8 });
    runner.onData(sub("threads"), { ok: true, data: [{ id: "t1", title: "Release plan", state: "open", kind: "Work", waiting: 1 }] });
    runner.onData(sub("workItems"), { ok: true, data: [{ id: "w-ready", title: "Ready canvas item", state: "ready", updatedAt: "2026-12-15T11:00:00Z" }] });
    runner.onData(sub("pullRequests"), { ok: true, data: [{ url: "u", repository: "org/app", repositoryName: "app", number: 4, title: "Fix", active: true, itemId: "w1" }, { url: "v", repository: "org/app", repositoryName: "app", number: 5, title: "Old", active: false, itemId: "w2" }] });
    runner.onData(sub("repoHealth"), { ok: true, data: [{ repo: "org/app", name: "app", verified: true, openPullRequests: 1 }] });
    runner.onData(sub("metrics.completedByAgent"), { ok: true, data: { total: 3, buckets: [{ start: "2026-12-07", count: 3 }] } });
    h.drain();
    const html = h.html();
    expect(h.errors).toEqual([]);
    expect(html).toContain("Release plan");
    expect(html).toContain("Ready canvas item");
    expect(html).toContain("Ready");
    expect(html).toContain("app");
    expect(html).not.toContain("Old");
    expect(html).toContain("3 items");
    expect(html).toContain("Last 8 weeks");
    expect(html).toContain("Needs you");
    expect(html).toContain("In review");
    expect(html).toContain("o-status o-status-glyph");
    expect(html).toContain("<rect ");
    // The lens.
    const everyone = [...h.handlers().entries()].find(([id]) => html.includes(`data-o-on="click:${id}">Everyone`));
    everyone![1]({});
    h.drain();
    expect(h.subs.filter((s) => s.name === "threads").at(-1)!.params).toEqual({ who: "all", limit: 8 });
    expect(h.calls).toContainEqual({ method: "state.save", args: ["lens", "all"] });
  });
});
