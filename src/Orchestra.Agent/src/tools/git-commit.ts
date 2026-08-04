import { execFileSync, execSync } from "node:child_process";
import type { ToolDefinition } from "../types.js";

export interface GitCommitArgs {
  /** Commit message. Can be multi-line (subject + body). */
  message: string;
  /** Optional git flags, e.g., "--no-verify" for force commit. */
  flags?: string;
}

/**
 * Git commit tool — stages all changes and creates a commit with the provided message.
 * This tool is typically used at the end of a work session to finalize changes.
 *
 * Use case (sandbox): The worker calls a one-shot agent session to generate a commit message
 * from the diff in an isolated context, then the main agent uses this tool to commit.
 * Use case (TUI): Human-driven `/commit` command on demand.
 */
export const gitCommitTool: ToolDefinition = {
  name: "git_commit",
  description:
    "Stage all changes and create a git commit with the provided message. " +
    "The message can be multi-line (subject on first line, optional body below). " +
    "Fails if not in a git repository or if there are no changes to commit.",
  parameters: {
    type: "object",
    properties: {
      message: {
        type: "string",
        description:
          "Commit message. First line is the subject (<=100 chars recommended). " +
          "May include additional body paragraphs separated by blank lines.",
      },
      flags: {
        type: "string",
        description:
          "Optional git commit flags (e.g., '--no-verify' to skip pre-commit hooks). " +
          "Do not include -m or the message itself.",
      },
    },
    required: ["message"],
  },
  async execute(args, ctx) {
    const message = String(args.message ?? "");
    if (!message) return { content: "Error: message is required", isError: true };

    try {
      // Check if we're in a git repo
      execSync("git rev-parse --is-inside-work-tree", {
        cwd: ctx.cwd,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      return { content: "Error: not in a git repository", isError: true };
    }

    try {
      // Check if there are changes to commit
      const status = execSync("git status --porcelain", {
        cwd: ctx.cwd,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();

      if (!status) {
        return { content: "No changes to commit (working directory is clean)", isError: false };
      }

      // Stage all changes
      execSync("git add -A", {
        cwd: ctx.cwd,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      });

      const extraFlags =
        typeof args.flags === "string" ? args.flags.trim().split(/\s+/).filter(Boolean) : [];

      // Create the commit, passing argv directly rather than building a shell string.
      //
      // The message goes to git as one argument, so a multi-line message keeps
      // its body. Interpolating it into a command string did not: the newlines
      // were mangled by the shell and every commit silently lost everything after
      // its subject line — including the worker's generated subject+body messages.
      // That bug sat behind a test that timed out on GPG before it could assert.
      //
      // It also retires the hand-rolled `"` and `$` escaping, which was a shell
      // injection waiting for a commit message containing a backtick.
      //
      // `--no-gpg-sign` because an agent has no signing key and no TTY: if
      // `commit.gpgsign` is on anywhere in the config chain, git blocks forever
      // on a passphrase prompt nothing can answer, producing no error and no
      // output. The sandbox also sets this `--local` on its clone; this covers
      // the TUI's `/commit` on a developer machine and any repo the sandbox did
      // not clone itself.
      execFileSync("git", ["commit", "--no-gpg-sign", "-m", message, ...extraFlags], {
        cwd: ctx.cwd,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      });

      // Get the new commit SHA
      const sha = execSync("git rev-parse HEAD", {
        cwd: ctx.cwd,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      }).trim();

      return {
        content: `Commit created: ${sha.slice(0, 7)}\n\nMessage:\n${message}`,
        isError: false,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: `Error during commit: ${msg}`, isError: true };
    }
  },
};
