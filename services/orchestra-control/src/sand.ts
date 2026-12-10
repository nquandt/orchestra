/** The deliberately narrow Sand surface used by Orchestra dispatch. No generic proxy or arbitrary path support. */
export interface TokenProvider {
  getToken(): Promise<string>;
}

export class SandApiError extends Error {
  readonly noGrant: boolean;

  constructor(readonly status: number, readonly code: string, message: string, readonly cursor: number | null = null) {
    super(message);
    this.name = "SandApiError";
    this.noGrant = code === "no_grant" || (status === 403 && /grant|consent|did not let the service/i.test(message));
  }
}

export type SandEventType =
  | "session.created" | "session.stopped" | "session.deleted"
  | "prompt.queued" | "prompt.started" | "prompt.done" | "prompt.failed" | "prompt.interrupted" | "prompt.canceled"
  | "sandbox.lost";

export interface ServiceEvent {
  cursor: number;
  sessionId: string;
  type: SandEventType;
  labels: Record<string, string>;
  at: string;
  status?: string;
  promptId?: string;
  errorCode?: string;
}

export interface SandEventPage {
  events: ServiceEvent[];
  cursor: number;
  more: boolean;
}

export interface CreateSandSessionInput {
  personId: string;
  clientRequestId: string;
  projectId: string;
  itemId: string;
  dispatchId: string;
  labels: Record<string, string>;
  title: string;
  prompt: string;
  model?: string;
  backend: string;
  harness: string;
  repos: { repo: string; baseBranch?: string }[];
}

export interface SandTranscriptItem {
  id: string;
  kind: string;
  seq: number;
  name?: string;
  text?: string;
  status?: string;
  promptId?: string | null;
  detail?: { type: string; command?: string; output?: string; exitCode?: number };
}

export interface SandSessionState {
  status: string;
}

export interface SandPromptState {
  status: "running" | "done" | "failed" | "cancelled" | "interrupted";
  sessionStatus: string;
  error: string | null;
}

export interface RepositoryCheck {
  repo: string;
  host: string | null;
  login: "ok" | "missing";
  reachable: boolean;
  defaultBranch: string | null;
}

export interface AvailableRepository {
  fullName: string;
  private: boolean;
  pushedAt: string | null;
}

export interface RepositoryList {
  host: string | null;
  login: "ok" | "missing";
  repositories: AvailableRepository[];
}

export interface SandApi {
  createSession(input: CreateSandSessionInput): Promise<{ sessionId: string; promptId: string }>;
  getSessionState(personId: string, sessionId: string): Promise<SandSessionState>;
  waitPrompt(personId: string, sessionId: string, promptId: string): Promise<SandPromptState>;
  stopSession(personId: string, sessionId: string, clientRequestId: string): Promise<void>;
  sessionItems(personId: string, sessionId: string): Promise<SandTranscriptItem[]>;
  sendPrompt(personId: string, sessionId: string, clientRequestId: string, content: string): Promise<string>;
  /** Empty label omits the filter and requests the global stream for the shared cursor. */
  events(after: number, label: string, wait: number): Promise<SandEventPage>;
  checkRepo(onBehalfOf: string, repo: string): Promise<RepositoryCheck>;
  listRepositories?(onBehalfOf: string): Promise<RepositoryList>;
}


/** A cached app-only Entra token provider. Token values never enter errors or logs. */
export class CredentialTokenProvider implements TokenProvider {
  private cached: { token: string; expiresOnTimestamp: number } | null = null;
  private pending: Promise<string> | null = null;

  constructor(
    private readonly credential: { getToken(scopes: string | string[]): Promise<{ token: string; expiresOnTimestamp: number } | null> },
    private readonly scope: string,
    private readonly now: () => number = Date.now,
  ) {}

  async getToken(): Promise<string> {
    if (this.cached && this.cached.expiresOnTimestamp > this.now() + 60_000) return this.cached.token;
    this.pending ??= this.credential.getToken(this.scope).then((answer) => {
      if (!answer?.token) throw new Error("Sand access token acquisition failed");
      this.cached = answer;
      return answer.token;
    }).finally(() => { this.pending = null; });
    return this.pending;
  }
}

export interface HttpSandApiOptions {
  baseUrl: string;
  tokenProvider: TokenProvider;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/** HTTP calls are fixed to create, read, prompt wait, interrupt, and the labeled event feed. Authorization headers are never logged. */
export class HttpSandApi implements SandApi {
  private readonly base: string;
  private readonly fetcher: NonNullable<HttpSandApiOptions["fetch"]>;

  constructor(private readonly options: HttpSandApiOptions) {
    this.base = options.baseUrl.replace(/\/+$/, "");
    this.fetcher = options.fetch ?? ((url, init) => fetch(url, init));
  }

