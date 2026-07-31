import { defineCommand, defineGroup } from "@bunli/core";
import { z } from "zod";
import { option } from "@bunli/core";
import { request } from "../lib/api.ts";
import { print } from "../lib/output.ts";
import { baseOptions, resolveConfig } from "../lib/options.ts";

/**
 * `orca agent identity` — agent identities, grants, and spend
 * (spec/openspecs/access-control.md — "API").
 *
 * Identities are normally DECLARED in a repo and reconciled, not created here. These commands are
 * for inspecting what is currently in force: "which agents can touch this, and with what" should be
 * answerable without opening the database.
 */

const list = defineCommand({
  name: "list",
  description: "List agent identities and their capabilities",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const result = await request(cfg.apiUrl, "/api/agents", { token: cfg.token });
    print(result, {
      columns: ["slug", "source", "capabilities", "enabled", "principalId"],
      headers: {
        slug: "AGENT",
        source: "SOURCE",
        capabilities: "CAPABILITIES",
        enabled: "ENABLED",
        principalId: "PRINCIPAL",
      },
    });
  },
});

const show = defineCommand({
  name: "show",
  description: "Show one agent identity",
  options: {
    ...baseOptions,
    id: option(z.string(), { description: "Agent slug or principal id" }),
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const result = await request(cfg.apiUrl, `/api/agents/${flags.id}`, { token: cfg.token });
    print(result);
  },
});

const grants = defineCommand({
  name: "grants",
  description: "List an agent's row-level grants",
  options: {
    ...baseOptions,
    id: option(z.string(), { description: "Agent slug or principal id" }),
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const result = await request(cfg.apiUrl, `/api/agents/${flags.id}/grants`, { token: cfg.token });
    print(result, {
      columns: ["scopeType", "scopeId", "role", "createdAt"],
      headers: { scopeType: "SCOPE", scopeId: "TARGET", role: "ROLE", createdAt: "GRANTED" },
    });
  },
});

const usage = defineCommand({
  name: "usage",
  description: "Show an agent's rolling spend against its limits",
  options: {
    ...baseOptions,
    id: option(z.string(), { description: "Agent slug or principal id" }),
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const result = await request(cfg.apiUrl, `/api/agents/${flags.id}/usage`, { token: cfg.token });
    print(result);
  },
});

export default defineGroup({
  name: "identity",
  description: "Inspect agent identities, grants, and spend",
  commands: [list, show, grants, usage],
});
