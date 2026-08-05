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

// --- Sharing (access-control.md phase 6) ---
//
// A share conveys transcript access, never project access. 'viewer' watches; 'collaborator' steers,
// and the API refuses a collaborator share unless the grantee already holds project read — checked
// again on every use, because project access can be revoked after the share is issued.

const shareList = defineCommand({
  name: "list",
  description: "List who a session is shared with — usage: orca session share list <sessionId>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "sessionId");
    const shares = await request(cfg.apiUrl, `/api/sessions/${id}/shares`, { token: cfg.token });
    print(Array.isArray(shares) ? shares : [], {
      columns: ["principalId", "role", "grantedByPrincipalId", "createdAt"],
      headers: {
        principalId: "PRINCIPAL",
        role: "ROLE",
        grantedByPrincipalId: "GRANTED BY",
        createdAt: "CREATED",
      },
    });
  },
});

const shareAdd = defineCommand({
  name: "add",
  description:
    "Share a session with a principal — usage: orca session share add <sessionId> <principalId> [--role viewer|collaborator]",
  options: {
    role: option(z.enum(["viewer", "collaborator"]).default("viewer"), {
      description: "viewer reads and streams; collaborator can also inject follow-ups",
    }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "sessionId");
    const principalId = requirePositional(positional, 1, "principalId");
    const result = await request(cfg.apiUrl, `/api/sessions/${id}/shares`, {
      method: "POST",
      token: cfg.token,
      body: { principalId, role: flags.role },
    });
    success(`Shared session ${id} with ${principalId} as ${flags.role}`);
    print(result);
  },
});

const shareRemove = defineCommand({
  name: "remove",
  description: "Revoke a share — usage: orca session share remove <sessionId> <principalId>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "sessionId");
    const principalId = requirePositional(positional, 1, "principalId");
    await request(cfg.apiUrl, `/api/sessions/${id}/shares/${principalId}`, {
      method: "DELETE",
      token: cfg.token,
    });
    success(`Revoked ${principalId}'s access to session ${id}`);
  },
});

const share = defineGroup({
  name: "share",
  description: "Share a session's transcript with a teammate (list, add, remove)",
  commands: [shareList, shareAdd, shareRemove],
});

const visibility = defineCommand({
  name: "visibility",
  description:
    "Set who else in the tenant can read a session — usage: orca session visibility <id> <private|project|team>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    const value = requirePositional(positional, 1, "visibility");
    const result = await request(cfg.apiUrl, `/api/sessions/${id}`, {
      method: "PATCH",
      token: cfg.token,
      body: { visibility: value },
    });
    success(`Session ${id} is now ${value}`);
    print(result);
  },
});

const mode = defineCommand({
  name: "mode",
  description:
    "Switch a running session's agent mode — usage: orca session mode <id> <agent|plan|ask>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "id");
    const value = requirePositional(positional, 1, "mode");
    await request(cfg.apiUrl, `/api/sessions/${id}/mode`, {
      method: "POST",
      token: cfg.token,
      body: { mode: value },
    });
    // No echo of the session row: the switch is a command to a running sandbox, and the
    // row's AgentMode is the create-time record, so printing it back would show the old
    // value and read as a failure.
    success(`Session ${id} switched to ${value} mode`);
  },
});

export default defineGroup({
  name: "session",
  description:
    "Manage remote interactive sessions (list, show, end, mode, share, visibility) — attach with: orca agent tui --attach <id>",
  commands: [list, show, end, mode, share, visibility],
});
