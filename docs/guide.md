# Guide: from a deploy to the first dispatched work item

This guide is for an operator who deploys Orchestra and for the first person who uses it. The details are in
[architecture.md](architecture.md); this guide gives the order of the steps.

## 1. Before you start

You need:

- A Sand deployment, version 0.32.0 or later (README, "Compatibility"), and its Sand API app registration (the
  application role `Sand.Service` and a delegated scope, for example `sand.use`).
- An Entra app registration for Orchestra (the `Orchestra` API registration, with a delegated scope, for example
  `user_impersonation`). The deploy uses it and never makes one.
- Owner on the resource group of Orchestra, the Azure CLI (signed in), and Bun.
- The Entra object ID of each person who can sign in (`allowedUsers`).

## 2. Deploy Orchestra

1. Write a profile outside the repository (architecture.md, "Deploy", has all the fields). For the Sand connection,
   give `sand.url`, `sand.scope` (`api://<Sand API client ID>/.default`) and `sand.userScope`
   (`api://<Sand API client ID>/sand.use`). Without `sand`, Orchestra runs, but it cannot start sessions. Without
   `store`, the data is a SQLite file that Litestream keeps in Blob Storage; with `store.url` (and the token in the
   environment variable `ORCHESTRA_DB_TOKEN`), it is a sqliteless database ("The two stores", below).
2. Do a dry run. It prints the plan and calls nothing:

   ```sh
   bun scripts/deploy-orchestra.ts --config <profile.json> --dry-run
   ```

3. Deploy a release tag (the image is in GHCR):

   ```sh
   bun scripts/deploy-orchestra.ts --config <profile.json> --image-tag v<version>
   ```

4. The deploy prints Entra commands for Sand (the role `Sand.Service` for the identity `<prefix>-id`, the delegated
   Sand scope for the Orchestra web app, and admin consent). It does not run them. Run them, or give them to a tenant
   administrator.

### The two stores

Orchestra keeps its data in SQLite, in one of two stores:

- **A local file (the default, and what the deploy uses without `store`).** `ORCHESTRA_DB` is the path of the file (without it, a memory
  database for local tests). With `ORCHESTRA_REPLICA_ACCOUNT`, the handoff library keeps a copy of the file in Blob
  Storage with Litestream and lets one revision write at a time (architecture.md, "Deploy").
