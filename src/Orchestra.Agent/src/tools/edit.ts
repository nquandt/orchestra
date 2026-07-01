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
      const occurrences = text.split(oldString).length - 1;
      if (occurrences === 0) return { content: `Error: old_string not found in ${full}`, isError: true };
      if (occurrences > 1 && !replaceAll) {
        return { content: `Error: old_string matches ${occurrences} locations in ${full}; pass replace_all or use a more specific match`, isError: true };
      }
      const updated = replaceAll ? text.split(oldString).join(newString) : text.replace(oldString, newString);
      await Bun.write(full, updated);
      return { content: `Edited ${full} (${occurrences} occurrence${occurrences === 1 ? "" : "s"})`, isError: false };
    } catch (err) {
      return { content: `Error editing file: ${(err as Error).message}`, isError: true };
    }
  },
};
