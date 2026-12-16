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
const STATUS_TEXT: Record<string, string> = {
  "needs-you": "Needs you", proposed: "Proposed", running: "Running", "in-review": "In review", ready: "Ready", done: "Done", failed: "Failed", cancelled: "Cancelled",
};
const STATUS_GLYPHS: Record<string, { color: string; svg: string }> = {
  "needs-you": { color: "var(--o-warn)", svg: `<circle cx="6" cy="6" r="4" fill="currentColor"/>` },
  proposed: { color: "var(--o-warn)", svg: `<circle cx="6" cy="6" r="4" fill="currentColor"/>` },
  running: { color: "var(--o-info)", svg: `<circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6 3a3 3 0 0 1 0 6z" fill="currentColor"/>` },
  "in-review": { color: "var(--o-violet)", svg: `<circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M6 1.25a4.75 4.75 0 1 1-4.75 4.75H6z" fill="currentColor"/>` },
  ready: { color: "var(--o-muted)", svg: `<circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" stroke-width="1.5"/>` },
  done: { color: "var(--o-ok)", svg: `<circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="m4 6.1 1.4 1.4L8 4.8" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>` },
  failed: { color: "var(--o-danger)", svg: `<circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="m4.4 4.4 3.2 3.2M7.6 4.4 4.4 7.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>` },
  cancelled: { color: "var(--o-danger)", svg: `<circle cx="6" cy="6" r="4.75" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="m4.4 4.4 3.2 3.2M7.6 4.4 4.4 7.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>` },
};
const TONES: Record<string, true> = { ok: true, warn: true, danger: true, info: true, muted: true };
const tone = (value: unknown, fallback = "muted") => (typeof value === "string" && TONES[value] ? value : fallback);

function statusSvg(state: string, size: number): string {
  const glyph = STATUS_GLYPHS[state] ?? STATUS_GLYPHS.ready!;
  const px = Math.max(12, Math.min(16, size));
  return `<svg width="${px}" height="${px}" viewBox="0 0 12 12" aria-hidden="true" style="flex:none;color:${glyph.color}">${glyph.svg}</svg>`;
}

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
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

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
    const rawLabel = text(own(r, x) ?? index + 1);
    const date = /^\d{4}-(\d{2})-(\d{2})$/.exec(rawLabel);
    const month = date ? MONTHS[Number(date[1]) - 1] : undefined;
    const label = date && month ? `${month} ${Number(date[2])}` : rawLabel;
    return { label, values: ys.map((key) => num(own(r, key))) };
  });
  return { points, series: ys };
}

function chart(props: Props): string {
  const { points, series } = chartPoints(props);
  const width = 600;
  const height = Math.min(480, Math.max(80, num(props.height) || 160));
  const top = 16;
  const bottom = 18;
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
        const color = series.length === 1 && i === points.length - 1 ? "var(--o-primary)" : SERIES_COLORS[s % 4];
        marks += `<rect x="${i * step + step * 0.15 + s * each}" y="${top + plot - h}" width="${Math.max(1, each - 1)}" height="${h}" rx="2" fill="${color}"><title>${e(p.label)}: ${value}</title></rect>`;
        marks += `<text class="o-count" x="${(i + 0.5) * step}" y="${top + plot - h - 5}" text-anchor="middle">${value}</text>`;
      });
    });
  }
  const every = Math.max(1, Math.ceil(points.length / 8));
  const labels = points
    .map((p, i) => (i % every === 0 ? `<text x="${(i + 0.5) * step}" y="${height - 6}" text-anchor="middle">${e(p.label)}</text>` : ""))
    .join("");
  const axis = "";
  return `<figure class="${cls("o-chart", props)}"${events(props)}><figcaption>${e(label)}</figcaption>`
    + `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${e(label)}" preserveAspectRatio="none" style="height:${height}px">${title}${axis}${marks}${labels}</svg></figure>`;
}

// ---------------------------------------------------------------- the others

