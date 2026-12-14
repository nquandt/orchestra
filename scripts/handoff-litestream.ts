#!/usr/bin/env bun
/**
 * The store of orchestra-control with the real pieces: the wiring of a deploy (main.ts, openReplicatedDb), `BlobLock`,
 * `LitestreamReplica` and Litestream 0.5.18 (the version of images/orchestra/Dockerfile) against the Azurite emulator,
 * in local Docker containers (a Linux engine). No Azure. A port of sand's scripts/handoff-litestream.ts.
 *
 *   bun run scripts/handoff-litestream.ts [--keep]
 *
 * The steps:
 *   1. Build a small test image: Bun and the Litestream program of the image (same version and checksums).
 *   2. Make a Docker network, and start Azurite on it.
 *   3. Copy the repository (no node_modules, no .git) into a container of the test image, install, and run
 *      services/orchestra-control/test/handoff-litestream-sync.test.ts and handoff-litestream.test.ts with
 *      ORCHESTRA_TEST_LITESTREAM=1 and the address of Azurite.
 *   4. Remove the containers and the network that the script made (not with --keep).
 *
 * Azurite uses its public development account and key (documented test data, not a secret).
 */
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { keep: { type: "boolean", default: false } } });

const repo = join(import.meta.dir, "..");
const suffix = `${process.pid}`;
const NETWORK = `orchestra-handoff-ls-${suffix}`;
const AZURITE = `orchestra-handoff-azurite-${suffix}`;
const RUNNER = `orchestra-handoff-runner-${suffix}`;
const IMAGE = "orchestra-handoff-litestream:local";
const AZURITE_IMAGE = "mcr.microsoft.com/azure-storage/azurite:3.38.0";
/** The public development key of Azurite (https://learn.microsoft.com/azure/storage/common/storage-use-azurite). */
const AZURITE_KEY = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

/** The Litestream stage of images/orchestra/Dockerfile, thus the same version and checksums. */
async function dockerfile(): Promise<string> {
  const image = await Bun.file(join(repo, "images", "orchestra", "Dockerfile")).text();
  const start = image.indexOf("FROM debian:bookworm-slim AS litestream");
  const end = image.indexOf("\n\n", start);
  if (start < 0 || end < 0) throw new Error("images/orchestra/Dockerfile has no Litestream stage");
  return [
    image.slice(start, end),
    "",
    "FROM oven/bun:1.3-slim",
    "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*",
    "COPY --from=litestream /opt/litestream /opt/litestream",
    "ENV PATH=/opt/litestream:$PATH",
    "",
  ].join("\n");
}

function docker(args: string[], options: { input?: string; quiet?: boolean } = {}): number {
  const result = Bun.spawnSync(["docker", ...args], {
    stdin: options.input === undefined ? "ignore" : new TextEncoder().encode(options.input),
    stdout: options.quiet ? "ignore" : "inherit",
    stderr: "inherit",
  });
  return result.exitCode;
}

let code = 1;
try {
  if (docker(["build", "-t", IMAGE, "-"], { input: await dockerfile() }) !== 0) throw new Error("docker build failed");
  if (docker(["network", "create", NETWORK], { quiet: true }) !== 0) throw new Error("docker network create failed");
  const azurite = ["run", "-d", "--name", AZURITE, "--network", NETWORK, AZURITE_IMAGE,
    "azurite-blob", "--blobHost", "0.0.0.0", "--skipApiVersionCheck", "--loose"];
  if (docker(azurite, { quiet: true }) !== 0) throw new Error("Azurite did not start");
  const script = [
    "set -e",
    "mkdir /w",
    "cd /repo && tar --exclude=node_modules --exclude=.git --exclude=.claude -cf - . | tar -xf - -C /w",
    "cd /w && bun install --frozen-lockfile >/dev/null",
    "bun test --timeout 600000 services/orchestra-control/test/handoff-litestream-sync.test.ts services/orchestra-control/test/handoff-litestream.test.ts",
  ].join("\n");
  code = docker([
    "run", "--rm", "--name", RUNNER, "--network", NETWORK,
    "-v", `${repo}:/repo:ro`,
    "-e", "ORCHESTRA_TEST_LITESTREAM=1",
    "-e", `ORCHESTRA_TEST_AZURITE=http://${AZURITE}:10000/devstoreaccount1`,
    "-e", `LITESTREAM_AZURE_ACCOUNT_KEY=${AZURITE_KEY}`,
    IMAGE, "sh", "-c", script,
  ]);
} catch (error) {
  console.error(`${error}`);
} finally {
  if (!values.keep) {
    docker(["rm", "-f", RUNNER, AZURITE], { quiet: true });
    docker(["network", "rm", NETWORK], { quiet: true });
  }
}
process.exit(code);
