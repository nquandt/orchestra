import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { RepoDiscovery } from "./discover.ts";
import type { PipelineSpec, StepDef } from "./schema.ts";

export const DISCOVERY_FALLBACK_REASON = "discovered-workflow";

export const DISCOVERY_FALLBACK_MESSAGE =
  "No .orchestra/pipeline.yaml — using discovered toolchain workflow (warn mode)";

function readPackageJsonAt(absDir: string): Record<string, unknown> | null {
  const path = join(absDir, "package.json");
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function hasPackageLockInJsRoot(discovery: RepoDiscovery): boolean {
  const jsRoot = discovery.jsRoot ?? "";
  return discovery.markers.some(
    (m) =>
      m.kind === "package-lock.json" &&
      (dirname(m.relativePath) === "." ? "" : dirname(m.relativePath)) === jsRoot,
  );
}

function lockfileInJsRoot(discovery: RepoDiscovery): RepoDiscovery["markers"][number] | undefined {
  const jsRoot = discovery.jsRoot ?? "";
  const lockKinds = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock"] as const;
  return discovery.markers.find((m) => {
    if (!lockKinds.includes(m.kind as (typeof lockKinds)[number])) return false;
    const dir = dirname(m.relativePath);
    return (dir === "." ? "" : dir) === jsRoot;
  });
}

function buildJsSteps(discovery: RepoDiscovery): StepDef[] {
  const steps: StepDef[] = [];
  if (discovery.jsRoot === null && !discovery.capabilities.has("node") && !discovery.capabilities.has("bun")) {
    return steps;
  }

  const jsRoot = discovery.jsRoot ?? "";
  const pkgDir = jsRoot ? join(discovery.repoDir, jsRoot) : discovery.repoDir;
  const pkg = readPackageJsonAt(pkgDir);
  const scripts = (pkg?.scripts ?? {}) as Record<string, string>;
  const pm = discovery.packageManager;
  const workingDirectory = jsRoot || undefined;

  if (pm === "bun" && !discovery.capabilities.has("node")) {
    steps.push({ id: "install-js", run: "bun install", needs: ["bun"], "working-directory": workingDirectory });
    if (typeof scripts.build === "string" && scripts.build.trim()) {
      steps.push({
        id: "build-js",
        run: "bun run build",
        needs: ["bun", "install-js"],
        "working-directory": workingDirectory,
      });
    }
    return steps;
  }

  if (!discovery.capabilities.has("node")) return steps;

  const lock = lockfileInJsRoot(discovery);
  let installRun = "npm install";
  if (pm === "npm" && hasPackageLockInJsRoot(discovery)) installRun = "npm ci";
  else if (pm === "pnpm" && lock?.kind === "pnpm-lock.yaml") installRun = "pnpm install --frozen-lockfile";
  else if (pm === "yarn" && lock?.kind === "yarn.lock") installRun = "yarn install --frozen-lockfile";

  steps.push({ id: "install-js", run: installRun, needs: ["node"], "working-directory": workingDirectory });

  if (typeof scripts.build === "string" && scripts.build.trim()) {
    const buildCmd = pm === "pnpm" ? "pnpm run build" : pm === "yarn" ? "yarn run build" : "npm run build";
    steps.push({
      id: "build-js",
      run: buildCmd,
      needs: ["node", "install-js"],
      "working-directory": workingDirectory,
    });
  }

  return steps;
}

function uniqueCsprojs(discovery: RepoDiscovery): string[] {
  const paths = discovery.markers
    .filter((m) => m.kind === "csproj")
    .map((m) => m.relativePath);
  return [...new Set(paths)].sort();
}

function buildDotnetSteps(discovery: RepoDiscovery): StepDef[] {
  const steps: StepDef[] = [];
  const csprojs = uniqueCsprojs(discovery);
  for (const [index, csproj] of csprojs.slice(0, 4).entries()) {
    const slug = basename(csproj, ".csproj").replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase() || `proj-${index}`;
    const restoreId = `restore-${slug}`;
    const buildId = `build-${slug}`;
    steps.push({ id: restoreId, run: `dotnet restore ${csproj}`, needs: ["dotnet"] });
    steps.push({
      id: buildId,
      run: `dotnet build ${csproj} -c Debug --no-restore`,
      needs: ["dotnet", restoreId],
    });
  }
  return steps;
}

function buildValidateScriptStep(discovery: RepoDiscovery): StepDef | null {
  const script = discovery.markers.find((m) => m.kind === "validate.sh");
  if (!script) return null;
  const relDir = dirname(script.relativePath);
  const workingDirectory = relDir === "." ? undefined : relDir;
  return { id: "validate-sh", run: "./scripts/validate.sh", "working-directory": workingDirectory };
}

/** Build an in-memory pipeline spec from repo discovery (warn-mode pre-push). */
export function buildDiscoveredPipelineSpec(discovery: RepoDiscovery): PipelineSpec {
  const capabilityDefs: PipelineSpec["capabilities"] = {};
  for (const cap of discovery.capabilities) {
    if (cap === "dotnet") capabilityDefs.dotnet = { version: "10" };
    else if (cap === "node") capabilityDefs.node = { version: "22" };
    else if (cap === "python") capabilityDefs.python = { version: "3.12" };
    else capabilityDefs[cap] = {};
  }

  const steps: StepDef[] = [
    ...buildJsSteps(discovery),
    ...buildDotnetSteps(discovery),
  ];
  const validateSh = buildValidateScriptStep(discovery);
  if (validateSh) steps.push(validateSh);

  if (steps.length === 0) {
    steps.push({
      id: "discover-noop",
      run: 'echo "No validate steps inferred from discovery"',
      needs: ["bun"],
    });
  }

  const provides = [...discovery.capabilities].filter((cap) => cap !== "rust" && cap !== "go");

  return {
    version: 1,
    capabilities: capabilityDefs,
    contexts: {
      sandbox: { provides },
      ci: { provides },
    },
    workflows: {
      validate: {
        description: "Auto-discovered validate workflow (no .orchestra/pipeline.yaml)",
        context: "auto",
        triggers: {
          "pre-push": { mode: "warn" },
        },
        steps,
      },
    },
  };
}

/** True when discovery found enough signal to synthesize a workflow. */
export function hasDiscoveredWorkflow(discovery: RepoDiscovery): boolean {
  return discovery.markers.length > 0;
}
