/**
 * The markup of an Overview canvas (docs/design/overview-canvases.md): HTML with holes and a few control tags. This file
 * parses it and evaluates its expressions. It has no import and no DOM, so that the service (the validator), the web app
 * (the code view) and the sandboxed frame (the renderer, apps/orchestra-web/src/canvas/frame) use the same rules.
 *
 * - `{{expr}}` in text and in attribute values. An attribute value that is one hole only keeps the value (a list, an
 *   object) for a built-in component; in plain HTML it becomes text.
 * - `<for each="expr" as="name" index="i">`, `<if test="expr">` and an `<else>` right after an `</if>`.
 * - `on:<event>="action"` or `on:<event>="action(expr, ...)"`: an action of the script, or a built-in action (`$set`,
 *   `$navigate`, `$askLead`, `$openPanel`, `$closePanel`, `$createWorkItem`).
 *
 * An expression is not JavaScript: it is a small language with paths (`a.b[0]`), literals, `! - + == != < > <= >= && ||`,
 * `a ? b : c`, object and array literals, and calls of the `$` helpers only (`$len`, `$relTime`, ...). It never runs
 * code of the data, and it reads only own properties (no `__proto__`, `constructor` or `prototype`).
 *
 * Refused: the tags that load or run something (`script`, `iframe`, `object`, ...), `on...` attributes (use `on:`),
 * `srcdoc`, and `javascript:` addresses. Code goes in the script of the canvas, not in the markup.
 */

// ---------------------------------------------------------------- expressions

export type CanvasExpr =
  | { t: "lit"; v: string | number | boolean | null }
  | { t: "id"; name: string }
  | { t: "get"; obj: CanvasExpr; key: CanvasExpr }
  | { t: "not"; e: CanvasExpr }
  | { t: "neg"; e: CanvasExpr }
  | { t: "bin"; op: string; a: CanvasExpr; b: CanvasExpr }
  | { t: "cond"; c: CanvasExpr; a: CanvasExpr; b: CanvasExpr }
  | { t: "obj"; entries: [string, CanvasExpr][] }
  | { t: "arr"; items: CanvasExpr[] }
  | { t: "call"; name: string; args: CanvasExpr[] };

export class CanvasSyntaxError extends Error {}

type Token = { k: "num" | "str" | "id" | "op"; v: string };

const OPERATORS = ["===", "!==", "==", "!=", "<=", ">=", "&&", "||", "<", ">", "!", "+", "-", "(", ")", "[", "]", "{", "}", ".", ",", ":", "?"];
const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(source.slice(i))!;
      tokens.push({ k: "num", v: m[0] });
      i += m[0].length;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      let value = "";
      while (j < source.length && source[j] !== c) {
        if (source[j] === "\\" && j + 1 < source.length) { value += source[j + 1]; j += 2; continue; }
        value += source[j];
        j++;
      }
      if (j >= source.length) throw new CanvasSyntaxError(`a string is not closed in "${source}"`);
      tokens.push({ k: "str", v: value });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(source.slice(i))!;
      tokens.push({ k: "id", v: m[0] });
      i += m[0].length;
      continue;
    }
    const op = OPERATORS.find((candidate) => source.startsWith(candidate, i));
    if (!op) throw new CanvasSyntaxError(`unexpected "${c}" in "${source}"`);
    tokens.push({ k: "op", v: op });
    i += op.length;
  }
  return tokens;
}

class ExprParser {
  private i = 0;
  constructor(private readonly tokens: Token[], private readonly source: string) {}

  private peek(): Token | undefined {
    return this.tokens[this.i];
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t?.k === "op" && t.v === v;
  }
  private expect(v: string): void {
    if (!this.isOp(v)) throw new CanvasSyntaxError(`expected "${v}" in "${this.source}"`);
    this.i++;
  }

  parseAll(): CanvasExpr {
    const e = this.cond();
    if (this.i < this.tokens.length) throw new CanvasSyntaxError(`unexpected "${this.peek()!.v}" in "${this.source}"`);
    return e;
  }

  parseList(): CanvasExpr[] {
    const items: CanvasExpr[] = [];
    if (this.tokens.length === 0) return items;
    items.push(this.cond());
    while (this.isOp(",")) {
      this.i++;
      items.push(this.cond());
    }
    if (this.i < this.tokens.length) throw new CanvasSyntaxError(`unexpected "${this.peek()!.v}" in "${this.source}"`);
    return items;
  }

