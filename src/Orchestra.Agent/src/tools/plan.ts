import type { ToolDefinition } from "../types.js";

/** One line of a published plan. Shaped after ACP's plan entry. */
export interface PlanEntry {
  content: string;
  priority: "high" | "medium" | "low";
  status: "pending" | "in_progress" | "completed";
}

export type PlanHandler = (entries: PlanEntry[]) => void;

/**
 * Format a published plan as the instruction message for a "build from this plan" turn.
 * Priority is deliberately dropped — it's Plan-tab presentation metadata, not something
 * the model needs restated back to it.
 */
export function formatPlanAsInstruction(entries: PlanEntry[]): string {
  const steps = entries.map((e, i) => `${i + 1}. ${e.content}`).join("\n");
  return `Execute the following plan:\n\n${steps}`;
}

const PRIORITIES = new Set(["high", "medium", "low"]);
const STATUSES = new Set(["pending", "in_progress", "completed"]);

/** Coerce loosely-shaped model output into PlanEntry[], dropping entries with no content. */
export function normalizePlanEntries(raw: unknown): PlanEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: PlanEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const content = typeof rec.content === "string" ? rec.content.trim() : "";
    if (!content) continue;
    const priority = typeof rec.priority === "string" && PRIORITIES.has(rec.priority)
      ? (rec.priority as PlanEntry["priority"])
      : "medium";
    const status = typeof rec.status === "string" && STATUSES.has(rec.status)
      ? (rec.status as PlanEntry["status"])
      : "pending";
    entries.push({ content, priority, status });
  }
  return entries;
}

/**
 * The `plan` tool — how the agent publishes a plan as a structured record rather than
 * as markdown headings a client has to parse back out of the transcript (AGENTS.md
 * standing rule). Available only in plan mode.
 *
 * Full replacement on every call, matching ACP's rule for its clients: a client that
 * joins late or replays from the event log converges on the same plan without needing
 * every intermediate event.
 */
export function buildPlanTool(onPlan: PlanHandler): ToolDefinition {
  return {
    name: "plan",
    description:
      "Publish your plan for this task so the user can read it. Each call REPLACES the " +
      "previous plan in full — always send the complete list of steps, never a delta. " +
      "Call it again whenever a step's status changes or the plan itself changes.",
    parameters: {
      type: "object",
      properties: {
        entries: {
          type: "array",
          description: "The complete plan, in the order the steps would be carried out.",
          items: {
            type: "object",
            properties: {
              content: { type: "string", description: "What this step does" },
              priority: { type: "string", enum: ["high", "medium", "low"] },
              status: { type: "string", enum: ["pending", "in_progress", "completed"] },
            },
            required: ["content"],
          },
        },
      },
      required: ["entries"],
    },
    async execute(args) {
      const entries = normalizePlanEntries(args.entries);
      if (entries.length === 0) {
        return {
          content: "Error: `entries` must be a non-empty array of steps, each with `content`.",
          isError: true,
        };
      }
      onPlan(entries);
      return {
        content:
          `Plan published (${entries.length} step${entries.length === 1 ? "" : "s"}). ` +
          `The user can see it. Send the complete list again whenever it changes.`,
        isError: false,
      };
    },
  };
}
