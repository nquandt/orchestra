import { defineGroup } from "@bunli/core";
import run from "./agent-run.ts";
import login from "./agent-login.ts";

export default defineGroup({
  name: "agent",
  description: "Run the local coding agent (Foundry-backed)",
  commands: [run, login],
});
