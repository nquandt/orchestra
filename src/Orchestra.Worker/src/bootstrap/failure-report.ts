/**
 * Turns a bootstrap failure into the text the job row shows a human.
 */

import { redactSecrets } from "../logging.js";
import { recentBootErrors } from "./log.js";

/** Longest failure report we will send — this lands in a job row, not a log reader. */
const MAX_FAILURE_DETAIL_CHARS = 1500;

/**
 * The thrown summary plus the `bootErr` reasons that led to it, which is where the cause
 * actually lives. "repository preparation failed — cannot run agent without git" names
 * the step; the lines beneath it name the branch git could not find. Without them the
 * report says only that something about git went wrong, and the sandbox holding the rest
 * is deleted seconds later — recovering one such cause meant catching a live sandbox
 * inside the ~45s before deletion.
 *
 * Redacted unconditionally: git writes the remote it failed against into its own stderr,
 * and that remote carries a PAT in the URL. Those lines were previously confined to a
 * short-lived sandbox; sending them to a database row that outlives the job would
 * otherwise turn a diagnostic into a credential leak.
 */
export function describeBootstrapFailure(summary: string): string {
  const detail = recentBootErrors().filter((line) => line !== summary);
  const full = detail.length > 0 ? `${summary}\n${detail.join("\n")}` : summary;
  const redacted = redactSecrets(full);
  return redacted.length > MAX_FAILURE_DETAIL_CHARS
    ? `${redacted.slice(0, MAX_FAILURE_DETAIL_CHARS)}…`
    : redacted;
}
