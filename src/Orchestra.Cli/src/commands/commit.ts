import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import {
  applyOrchestraPrefix,
  ensureGitRepoOrThrow,
  execGit,
  hasGitChanges,
  runGitCommit,
  stageAllChanges,
} from "../lib/git-commit.ts";
import { baseOptions } from "../lib/options.ts";
import { getConfig } from "../lib/config.ts";
import { print, error, success } from "../lib/output.ts";

const commit = defineCommand({
  name: "commit",
  description: "Stage and commit local changes with a manual message ([orchestra] prefix applied)",
  options: {
    cwd: option(z.string().optional(), { description: "Working directory (default: current directory)" }),
    message: option(z.string().min(1), { description: "Commit message (appears after the [orchestra] prefix)" }),
    all: option(z.boolean().default(true), { description: "Stage all changes (git add -A)" }),
    force: option(z.boolean().default(false), { description: "Pass --no-verify to git commit" }),
    ...baseOptions,
  },
  handler: async ({ flags }) => {
    try {
      ensureGitRepoOrThrow(flags.cwd);

      if (!hasGitChanges(flags.cwd)) {
        success("No changes to commit");
        return;
      }

      if (flags.all) stageAllChanges(flags.cwd);
      else execGit("git add .", flags.cwd);

      const cfg = getConfig(flags);
      const prefix = cfg.taskId ? `[orchestra:${cfg.taskId}]` : "[orchestra]";
      const finalMessage = applyOrchestraPrefix(prefix, flags.message);
      const sha = runGitCommit(finalMessage, { cwd: flags.cwd, force: flags.force });

      success("Committed");
      print({ sha }, { format: "json" });
    } catch (e) {
      error((e as Error).message);
    }
  },
});

export default commit;
