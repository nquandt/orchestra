import { expect, test } from "bun:test";
import { OrchestraApi, type Auth } from "../src/api.ts";

const noAuth: Auth = {
  mode: "dev",
  signedIn: true,
  sandApiUrl: null,
  sandWebUrl: null,
  sandSessionConfigured: false,
  token: async () => null,
  silentSandToken: async () => null,
  sandToken: async () => null,
  connectSand: async () => {},
  start: async () => {},
  signOut: () => {},
};

test("Lead methods use the fixed project, thread and delegation routes", async () => {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const api = new OrchestraApi(noAuth, () => {});
  Object.defineProperty(api, "call", {
    value: async (method: string, path: string, body?: unknown) => {
      calls.push({ method, path, body });
      return method === "GET" && path.includes("/lead/threads?owner=") ? { items: [] } : undefined;
    },
  });

  await api.lead("project/1");
  await api.saveLeadSettings("project/1", { autoStart: false, model: "provider/model", expectedVersion: 4 });
  expect(await api.leadThreads("project/1")).toEqual([]);
  expect(await api.leadThreads("project/1", "me")).toEqual([]);
  await api.createLeadThread("project/1", { clientThreadId: "client-1", title: "Explore", prompt: "Check the flow" });
  await api.leadThread("thread/1");
  await api.leadTranscript("thread/1");
  await api.leadTranscript("thread/1", 17);
  await api.delegationTranscript("delegation/1", 9);
  await api.archiveLeadThread("thread/1");
  await api.setLeadThreadVisibility("thread/1", { visibility: "project" });
  await api.renameLeadThread("thread/1", "Plan the release");
  await api.leadDelegation("delegation/1");
  await api.approveLeadDelegation("delegation/1");
  await api.rejectLeadDelegation("delegation/1");
  await api.stopLeadDelegation("delegation/1");

  expect(calls).toEqual([
    { method: "GET", path: "/v1/projects/project%2F1/lead", body: undefined },
    { method: "PUT", path: "/v1/projects/project%2F1/lead/settings", body: { autoStart: false, model: "provider/model", expectedVersion: 4 } },
    { method: "GET", path: "/v1/projects/project%2F1/lead/threads?owner=all", body: undefined },
    { method: "GET", path: "/v1/projects/project%2F1/lead/threads?owner=me", body: undefined },
    { method: "POST", path: "/v1/projects/project%2F1/lead/threads", body: { clientThreadId: "client-1", title: "Explore", prompt: "Check the flow" } },
    { method: "GET", path: "/v1/lead/threads/thread%2F1", body: undefined },
    { method: "GET", path: "/v1/lead/threads/thread%2F1/transcript?after=0", body: undefined },
    { method: "GET", path: "/v1/lead/threads/thread%2F1/transcript?after=17", body: undefined },
    { method: "GET", path: "/v1/lead/delegations/delegation%2F1/transcript?after=9", body: undefined },
    { method: "POST", path: "/v1/lead/threads/thread%2F1/archive", body: {} },
    { method: "PUT", path: "/v1/lead/threads/thread%2F1/visibility", body: { visibility: "project" } },
    { method: "PATCH", path: "/v1/lead/threads/thread%2F1", body: { title: "Plan the release" } },
    { method: "GET", path: "/v1/lead/delegations/delegation%2F1", body: undefined },
    { method: "POST", path: "/v1/lead/delegations/delegation%2F1/approve", body: {} },
    { method: "POST", path: "/v1/lead/delegations/delegation%2F1/reject", body: {} },
    { method: "POST", path: "/v1/lead/delegations/delegation%2F1/stop", body: {} },
  ]);
});
