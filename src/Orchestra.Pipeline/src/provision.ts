import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
// Every path built in this file names a location *inside the Linux sandbox*, so it
// must use POSIX separators even when `orca` runs on a Windows host.
import { posix as path } from "node:path";
import { capabilityCommand, commandExists } from "./capabilities.ts";
import { getContextDefinition, getProvidedCapabilities, resolveContext } from "./context.ts";
import { discoverRepo } from "./discover.ts";
import { buildDiscoveredPipelineSpec } from "./discovered-spec.ts";
import { PipelineError } from "./errors.ts";
import { discoverPipelineFile, loadPipelineSpec } from "./load.ts";
import type { PipelineSpec } from "./schema.ts";
import type { PipelineContext } from "./types.ts";

const DEFAULT_SCRATCH_DIR = "/sandbox/.orchestra";

/** Shared tools install dir for worker bootstrap and `orca pipeline provision`. */
export function resolveSandboxToolsDir(env: NodeJS.ProcessEnv = process.env): string {
  const scratch = env.ORCHESTRA_SCRATCH_DIR?.trim() || DEFAULT_SCRATCH_DIR;
  return path.join(scratch, "tools");
}

export interface ProvisionOptions {
  spec: PipelineSpec;
  provided: Set<string>;
  toolsDir: string;
  onLog?: (message: string) => void;
}

async function runShell(command: string, env: NodeJS.ProcessEnv): Promise<void> {
  const proc = Bun.spawn(["bash", "-lc", command], {
    env,
    stdout: "inherit",
    stderr: "inherit",
  });
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(`Provisioning command failed (${exitCode}): ${command}`);
  }
}

function requiredCapabilities(spec: PipelineSpec, provided: Set<string>): string[] {
  const names = new Set<string>();
  for (const name of provided) {
    names.add(name);
  }
  // npm ships with the node distribution — provisioning node satisfies npm.
  if (names.has("node")) names.delete("npm");
  return [...names].filter((name) => {
    const command = capabilityCommand(name);
    return command ? !commandExists(command) : false;
  });
}

function dotnetInstallScript(toolsDir: string, version?: string): string {
  const channel = version ? `${version}.0` : "10.0";
  const installDir = path.join(toolsDir, "dotnet");
  return [
    `curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh`,
    `bash /tmp/dotnet-install.sh --channel ${channel} --install-dir ${installDir}`,
  ].join(" && ");
}

function nodeInstallScript(toolsDir: string, version?: string): string {
  const requested = (version ?? "22").trim();
  const major = requested.split(".")[0] || "22";
  // An exact `x.y.z` is honoured as given. Anything looser resolves to the newest release in that
  // major line, because `v${major}.0.0` is a *specific early release* rather than "the latest 22":
  // asking for "22.11" used to fetch 22.0.0, and a major whose .0.0 tarball has been pulled 404s
  // outright. nodejs.org publishes `latest-v${major}.x/` for exactly this.
  const exact = /^\d+\.\d+\.\d+$/.test(requested);
  const installDir = path.join(toolsDir, "node");
  return [
    `set -e`,
    `ARCH="$(uname -m)"`,
    `case "$ARCH" in`,
    `  x86_64|amd64) NODE_ARCH=x64 ;;`,
    `  aarch64|arm64) NODE_ARCH=arm64 ;;`,
    `  *) echo "unsupported arch: $ARCH" >&2; exit 1 ;;`,
    `esac`,
    exact
      ? `NODE_URL="https://nodejs.org/dist/v${requested}/node-v${requested}-linux-$NODE_ARCH.tar.xz"`
      : [
          `BASE="https://nodejs.org/dist/latest-v${major}.x"`,
          // SHASUMS256.txt names every artefact for the release, so it doubles as the version index.
          `NODE_FILE="$(curl -fsSL "$BASE/SHASUMS256.txt" | grep -oE "node-v[0-9]+\\.[0-9]+\\.[0-9]+-linux-$NODE_ARCH\\.tar\\.xz" | head -1)"`,
          `if [ -z "$NODE_FILE" ]; then echo "could not resolve latest node ${major}.x for $NODE_ARCH" >&2; exit 1; fi`,
          `NODE_URL="$BASE/$NODE_FILE"`,
        ].join("\n"),
    `echo "installing node from $NODE_URL"`,
    `curl -fsSL "$NODE_URL" -o /tmp/node.tar.xz`,
    `mkdir -p "${installDir}"`,
    `tar -xJf /tmp/node.tar.xz -C "${installDir}" --strip-components=1`,
    // npm ships inside the tarball; if it is missing the install is broken and silence here becomes
    // an agent burning turns on "npm: command not found".
    `test -x "${installDir}/bin/npm" || { echo "node installed but npm is missing" >&2; exit 1; }`,
  ].join("\n");
}

