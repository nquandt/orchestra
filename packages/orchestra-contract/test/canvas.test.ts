// The canvas document: the validator, the markup parser and the expressions.
import { describe, expect, test } from "bun:test";
import { CANVAS_MAX_BYTES, CANVAS_QUERY_PARAMS, CanvasStateBody, scriptProblems, validateCanvas } from "../src/canvas.ts";
import { evaluate, parseCanvasMarkup, parseExpression, parseHandler, parseTemplate, templateValue, type CanvasNode } from "../src/canvas-markup.ts";

const doc = (fields: Record<string, unknown> = {}) => ({ kind: "orchestra.canvas", version: 1, name: "QA morning", markup: "<p>Hello</p>", needs: [], ...fields });
const scopeOf = (values: Record<string, unknown>) => (name: string) => values[name];

describe("validateCanvas", () => {
  test("a small document is valid, and needs defaults to an empty list", () => {
    const result = validateCanvas({ kind: "orchestra.canvas", version: 1, name: "Mine", markup: "<p>{{ 1 + 1 }}</p>" });
    expect(result).toEqual({ ok: true, document: { kind: "orchestra.canvas", version: 1, name: "Mine", markup: "<p>{{ 1 + 1 }}</p>", needs: [] } });
  });

  test("the kind, the version, unknown fields, unknown queries and a name twice in needs are refused", () => {
    expect(validateCanvas(doc({ kind: "other" })).ok).toBe(false);
    expect(validateCanvas(doc({ version: 2 })).ok).toBe(false);
    expect(validateCanvas(doc({ extra: true })).ok).toBe(false);
    expect(validateCanvas(doc({ needs: ["secrets"] })).ok).toBe(false);
    expect(validateCanvas(doc({ needs: ["threads", "threads"] }))).toMatchObject({ ok: false, errors: ["needs: needs has a name twice"] });
    expect(validateCanvas(doc({ name: " " })).ok).toBe(false);
    expect(validateCanvas("text").ok).toBe(false);
  });

  test("a document over 64 KiB is refused, one at the limit is not", () => {
    const base = JSON.stringify(doc({ markup: "" })).length;
    const fits = doc({ markup: "x".repeat(CANVAS_MAX_BYTES - base) });
    expect(JSON.stringify(fits).length).toBe(CANVAS_MAX_BYTES);
    expect(validateCanvas(fits).ok).toBe(true);
    const over = doc({ markup: "x".repeat(CANVAS_MAX_BYTES - base + 1) });
    expect(validateCanvas(over)).toEqual({ ok: false, errors: [`the canvas has ${CANVAS_MAX_BYTES + 1} bytes; the limit is ${CANVAS_MAX_BYTES} (64 KiB)`] });
    // Bytes, not characters: a character of three UTF-8 bytes counts three times.
    expect(validateCanvas(doc({ markup: "€".repeat(Math.ceil(CANVAS_MAX_BYTES / 3)) })).ok).toBe(false);
  });

  test("markup errors name their line", () => {
    const result = validateCanvas(doc({ markup: "<div>\n<p>open\n</div>" }));
    expect(result).toEqual({ ok: false, errors: ["markup line 3: </div> closes <p> of line 2", "markup line 2: <p> is not closed", "markup line 1: <div> is not closed"] });
  });

  test("the script needs one export default and no other import or export", () => {
    expect(validateCanvas(doc({ script: "export default { state() { return {}; } };" })).ok).toBe(true);
    expect(scriptProblems("const a = 1;")).toEqual(["the script must have one line that starts with export default"]);
    expect(scriptProblems("import x from 'y';\nexport default {};")).toEqual(["the script cannot import or export anything else: it runs alone in the frame"]);
    expect(scriptProblems("export const a = 1;\nexport default {};")).toHaveLength(1);
    expect(validateCanvas(doc({ script: "" })).ok).toBe(true);
  });

  test("query parameters are strict: a canvas cannot name a project", () => {
    expect(CANVAS_QUERY_PARAMS.workItems.safeParse({ projectId: "p" }).success).toBe(false);
    expect(CANVAS_QUERY_PARAMS.workItems.parse({})).toEqual({ limit: 50 });
    expect(CANVAS_QUERY_PARAMS.threads.parse({ who: "all" })).toEqual({ who: "all", state: "open", limit: 20 });
    expect(CANVAS_QUERY_PARAMS["metrics.completedByAgent"].safeParse({ days: 400 }).success).toBe(false);
  });

  test("a state value is at most 4 KiB of JSON", () => {
    expect(CanvasStateBody.safeParse({ value: { filter: "ready" } }).success).toBe(true);
    expect(CanvasStateBody.safeParse({ value: "x".repeat(4094) }).success).toBe(true);
    expect(CanvasStateBody.safeParse({ value: "x".repeat(4095) }).success).toBe(false);
  });
});

