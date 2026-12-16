// The pure parts of the Overview page: which canvas shows first, and the `.canvas.json` files.
import { validateCanvas, type CanvasDocument, type CanvasList } from "@orchestra/orchestra-contract";

/** The canvas that the Overview shows first: the person's default, the template they use, the project default, the built-in one. */
export function activeCanvasId(list: CanvasList): string {
  const own = list.choice.defaultCanvasId;
  if (own && list.personal.some((canvas) => canvas.id === own)) return own;
  for (const id of [list.choice.templateId, list.projectDefaultTemplateId]) {
    if (id && list.templates.some((template) => template.id === id)) return id;
  }
  return "builtin";
}

/** A file name from the name of a canvas: `my-overview.canvas.json`. */
export function canvasFileName(document: Pick<CanvasDocument, "name">): string {
  const base = document.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${base || "canvas"}.canvas.json`;
}

/** The text of a `.canvas.json` file: the document only (no ids, no author). */
export function canvasFileText(document: CanvasDocument): string {
  const { kind, version, name, description, markup, script, needs } = document;
  return `${JSON.stringify({ kind, version, name, description, markup, script, needs }, null, 2)}\n`;
}

/** Reads a `.canvas.json` file; the server checks it again when it is saved. */
export function parseCanvasFile(text: string): { ok: true; document: CanvasDocument } | { ok: false; errors: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, errors: ["the file is not JSON"] };
  }
  return validateCanvas(value);
}

/** Downloads the document as a `.canvas.json` file. */
export function exportCanvas(document: CanvasDocument): void {
  const url = URL.createObjectURL(new Blob([canvasFileText(document)], { type: "application/json" }));
  const link = window.document.createElement("a");
  link.href = url;
  link.download = canvasFileName(document);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
