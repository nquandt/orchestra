import { resolve } from "node:path";
import type { ToolDefinition } from "../types.js";

export const readTool: ToolDefinition = {
  name: "read",
  description: "Read a file, optionally a line range.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path (absolute or relative to cwd)" },
      offset: { type: "number", description: "1-indexed line to start from" },
      limit: { type: "number", description: "Max number of lines to read" },
    },
    required: ["path"],
  },
  async execute(args, ctx) {
    const path = String(args.path ?? "");
    if (!path) return { content: "Error: path is required", isError: true };
    const full = resolve(ctx.cwd, path);
    try {
      const file = Bun.file(full);
      if (!(await file.exists())) return { content: `Error: file not found: ${full}`, isError: true };
      const text = await file.text();
      const offset = typeof args.offset === "number" ? args.offset : 1;
      const limit = typeof args.limit === "number" ? args.limit : undefined;
      const lines = text.split("\n");
      const start = Math.max(0, offset - 1);
      const slice = limit ? lines.slice(start, start + limit) : lines.slice(start);
      const numbered = slice.map((l, i) => `${start + i + 1}\t${l}`).join("\n");
      return { content: numbered, isError: false };
    } catch (err) {
      return { content: `Error reading file: ${(err as Error).message}`, isError: true };
    }
  },
};