- **sqliteless** ([nquandt/sqliteless](https://github.com/nquandt/sqliteless)), a SQLite server that Orchestra reaches
  over Hrana (`@libsql/client`). Set `ORCHESTRA_DB_URL` to the database URL, for example `https://<host>/app/`, and
  `ORCHESTRA_DB_TOKEN` to its bearer token. A production service needs the token; an open local server
  (`SQLITELESS_OPEN=true`) does not. Do not set `ORCHESTRA_DB` or `ORCHESTRA_REPLICA_ACCOUNT` with it: the service
  does not start. When sqliteless is not there for a moment (a reset connection, a 502 or 503 of its gateway), a
  request answers 503 with `Retry-After`. The deploy uses it when the profile has
  `"store": { "url": "https://<host>/<db>/" }`; it reads the token from the environment variable `ORCHESTRA_DB_TOKEN`
  (never from the profile) and gives it to the app as a secret (architecture.md, "Deploy"). To move a deployment from
  the file to sqliteless, see CHANGELOG.md, "Unreleased".

The tests use a memory database. To run them on sqliteless, start it with Azurite as in the `compose.yaml` of the
sqliteless repository, then run `ORCHESTRA_TEST_SQLITELESS_URL=http://localhost:7775/app/ bun test`
(`ORCHESTRA_TEST_SQLITELESS_TOKEN` for a server with a token). The tests drop every table of that database first.

## 3. Connect Sand to Orchestra

In the Sand deploy profile (see the Sand repository, `docs/service-callers.md`):

1. Add the client ID of the managed identity `<prefix>-id` to `services`, with mode `app`.
2. Add the Orchestra web client ID to `personClients`.
3. Add the Orchestra web origin to `webOrigins`.
4. Deploy Sand again.

Optional, for the agent tools (the lead delegates, agents add comments and work items): add the app role
`Orchestra.SandRelay` to the Orchestra API registration and assign it to Sand's managed identity. Give
`sand.relayAudience` and `sand.relayCaller` in the Orchestra profile and deploy again. Then add the relay of Orchestra
(`<Orchestra URL>/sand-relay/mcp`) to the Orchestra entry in Sand's `services` (architecture.md, "Agent tools").

## 4. Check the deploy

- `GET <Orchestra URL>/healthz` answers 200. Its body is `{ ok, db, version }`. `db` is `ok` when the database
  answers, or `error` when it does not (with status 503). `version` is the deployed version.
- `GET <Orchestra URL>/v1/version` gives the version and `requires.sand.version`. Make sure that your Sand version
  agrees.
- With a replicated store, the container log has the line `handoff: this instance is the writer, epoch <n>`
  when the store is ready for writes. At a stop of the container, the log of the old copy ends with
  `handoff: released the lease`.
- Open `<Orchestra URL>/app/` and sign in.

## 5. First person: one-time set-up

1. Grant Orchestra in Sand: in the Sand web app, open **Settings → Services** and grant Orchestra (or run
   `sand services grant orchestra`). Without the grant, a session is held with **Grant needed**.
2. Sign in to Git in Sand (a Git login for GitHub or Azure DevOps). Orchestra uses your Sand Git login to check
   repositories, and the session uses it to clone and push.

## 6. Make a project and dispatch a work item

1. Open **Projects** and make a project.
2. In the project, open **Settings**. Add a repository (owner only). Sand checks it with your Git login. A refusal
   (no Git login, a repository that you cannot reach) shows the reason and adds nothing.
3. Open **Work** and add a work item. The new item is **Proposed**.
4. Open the item and select **Edit**. Write the description: it is the brief of the session. Save.
5. Select **Promote** on the item page (or on the **Work** board). The item is **Ready**.
6. Open the item and select **Start session**. Orchestra makes a Sand session for you. The session can push only to
   branches that start with `orchestra/<work item id>/`, and only to the repositories of the project. It can open only a
   draft pull request, but it cannot merge it.
7. Follow the session on the item page (**Session** and **Session timeline**). If the agent asks a question, the item
   page shows **Waiting for your answer**, and **Needs you** on the home page shows a card for the person who started
   the session. Select **Answer in Sand** and answer it in Sand. (Sand 0.33.0 or later. With an older Sand, look at the
   session in Sand.)
8. When the agent is done, the item moves to **In review**. The item page and the card on the **Work** board show the
   Sand session and a link to each pull request that the session opened (Sand: the release after 0.35.0). When Orchestra
   knows no pull request (an older Sand, or a pull request that the agent did not open through Sand), they show a
   **Pull requests** link for each repository. On GitHub, this link shows the pull requests from branches that start
   with `orchestra/<work item id>/`. On Azure DevOps, it shows all the pull requests of the repository: find the branch
   with that prefix. Review the pull request. Then select **Done (on production)** when the change is on production, or
   **Return** to send the item back to **Ready**.

## 7. When a session stops

- **Needs you** on the home page lists held sessions and items that wait for a person.
- **Grant needed**: grant Orchestra in Sand (step 5), then open the item and select **Resume session**.
- **Time limit reached** or **Turn limit reached**: Sand ended the session at its limit (12 hours for a session of
  Orchestra). The work is not complete. Make the task smaller, or split it into more items, then select
  **Resume session**.
- **Session needs attention**: the item page shows the result. `sand_<code>` is a refusal from Sand, for example
  `sand_not_allowed` (a repository outside the list of the Sand deployment). Fix the cause, then select
  **Resume session**, or **Cancel session**.
- A failure that Sand can retry (for example a lost sandbox) waits and tries again, up to the retry limit in the project
  **Settings**.

## 8. Plan work with a lead

A lead is an agent that plans the work of a project with you and gives tasks to child sessions. Each person has one
lead in each project.

1. In the project, open **Lead**. Write a goal (and a title if you want one) and select **Start**. Orchestra makes a
   lead thread: a Sand session for the lead and a work item for the thread. The thread page opens.
2. Talk to the lead in the conversation on the thread page. Only you can write in your thread; other members of the
   project can read it.
3. With the agent tools (step 3, optional), the lead gives a task to a child session (**Children**). If **Automatically
   start children** in **Your lead settings** is off, or if the limits are full, the child waits: select **Approve** or
   **Reject**. Select **Stop** to stop a running child. Each child has its own work item and pushes its own branch.
   Without the agent tools, the lead gives you the briefs, and you add them as work items.
4. Select **Stop thread** when the work of the thread is complete. This stops the lead and its children.

The **Leads** tab lists the lead threads of all the members of the project.
