import { defineCommand, defineGroup, option } from "@bunli/core";
import { z } from "zod";
import { request } from "../lib/api.ts";
import { print } from "../lib/output.ts";
import { baseOptions, resolveConfig } from "../lib/options.ts";

const list = defineCommand({
  name: "list",
  description: "List rolling log files on the API container",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const result = await request(cfg.apiUrl, "/api/logs/files", { token: cfg.token });
    print(result, { format: "json" });
  },
});

const tail = defineCommand({
  name: "tail",
  description: "Tail rolling container logs — usage: orca logs tail [--file orchestra-api.log] [--lines 200]",
  options: {
    file: option(z.string().optional(), { description: "Log file name (default: primary service log)" }),
    lines: option(z.coerce.number().optional(), { description: "Number of lines (default 200, max 5000)" }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const params = new URLSearchParams();
    if (flags.file) params.set("file", flags.file as string);
    if (flags.lines) params.set("lines", String(flags.lines));
    const qs = params.toString();
    const result = await request(cfg.apiUrl, `/api/logs/tail${qs ? `?${qs}` : ""}`, { token: cfg.token });
    if (!result?.lines?.length) {
      print(result, { format: "json" });
      return;
    }
    for (const line of result.lines as string[]) console.log(line);
  },
});

export default defineGroup({
  name: "logs",
  description: "Tail rolling container log files from the Orchestra API",
  commands: [list, tail],
});
