import { defineCommand, option } from "@bunli/core";
import { z } from "zod";
import { baseOptions, requirePositional, resolveConfig } from "../lib/options.ts";
import { dispatchOrcaCommandText } from "../lib/orca-commands.ts";
import { error } from "../lib/output.ts";

const cmd = defineCommand({
  name: "cmd",
  description: 'Run a slash-style Orchestra command, e.g. orca cmd "/job list"',
  options: { ...baseOptions },
  handler: async ({ flags, positional }) => {
    const text = requirePositional(positional, 0, "command");
    try {
      const cfg = await resolveConfig(flags);
      await dispatchOrcaCommandText(text, cfg);
    } catch (e) {
      error((e as Error).message);
    }
  },
});

export default cmd;
