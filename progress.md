# Progress — Task API Endpoints

## Status: ✅ Complete

## Implemented Endpoints

| Method | Route | Description |
|--------|-------|-------------|
| POST | `/api/tasks` | Create a task with title, description, role, mode, dependencies, etc. |
| GET | `/api/tasks` | List tasks with filters: `?projectId=&status=&roleId=&parentId=` |
| GET | `/api/tasks/{id}` | Get task by ID, includes `childrenCount` |
| PATCH | `/api/tasks/{id}` | Update task fields (status, description, roleId, assignedJobId, priority) |
| POST | `/api/tasks/{id}/complete` | Mark completed with summary + artifacts array |
| POST | `/api/tasks/{id}/fail` | Mark failed with reason + severity (rework/redesign) |
| GET | `/api/tasks/{id}/children` | List child tasks ordered by priority |

## DTOs Added

- `CreateTaskRequest` — Title, Description, ProjectId, ParentId, RoleId, Mode, DependencyIds[], DependencyRule, Priority, CreatedBy
- `UpdateTaskRequest` — Status, Description, RoleId, AssignedJobId, Priority
- `CompleteTaskRequest` — Summary, Artifacts[]
- `FailTaskRequest` — Reason, Severity

## Key Design Decisions

- Tasks with no dependencies start as `Ready`; tasks with dependencies start as `Pending`
- `CompletedAt` is set on both complete and fail
- Fail stores reason as `[severity] reason` in ResultSummary
- PATCH uses `MapMethods` with `PATCH` verb (minimal API pattern)
- Status transitions set `StartedAt` when moving to `Assigned`
- Children endpoint orders by priority (ascending) then created date (descending)

## Files Changed
- `src/Orchestra.Api/Program.cs` — 7 new endpoints + 4 new DTOs

## Build
- ✅ `dotnet build` succeeds with 0 errors
