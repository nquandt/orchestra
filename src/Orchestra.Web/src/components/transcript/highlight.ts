import type { HighlighterCore } from 'shiki';

/**
 * Syntax highlighting, loaded lazily and on demand.
 *
 * Shiki is a real TextMate grammar engine, so a grammar is tens of kilobytes and
 * the WASM regex engine is a few hundred. Nothing here is in the initial bundle:
 * the highlighter and each language are `import()`ed the first time a code block
 * of that language is actually rendered. A transcript with no code costs
 * nothing, and one with three TypeScript blocks loads TypeScript once.
 *
 * The same highlighter instance is shared with the diff renderer, which is the
 * other reason this is a module-level singleton rather than a hook.
 */

/** Languages worth pre-mapping. Anything else falls back to plain text. */
const LANGS: Record<string, () => Promise<unknown>> = {
  ts: () => import('shiki/langs/typescript.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  js: () => import('shiki/langs/javascript.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  sh: () => import('shiki/langs/bash.mjs'),
  shell: () => import('shiki/langs/bash.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  py: () => import('shiki/langs/python.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  cs: () => import('shiki/langs/csharp.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  yml: () => import('shiki/langs/yaml.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  xml: () => import('shiki/langs/xml.mjs'),
  md: () => import('shiki/langs/markdown.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  dockerfile: () => import('shiki/langs/docker.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  rs: () => import('shiki/langs/rust.mjs'),
};

/** Map a fenced-code language hint onto a grammar we carry, or null for plain. */
export function normalizeLang(lang: string | undefined): string | null {
  if (!lang) return null;
  const key = lang.toLowerCase();
  return key in LANGS ? key : null;
}

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loaded = new Set<string>();

async function getHighlighter(): Promise<HighlighterCore> {
  highlighterPromise ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, theme] = await Promise.all([
      import('shiki/core'),
      import('shiki/engine/javascript'),
      // One theme, chosen to sit on our zinc surfaces rather than bring its own
      // background — the wrapper supplies that from the design tokens.
      import('shiki/themes/github-dark-default.mjs'),
    ]);
    return createHighlighterCore({
      themes: [theme],
      langs: [],
      // The JavaScript regex engine rather than Oniguruma: the WASM build is
      // ~620 kB, which is a lot to ship so a chat transcript can colour a code
      // fence. The JS engine handles every grammar in LANGS. `forgiving` makes
      // an unsupported pattern degrade to a missed highlight instead of a throw,
      // which suits a surface where highlighting is a nicety.
      engine: createJavaScriptRegexEngine({ forgiving: true }),
    });
  })();
  return highlighterPromise;
}

/**
 * Highlight `code` as `lang`, returning HTML for a `<pre>`.
 *
 * Returns null when the language is unknown or highlighting fails — callers fall
 * back to plain text. Highlighting is a nicety; a transcript that renders
 * unhighlighted is fine, one that throws is not.
 */
export async function highlight(code: string, lang: string): Promise<string | null> {
  const key = normalizeLang(lang);
  if (!key) return null;
  try {
    const hl = await getHighlighter();
    if (!loaded.has(key)) {
      const grammar = await LANGS[key]();
      await hl.loadLanguage(grammar as never);
      loaded.add(key);
    }
    return hl.codeToHtml(code, {
      lang: key,
      theme: 'github-dark-default',
      // The theme's own background would fight the surface the block sits on.
      colorReplacements: { '#0d1117': 'transparent' },
    });
  } catch {
    return null;
  }
}