  private async request<T>(personId: string | null, method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.options.tokenProvider.getToken();
    let response: Response;
    try {
      response = await this.fetcher(`${this.base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(personId === null ? {} : { "x-sand-on-behalf-of": personId }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new Error("Sand request did not complete");
    }
    if (!response.ok) {
      const answer = await response.json().catch(() => null) as {
        error?: { code?: unknown; message?: unknown }; cursor?: unknown;
      } | null;
      const code = typeof answer?.error?.code === "string" ? answer.error.code : "sand_error";
      const message = typeof answer?.error?.message === "string" ? answer.error.message : `Sand answered ${response.status}`;
      const cursor = typeof answer?.cursor === "number" && Number.isSafeInteger(answer.cursor) && answer.cursor >= 0 ? answer.cursor : null;
      throw new SandApiError(response.status, code, message, cursor);
    }
    if (response.status === 204) return undefined as T;
    return await response.json() as T;
  }

  async createSession(input: CreateSandSessionInput): Promise<{ sessionId: string; promptId: string }> {
    const dispatchPart = input.dispatchId.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").slice(-12);
    const attemptPart = input.clientRequestId === input.dispatchId ? "1" : input.clientRequestId.slice(input.dispatchId.length + 1);
    const response = await this.request<{ session: { id: string } }>(input.personId, "POST", "/v1/sessions", {
      title: input.title,
      harness: input.harness,
      backend: input.backend,
      prompt: input.prompt,
      model: input.model,
      clientRequestId: input.clientRequestId,
      sandbox: { new: { name: `orch-${dispatchPart}-t${attemptPart}`.slice(0, 40) } },
      labels: input.labels,
      repos: input.repos,
    });
    if (!response.session?.id) throw new Error("Sand did not return a session id");
    const snapshot = await this.request<{
      queue?: { id?: string; clientRequestId?: string }[];
    }>(input.personId, "GET", `/v1/sessions/${encodeURIComponent(response.session.id)}`);
    const prompt = snapshot.queue?.find((entry) => entry.clientRequestId === `${input.clientRequestId}:first`)
      ?? snapshot.queue?.find((entry) => entry.clientRequestId?.startsWith(`${input.clientRequestId}:first`));
    if (!prompt?.id) throw new Error("Sand did not return the initial prompt id");
    return { sessionId: response.session.id, promptId: prompt.id };
  }

  async sessionItems(personId: string, sessionId: string): Promise<SandTranscriptItem[]> {
    const pages: SandTranscriptItem[][] = [];
    let before: number | null = null;
    for (;;) {
      const query = new URLSearchParams({ limit: "2000" });
      if (before !== null) query.set("before", String(before));
      const answer = await this.request<{ items?: { item?: unknown; promptId?: unknown; firstSeq?: unknown }[] }>(
        personId, "GET", `/v1/sessions/${encodeURIComponent(sessionId)}/items?${query}`,
      );
      if (!Array.isArray(answer.items)) throw new Error("Sand returned invalid session items");
      const page: SandTranscriptItem[] = [];
      for (const entry of answer.items) {
        if (!entry || typeof entry !== "object") throw new Error("Sand returned invalid session items");
        const item = entry.item;
        if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Sand returned invalid session items");
        const value = item as Record<string, unknown>;
        if (typeof value.id !== "string" || typeof value.kind !== "string") throw new Error("Sand returned invalid session items");
        const seq = entry.firstSeq;
        if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) throw new Error("Sand returned invalid session item sequence");
        const transcript: SandTranscriptItem = {
          seq,
          ...(typeof value.name === "string" ? { name: value.name } : {}),
          id: value.id,
          kind: value.kind,
          promptId: typeof entry.promptId === "string" ? entry.promptId : null,
          ...(typeof value.text === "string" ? { text: value.text } : {}),
          ...(typeof value.status === "string" ? { status: value.status } : {}),
        };
        if (value.detail && typeof value.detail === "object" && !Array.isArray(value.detail)) {
          const detail = value.detail as Record<string, unknown>;
          if (typeof detail.type === "string") {
            transcript.detail = {
              type: detail.type,
              ...(typeof detail.command === "string" ? { command: detail.command } : {}),
              ...(typeof detail.output === "string" ? { output: detail.output } : {}),
              ...(typeof detail.exitCode === "number" ? { exitCode: detail.exitCode } : {}),
            };
          }
        }
        page.push(transcript);
      }
      pages.push(page);
      if (answer.items.length < 2000) break;
      const firstSeq = answer.items[0]?.firstSeq;
      if (typeof firstSeq !== "number" || !Number.isSafeInteger(firstSeq) || firstSeq < 1 || (before !== null && firstSeq >= before)) {
        throw new Error("Sand returned invalid session item pagination");
      }
      before = firstSeq;
    }
    return pages.reverse().flat();
  }

  async sendPrompt(personId: string, sessionId: string, clientRequestId: string, content: string): Promise<string> {
    const answer = await this.request<{ prompt?: { id?: unknown } }>(
      personId, "POST", `/v1/sessions/${encodeURIComponent(sessionId)}/prompts`,
      { clientRequestId, content, intent: "queue" },
    );
    if (typeof answer.prompt?.id !== "string") throw new Error("Sand did not return the prompt id");
    return answer.prompt.id;
  }

  getSessionState(personId: string, sessionId: string): Promise<SandSessionState> {
    return this.request<{ session?: { status?: unknown } }>(personId, "GET", `/v1/sessions/${encodeURIComponent(sessionId)}`)
      .then((answer: { session?: { status?: unknown } }) => {
        if (typeof answer.session?.status !== "string") throw new Error("Sand returned an invalid session state");
        return { status: answer.session.status };
      });
  }

  waitPrompt(personId: string, sessionId: string, promptId: string): Promise<SandPromptState> {
    return this.request<{ status?: unknown; sessionStatus?: unknown; result?: { error?: unknown }; prompt?: { error?: unknown } }>(personId, "GET", `/v1/sessions/${encodeURIComponent(sessionId)}/prompts/${encodeURIComponent(promptId)}/wait?timeout=0`)
      .then((answer: { status?: unknown; sessionStatus?: unknown; result?: { error?: unknown }; prompt?: { error?: unknown } }) => {
        const statuses = ["running", "done", "failed", "cancelled", "interrupted"] as const;
        if (!statuses.includes(answer.status as typeof statuses[number]) || typeof answer.sessionStatus !== "string") {
          throw new Error("Sand returned an invalid prompt state");
        }
        const error = typeof answer.prompt?.error === "string" ? answer.prompt.error : typeof answer.result?.error === "string" ? answer.result.error : null;
        return { status: answer.status as SandPromptState["status"], sessionStatus: answer.sessionStatus, error };
      });
  }

  async events(after: number, label: string, wait: number): Promise<SandEventPage> {
    const query = new URLSearchParams({ after: String(after), wait: String(wait) });
    if (label) query.set("label", label);
    const page = await this.request<SandEventPage>(null, "GET", `/v1/events?${query}`);
    if (!Array.isArray(page.events) || !Number.isSafeInteger(page.cursor) || page.cursor < 0 || typeof page.more !== "boolean") {
      throw new Error("Sand returned an invalid event page");
    }
    return page;
  }

  async stopSession(personId: string, sessionId: string, clientRequestId: string): Promise<void> {
    await this.request(personId, "POST", `/v1/sessions/${encodeURIComponent(sessionId)}/interrupt`, { clientRequestId });
  }

  async checkRepo(onBehalfOf: string, repo: string): Promise<RepositoryCheck> {
    const query = new URLSearchParams({ repo });
    const answer = await this.request<RepositoryCheck>(onBehalfOf, "GET", `/v1/repositories/check?${query}`);
    if (
      answer.repo !== repo ||
      !(answer.host === null || typeof answer.host === "string") ||
      !(answer.login === "ok" || answer.login === "missing") ||
      typeof answer.reachable !== "boolean" ||
      !(answer.defaultBranch === null || typeof answer.defaultBranch === "string")
    ) {
      throw new Error("Sand returned an invalid repository check");
    }
    return answer;
  }
  async listRepositories(onBehalfOf: string): Promise<RepositoryList> {
    const answer: unknown = await this.request(onBehalfOf, "GET", "/v1/repositories");
    if (!answer || typeof answer !== "object" || Array.isArray(answer)) throw new Error("Sand returned an invalid repository list");
    const value = answer as Record<string, unknown>;
    if (!Object.keys(value).every((key) => ["host", "login", "repositories"].includes(key)) ||
      !Object.hasOwn(value, "host") || !Object.hasOwn(value, "login") || !Object.hasOwn(value, "repositories") ||
      !(value.host === null || (typeof value.host === "string" && value.host.length > 0)) ||
      !(value.login === "ok" || value.login === "missing") || !Array.isArray(value.repositories)) {
      throw new Error("Sand returned an invalid repository list");
    }
    const repositories: AvailableRepository[] = [];
    for (const repository of value.repositories) {
      if (!repository || typeof repository !== "object" || Array.isArray(repository)) throw new Error("Sand returned an invalid repository list");
      const item = repository as Record<string, unknown>;
      if (!Object.keys(item).every((key) => ["fullName", "private", "pushedAt"].includes(key)) ||
        !Object.hasOwn(item, "fullName") || !Object.hasOwn(item, "private") || !Object.hasOwn(item, "pushedAt") ||
        typeof item.fullName !== "string" || !item.fullName || typeof item.private !== "boolean" ||
        !(item.pushedAt === null || (typeof item.pushedAt === "string" && !Number.isNaN(Date.parse(item.pushedAt))))) {
        throw new Error("Sand returned an invalid repository list");
      }
      repositories.push({ fullName: item.fullName, private: item.private, pushedAt: item.pushedAt as string | null });
    }
    return { host: value.host as string | null, login: value.login as RepositoryList["login"], repositories };
  }
}
