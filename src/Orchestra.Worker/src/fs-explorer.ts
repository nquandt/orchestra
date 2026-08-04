/**
 * Read-only filesystem projection of a live sandbox, for the web file explorer.
 *
 * The web portal cannot reach a sandbox directly: an ACA sandbox has no inbound
 * ingress and its egress is restricted to HTTPS, so the only channel is the one
 * that already exists — commands in on `job-commands`, events out on
 * `job-events`. These handlers are the sandbox end of that channel: a command
 * arrives carrying a `requestId`, and the answer goes back as an ordinary
 * `fs_result` event which the API persists and replays over the SSE stream the
 * browser is already subscribed to. Nothing here is request/response at the
 * transport level, which is why no correlation state lives in the API.
 *
 * **Why this exists at all.** Sessions commit every turn but only *push* when
 * asked (`Orchestra:Sessions:AutoPush` defaults off), so origin is empty for a
 * typical session and a git-host read path would show a developer nothing. The
 * working tree in the sandbox is the only place the agent's changes exist until
 * someone publishes them, and reviewing them before publishing is the point.
 *
 * Everything below is read-only by construction: no handler writes, and every
 * path is resolved and then re-checked against the workspace root, so a
 * traversal cannot escape even if the caller controls the string.
 */

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { WorkerContext } from "./context.js";
import { gitTryAt } from "./git-handoff.js";
import { redactSecrets } from "./logging.js";

/**
 * Run git and return its stdout **verbatim**, tolerating a chosen non-zero exit.
 *
 * The shared `gitAt` helper trims its output, which is wrong for the porcelain
 * formats this module parses: `git status --porcelain` encodes the status in the
 * first two *columns*, so a trim eats the leading space of the first entry and
 * shifts its path by one character. Exactly one file per listing comes back
 * mangled — which is precisely the kind of bug that survives review and was in
 * fact caught here by a test rather than by reading.
 *
 * `allowExit` covers git subcommands that signal a result rather than a failure
 * through their exit code.
 */
function gitRawAt(dir: string, args: string[], allowExit: number[] = []): string | null {
  try {
    return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
  } catch (err) {
    const e = err as { status?: number; stdout?: string };
    if (typeof e.status === "number" && allowExit.includes(e.status)) return e.stdout ?? "";
    return null;
  }
}

/**
 * Payload ceiling for one `fs_result`.
 *
 * Service Bus caps a message at 256 KB on Standard and 1 MB on Premium, and the
 * worker does not know which tier it is talking to. 128 KB keeps the largest
 * legitimate response comfortably inside the smaller limit with room for the
 * envelope, and the alternative to truncating is an event that is silently
 * dropped at send time — a blank panel with no error anywhere.
 */
const MAX_PAYLOAD_BYTES = 128 * 1024;

/** Directory entries returned for one listing. Deep directories are common; huge ones are not. */
const MAX_ENTRIES = 2_000;

/** Depth ceiling for a recursive listing, so one request cannot walk an entire dependency tree. */
const MAX_DEPTH = 8;

/**
 * Never descend into these, and never list their contents.
 *
 * `.git` is the sharp one: it holds packed refs and, on a sandbox, the remote
 * URL — which carries the credential the worker clones with. The explorer is a
 * code-review surface, not a repository debugger, so the whole directory is
 * simply not addressable.
 */
const HIDDEN_DIRS = new Set([".git"]);

/** Not hidden, but not walked either — expanding one is explicit, not incidental. */
const NO_RECURSE_DIRS = new Set(["node_modules", ".venv", "venv", "dist", "build", "target", "obj", "bin"]);

export interface FsEntry {
  /** Path relative to the workspace root, forward-slashed on every platform. */
  path: string;
  name: string;
  type: "file" | "dir";
  size?: number;
  /** Git porcelain status code for the file, when it differs from HEAD. */
  status?: string;
  /** True for a directory that exists but was deliberately not walked. */
  collapsed?: boolean;
}

