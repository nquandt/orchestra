/**
 * Phase W2+W3 live verification:
 * 1. Create a REPO-LESS session via POST /api/sessions { repoIds: [] } (web path)
 * 2. Attach with RemoteSession (exactly what SessionView does), origin=web
 * 3. First reply arrives; PR endpoint returns 400 (no repo)
 * 4. Follow-up with origin=web round-trips; persisted user.message carries origin
 * 5. No git.* failure events in the event log (git protocol fully skipped)
 * 6. End session → terminal
 */
import { createRemoteSession } from "@orchestra/agent-client/remote";
import { resolveToken } from "./src/lib/auth.ts";

const apiUrl = "https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io";
const token = async () => (await resolveToken(apiUrl)).token;
const log = (m: string) => console.log(`[verify] ${new Date().toISOString()} ${m}`);

async function api(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const t = await token();
  const res = await fetch(`${apiUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

// 1. Repo-less create (the web /sessions/new path)
const created = await api("POST", "/api/sessions", {
  repoIds: [],
  prompt: "Smoke test: reply with a one-sentence greeting. No tools.",
  title: "W2/W3 verification (repo-less)",
});
if (created.status !== 201) throw new Error(`create failed: ${created.status} ${JSON.stringify(created.json)}`);
const id = created.json.id as string;
log(`repo-less session ${id} created (branch='${created.json.branch}', repoUrl='${created.json.repoUrl}')`);

// 2. Attach like SessionView
const session = createRemoteSession({ apiUrl, token, jobId: id, origin: "web" });
const replyP = new Promise<string>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("timeout waiting for reply")), 300_000);
  session.subscribe((evt) => {
    if (evt.type === "agent_end") {
      clearTimeout(timer);
      const last = [...session.getTranscript().messages].reverse().find((m) => m.role === "assistant");
      resolve(last?.content ?? "(none)");
    }
  });
});
await session.start();
log(`attached; waiting for first reply…`);
log(`reply 1: ${(await replyP).slice(0, 100)}`);

// 3. PR endpoint must 400
const pr = await api("POST", `/api/sessions/${id}/pr`, {});
log(`PR endpoint → ${pr.status} (${pr.json?.error ?? ""})`);
if (pr.status !== 400) throw new Error("expected 400 from PR endpoint on repo-less session");

// 4. Follow-up with origin
const reply2P = new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("timeout waiting for follow-up reply")), 300_000);
  session.subscribe((evt) => {
    if (evt.type === "agent_end") { clearTimeout(timer); resolve(); }
  });
});
await session.submitFollowUp("Thanks! Now reply with a short goodbye.");
await reply2P;
log("follow-up answered");

// 5. Event-log checks: user.message origin, no git failures
const eventsRes = await api("GET", `/api/sessions/${id}/event-log`);
const entries = eventsRes.json as Array<{ eventType: string; data: string }>;
const userMsgs = entries.filter((e) => e.eventType === "user.message").map((e) => JSON.parse(e.data));
const withOrigin = userMsgs.filter((m) => m.origin === "web");
log(`user.message events: ${userMsgs.length}, with origin=web: ${withOrigin.length}`);
if (withOrigin.length === 0) throw new Error("no user.message carried origin=web");
const gitEvents = entries.filter((e) => e.eventType.startsWith("git."));
log(`git.* events: ${gitEvents.length} (${gitEvents.map((e) => e.eventType).join(",") || "none"})`);
if (gitEvents.length > 0) throw new Error("repo-less session emitted git events");

// 6. End
await api("DELETE", `/api/sessions/${id}`);
log("DELETE sent; polling for terminal…");
for (let i = 0; i < 30; i++) {
  const info = await api("GET", `/api/sessions/${id}`);
  if (["Cancelled", "Completed", "Failed"].includes(info.json?.status)) {
    log(`terminal: ${info.json.status}`);
    session.dispose();
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, 4000));
}
throw new Error("never reached terminal status");
