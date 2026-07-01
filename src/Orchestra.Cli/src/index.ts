#!/usr/bin/env bun

import { createCLI } from "@bunli/core";
import task from "./commands/task.ts";
import job from "./commands/job.ts";
import git from "./commands/git.ts";
import whoami from "./commands/whoami.ts";
import login from "./commands/login.ts";
import logout from "./commands/logout.ts";
import agent from "./commands/agent.ts";

const cli = await createCLI({
  name: "orca",
  version: "0.1.0",
  description: "Orchestra CLI — agent-facing command interface for task management, git, and dogfooding",
});

cli.command(task);
cli.command(job);
cli.command(git);
cli.command(whoami);
cli.command(login);
cli.command(logout);
cli.command(agent);

await cli.run();