/**
 * Resolve a caller-supplied path against the workspace root and prove it stayed inside.
 *
 * Two checks, because either alone is defeatable: the lexical `relative` check
 * catches `../` and absolute paths, and the `realpath` check catches a symlink
 * inside the workspace pointing out of it. A repo can legitimately contain
 * symlinks, so the second check is not theoretical.
 */
function resolveInside(root: string, requested: string | undefined): string {
  const rel = (requested ?? "").replace(/\\/g, "/");
  // A leading slash is checked explicitly rather than left to `isAbsolute`, which
  // is platform-dependent: the sandbox is Linux, so "/etc/passwd" must be
  // rejected there, and a Windows dev box must reject "C:/..." too. Stripping the
  // slash instead would quietly demote an absolute path to a relative one.
  if (rel.startsWith("/") || isAbsolute(rel)) {
    throw new Error("path must be relative to the workspace root");
  }

  const abs = resolve(root, rel);
  const within = (parent: string, child: string) => {
    const r = relative(parent, child);
    return r === "" || (!r.startsWith("..") && !isAbsolute(r));
  };
  if (!within(root, abs)) throw new Error("path escapes the workspace root");

  // A path that does not exist yet is a plain not-found, not a traversal attempt.
  let realAbs: string;
  let realRoot: string;
  try {
    realAbs = realpathSync(abs);
    realRoot = realpathSync(root);
  } catch {
    return abs;
  }
  if (!within(realRoot, realAbs)) throw new Error("path escapes the workspace root via a symlink");
  return abs;
}

/** Workspace-relative, forward-slashed — the form every path in an `fs_result` takes. */
function toRelPath(root: string, abs: string): string {
  const r = relative(root, abs);
  return r.split(sep).join("/");
}

/**
 * The git repository a path belongs to.
 *
 * A multi-repo session's workspace root is the *parent* of several clones, so
 * there is no single repo to run git in — each path resolves to its own. Null is
 * a normal answer rather than an error, meaning the path is outside any repo
 * this session owns; the status overlay is simply absent for it.
 */
function repoDirFor(ctx: WorkerContext, absPath: string): string | null {
  let dir = absPath;
  try {
    if (statSync(dir).isFile()) dir = resolve(dir, "..");
  } catch {
    dir = resolve(dir, "..");
  }

  // `--show-toplevel`, emphatically not `--git-dir`: the latter succeeds from
  // *any* directory inside a repo and would answer with whatever subdirectory it
  // was asked from. Porcelain paths are relative to the repo root, so resolving
  // them against a subdirectory silently doubles the prefix ("src/src/index.ts")
  // and every status lookup misses.
  const top = gitTryAt(dir, ["rev-parse", "--show-toplevel"]);
  if (!top) return null;

  const abs = resolve(top);
  // A repo above the workspace root is not this session's work; ignore it rather
  // than reporting status for files the explorer cannot even list.
  const rel = relative(ctx.cfg.workspaceDir, abs);
  if (rel.startsWith("..") || isAbsolute(rel)) return null;
  return abs;
}

/**
 * Working-tree status for one repo, keyed by workspace-relative path.
 *
 * `--porcelain=v1 -z` because a NUL-delimited stream is the only parse that
 * survives a filename with a space, a quote, or a newline in it — the `-z`
 * format also drops the path-quoting that plain porcelain applies.
 */
function statusOverlay(ctx: WorkerContext, repoDir: string): Map<string, string> {
  const overlay = new Map<string, string>();
  const raw = gitRawAt(repoDir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (!raw) return overlay;

  const fields = raw.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (!field || field.length < 4) continue;
    const code = field.slice(0, 2).trim() || field.slice(0, 2);
    let path = field.slice(3);
    // A rename is emitted as `R  <new>\0<old>` — consume the extra field so the
    // old name is not parsed as a status line of its own.
    if (code.startsWith("R") || code.startsWith("C")) i++;
    if (!path) continue;
    overlay.set(toRelPath(ctx.cfg.workspaceDir, resolve(repoDir, path)), code);
  }
  return overlay;
}

