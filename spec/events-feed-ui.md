# Events Tab — Global Activity Feed

## Vision

A live, searchable log of every event that flows through Orchestra. Like a terminal 
tail -f for the entire platform. Every job start, agent turn, tool call, task 
transition, sandbox lifecycle event — all in one place, in real time.

## What It Shows

Every entry in the `JobEvents` table, plus system events (job created, sandbox 
provisioned, etc.) that we emit as synthetic events.

### Event Categories

| Category | Color | Examples |
|----------|-------|---------|
| **job** | Blue | job.created, job.running, job.completed, job.failed |
| **sandbox** | Purple | sandbox.created, sandbox.deleted |
| **agent** | Green | agent_start, agent_end, turn_start, turn_end |
| **message** | White | message_start, message_end, message_update (text delta) |
| **tool** | Orange | tool_execution_start, tool_execution_end |
| **task** | Teal | task.created, task.ready, task.completed |
| **error** | Red | shim_event(pi_exit code≠0), failed events |
| **log** | Gray | agent_log (stderr), debug output |

## API Endpoint

```
GET /api/events
  ?since=<ISO8601>     filter events after this timestamp
  ?limit=<n>           default 100, max 500
  ?jobId=<id>          filter to one job
  ?eventType=<type>    filter by event type
  ?category=<cat>      filter by category (job, agent, tool, etc.)
```

Returns: `JobEvent[]` ordered by `CreatedAt DESC`.

Also: `GET /api/events/stream` — SSE endpoint that streams new events in real time 
(polls SQL every 500ms for new events since last seen, same pattern as job events).

## UI Design

```
┌─────────────────────────────────────────────────────────────┐
│  Events                                    [Live ●] [Filter] │
│                                                              │
│  [All] [Jobs] [Agent] [Tools] [Tasks] [Errors]              │
│  [Job: all ▾]  [Search...]                                   │
├─────────────────────────────────────────────────────────────┤
│  14:32:41  🟢 agent_end      job:abc123  "Agent completed"  │
│  14:32:40  ⚙️  tool_end       job:abc123  bash → exit 0      │
│  14:32:38  ⚙️  tool_start     job:abc123  bash "npm test"    │
│  14:32:35  💬 message_update job:abc123  "Running tests..."  │
│  14:32:30  🟢 turn_start     job:abc123                      │
│  14:32:28  🔵 job.running    job:abc123  sandbox=abc-...     │
│  14:32:25  🟣 sandbox.ready  job:abc123                      │
│  14:32:20  🔵 job.created    job:abc123  "Add settings API"  │
├─────────────────────────────────────────────────────────────┤
│  Showing 8 of 142 events  [Load more]                       │
└─────────────────────────────────────────────────────────────┘
```

## Implementation Notes

- New tab in `App.tsx`: **Jobs | Tasks | Events**
- New page `src/Orchestra.Web/src/pages/EventsFeed.tsx`
- Reuses SSE subscription pattern from JobView but against `/api/events/stream`
- Each row expandable to show full raw JSON (for debugging)
- "Live" toggle: when on, auto-scrolls to top as new events arrive
- Color-coded by category, icon per event type
- Job ID clickable → navigates to JobView
- Timestamp relative ("2s ago") with absolute on hover
- Virtualized list (react-window or similar) for performance with many events

## Making Everything an Event

For the feed to be useful, we need to emit synthetic events for things that currently
only update the database:

| Action | Synthetic event to emit |
|--------|------------------------|
| Job created | `{ type: "job.created", jobId, repoUrl, prompt }` |
| Job running | `{ type: "job.running", jobId, sandboxId }` |
| Job completed | `{ type: "job.completed", jobId }` |
| Job failed | `{ type: "job.failed", jobId, error }` |
| Sandbox created | `{ type: "sandbox.created", jobId, sandboxId }` |
| Sandbox deleted | `{ type: "sandbox.deleted", jobId, sandboxId }` |
| Task created | `{ type: "task.created", taskId, title, roleId }` |
| Task completed | `{ type: "task.completed", taskId }` |

These get written to `JobEvents` (with `jobId` for job events, or a system jobId 
`"system"` for task/platform events) so they appear in the global feed.
