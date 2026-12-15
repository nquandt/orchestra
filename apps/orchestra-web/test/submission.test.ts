import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SessionPullRequest, WorkSubmission } from "@orchestra/orchestra-contract";
import { PullRequestList, pullRequestHref, pullRequestLinks, SubmissionLinks } from "../src/submission.tsx";

test("a GitHub repository links to the pull requests from branches with the prefix", () => {
  expect(pullRequestLinks({ prefix: "orchestra/wi_1/", repositories: ["acme/api"] })).toEqual([
    { repo: "acme/api", url: "https://github.com/acme/api/pulls?q=is%3Apr%20head%3Aorchestra%2Fwi_1%2F", filtered: true },
  ]);
});

test("an Azure DevOps repository links to its pull request list, with no filter", () => {
  expect(pullRequestLinks({ prefix: "orchestra/wi_1/", repositories: ["dev.azure.com/acme/My Project/api"] })).toEqual([
    { repo: "dev.azure.com/acme/My Project/api", url: "https://dev.azure.com/acme/My%20Project/_git/api/pullrequests", filtered: false },
  ]);
});

test("another host has no link", () => {
  expect(pullRequestLinks({ prefix: "orchestra/wi_1/", repositories: ["gitlab.example.com/group/name"] })).toEqual([
    { repo: "gitlab.example.com/group/name", url: null, filtered: false },
  ]);
});

const submission = (overrides: Partial<WorkSubmission> = {}): WorkSubmission => ({
  kind: "report", ref: "ses_1", submittedAt: "2026-12-14T10:00:00.000Z",
  branch: { prefix: "orchestra/wi_1/", repositories: ["acme/api"] }, pullRequests: [], ...overrides,
});
const opened: SessionPullRequest = {
  url: "https://github.com/acme/api/pull/7", repository: "acme/api", number: 7, head: "orchestra/wi_1/fix", base: "main", draft: true,
};
const render = (value: WorkSubmission, compact = false) =>
  renderToStaticMarkup(createElement(SubmissionLinks, { submission: value, sandLink: null, compact }));

test("only an https address with no user name or password becomes a link", () => {
  expect(pullRequestHref("https://github.com/acme/api/pull/7")).toBe("https://github.com/acme/api/pull/7");
  for (const value of ["http://github.com/acme/api/pull/7", "javascript:alert(1)", "https://a:b@github.com/x", "pull/7"]) {
    expect(pullRequestHref(value)).toBeNull();
  }
});

test("a known pull request shows as a link, and the branch search does not show", () => {
  for (const compact of [false, true]) {
    const html = render(submission({ pullRequests: [opened] }), compact);
    expect(html).toContain('href="https://github.com/acme/api/pull/7"');
    expect(html).toContain("Pull request acme/api #7 (draft)");
    expect(html).not.toContain("pulls?q=");
  }
  expect(render(submission({ pullRequests: [opened] }))).toContain("<code>orchestra/wi_1/fix</code> into <code>main</code>");
});

test("with no known pull request, the branch search is the fallback", () => {
  const html = render(submission());
  expect(html).toContain("https://github.com/acme/api/pulls?q=is%3Apr%20head%3Aorchestra%2Fwi_1%2F");
  expect(html).toContain("The session can push only to branches that start with");
  // A submission of an older Orchestra has no pullRequests field.
  const { pullRequests: _none, ...old } = submission();
  expect(render(old as WorkSubmission, true)).toContain("pulls?q=");
});

test("an address that is not https shows as text, not as a link", () => {
  const html = renderToStaticMarkup(createElement(PullRequestList, { pullRequests: [{ ...opened, url: "javascript:alert(1)", draft: null }] }));
  expect(html).toContain("Pull request acme/api #7");
  expect(html).not.toContain("<a");
  expect(html).not.toContain("javascript:");
});

test("work done outside Orchestra names the person who recorded it and links its pull requests, with no Sand session", () => {
  const recorded = submission({
    kind: "external", ref: "alice", branch: null,
    pullRequests: [{ url: "https://github.com/acme/api/pull/9", repository: "acme/api", number: 9, head: null, base: null, draft: null }],
  });
  const html = renderToStaticMarkup(createElement(SubmissionLinks, { submission: recorded, sandLink: "https://sand.example/s/alice" }));
  expect(html).toContain('Done outside Orchestra, recorded by <span class="text-foreground" title="alice">alice</span>.');
  expect(html).toContain('href="https://github.com/acme/api/pull/9"');
  expect(html).not.toContain("Sand session");
  expect(html).not.toContain("sand.example");
  expect(render(recorded, true)).toContain('href="https://github.com/acme/api/pull/9"');
  // The compact form (the peek) also names the person.
  expect(render(recorded, true)).toContain("Done outside Orchestra");
});

test("a recorded item names the person in words, and keeps a long user id out of the text", () => {
  const recorded = submission({ kind: "external", ref: "8a25318e-f742-4c1d-9a51-0123456789ab", branch: null, pullRequests: [] });
  const short = renderToStaticMarkup(createElement(SubmissionLinks, { submission: recorded, sandLink: null }));
  expect(short).toContain('title="8a25318e-f742-4c1d-9a51-0123456789ab">8a25318e…</span>');
  const named = renderToStaticMarkup(createElement(SubmissionLinks, { submission: recorded, sandLink: null, recorder: { text: "you", full: recorded.ref } }));
  expect(named).toContain(">you</span>");
});
