// The image installs only the dependencies of orchestra-control (`bun install --production --filter`), so every
// package that its source imports must be in its own `dependencies` (or `optionalDependencies`, which that install
// also gets: @number0/iroh for the platform status), not only in the root manifest.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : [],
  );
}

function packageName(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
}

test("each package that src imports is a dependency of orchestra-control", () => {
  const imported = new Set<string>();
  for (const file of files(join(root, "src"))) {
    const text = readFileSync(file, "utf8");
    const statements = /^\s*(?:import|export)\b[^;"]*?\bfrom\s*"([^"]+)"|^\s*import\s*"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/gm;
    for (const match of text.matchAll(statements)) {
      const specifier = (match[1] ?? match[2] ?? match[3])!;
      if (specifier.startsWith(".") || specifier.startsWith("node:") || specifier === "bun" || specifier.startsWith("bun:")) continue;
      imported.add(packageName(specifier));
    }
  }
  expect(imported.has("zod")).toBe(true);
  const missing = [...imported].filter((name) => !manifest.dependencies?.[name] && !manifest.optionalDependencies?.[name]).sort();
  expect(missing.join(",")).toBe("");
});
