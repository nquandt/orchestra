import { defineCommand, defineGroup, option } from "@bunli/core";
import { z } from "zod";
import { request } from "../lib/api.ts";
import { print, success } from "../lib/output.ts";
import { baseOptions, requirePositional, resolveConfig } from "../lib/options.ts";

// Teams are the unit projects and jobs are owned by, and the unit most reads resolve through
// (spec/openspecs/access-control.md, "Permission rules").
//
// There is no platform administrator (ADR-16 decision 15), so a team's owners are the whole of its
// administration — which is why the API refuses to remove the last one.

const list = defineCommand({
  name: "list",
  description: "List the teams you belong to",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const teams = await request(cfg.apiUrl, "/api/teams", { token: cfg.token });
    print(Array.isArray(teams) ? teams : [], {
      columns: ["id", "name", "slug", "createdAt"],
      headers: { id: "ID", name: "NAME", slug: "SLUG", createdAt: "CREATED" },
    });
  },
});

const create = defineCommand({
  name: "create",
  description: "Create a team; you become its owner — usage: orca team create <name> [--slug <slug>]",
  options: {
    slug: option(z.string().optional(), {
      description: "URL slug, unique within your tenant (defaults to a slugified name)",
    }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const name = requirePositional(positional, 0, "name");
    const result = await request(cfg.apiUrl, "/api/teams", {
      method: "POST",
      token: cfg.token,
      body: { name, slug: flags.slug },
    });
    success(`Created team ${(result as any)?.id ?? ""}`.trim());
    print(result);
  },
});

const members = defineCommand({
  name: "members",
  description: "List a team's members — usage: orca team members <teamId>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "teamId");
    const rows = await request(cfg.apiUrl, `/api/teams/${id}/members`, { token: cfg.token });
    print(Array.isArray(rows) ? rows : [], {
      columns: ["principalId", "role", "createdAt"],
      headers: { principalId: "PRINCIPAL", role: "ROLE", createdAt: "JOINED" },
    });
  },
});

const add = defineCommand({
  name: "add",
  description:
    "Add or re-role a member (owner/admin only) — usage: orca team add <teamId> <principalId> [--role owner|admin|member]",
  options: {
    role: option(z.enum(["owner", "admin", "member"]).default("member"), {
      description: "owner and admin may manage membership; member may create work",
    }),
    ...baseOptions,
  },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "teamId");
    const principalId = requirePositional(positional, 1, "principalId");
    const result = await request(cfg.apiUrl, `/api/teams/${id}/members`, {
      method: "POST",
      token: cfg.token,
      body: { principalId, role: flags.role },
    });
    success(`${principalId} is now ${flags.role} of team ${id}`);
    print(result);
  },
});

const remove = defineCommand({
  name: "remove",
  description: "Remove a member (owner/admin only) — usage: orca team remove <teamId> <principalId>",
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const cfg = await resolveConfig(flags);
    const id = requirePositional(positional, 0, "teamId");
    const principalId = requirePositional(positional, 1, "principalId");
    await request(cfg.apiUrl, `/api/teams/${id}/members/${principalId}`, {
      method: "DELETE",
      token: cfg.token,
    });
    success(`Removed ${principalId} from team ${id}`);
  },
});

export default defineGroup({
  name: "team",
  description: "Manage teams and their membership (list, create, members, add, remove)",
  commands: [list, create, members, add, remove],
});