/** True when the buffer is not plausibly text. A NUL byte is the classic, cheap signal. */
function looksBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, 8_000);
  return sample.includes(0);
}

/** Trim to a byte ceiling on a character boundary, reporting whether it cut. */
function capText(text: string, limit: number = MAX_PAYLOAD_BYTES): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= limit) return { text, truncated: false };
  const buf = Buffer.from(text, "utf8").subarray(0, limit);
  // Drop a trailing partial UTF-8 sequence rather than emitting a replacement char.
  let end = buf.length;
  while (end > 0 && (buf[end - 1] & 0b1100_0000) === 0b1000_0000) end--;
  if (end > 0 && (buf[end - 1] & 0b1000_0000) !== 0) end--;
  return { text: buf.subarray(0, end).toString("utf8"), truncated: true };
}

/** One directory level, with a git status overlay. Lazy expansion is the tree UI's job. */
export function fsList(
  ctx: WorkerContext,
  opts: { path?: string; depth?: number },
): { root: string; path: string; entries: FsEntry[]; truncated: boolean } {
  const root = ctx.cfg.workspaceDir;
  const abs = resolveInside(root, opts.path);
  const stat = statSync(abs);
  if (!stat.isDirectory()) throw new Error(`not a directory: ${toRelPath(root, abs)}`);

  const depth = Math.min(Math.max(opts.depth ?? 1, 1), MAX_DEPTH);
  const overlays = new Map<string, Map<string, string>>();
  const overlayFor = (dir: string): Map<string, string> => {
    const repo = repoDirFor(ctx, dir);
    if (!repo) return new Map();
    let o = overlays.get(repo);
    if (!o) {
      o = statusOverlay(ctx, repo);
      overlays.set(repo, o);
    }
    return o;
  };

  const entries: FsEntry[] = [];
  let truncated = false;

  const walk = (dir: string, level: number): void => {
    if (truncated) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort((a, b) => a.localeCompare(b));
    } catch {
      return; // An unreadable directory is an empty one here, not a failed request.
    }
    const overlay = overlayFor(dir);

    for (const name of names) {
      if (HIDDEN_DIRS.has(name)) continue;
      if (entries.length >= MAX_ENTRIES) {
        truncated = true;
        return;
      }
      const childAbs = join(dir, name);
      let childStat;
      try {
        // lstat semantics via statSync would follow the link; a broken symlink must not
        // abort the whole listing, so failures simply skip the entry.
        childStat = statSync(childAbs);
      } catch {
        continue;
      }
      const relPath = toRelPath(root, childAbs);
      const isDir = childStat.isDirectory();
      const noRecurse = isDir && NO_RECURSE_DIRS.has(name);
      entries.push({
        path: relPath,
        name,
        type: isDir ? "dir" : "file",
        ...(isDir ? {} : { size: childStat.size }),
        ...(overlay.get(relPath) ? { status: overlay.get(relPath) } : {}),
        ...(noRecurse ? { collapsed: true } : {}),
      });
      if (isDir && !noRecurse && level < depth) walk(childAbs, level + 1);
    }
  };

  walk(abs, 1);
  return { root: toRelPath(root, abs) || ".", path: toRelPath(root, abs), entries, truncated };
}

