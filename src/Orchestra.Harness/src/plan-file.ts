import type { PlanEntry } from "./types.js";

/**
 * Render a published plan as a markdown checklist for `plan.md` — a real file alongside
 * the structured `harness.plan` event the web UI's Plan tab renders, for the case a user
 * wants to read (or open outside our own UI) an actual plan document, not just a
 * structured record.
 *
 * Full-replacement on every call, matching `harness.plan`'s own full-replacement
 * semantics: this is regenerated whole each time, not appended to.
 *
 * Standard GFM checkboxes only (`[ ]`/`[x]`) — a non-standard third glyph for
 * "in progress" would render as literal text, not a checkbox widget, in GitHub, VS Code,
 * and most markdown viewers this file might be opened in outside our own web UI, so
 * in-progress is a text suffix instead. Priority is shown only when it isn't "medium",
 * mirroring `PlanPane.tsx`'s own `entry.priority !== 'medium'` convention so the file and
 * the Plan tab never disagree on what's worth calling out.
 */
export function formatPlanAsMarkdown(entries: PlanEntry[]): string {
  const lines = entries.map((e) => {
    const box = e.status === "completed" ? "[x]" : "[ ]";
    const inProgress = e.status === "in_progress" ? " (in progress)" : "";
    const priority = e.priority !== "medium" ? ` _(${e.priority})_` : "";
    return `- ${box} ${e.content}${inProgress}${priority}`;
  });
  return `# Plan\n\n${lines.join("\n")}\n`;
}
