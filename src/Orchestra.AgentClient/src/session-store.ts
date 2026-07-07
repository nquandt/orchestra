import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { HarnessEvent } from "@orchestra/harness";
import type { TranscriptState } from "./transcript-types.js";

/** Global Orchestra config + session history (matches CLI `~/.orca`). */
export const ORCA_HOME = join(homedir(), ".orca");
export const SESSIONS_DIR = join(ORCA_HOME, "sessions");

export interface SessionMeta {
  id: string;
  startedAt: string;
  endedAt?: string;
  cwd: string;
  mode: string;
  model?: string;
  status: string;
}

export interface SessionStoreOptions {
  cwd: string;
  mode: string;
  model?: string;
  /** Override base dir (default `~/.orca/sessions`). */
  sessionsRoot?: string;
}

export class SessionStore {
  readonly id: string;
  readonly dir: string;
  private readonly eventsPath: string;
  private readonly logPath: string;
  private readonly metaPath: string;

  constructor(opts: SessionStoreOptions) {
    const ts = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
    this.id = `${ts}-${randomBytes(3).toString("hex")}`;
    const root = opts.sessionsRoot ?? SESSIONS_DIR;
    this.dir = join(root, this.id);
    mkdirSync(this.dir, { recursive: true });
    this.eventsPath = join(this.dir, "events.jsonl");
    this.logPath = join(this.dir, "session.log");
    this.metaPath = join(this.dir, "meta.json");
    this.writeMeta({
      id: this.id,
      startedAt: new Date().toISOString(),
      cwd: opts.cwd,
      mode: opts.mode,
      model: opts.model,
      status: "started",
    });
    this.log("info", `session started · cwd=${opts.cwd}`);
  }

  private writeMeta(meta: SessionMeta): void {
    writeFileSync(this.metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  }

  appendEvent(event: HarnessEvent): void {
    appendFileSync(this.eventsPath, `${JSON.stringify(event)}\n`);
  }

  log(level: "info" | "error" | "warn", message: string): void {
    const line = `${new Date().toISOString()} [${level}] ${message}\n`;
    appendFileSync(this.logPath, line);
  }

  updateStatus(status: string, model?: string): void {
    const meta = JSON.parse(readFileSync(this.metaPath, "utf8")) as SessionMeta;
    meta.status = status;
    if (model) meta.model = model;
    this.writeMeta(meta);
  }

  finalize(transcript: TranscriptState, status: string): void {
    writeFileSync(join(this.dir, "transcript.json"), `${JSON.stringify(transcript, null, 2)}\n`);
    const meta = JSON.parse(readFileSync(this.metaPath, "utf8")) as SessionMeta;
    meta.status = status;
    meta.endedAt = new Date().toISOString();
    meta.model = transcript.model ?? meta.model;
    this.writeMeta(meta);
    this.log("info", `session ended · status=${status}`);
  }
}
