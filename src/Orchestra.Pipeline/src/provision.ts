import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const DEFAULT_SCRATCH_DIR = "/sandbox/.orchestra";

/** Shared tools install dir for worker bootstrap, startup/pre-push gates, and sandbox CLI runs. */
export function resolveSandboxToolsDir(env: NodeJS.ProcessEnv = process.env): string {
  const scratch = env.ORCHESTRA_SCRATCH_DIR?.trim() || DEFAULT_SCRATCH_DIR;
  return join(scratch, "tools");
}
import { capabilityCommand, commandExists } from "./capabilities.ts";
import type { PipelineSpec } from "./schema.ts";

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
  const installDir = join(toolsDir, "dotnet");
  return [
    `curl -fsSL https://dot.net/v1/dotnet-install.sh -o /tmp/dotnet-install.sh`,
    `bash /tmp/dotnet-install.sh --channel ${channel} --install-dir ${installDir}`,
  ].join(" && ");
}

function nodeInstallScript(toolsDir: string, version?: string): string {
  const major = (version ?? "22").split(".")[0] ?? "22";
  const installDir = join(toolsDir, "node");
  return [
    `ARCH="$(uname -m)"`,
    `case "$ARCH" in`,
    `  x86_64|amd64) NODE_ARCH=x64 ;;`,
    `  aarch64|arm64) NODE_ARCH=arm64 ;;`,
    `  *) echo "unsupported arch: $ARCH" >&2; exit 1 ;;`,
    `esac`,
    `NODE_VERSION="${major}"`,
    `curl -fsSL "https://nodejs.org/dist/v${major}.0.0/node-v${major}.0.0-linux-$NODE_ARCH.tar.xz" -o /tmp/node.tar.xz`,
    `mkdir -p "${installDir}"`,
    `tar -xJf /tmp/node.tar.xz -C "${installDir}" --strip-components=1`,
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
  const dotnetRoot = join(toolsDir, "dotnet");
  const nodeBin = join(toolsDir, "node", "bin");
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
    const marker = join(toolsDir, `.provisioned-${capability}`);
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
