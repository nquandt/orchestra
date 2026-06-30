import { defineConfig } from "@bunli/core";

export default defineConfig({
  name: "orca",
  version: "0.1.0",
  description: "Orchestra CLI — agent-facing command interface for task management, git, and dogfooding",

  build: {
    entry: "./src/index.ts",
    outdir: "./dist",
    targets: ["native"],
    minify: true,
    sourcemap: true,
  },
});