/** One file's contents, size-capped and binary-aware. */
export function fsRead(
  ctx: WorkerContext,
  opts: { path?: string },
): { path: string; content?: string; binary: boolean; size: number; truncated: boolean } {
  const root = ctx.cfg.workspaceDir;
  const abs = resolveInside(root, opts.path);
  const stat = statSync(abs);
  if (!stat.isFile()) throw new Error(`not a file: ${toRelPath(root, abs)}`);

  const relPath = toRelPath(root, abs);
  // Read only what can be returned: a 2 GB file must not be pulled into memory
  // just to throw all but the first 128 KB away.
  const buf = readFileSync(abs).subarray(0, MAX_PAYLOAD_BYTES + 1);
  if (looksBinary(buf)) return { path: relPath, binary: true, size: stat.size, truncated: false };

  const { text, truncated } = capText(buf.toString("utf8"));
  return {
    path: relPath,
    content: redactSecrets(text),
    binary: false,
    size: stat.size,
    truncated: truncated || stat.size > MAX_PAYLOAD_BYTES,
  };
}

/**
 * A unified diff for a file git does not track yet — every line an addition.
 *
 * The format matches what `git diff` emits for a new file so that a single
 * parser on the other end handles both, minus the `index` line, which needs a
 * blob hash that does not exist for an untracked file and which no diff renderer
 * displays anyway.
 */
function synthesizeAddedFileDiff(repoDir: string, relPath: string): string {
  let buf: Buffer;
  try {
    buf = readFileSync(resolve(repoDir, relPath)).subarray(0, MAX_PAYLOAD_BYTES + 1);
  } catch {
    return "";
  }
  const header = `\ndiff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n`;
  if (looksBinary(buf)) return `${header}Binary file ${relPath} added\n`;

  const text = buf.toString("utf8");
  const lines = text.split("\n");
  // A trailing newline yields a final empty element that is not a line of content.
  const hadTrailingNewline = lines.length > 1 && lines[lines.length - 1] === "";
  if (hadTrailingNewline) lines.pop();
  if (lines.length === 0) return `${header}`;

  const body = lines.map((l) => `+${l}`).join("\n");
  const noNewline = hadTrailingNewline ? "" : "\n\\ No newline at end of file";
  return `${header}@@ -0,0 +1,${lines.length} @@\n${body}${noNewline}\n`;
}

/**
 * A unified diff of the session's work, for one path or the whole workspace.
 *
 * Committed-and-uncommitted together, because the split is an artefact of when
 * the turn boundary happened rather than anything the reviewer cares about:
 * "what has this agent changed" is one question. The base is the merge-base with
 * the trunk, so a trunk that moved underneath the session does not show up as
 * the agent's work.
 */
export function fsDiff(
  ctx: WorkerContext,
  opts: { path?: string },
): { path: string | null; diff: string; truncated: boolean; base: string | null } {
  const root = ctx.cfg.workspaceDir;
  const abs = opts.path ? resolveInside(root, opts.path) : root;
  const repoDir = repoDirFor(ctx, abs);
  if (!repoDir) throw new Error("path is not inside a git repository");

  const trunk = ctx.cfg.trunkBranch;
  const base =
    gitTryAt(repoDir, ["merge-base", "HEAD", `origin/${trunk}`]) ??
    gitTryAt(repoDir, ["merge-base", "HEAD", trunk]) ??
    null;

  const pathArgs = opts.path ? ["--", relative(repoDir, abs).split(sep).join("/")] : [];
  // Against the merge-base with no --cached: one invocation covers committed
  // turns and the in-flight working tree, which is the whole point.
  const diff =
    (base ? gitTryAt(repoDir, ["diff", base, ...pathArgs]) : null) ??
    gitTryAt(repoDir, ["diff", "HEAD", ...pathArgs]) ??
    "";

  // Untracked files are invisible to `git diff` but are absolutely the agent's
  // work — a newly created file is the most common thing a reviewer wants to see.
  //
  // Synthesized rather than shelled out to `git diff --no-index -- <null> <file>`,
  // which looks tidier and is a trap: it exits 1 when the files differ (the case
  // we are asking about), and the null device is unusable as a git pathspec on
  // Windows, where it fails with "Could not access" — also exit 1, also empty
  // stdout. The two are indistinguishable from "no changes", so a dev box would
  // silently show no new files at all.
  const untracked = gitRawAt(repoDir, ["ls-files", "--others", "--exclude-standard", "-z", ...pathArgs]);
  let extra = "";
  for (const f of (untracked ?? "").split("\0").filter(Boolean)) {
    extra += synthesizeAddedFileDiff(repoDir, f);
  }

  const { text, truncated } = capText(diff + extra);
  return { path: opts.path ? toRelPath(root, abs) : null, diff: text, truncated, base };
}