describe("the markup parser", () => {
  const parse = (markup: string): CanvasNode[] => {
    const result = parseCanvasMarkup(markup);
    if (!result.ok) throw new Error(result.errors.join("\n"));
    return result.nodes;
  };

  test("elements, holes, for, if and else", () => {
    const nodes = parse(`<ul><for each="items" as="item" index="i"><li class="row {{item.state}}">{{ i }}: {{item.title}}</li></for></ul><if test="items.length == 0"><p>None</p></if>\n<else><p>Some</p></else>`);
    expect(nodes[0]).toMatchObject({ kind: "element", tag: "ul", children: [{ kind: "for", as: "item", index: "i" }] });
    expect(nodes[1]).toMatchObject({ kind: "if", children: [{ kind: "element", tag: "p" }], otherwise: [{ kind: "element", tag: "p" }] });
  });

  test("on: handlers parse with their arguments", () => {
    const [button] = parse(`<button on:click="select(item.id, 'x')">Go</button>`);
    expect(button).toMatchObject({ kind: "element", events: [{ event: "click", handler: { action: "select" } }] });
    expect(parseHandler("$set('lens', 'all')").args.map((arg) => evaluate(arg, () => undefined))).toEqual(["lens", "all"]);
    expect(parseHandler("refresh")).toEqual({ action: "refresh", args: [] });
  });

  test("void tags, self-closing components, comments, style and entities", () => {
    const nodes = parse(`<!-- a note --><img src="data:image/png;base64,AA"><o-stat label="Done" value="{{n}}"/><style>p > a { color: red }</style><p>a &amp; b &lt; c</p>`);
    expect(nodes.map((node) => node.kind === "element" || node.kind === "raw" ? node.tag : node.kind)).toEqual(["img", "o-stat", "style", "p"]);
    expect(nodes[3]).toMatchObject({ children: [{ kind: "text", parts: ["a & b < c"] }] });
  });

  test("a < inside a hole is not a tag", () => {
    const [p] = parse("<p>{{ a < b ? 'less' : 'more' }}</p>");
    expect(p).toMatchObject({ kind: "element", children: [{ kind: "text" }] });
  });

  test("tags and attributes that run or load code are refused", () => {
    const errors = (markup: string) => {
      const result = parseCanvasMarkup(markup);
      return result.ok ? [] : result.errors;
    };
    expect(errors("<script>alert(1)</script>")[0]).toContain("<script> is not allowed");
    expect(errors(`<iframe src="https://example.test"></iframe>`)[0]).toContain("<iframe> is not allowed");
    expect(errors(`<img src="x" onerror="alert(1)">`)[0]).toContain("onerror is not allowed");
    expect(errors(`<a href=" java\tscript:alert(1)">x</a>`)[0]).toContain("javascript:");
    expect(errors(`<a href="#" target="_top">x</a>`)[0]).toContain("target is not allowed");
    expect(errors(`<div srcdoc="x"></div>`)[0]).toContain("srcdoc is not allowed");
    expect(errors(`<p>{{ x.constructor }}</p>`)[0]).toContain("constructor");
    expect(errors(`<p>{{ alert(1) }}</p>`)[0]).toContain("not a helper");
    expect(errors(`<p>{{ a.b() }}</p>`)[0]).toContain("only the $ helpers can be called");
    expect(errors(`<for as="x"></for>`)[0]).toContain("needs each");
    expect(errors(`<else></else>`)[0]).toContain("must follow an </if>");
  });
});

describe("expressions", () => {
  const scope = scopeOf({ items: [{ title: "A", n: 2 }, { title: "B", n: 3 }], s: "hi", obj: { a: 1 }, $now: Date.parse("2026-12-15T12:00:00Z") });

  test("paths, operators, literals and helpers", () => {
    const value = (source: string) => evaluate(parseExpression(source), scope);
    expect(value("items[1].title")).toBe("B");
    expect(value("items.length > 1 && !missing")).toBe(true);
    expect(value("s + ' there'")).toBe("hi there");
    expect(value("obj.a == 1 ? 'one' : 'other'")).toBe("one");
    expect(value("{ a: 1, b: [s] }")).toEqual({ a: 1, b: ["hi"] });
    expect(value("$sum(items, 'n')")).toBe(5);
    expect(value("$plural($len(items), 'item', 'items')")).toBe("2 items");
    expect(value("$relTime('2026-12-15T10:00:00Z')")).toBe("2 h ago");
    expect(value("$take(items, 1).length")).toBe(1);
  });

  test("only own properties are read", () => {
    expect(evaluate(parseExpression("obj['__proto__']"), scope)).toBeUndefined();
    expect(evaluate(parseExpression("obj.toString"), scope)).toBeUndefined();
    expect(evaluate(parseExpression("s.length"), scope)).toBe(2);
  });

  test("a template with one hole keeps the value; with text it is text", () => {
    expect(templateValue(parseTemplate("{{items}}"), scope)).toEqual([{ title: "A", n: 2 }, { title: "B", n: 3 }]);
    expect(templateValue(parseTemplate("n={{ obj.a }}"), scope)).toBe("n=1");
    expect(templateValue(parseTemplate("{{ missing }}!"), scope)).toBe("!");
  });
});
