import { defineGroup } from "@bunli/core";
import run from "./agent-run.ts";
import login from "./agent-login.ts";
import tui from "./agent-tui.tsx";
import identity from "./identity.ts";

export default defineGroup({
  name: "agent",
  description: "Run the local coding agent (Foundry-backed)",
  commands: [tui, run, login, identity],
});
