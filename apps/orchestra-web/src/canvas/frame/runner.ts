/**
 * The reactive runner of a canvas (in the frame), in the style of Vue or Alpine.js:
 *
 * ```js
 * export default {
 *   state() { return { lens: "mine" }; },
 *   queries: { threads: { query: "threads", params: (ctx) => ({ who: ctx.state.lens }) }, inbox: "inbox" },
 *   computed: { waiting: (ctx) => ctx.threads.filter((t) => t.waiting > 0).length },
 *   actions: { setLens(ctx, lens) { ctx.state.lens = lens; ctx.save("lens", lens); } },
 * };
 * ```
 *
 * A change of `state` runs the queries whose parameters changed and renders again; new data from the host renders
 * again. A canvas with no script (or no `queries`) watches each of its `needs` with the default parameters, under the
 * query name (`metrics.completedByAgent` is `metrics.completedByAgent` in the markup).
 *
 * No DOM here: the host functions (`RunnerHost`) give the messages and the page; the tests give fakes.
 */
import type { CanvasLookup, CanvasNode } from "@orchestra/orchestra-contract/canvas-markup.ts";
import { escapeHtml } from "@orchestra/orchestra-contract/canvas-markup.ts";
import { renderComponent } from "./components.ts";
import { renderNodes, type FrameEvent, type RenderContext } from "./render.ts";

export type QuerySpec = string | { query: string; params?: Record<string, unknown> | ((ctx: CanvasContext) => Record<string, unknown> | undefined) };

export interface CanvasDefinition {
  state?: () => Record<string, unknown>;
  queries?: Record<string, QuerySpec>;
  computed?: Record<string, (ctx: CanvasContext) => unknown>;
  actions?: Record<string, (ctx: CanvasContext, ...args: unknown[]) => unknown>;
  init?: (ctx: CanvasContext) => unknown;
}

/** What the script gets: the state, the data, the computed values (as properties) and the bridge calls. */
export interface CanvasContext {
  state: Record<string, unknown>;
  readonly loading: Record<string, boolean>;
  readonly errors: Record<string, string>;
  readonly now: number;
  readonly me: { id: string; login: string } | null;
  readonly project: { id: string; name: string } | null;
  askLead(prompt: string, options?: { panel?: boolean }): Promise<unknown>;
  navigate(target: unknown): Promise<unknown>;
  createWorkItem(fields: { title?: string; description?: string }): Promise<unknown>;
  openPanel(name: string, props?: unknown): void;
  closePanel(): void;
  save(key: string, value: unknown): Promise<unknown>;
  query(name: string, params?: Record<string, unknown>): Promise<unknown>;
  [name: string]: unknown;
}

export interface RunnerHost {
  subscribe(name: string, params: unknown): number;
  unsubscribe(sub: number): void;
  call(method: string, args: unknown[]): Promise<unknown>;
  render(html: string, handlers: Map<number, (event: FrameEvent) => void>): void;
  schedule(run: () => void): void;
  error(message: string): void;
}