function pythonInstallScript(): string {
  return [
    `if command -v python3 >/dev/null 2>&1; then exit 0; fi`,
    `if command -v apt-get >/dev/null 2>&1; then`,
    `  apt-get update && apt-get install -y --no-install-recommends python3 python3-pip`,
    `else`,
    `  echo "python3 not found and apt-get unavailable" >&2`,
    `  exit 1`,
    `fi`,
  ].join("\n");
}

export function applyProvisionedPath(toolsDir: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const dotnetRoot = path.join(toolsDir, "dotnet");
  const nodeBin = path.join(toolsDir, "node", "bin");
  const pathParts = [env.PATH ?? process.env.PATH ?? ""];
  if (existsSync(nodeBin)) {
    pathParts.unshift(nodeBin);
  }
  if (existsSync(dotnetRoot)) {
    pathParts.unshift(dotnetRoot);
  }
  return {
    ...env,
    PATH: pathParts.filter(Boolean).join(":"),
    DOTNET_ROOT: existsSync(dotnetRoot) ? dotnetRoot : env.DOTNET_ROOT,
  };
}

export async function provisionCapabilities(options: ProvisionOptions): Promise<NodeJS.ProcessEnv> {
  const { spec, provided, toolsDir, onLog } = options;
  await mkdir(toolsDir, { recursive: true });

  const missing = requiredCapabilities(spec, provided);
  if (missing.length === 0) {
    return applyProvisionedPath(toolsDir, process.env);
  }

  let env = { ...process.env };
  for (const capability of missing) {
    const marker = path.join(toolsDir, `.provisioned-${capability}`);
    if (existsSync(marker)) {
      onLog?.(`Capability ${capability} already provisioned`);
      env = applyProvisionedPath(toolsDir, env);
      continue;
    }

    onLog?.(`Provisioning capability: ${capability}`);
    const version = spec.capabilities?.[capability]?.version;

    if (capability === "dotnet") {
      await runShell(dotnetInstallScript(toolsDir, version), env);
      await Bun.write(marker, new Date().toISOString());
      env = applyProvisionedPath(toolsDir, env);
      continue;
    }

    if (capability === "node") {
      await runShell(nodeInstallScript(toolsDir, version), env);
      await Bun.write(marker, new Date().toISOString());
      env = applyProvisionedPath(toolsDir, env);
      continue;
    }

    if (capability === "python") {
      await runShell(pythonInstallScript(), env);
      await Bun.write(marker, new Date().toISOString());
      env = applyProvisionedPath(toolsDir, env);
      continue;
    }

    throw new Error(`Capability "${capability}" is required but has no sandbox provisioning strategy`);
  }

  return env;
}

export interface ProvisionPipelineOptions {
  repoDir?: string;
  context?: PipelineContext;
  toolsDir?: string;
  onLog?: (message: string) => void;
}

export interface ProvisionPipelineResult {
  success: boolean;
  exitCode: number;
  skipped: boolean;
  message?: string;
  env: NodeJS.ProcessEnv;
  /** Capabilities the repo needs, so callers can verify they actually resolve afterwards. */
  capabilities?: string[];
}

/**
 * Install missing pipeline capabilities (dotnet, node, python) into the sandbox tools dir.
 * Does not run workflow steps — use `runPipeline` for validate/build/test.
 */
export async function provisionPipeline(
  options: ProvisionPipelineOptions = {},
): Promise<ProvisionPipelineResult> {
  const repoDir = options.repoDir ?? process.cwd();
  const context = resolveContext(options.context ?? "sandbox", process.env);
  const toolsDir = options.toolsDir ?? resolveSandboxToolsDir(process.env);

  const contractPath = discoverPipelineFile(repoDir);
  let spec: PipelineSpec;
  let label: string;
  let provided: Set<string>;

  if (contractPath) {
    try {
      spec = await loadPipelineSpec(repoDir);
    } catch (err) {
      if (err instanceof PipelineError) {
        return {
          success: true,
          exitCode: 0,
          skipped: true,
          message: `Pipeline contract at ${contractPath} could not be loaded — skipping provision`,
          env: process.env,
        };
      }
      throw err;
    }
    label = "pipeline contract";
    provided = getProvidedCapabilities(getContextDefinition(spec, context));
  } else {
    const discovery = discoverRepo(repoDir);
    if (discovery.markers.length === 0) {
      return {
        success: true,
        exitCode: 0,
        skipped: true,
        message: "No pipeline contract or discovery markers — nothing to provision",
        env: process.env,
      };
    }
    spec = buildDiscoveredPipelineSpec(discovery);
    label = "discovered toolchain";
    provided = discovery.capabilities;
  }

  if (provided.size === 0) {
    return {
      success: true,
      exitCode: 0,
      skipped: true,
      message: "No capabilities to provision",
      env: process.env,
    };
  }

  try {
    const env = await provisionCapabilities({ spec, provided, toolsDir, onLog: options.onLog });
    return {
      success: true,
      exitCode: 0,
      skipped: false,
      message: `Provisioned capabilities for ${label} (context=${context})`,
      env,
      capabilities: [...provided],
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { success: false, exitCode: 1, skipped: false, message, env: process.env, capabilities: [...provided] };
  }
}