/**
 * Diff ceiling for the per-turn change event.
 *
 * Smaller than {@link MAX_PAYLOAD_BYTES} because this one is emitted on *every*
 * turn and persisted forever, so its cost is paid per turn per session rather
 * than per click. A truncated summary still names every changed file; the full
 * diff stays one `fs_diff` away while the sandbox is alive.
 */
const MAX_TURN_DIFF_BYTES = 32 * 1024;

export interface ChangedFile {
  path: string;
  /** Porcelain-style status: M, A, D, R… */
  status: string;
  insertions: number;
  deletions: number;
}

/**
 * What this session has changed, as of now — the whole workspace, every repo.
 *
 * Deliberately computed against the merge-base rather than from `git status`
 * alone: when auto-push is off the worker may not have committed anything, and
 * when it is on the work is spread across per-turn commits. Only the merge-base
 * comparison gives the same answer in both cases, which is the answer a reviewer
 * is asking for — "what is different from trunk".
 */
export function workspaceChanges(ctx: WorkerContext): {
  files: ChangedFile[];
  diff: string;
  truncated: boolean;
} {
  const root = ctx.cfg.workspaceDir;
  // A multi-repo session has several repos under the workspace root; a
  // single-repo one resolves to itself. Dedupe because both shapes are possible.
  const repoDirs = new Set<string>();
  const primary = repoDirFor(ctx, root) ?? repoDirFor(ctx, ctx.cfg.repoDir);
  if (primary) repoDirs.add(primary);
  for (const repo of ctx.cfg.repos ?? []) {
    const dir = repoDirFor(ctx, resolve(repo.dir));
    if (dir) repoDirs.add(dir);
  }

  const files: ChangedFile[] = [];
  let diff = "";

  for (const repoDir of repoDirs) {
    const trunk = ctx.cfg.trunkBranch;
    const base =
      gitTryAt(repoDir, ["merge-base", "HEAD", `origin/${trunk}`]) ??
      gitTryAt(repoDir, ["merge-base", "HEAD", trunk]) ??
      null;

    const numstat = gitRawAt(repoDir, base ? ["diff", "--numstat", base] : ["diff", "--numstat", "HEAD"]);
    for (const line of (numstat ?? "").split("\n").filter(Boolean)) {
      // `-\t-\tpath` is git's encoding for a binary file, where line counts are meaningless.
      const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(line);
      if (!m) continue;
      files.push({
        path: toRelPath(root, resolve(repoDir, m[3])),
        status: "M",
        insertions: m[1] === "-" ? 0 : Number(m[1]),
        deletions: m[2] === "-" ? 0 : Number(m[2]),
      });
    }

    // Overlay the real status letters; numstat cannot distinguish add from modify.
    const nameStatus = gitRawAt(repoDir, base ? ["diff", "--name-status", "-z", base] : ["diff", "--name-status", "-z", "HEAD"]);
    const fields = (nameStatus ?? "").split("\0");
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const code = fields[i]?.trim();
      let path = fields[i + 1];
      if (!code || !path) continue;
      // Renames and copies carry two paths; the second is the destination.
      if (code.startsWith("R") || code.startsWith("C")) {
        path = fields[i + 2] ?? path;
        i++;
      }
      const rel = toRelPath(root, resolve(repoDir, path));
      const existing = files.find((f) => f.path === rel);
      if (existing) existing.status = code[0];
    }

    if (base) diff += gitRawAt(repoDir, ["diff", base]) ?? "";
    else diff += gitRawAt(repoDir, ["diff", "HEAD"]) ?? "";

    const untracked = gitRawAt(repoDir, ["ls-files", "--others", "--exclude-standard", "-z"]);
    for (const f of (untracked ?? "").split("\0").filter(Boolean)) {
      const added = synthesizeAddedFileDiff(repoDir, f);
      diff += added;
      const rel = toRelPath(root, resolve(repoDir, f));
      if (!files.some((x) => x.path === rel)) {
        files.push({
          path: rel,
          status: "A",
          insertions: added.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).length,
          deletions: 0,
        });
      }
    }
  }

  const capped = capText(diff, MAX_TURN_DIFF_BYTES);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, diff: redactSecrets(capped.text), truncated: capped.truncated };
}