interface Watch {
  name: string;
  paramsJson: string;
  sub: number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class CanvasRunner {
  private state: Record<string, unknown> = {};
  private readonly results: Record<string, unknown> = {};
  private readonly loading: Record<string, boolean> = {};
  private readonly errors: Record<string, string> = {};
  private readonly watches = new Map<string, Watch>();
  private readonly oneShots = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private computedCache = new Map<string, unknown>();
  private panel: { name: string; props: unknown } | null = null;
  private now = Date.now();
  private me: { id: string; login: string } | null = null;
  private project: { id: string; name: string } | null = null;
  private dirty = false;
  private started = false;
  private readonly ctx: CanvasContext;
  private readonly specs: Record<string, QuerySpec>;

  constructor(private readonly nodes: CanvasNode[], private readonly definition: CanvasDefinition, needs: readonly string[], private readonly host: RunnerHost) {
    this.specs = definition.queries && Object.keys(definition.queries).length > 0
      ? definition.queries
      : Object.fromEntries(needs.map((name) => [name, name]));
    this.ctx = this.makeContext();
  }

  /** The first render: the saved state over the defaults of the script, then `init`. */
  start(init: { state: Record<string, unknown>; now: number; me: { id: string; login: string } | null; project?: { id: string; name: string } }): void {
    this.now = init.now;
    this.me = init.me;
    this.project = init.project ?? null;
    let defaults: Record<string, unknown> = {};
    try {
      defaults = this.definition.state?.() ?? {};
    } catch (error) {
      this.host.error(`state(): ${message(error)}`);
    }
    this.state = this.reactive({ ...defaults, ...init.state });
    this.started = true;
    try {
      this.definition.init?.(this.ctx);
    } catch (error) {
      this.host.error(`init(): ${message(error)}`);
    }
    this.flush();
  }

  /** The data of a watched query (or a one-shot `ctx.query`). */
  onData(sub: number, result: { ok: true; data: unknown } | { ok: false; error: string }): void {
    const once = this.oneShots.get(sub);
    if (once) {
      this.oneShots.delete(sub);
      this.host.unsubscribe(sub);
      if (result.ok) once.resolve(result.data);
      else once.reject(new Error(result.error));
      return;
    }
    for (const [alias, watch] of this.watches) {
      if (watch.sub !== sub) continue;
      this.loading[alias] = false;
      if (result.ok) {
        this.results[alias] = result.data;
        delete this.errors[alias];
      } else {
        this.errors[alias] = result.error;
      }
      this.invalidate();
    }
  }

  setNow(now: number): void {
    this.now = now;
    this.invalidate();
  }

  /** An action by name: a built-in `$` action or an action of the script. */
  invoke(action: string, args: unknown[]): void {
    const result = (() => {
      switch (action) {
        case "$set": this.state[String(args[0])] = args[1]; return undefined;
        case "$save": this.state[String(args[0])] = args[1]; return this.ctx.save(String(args[0]), args[1]);
        case "$navigate": return this.ctx.navigate(args[0]);
        case "$askLead": return this.ctx.askLead(String(args[0] ?? ""), args[1] as { panel?: boolean } | undefined);
        case "$createWorkItem": return this.ctx.createWorkItem((args[0] ?? {}) as { title?: string });
        case "$openPanel": this.ctx.openPanel(String(args[0]), args[1]); return undefined;
        case "$closePanel": this.ctx.closePanel(); return undefined;
      }
      const run = this.definition.actions && Object.prototype.hasOwnProperty.call(this.definition.actions, action) ? this.definition.actions[action] : undefined;
      if (typeof run !== "function") {
        this.host.error(`there is no action "${action}"`);
        return undefined;
      }
      try {
        return run.call(this.ctx, this.ctx, ...args);
      } catch (error) {
        this.host.error(`${action}(): ${message(error)}`);
        return undefined;
      }
    })();
    if (result && typeof (result as Promise<unknown>).then === "function") {
      (result as Promise<unknown>).then(() => this.invalidate(), (error) => this.host.error(`${action}: ${message(error)}`));
    }
  }

  private invalidate(): void {
    if (!this.started || this.dirty) return;
    this.dirty = true;
    this.host.schedule(() => this.flush());
  }

  /** A state object whose changes (deep) render again. */
  private reactive<T extends object>(target: T): T {
    return new Proxy(target, {
      get: (obj, key, receiver) => {
        const value = Reflect.get(obj, key, receiver);
        return value && typeof value === "object" && typeof key === "string" ? this.reactive(value as object) : value;
      },
      set: (obj, key, value) => {
        const changed = Reflect.get(obj, key) !== value;
        Reflect.set(obj, key, value);
        if (changed) this.invalidate();
        return true;
      },
      deleteProperty: (obj, key) => {
        Reflect.deleteProperty(obj, key);
        this.invalidate();
        return true;
      },
    });
  }

  private makeContext(): CanvasContext {
    const runner = this;
    const ctx = {
      get state() { return runner.state; },
      set state(value: Record<string, unknown>) { runner.state = runner.reactive({ ...value }); runner.invalidate(); },
      get loading() { return { ...runner.loading }; },
      get errors() { return { ...runner.errors }; },
      get now() { return runner.now; },
      get me() { return runner.me; },
      get project() { return runner.project; },
      askLead: (prompt: string, options?: { panel?: boolean }) => runner.host.call("askLead", [prompt, options ?? {}]),
      navigate: (target: unknown) => runner.host.call("navigate", [target]),
      createWorkItem: (fields: unknown) => runner.host.call("createWorkItem", [fields ?? {}]),
      openPanel: (name: string, props?: unknown) => { runner.panel = { name, props: props ?? null }; runner.invalidate(); },
      closePanel: () => { runner.panel = null; runner.invalidate(); },
      save: (key: string, value: unknown) => runner.host.call("state.save", [key, value]),
      query: (name: string, params?: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
        const sub = runner.host.subscribe(name, params ?? {});
        runner.oneShots.set(sub, { resolve, reject });
      }),
    } as CanvasContext;
    for (const alias of Object.keys(this.specs)) {
      if (alias in ctx) continue;
      Object.defineProperty(ctx, alias, { get: () => this.results[alias], enumerable: true });
    }
    for (const name of Object.keys(this.definition.computed ?? {})) {
      if (name in ctx) continue;
      Object.defineProperty(ctx, name, { get: () => this.computed(name), enumerable: true });
    }
    return ctx;
  }