const components: Record<string, Component> = {
  "o-chart": (props) => chart(props),

  "o-status": (props, _slot, scope) => {
    const state = str(props.state, "ready");
    const hasLabel = props.label !== undefined;
    const startedAt = typeof props.time === "string" ? Date.parse(props.time) : NaN;
    const minutes = Number.isFinite(startedAt) ? Math.max(1, Math.floor((nowOf(scope) - startedAt) / 60_000)) : 0;
    const duration = minutes ? `${minutes < 60 ? minutes : Math.floor(minutes / 60)} ${minutes < 60 ? "min" : "h"}` : "";
    const showLabel = hasLabel || (state === "running" && duration !== "");
    const label = hasLabel ? str(props.label) : state === "running" && duration ? `Running ${duration}` : STATUS_TEXT[state] ?? WORK_STATE_TEXT[state] ?? state;
    const size = Math.max(12, Math.min(16, num(props.size) || 12));
    const width = num(props.width);
    return `<span class="o-status ${showLabel ? "o-status-labeled" : "o-status-glyph"}" role="img" aria-label="${e(label)}"${width > 0 ? ` style="width:${width}px"` : ""}>`
      + `${statusSvg(state, size)}${showLabel ? `<span>${e(label)}</span>` : ""}</span>`;
  },

  "o-repo-icon": () => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--o-faint)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:none"><circle cx="6" cy="5" r="2.5"/><circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 7.5v9M18 10.5c0 4-6 3-12 6"/></svg>`,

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
    const status = state === "in_work" ? "running" : state === "in_review" ? "in-review" : state === "done" ? "done" : state === "cancelled" ? "cancelled" : state === "proposed" ? "proposed" : "ready";
    const label = WORK_STATE_TEXT[state] ?? state;
    const id = own(item, "id");
    return `<li class="${cls("o-row o-link", props)}" tabindex="0" role="link" data-o-on="${navigate(ctx, { workItem: id })}">`
      + `<span class="o-status o-status-glyph" role="img" aria-label="${e(label)}">${statusSvg(status, 14)}</span>`
      + `<span class="o-title">${e(own(item, "title"))}</span>`
      + `<span class="o-meta o-time">${e(relTime(own(item, "updatedAt"), nowOf(scope)))}</span>`
      + `<span class="o-status o-status-labeled" role="img" aria-label="${e(label)}">${statusSvg(status, 12)}<span>${e(label)}</span></span></li>`;
  },

  "o-thread": (props, _slot, scope, ctx) => {
    const thread = record(props.thread);
    const waiting = num(own(thread, "waiting")) > 0;
    const state = str(own(thread, "state"));
    const running = num(own(thread, "running")) > 0;
    const status = waiting ? "needs-you" : state === "starting" || running ? "running" : state === "archived" ? "cancelled" : "ready";
    const label = waiting ? "Needs you" : state === "starting" ? "Starting" : state === "archived" ? "Archived" : running ? "Running" : "Ready";
    const kind = str(own(thread, "kind"), "Quick");
    const kindIcon = kind === "Quick"
      ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 3 5 14h6l-1 7 8-11h-6z"/></svg>`
      : `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 8 12 3.5 3.5 8v8l8.5 4.5 8.5-4.5z"/><path d="M3.5 8 12 12.5 20.5 8M12 12.5v8"/></svg>`;
    return `<li class="${cls("o-row o-link", props)}" tabindex="0" role="link" data-o-on="${navigate(ctx, { thread: own(thread, "id") })}">`
      + `<span class="o-status o-status-glyph" role="img" aria-label="${e(label)}">${statusSvg(status, 14)}</span>`
      + `<span class="o-title">${e(own(thread, "title"))}</span><span class="o-kind">${kindIcon}${e(kind)}</span>`
      + `<span class="o-meta o-time">${e(relTime(own(thread, "lastActivityAt"), nowOf(scope)))}</span>`
      + `<span class="o-status o-status-labeled o-thread-state" role="img" aria-label="${e(label)}">${statusSvg(status, 12)}<span>${e(label)}</span></span></li>`;
  },


  "o-ask-lead": (props) => {
    const label = str(props.button, "Ask");
    return `<div class="${cls("o-ask", props)}" data-o-ask="1" role="search"><input name="prompt" autocomplete="off" aria-label="${e(str(props.label, "Ask the lead"))}" placeholder="${e(str(props.prompt, "Ask the lead…"))}">`
      + `<button type="button" data-o-ask-submit="1" class="o-button o-ask-send" aria-label="${e(label)}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button></div>`;
  },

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