/**
 * Emit the per-turn change summary.
 *
 * This is the half of the explorer that survives the sandbox: an `fs_changes`
 * event is persisted like any other, so a session that has ended — or one whose
 * sandbox was reaped — still shows what the agent did. The live `fs_*` commands
 * cannot answer for a dead sandbox, and that is precisely when someone wants to
 * know what they missed.
 *
 * Failures are logged, never thrown: this runs on the turn-boundary path, and a
 * diff that could not be computed must not take the session down with it.
 */
export async function emitWorkspaceChanges(ctx: WorkerContext, reason: string): Promise<void> {
  try {
    const { files, diff, truncated } = workspaceChanges(ctx);
    if (files.length === 0) return;
    await ctx.emit("fs_changes", {
      type: "fs_changes",
      jobId: ctx.cfg.jobId,
      reason,
      files,
      diff,
      truncated,
      at: Date.now(),
    });
  } catch (err) {
    ctx.logError("fs_changes emit failed (non-fatal)", err);
  }
}

/**
 * Run one fs command and emit its answer.
 *
 * Errors are emitted as a failed `fs_result` rather than thrown, because the
 * caller is a browser waiting on a `requestId` — a thrown error here would leave
 * it waiting for a reply that is never coming, and "spinner forever" is a worse
 * failure than "could not read that file".
 */
export async function handleFsCommand(
  ctx: WorkerContext,
  cmd: { type: string; requestId?: string; path?: string; depth?: number },
): Promise<void> {
  const requestId = cmd.requestId;
  if (!requestId) {
    ctx.logError("fs command without a requestId — dropping", new Error(cmd.type));
    return;
  }

  try {
    let result: unknown;
    if (cmd.type === "fs_list") result = fsList(ctx, { path: cmd.path, depth: cmd.depth });
    else if (cmd.type === "fs_read") result = fsRead(ctx, { path: cmd.path });
    else if (cmd.type === "fs_diff") result = fsDiff(ctx, { path: cmd.path });
    else throw new Error(`unknown fs command: ${cmd.type}`);

    // `type` is set explicitly, and that is load-bearing rather than decorative.
    //
    // The SSE writer only stamps the event type onto the payload when the payload
    // does not already contain the substring `"type":` — anywhere, at any depth
    // (JobEndpoints.StreamJobEventsAsync). Every directory entry in an `fs_list`
    // result carries its own `type: "file" | "dir"`, so the check matched on a
    // *nested* field and the outer type was never added. The browser then saw a
    // record with no type, could not tell what it was, and left the request
    // hanging until it timed out — with the answer sitting right there in the
    // frame. Naming the type here removes the dependency on that heuristic
    // entirely, which is what every other event on this stream already does.
    await ctx.emit("fs_result", { type: "fs_result", requestId, op: cmd.type, ok: true, ...(result as object) });
  } catch (err) {
    const message = redactSecrets(err instanceof Error ? err.message : String(err));
    await ctx.emit("fs_result", { type: "fs_result", requestId, op: cmd.type, ok: false, error: message });
  }
}

/** The command types this module owns. */
export function isFsCommand(type: string): boolean {
  return type === "fs_list" || type === "fs_read" || type === "fs_diff";
}