  private cond(): CanvasExpr {
    const c = this.or();
    if (!this.isOp("?")) return c;
    this.i++;
    const a = this.cond();
    this.expect(":");
    const b = this.cond();
    return { t: "cond", c, a, b };
  }
  private or(): CanvasExpr {
    let a = this.and();
    while (this.isOp("||")) { this.i++; a = { t: "bin", op: "||", a, b: this.and() }; }
    return a;
  }
  private and(): CanvasExpr {
    let a = this.cmp();
    while (this.isOp("&&")) { this.i++; a = { t: "bin", op: "&&", a, b: this.cmp() }; }
    return a;
  }
  private cmp(): CanvasExpr {
    const a = this.add();
    const t = this.peek();
    if (t?.k === "op" && ["==", "!=", "===", "!==", "<", ">", "<=", ">="].includes(t.v)) {
      this.i++;
      return { t: "bin", op: t.v, a, b: this.add() };
    }
    return a;
  }
  private add(): CanvasExpr {
    let a = this.unary();
    for (;;) {
      const t = this.peek();
      if (t?.k !== "op" || (t.v !== "+" && t.v !== "-")) return a;
      this.i++;
      a = { t: "bin", op: t.v, a, b: this.unary() };
    }
  }
  private unary(): CanvasExpr {
    if (this.isOp("!")) { this.i++; return { t: "not", e: this.unary() }; }
    if (this.isOp("-")) { this.i++; return { t: "neg", e: this.unary() }; }
    return this.postfix();
  }
  private postfix(): CanvasExpr {
    let e = this.primary();
    for (;;) {
      if (this.isOp(".")) {
        this.i++;
        const t = this.peek();
        if (t?.k !== "id") throw new CanvasSyntaxError(`expected a name after "." in "${this.source}"`);
        this.i++;
        if (BLOCKED_KEYS.has(t.v)) throw new CanvasSyntaxError(`"${t.v}" cannot be read`);
        e = { t: "get", obj: e, key: { t: "lit", v: t.v } };
      } else if (this.isOp("[")) {
        this.i++;
        const key = this.cond();
        this.expect("]");
        e = { t: "get", obj: e, key };
      } else if (this.isOp("(")) {
        throw new CanvasSyntaxError(`only the $ helpers can be called, in "${this.source}"`);
      } else {
        return e;
      }
    }
  }
  private primary(): CanvasExpr {
    const t = this.peek();
    if (!t) throw new CanvasSyntaxError(`the expression "${this.source}" ends too soon`);
    this.i++;
    if (t.k === "num") return { t: "lit", v: Number(t.v) };
    if (t.k === "str") return { t: "lit", v: t.v };
    if (t.k === "id") {
      if (t.v === "true") return { t: "lit", v: true };
      if (t.v === "false") return { t: "lit", v: false };
      if (t.v === "null") return { t: "lit", v: null };
      if (BLOCKED_KEYS.has(t.v)) throw new CanvasSyntaxError(`"${t.v}" cannot be read`);
      if (this.isOp("(")) {
        if (!(t.v in HELPERS)) throw new CanvasSyntaxError(`"${t.v}" is not a helper; the helpers are ${Object.keys(HELPERS).join(", ")}`);
        this.i++;
        const args: CanvasExpr[] = [];
        if (!this.isOp(")")) {
          args.push(this.cond());
          while (this.isOp(",")) { this.i++; args.push(this.cond()); }
        }
        this.expect(")");
        return { t: "call", name: t.v, args };
      }
      return { t: "id", name: t.v };
    }
    if (t.v === "(") {
      const e = this.cond();
      this.expect(")");
      return e;
    }
    if (t.v === "[") {
      const items: CanvasExpr[] = [];
      if (!this.isOp("]")) {
        items.push(this.cond());
        while (this.isOp(",")) { this.i++; items.push(this.cond()); }
      }
      this.expect("]");
      return { t: "arr", items };
    }
    if (t.v === "{") {
      const entries: [string, CanvasExpr][] = [];
      while (!this.isOp("}")) {
        const key = this.peek();
        if (!key || (key.k !== "id" && key.k !== "str")) throw new CanvasSyntaxError(`expected a key in "${this.source}"`);
        if (BLOCKED_KEYS.has(key.v)) throw new CanvasSyntaxError(`"${key.v}" cannot be a key`);
        this.i++;
        this.expect(":");
        entries.push([key.v, this.cond()]);
        if (!this.isOp(",")) break;
        this.i++;
      }
      this.expect("}");
      return { t: "obj", entries };
    }
    throw new CanvasSyntaxError(`unexpected "${t.v}" in "${this.source}"`);
  }
}

