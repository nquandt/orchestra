/**
 * The runtime of a canvas frame. Vite builds it alone (an IIFE, vite.config.ts) and the host puts it in the `srcdoc`
 * of each frame (protocol.ts). It runs in the sandbox: an opaque origin, no network, and only `postMessage` to the
 * parent page. It reads the document, runs the canvas script (already loaded as `globalThis.__orchestraCanvas`), and
 * renders the markup with the runner.
 */
import { parseCanvasMarkup, escapeHtml } from "@orchestra/orchestra-contract/canvas-markup.ts";
import { CANVAS_CHANNEL, type FrameMessage, type HostMessage } from "../protocol.ts";
import { STYLES } from "./components.ts";
import { morph } from "./morph.ts";
import { CanvasRunner, type CanvasDefinition } from "./runner.ts";
import type { FrameEvent } from "./render.ts";

declare global {
  // eslint-disable-next-line no-var
  var __orchestraCanvas: unknown;
  // eslint-disable-next-line no-var
  var __orchestraErrors: string[] | undefined;
}

const send = (message: FrameMessage) => parent.postMessage({ channel: CANVAS_CHANNEL, ...message }, "*");
const reportError = (text: string) => send({ t: "error", message: text.slice(0, 2000) });

const style = document.createElement("style");
style.textContent = STYLES;
document.head.appendChild(style);
const root = document.getElementById("root")!;

const source = JSON.parse(document.getElementById("orchestra-canvas")!.textContent ?? "{}") as { markup: string; needs: string[] };
for (const error of globalThis.__orchestraErrors ?? []) reportError(error);
const parsed = parseCanvasMarkup(source.markup);
const raw = globalThis.__orchestraCanvas;
const definition: CanvasDefinition = raw && typeof raw === "object" ? (raw as CanvasDefinition) : {};

let handlers = new Map<number, (event: FrameEvent) => void>();
let nextSub = 1;
let nextCall = 1;
const calls = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

const runner = parsed.ok
  ? new CanvasRunner(parsed.nodes, definition, source.needs, {
    subscribe: (name, params) => {
      const sub = nextSub++;
      send({ t: "subscribe", sub, name, params });
      return sub;
    },
    unsubscribe: (sub) => send({ t: "unsubscribe", sub }),
    call: (method, args) => new Promise((resolve, reject) => {
      const id = nextCall++;
      calls.set(id, { resolve, reject });
      send({ t: "call", id, method, args });
    }),
    render: (html, next) => {
      handlers = next;
      morph(root, html);
    },
    schedule: (run) => queueMicrotask(run),
    error: reportError,
  })
  : null;

if (!parsed.ok) {
  root.innerHTML = `<div class="o-error">${escapeHtml(parsed.errors.join("\n"))}</div>`;
  for (const error of parsed.errors) reportError(error);
}

addEventListener("message", (event: MessageEvent) => {
  if (event.source !== parent) return;
  const message = event.data as (HostMessage & { channel?: string }) | null;
  if (!message || message.channel !== CANVAS_CHANNEL) return;
  switch (message.t) {
    case "ping": send({ t: "pong", n: message.n }); return;
    case "init":
      document.documentElement.className = message.theme.dark ? "dark" : "light";
      runner?.start({ state: message.state, now: message.now, me: message.me, project: message.project });
      return;
    case "data": runner?.onData(message.sub, message.ok ? { ok: true, data: message.data } : { ok: false, error: message.error }); return;
    case "result": {
      const pending = calls.get(message.id);
      if (!pending) return;
      calls.delete(message.id);
      if (message.ok) pending.resolve(message.value);
      else pending.reject(new Error(message.error));
      return;
    }
  }
});

/** The handler of an element for an event type, from its `data-o-on` ("click:3 input:4"). */
function handlerFor(target: EventTarget | null, type: string): ((event: FrameEvent) => void) | null {
  let node = target instanceof Element ? target : null;
  while (node && node !== root) {
    const spec = node.getAttribute("data-o-on");
    if (spec) {
      for (const part of spec.split(" ")) {
        const [kind, id] = part.split(":");
        if (kind === type) return handlers.get(Number(id)) ?? null;
      }
    }
    node = node.parentElement;
  }
  return null;
}

const frameEvent = (event: Event): FrameEvent => {
  const target = event.target as HTMLInputElement | null;
  return {
    value: target && "value" in target ? String(target.value) : undefined,
    checked: target && "checked" in target ? Boolean(target.checked) : undefined,
    key: event instanceof KeyboardEvent ? event.key : undefined,
  };
};

for (const type of ["click", "input", "change", "keydown"]) {
  root.addEventListener(type, (event) => {
    // A link may not leave the canvas: the frame has no network, and pages open through $navigate.
    if (type === "click" && event.target instanceof Element) {
      const link = event.target.closest("a[href]");
      if (link && !(link.getAttribute("href") ?? "").startsWith("#")) event.preventDefault();
    }
    if (askLead(event, type)) return;
    const handler = handlerFor(event.target, type);
    if (handler) {
      handler(frameEvent(event));
      return;
    }
    // A role="link" row opens with Enter, as a click.
    if (type === "keydown" && (event as KeyboardEvent).key === "Enter" && event.target instanceof Element && event.target.getAttribute("role") === "link") {
      handlerFor(event.target, "click")?.(frameEvent(event));
    }
  });
}

/**
 * <o-ask-lead>: Enter in its input or a click on its button sends the prompt to the host, which opens a thread after
 * the person confirms. Not a form: the sandbox has no `allow-forms`, so a form never submits.
 */
function askLead(event: Event, type: string): boolean {
  if (!(event.target instanceof Element)) return false;
  const box = event.target.closest("[data-o-ask]");
  if (!box) return false;
  const send = (type === "click" && event.target.closest("[data-o-ask-submit]")) || (type === "keydown" && (event as KeyboardEvent).key === "Enter" && event.target instanceof HTMLInputElement);
  if (!send) return false;
  event.preventDefault();
  const input = box.querySelector("input");
  const prompt = input?.value.trim() ?? "";
  if (!prompt || !runner) return true;
  runner.invoke("$askLead", [prompt]);
  input!.value = "";
  return true;
}

// The height of the page, so that the host sizes the frame to it.
let lastHeight = 0;
new ResizeObserver(() => {
  const px = Math.ceil(document.documentElement.scrollHeight);
  if (px !== lastHeight) {
    lastHeight = px;
    send({ t: "height", px });
  }
}).observe(document.body);

send({ t: "ready" });
