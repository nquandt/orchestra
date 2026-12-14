import { expect, test } from "bun:test";
import { pullRequestLinks } from "../src/submission.tsx";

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
