/**
 * Large-prompt handling (ported from entrypoint.sh): when JOB_PROMPT exceeds the
 * env-var size comfort zone, spill it to a file and switch to JOB_PROMPT_FILE so
 * the worker reads it from disk instead of the environment.
 */

import { writeFileSync } from "node:fs";
import { bootLog } from "./log.js";

const PROMPT_FILE = "/tmp/job_prompt.txt";

export function spillLargePrompt(): void {
  const prompt = process.env.JOB_PROMPT;
  if (prompt && prompt.length > 1000) {
    bootLog(`Writing large prompt to file (${prompt.length} chars)`);
    writeFileSync(PROMPT_FILE, prompt + "\n");
    process.env.JOB_PROMPT_FILE = PROMPT_FILE;
    delete process.env.JOB_PROMPT;
  }
}
