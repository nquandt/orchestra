export interface PathTriggerConfig {
  include?: string[];
  exclude?: string[];
  variants?: Array<{
    paths: string[];
    use: string;
  }>;
}

function escapeRegex(value: string): string {
  return value.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function globToRegex(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, "/");
  let regex = "^";
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]!;
    const next = normalized[i + 1];
    if (ch === "*" && next === "*") {
      regex += ".*";
      i++;
      continue;
    }
    if (ch === "*") {
      regex += "[^/]*";
      continue;
    }
    if (ch === "?") {
      regex += "[^/]";
      continue;
    }
    regex += escapeRegex(ch);
  }
  regex += "$";
  return new RegExp(regex);
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

export function pathMatches(pattern: string, path: string): boolean {
  const normalized = normalizePath(path);
  const regex = globToRegex(normalizePath(pattern));
  return regex.test(normalized);
}

export function pathsMatchAny(patterns: string[], paths: string[]): boolean {
  if (patterns.length === 0) return false;
  return paths.some((path) => patterns.some((pattern) => pathMatches(pattern, path)));
}

export function resolveWorkflowForPaths(
  defaultWorkflow: string,
  config: PathTriggerConfig | undefined,
  changedPaths: string[],
): { workflow: string; skipped: boolean; reason?: string } {
  if (changedPaths.length === 0) {
    return { workflow: defaultWorkflow, skipped: true, reason: "no changed paths" };
  }

  const include = config?.include ?? ["**/*"];
  const exclude = config?.exclude ?? [];
  const included = changedPaths.filter(
    (path) => pathsMatchAny(include, [path]) && !pathsMatchAny(exclude, [path]),
  );

  if (included.length === 0) {
    return {
      workflow: defaultWorkflow,
      skipped: true,
      reason: "changed paths match only excluded patterns",
    };
  }

  for (const variant of config?.variants ?? []) {
    if (pathsMatchAny(variant.paths, included)) {
      return { workflow: variant.use, skipped: false };
    }
  }

  return { workflow: defaultWorkflow, skipped: false };
}
