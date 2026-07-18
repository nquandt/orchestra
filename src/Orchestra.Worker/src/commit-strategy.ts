/**
 * Commit message generation strategy for sandbox jobs.
 *
 * Instead of using a static commit message based on the job prompt,
 * we generate a clear, descriptive message from the actual diff using
 * a temporary, isolated agent session with the default model.
 *
 * This keeps the main agent session context clean and produces better
 * commit messages that reflect the actual work done.
 */

import type { WorkerContext } from "./context.js";
import { execSync } from "node:child_process";

export interface CommitMessageGeneratorOptions {
  /** Model to use for message generation (e.g., "gpt-4o"). Defaults to env.DEFAULT_MODEL. */
  model?: string;
  /** Working directory. Defaults to job's repoDir. */
  cwd?: string;
  /** Max time to wait for the generator (ms). Defaults to 30s. */
  timeoutMs?: number;
}

/**
 * Generate a clear, descriptive commit message from the current diff.
 * Uses a temporary agent session with the default model.
 *
 * Falls back to a basic message if generation fails or times out.
 */
export async function generateCommitMessage(
  ctx: WorkerContext,
  opts?: CommitMessageGeneratorOptions,
): Promise<string> {
  const cwd = opts?.cwd ?? ctx.cfg.repoDir;
  const timeoutMs = opts?.timeoutMs ?? 30_000;

  // Get the staged diff
  let diff: string;
  try {
    diff = execSync("git diff --cached", {
      cwd,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 5_000,
    });
  } catch {
    ctx.log("commit-strategy: failed to get diff, using fallback message");
    return buildFallbackCommitMessage(ctx);
  }

  if (!diff.trim()) {
    ctx.log("commit-strategy: no staged diff, using fallback message");
    return buildFallbackCommitMessage(ctx);
  }

  try {
    ctx.log("commit-strategy: generating commit message from diff...");
    const message = await invokeMessageGenerator(diff, {
      model: opts?.model,
      timeoutMs,
    });
    ctx.log(`commit-strategy: generated message (${message.split("\n")[0]!.slice(0, 60)}...)`);
    return message;
  } catch (err) {
    ctx.log(`commit-strategy: generation failed (${err instanceof Error ? err.message : String(err)}), using fallback`);
    return buildFallbackCommitMessage(ctx);
  }
}

/**
 * Invoke a temporary agent session to generate a commit message from the diff.
 * The session runs in an isolated context and does not pollute the main session.
 */
async function invokeMessageGenerator(
  diff: string,
  opts: { model?: string; timeoutMs?: number },
): Promise<string> {
  // Dynamically import to avoid circular deps and reduce startup cost
  const { createLocalSession } = await import("@orchestra/agent-client");

  const prompt = `You are an expert software engineer. Analyze the following git diff and write a concise, clear commit message.

Rules:
- Output MUST be valid JSON with keys: subject, body
- subject: one-line summary (<=72 chars)
- body: additional context if needed (<=200 chars total, can be multi-sentence or empty)
- Do NOT include code fences, markdown, or any commentary outside the JSON
- Focus on WHAT changed and WHY, not implementation details

DIFF:
${diff}`;

  const session = createLocalSession({
    prompt,
    model: opts?.model || process.env.DEFAULT_MODEL,
    mode: "interactive",
    jsonEvents: false,
    persistSession: false,
    maxFollowUps: 0,
  });

  const code = await session.run();
  if (code !== 0) {
    throw new Error(`Message generator failed with exit code ${code}`);
  }

  const transcript = session.getTranscript();
  const lastAssistant = [...transcript.messages].reverse().find((m) => m.role === "assistant");
  if (!lastAssistant?.content) {
    throw new Error("No response from message generator");
  }

  return parseCommitMessageJson(lastAssistant.content);
}

/**
 * Parse JSON commit message format: { subject, body? }
 */
function parseCommitMessageJson(content: string): string {
  try {
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      throw new Error("No JSON found in response");
    }

    const parsed = JSON.parse(jsonMatch[0]) as { subject?: string; body?: string };
    const subject = String(parsed.subject ?? "").trim();
    const body = String(parsed.body ?? "").trim();

    if (!subject) {
      throw new Error("Empty subject in JSON response");
    }

    return body ? `${subject}\n\n${body}` : subject;
  } catch (err) {
    throw new Error(`Failed to parse commit message: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Fallback commit message when generation fails.
 * Uses the job prompt and worker context.
 */
function buildFallbackCommitMessage(ctx: WorkerContext): string {
  const subject =
    extractTaskTitleFromPrompt(ctx.cfg.prompt) ||
    firstMeaningfulLine(ctx.bestAssistantText) ||
    "Agent session completed";

  return `[orchestra:${ctx.cfg.jobId}] ${subject.replace(/\s+/g, " ").slice(0, 100)}`;
}

/**
 * Extract a meaningful title from the job prompt.
 */
function extractTaskTitleFromPrompt(prompt: string): string | null {
  const lines = prompt.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.toLowerCase().startsWith("context:") && trimmed.length < 150) {
      return trimmed;
    }
  }
  return null;
}

/**
 * Get the first non-empty, meaningful line from text.
 */
function firstMeaningfulLine(text: string): string | null {
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed && trimmed.length > 10) {
      return trimmed;
    }
  }
  return null;
}
