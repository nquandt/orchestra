import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { HarnessEvent } from "@orchestra/harness";
import type { SessionMemory } from "@orchestra/agent";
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
  /** Reuse an existing persisted session directory id. */
  sessionId?: string;
}

export class SessionStore {
  readonly id: string;
  readonly dir: string;
  private readonly eventsPath: string;
  private readonly logPath: string;
  private readonly metaPath: string;
  private readonly memoryPath: string;

  constructor(opts: SessionStoreOptions) {
    const root = opts.sessionsRoot ?? SESSIONS_DIR;
    this.id = opts.sessionId ?? (() => {
      const ts = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
      return `${ts}-${randomBytes(3).toString("hex")}`;
    })();
    this.dir = join(root, this.id);
    mkdirSync(this.dir, { recursive: true });
    this.eventsPath = join(this.dir, "events.jsonl");
    this.logPath = join(this.dir, "session.log");
    this.metaPath = join(this.dir, "meta.json");
    this.memoryPath = join(this.dir, "memory.json");

    // If resuming, keep prior meta if it exists.
    // Otherwise create fresh meta/log header.
    try {
      const existing = readFileSync(this.metaPath, "utf8");
      if (!existing) throw new Error("empty");
    } catch {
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
  }

  private writeMeta(meta: SessionMeta): void {
    writeFileSync(this.metaPath, `${JSON.stringify(meta, null, 2)}\n`);
  }

  appendEvent(event: HarnessEvent): void {
    appendFileSync(this.eventsPath, `${JSON.stringify(event)}\n`);
  }

  loadEvents(): HarnessEvent[] {
    try {
      const raw = readFileSync(this.eventsPath, "utf8");
      return raw
        .split("\n")
        .filter((line) => line.trim().length > 0)
        .map((line) => JSON.parse(line) as HarnessEvent);
    } catch {
      return [];
    }
  }

  saveMemory(memory: SessionMemory): void {
    writeFileSync(this.memoryPath, `${JSON.stringify(memory, null, 2)}\n`);
  }

  loadMemory(): SessionMemory | null {
    try {
      const raw = readFileSync(this.memoryPath, "utf8");
      return JSON.parse(raw) as SessionMemory;
    } catch {
      return null;
    }
  }

  /** Latest memory from memory.json or the last agent.memory_snapshot event. */
  loadMemoryFromEvents(events: HarnessEvent[]): SessionMemory | null {
    const fromFile = this.loadMemory();
    if (fromFile) return fromFile;
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i];
      if (event?.type === "agent.memory_snapshot") return event.memory;
    }
    return null;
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
