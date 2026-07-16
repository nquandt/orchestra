import { defineCommand, defineGroup } from "@bunli/core";
import { request } from "../lib/api.ts";
import {
  clearLocalProject,
  resolveProjectContext,
  writeLocalProject,
} from "../lib/local-project.ts";
import { resolveProjectRef } from "../lib/projects.ts";
import { print, success } from "../lib/output.ts";
import { baseOptions, requirePositional, resolveConfig } from "../lib/options.ts";

const list = defineCommand({
  name: "list",
  description: "List Orchestra projects",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const result = await request(cfg.apiUrl, "/api/projects", { token: cfg.token });
    print(result, {
      columns: ["id", "name", "branch", "defaultModel", "defaultMode", "repoIds"],
      headers: {
        id: "ID",
        defaultModel: "MODEL",
        defaultMode: "MODE",
        repoIds: "REPOS",
      },
    });
  },
});

const show = defineCommand({
  name: "show",
  description: "Show the active project for this directory",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const ctx = resolveProjectContext();

    const out: Record<string, string> = {
      projectId: cfg.projectId || "(not set)",
      source:
        ctx.source === "env"
          ? "ORCA_PROJECT_ID env"
          : ctx.source === "local"
            ? `.orchestra/project.json`
            : "(not set)",
    };
    if (ctx.projectName) out.projectName = ctx.projectName;
    if (ctx.path) out.path = ctx.path;
    print(out);
  },
});

const set = defineCommand({
  name: "set",
  description: "Bind this repo directory to an Orchestra project — usage: orca project set <name-or-id>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const ref = requirePositional(positional, 0, "name-or-id");
    const project = await resolveProjectRef(cfg.apiUrl, cfg.token, ref);
    const path = writeLocalProject({
      projectId: project.id,
      projectName: project.name,
    });
    success(`Project set to ${project.name} (${project.id})`);
    console.log(`Saved to ${path}`);
  },
});

const unset = defineCommand({
  name: "unset",
  description: "Remove the local .orchestra/project.json binding for this repo",
  options: { ...baseOptions },
  handler: async () => {
    if (!clearLocalProject()) {
      console.log("(no local project binding in this repo)");
      return;
    }
    success("Local project binding removed");
  },
});

export default defineGroup({
  name: "project",
  description: "Manage projects",
  commands: [list, show, set, unset],
});
