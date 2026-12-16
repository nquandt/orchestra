// The Markdown method of "react-lite" in spike 0.7: remend + marked + DOMPurify, one cached HTML string for each block.
// A later phase moves the framework-free part (blockHtml, splitBlocks) to `client-runtime`.
import { memo, useMemo } from "react";
import { Lexer, Parser, Renderer } from "marked";
import remend from "remend";
import DOMPurify from "dompurify";
import { isExternalHref } from "./links.ts";

export { isExternalHref };

// Without a DOM (the tests of the repository root) DOMPurify has no hooks.
if (typeof DOMPurify.addHook === "function") DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName !== "A") return;
  const href = node.getAttribute("href");
  if (!href || !isExternalHref(href, window.location.origin)) return;
  node.setAttribute("target", "_blank");
  node.setAttribute("rel", "noopener noreferrer");
});

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]!);

/** A renderer that shows raw HTML in the Markdown as text (a work item brief): no tag of the text reaches the page. */
const textHtmlRenderer = new Renderer();
textHtmlRenderer.html = ({ text }) => escapeHtml(text);

/**
 * The HTML of Markdown, before DOMPurify. `html: false` shows raw HTML of the text as text; with `html: true` (the
 * transcript) the tags stay and DOMPurify keeps the safe ones. Exported for the tests (they have no DOM).
 */
export function markdownHtml(raw: string, html = true): string {
  return Parser.parse(Lexer.lex(raw, { gfm: true }), html ? { gfm: true } : { gfm: true, renderer: textHtmlRenderer });
}

const cache = new Map<string, string>();
/** The sanitized HTML of one block, cached. */
function blockHtml(raw: string, html: boolean): string {
  const key = html ? `h:${raw}` : `t:${raw}`;
  let result = cache.get(key);
  if (result === undefined) {
    result = DOMPurify.sanitize(markdownHtml(raw, html));
    if (cache.size > 5000) cache.clear();
    cache.set(key, result);
  }
  return result;
}
const Block = memo(function Block({ raw, html }: { raw: string; html: boolean }) {
  return <div dangerouslySetInnerHTML={{ __html: blockHtml(raw, html) }} />;
});
/**
 * Markdown text (GFM: headings, lists, code, links, tables), sanitized; the `md` class styles it. `html: false` shows raw
 * HTML as text, for text that people type for others to read (a work item brief).
 */
export const Markdown = memo(function Markdown({ text, streaming, html = true, className }: { text: string; streaming: boolean; html?: boolean; className?: string }) {
  const blocks = useMemo(
    () => Lexer.lex(streaming ? remend(text) : text, { gfm: true }).filter((t) => t.type !== "space").map((t) => t.raw),
    [text, streaming],
  );
  return <div className={className ? `md ${className}` : "md"}>{blocks.map((raw, i) => <Block key={i} raw={raw} html={html} />)}</div>;
});
