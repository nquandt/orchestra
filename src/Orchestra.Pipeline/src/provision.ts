import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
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

export function applyProvisionedPath(toolsDir: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const dotnetRoot = join(toolsDir, "dotnet");
  const pathParts = [env.PATH ?? process.env.PATH ?? ""];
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

    throw new Error(`Capability "${capability}" is required but has no sandbox provisioning strategy`);
  }

  return env;
}