/** v4.4 palette and shared components for built-in and custom canvas pages. */
export const STYLES = `
:root{color-scheme:light;--o-bg:#FFFFFF;--o-canvas:#F4F4F6;--o-card:#FFFFFF;--o-border:#E7E8EB;--o-input:#D6D8DD;--o-field:#F4F5F7;--o-field-hover:#E9EAEE;--o-segment-on:#FFFFFF;--o-fg:#18191C;--o-muted:#51545C;--o-faint:#62656E;--o-accent:#EDEEF1;--o-selection:#E8EAEE;--o-ring:#3D5CC2;
--o-primary:#3D5CC2;--o-ok:#2B7348;--o-warn:#8F5B06;--o-danger:#B4372E;--o-info:#3353B8;--o-violet:#6B4BBE;--o-link:#3353B8;
--o-chart-1:#D6D8DD;--o-chart-2:#1C726C;--o-chart-3:#8F5B06;--o-chart-4:#A3346C}
html.dark{color-scheme:dark;--o-bg:#131417;--o-canvas:#0C0D0F;--o-card:#18191C;--o-border:#232429;--o-input:#30323A;--o-field:#1A1B1F;--o-field-hover:#26282E;--o-segment-on:#2B2D34;--o-fg:#E4E5E8;--o-muted:#A0A3AB;--o-faint:#8E919A;--o-accent:#1E1F23;--o-selection:#22252C;--o-ring:#7B98E6;
--o-primary:#4A6BD0;--o-ok:#6DBE8C;--o-warn:#DDB063;--o-danger:#EC8B82;--o-info:#8DA9EE;--o-violet:#B49EEB;--o-link:#8DA9EE;
--o-chart-1:#30323A;--o-chart-2:#5EC2BB;--o-chart-3:#DDB063;--o-chart-4:#E38EBB}
*{box-sizing:border-box}
html,body{margin:0;background:var(--o-bg);color:var(--o-fg);font:13px/20px Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
#root{padding:0}
a{color:var(--o-link);text-decoration:none}a:hover{text-decoration:underline}
h1{font-size:18px;margin:0 0 12px}h2{font-size:13px;margin:0}
.o-grid{display:grid;align-items:start;gap:48px;grid-template-columns:repeat(2,minmax(0,1fr))}
@media(max-width:800px){.o-grid{grid-template-columns:minmax(0,1fr);gap:32px}}
.o-overview{display:flex;flex-direction:column;min-width:0}
.o-section{min-width:0}
.o-section-actions{display:inline-flex;align-items:center;gap:12px;margin-left:auto}
.o-section-link{display:inline-flex;align-items:center;margin-left:auto;border:0;padding:0;background:transparent;color:var(--o-link);font:400 12px/16px Inter,ui-sans-serif,system-ui,sans-serif;cursor:pointer;white-space:nowrap}
.o-section-actions .o-section-link{margin-left:0}
.o-section-meta{margin-left:auto;color:var(--o-faint);font-size:12px;line-height:16px;font-weight:400;white-space:nowrap}
.o-stack{display:flex;flex-direction:column;gap:12px}
.o-row-flex{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.o-card{background:var(--o-card);border:1px solid var(--o-border);border-radius:8px;padding:12px;min-width:0}
.o-card-title{display:flex;align-items:center;gap:8px;height:32px;padding:0 0 8px;border-bottom:1px solid var(--o-border);color:var(--o-fg);font-size:13px;line-height:20px;font-weight:500;letter-spacing:0;text-transform:none;margin:0}
.o-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;min-width:0}
.o-row{display:flex;align-items:center;gap:8px;height:36px;padding:0;border-bottom:1px solid var(--o-border);min-width:0}
.o-branch{width:64px;flex:none;text-align:right;font-family:ui-monospace,"Cascadia Code",monospace}
.o-link{cursor:pointer}.o-link:hover{background:var(--o-accent)}.o-link:focus-visible{outline:2px solid var(--o-ring);outline-offset:2px}
.o-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--o-fg)}
.o-meta{color:var(--o-faint);font-size:12px;line-height:16px;white-space:nowrap;font-weight:400;text-transform:none;letter-spacing:0}
.o-time{width:40px;flex:none;text-align:right}
.o-kind{display:inline-flex;align-items:center;gap:5px;color:var(--o-muted);font-size:12px;line-height:16px;white-space:nowrap;flex:none}
.o-kind svg{flex:none;color:var(--o-faint)}
.o-status{display:inline-flex;align-items:center;gap:6px;color:var(--o-muted);font-size:12px;line-height:16px;font-weight:500;white-space:nowrap;flex:none;min-width:0}
.o-status-glyph{width:14px;height:20px;justify-content:center}
.o-status-labeled>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.o-row>.o-status-labeled{width:112px}
.o-row>.o-thread-state{width:88px}
.o-empty{color:var(--o-faint);padding:6px 0}
.o-badge{display:inline-flex;align-items:center;border:0;border-radius:4px;padding:0;font-size:12px;line-height:16px;color:var(--o-muted);white-space:nowrap}
.o-dot{width:6px;height:6px;border-radius:50%;flex:none;background:var(--o-muted)}
.o-dot.o-tone-ok{background:var(--o-ok)}.o-dot.o-tone-warn{background:var(--o-warn)}.o-dot.o-tone-danger{background:var(--o-danger)}
.o-badge.o-tone-ok{color:var(--o-ok)}.o-badge.o-tone-warn{color:var(--o-warn)}.o-badge.o-tone-danger{color:var(--o-danger)}.o-badge.o-tone-info{color:var(--o-info)}
.o-stat{background:var(--o-card);border:1px solid var(--o-border);border-radius:8px;padding:10px 12px}
.o-stat-label{color:var(--o-muted);font-size:12px}.o-stat-value{font-size:22px;font-weight:500}.o-stat-hint{color:var(--o-muted);font-size:12px}
.o-stat.o-tone-ok .o-stat-value{color:var(--o-ok)}.o-stat.o-tone-warn .o-stat-value{color:var(--o-warn)}.o-stat.o-tone-danger .o-stat-value{color:var(--o-danger)}
.o-button{font:inherit;display:inline-flex;align-items:center;justify-content:center;gap:6px;height:28px;padding:0 10px;border-radius:6px;border:1px solid var(--o-input);background:transparent;color:var(--o-fg);cursor:pointer}
.o-button:hover{background:var(--o-accent)}.o-button:disabled{opacity:.5;cursor:default}
.o-primary{background:var(--o-primary);border-color:var(--o-primary);color:#fff}.o-primary:hover{background:var(--o-primary);opacity:.9}
.o-ghost{border-color:transparent;background:transparent;color:var(--o-muted)}
.o-ask{display:flex;align-items:center;gap:8px;height:40px;padding:0 6px 0 12px;border:1px solid var(--o-input);border-radius:6px;background:var(--o-field)}
.o-ask:focus-within{border-color:var(--o-muted)}.o-ask input{flex:1;min-width:0;height:38px;padding:0;background:transparent;border:0;outline:none;color:var(--o-fg);font:inherit}
.o-ask input::placeholder{color:var(--o-faint)}.o-ask .o-ask-send{width:28px;height:28px;padding:0;border:0;border-radius:6px;background:var(--o-field-hover);color:var(--o-faint)}
.o-ask .o-ask-send:hover{color:var(--o-fg)}.o-ask .o-ask-send svg{flex:none}
.o-ask-hints{padding:8px 12px 0;color:var(--o-faint);font-size:12px;line-height:16px}
.o-ask-hints button{padding:0;border:0;background:transparent;color:var(--o-link);font:inherit;cursor:pointer}.o-ask-hints button:hover{text-decoration:underline}
.o-chart{margin:0;min-width:0}.o-chart figcaption{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}.o-chart svg{width:100%;display:block;overflow:visible}
.o-chart text{fill:var(--o-faint);font-size:11px}.o-chart .o-count{fill:var(--o-fg)}
.o-segmented{display:inline-flex;align-items:center;gap:2px;height:28px;padding:2px;border:1px solid var(--o-border);border-radius:6px;background:var(--o-field);flex:none}
.o-segmented button{height:22px;padding:0 8px;border:0;border-radius:4px;background:transparent;color:var(--o-muted);font:500 12px/16px Inter,ui-sans-serif,system-ui,sans-serif;cursor:pointer}
.o-segmented button[aria-pressed="true"]{background:var(--o-segment-on);color:var(--o-fg);box-shadow:0 0 0 1px var(--o-input),0 1px 1px rgba(16,18,24,.04)}
html.dark .o-segmented button[aria-pressed="true"]{box-shadow:none}
.o-panel-backdrop{position:fixed;inset:0;background:rgba(0,0,0,.35)}
.o-panel{position:fixed;top:0;right:0;bottom:0;width:min(420px,100%);background:var(--o-card);border-left:1px solid var(--o-border);padding:14px;overflow:auto}
.o-panel header{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px}
.o-error{border:1px solid var(--o-danger);color:var(--o-danger);border-radius:6px;padding:8px 12px;white-space:pre-wrap;font-family:ui-monospace,monospace;font-size:12px}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:5px 6px;border-bottom:1px solid var(--o-border)}th{color:var(--o-muted);font-weight:500;font-size:12px}

`;
