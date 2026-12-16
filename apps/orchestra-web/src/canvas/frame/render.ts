/**
 * The markup of a canvas to HTML text (in the frame). Each value of the data is escaped; each event handler becomes a
 * `data-o-on` attribute with the ids of its handlers, which the frame runs from one listener on the root.
 * No DOM here: the tests run it in Bun.
 */
import {
  escapeHtml,
  evaluate,
  isScriptUrl,
  templateValue,
  text,
  type CanvasLookup,
  type CanvasNode,
} from "@orchestra/orchestra-contract/canvas-markup.ts";

/** What a handler gets of the event: the value of an input, the key of a key event. */
export interface FrameEvent {
  value?: string;
  key?: string;
  checked?: boolean;
}

export interface RenderContext {
  /** Keeps a handler for this render and gives its id. */
  on(handler: (event: FrameEvent) => void): number;
  /** Runs an action of the script or a built-in `$` action. */
  invoke(action: string, args: unknown[]): void;
  /** A built-in component (`o-...`): its HTML, or null for an unknown tag. */
  component(tag: string, props: Record<string, unknown>, slot: string, scope: CanvasLookup): string | null;
}

/** The most rows that one `<for>` renders (a canvas that wants more must page or group). */
export const FOR_LIMIT = 1000;

const URL_ATTRS = new Set(["href", "src", "xlink:href", "action", "poster", "background"]);
const BLOCKED_ATTRS = /^on|^srcdoc$|^formaction$|^target$|^http-equiv$|^ping$/i;

const withVars = (scope: CanvasLookup, vars: Record<string, unknown>): CanvasLookup =>
  (name) => (Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : scope(name));

function attribute(name: string, value: unknown): string {
  if (value === false || value === null || value === undefined) return "";
  if (value === true) return ` ${name}`;
  const valueText = text(value);
  if (BLOCKED_ATTRS.test(name)) return "";
  if (URL_ATTRS.has(name.toLowerCase()) && isScriptUrl(valueText)) return "";
  return ` ${name}="${escapeHtml(valueText)}"`;
}

export function renderNodes(nodes: CanvasNode[], scope: CanvasLookup, ctx: RenderContext): string {
  let html = "";
  for (const node of nodes) html += renderNode(node, scope, ctx);
  return html;
}

function renderNode(node: CanvasNode, scope: CanvasLookup, ctx: RenderContext): string {
  switch (node.kind) {
    case "text":
      return escapeHtml(node.parts.map((part) => (typeof part === "string" ? part : text(evaluate(part.expr, scope)))).join(""));
    case "raw":
      return `<style>${node.content}</style>`;
    case "if":
      return evaluate(node.test, scope) ? renderNodes(node.children, scope, ctx) : node.otherwise ? renderNodes(node.otherwise, scope, ctx) : "";
    case "for": {
      const list = evaluate(node.each, scope);
      if (!Array.isArray(list)) return "";
      let html = "";
      const count = Math.min(list.length, FOR_LIMIT);
      for (let index = 0; index < count; index++) {
        const vars: Record<string, unknown> = { [node.as]: list[index] };
        if (node.index) vars[node.index] = index;
        html += renderNodes(node.children, withVars(scope, vars), ctx);
      }
      return html;
    }
    case "element": {
      const handlers = node.events.map(({ event, handler }) => {
        const id = ctx.on((frameEvent) => {
          const eventScope = withVars(scope, { $value: frameEvent.value, $key: frameEvent.key, $checked: frameEvent.checked });
          ctx.invoke(handler.action, handler.args.map((arg) => evaluate(arg, eventScope)));
        });
        return `${event}:${id}`;
      });
      const lower = node.tag.toLowerCase();
      if (lower.startsWith("o-")) {
        const props: Record<string, unknown> = {};
        for (const attr of node.attrs) props[attr.name] = templateValue(attr.value, scope);
        if (handlers.length) props["data-o-on"] = handlers.join(" ");
        const html = ctx.component(lower, props, renderNodes(node.children, scope, ctx), scope);
        if (html !== null) return html;
      }
      let attrs = "";
      for (const attr of node.attrs) attrs += attribute(attr.name, templateValue(attr.value, scope));
      if (handlers.length) attrs += ` data-o-on="${handlers.join(" ")}"`;
      if (VOID.has(lower)) return `<${node.tag}${attrs}>`;
      return `<${node.tag}${attrs}>${renderNodes(node.children, scope, ctx)}</${node.tag}>`;
    }
  }
}

const VOID = new Set(["area", "br", "col", "hr", "img", "input", "wbr", "source", "track"]);
