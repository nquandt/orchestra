import { defineCommand, defineGroup, option } from "@bunli/core";
import { z } from "zod";
import { request } from "../lib/api.ts";
import { print, success } from "../lib/output.ts";
import { baseOptions, requirePositional, resolveConfig } from "../lib/options.ts";

// Remote interactive sessions (spec/openspecs/session-attach.md).
// Sessions are not jobs: `orca job list` excludes them; this is their surface.

const ENDED_STATUSES = new Set(["Completed", "Failed", "Cancelled"]);

const list = defineCommand({
  name: "list",
  description: "List remote sessions (live by default; --all includes ended)",
  options: {
    all: option(z.boolean().default(false), {
      description: "Include ended sessions",
      argumentKind: "flag",
    }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const sessions = await request(cfg.apiUrl, "/api/sessions", { token: cfg.token });
    const rows = (Array.isArray(sessions) ? sessions : []).filter(
      (s: any) => flags.all || !ENDED_STATUSES.has(s.status),
    );
    print(rows, {
      columns: ["id", "branch", "status", "model", "createdAt"],
      headers: { id: "ID", branch: "BRANCH", status: "STATUS", model: "MODEL", createdAt: "CREATED" },
    });
  },
});

const show = defineCommand({
  name: "show",
  description: "Show a remote session — usage: orca session show <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    const result = await request(cfg.apiUrl, `/api/sessions/${id}`, { token: cfg.token });
    print(result);
  },
});

const end = defineCommand({
  name: "end",
  description: "End a remote session (worker pushes final state, sandbox is deleted) — usage: orca session end <id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    await request(cfg.apiUrl, `/api/sessions/${id}`, { method: "DELETE", token: cfg.token });
    success(`Session ${id} ended`);
  },
});

export default defineGroup({
  name: "session",
  description: "Manage remote interactive sessions (list, show, end) — attach with: orca agent tui --attach <id>",
  commands: [list, show, end],
});
