import type { WorkSubmission, WorkSubmissionBranch } from "@orchestra/orchestra-contract";

/**
 * The pull requests of a submission. Sand does not report the branch or the pull request of a session, thus Orchestra
 * shows the branch rule of the session (`branch.prefix`) and, for each repository, a link to the pull requests from
 * branches with that prefix.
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

const link = "underline underline-offset-2";

/** The submission of a work item: the Sand session and the pull requests of its branch rule. */
export function SubmissionLinks({ submission, sandLink, compact = false }: {
  submission: WorkSubmission;
  sandLink: string | null;
  compact?: boolean;
}) {
  const links = submission.branch ? pullRequestLinks(submission.branch) : [];
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      {(!compact || !submission.branch) && <p className="break-all">
        Submitted by the Sand session{" "}
        {sandLink ? <a className={link} href={sandLink} target="_blank" rel="noreferrer"><code>{submission.ref}</code></a> : <code>{submission.ref}</code>}.
      </p>}
      {submission.branch && <>
        {!compact && <p>The session can push only to branches that start with <code>{submission.branch.prefix}</code>.</p>}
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
