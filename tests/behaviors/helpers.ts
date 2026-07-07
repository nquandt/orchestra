import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Walk up from `startDir` until `.orchestra/pipeline.yaml` is found. */
export function orchestraRepoRoot(startDir: string): string {
  let dir = startDir;
  for (let depth = 0; depth < 12; depth++) {
    if (existsSync(join(dir, ".orchestra", "pipeline.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("Orchestra repo root not found (missing .orchestra/pipeline.yaml)");
}

export function fixturePath(...segments: string[]): string {
  return join(orchestraRepoRoot(import.meta.dir), "tests", "fixtures", ...segments);
}

function parseEventsJsonl(text: string): unknown[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

/** Load a harness scenario recorded as newline-delimited JSON events. */
export async function loadHarnessScenario(name: string): Promise<unknown[]> {
  const file = fixturePath("harness-scenarios", name, "events.jsonl");
  const text = await readFile(file, "utf-8");
  return parseEventsJsonl(text);
}

export function loadHarnessScenarioSync(name: string): unknown[] {
  const file = fixturePath("harness-scenarios", name, "events.jsonl");
  return parseEventsJsonl(readFileSync(file, "utf-8"));
}
