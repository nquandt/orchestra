import { describe, expect, test } from "bun:test";
import {
  RemoteSession,
  createRemoteSession,
  describeJobLifecycleEvent,
  mapJobEventToHarnessEvent,
  parseEventLogEntry,
  parseSseChunk,
} from "./remote-session.js";

describe("parseSseChunk", () => {
  test("parses complete frames and keeps the partial tail", () => {
    const buffer = 'data: {"type":"turn_start"}\nid: e1\n\ndata: {"type":"turn_end"}\nid: e2\n\ndata: {"par';
    const { events, rest } = parseSseChunk(buffer);
    expect(events).toEqual([
      { data: '{"type":"turn_start"}', id: "e1" },
      { data: '{"type":"turn_end"}', id: "e2" },
    ]);
    expect(rest).toBe('data: {"par');
  });

  test("handles frames without ids", () => {
    const { events } = parseSseChunk('data: {"type":"stream_end"}\n\n');
    expect(events).toEqual([{ data: '{"type":"stream_end"}', id: undefined }]);
  });
});

describe("mapJobEventToHarnessEvent", () => {
  test("maps worker.started to harness.started", () => {
    const evt = mapJobEventToHarnessEvent({ type: "worker.started", model: "pub/m1", promptLength: 42 });
    expect(evt).toMatchObject({ type: "harness.started", model: "pub/m1", promptLength: 42 });
  });

  test("passes native harness events through", () => {
    const evt = mapJobEventToHarnessEvent({ type: "turn_start", turnId: 3, timestamp: 1 });
    expect(evt).toMatchObject({ type: "turn_start", turnId: 3 });
  });

  test("returns null for job lifecycle events", () => {
    expect(mapJobEventToHarnessEvent({ type: "job.created" })).toBeNull();
    expect(mapJobEventToHarnessEvent({ type: "git.branch-pushed" })).toBeNull();
  });
});

describe("describeJobLifecycleEvent", () => {
  test("describes pushes and syncs", () => {
    expect(
      describeJobLifecycleEvent({ type: "git.branch-pushed", branch: "feat/x", commitSha: "abcdef1234", reason: "agent_end" }),
    ).toContain("feat/x");
    expect(
      describeJobLifecycleEvent({ type: "session.remote-sync", branch: "feat/x", outcome: "merged" }),
    ).toContain("merged");
    expect(describeJobLifecycleEvent({ type: "tool_execution_start" })).toBeNull();
  });
});

