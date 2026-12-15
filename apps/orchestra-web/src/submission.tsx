import type { SessionPullRequest, WorkSubmission, WorkSubmissionBranch } from "@orchestra/orchestra-contract";
import { personLabel } from "./project-tabs.tsx";

/**
 * The pull requests of a submission.
 *
 * Sand (the release after 0.35.0) reports each pull request that the session opened: Orchestra shows a link to each
 * (`submission.pullRequests`). Only an `https:` address with no user name or password becomes a link
 * (`pullRequestHref`).
 *
 * The fallback, when no pull request is known (Sand 0.35.0 and older, or a pull request that the session did not open
 * through the Sand relay): the branch rule of the session (`branch.prefix`) and, for each repository, a link to the
 * pull requests from branches with that prefix.
 * - GitHub (`owner/name`): the pull request search `head:<prefix>`. GitHub finds the branches that start with the prefix.
 * - Azure DevOps (`dev.azure.com/<org>/<project>/<repo>`): the pull request list of the repository. It has no branch
 *   filter in the URL; find the branch that starts with the prefix in the list.
 * - Other hosts: no link.
 */
export interface PullRequestLink {
  repo: string;
  url: string | null;
  /** True: the URL shows only the pull requests from branches with the prefix. */
  filtered: boolean;
}

export function pullRequestLinks(branch: WorkSubmissionBranch): PullRequestLink[] {
  return branch.repositories.map((repo) => {
    const parts = repo.split("/");
    if (parts.length === 2 && !parts[0]!.includes(".")) {
      const query = encodeURIComponent(`is:pr head:${branch.prefix}`);
      return { repo, url: `https://github.com/${parts.map(encodeURIComponent).join("/")}/pulls?q=${query}`, filtered: true };
    }
    if (parts.length === 4 && parts[0] === "dev.azure.com") {
      const [, organization, project, name] = parts.map(encodeURIComponent);
      return { repo, url: `https://dev.azure.com/${organization}/${project}/_git/${name}/pullrequests`, filtered: false };
    }
    return { repo, url: null, filtered: false };
  });
}

/** The address of a pull request as a link, or null: only `https:`, with a host, and no user name or password. */
export function pullRequestHref(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** The words of one pull request, for example "acme/api #7 (draft)". */
export function pullRequestText(pullRequest: SessionPullRequest): string {
  return `${pullRequest.repository} #${pullRequest.number}${pullRequest.draft ? " (draft)" : ""}`;
}

const link = "underline underline-offset-2";

/** The pull requests that a session opened, as links. `detail`: also the branches (`head` into `base`). */
export function PullRequestList({ pullRequests, detail = false }: { pullRequests: readonly SessionPullRequest[]; detail?: boolean }) {
  return (
    <ul className="flex flex-col gap-0.5">
      {pullRequests.map((pullRequest) => {
        const href = pullRequestHref(pullRequest.url);
        const text = `Pull request ${pullRequestText(pullRequest)}`;
        return <li key={`${pullRequest.repository}#${pullRequest.number}`} className="break-all">
          {href ? <a className={link} href={href} target="_blank" rel="noreferrer">{text}</a> : <span>{text}</span>}
          {detail && pullRequest.head && <> from <code>{pullRequest.head}</code>{pullRequest.base && <> into <code>{pullRequest.base}</code></>}</>}
        </li>;
      })}
    </ul>
  );
}

/**
 * The submission of a work item: the Sand session, and its pull requests or else the links of its branch rule. A
 * submission of kind `external` (work done outside Orchestra) names the person who recorded it, with no Sand link.
 */
export function SubmissionLinks({ submission, sandLink, recorder, compact = false }: {
  submission: WorkSubmission;
  sandLink: string | null;
  /** The person who recorded an `external` submission, in words (`personLabel`); `full` is the user ID. */
  recorder?: { text: string; full: string };
  compact?: boolean;
}) {
  const pullRequests = submission.pullRequests ?? [];
  const fallback = pullRequests.length === 0 && submission.branch ? submission.branch : null;
  const links = fallback ? pullRequestLinks(fallback) : [];
  const who = recorder ?? personLabel(submission.ref, []);
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      {submission.kind === "external"
        ? <p>Done outside Orchestra, recorded by <span className="text-foreground" title={who.full}>{who.text}</span>.</p>
        : (!compact || (pullRequests.length === 0 && !fallback)) && <p className="break-all">
          Submitted by the Sand session{" "}
          {sandLink ? <a className={link} href={sandLink} target="_blank" rel="noreferrer"><code>{submission.ref}</code></a> : <code>{submission.ref}</code>}.
        </p>}
      {pullRequests.length > 0 && <PullRequestList pullRequests={pullRequests} detail={!compact} />}
      {fallback && <>
        {!compact && <p>The session can push only to branches that start with <code>{fallback.prefix}</code>.</p>}
        <ul className="flex flex-col gap-0.5">
          {links.map((entry) => <li key={entry.repo}>
            {entry.url
              ? <a className={link} href={entry.url} target="_blank" rel="noreferrer">
                {entry.filtered ? "Pull requests" : "All pull requests"} in {entry.repo}
              </a>
              : <span>{entry.repo}: find the branch in the repository.</span>}
          </li>)}
        </ul>
      </>}
    </div>
  );
}