export function parseExpression(source: string): CanvasExpr {
  return new ExprParser(tokenize(source), source).parseAll();
}

/** A handler of `on:<event>`: an action name and its arguments. */
export interface CanvasHandler {
  action: string;
  args: CanvasExpr[];
}

export function parseHandler(source: string): CanvasHandler {
  const m = /^\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:\(([\s\S]*)\))?\s*$/.exec(source);
  if (!m) throw new CanvasSyntaxError(`"${source}" is not an action: write name or name(arguments)`);
  const args = m[2] === undefined ? [] : new ExprParser(tokenize(m[2]), source).parseList();
  return { action: m[1]!, args };
}

/** The built-in actions that markup can call without a script. */
export const BUILTIN_ACTIONS = ["$set", "$navigate", "$askLead", "$openPanel", "$closePanel", "$createWorkItem"] as const;

// ---------------------------------------------------------------- helpers and evaluation

const asNumber = (value: unknown): number => (typeof value === "number" ? value : Number(value ?? 0));

function relTime(value: unknown, now: number): string {
  const at = typeof value === "string" ? Date.parse(value) : typeof value === "number" ? value : NaN;
  if (!Number.isFinite(at)) return "";
  const s = Math.round((now - at) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** The helpers that an expression can call. `now` comes from the scope (`$now`), so that a test gives a fixed time. */
const HELPERS: Record<string, (args: unknown[], now: number) => unknown> = {
  $len: ([v]) => (Array.isArray(v) || typeof v === "string" ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0),
  $relTime: ([v], now) => relTime(v, now),
  $date: ([v]) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v.slice(0, 10) : ""),
  $number: ([v]) => asNumber(v).toLocaleString("en-US"),
  $pct: ([a, b]) => (asNumber(b) === 0 ? "0%" : `${Math.round((asNumber(a) / asNumber(b)) * 100)}%`),
  $plural: ([n, one, many]) => `${asNumber(n)} ${asNumber(n) === 1 ? String(one) : String(many)}`,
  $json: ([v]) => JSON.stringify(v ?? null),
  $sum: ([list, key]) => (Array.isArray(list) ? list.reduce((total: number, entry) => total + asNumber(key === undefined ? entry : readKey(entry, String(key))), 0) : 0),
  $take: ([list, n]) => (Array.isArray(list) ? list.slice(0, Math.max(0, asNumber(n))) : []),
  $upper: ([v]) => String(v ?? "").toUpperCase(),
};

/** The names of the helpers, for the reference that the lead gets (canvas-lead.ts). */
export const CANVAS_HELPER_NAMES: readonly string[] = Object.keys(HELPERS);

/** A name of the scope: the state, the query results, the computed values, the `for` variables. */
export type CanvasLookup = (name: string) => unknown;

function readKey(obj: unknown, key: string | number): unknown {
  if (obj === null || obj === undefined) return undefined;
  if (typeof key === "string" && BLOCKED_KEYS.has(key)) return undefined;
  if (typeof obj === "string") return key === "length" ? obj.length : typeof key === "number" ? obj[key] : undefined;
  if (typeof obj !== "object") return undefined;
  if (Array.isArray(obj)) {
    if (key === "length") return obj.length;
    const index = typeof key === "number" ? key : /^[0-9]+$/.test(key) ? Number(key) : NaN;
    return Number.isInteger(index) ? obj[index] : undefined;
  }
  return Object.prototype.hasOwnProperty.call(obj, key) ? (obj as Record<string, unknown>)[key as string] : undefined;
}

export function evaluate(expr: CanvasExpr, scope: CanvasLookup): unknown {
  switch (expr.t) {
    case "lit": return expr.v;
    case "id": return scope(expr.name);
    case "get": {
      const key = evaluate(expr.key, scope);
      return typeof key === "string" || typeof key === "number" ? readKey(evaluate(expr.obj, scope), key) : undefined;
    }
    case "not": return !evaluate(expr.e, scope);
    case "neg": return -asNumber(evaluate(expr.e, scope));
    case "cond": return evaluate(expr.c, scope) ? evaluate(expr.a, scope) : evaluate(expr.b, scope);
    case "obj": return Object.fromEntries(expr.entries.map(([k, e]) => [k, evaluate(e, scope)]));
    case "arr": return expr.items.map((e) => evaluate(e, scope));
    case "call": {
      const now = scope("$now");
      return HELPERS[expr.name]!(expr.args.map((e) => evaluate(e, scope)), typeof now === "number" ? now : Date.now());
    }
    case "bin": {
      if (expr.op === "&&") return evaluate(expr.a, scope) && evaluate(expr.b, scope);
      if (expr.op === "||") return evaluate(expr.a, scope) || evaluate(expr.b, scope);
      const a = evaluate(expr.a, scope);
      const b = evaluate(expr.b, scope);
      switch (expr.op) {
        case "==": case "===": return a === b;
        case "!=": case "!==": return a !== b;
        case "<": return (a as number) < (b as number);
        case ">": return (a as number) > (b as number);
        case "<=": return (a as number) <= (b as number);
        case ">=": return (a as number) >= (b as number);
        case "+": return typeof a === "number" && typeof b === "number" ? a + b : `${text(a)}${text(b)}`;
        case "-": return asNumber(a) - asNumber(b);
      }
      return undefined;
    }
  }
}

/** A value as text in the page: nothing for null and undefined, JSON for an object. */
export function text(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- templates (text with holes)

export type TemplatePart = string | { expr: CanvasExpr; source: string };

export function parseTemplate(source: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let i = 0;
  while (i < source.length) {
    const open = source.indexOf("{{", i);
    if (open < 0) { parts.push(source.slice(i)); break; }
    if (open > i) parts.push(source.slice(i, open));
    const close = source.indexOf("}}", open + 2);
    if (close < 0) throw new CanvasSyntaxError(`a "{{" is not closed`);
    const inner = source.slice(open + 2, close).trim();
    parts.push({ expr: parseExpression(inner), source: inner });
    i = close + 2;
  }
  return parts;
}

/** The value of a template: one hole alone keeps its value; else the parts joined as text. */
export function templateValue(parts: TemplatePart[], scope: CanvasLookup): unknown {
  if (parts.length === 1 && typeof parts[0] !== "string") return evaluate(parts[0]!.expr, scope);
  return parts.map((part) => (typeof part === "string" ? part : text(evaluate(part.expr, scope)))).join("");
}

// ---------------------------------------------------------------- markup

export interface CanvasAttr {
  name: string;
  value: TemplatePart[];
}

export type CanvasNode =
  | { kind: "text"; parts: TemplatePart[] }
  | { kind: "raw"; tag: string; attrs: CanvasAttr[]; content: string }
  | { kind: "element"; tag: string; attrs: CanvasAttr[]; events: { event: string; handler: CanvasHandler }[]; children: CanvasNode[] }
  | { kind: "for"; each: CanvasExpr; as: string; index: string | null; children: CanvasNode[] }
  | { kind: "if"; test: CanvasExpr; children: CanvasNode[]; otherwise: CanvasNode[] | null };

export const VOID_TAGS = new Set(["area", "br", "col", "hr", "img", "input", "wbr", "source", "track"]);
/** Tags that load or run something, or change the document: never in a canvas. */
export const BLOCKED_TAGS = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "link", "meta", "base", "portal", "applet", "template"]);
const BLOCKED_ATTRS = new Set(["srcdoc", "formaction", "http-equiv", "target", "ping"]);
const URL_ATTRS = new Set(["href", "src", "xlink:href", "action", "poster", "background"]);
const NAME = /^[A-Za-z][A-Za-z0-9-]*$/;
const ATTR_NAME = /^[A-Za-z_:@][A-Za-z0-9_:.@-]*$/;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A `javascript:` (or `vbscript:`) address, also with spaces or control characters in it. */
export function isScriptUrl(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /^(javascript|vbscript):/i.test(value.replace(/[\u0000- ]/g, ""));
}

