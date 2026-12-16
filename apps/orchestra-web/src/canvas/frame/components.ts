/**
 * The built-in components of a canvas, as HTML text. They have the Orchestra look (STYLES, both themes) and use only
 * the data that they get as props. A link of a component calls the `$navigate` action; the host opens the page.
 * No DOM here: the tests run it in Bun.
 */
import { escapeHtml, text, type CanvasLookup } from "@orchestra/orchestra-contract/canvas-markup.ts";
import type { RenderContext } from "./render.ts";

type Props = Record<string, unknown>;
type Component = (props: Props, slot: string, scope: CanvasLookup, ctx: RenderContext) => string;

const e = (value: unknown) => escapeHtml(text(value));
const str = (value: unknown, fallback = "") => (value === undefined || value === null || value === "" ? fallback : text(value));
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : Number(value) || 0);
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const own = (obj: Record<string, unknown>, key: string): unknown => (Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined);

/** The `data-o-on` of the markup (`on:click` on a component), kept on the root element of the component. */
const events = (props: Props) => (typeof props["data-o-on"] === "string" ? ` data-o-on="${e(props["data-o-on"])}"` : "");
const cls = (base: string, props: Props) => `${base}${props.class ? ` ${e(props.class)}` : ""}`;

/** A click that opens an Orchestra page (`$navigate`). */
const navigate = (ctx: RenderContext, target: unknown) => `click:${ctx.on(() => ctx.invoke("$navigate", [target]))}`;

const WORK_STATE_TEXT: Record<string, string> = {
  proposed: "Proposed", ready: "Ready", in_work: "In progress", in_review: "In review", done: "Done", cancelled: "Cancelled",
};
const TONES = new Set(["ok", "warn", "danger", "info", "muted"]);
const tone = (value: unknown, fallback = "muted") => (typeof value === "string" && TONES.has(value) ? value : fallback);

