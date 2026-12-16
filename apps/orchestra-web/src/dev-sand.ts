import type { ApprovalMode, ModelChoices, ModelChoice, RequestDecision, SessionSnapshot, SessionSummary, StreamEvent } from "@orchestra/client-core/types.ts";

const THINKING_LEVELS = ["low", "medium", "high"];
const MODELS: ModelChoice[] = [
  { id: "openai/gpt-5.1", provider: "openai", label: "GPT-5.1", thinkingLevels: THINKING_LEVELS },
  { id: "anthropic/claude-sonnet-4-5", provider: "anthropic", label: "Claude Sonnet 4.5", thinkingLevels: THINKING_LEVELS },
];
const BACKEND = { id: "azure", kind: "azure" as const, label: "Azure demo", state: "online" as const };
const now = () => Date.now();
const summary = (projectId: string, id: string, title: string, prompt: string, updatedAt: number): SessionSummary => ({
  id,
  title,
  project: { id: projectId, name: "Orchestra demo", kind: "shared" },
  ...(projectId ? { labels: { "orchestra.project": projectId } } : {}),
  repos: [],
  lastText: prompt,
  harness: "omp",
  harnessLabel: "OMP",
  backend: BACKEND,
  mode: "chat",
  status: "idle",
  attention: "none",
  unread: false,
  createdAt: updatedAt - 60_000,
  updatedAt,
  capabilities: ["prompt.queue", "prompt.steer", "session.configure", "config.thinking"],
  config: {
    model: MODELS[0]!.id, thinking: "medium", thinkingLevels: THINKING_LEVELS,
    models: MODELS.map(({ id: modelId, label }) => ({ id: modelId, label, effortLevels: THINKING_LEVELS })),
    approvalMode: "auto", approvalStatus: "applied",
  },
});
function makeSnapshot(projectId: string, id: string, title: string, prompt: string, reply: string, updatedAt = now()): SessionSnapshot {
  const session = summary(projectId, id, title, prompt, updatedAt);
  return {
    session,
    items: [
      { kind: "user_message", id: `${id}-user`, text: prompt },
      { kind: "assistant_message", id: `${id}-assistant`, text: reply },
    ],
    requests: [],
    queue: [],
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    failure: null,
    lastSeq: 2,
  };
}

/** In-memory Sand API for Orchestra's local dev sign-in. It never makes network requests. */
export class DevSand {
  private projectId: string | null = null;
  private readonly snapshots = new Map<string, SessionSnapshot>();
  private readonly sessionListeners = new Map<string, Set<(event: StreamEvent) => void>>();
  private readonly listListeners = new Set<() => void>();

  setProject(projectId: string): void {
    if (this.projectId === projectId) return;
    this.projectId = projectId;
    const at = now();
    this.snapshots.clear();
    this.snapshots.set("demo-session-1", makeSnapshot(projectId, "demo-session-1", "Repair the build instructions", "Find the stale build command in the README and update it.", "The README now points to the current build command. I left the deployment steps unchanged.", at - 5 * 60_000));
    this.snapshots.set("demo-session-2", makeSnapshot(projectId, "demo-session-2", "Review session labels", "Check how project labels are stored and filtered.", "Session labels are opaque to Sand and can be filtered with repeated label query parameters.", at));
  }

