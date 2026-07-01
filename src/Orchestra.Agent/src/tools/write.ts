import { resolve, dirname } from "node:path";
import { mkdir } from "node:fs/promises";
import type { ToolDefinition } from "../types.js";

export const writeTool: ToolDefinition = {
  name: "write",
  description: "Write content to a file, creating it (and parent directories) if needed, overwriting if it exists.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path (absolute or relative to cwd)" },
      content: { type: "string", description: "Content to write" },
    },
    required: ["path", "content"],
  },
  async execute(args, ctx) {
    const path = String(args.path ?? "");
    if (!path) return { content: "Error: path is required", isError: true };
    const content = typeof args.content === "string" ? args.content : "";
    const full = resolve(ctx.cwd, path);
    try {
      await mkdir(dirname(full), { recursive: true });
      await Bun.write(full, content);
      return { content: `Wrote ${content.length} bytes to ${full}`, isError: false };
    } catch (err) {
      return { content: `Error writing file: ${(err as Error).message}`, isError: true };
    }
  },
};