  private computed(name: string): unknown {
    if (this.computedCache.has(name)) return this.computedCache.get(name);
    this.computedCache.set(name, undefined); // a cycle reads undefined
    let value: unknown;
    try {
      value = this.definition.computed![name]!(this.ctx);
    } catch (error) {
      this.host.error(`computed ${name}: ${message(error)}`);
    }
    this.computedCache.set(name, value);
    return value;
  }

  /** Watch each query with its current parameters: a new subscription when they changed. */
  private syncQueries(): void {
    for (const [alias, spec] of Object.entries(this.specs)) {
      const name = typeof spec === "string" ? spec : spec.query;
      let params: unknown = {};
      if (typeof spec !== "string" && spec.params !== undefined) {
        try {
          params = typeof spec.params === "function" ? spec.params(this.ctx) ?? {} : spec.params;
        } catch (error) {
          this.host.error(`params of ${alias}: ${message(error)}`);
          continue;
        }
      }
      const paramsJson = JSON.stringify(params);
      const current = this.watches.get(alias);
      if (current && current.name === name && current.paramsJson === paramsJson) continue;
      if (current) this.host.unsubscribe(current.sub);
      this.loading[alias] = true;
      this.watches.set(alias, { name, paramsJson, sub: this.host.subscribe(name, params) });
    }
  }

  private scope(): CanvasLookup {
    const tree: Record<string, unknown> = {};
    for (const alias of Object.keys(this.specs)) {
      const parts = alias.split(".");
      let node = tree;
      for (const part of parts.slice(0, -1)) node = (node[part] ??= {}) as Record<string, unknown>;
      node[parts[parts.length - 1]!] = this.results[alias];
    }
    return (name) => {
      switch (name) {
        case "$now": return this.now;
        case "$panel": return this.panel;
        case "$me": return this.me;
        case "$project": return this.project;
        case "$loading": return this.loading;
        case "$errors": return this.errors;
        case "state": return this.state;
      }
      if (Object.prototype.hasOwnProperty.call(this.state, name)) return this.state[name];
      if (this.definition.computed && Object.prototype.hasOwnProperty.call(this.definition.computed, name)) return this.computed(name);
      if (Object.prototype.hasOwnProperty.call(tree, name)) return tree[name];
      return undefined;
    };
  }

  /** Run the queries that changed, then render. */
  flush(): void {
    this.dirty = false;
    this.computedCache = new Map();
    this.syncQueries();
    const handlers = new Map<number, (event: FrameEvent) => void>();
    let next = 1;
    const ctx: RenderContext = {
      on: (handler) => {
        const id = next++;
        handlers.set(id, handler);
        return id;
      },
      invoke: (action, args) => this.invoke(action, args),
      component: (tag, props, slot, scope) => renderComponent(tag, props, slot, scope, ctx),
    };
    let html: string;
    try {
      html = renderNodes(this.nodes, this.scope(), ctx);
    } catch (error) {
      this.host.error(`render: ${message(error)}`);
      html = `<div class="o-error">This canvas could not render: ${escapeHtml(message(error))}</div>`;
    }
    this.host.render(html, handlers);
  }
}
