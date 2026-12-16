/**
 * The read-only data that Overview canvases need and the other routes do not give: the state changes of the work
 * items of a project over a range of days, and the work that agents submitted for review, counted by day or week.
 * Both come from `work_transitions`; any member of the project (a viewer too) may read them.
 */
import { allows, type CompletedByAgent, type WorkHistory, type WorkState } from "@orchestra/orchestra-contract";
import { OrchestraError, type Caller } from "./store.ts";
import type { Db, Tx } from "./db.ts";

/** The most changes that one history answer holds (the newest are kept). */
export const WORK_HISTORY_MAX = 5000;
const DAY = 86_400_000;

async function readAccess(tx: Tx, caller: Caller, projectId: string): Promise<void> {
  const row = await tx.get<{ role: string }>(
    `SELECT m.role FROM projects p JOIN project_members m ON m.project_id = p.id
     WHERE p.id = ? AND p.tenant_id = ? AND m.user_id = ?`,
    projectId, caller.tenant, caller.id,
  );
  if (!row || !allows(row.role as never, "read")) throw new OrchestraError("not_found", "no such project");
}

/** The start (UTC midnight) of the day, or of the week (Monday), of a time. */
export function bucketStart(at: Date, bucket: "day" | "week"): Date {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  if (bucket === "day") return day;
  const sinceMonday = (day.getUTCDay() + 6) % 7;
  return new Date(day.getTime() - sinceMonday * DAY);
}

export class CanvasMetrics {
  constructor(readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  async workHistory(caller: Caller, projectId: string, days: number): Promise<WorkHistory> {
    const to = this.now();
    const from = new Date(to.getTime() - days * DAY);
    return this.db.tx(async (tx) => {
      await readAccess(tx, caller, projectId);
      const rows = await tx.all<{ item_id: string; title: string; from_state: WorkState | null; to_state: WorkState; cause: string; actor: string; at: string }>(
        `SELECT t.item_id, w.title, t."from" AS from_state, t."to" AS to_state, t.cause, t.actor, t.at
         FROM work_transitions t JOIN work_items w ON w.id = t.item_id
         WHERE w.project_id = ? AND t.at >= ? AND t.at <= ? ORDER BY t.at DESC, t.id DESC LIMIT ?`,
        projectId, from.toISOString(), to.toISOString(), WORK_HISTORY_MAX + 1,
      );
      const truncated = rows.length > WORK_HISTORY_MAX;
      const kept = rows.slice(0, WORK_HISTORY_MAX).reverse();
      return {
        from: from.toISOString(), to: to.toISOString(), truncated,
        items: kept.map((row) => ({ itemId: row.item_id, title: row.title, from: row.from_state, to: row.to_state, cause: row.cause, actor: row.actor, at: row.at })),
      };
    });
  }

  /** Work that an agent session submitted for review (`in_review` with the cause `submitted`), in buckets, empty ones too. */
  async completedByAgent(caller: Caller, projectId: string, days: number, bucket: "day" | "week"): Promise<CompletedByAgent> {
    const to = this.now();
    const from = bucketStart(new Date(to.getTime() - (days - 1) * DAY), bucket);
    return this.db.tx(async (tx) => {
      await readAccess(tx, caller, projectId);
      const rows = await tx.all<{ at: string }>(
        `SELECT t.at FROM work_transitions t JOIN work_items w ON w.id = t.item_id
         WHERE w.project_id = ? AND t."to" = 'in_review' AND t.cause = 'submitted' AND t.at >= ? AND t.at <= ?`,
        projectId, from.toISOString(), to.toISOString(),
      );
      const counts = new Map<string, number>();
      const step = bucket === "day" ? DAY : 7 * DAY;
      for (let start = from.getTime(); start <= to.getTime(); start += step) counts.set(new Date(start).toISOString().slice(0, 10), 0);
      for (const row of rows) {
        const key = bucketStart(new Date(row.at), bucket).toISOString().slice(0, 10);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const buckets = [...counts].map(([start, count]) => ({ start, count }));
      return { from: from.toISOString(), to: to.toISOString(), bucket, buckets, total: rows.length };
    });
  }
}
