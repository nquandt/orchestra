import { expect, test } from "bun:test";
import { markdownHtml } from "../src/lib/markdown.tsx";

// The tests have no DOM: DOMPurify does not run here, so these check what marked gives it.
test("a brief renders headings, lists, code and links", () => {
  expect(markdownHtml("## Working rules")).toBe("<h2>Working rules</h2>\n");
  expect(markdownHtml("- one\n- two", false)).toBe("<ul>\n<li>one</li>\n<li>two</li>\n</ul>\n");
  expect(markdownHtml("Use `bun test` and [the guide](https://example.com/g).", false))
    .toBe('<p>Use <code>bun test</code> and <a href="https://example.com/g">the guide</a>.</p>\n');
  expect(markdownHtml("```ts\nconst a = 1 < 2;\n```", false)).toBe('<pre><code class="language-ts">const a = 1 &lt; 2;\n</code></pre>\n');
});

test("without HTML, raw HTML in the text shows as text", () => {
  expect(markdownHtml("<script>alert(1)</script>", false)).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(markdownHtml("Bold <b onclick=\"x()\">here</b>", false)).toBe("<p>Bold &lt;b onclick=&quot;x()&quot;&gt;here&lt;/b&gt;</p>\n");
  // The transcript keeps its tags (DOMPurify removes the unsafe ones in the browser); the two modes do not share a cache entry.
  expect(markdownHtml("Bold <b>here</b>")).toBe("<p>Bold <b>here</b></p>\n");
});
