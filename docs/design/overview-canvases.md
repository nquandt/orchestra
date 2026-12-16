# Overview canvases: a page that each person builds

Status: proposed, 2026-12-16. Replaces the fixed panel list of the Overview in the agreed screens of 2026-12-15
(platform repository, `docs/design/orchestra-screens/2026-12-15/README.md`, "The configurable overview").

## The goal

The Overview of a project shows what one person needs to know. A developer, a QA engineer and a product manager need
different things. So the Overview is not one fixed page: it is a **canvas**, a small program that a person writes (or
that the project lead writes with the person). A canvas reads Orchestra data, keeps its own state, and can do a small
set of actions: for example a week-over-week burn-down chart, the count of work items that agents finished last week,
one button that sends a saved prompt to the lead, or buttons that open a side panel.

We build it for the Overview first. The host does not depend on the Overview, so another page can hold a canvas later.

## What a canvas is

A canvas is one document: markup, an optional script, and metadata.

```json
{
  "kind": "orchestra.canvas",
  "version": 1,
  "name": "QA morning",
  "markup": "<section>...</section>",
  "script": "export default { state() { ... }, queries: { ... }, actions: { ... } }",
  "needs": ["workItems", "threads", "metrics.completedByAgent"]
}
```

- **Markup:** HTML with holes and simple control tags: `{{path}}` for a value, `<for each="items" as="item">`,
  `<if test="...">`, `on:click="actionName"`. A canvas can also use the built-in components: `<o-chart>`,
  `<o-stat>`, `<o-list>`, `<o-work-item>`, `<o-thread>`, `<o-ask-lead prompt="...">`, `<o-button>`. The built-in
  components have the Orchestra look and handle the theme and the keyboard. An author can use plain HTML, CSS, SVG and
  `<canvas>` too.
- **Script (optional):** a JavaScript module with reactive `state`, named `queries` (data requests with parameters
  from the state), computed values, and `actions`. A change of state runs the queries again and renders again.
- **needs:** the data sets that the canvas reads. The person sees this list before a canvas from someone else runs.

Recommendation: markup plus a small reactive script, in the style of Vue or Alpine.js, not React with a build step. The
lead can write it in one pass, a person can read it, and it runs with no compile step. A GPU canvas renderer is not
needed: SVG and `<canvas>` in the frame are enough for charts. We can add a renderer later behind the same document.

## How a canvas runs

A canvas runs in a sandboxed `<iframe>` in the Overview page:

- `sandbox="allow-scripts"`, without `allow-same-origin`: the frame cannot read the Orchestra cookies, storage or
  tokens.
- A CSP with `connect-src 'none'`, `img-src data: blob:` and no remote script: the frame cannot call the network.
- The frame gets data only through a message bridge to the host. The host runs each query with the rights of the person
  who looks at the page, never with the rights of the author.
- The host stops a frame that uses too much CPU time or memory, and shows "This canvas stopped".

### The bridge

| Call | What it does |
|---|---|
| `query(name, params)` | Runs a named, read-only query. Returns JSON. The host caches it (TanStack Query) and pushes new data when it changes. |
| `askLead(prompt, { panel })` | Opens a thread with the project lead with the prompt, in a side panel or as a new thread. |
| `openPanel(name, props)` | Opens a side panel or a modal that the canvas defines in its own markup, in the host frame style. |
| `navigate(target)` | Opens an Orchestra page: a work item, a thread, the board with a filter. |
| `createWorkItem(fields)` | Opens the New work item dialog with the fields filled in. The person clicks Create. |
| `state.save(key, value)` | Keeps a small value for this person and this canvas (for example the last filter). |

A canvas cannot write data directly. Each write goes through a dialog that the person confirms.

### The first queries

`workItems(filter)`, `workItemHistory(filter, range)` (state changes over time, for burn-down charts), `threads(filter)`,
`agentRuns(filter, range)`, `pullRequests(filter)`, `inbox()`, `repoHealth()`, `memoryNotes()`, and metrics:
`metrics.completedByAgent(range)`, `metrics.completedByPerson(range)`, `metrics.cycleTime(range)`. Each query is a
server endpoint with a schema; the list grows when a person needs more.

## Who has which canvas

- **Built-in:** Orchestra has one default canvas, the Overview of the agreed screens (ask the lead, my threads, work in
  flight, repo health).
- **Project templates:** a project owner can publish canvases to the project, for example "Developer", "QA" and
  "Product". Each member can pick one.
- **Personal:** each person can keep up to **three** canvases for each project. A tab row on the Overview switches
  between them. The person sets one as the default.
- The page shows the first of: the personal default for this project, the template that the person picked, the
  project default, the built-in canvas.

## Sharing

A canvas is one JSON document. A person can copy it, export it to a file (`.canvas.json`) and import it. A project
owner can publish a personal canvas as a project template. A canvas from another person shows its `needs` list and
"This canvas runs code from <name>" before its first run.

## Making a canvas with the lead

The Overview has "Edit with the lead". The person writes what they want: "show the work items that agents finished
each week for the last 6 weeks, and a button that asks you what blocks the release". The lead knows the canvas
format, the components and the queries (a tool gives it the schema). The lead writes a new version of the document.
The page shows the new version in preview, next to the current one. The person accepts or rejects it. Each accepted
version is kept, so the person can go back.

The person can also open the code view and edit the markup and the script by hand.

As built (part 5): "Ask the lead" is an aside of the code view of a personal canvas. A request starts a quick thread
with the person's lead (or continues the open one for that canvas); its first prompt has the canvas reference (the
format, the markup rules, the helpers, the script API, each query with its parameters and fields, the components) and
the current draft, so no tool is needed to read the schema. The lead returns a whole document with the tool
`canvas_propose`; the service checks it as a save and keeps it as a proposal for that person and canvas, not as a
version. The page shows the diff against the draft and, after "Run the preview", the preview in the same sandbox.
Accept makes it the draft and Save makes the version, so every accepted change is a version that the person can go
back to. The lead cannot save, publish or change a canvas. See `docs/architecture.md`, "Overview canvases".

## Parts of the build

1. The canvas document, its schema and the storage (personal, template, default; versions). Server and API.
2. The host: the sandboxed frame, the bridge, the markup renderer and the reactive script runner, the built-in
   components. The built-in default canvas uses the same host, so the default Overview proves it.
3. The first queries and metrics, with their schemas.
4. The Overview page: the tab row of up to three canvases, pick a template, import and export, the code view.
5. Edit with the lead: the lead tool that returns a canvas document, the preview, accept and reject. Built.

## Open questions

- The size limits of a document and of the state store.
- Whether a canvas can refresh on a timer, or only when data changes.
- Whether the three-canvas limit applies to each project or to each person.
