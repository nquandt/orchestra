#!/usr/bin/env bun

import { createCLI } from "@bunli/core";
import task from "./commands/task.ts";
import job from "./commands/job.ts";
import project from "./commands/project.ts";
import repo from "./commands/repo.ts";
import session from "./commands/session.ts";
import git from "./commands/git.ts";
import whoami from "./commands/whoami.ts";
import login from "./commands/login.ts";
import logout from "./commands/logout.ts";
import agent from "./commands/agent.ts";
import pipeline from "./commands/pipeline.ts";
import team from "./commands/team.ts";
import audit from "./commands/audit.ts";
import { applyAgentArgvDefaults } from "./lib/agent-argv.ts";
import { assertKnownFlags } from "./lib/strict-args.ts";

import commit from "./commands/commit.ts";
import cmd from "./commands/cmd.ts";
import config from "./commands/config.ts";
import logs from "./commands/logs.ts";

const commandTree = [task, job, project, repo, session, team, audit, git, commit, cmd, config, logs, whoami, login, logout, agent, pipeline];

// `orca agent --prompt` → `orca agent run --prompt` (backward compat).
applyAgentArgvDefaults();

// bunli silently drops any --flag it doesn't recognize for the resolved
// command instead of erroring, so a typo'd/invented flag looks like it
// succeeded while having no effect. Fail loudly before dispatch instead.
assertKnownFlags(commandTree, process.argv.slice(2));

const cli = await createCLI({
  name: "orca",
  version: "0.1.0",
  description: "Orchestra CLI — agent-facing command interface for task management, git, and dogfooding",
  tui: {
    renderer: {
      bufferMode: "alternate",
    },
  },
});

cli.command(task);
cli.command(job);
cli.command(project);
cli.command(repo);
cli.command(session);
cli.command(team);
cli.command(audit);
cli.command(git);
cli.command(commit);
cli.command(cmd);
cli.command(config);
cli.command(logs);
cli.command(whoami);
cli.command(login);
cli.command(logout);
cli.command(agent);
cli.command(pipeline);

await cli.run();