function sseResponse(frames: string): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frames));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("RemoteSession", () => {
  const baseOpts = {
    apiUrl: "http://api.test",
    token: "tok",
    repoUrl: "https://example.com/repo.git",
    branch: "feature/x",
  };

  test("creates the session and streams events into the transcript", async () => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      calls.push({ method: init?.method ?? "GET", url: u, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (u.endsWith("/api/sessions") && init?.method === "POST") {
        return Response.json({ id: "job42" }, { status: 201 });
      }
      if (u.includes("/api/sessions/job42/events")) {
        return sseResponse(
          'data: {"type":"worker.started","model":"pub/m1","promptLength":5}\nid: e1\n\n' +
            'data: {"type":"stream_end","jobStatus":"Completed"}\n\n',
        );
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = createRemoteSession({ ...baseOpts, prompt: "do the thing", fetchImpl });
    await session.start();
    // Let the stream loop drain.
    await new Promise((r) => setTimeout(r, 50));

    const create = calls.find((c) => c.url.endsWith("/api/sessions"));
    expect(create?.body).toMatchObject({ branch: "feature/x", prompt: "do the thing" });
    expect(session.jobId).toBe("job42");

    const transcript = session.getTranscript();
    const contents = transcript.messages.map((m) => m.content).join("\n");
    expect(contents).toContain("do the thing");
    expect(transcript.status).toBe("stopped");
    session.dispose();
  });

  test("tracks connection phases through create → provision → connect → end", async () => {
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/sessions") && init?.method === "POST") {
        return Response.json({ id: "job1" }, { status: 201 });
      }
      if (u.includes("/events")) {
        return sseResponse(
          'data: {"type":"worker.started","model":"pub/m1","promptLength":5}\nid: e1\n\n' +
            'data: {"type":"stream_end","jobStatus":"Completed"}\n\n',
        );
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ ...baseOpts, prompt: "go", fetchImpl });
    expect(session.connectionPhase).toBe("unstarted");
    const phases: string[] = [];
    session.subscribe(() => phases.push(session.connectionPhase));
    await session.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(phases).toContain("creating");
    expect(phases).toContain("provisioning");
    expect(phases).toContain("connected");
    expect(session.connectionPhase).toBe("ended");
    session.dispose();
  });

  test("reverts to unstarted when job creation fails, so the next message retries", async () => {
    const fetchImpl = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    const session = new RemoteSession({ ...baseOpts, prompt: "go", fetchImpl });
    await expect(session.start()).rejects.toThrow(/500/);
    expect(session.connectionPhase).toBe("unstarted");
    expect(session.jobId).toBeNull();
    session.dispose();
  });

  test("provisions the sandbox on start even without an explicit prompt", async () => {
    const bodies: unknown[] = [];
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/sessions") && init?.method === "POST") {
        bodies.push(JSON.parse(String(init.body)));
        return Response.json({ id: "job9" }, { status: 201 });
      }
      if (u.includes("/events")) return sseResponse("");
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ ...baseOpts, fetchImpl });
    expect(session.connectionPhase).toBe("unstarted");
    await session.start();
    expect(session.jobId).toBe("job9");
    expect(bodies[0]).toMatchObject({ prompt: "" });
    session.dispose();
  });

  test("rejects follow-ups before the sandbox is connected", async () => {
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/sessions") && init?.method === "POST") {
        return Response.json({ id: "job9" }, { status: 201 });
      }
      if (u.includes("/events")) return sseResponse("");
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ ...baseOpts, fetchImpl });
    await expect(session.submitFollowUp("too early")).rejects.toThrow(/not connected/i);
    session.dispose();
  });

  test("routes later follow-ups to the follow-up endpoint", async () => {
    const followUps: unknown[] = [];
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/sessions") && init?.method === "POST") {
        return Response.json({ id: "job7" }, { status: 201 });
      }
      if (u.endsWith("/api/sessions/job7/follow-up")) {
        followUps.push(JSON.parse(String(init?.body)));
        return Response.json({ ok: true });
      }
      if (u.includes("/events")) {
        return sseResponse('data: {"type":"worker.started","model":"pub/m1","promptLength":5}\n\n');
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ ...baseOpts, prompt: "start", fetchImpl });
    await session.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(session.connectionPhase).toBe("connected");
    await session.submitFollowUp("steer this way");
    expect(followUps).toEqual([{ text: "steer this way" }]);
    session.dispose();
  });

  test("echoes the user message immediately and dedupes the worker's later echo", async () => {
    let pushEvent: (frame: string) => void = () => {};
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/sessions") && init?.method === "POST") return Response.json({ id: "jobE" }, { status: 201 });
      if (u.endsWith("/api/sessions/jobE/follow-up")) return Response.json({ ok: true });
      if (u.includes("/events")) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode('data: {"type":"worker.started","model":"m","promptLength":1}\n\n'));
              pushEvent = (frame) => controller.enqueue(enc.encode(frame));
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ ...baseOpts, prompt: "start", fetchImpl });
    await session.start();
    await new Promise((r) => setTimeout(r, 50));

    await session.submitFollowUp("hello there");
    const userMsgs = () => session.getTranscript().messages.filter((m) => m.role === "user");
    // Shown immediately, before any worker echo.
    expect(userMsgs().map((m) => m.content)).toContain("hello there");
    const countAfterSend = userMsgs().length;

    // Worker echoes it (with a remote-sync directive prefix) once it dequeues it.
    pushEvent('data: {"type":"user.message","content":"[[remote-sync]] synced\\n\\nhello there","timestamp":1}\n\n');
    await new Promise((r) => setTimeout(r, 30));

    // No duplicate — still exactly one "hello there" user bubble.
    expect(userMsgs().length).toBe(countAfterSend);
    expect(userMsgs().filter((m) => m.content === "hello there").length).toBe(1);
    session.dispose();
  });

  test("serializes follow-up delivery so messages reach the worker in order", async () => {
    const order: string[] = [];
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/sessions") && init?.method === "POST") return Response.json({ id: "jobO" }, { status: 201 });
      if (u.endsWith("/api/sessions/jobO/follow-up")) {
        const body = JSON.parse(String(init?.body)) as { text: string };
        // Make the first POST resolve slower than the second would on its own.
        await new Promise((r) => setTimeout(r, order.length === 0 ? 40 : 0));
        order.push(body.text);
        return Response.json({ ok: true });
      }
      if (u.includes("/events")) return sseResponse('data: {"type":"worker.started","model":"m","promptLength":1}\n\n');
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ ...baseOpts, prompt: "start", fetchImpl });
    await session.start();
    await new Promise((r) => setTimeout(r, 50));

    const a = session.submitFollowUp("first");
    const b = session.submitFollowUp("second");
    await Promise.all([a, b]);
    expect(order).toEqual(["first", "second"]);
    session.dispose();
  });

  test("drops message_update chunks that arrive after their message_end (SB reordering)", async () => {
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/sessions") && init?.method === "POST") {
        return Response.json({ id: "job3" }, { status: 201 });
      }
      if (u.includes("/events")) {
        return sseResponse(
          'data: {"type":"turn_start","turnId":1,"timestamp":1}\nid: e1\n\n' +
            'data: {"type":"message_update","turnId":1,"assistantMessageEvent":{"type":"text_delta","delta":"REMOTE "}}\nid: e2\n\n' +
            'data: {"type":"message_end","turnId":1,"message":{"role":"assistant","content":[{"type":"text","text":"REMOTE SESSION OK."}]}}\nid: e3\n\n' +
            // Stray late chunk persisted out of order — must NOT open a new bubble.
            'data: {"type":"message_update","turnId":1,"assistantMessageEvent":{"type":"text_delta","delta":"SESSION OK."}}\nid: e4\n\n' +
            'data: {"type":"stream_end","jobStatus":"Completed"}\n\n',
        );
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ ...baseOpts, prompt: "go", fetchImpl });
    await session.start();
    await new Promise((r) => setTimeout(r, 50));

    const assistants = session.getTranscript().messages.filter((m) => m.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0].content).toBe("REMOTE SESSION OK.");
    session.dispose();
  });

  test("attach rehydrates the transcript from the event log and resumes SSE with ?since=", async () => {
    const eventLog = [
      { id: "e1", eventType: "job.created", data: "{}" },
      { id: "e2", eventType: "turn_start", data: '{"type":"turn_start","turnId":1,"timestamp":1}' },
      { id: "e3", eventType: "user.message", data: '{"type":"user.message","content":"hello","timestamp":1}' },
      {
        id: "e4",
        eventType: "message_end",
        data: '{"type":"message_end","turnId":1,"message":{"role":"assistant","content":[{"type":"text","text":"hi from history"}]}}',
      },
      // Late delta persisted out of order — must be dropped on replay too.
      {
        id: "e5",
        eventType: "message_update",
        data: '{"type":"message_update","turnId":1,"assistantMessageEvent":{"type":"text_delta","delta":"hi from"}}',
      },
    ];
    const sseUrls: string[] = [];
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/sessions/job77") && (init?.method ?? "GET") === "GET") {
        return Response.json({ id: "job77", status: "Running", branch: "feat/y" });
      }
      if (u.endsWith("/api/sessions/job77/event-log")) {
        return Response.json(eventLog);
      }
      if (u.includes("/api/sessions/job77/events")) {
        sseUrls.push(u);
        return sseResponse(
          'data: {"type":"message_end","turnId":2,"message":{"role":"assistant","content":[{"type":"text","text":"live reply"}]}}\nid: e6\n\n',
        );
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ apiUrl: "http://api.test", token: "tok", jobId: "job77", fetchImpl });
    await session.start();
    await new Promise((r) => setTimeout(r, 50));

    expect(session.connectionPhase).toBe("connected");
    expect(sseUrls[0]).toContain("since=e5");
    const assistants = session.getTranscript().messages.filter((m) => m.role === "assistant");
    expect(assistants.map((m) => m.content)).toEqual(["hi from history", "live reply"]);
    const users = session.getTranscript().messages.filter((m) => m.role === "user");
    expect(users.map((m) => m.content)).toEqual(["hello"]);
    session.dispose();
  });

  test("attaching to a paused session keeps the replayed turn state, so steering stays possible", async () => {
    // The regression: attach used to force status to "running" for any non-terminal session.
    // Consumers treat "running" as "a turn is in flight" and disable the composer on it, so
    // re-opening a paused session — precisely when a reply is wanted — left Send disabled for good.
    const eventLog = [
      { id: "p1", eventType: "turn_start", data: '{"type":"turn_start","turnId":1}' },
      {
        id: "p2",
        eventType: "message_end",
        data: '{"type":"message_end","turnId":1,"message":{"role":"assistant","content":[{"type":"text","text":"pong"}]}}',
      },
      { id: "p3", eventType: "agent_end", data: '{"type":"agent_end","turnCount":1,"needsHuman":false}' },
    ];
    const fetchImpl = (async (url: Parameters<typeof fetch>[0]) => {
      const u = String(url);
      if (u.endsWith("/api/sessions/jobP")) return Response.json({ id: "jobP", status: "Paused", branch: "main" });
      if (u.endsWith("/api/sessions/jobP/event-log")) return Response.json(eventLog);
      if (u.includes("/api/sessions/jobP/events")) return sseResponse("");
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ apiUrl: "http://api.test", token: "tok", jobId: "jobP", fetchImpl });
    await session.start();
    await new Promise((r) => setTimeout(r, 50));

    expect(session.getTranscript().status).toBe("idle");
    session.dispose();
  });

  test("attaching with nothing to replay still reports running, because the first turn is starting", async () => {
    const fetchImpl = (async (url: Parameters<typeof fetch>[0]) => {
      const u = String(url);
      if (u.endsWith("/api/sessions/jobQ")) return Response.json({ id: "jobQ", status: "Provisioning", branch: "main" });
      if (u.endsWith("/api/sessions/jobQ/event-log")) return Response.json([]);
      if (u.includes("/api/sessions/jobQ/events")) return sseResponse("");
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ apiUrl: "http://api.test", token: "tok", jobId: "jobQ", fetchImpl });
    await session.start();
    await new Promise((r) => setTimeout(r, 50));

    expect(session.getTranscript().status).toBe("running");
    session.dispose();
  });

  test("attach to an ended session replays history and reports ended without streaming", async () => {
    let sseCalls = 0;
    const fetchImpl = (async (url: Parameters<typeof fetch>[0]) => {
      const u = String(url);
      if (u.endsWith("/api/sessions/job88")) {
        return Response.json({ id: "job88", status: "Cancelled", branch: "feat/z" });
      }
      if (u.endsWith("/api/sessions/job88/event-log")) {
        return Response.json([
          {
            id: "e1",
            eventType: "message_end",
            data: '{"type":"message_end","turnId":1,"message":{"role":"assistant","content":[{"type":"text","text":"old reply"}]}}',
          },
        ]);
      }
      if (u.includes("/events")) {
        sseCalls++;
        return sseResponse("");
      }
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ apiUrl: "http://api.test", token: "tok", jobId: "job88", fetchImpl });
    await session.start();
    expect(session.connectionPhase).toBe("ended");
    expect(sseCalls).toBe(0);
    const assistants = session.getTranscript().messages.filter((m) => m.role === "assistant");
    expect(assistants.map((m) => m.content)).toEqual(["old reply"]);
    session.dispose();
  });

  test("parseEventLogEntry injects the eventType when the payload lacks type", () => {
    expect(parseEventLogEntry({ id: "1", eventType: "turn_start", data: '{"turnId":2}' })).toEqual({
      type: "turn_start",
      turnId: 2,
    });
    expect(parseEventLogEntry({ id: "1", eventType: "x", data: "not json" })).toBeNull();
  });

  test("createPullRequest posts to the pr endpoint", async () => {
    let prBody: unknown;
    const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("/api/sessions") && init?.method === "POST") {
        return Response.json({ id: "job5" }, { status: 201 });
      }
      if (u.endsWith("/api/sessions/job5/pr")) {
        prBody = JSON.parse(String(init?.body));
        return Response.json({ url: "https://example.com/pr/1" });
      }
      if (u.includes("/events")) return sseResponse("");
      throw new Error(`unexpected fetch ${u}`);
    }) as typeof fetch;

    const session = new RemoteSession({ ...baseOpts, prompt: "start", fetchImpl });
    await session.start();
    const result = await session.createPullRequest("My PR title");
    expect(prBody).toMatchObject({ title: "My PR title" });
    expect(result.url).toBe("https://example.com/pr/1");
    session.dispose();
  });
});