export type CanvasParseResult = { ok: true; nodes: CanvasNode[] } | { ok: false; errors: string[] };

interface Frame {
  tag: string;
  line: number;
  node: CanvasNode & { children: CanvasNode[] };
}

/** Parse the markup of a canvas. The errors name the line. */
export function parseCanvasMarkup(markup: string): CanvasParseResult {
  const errors: string[] = [];
  const root: CanvasNode[] = [];
  const stack: Frame[] = [];
  let i = 0;
  const lineAt = (index: number) => markup.slice(0, index).split("\n").length;
  const current = () => (stack.length ? stack[stack.length - 1]!.node.children : root);
  const fail = (index: number, message: string) => errors.push(`line ${lineAt(index)}: ${message}`);

  const addText = (raw: string, at: number) => {
    if (!raw) return;
    try {
      current().push({ kind: "text", parts: parseTemplate(decodeEntities(raw)) });
    } catch (error) {
      fail(at, (error as Error).message);
    }
  };

  while (i < markup.length && errors.length < 20) {
    const lt = markup.indexOf("<", i);
    if (lt < 0) { addText(markup.slice(i), i); break; }
    // A "<" inside a hole ("{{ a < b }}") is not a tag.
    const holeOpen = markup.lastIndexOf("{{", lt);
    if (holeOpen >= i && markup.indexOf("}}", holeOpen) > lt) {
      const close = markup.indexOf("}}", holeOpen);
      const next = markup.indexOf("<", close);
      addText(markup.slice(i, next < 0 ? markup.length : next), i);
      i = next < 0 ? markup.length : next;
      continue;
    }
    addText(markup.slice(i, lt), i);
    if (markup.startsWith("<!--", lt)) {
      const end = markup.indexOf("-->", lt + 4);
      if (end < 0) { fail(lt, "a comment is not closed"); break; }
      i = end + 3;
      continue;
    }
    if (markup.startsWith("</", lt)) {
      const end = markup.indexOf(">", lt);
      if (end < 0) { fail(lt, "a closing tag is not closed"); break; }
      const tag = markup.slice(lt + 2, end).trim();
      const top = stack[stack.length - 1];
      if (!top) fail(lt, `</${tag}> has no opening tag`);
      else if (top.tag.toLowerCase() !== tag.toLowerCase()) fail(lt, `</${tag}> closes <${top.tag}> of line ${top.line}`);
      else stack.pop();
      i = end + 1;
      continue;
    }
    // An opening tag: the name, the attributes, then ">" or "/>".
    const nameMatch = /^<([A-Za-z][A-Za-z0-9:-]*)/.exec(markup.slice(lt));
    if (!nameMatch) { addText("<", lt); i = lt + 1; continue; }
    const tag = nameMatch[1]!;
    const lower = tag.toLowerCase();
    let j = lt + nameMatch[0].length;
    const attrs: { name: string; value: string; at: number }[] = [];
    let selfClosing = false;
    let closed = false;
    while (j < markup.length) {
      while (j < markup.length && /\s/.test(markup[j]!)) j++;
      if (markup[j] === ">") { j++; closed = true; break; }
      if (markup.startsWith("/>", j)) { j += 2; closed = true; selfClosing = true; break; }
      const attr = /^[^\s=>/]+/.exec(markup.slice(j));
      if (!attr) { j++; continue; }
      const name = attr[0];
      const at = j;
      j += name.length;
      while (j < markup.length && /\s/.test(markup[j]!)) j++;
      let value = "";
      if (markup[j] === "=") {
        j++;
        while (j < markup.length && /\s/.test(markup[j]!)) j++;
        const quote = markup[j];
        if (quote === '"' || quote === "'") {
          const end = markup.indexOf(quote, j + 1);
          if (end < 0) { fail(j, `the value of ${name} is not closed`); j = markup.length; break; }
          value = markup.slice(j + 1, end);
          j = end + 1;
        } else {
          const bare = /^[^\s>]+/.exec(markup.slice(j));
          value = bare ? bare[0] : "";
          j += value.length;
        }
      }
      attrs.push({ name, value: decodeEntities(value), at });
    }
    if (!closed) { fail(lt, `<${tag}> is not closed`); break; }
    i = j;

    if (BLOCKED_TAGS.has(lower)) {
      fail(lt, `<${tag}> is not allowed in a canvas${lower === "script" ? ": put code in the script of the canvas" : ""}`);
      continue;
    }

    if (lower === "style") {
      const end = markup.toLowerCase().indexOf("</style>", i);
      if (end < 0) { fail(lt, "<style> is not closed"); break; }
      current().push({ kind: "raw", tag: "style", attrs: [], content: markup.slice(i, end) });
      i = end + "</style>".length;
      continue;
    }

    const attrMap = new Map(attrs.map((a) => [a.name.toLowerCase(), a.value]));
    let node: CanvasNode | null = null;
    try {
      if (lower === "for") {
        const each = attrMap.get("each");
        const as = attrMap.get("as") ?? "item";
        const index = attrMap.get("index") ?? null;
        if (!each) throw new CanvasSyntaxError("<for> needs each=\"...\"");
        if (!VARIABLE.test(as)) throw new CanvasSyntaxError(`as="${as}" is not a name`);
        if (index !== null && !VARIABLE.test(index)) throw new CanvasSyntaxError(`index="${index}" is not a name`);
        node = { kind: "for", each: parseExpression(each), as, index, children: [] };
      } else if (lower === "if") {
        const test = attrMap.get("test");
        if (!test) throw new CanvasSyntaxError("<if> needs test=\"...\"");
        node = { kind: "if", test: parseExpression(test), children: [], otherwise: null };
      } else if (lower === "else") {
        const siblings = current();
        let k = siblings.length - 1;
        while (k >= 0 && siblings[k]!.kind === "text" && isBlank(siblings[k]!)) k--;
        const previous = siblings[k];
        if (!previous || previous.kind !== "if" || previous.otherwise !== null) throw new CanvasSyntaxError("<else> must follow an </if>");
        siblings.length = k + 1;
        previous.otherwise = [];
        if (!selfClosing) stack.push({ tag, line: lineAt(lt), node: { ...previous, children: previous.otherwise } as never });
        continue;
      } else {
        if (!NAME.test(tag)) throw new CanvasSyntaxError(`<${tag}> is not a tag name`);
        const plain: CanvasAttr[] = [];
        const events: { event: string; handler: CanvasHandler }[] = [];
        for (const attr of attrs) {
          const name = attr.name;
          const lowerName = name.toLowerCase();
          if (!ATTR_NAME.test(name)) throw new CanvasSyntaxError(`${name} is not an attribute name`);
          if (lowerName.startsWith("on:")) {
            const event = lowerName.slice(3);
            if (!/^[a-z]+$/.test(event)) throw new CanvasSyntaxError(`${name} is not an event`);
            events.push({ event, handler: parseHandler(attr.value) });
            continue;
          }
          if (lowerName.startsWith("on")) throw new CanvasSyntaxError(`${name} is not allowed: use on:${lowerName.slice(2)}="action"`);
          if (BLOCKED_ATTRS.has(lowerName)) throw new CanvasSyntaxError(`${name} is not allowed in a canvas`);
          if (URL_ATTRS.has(lowerName) && isScriptUrl(attr.value)) throw new CanvasSyntaxError(`${name} cannot be a javascript: address`);
          plain.push({ name, value: parseTemplate(attr.value) });
        }
        node = { kind: "element", tag, attrs: plain, events, children: [] };
      }
    } catch (error) {
      fail(lt, (error as Error).message);
      continue;
    }
    current().push(node);
    const voidTag = VOID_TAGS.has(lower);
    if (!selfClosing && !voidTag) stack.push({ tag, line: lineAt(lt), node: node as Frame["node"] });
  }
  for (const open of stack.reverse()) errors.push(`line ${open.line}: <${open.tag}> is not closed`);
  return errors.length ? { ok: false, errors } : { ok: true, nodes: root };
}

function isBlank(node: CanvasNode): boolean {
  return node.kind === "text" && node.parts.every((part) => typeof part === "string" && part.trim() === "");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The entities of HTML text: named (a few), decimal and hexadecimal. The renderer escapes the text again. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (whole, code: string) => {
    if (code.startsWith("#x")) return String.fromCodePoint(Number.parseInt(code.slice(2), 16));
    if (code.startsWith("#")) return String.fromCodePoint(Number.parseInt(code.slice(1), 10));
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Text for HTML: `&`, `<`, `>`, `"` and `'` as entities. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;"));
}
