/**
 * Test helpers for Orchestra Worker — keep unit tests off developer git config.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORKER_ENV_KEYS = [
  "REPO_URL",
  "REPO_BRANCH",
  "ORCHESTRA_WORK_BRANCH",
  "ORCHESTRA_BRANCH",
  "ORCHESTRA_REPO_DIR",
  "ORCHESTRA_REPO_STAGING",
  "ORCHESTRA_SCRATCH_DIR",
  "ORCHESTRA_GIT_DIR",
  "JOB_ID",
  "ORCHESTRA_WORKER_JOB",
] as const;

export type WorkerTestEnv = {
  scratchDir: string;
  restore: () => void;
};

/**
 * Isolate scratch paths for repo bootstrap tests.
 * Does not enable worker job runtime — agent git creds stay disabled (local bare remotes).
 */
export function isolateWorkerEnv(): WorkerTestEnv {
  const scratchDir = mkdtempSync(join(tmpdir(), "orca-worker-test-"));
  const saved = new Map<string, string | undefined>(
    WORKER_ENV_KEYS.map((k) => [k, process.env[k]]),
  );

  process.env.ORCHESTRA_SCRATCH_DIR = scratchDir;
  delete process.env.ORCHESTRA_WORKER_JOB;

  return {
    scratchDir,
    restore: () => {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}

/** Opt-in simulation of orchestrator-provisioned worker job runtime (git-env tests only). */
export function enableWorkerJobRuntimeForTest(jobId = "testjob"): void {
  process.env.JOB_ID = jobId;
  process.env.ORCHESTRA_WORKER_JOB = "1";
}
