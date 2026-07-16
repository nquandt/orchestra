import { defineCommand, defineGroup } from "@bunli/core";
import { request } from "../lib/api.ts";
import { print } from "../lib/output.ts";
import { baseOptions, resolveConfig } from "../lib/options.ts";

const list = defineCommand({
  name: "list",
  description: "List registered git repositories",
  options: { ...baseOptions },
  handler: async ({ flags }) => {
    const cfg = await resolveConfig(flags);
    const result = await request(cfg.apiUrl, "/api/repos", { token: cfg.token });
    print(result, {
      columns: ["id", "name", "url", "provider", "defaultBranch"],
      headers: {
        id: "ID",
        url: "URL",
        defaultBranch: "BRANCH",
      },
    });
  },
});

export default defineGroup({
  name: "repo",
  description: "Manage registered git repositories",
  commands: [list],
});