  async listSessions(projectId: string): Promise<SessionSummary[]> {
    return [...this.snapshots.values()].filter(({ session }) => session.project.id === projectId)
      .map(({ session }) => structuredClone(session)).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async listPlainSessions(): Promise<SessionSummary[]> {
    return [...this.snapshots.values()].map(({ session }) => structuredClone(session))
      .filter((session) => session.labels?.["orchestra.project"] === undefined)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async createPlainSession(model: string): Promise<string> {
    const id = `demo-${crypto.randomUUID()}`;
    const snapshot = makeSnapshot("", id, "New sandbox", "", "This is a local demo session. No model or control plane was contacted.");
    snapshot.session.config.model = model;
    this.snapshots.set(id, snapshot);
    this.changed(id);
    return id;
  }

  subscribeList(_projectId: string, onChange: () => void): () => void {
    this.listListeners.add(onChange);
    return () => this.listListeners.delete(onChange);
  }

  async getSession(id: string): Promise<SessionSnapshot | undefined> {
    const value = this.snapshots.get(id);
    return value ? structuredClone(value) : undefined;
  }

  subscribe(id: string, _after: number, onEvent: (event: StreamEvent) => void): () => void {
    let listeners = this.sessionListeners.get(id);
    if (!listeners) this.sessionListeners.set(id, (listeners = new Set()));
    listeners.add(onEvent);
    return () => {
      listeners!.delete(onEvent);
      if (listeners!.size === 0) this.sessionListeners.delete(id);
    };
  }

  models(): ModelChoices {
    return { models: MODELS.map((model) => ({ ...model })), default: MODELS[0]!.id };
  }

  backend(): string { return BACKEND.id; }

  async createSession(projectId: string, prompt: string, model?: string, approvalMode: ApprovalMode = "auto"): Promise<string> {
    const id = `demo-${crypto.randomUUID()}`;
    const title = prompt.trim().split(/\s+/).slice(0, 7).join(" ").slice(0, 72) || "New project session";
    const snapshot = makeSnapshot(projectId, id, title, prompt, "This is a local demo session. No model or control plane was contacted.");
    snapshot.session.config.approvalMode = approvalMode;
    if (model) snapshot.session.config.model = model;
    this.snapshots.set(id, snapshot);
    this.changed(id);
    return id;
  }

  async markRead(id: string): Promise<void> {
    const snapshot = this.snapshots.get(id);
    if (snapshot) snapshot.session.unread = false;
  }

  async sendPrompt(id: string, text: string, _intent: "queue" | "steer"): Promise<void> {
    const snapshot = this.requireSession(id);
    const prompt = text.trim();
    snapshot.items.push({ kind: "user_message", id: crypto.randomUUID(), text: prompt });
    snapshot.items.push({ kind: "assistant_message", id: crypto.randomUUID(), text: "This is a local demo session. No model or control plane was contacted." });
    snapshot.session.lastText = prompt;
    snapshot.session.updatedAt = now();
    snapshot.lastSeq += 2;
    this.changed(id);
  }

  async cancelPrompt(id: string, promptId: string): Promise<void> {
    const snapshot = this.requireSession(id);
    const queue = snapshot.queue.filter((prompt) => prompt.id !== promptId);
    if (queue.length === snapshot.queue.length) return;
    snapshot.queue = queue;
    snapshot.session.updatedAt = now();
    this.changed(id);
  }

  async configure(id: string, settings: { model: string }): Promise<void> {
    const snapshot = this.requireSession(id);
    snapshot.session.config = { ...snapshot.session.config, model: settings.model, desiredModel: settings.model, configStatus: "applied" };
    snapshot.session.updatedAt = now();
    this.changed(id);
  }
  async setApprovalMode(id: string, approvalMode: ApprovalMode): Promise<void> {
    const snapshot = this.requireSession(id);
    snapshot.session.config = { ...snapshot.session.config, approvalMode, approvalStatus: "pending", approvalError: undefined };
    this.changed(id);
    setTimeout(() => {
      if (snapshot.session.config.approvalMode !== approvalMode || snapshot.session.config.approvalStatus !== "pending") return;
      snapshot.session.config = { ...snapshot.session.config, approvalStatus: "applied", approvalError: undefined };
      this.changed(id);
    }, 80);
  }

  async retryPrompt(id: string, promptId: string, model?: string): Promise<void> {
    const snapshot = this.requireSession(id);
    const failure = snapshot.failure;
    if (!failure || failure.promptId !== promptId) throw new Error("This demo session has no matching failed prompt.");
    if (model) await this.configure(id, { model });
    snapshot.failure = null;
    await this.sendPrompt(id, failure.content, "queue");
  }

  async answerRequest(id: string, requestId: string, _decision: RequestDecision): Promise<void> {
    const snapshot = this.requireSession(id);
    const requests = snapshot.requests.filter((request) => request.id !== requestId);
    if (requests.length === snapshot.requests.length) throw new Error("No local demo request with that ID.");
    snapshot.requests = requests;
    snapshot.session.updatedAt = now();
    this.changed(id);
  }

  async interrupt(id: string): Promise<void> {
    const snapshot = this.requireSession(id);
    snapshot.session.status = "idle";
    snapshot.session.updatedAt = now();
    this.changed(id);
  }

  private requireSession(id: string): SessionSnapshot {
    const snapshot = this.snapshots.get(id);
    if (!snapshot) throw new Error("No local demo session with that ID.");
    return snapshot;
  }

  private changed(id: string): void {
    for (const listener of this.sessionListeners.get(id) ?? []) listener({ type: "resync" });
    for (const listener of this.listListeners) listener();
  }
}
