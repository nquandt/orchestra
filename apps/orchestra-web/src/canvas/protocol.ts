/**
 * The messages between the Overview page (the host) and a canvas frame, and the document that the frame loads.
 *
 * The frame is an `<iframe sandbox="allow-scripts" srcdoc=...>` without `allow-same-origin`: its origin is opaque
 * ("null"), so it cannot read the cookies, the storage, the tokens or the DOM of Orchestra. Its CSP has
 * `connect-src 'none'` and no remote script or style: it cannot call the network. It reads data only by these
 * messages, and the host answers each one with the rights of the person who looks at the page.
 *
 * This file has no DOM code: the frame runtime (frame/) and the host (bridge-host.ts) both import it.
 */

export const CANVAS_CHANNEL = "orchestra.canvas/1";

/** The sandbox of the frame: scripts only. Never `allow-same-origin`, `allow-top-navigation`, `allow-popups` or forms. */
export const CANVAS_SANDBOX = "allow-scripts";

/** The CSP of the frame document. */
export const CANVAS_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

/** The theme of the page, given to the frame (it has no access to the host's CSS). */
export interface CanvasTheme {
  dark: boolean;
}

/** What a frame sends to the host. */
export type FrameMessage =
  | { t: "ready" }
  | { t: "subscribe"; sub: number; name: string; params: unknown }
  | { t: "unsubscribe"; sub: number }
  | { t: "call"; id: number; method: string; args: unknown[] }
  | { t: "pong"; n: number }
  | { t: "height"; px: number }
  | { t: "error"; message: string };

/** What the host sends to a frame. */
export type HostMessage =
  | { t: "init"; state: Record<string, unknown>; theme: CanvasTheme; now: number; me: { id: string; login: string } | null; project: { id: string; name: string } }
  | { t: "data"; sub: number; ok: true; data: unknown; loading: false }
  | { t: "data"; sub: number; ok: false; error: string }
  | { t: "result"; id: number; ok: true; value: unknown }
  | { t: "result"; id: number; ok: false; error: string }
  | { t: "ping"; n: number };

/** The calls that a frame may make. Each write opens a dialog that the person confirms; none writes by itself. */
export const BRIDGE_CALLS = ["askLead", "navigate", "createWorkItem", "state.save"] as const;
export type BridgeCall = (typeof BRIDGE_CALLS)[number];

/** The largest message of a frame (a `state.save` value is at most 4 KiB; a call has a few short strings). */
export const FRAME_MESSAGE_MAX_BYTES = 16 * 1024;
/** The most messages that a frame may send in one second; more are dropped, and the third time the frame stops. */
export const FRAME_MESSAGES_PER_SECOND = 60;
/** The most queries that a frame may watch at once. */
export const FRAME_MAX_SUBSCRIPTIONS = 24;
/** The host pings the frame every 2 seconds while the page is visible; no answer for 10 seconds stops the frame. */
export const PING_EVERY_MS = 2_000;
export const STALL_AFTER_MS = 10_000;
/**
 * A gap this long between two ticks means the page itself was paused (the computer slept, or a hidden tab ran its
 * timers once a minute). The watchdog then starts again: the frame had no ping to answer.
 */
export const HOST_PAUSE_MS = 5_000;

/** `</script` in a script body, and `<!--`, so that the text of a canvas cannot end the script element. */
export const escapeScript = (code: string): string => code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");

/**
 * The script of a canvas as a classic script: its one `export default` becomes an assignment. The validator
 * (`validateCanvas`) made sure there is exactly one, at the start of a line, and no import or other export.
 */
export function canvasScript(script: string | undefined): string {
  if (!script || script.trim() === "") return "";
  return script.replace(/^(\s*)export\s+default\b/m, "$1globalThis.__orchestraCanvas =");
}

/** JSON inside a `<script type="application/json">`: `<` as `\\u003c`, so no tag can end it. */
export const jsonForScript = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/**
 * The `srcdoc` of a canvas frame: the CSP, the document as JSON, an error catcher, the canvas script and the runtime.
 * The canvas script runs before the runtime, inside a try, so that a script error shows in the frame and the code view.
 */
export function frameSrcdoc(runtime: string, document: { markup: string; script?: string; needs: string[]; name: string }, theme: CanvasTheme): string {
  const script = canvasScript(document.script);
  return [
    "<!DOCTYPE html>",
    `<html class="${theme.dark ? "dark" : "light"}"><head><meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${CANVAS_CSP}">`,
    // The scripts run after the root element exists.
    "</head><body><div id=\"root\"></div>",
    `<script type="application/json" id="orchestra-canvas">${jsonForScript({ markup: document.markup, needs: document.needs, name: document.name })}</script>`,
    "<script>globalThis.__orchestraErrors=[];addEventListener('error',function(e){globalThis.__orchestraErrors.push(String(e.message||e))});</script>",
    script ? `<script>try{${escapeScript(script)}\n}catch(e){globalThis.__orchestraErrors.push('script: '+(e&&e.message||e))}</script>` : "",
    `<script>${escapeScript(runtime)}</script>`,
    "</body></html>",
  ].join("");
}