function relTime(value: unknown, now: number): string {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(at)) return "";
  const s = Math.round((now - at) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
const nowOf = (scope: CanvasLookup) => {
  const now = scope("$now");
  return typeof now === "number" ? now : Date.now();
};

// ---------------------------------------------------------------- charts

const SERIES_COLORS = ["var(--o-chart-1)", "var(--o-chart-2)", "var(--o-chart-3)", "var(--o-chart-4)"];

interface Point {
  label: string;
  values: number[];
}

/**
 * `<o-chart type="bar|line" data="{{rows}}" x="start" y="count" label="..." height="160">`. `y` can be a list of keys
 * (`y="{{['done', 'open']}}"`) for more series; `data` can be a list of numbers.
 */
function chartPoints(props: Props): { points: Point[]; series: string[] } {
  const data = Array.isArray(props.data) ? props.data.slice(0, 400) : [];
  const ys = Array.isArray(props.y) ? props.y.map((key) => text(key)) : [str(props.y, "value")];
  const x = str(props.x, "label");
  const points = data.map((row, index) => {
    if (typeof row === "number") return { label: String(index + 1), values: [row] };
    const r = record(row);
    return { label: text(own(r, x) ?? index + 1), values: ys.map((key) => num(own(r, key))) };
  });
  return { points, series: ys };
}

function chart(props: Props): string {
  const { points, series } = chartPoints(props);
  const width = 600;
  const height = Math.min(480, Math.max(80, num(props.height) || 160));
  const top = 12;
  const bottom = 22;
  const plot = height - top - bottom;
  const max = Math.max(1, ...points.flatMap((p) => p.values));
  const label = str(props.label, "Chart");
  const title = `<title>${e(label)}</title>`;
  if (points.length === 0) {
    return `<div class="${cls("o-chart o-empty", props)}"${events(props)}>${e(str(props.empty, "No data yet"))}</div>`;
  }
  const step = width / points.length;
  const y = (value: number) => top + plot - (value / max) * plot;
  let marks = "";
  if (str(props.type, "bar") === "line") {
    series.forEach((_, s) => {
      const coords = points.map((p, i) => `${(i + 0.5) * step},${y(p.values[s] ?? 0)}`);
      marks += `<polyline fill="none" stroke="${SERIES_COLORS[s % 4]}" stroke-width="2" points="${coords.join(" ")}"/>`;
      points.forEach((p, i) => {
        marks += `<circle cx="${(i + 0.5) * step}" cy="${y(p.values[s] ?? 0)}" r="3" fill="${SERIES_COLORS[s % 4]}"><title>${e(p.label)}: ${p.values[s] ?? 0}</title></circle>`;
      });
    });
  } else {
    const band = step * 0.7;
    const each = band / series.length;
    points.forEach((p, i) => {
      p.values.forEach((value, s) => {
        const h = (value / max) * plot;
        marks += `<rect x="${i * step + step * 0.15 + s * each}" y="${top + plot - h}" width="${Math.max(1, each - 1)}" height="${h}" rx="2" fill="${SERIES_COLORS[s % 4]}"><title>${e(p.label)}: ${value}</title></rect>`;
      });
    });
  }
  const every = Math.max(1, Math.ceil(points.length / 8));
  const labels = points
    .map((p, i) => (i % every === 0 ? `<text x="${(i + 0.5) * step}" y="${height - 6}" text-anchor="middle">${e(p.label)}</text>` : ""))
    .join("");
  const axis = `<line x1="0" x2="${width}" y1="${top + plot}" y2="${top + plot}" class="o-axis"/><text x="2" y="${top + 4}" class="o-max">${max}</text>`;
  return `<figure class="${cls("o-chart", props)}"${events(props)}><figcaption>${e(label)}</figcaption>`
    + `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${e(label)}" preserveAspectRatio="none" style="height:${height}px">${title}${axis}${marks}${labels}</svg></figure>`;
}

// ---------------------------------------------------------------- the others

const components: Record<string, Component> = {
  "o-chart": (props) => chart(props),

  "o-stat": (props) =>
    `<div class="${cls(`o-stat o-tone-${tone(props.tone, "info")}`, props)}"${events(props)}><div class="o-stat-label">${e(props.label)}</div>`
    + `<div class="o-stat-value">${e(str(props.value, "–"))}</div>${props.hint !== undefined ? `<div class="o-stat-hint">${e(props.hint)}</div>` : ""}</div>`,

  "o-list": (props, slot) => {
    let rows = slot;
    if (rows.trim() === "" && Array.isArray(props.items)) {
      const key = str(props.text, "title");
      rows = props.items.slice(0, 200).map((item) => `<li class="o-row">${e(typeof item === "object" ? own(record(item), key) : item)}</li>`).join("");
    }
    const empty = rows.trim() === "" ? `<li class="o-empty">${e(str(props.empty, "Nothing here"))}</li>` : "";
    return `<ul class="${cls("o-list", props)}"${events(props)}>${rows}${empty}</ul>`;
  },

  "o-work-item": (props, _slot, scope, ctx) => {
    const item = record(props.item);
    const state = str(own(item, "state"));
    const id = own(item, "id");
    return `<li class="${cls("o-row o-link", props)}" tabindex="0" role="link" data-o-on="${navigate(ctx, { workItem: id })}">`
      + `<span class="o-badge o-state-${e(state)}">${e(WORK_STATE_TEXT[state] ?? state)}</span>`
      + `<span class="o-title">${e(own(item, "title"))}</span>`
      + `<span class="o-meta">${e(relTime(own(item, "updatedAt"), nowOf(scope)))}</span></li>`;
  },

  "o-thread": (props, _slot, scope, ctx) => {
    const thread = record(props.thread);
    const waiting = num(own(thread, "waiting")) > 0;
    const state = str(own(thread, "state"));
    const dot = waiting ? "warn" : state === "open" ? "ok" : "muted";
    const kind = str(own(thread, "kind"), "Chat");
    const stateText = waiting ? "Needs you" : state === "starting" ? "Starting" : state === "archived" ? "Archived" : relTime(own(thread, "lastActivityAt"), nowOf(scope));
    return `<li class="${cls("o-row o-link", props)}" tabindex="0" role="link" data-o-on="${navigate(ctx, { thread: own(thread, "id") })}">`
      + `<span class="o-dot o-tone-${dot}"></span><span class="o-badge">${e(kind)}</span>`
      + `<span class="o-title">${e(own(thread, "title"))}</span><span class="o-meta">${e(stateText)}</span></li>`;
  },

  "o-ask-lead": (props) =>
    `<div class="${cls("o-ask", props)}" data-o-ask="1" role="search"><input name="prompt" autocomplete="off" aria-label="${e(str(props.label, "Ask the lead"))}" placeholder="${e(str(props.prompt, "Ask the lead…"))}">`
    + `<button type="button" data-o-ask-submit="1" class="o-button o-primary">${e(str(props.button, "Ask"))}</button></div>`,

  "o-button": (props, slot) => {
    const variant = props.variant === "primary" ? " o-primary" : props.variant === "ghost" ? " o-ghost" : "";
    return `<button type="button" class="${cls(`o-button${variant}`, props)}"${events(props)}${props.disabled ? " disabled" : ""}>${slot || e(props.label)}</button>`;
  },

  "o-badge": (props, slot) => `<span class="${cls(`o-badge o-tone-${tone(props.tone)}`, props)}"${events(props)}>${slot || e(props.label)}</span>`,

  "o-card": (props, slot) => {
    const title = props.title !== undefined ? `<h2 class="o-card-title">${e(props.title)}${props.meta !== undefined ? `<span class="o-meta">${e(props.meta)}</span>` : ""}</h2>` : "";
    return `<section class="${cls("o-card", props)}"${events(props)}>${title}${slot}</section>`;
  },

  /** A side panel that the canvas defines; `$openPanel('name', props)` shows it, with the props as `$panel.props`. */
  "o-panel": (props, slot, scope, ctx) => {
    const open = record(scope("$panel"));
    if (own(open, "name") !== props.name) return "";
    const close = ctx.on(() => ctx.invoke("$closePanel", []));
    return `<div class="o-panel-backdrop" data-o-on="click:${close}"></div><aside class="${cls("o-panel", props)}" role="dialog" aria-label="${e(str(props.title, "Panel"))}">`
      + `<header><h2>${e(str(props.title))}</h2><button type="button" class="o-button o-ghost" aria-label="Close" data-o-on="click:${close}">×</button></header>${slot}</aside>`;
  },
};

export const COMPONENT_TAGS = Object.keys(components);

export function renderComponent(tag: string, props: Props, slot: string, scope: CanvasLookup, ctx: RenderContext): string | null {
  const component = components[tag];
  return component ? component(props, slot, scope, ctx) : null;
}

/** The look of the components and the page in the frame, after the agreed screens (dark: #17181c, cards #1a1b1f). */
export const STYLES = `
:root{color-scheme:light dark;--o-bg:#ffffff;--o-card:#fafafa;--o-border:#e4e4e7;--o-fg:#18181b;--o-muted:#71717a;--o-accent:#f4f4f5;
--o-primary:#4f46e5;--o-ok:#16a34a;--o-warn:#d97706;--o-danger:#dc2626;--o-info:#2563eb;
--o-chart-1:#6366f1;--o-chart-2:#14b8a6;--o-chart-3:#f59e0b;--o-chart-4:#ec4899}
html.dark{--o-bg:#17181c;--o-card:#1a1b1f;--o-border:#25272c;--o-fg:#e4e4e7;--o-muted:#8b8d93;--o-accent:#222429;
--o-primary:#818cf8;--o-ok:#4ade80;--o-warn:#fbbf24;--o-danger:#f87171;--o-info:#60a5fa}
*{box-sizing:border-box}
html,body{margin:0;background:var(--o-bg);color:var(--o-fg);font:13px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
#root{padding:2px}
a{color:var(--o-primary)}
h1{font-size:18px;margin:0 0 12px}h2{font-size:13px;margin:0}
.o-grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(280px,1fr))}
.o-stack{display:flex;flex-direction:column;gap:12px}
.o-row-flex{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.o-card{background:var(--o-card);border:1px solid var(--o-border);border-radius:10px;padding:12px 14px;min-width:0}
.o-card-title{display:flex;justify-content:space-between;gap:8px;align-items:baseline;font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--o-muted);margin-bottom:8px}
.o-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}
.o-row{display:flex;align-items:center;gap:8px;padding:6px 4px;border-radius:6px;min-width:0}
.o-link{cursor:pointer}.o-link:hover,.o-link:focus-visible{background:var(--o-accent);outline:none}
.o-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.o-meta{color:var(--o-muted);font-size:12px;white-space:nowrap;font-weight:400;text-transform:none;letter-spacing:0}
.o-empty{color:var(--o-muted);padding:6px 4px}
.o-badge{display:inline-flex;align-items:center;border:1px solid var(--o-border);border-radius:999px;padding:0 7px;font-size:11px;line-height:18px;color:var(--o-muted);white-space:nowrap}
.o-dot{width:8px;height:8px;border-radius:50%;flex:none;background:var(--o-muted)}
.o-dot.o-tone-ok{background:var(--o-ok)}.o-dot.o-tone-warn{background:var(--o-warn)}.o-dot.o-tone-danger{background:var(--o-danger)}
.o-badge.o-tone-ok{color:var(--o-ok)}.o-badge.o-tone-warn{color:var(--o-warn)}.o-badge.o-tone-danger{color:var(--o-danger)}.o-badge.o-tone-info{color:var(--o-info)}
.o-state-in_review{color:var(--o-info)}.o-state-in_work{color:var(--o-warn)}.o-state-done{color:var(--o-ok)}.o-state-ready{color:var(--o-fg)}
.o-stat{background:var(--o-card);border:1px solid var(--o-border);border-radius:10px;padding:10px 14px}
.o-stat-label{color:var(--o-muted);font-size:12px}.o-stat-value{font-size:22px;font-weight:600}.o-stat-hint{color:var(--o-muted);font-size:12px}
.o-stat.o-tone-ok .o-stat-value{color:var(--o-ok)}.o-stat.o-tone-warn .o-stat-value{color:var(--o-warn)}.o-stat.o-tone-danger .o-stat-value{color:var(--o-danger)}
.o-button{font:inherit;display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:6px;border:1px solid var(--o-border);background:var(--o-card);color:var(--o-fg);cursor:pointer}
.o-button:hover{background:var(--o-accent)}.o-button:disabled{opacity:.5;cursor:default}
.o-primary{background:var(--o-primary);border-color:var(--o-primary);color:#fff}.o-primary:hover{background:var(--o-primary);opacity:.9}
.o-ghost{border-color:transparent;background:transparent}
.o-ask{display:flex;gap:8px}.o-ask input{flex:1;min-width:0;font:inherit;height:36px;padding:0 12px;border-radius:8px;border:1px solid var(--o-border);background:var(--o-card);color:var(--o-fg)}
.o-ask input:focus{outline:2px solid var(--o-primary);outline-offset:-1px}.o-ask .o-button{height:36px}
.o-chart{margin:0;min-width:0}.o-chart figcaption{color:var(--o-muted);font-size:12px;margin-bottom:4px}.o-chart svg{width:100%;display:block;overflow:visible}
.o-chart text{fill:var(--o-muted);font-size:11px}.o-axis{stroke:var(--o-border)}
.o-segmented{display:inline-flex;border:1px solid var(--o-border);border-radius:6px;overflow:hidden}
.o-segmented button{font:inherit;border:0;background:transparent;color:var(--o-muted);padding:3px 10px;cursor:pointer}
.o-segmented button[aria-pressed="true"]{background:var(--o-accent);color:var(--o-fg)}
.o-panel-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.35)}
.o-panel{position:fixed;top:0;right:0;bottom:0;width:min(420px,100%);background:var(--o-card);border-left:1px solid var(--o-border);padding:14px;overflow:auto}
.o-panel header{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}
.o-error{border:1px solid var(--o-danger);color:var(--o-danger);border-radius:8px;padding:8px 12px;white-space:pre-wrap;font-family:ui-monospace,monospace;font-size:12px}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:5px 6px;border-bottom:1px solid var(--o-border)}th{color:var(--o-muted);font-weight:500;font-size:12px}
`;
