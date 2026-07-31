import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { request } from "../lib/api.ts";
import { print } from "../lib/output.ts";
import { baseOptions, resolveConfig } from "../lib/options.ts";

// The audit log answers what a principal was PERMITTED to do at a past moment — a question current
// grant tables cannot answer, because they only hold the present. Work provenance is a different
// question, answered by the actor columns on jobs and tasks (orca job show / orca task show).
//
// Requires an owner or admin role in at least one team. Control-plane records are in a separate table
// and are never returned here.

export default defineCommand({
  name: "audit",
  description: "Read the tenant audit log — authority changes: grants, shares, visibility, limits",
  options: {
    subjectType: option(z.string().optional(), {
      description: "Filter by subject type (TeamMembership, ProjectGrant, SessionShare, Job, ...)",
    }),
    subjectId: option(z.string().optional(), { description: "Filter by subject id" }),
    actorId: option(z.string().optional(), { description: "Filter by acting principal id" }),
    since: option(z.string().optional(), { description: "ISO timestamp lower bound" }),
    until: option(z.string().optional(), { description: "ISO timestamp upper bound" }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);

    const query = new URLSearchParams();
    if (flags.subjectType) query.set("subjectType", flags.subjectType);
    if (flags.subjectId) query.set("subjectId", flags.subjectId);
    if (flags.actorId) query.set("actorId", flags.actorId);
    if (flags.since) query.set("since", flags.since);
    if (flags.until) query.set("until", flags.until);

    const qs = query.toString();
    const events = await request(cfg.apiUrl, `/api/audit${qs ? `?${qs}` : ""}`, { token: cfg.token });
    print(Array.isArray(events) ? events : [], {
      columns: ["occurredAt", "actorType", "actorId", "action", "subjectType", "subjectId"],
      headers: {
        occurredAt: "WHEN",
        actorType: "ACTOR TYPE",
        actorId: "ACTOR",
        action: "ACTION",
        subjectType: "SUBJECT TYPE",
        subjectId: "SUBJECT",
      },
    });
  },
});
