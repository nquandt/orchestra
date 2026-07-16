import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  discoverRepo,
  formatDiscoverySummary,
  MAX_MANIFEST_DEPTH,
} from "./discover.ts";
import { buildDiscoveredPipelineSpec, hasDiscoveredWorkflow } from "./discovered-spec.ts";

describe("discoverRepo unified manifest walk", () => {
  test("finds root npm markers without recursing node_modules", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await writeFile(join(repoDir, "package.json"), JSON.stringify({ name: "root", scripts: { build: "echo ok" } }));
      await writeFile(join(repoDir, "package-lock.json"), "{}");
      await mkdir(join(repoDir, "node_modules", "left-pad"), { recursive: true });
      await writeFile(join(repoDir, "node_modules", "left-pad", "package.json"), "{}");

      const discovery = discoverRepo(repoDir);
      expect(discovery.packageManager).toBe("npm");
      expect(discovery.capabilities.has("node")).toBe(true);
      expect(discovery.jsRoot).toBe("");
      expect(discovery.markers.some((m) => m.relativePath === "package.json")).toBe(true);
      expect(discovery.markers.some((m) => m.relativePath.includes("node_modules"))).toBe(false);
      expect(discovery.scanLocations).toContain("");
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("finds nested package.json when no root package.json", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await mkdir(join(repoDir, "frontend"), { recursive: true });
      await writeFile(
        join(repoDir, "frontend", "package.json"),
        JSON.stringify({ name: "frontend", scripts: { build: "vite build" } }),
      );
      await writeFile(join(repoDir, "frontend", "package-lock.json"), "{}");

      const discovery = discoverRepo(repoDir);
      expect(discovery.capabilities.has("node")).toBe(true);
      expect(discovery.jsRoot).toBe("frontend");
      expect(discovery.markers.some((m) => m.relativePath === "frontend/package.json")).toBe(true);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("finds nested dotnet, go, rust, and python manifests at same depth limit", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await mkdir(join(repoDir, "services", "api"), { recursive: true });
      await mkdir(join(repoDir, "services", "worker"), { recursive: true });
      await writeFile(join(repoDir, "services", "api", "api.csproj"), "<Project></Project>");
      await writeFile(join(repoDir, "services", "worker", "go.mod"), "module example.com/worker\n");
      await mkdir(join(repoDir, "crates", "core"), { recursive: true });
      await writeFile(join(repoDir, "crates", "core", "Cargo.toml"), '[package]\nname = "core"\n');
      await mkdir(join(repoDir, "tools", "lint"), { recursive: true });
      await writeFile(join(repoDir, "tools", "lint", "pyproject.toml"), "[project]\nname='lint'\n");

      const discovery = discoverRepo(repoDir);
      expect(discovery.markers.some((m) => m.relativePath === "services/api/api.csproj")).toBe(true);
      expect(discovery.markers.some((m) => m.relativePath === "services/worker/go.mod")).toBe(true);
      expect(discovery.markers.some((m) => m.relativePath === "crates/core/Cargo.toml")).toBe(true);
      expect(discovery.markers.some((m) => m.relativePath === "tools/lint/pyproject.toml")).toBe(true);
      expect(discovery.capabilities.has("dotnet")).toBe(true);
      expect(discovery.capabilities.has("go")).toBe(true);
      expect(discovery.capabilities.has("rust")).toBe(true);
      expect(discovery.capabilities.has("python")).toBe(true);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("does not find manifests deeper than MAX_MANIFEST_DEPTH", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await mkdir(join(repoDir, "a", "b", "c", "d", "e"), { recursive: true });
      await writeFile(join(repoDir, "a", "b", "c", "d", "e", "go.mod"), "module deep\n");
      await writeFile(join(repoDir, "a", "b", "c", "d", "deep.csproj"), "<Project></Project>");

      const discovery = discoverRepo(repoDir);
      expect(discovery.markers.some((m) => m.relativePath === "a/b/c/d/deep.csproj")).toBe(true);
      expect(discovery.markers.some((m) => m.relativePath === "a/b/c/d/e/go.mod")).toBe(false);
      expect(MAX_MANIFEST_DEPTH).toBe(4);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("expands npm workspaces and finds nested members", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await mkdir(join(repoDir, "apps", "web"), { recursive: true });
      await mkdir(join(repoDir, "apps", "api"), { recursive: true });
      await writeFile(
        join(repoDir, "package.json"),
        JSON.stringify({ workspaces: ["apps/*"], scripts: { build: "npm -w web run build" } }),
      );
      await writeFile(join(repoDir, "package-lock.json"), "{}");
      await writeFile(join(repoDir, "apps", "web", "package.json"), JSON.stringify({ name: "web" }));
      await writeFile(join(repoDir, "apps", "api", "api.csproj"), "<Project></Project>");

      const discovery = discoverRepo(repoDir);
      expect(discovery.scanLocations).toEqual(expect.arrayContaining(["", "apps/api", "apps/web"]));
      expect(discovery.capabilities.has("dotnet")).toBe(true);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("parses Cargo.toml workspace members", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await mkdir(join(repoDir, "crates", "api"), { recursive: true });
      await writeFile(
        join(repoDir, "Cargo.toml"),
        '[workspace]\nmembers = ["crates/*"]\n',
      );
      await writeFile(join(repoDir, "crates", "api", "Cargo.toml"), '[package]\nname="api"\n');

      const discovery = discoverRepo(repoDir);
      expect(discovery.scanLocations).toContain("crates/api");
      expect(discovery.capabilities.has("rust")).toBe(true);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("parses go.work workspace", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await mkdir(join(repoDir, "cmd", "server"), { recursive: true });
      await writeFile(join(repoDir, "go.work"), "go 1.22\n\nuse (\n\t./cmd/server\n)\n");
      await writeFile(join(repoDir, "cmd", "server", "go.mod"), "module example.com/server\n");

      const discovery = discoverRepo(repoDir);
      expect(discovery.scanLocations).toContain("cmd/server");
      expect(discovery.markers.some((m) => m.kind === "go.work")).toBe(true);
      expect(discovery.capabilities.has("go")).toBe(true);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("parses pnpm-workspace.yaml without root package.json", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await mkdir(join(repoDir, "apps", "web"), { recursive: true });
      await writeFile(join(repoDir, "pnpm-workspace.yaml"), "packages:\n  - 'apps/*'\n");
      await writeFile(join(repoDir, "pnpm-lock.yaml"), "{}");
      await writeFile(
        join(repoDir, "apps", "web", "package.json"),
        JSON.stringify({ name: "web", scripts: { build: "vite build" } }),
      );

      const discovery = discoverRepo(repoDir);
      expect(discovery.packageManager).toBe("pnpm");
      expect(discovery.scanLocations).toContain("apps/web");
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("formatDiscoverySummary documents unified walk", () => {
    const summary = formatDiscoverySummary({
      repoDir: "/repo",
      capabilities: new Set(["bun", "node", "go"]),
      markers: [{ kind: "go.mod", relativePath: "backend/go.mod", capability: "go" }],
      packageManager: null,
      jsRoot: null,
      scanLocations: ["", "backend"],
    });
    expect(summary).toContain("unified manifest walk");
    expect(summary).toContain(`depth<=${MAX_MANIFEST_DEPTH}`);
  });
});

describe("buildDiscoveredPipelineSpec", () => {
  test("builds npm install + build + dotnet restore/build for mixed monorepo", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await writeFile(
        join(repoDir, "package.json"),
        JSON.stringify({ scripts: { build: "npm -w web run build" } }),
      );
      await writeFile(join(repoDir, "package-lock.json"), "{}");
      await mkdir(join(repoDir, "apps", "api"), { recursive: true });
      await writeFile(join(repoDir, "apps", "api", "api.csproj"), "<Project></Project>");

      const discovery = discoverRepo(repoDir);
      expect(hasDiscoveredWorkflow(discovery)).toBe(true);
      const spec = buildDiscoveredPipelineSpec(discovery);
      const steps = spec.workflows.validate?.steps ?? [];
      expect(steps.map((s) => s.id)).toEqual(
        expect.arrayContaining(["install-js", "build-js", "restore-api", "build-api"]),
      );
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });

  test("uses working-directory for nested js root", async () => {
    const repoDir = await mkdtemp(join(tmpdir(), "orca-discover-"));
    try {
      await mkdir(join(repoDir, "client"), { recursive: true });
      await writeFile(
        join(repoDir, "client", "package.json"),
        JSON.stringify({ scripts: { build: "vite build" } }),
      );
      await writeFile(join(repoDir, "client", "package-lock.json"), "{}");

      const discovery = discoverRepo(repoDir);
      const spec = buildDiscoveredPipelineSpec(discovery);
      const install = spec.workflows.validate?.steps?.find((s) => s.id === "install-js");
      expect(install?.["working-directory"]).toBe("client");
      expect(install?.run).toBe("npm ci");
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }
  });
});
