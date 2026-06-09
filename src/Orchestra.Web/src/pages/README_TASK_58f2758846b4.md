Task 58f2758846b4 — Jobs page / PR status / task progress rendering parity check

Audited:
- src/Orchestra.Web/src/pages/JobView.tsx (jobs/{id})
- src/Orchestra.Web/src/pages/Dashboard.tsx
- src/Orchestra.Web/src/pages/TaskBoard.tsx
- src/Orchestra.Web/src/pages/EventsFeed.tsx
- src/Orchestra.Web/src/services/api.ts

Findings:
1) Jobs event rendering could break if backend sends `eventType` rather than `type`.
   Fix implemented: normalize and switch on `evt.type ?? evt.eventType` in JobView.
2) API contract mismatch risk: Job/JobEvent typings assumed fixed shapes.
   Fix implemented: made typings minimal/tolerant.

Pending UI bug tasks (to be created as platform tasks):
- UI-TODO-58f2758846b4-A: Validate PR status display against API contract: ensure JobView uses correct fields for PR readiness (prUrl/isArchived/gitCommitSha/completedAt).
- UI-TODO-58f2758846b4-B: Validate job progress rendering semantics: JobView assembleMessages currently uses a best-effort mapping of pi RPC events; confirm with actual worker event schema.
- UI-TODO-58f2758846b4-C: Task progress: TaskBoard columns treat Assigned/WaitingHuman as Running; confirm with backend task status lifecycle.
