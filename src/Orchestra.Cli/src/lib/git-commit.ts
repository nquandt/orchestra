import { execSync } from "node:child_process";
import { createLocalSession } from "@orchestra/agent-client";
import type { TranscriptMessage } from "@orchestra/agent-client";

export function execGit(cmd: string, cwd?: string): string {
  return execSync(cmd, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], cwd }).trim();
}

export function safeCommitMessage(msg: string): string {
  return msg.replace(/"/g, '\\"');
}

export function inGitRepo(cwd?: string): boolean {
  try {
    execGit("git rev-parse --is-inside-work-tree", cwd);
    return true;
  } catch {
    return false;
  }
}

export function ensureGitRepoOrThrow(cwd?: string): void {
  if (!inGitRepo(cwd)) throw new Error("Not in a git repository or git not available");
}

export function hasGitChanges(cwd?: string): boolean {
  try {
    return Boolean(execGit("git status --porcelain", cwd).trim());
  } catch {
    return false;
  }
}

export function stageAllChanges(cwd?: string): void {
  execGit("git add -A", cwd);
}

export function gitStagedDiffText(cwd?: string): string {
  const staged = execGit("git diff --cached", cwd);
  return staged.trim() ? `STAGED\n${staged}` : "";
}

export function gitDiffSummary(cwd?: string): { stat: string | null; files: string[] } {
  try {
    const stat = execGit("git diff --cached --stat", cwd);
    const names = execGit("git diff --cached --name-only", cwd);
    return {
      stat: stat.trim() ? stat.replace(/\s+/g, " ").trim().slice(0, 160) : null,
      files: names
        .split("\n")
        .map((f) => f.trim())
        .filter(Boolean),
    };
  } catch {
    return { stat: null, files: [] };
  }
}

function parseAssistantCommitJson(content: string): { subject: string; body: string } {
  const jsonMatch = content.match(/\{[\s\S]*\}/);
  if (!jsonMatch) throw new Error(`Agent did not return JSON. Content: ${content.slice(0, 200)}`);
  const parsed = JSON.parse(jsonMatch[0]) as { subject?: string; body?: string };
  const subject = String(parsed.subject ?? "").trim();
  const body = String(parsed.body ?? "").trim();
  if (!subject) throw new Error("Agent returned empty subject");
  return { subject, body };
}

function lastAssistantMessage(messages: TranscriptMessage[]): string {
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  return lastAssistant?.content?.trim() ?? "";
}

/** Ask a one-shot agent session to draft a commit subject/body from a staged diff. */
export async function inferCommitMessageWithAgent(opts: {
  promptSeed?: string;
  model?: string;
  cwd?: string;
  diff?: string;
}): Promise<string> {
  const diff = opts.diff ?? gitStagedDiffText(opts.cwd);
  if (!diff.trim()) throw new Error("No staged diff available for commit message generation");

  const prompt =
    opts.promptSeed ??
    `You are an expert software engineer. Write a concise git commit subject and a short body summary for the following diff.\n\nRules:\n- Output MUST be valid JSON with keys: subject, body.\n- subject <= 72 characters.\n- body <= 180 characters total (may be multiple sentences).\n- Do not include code fences or markdown.\n\nDIFF:\n${diff}`;

  const session = createLocalSession({
    prompt,
    cwd: opts.cwd,
    model: opts.model,
    mode: "interactive",
    jsonEvents: false,
    persistSession: false,
    maxFollowUps: 0,
  });

  const code = await session.run();
  if (code !== 0) throw new Error(`Agent run failed with code=${code}`);

  const content = lastAssistantMessage(session.getTranscript().messages);
  const { subject, body } = parseAssistantCommitJson(content);
  return body ? `${subject}\n\n${body}` : subject;
}

/** Prefix only the subject line when the message has a body. */
export function applyOrchestraPrefix(prefix: string, message: string): string {
  const [subjectLine, ...rest] = message.split(/\r?\n/);
  const finalSubject = `${prefix} ${subjectLine}`.slice(0, 100);
  return rest.length ? `${finalSubject}\n${rest.join("\n")}` : finalSubject;
}

export function runGitCommit(message: string, opts?: { cwd?: string; force?: boolean }): string {
  const noVerify = opts?.force ? " --no-verify" : "";
  execGit(`git commit -m "${safeCommitMessage(message)}"${noVerify}`, opts?.cwd);
  return execGit("git rev-parse HEAD", opts?.cwd);
}
