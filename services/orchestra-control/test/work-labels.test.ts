import { describe, expect, test } from "bun:test";
import { DevAuth } from "../src/auth.ts";
import { createApp } from "../src/app.ts";
import { migrate } from "../src/schema.ts";
import { OrchestraStore } from "../src/store.ts";
import { WorkStore } from "../src/work.ts";
import { openTestDb } from "./test-db.ts";
import { Project as ProjectSchema, WorkItem as WorkItemSchema, WorkLabel as WorkLabelSchema, WorkLabelList as WorkLabelListSchema } from "@orchestra/orchestra-contract";

async function environment() {
  const db = openTestDb();
  await migrate(db);
  const store = new OrchestraStore(db);
  const work = new WorkStore(db);
  const handle = createApp({ store, work, auth: new DevAuth(), webConfig: { mode: "dev" } });
  const call = async (method: string, path: string, who: string, body?: unknown) => {
    const response = await handle(new Request(`http://localhost${path}`, {
      method,
      headers: { authorization: `Bearer dev:${who}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json().catch(() => null) as unknown };
  };
  await call("GET", "/v1/me", "owner");
  const project = ProjectSchema.parse((await call("POST", "/v1/projects", "owner", { name: "Example project", clientProjectId: "labels-test" })).body);
  await call("GET", "/v1/me", "sponsor");
  await call("PUT", `/v1/projects/${project.id}/members/sponsor`, "owner", { role: "member" });
  await call("GET", "/v1/me", "viewer");
  await call("PUT", `/v1/projects/${project.id}/members/viewer`, "owner", { role: "viewer" });
  return {
    db,
    call,
    projectId: project.id,
    labelsPath: `/v1/projects/${project.id}/labels`,
    workPath: `/v1/projects/${project.id}/work`,
    async close() { await db.close(); },
  };
}

describe("project work labels and item assignees", () => {
  test("labels, assignment writes, old clients, access and bad input", async () => {
    const e = await environment();
    try {
      expect((await e.call("GET", e.labelsPath, "outsider")).status).toBe(404);
      expect((await e.call("POST", e.labelsPath, "viewer", { name: "web", color: "teal" })).status).toBe(403);
      expect((await e.call("POST", e.labelsPath, "owner", { name: "web", color: "orange" })).status).toBe(400);
      const secretName = `api_key = ${"X".repeat(16)}`;
      expect((await e.call("POST", e.labelsPath, "owner", { name: secretName, color: "teal" })).status).toBe(400);

      const createdLabel = await e.call("POST", e.labelsPath, "owner", { name: "web", color: "teal" });
      expect(createdLabel.status).toBe(201);
      const label = WorkLabelSchema.parse(createdLabel.body);
      expect(WorkLabelListSchema.parse((await e.call("GET", e.labelsPath, "viewer")).body).items).toEqual([label]);

      const oldClientBody = { title: "Refresh fixtures", description: "Keep the sample flow deterministic.", priority: 1, clientItemId: "legacy-create-01", dependencies: [] };
      const oldCreated = WorkItemSchema.parse((await e.call("POST", e.workPath, "owner", oldClientBody)).body);
      expect(oldCreated).toMatchObject({ labels: [], sponsorUserId: null, agentAssignee: null });

      expect((await e.call("POST", e.workPath, "owner", {
        ...oldClientBody, clientItemId: "bad-label-ids", labelIds: ["not-a-project-label"],
      })).status).toBe(400);
      expect((await e.call("POST", e.workPath, "owner", {
        ...oldClientBody, clientItemId: "bad-sponsor", sponsorUserId: "outsider",
      })).status).toBe(400);

      const assigned = WorkItemSchema.parse((await e.call("PATCH", `${e.workPath}/${oldCreated.id}`, "owner", {
        expectedVersion: oldCreated.version, title: oldCreated.title, description: oldCreated.description, priority: oldCreated.priority,
        labelIds: [label.id], sponsorUserId: "sponsor", agentAssignee: "Nightly helper",
      })).body);
      expect(assigned).toMatchObject({ labels: [label], sponsorUserId: "sponsor", agentAssignee: "Nightly helper", version: oldCreated.version + 1 });
      expect((await e.call("PATCH", `${e.workPath}/${oldCreated.id}`, "owner", {
        expectedVersion: oldCreated.version, title: assigned.title, description: assigned.description, priority: assigned.priority,
        labelIds: [],
      })).status).toBe(409);

      // A client from before these fields sends its original strict update body; omitted metadata is preserved.
      const legacyUpdated = WorkItemSchema.parse((await e.call("PATCH", `${e.workPath}/${oldCreated.id}`, "owner", {
        expectedVersion: assigned.version, title: assigned.title, description: assigned.description, priority: assigned.priority,
      })).body);
      expect(legacyUpdated).toMatchObject({ labels: [label], sponsorUserId: "sponsor", agentAssignee: "Nightly helper" });
      expect((await e.call("PATCH", `${e.workPath}/${oldCreated.id}`, "owner", {
        expectedVersion: legacyUpdated.version, title: legacyUpdated.title, description: legacyUpdated.description, priority: legacyUpdated.priority,
        labelIds: ["not-a-project-label"],
      })).status).toBe(400);
      expect((await e.call("PATCH", `${e.workPath}/${oldCreated.id}`, "viewer", {
        expectedVersion: legacyUpdated.version, title: legacyUpdated.title, description: legacyUpdated.description, priority: legacyUpdated.priority,
      })).status).toBe(403);

      const recoloured = WorkLabelSchema.parse((await e.call("PATCH", `${e.labelsPath}/${label.id}`, "owner", { name: "web tasks", color: "pink" })).body);
      expect(recoloured).toMatchObject({ id: label.id, name: "web tasks", color: "pink" });
      const current = WorkItemSchema.parse((await e.call("GET", `${e.workPath}/${oldCreated.id}`, "viewer")).body);
      expect(current.labels).toEqual([recoloured]);

      expect((await e.call("DELETE", `${e.labelsPath}/${label.id}`, "owner")).status).toBe(204);
      const afterDelete = WorkItemSchema.parse((await e.call("GET", `${e.workPath}/${oldCreated.id}`, "viewer")).body);
      expect(afterDelete.labels).toEqual([]);

      const cleared = WorkItemSchema.parse((await e.call("PATCH", `${e.workPath}/${oldCreated.id}`, "owner", {
        expectedVersion: afterDelete.version, title: afterDelete.title, description: afterDelete.description, priority: afterDelete.priority,
        labelIds: [], sponsorUserId: null, agentAssignee: null,
      })).body);
      expect(cleared).toMatchObject({ labels: [], sponsorUserId: null, agentAssignee: null });
      expect(WorkLabelListSchema.parse((await e.call("GET", e.labelsPath, "owner")).body).items).toEqual([]);
    } finally {
      await e.close();
    }
  });
});
