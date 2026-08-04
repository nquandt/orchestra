import { resolve } from "node:path";
import type { ToolDefinition } from "../types.js";

export const editTool: ToolDefinition = {
  name: "edit",
  description: "Replace an exact string occurrence in a file. Fails if old_string is not found or is not unique.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path (absolute or relative to cwd)" },
      old_string: { type: "string", description: "Exact text to replace" },
      new_string: { type: "string", description: "Replacement text" },
      replace_all: { type: "boolean", description: "Replace all occurrences instead of requiring exactly one" },
    },
    required: ["path", "old_string", "new_string"],
  },
  async execute(args, ctx) {
    const path = String(args.path ?? "");
    const oldString = String(args.old_string ?? "");
    const newString = typeof args.new_string === "string" ? args.new_string : "";
    const replaceAll = args.replace_all === true;
    if (!path || !oldString) return { content: "Error: path and old_string are required", isError: true };
    const full = resolve(ctx.cwd, path);
    try {
      const file = Bun.file(full);
      if (!(await file.exists())) return { content: `Error: file not found: ${full}`, isError: true };
      const text = await file.text();

      // Match across line-ending styles before giving up.
      //
      // A CRLF checkout — every repo cloned on Windows, and plenty cloned
      // anywhere with `core.autocrlf` — hands the model text containing `\r\n`,
      // and the model composes `old_string` with plain `\n`, because that is what
      // models emit. The exact match then fails on a string the file demonstrably
      // contains, and the agent is told "old_string not found" about text it just
      // read. Both observed sessions hit this, twice each, on the same file.
      //
      // The retry converts the *needle* to the file's endings rather than
      // normalising the file: rewriting a CRLF file to LF would turn a one-line
      // edit into a whole-file diff.
      const isCrlf = text.includes("\r\n");
      const toCrlf = (s: string) => s.replace(/\r?\n/g, "\r\n");

      let needle = oldString;
      let replacement = newString;
      let occurrences = text.split(needle).length - 1;

      if (occurrences === 0 && isCrlf && oldString.includes("\n")) {
        const crlfNeedle = toCrlf(oldString);
        const crlfCount = text.split(crlfNeedle).length - 1;
        if (crlfCount > 0) {
          needle = crlfNeedle;
          // The replacement takes the file's endings too, so the edit does not
          // leave a block of LF lines stranded in a CRLF file.
          replacement = toCrlf(newString);
          occurrences = crlfCount;
        }
      }

      if (occurrences === 0) return { content: `Error: old_string not found in ${full}`, isError: true };
      if (occurrences > 1 && !replaceAll) {
        return { content: `Error: old_string matches ${occurrences} locations in ${full}; pass replace_all or use a more specific match`, isError: true };
      }
      const updated = replaceAll ? text.split(needle).join(replacement) : text.replace(needle, replacement);
      await Bun.write(full, updated);
      return { content: `Edited ${full} (${occurrences} occurrence${occurrences === 1 ? "" : "s"})`, isError: false };
    } catch (err) {
      return { content: `Error editing file: ${(err as Error).message}`, isError: true };
    }
  },
};
