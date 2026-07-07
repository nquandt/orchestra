import { request } from "./api.ts";
import { print } from "./output.ts";
import type { Config } from "../types.ts";

const JOB_LIST_COLUMNS = ["id", "status", "gitCommitSha", "prUrl", "model", "createdAt"] as const;
const JOB_LIST_HEADERS = { createdAt: "CREATED", gitCommitSha: "COMMIT", prUrl: "PR" };

export type ListJobsDeps = {
  request?: typeof request;
  print?: typeof print;
};

/** `orca job list` — fetch jobs and print the standard table. */
export async function listJobs(
  cfg: Pick<Config, "apiUrl" | "token">,
  deps: ListJobsDeps = {},
): Promise<void> {
  const doRequest = deps.request ?? request;
  const doPrint = deps.print ?? print;
  const result = await doRequest(cfg.apiUrl, "/api/jobs", { token: cfg.token });
  doPrint(result, {
    columns: [...JOB_LIST_COLUMNS],
    headers: JOB_LIST_HEADERS,
  });
}
