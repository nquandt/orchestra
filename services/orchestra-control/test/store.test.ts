// The rules of projects and members (V4 docs/blocks/projects.md PC-* cases and MemberRoutes.cs), on SQLite.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type Db } from "../src/db.ts";
import { openTestDb } from "./test-db.ts";
import { migrate } from "../src/schema.ts";
import { LIMITS, OrchestraError, OrchestraStore, projectId, type Caller } from "../src/store.ts";

async function code(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "ok";
  } catch (error) {
    if (error instanceof OrchestraError) return error.code;
    throw error;
  }
}

describe("orchestra store", () => {
  let db: Db;
  let store: OrchestraStore;
  let clock = Date.parse("2026-11-27T10:00:00Z");
  // Each test has its own tenant, so the tests do not see each other's rows (one database for the file).
  const people = () => {
    const tenant = `t-${crypto.randomUUID()}`;
    const person = (id: string): Caller => ({ id, tenant, login: `${id}@example.com` });
    return { alice: person("alice"), bob: person("bob"), carol: person("carol"), dave: person("dave") };
  };

  beforeAll(async () => {
    db = openTestDb();
    await migrate(db);
    await migrate(db); // idempotent, as at each start
    store = new OrchestraStore(db, { now: () => new Date((clock += 1000)) });
  });
  afterAll(async () => db.close());

  test("healthz ping", async () => {
    expect(await store.ping()).toBe(true);
  });

  test("a first sign-in creates one private workspace that stays outside project limits", async () => {
    const { alice, bob, carol } = people();
    expect(await code(store.createProject(carol, { name: "Reserved key", clientProjectId: "" }))).toBe("conflict");
    expect((await store.ensureWorkspace(carol)).kind).toBe("workspace");
    const workspace = await store.ensureWorkspace(alice);
    const again = await store.ensureWorkspace(alice);
    expect(workspace).toMatchObject({ name: "Workspace", kind: "workspace", state: "active", role: "owner" });
    expect(again.id).toBe(workspace.id);
    expect(await store.listMembers(alice, workspace.id)).toEqual([
      expect.objectContaining({ userId: alice.id, role: "owner", you: true, creator: true }),
    ]);
    expect(await code(store.archiveProject(alice, workspace.id, "owner_request"))).toBe("invalid_state");
    expect(await code(store.renameProject(alice, workspace.id, "Renamed"))).toBe("invalid_state");
    expect(await code(store.setMember(alice, workspace.id, bob.id, "member"))).toBe("invalid_state");
    expect(await code(store.removeMember(alice, workspace.id, bob.id))).toBe("invalid_state");
    expect(await code(store.addProjectRepo(alice, workspace.id, { repo: "owner/repo" }))).toBe("invalid_state");

    const project = await store.createProject(alice, { name: "Shop", clientProjectId: "workspace-order" });
    expect((await store.listProjects(alice)).map(({ kind }) => kind)).toEqual(["workspace", "project"]);
    expect((await store.ensureWorkspace(bob)).id).not.toBe(workspace.id);
    expect((await store.listProjects(bob)).map(({ kind }) => kind)).toEqual(["workspace"]);
    expect(project.project.kind).toBe("project");
  });


  test("PC-10/PRJ-3: create makes an active project and the creator is its owner", async () => {
    const { alice } = people();
    const { project, created } = await store.createProject(alice, { name: "Shop", clientProjectId: "c1" });
    expect(created).toBe(true);
    expect(project).toMatchObject({ name: "Shop", state: "active", version: 1, ownerId: "alice", role: "owner", archivedAt: null });
    expect(project.id).toBe(projectId(alice.tenant, "alice", "c1"));
    const members = await store.listMembers(alice, project.id);
    expect(members).toEqual([expect.objectContaining({ userId: "alice", role: "owner", you: true, creator: true })]);
    expect((await store.auditOf(project.id)).map((a) => a.action)).toEqual(["project.created"]);
  });

  test("PC-50/PC-51/PRJ-9: the same client id gives the same project; another name is a conflict", async () => {
    const { alice, bob } = people();
    const first = await store.createProject(alice, { name: "Shop", clientProjectId: "same" });
    const again = await store.createProject(alice, { name: "Shop", clientProjectId: "same" });
    expect(again.created).toBe(false);
    expect(again.project.id).toBe(first.project.id);
    expect(await code(store.createProject(alice, { name: "Other", clientProjectId: "same" }))).toBe("conflict");
    // Another account with the same client id gets its own project (PC-04: the account is the caller's).
    const theirs = await store.createProject(bob, { name: "Bob's shop", clientProjectId: "same" });
    expect(theirs.project.id).not.toBe(first.project.id);
    expect(theirs.project.ownerId).toBe("bob");
    expect((await store.listProjects(alice)).length).toBe(1);
  });

  test("project keys: derived from the name, or given; a taken key is key_taken; the replay keeps the key", async () => {
    const { alice, bob } = people();
    expect((await store.createProject(alice, { name: "  Warehouse Management!  " })).project.key).toBe("warehouse-management");
    expect((await store.createProject(alice, { name: "2026 Plan" })).project.key).toBe("p-2026-plan");
    expect((await store.createProject(alice, { name: "Café Ops" })).project.key).toBe("cafe-ops");
    expect((await store.createProject(alice, { name: "x" })).project.key).toBe("p-x");
    expect((await store.createProject(alice, { name: "!!!" })).project.key).toBe("project");
    expect((await store.createProject(alice, { name: "a".repeat(30) + " " + "b".repeat(30) })).project.key).toBe("a".repeat(30) + "-" + "b".repeat(9));
    const given = await store.createProject(alice, { name: "Stock", key: "stock-room", clientProjectId: "stock" });
    expect(given.project.key).toBe("stock-room");
    // Replays: with no key, or the same key, give the same project; another key is another request.
    expect(await store.createProject(alice, { name: "Stock", clientProjectId: "stock" })).toEqual({ project: given.project, created: false });
    expect(await store.createProject(alice, { name: "Stock", key: "stock-room", clientProjectId: "stock" })).toEqual({ project: given.project, created: false });
    expect(await code(store.createProject(alice, { name: "Stock", key: "stock-other", clientProjectId: "stock" }))).toBe("conflict");
    // Another person of the tenant: the key is taken, given or derived.
    expect(await code(store.createProject(bob, { name: "Bob stock", key: "stock-room" }))).toBe("key_taken");
    expect(await code(store.createProject(bob, { name: "Stock Room" }))).toBe("key_taken");
    expect(await code(store.createProject(bob, { name: "Bob stock", key: "Stock" }))).toBe("invalid_input");
    expect(await code(store.createProject(bob, { name: "Bob stock", key: "s" }))).toBe("invalid_input");
    // Another tenant has its own keys.
    const other = people();
    expect((await store.createProject(other.alice, { name: "Other stock", key: "stock-room" })).project.key).toBe("stock-room");
    // The key never changes: a rename keeps it.
    expect((await store.renameProject(alice, given.project.id, "Stock and parts")).key).toBe("stock-room");
    expect((await store.getProject(alice, given.project.id)).key).toBe("stock-room");
  });

  test("shared project names are unique in the tenant, case-insensitive; workspaces are exempt", async () => {
    const { alice, bob } = people();
    const workspace = await store.ensureWorkspace(alice);
    expect(workspace.key).toBeNull();
    expect((await store.ensureWorkspace(bob)).key).toBeNull();
    // A shared project may have the name of a workspace.
    const shared = await store.createProject(alice, { name: "Workspace" });
    expect(shared.project.key).toBe("workspace");
    expect(await code(store.createProject(bob, { name: "WORKSPACE", key: "other-key" }))).toBe("name_taken");
    expect(await code(store.createProject(alice, { name: "workspace", key: "other-key" }))).toBe("name_taken");
    // Archived projects keep their names.
    await store.archiveProject(alice, shared.project.id, "owner_request");
    expect(await code(store.createProject(bob, { name: "Workspace", key: "other-key" }))).toBe("name_taken");
    // Rename: another project's name is name_taken; a case change of its own name is not.
    const shop = await store.createProject(bob, { name: "Shop" });
    expect(await code(store.renameProject(bob, shop.project.id, "workSPACE"))).toBe("name_taken");
    expect((await store.renameProject(bob, shop.project.id, "SHOP")).name).toBe("SHOP");
    expect((await store.getProject(bob, shop.project.id)).key).toBe("shop");
  });

  test("PC-20/PC-21/PRJ-10: name rules and a name that looks like a secret", async () => {
    const { alice } = people();
    expect(await code(store.createProject(alice, { name: "" }))).toBe("invalid_input");
    expect(await code(store.createProject(alice, { name: "x".repeat(81) }))).toBe("invalid_input");
    expect(await code(store.createProject(alice, { name: "a\u0007b" }))).toBe("invalid_input");
    expect(await code(store.createProject(alice, { name: "my ghp_abcdefghijklmnopqrstuvwxyz1234" }))).toBe("secret_detected");
    expect(await code(store.createProject(alice, { name: "password=hunter2hunter2" }))).toBe("secret_detected");
    expect(await store.listProjects(alice, "all")).toEqual([]);
    expect(await code(store.createProject(alice, { name: "x".repeat(80) }))).toBe("ok");
  });

  test("PC-22/PRJ-11: at most 50 active projects; archived ones do not count", async () => {
    const { alice } = people();
    await store.ensureWorkspace(alice);
    for (let i = 0; i < LIMITS.maxActivePerAccount; i++) await store.createProject(alice, { name: `P${i}` });
    expect(await code(store.createProject(alice, { name: "one more" }))).toBe("limit_reached");
    const projects = await store.listProjects(alice);
    const first = projects.find((project) => project.kind === "project");
    await store.archiveProject(alice, first!.id, "owner_request");
    expect(await code(store.createProject(alice, { name: "one more" }))).toBe("ok");
  });

  test("PC-01/PC-32/PRJ-1: a person with no role gets not_found, the same as a missing id", async () => {
    const { alice, bob } = people();
    const { project } = await store.createProject(alice, { name: "Private" });
    for (const work of [
      () => store.getProject(bob, project.id),
      () => store.renameProject(bob, project.id, "Mine"),
      () => store.archiveProject(bob, project.id, "owner_request"),
      () => store.listMembers(bob, project.id),
      () => store.setMember(bob, project.id, "bob", "owner"),
      () => store.removeMember(bob, project.id, "alice"),
      () => store.getProject(alice, "prj_missing"),
    ]) {
      expect(await code(work())).toBe("not_found");
    }
    expect(await store.listProjects(bob, "all")).toEqual([]);
    // Another tenant with the same user id sees nothing either.
    expect(await code(store.getProject({ ...alice, tenant: "other" }, project.id))).toBe("not_found");
  });

  test("roles: viewer reads, member reads, only an owner renames, archives and changes members", async () => {
    const { alice, bob, carol } = people();
    const { project } = await store.createProject(alice, { name: "Team" });
    await store.setMember(alice, project.id, "bob", "member");
    await store.setMember(alice, project.id, "carol", "viewer");

    for (const [who, role] of [[bob, "member"], [carol, "viewer"]] as const) {
      expect((await store.getProject(who, project.id)).role).toBe(role);
      expect((await store.listProjects(who)).map((p) => p.id)).toEqual([project.id]);
      expect((await store.listMembers(who, project.id)).map((m) => [m.userId, m.role])).toEqual([
        ["alice", "owner"], ["bob", "member"], ["carol", "viewer"],
      ]);
      expect(await code(store.renameProject(who, project.id, "Taken"))).toBe("forbidden");
      expect(await code(store.archiveProject(who, project.id, "owner_request"))).toBe("forbidden");
      expect(await code(store.setMember(who, project.id, "dave", "viewer"))).toBe("forbidden");
      expect(await code(store.setMember(who, project.id, who.id, "owner"))).toBe("forbidden");
      expect(await code(store.removeMember(who, project.id, "alice"))).toBe("forbidden");
    }
    expect((await store.getProject(alice, project.id)).name).toBe("Team");
    // A refusal leaves an audit row with the person and a code, never a name.
    const denied = (await store.auditOf(project.id)).filter((a) => a.action === "denied");
    expect(denied.length).toBe(10);
    expect(denied.every((a) => a.result === "forbidden" && !a.details.includes("Team"))).toBe(true);
  });

  test("an owner that is not the creator has the owner rights", async () => {
    const { alice, bob, dave } = people();
    const { project } = await store.createProject(alice, { name: "Shared" });
    await store.setMember(alice, project.id, "bob", "owner");
    expect((await store.renameProject(bob, project.id, "Shared 2")).name).toBe("Shared 2");
    await store.setMember(bob, project.id, "dave", "member");
    expect((await store.getProject(dave, project.id)).role).toBe("member");
    await store.removeMember(bob, project.id, "dave");
    expect(await code(store.getProject(dave, project.id))).toBe("not_found");
  });

  test("PC-70/PC-75/PRJ-15: rename by the owner; the same name writes nothing", async () => {
    const { alice } = people();
    const { project } = await store.createProject(alice, { name: "Old" });
    const renamed = await store.renameProject(alice, project.id, "New");
    expect(renamed).toMatchObject({ name: "New", version: 2, state: "active", createdAt: project.createdAt });
    const same = await store.renameProject(alice, project.id, "New");
    expect(same.version).toBe(2);
    expect((await store.listProjects(alice))[0]!.name).toBe("New");
    const audit = await store.auditOf(project.id);
    expect(audit.map((a) => a.action)).toEqual(["project.created", "project.updated"]);
    expect(audit.some((a) => a.details.includes("New") || a.details.includes("Old"))).toBe(false);
    expect(await code(store.renameProject(alice, project.id, "ghp_abcdefghijklmnopqrstuvwxyz1234"))).toBe("secret_detected");
  });

  test("PC-40/PC-44/PRJ-5: archive, and an archived project takes no change", async () => {
    const { alice, bob } = people();
    const { project } = await store.createProject(alice, { name: "Done" });
    await store.setMember(alice, project.id, "bob", "viewer");
    const archived = await store.archiveProject(alice, project.id, "owner_request");
    expect(archived).toMatchObject({ state: "archived", version: 2 });
    expect(archived.archivedAt).not.toBeNull();
    expect(await code(store.archiveProject(alice, project.id, "owner_request"))).toBe("invalid_state");
    expect(await code(store.renameProject(alice, project.id, "Done"))).toBe("invalid_state");
    expect(await code(store.setMember(alice, project.id, "carol", "viewer"))).toBe("invalid_state");
    expect(await code(store.removeMember(alice, project.id, "bob"))).toBe("invalid_state");
    // PRJ-12: hidden from the default list, shown when asked; members still read it.
    expect(await store.listProjects(alice)).toEqual([]);
    expect((await store.listProjects(alice, "archived")).map((p) => p.id)).toEqual([project.id]);
    expect((await store.getProject(bob, project.id)).state).toBe("archived");
  });

  test("PRJ-12: the list is in the order created time, then id", async () => {
    const { alice } = people();
    const names = ["B", "A", "C"];
    for (const name of names) await store.createProject(alice, { name });
    expect((await store.listProjects(alice)).map((p) => p.name)).toEqual(names);
  });

  test("members: the creator and the last owner cannot be demoted or removed", async () => {
    const { alice, bob } = people();
    const { project } = await store.createProject(alice, { name: "Owners" });
    expect(await code(store.setMember(alice, project.id, "alice", "member"))).toBe("last_owner");
    expect(await code(store.removeMember(alice, project.id, "alice"))).toBe("last_owner");
    await store.setMember(alice, project.id, "bob", "owner");
    // Two owners, but the creator still stays an owner.
    expect(await code(store.setMember(bob, project.id, "alice", "viewer"))).toBe("last_owner");
    expect(await code(store.removeMember(bob, project.id, "alice"))).toBe("last_owner");
    // Bob is not the creator: with two owners, Bob can be demoted, then removed.
    await store.setMember(alice, project.id, "bob", "viewer");
    expect((await store.getProject(bob, project.id)).role).toBe("viewer");
    await store.removeMember(alice, project.id, "bob");
    expect(await code(store.removeMember(alice, project.id, "bob"))).toBe("not_found");
    const actions = (await store.auditOf(project.id)).map((a) => `${a.action}:${a.result}`);
    expect(actions).toContain("project_member.removed:ok");
    expect(actions.filter((a) => a === "denied:last_owner").length).toBe(4);
  });

  test("members: a role change keeps one row; the login shows for a person that signed in", async () => {
    const { alice, bob } = people();
    await store.touchUser(bob);
    const { project } = await store.createProject(alice, { name: "Logins" });
    await store.setMember(alice, project.id, "bob", "viewer");
    const changed = await store.setMember(alice, project.id, "bob", "member");
    expect(changed).toMatchObject({ userId: "bob", role: "member", login: "bob@example.com", you: false, creator: false });
    expect((await store.listMembers(alice, project.id)).length).toBe(2);
    expect(await store.resolveUser(alice, project.id, "BOB@example.com")).toBe("bob");
    expect(await code(store.resolveUser(alice, project.id, "nobody@example.com"))).toBe("not_found");
    // A member that is not an owner cannot look up who signed in.
    expect(await code(store.resolveUser(bob, project.id, "alice@example.com"))).toBe("forbidden");
  });
  test("tracking mode: a new project and a workspace are simple; only an owner changes it", async () => {
    const { alice, bob } = people();
    expect((await store.ensureWorkspace(alice)).trackingMode).toBe("simple");
    const { project } = await store.createProject(alice, { name: "Modes" });
    expect(project).toMatchObject({ trackingMode: "simple", version: 1 });
    await store.setMember(alice, project.id, "bob", "member");
    expect(await code(store.setTrackingMode(bob, project.id, "workflow"))).toBe("forbidden");
    expect((await store.auditOf(project.id)).map((a) => `${a.action}:${a.result}`)).toContain("denied:forbidden");
    expect(await code(store.setTrackingMode(alice, "prj_nothing", "workflow"))).toBe("not_found");
    const workflow = await store.setTrackingMode(alice, project.id, "workflow");
    expect(workflow).toMatchObject({ trackingMode: "workflow", version: 2 });
    // The same mode again changes nothing.
    expect((await store.setTrackingMode(alice, project.id, "workflow")).version).toBe(2);
    expect((await store.getProject(bob, project.id)).trackingMode).toBe("workflow");
    expect((await store.listProjects(bob)).find((p) => p.id === project.id)?.trackingMode).toBe("workflow");
    await store.setTrackingMode(alice, project.id, "threads");
    expect((await store.getProject(alice, project.id)).trackingMode).toBe("threads");
    const updates = (await store.auditOf(project.id)).filter((a) => a.action === "project.updated").map((a) => JSON.parse(a.details));
    expect(updates).toEqual([{ fields: "tracking_mode", trackingMode: "workflow" }, { fields: "tracking_mode", trackingMode: "threads" }]);
    await store.archiveProject(alice, project.id, "owner_request");
    expect(await code(store.setTrackingMode(alice, project.id, "simple"))).toBe("invalid_state");
    expect(await code(store.setTrackingMode(alice, project.id, "board" as never))).toBe("invalid_input");
  });

  test("tracking mode: the database refuses a value that is not a mode", async () => {
    const { alice } = people();
    const { project } = await store.createProject(alice, { name: "Unknown mode" });
    await expect(db.run("UPDATE projects SET tracking_mode = 'board' WHERE id = ?", project.id)).rejects.toThrow();
  });

  test("preferences: defaults and project values per person; null clears; other people and lost projects stay apart", async () => {
    const { alice, bob } = people();
    const { project } = await store.createProject(alice, { name: "Prefs" });
    expect(await store.getPreferences(alice)).toEqual({ defaults: {}, projects: {} });
    await store.setPreferences(alice, { values: { workView: "board", density: "compact", inboxNotify: ["questions", "failed-runs"] } });
    const set = await store.setPreferences(alice, { projectId: project.id, values: { workView: "list", startPage: "overview" } });
    expect(set).toEqual({
      defaults: { workView: "board", density: "compact", inboxNotify: ["questions", "failed-runs"] },
      projects: { [project.id]: { workView: "list", startPage: "overview" } },
    });
    // Another person sees none of them.
    expect(await store.getPreferences(bob)).toEqual({ defaults: {}, projects: {} });
    // A project the caller does not see is not_found, and nothing is written.
    expect(await code(store.setPreferences(bob, { projectId: project.id, values: { workView: "board" } }))).toBe("not_found");
    expect(await code(store.setPreferences(alice, { values: { workView: "grid" as never } }))).toBe("invalid_input");
    expect(await code(store.setPreferences(alice, { values: { colour: "red" } as never }))).toBe("invalid_input");
    // null clears one value; the keys not sent stay.
    expect(await store.setPreferences(alice, { values: { density: null } })).toMatchObject({ defaults: { workView: "board", inboxNotify: ["questions", "failed-runs"] } });
    expect((await store.getPreferences(alice)).defaults).not.toHaveProperty("density");
    // A stored value that is no longer valid is left out.
    await db.run(`UPDATE person_preferences SET value = '"grid"' WHERE user_id = ? AND tenant_id = ? AND key = 'workView' AND project_id = ''`, alice.id, alice.tenant);
    expect((await store.getPreferences(alice)).defaults).toEqual({ inboxNotify: ["questions", "failed-runs"] });
    // Bob's values in a project he loses go out of his document.
    await store.setMember(alice, project.id, "bob", "viewer");
    await store.setPreferences(bob, { projectId: project.id, values: { groupBy: "none" } });
    expect((await store.getPreferences(bob)).projects).toEqual({ [project.id]: { groupBy: "none" } });
    await store.removeMember(alice, project.id, "bob");
    expect((await store.getPreferences(bob)).projects).toEqual({});
  });
});
