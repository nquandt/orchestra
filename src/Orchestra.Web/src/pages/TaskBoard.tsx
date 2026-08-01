import { useState, useEffect, useCallback } from 'react';
import { Link, useLocation } from '@tanstack/react-router';
import {
  fetchTasks,
  fetchTask,
  createTask,
  updateTask,
  completeTask,
  failTask,
  runTask,
  approveTask,
  fetchTaskJobs,
  fetchTaskUsage,
  fetchProjects,
  fetchModels,
  refreshTasksPrStatus,
  formatCost,
  DEFAULT_MODEL,
  type AgentTask,
  type Job,
  type JobUsageTotals,
  type TaskStatus,
  type CreateTaskRequest,
  type UpdateTaskRequest,
  type Project,
  type Model,
} from '../services/api';
import { usePolling } from '../hooks/usePolling';
import { cn } from '../lib/cn';
import {
  Badge, Button, Card, Dialog, DialogContent, DialogTitle, PageHeader, type BadgeProps,
} from '../components/ui';

const COLUMNS: { key: TaskStatus | 'active'; label: string; statuses: TaskStatus[] }[] = [
  { key: 'Pending', label: 'Pending', statuses: ['Pending'] },
  { key: 'Ready', label: 'Ready', statuses: ['Ready'] },
  { key: 'active', label: 'Running', statuses: ['Assigned', 'WaitingHuman'] },
  { key: 'InReview', label: 'In Review', statuses: ['InReview'] },
  { key: 'Completed', label: 'Completed', statuses: ['Completed'] },
  { key: 'Failed', label: 'Failed', statuses: ['Failed', 'Cancelled'] },
];

const ROLES = ['product-owner', 'architect', 'engineer', 'reviewer', 'integrator'];
const STATUSES: TaskStatus[] = ['Pending', 'Ready', 'Assigned', 'WaitingHuman', 'InReview', 'Completed', 'Failed', 'Cancelled'];

export function TaskBoard() {
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [filterRole, setFilterRole] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [filterProjectId, setFilterProjectId] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [refreshingPr, setRefreshingPr] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState<string | null>(null);
  const location = useLocation();

  const loadTasks = useCallback(async () => {
    const filters: Record<string, string> = {};
    if (filterRole) filters.roleId = filterRole;
    if (filterStatus) filters.status = filterStatus;
    if (filterProjectId) filters.projectId = filterProjectId;
    setTasks(await fetchTasks(Object.keys(filters).length ? filters : undefined));
  }, [filterRole, filterStatus, filterProjectId]);

  const refreshPrStatus = useCallback(async () => {
    setRefreshingPr(true);
    setRefreshMessage(null);
    try {
      const filters: Record<string, string> = {};
      if (filterRole) filters.roleId = filterRole;
      if (filterStatus) filters.status = filterStatus;
      if (filterProjectId) filters.projectId = filterProjectId;
      const { enqueued } = await refreshTasksPrStatus(
        Object.keys(filters).length ? filters : undefined,
      );
      setRefreshMessage(
        enqueued > 0
          ? `Checking ${enqueued} open PR${enqueued !== 1 ? 's' : ''}…`
          : 'No open PRs to check for current filters.',
      );
      await loadTasks();
    } catch (err) {
      setRefreshMessage(err instanceof Error ? err.message : 'PR refresh failed');
    } finally {
      setRefreshingPr(false);
    }
  }, [filterRole, filterStatus, loadTasks]);

  useEffect(() => {
    fetchProjects().then((list) => setProjects(list)).catch(() => undefined);
  }, []);

  // Load tasks on mount and periodically (paused while the tab is hidden)
  usePolling(loadTasks, 5000, [loadTasks]);

  // Open task modal from URL query parameter
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const taskParam = params.get('task');
    if (taskParam) {
      setSelectedTaskId(taskParam);
    }
  }, [location.search]);
  const tasksByColumn = (statuses: TaskStatus[]) =>
    tasks.filter((t) => statuses.includes(t.status as TaskStatus));

  return (
    <>
      <PageHeader
        title="Tasks"
        description="The work graph — what the factory intends to do, and what it is doing now."
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => void refreshPrStatus()}
              disabled={refreshingPr}
              title="Poll GitHub/ADO for merged or closed PRs and update In Review tasks"
            >
              {refreshingPr ? 'Refreshing…' : 'Refresh PRs'}
            </Button>
            <Button variant={showForm ? 'ghost' : 'default'} onClick={() => setShowForm(!showForm)}>
              {showForm ? 'Cancel' : 'Create task'}
            </Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select value={filterRole} onChange={(e) => setFilterRole(e.target.value)} className={cn(controlCls, "w-auto")}>
          <option value="">All Roles</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
        <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} className={cn(controlCls, "w-auto")}>
          <option value="">All Statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s === 'WaitingHuman' ? 'Waiting Human' : s === 'InReview' ? 'In Review' : s}
            </option>
          ))}
        </select>
        {projects.length > 0 && (
          <select value={filterProjectId} onChange={(e) => setFilterProjectId(e.target.value)} className={cn(controlCls, "w-auto")}>
            <option value="">All Projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
            ))}
          </select>
        )}
        <span className="text-xs text-muted-foreground">
          {tasks.length} task{tasks.length !== 1 ? 's' : ''}
        </span>
        {refreshMessage && (
          <span className="text-xs text-muted-foreground">{refreshMessage}</span>
        )}
      </div>

      {showForm && (
        <CreateTaskForm
          onCreated={() => { setShowForm(false); loadTasks(); }}
        />
      )}

      <div
        className="grid min-h-96 gap-3 overflow-x-auto"
        style={{ gridTemplateColumns: `repeat(${COLUMNS.length}, minmax(220px, 1fr))` }}
      >
        {COLUMNS.map((col) => {
          const colTasks = tasksByColumn(col.statuses);
          return (
            <div key={col.key} className={columnCls}>
              <div className={columnHeaderCls}>
                <span>{col.label}</span>
                <Badge variant="outline">{colTasks.length}</Badge>
              </div>
              <div className="flex flex-col gap-2 p-2">
                {colTasks.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    onOpen={() => {
                      setSelectedTaskId(task.id);
                      window.history.pushState(null, '', `?task=${task.id}`);
                    }}
                    allTasks={tasks}
                  />
                ))}
                {colTasks.length === 0 && (
                  <div className="p-4 text-center text-xs text-muted-foreground/60">No tasks</div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {selectedTaskId && (
        <TaskDetailModal
          taskId={selectedTaskId}
          allTasks={tasks}
          onClose={() => {
            setSelectedTaskId(null);
            window.history.pushState(null, '', window.location.pathname);
          }}
          onUpdated={() => { loadTasks(); }}
        />
      )}
    </>
  );
}

function TaskCard({
  task,
  onOpen,
  allTasks,
}: {
  task: AgentTask;
  onOpen: () => void;
  allTasks: AgentTask[];
}) {
  const children = allTasks.filter((t) => t.parentId === task.id);

  return (
    <Card
      onClick={onOpen}
      className="cursor-pointer rounded-md p-2.5 transition-colors hover:border-ring/60"
    >
      <div className="mb-1 text-sm font-medium leading-snug">{task.title}</div>
      <div className="mb-1 flex flex-wrap gap-1">
        {task.roleId && <RoleBadge role={task.roleId} />}
        <StatusBadge status={task.status} />
        {task.mode === 'auto-continue' && (
          <span className="inline-flex items-center rounded-md bg-success/15 px-1.5 py-0.5 text-xs font-medium text-success">auto</span>
        )}
      </div>
      <div className="text-[0.7rem] text-muted-foreground/70">
        {task.id} · {new Date(task.createdAt).toLocaleString()}
        {children.length > 0 && <span> · {children.length} child{children.length !== 1 ? 'ren' : ''}</span>}
      </div>
      {task.sourceJob && (
        <div className="mt-1 text-[0.7rem]">
          <TaskCreatedBy task={task} compact />
        </div>
      )}
    </Card>
  );
}

function TaskDetailModal({
  taskId,
  allTasks,
  onClose,
  onUpdated,
}: {
  taskId: string;
  allTasks: AgentTask[];
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [task, setTask] = useState<AgentTask | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<TaskStatus>('Ready');
  const [roleId, setRoleId] = useState('');
  const [mode, setMode] = useState('wait-for-human');
  const [priority, setPriority] = useState(100);
  const [resultSummary, setResultSummary] = useState('');
  const [completeSummary, setCompleteSummary] = useState('');
  const [failReason, setFailReason] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showComplete, setShowComplete] = useState(false);
  const [showFail, setShowFail] = useState(false);
  const [jobHistory, setJobHistory] = useState<Job[]>([]);
  const [usage, setUsage] = useState<JobUsageTotals | null>(null);
  const [model, setModel] = useState('');
  const [models, setModels] = useState<Model[]>([]);
  const [projectId, setProjectId] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      setModel('');
      try {
        const [t, jobs, jobsUsage, projectList, modelList] = await Promise.all([
          fetchTask(taskId),
          fetchTaskJobs(taskId),
          fetchTaskUsage(taskId),
          fetchProjects(),
          fetchModels(),
        ]);
        if (cancelled) return;
        setTask(t);
        setUsage(jobsUsage);
        setTitle(t.title);
        setDescription(t.description ?? '');
        setStatus(t.status);
        setRoleId(t.roleId ?? '');
        setMode(t.mode ?? 'wait-for-human');
        setPriority(t.priority ?? 100);
        setResultSummary(t.resultSummary ?? '');
        setJobHistory(jobs);
        setModels(modelList);
        setProjects(projectList);
        setProjectId(t.projectId ?? '');
        const project = t.projectId ? projectList.find((p) => p.id === t.projectId) : null;
        const preferred =
          project?.defaultModel
          ?? modelList.find((m) => m.id === DEFAULT_MODEL)?.id
          ?? modelList.find((m) => m.id.toLowerCase().includes('deepseek'))?.id
          ?? modelList[0]?.id
          ?? '';
        setModel(preferred);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load task');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [taskId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const children = allTasks.filter((t) => t.parentId === taskId);
  const parent = task?.parentId ? allTasks.find((t) => t.id === task.parentId) : null;

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const patch: UpdateTaskRequest = {
        title,
        description,
        status,
        mode,
        priority,
        roleId: roleId || undefined,
      };
      if (projectId && projectId !== task?.projectId) patch.projectId = projectId;
      const updated = await updateTask(taskId, patch);
      setTask(updated);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleComplete = async () => {
    setSaving(true);
    setError(null);
    try {
      await completeTask(taskId, completeSummary || 'Completed from task board');
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Complete failed');
    } finally {
      setSaving(false);
    }
  };

  const handleFail = async () => {
    if (!failReason.trim()) {
      setError('Failure reason is required');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await failTask(taskId, failReason, 'rework');
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Fail action failed');
    } finally {
      setSaving(false);
    }
  };

  const handleRun = async () => {
    setSaving(true);
    setError(null);
    try {
      const { job, task: updated } = await runTask(taskId, model || undefined);
      setTask(updated);
      setStatus(updated.status);
      setJobHistory(await fetchTaskJobs(taskId));
      onUpdated();
      window.open(`/jobs/${job.id}`, '_blank');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Run failed');
    } finally {
      setSaving(false);
    }
  };

  const handleApprove = async () => {
    setSaving(true);
    setError(null);
    try {
      const updated = await approveTask(taskId);
      setTask(updated);
      setStatus(updated.status);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approve failed');
    } finally {
      setSaving(false);
    }
  };

  const showRun = status === 'Ready' || status === 'Failed';
  const showApprove = status === 'WaitingHuman';

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] w-[min(720px,100%)] max-w-none overflow-y-auto">
        <div className="mb-4 flex items-start justify-between">
          <div>
            <DialogTitle>Task details</DialogTitle>
            {task && (
              <div className="mt-1 text-xs text-muted-foreground">
                {task.id}
                {task.projectId && <span> · project {task.projectId}</span>}
                {typeof task.childrenCount === 'number' && <span> · {task.childrenCount} direct children</span>}
              </div>
            )}
          </div>
          <button type="button" onClick={onClose} className="border border-border bg-transparent">✕</button>
        </div>

        {loading && <div className="text-muted-foreground">Loading…</div>}
        {error && <div className="mb-3 text-sm text-destructive">{error}</div>}

        {!loading && task && (
          <>
            <div style={{ display: 'grid', gap: '0.75rem', marginBottom: '1rem' }}>
              <Field label="Title">
                <input value={title} onChange={(e) => setTitle(e.target.value)} className={controlCls} />
              </Field>
              <Field label="Description">
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className={cn(controlCls, "min-h-24 resize-y")}
                />
              </Field>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <Field label="Status">
                  <select value={status} onChange={(e) => setStatus(e.target.value as TaskStatus)} className={controlCls}>
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s === 'WaitingHuman' ? 'Waiting Human' : s === 'InReview' ? 'In Review' : s}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Priority">
                  <input
                    type="number"
                    value={priority}
                    onChange={(e) => setPriority(parseInt(e.target.value, 10) || 100)}
                    className={controlCls}
                  />
                </Field>
                <Field label="Role">
                  <select value={roleId} onChange={(e) => setRoleId(e.target.value)} className={controlCls}>
                    <option value="">None</option>
                    {ROLES.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Mode">
                  <select value={mode} onChange={(e) => setMode(e.target.value)} className={controlCls}>
                    <option value="wait-for-human">Wait for Human</option>
                    <option value="auto-continue">Auto Continue</option>
                  </select>
                </Field>
                <Field label="Project">
                  {/* Reassignment allowed only while no job has snapshotted the old repo. */}
                  <select
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    disabled={!['Pending', 'Ready', 'Failed'].includes(status)}
                    title={!['Pending', 'Ready', 'Failed'].includes(status) ? 'Only Pending/Ready/Failed tasks can change project' : undefined}
                    className={controlCls}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="grid gap-1 text-xs text-muted-foreground">
                <div>
                  <TaskCreatedBy task={task} /> · {new Date(task.createdAt).toLocaleString()}
                </div>
                {task.startedAt && <div>Started {new Date(task.startedAt).toLocaleString()}</div>}
                {task.completedAt && <div>Completed {new Date(task.completedAt).toLocaleString()}</div>}
                {parent && <div>Parent: {parent.title} ({parent.id})</div>}
                {task.dependencyIds && <div>Depends on: {task.dependencyIds}</div>}
                {task.gitBranch && <div>Branch: {task.gitBranch}</div>}
                {task.assignedJobId && (
                  <div>
                    Assigned job:{' '}
                    <Link to="/jobs/$jobId" params={{ jobId: task.assignedJobId }} className="text-primary hover:underline">
                      {task.assignedJobId}
                    </Link>
                  </div>
                )}
                {task.assignedJob?.prUrl && (
                  <div>
                    PR ({task.assignedJob.prStatus ?? 'open'}):{' '}
                    <a href={task.assignedJob.prUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                      {task.assignedJob.prUrl}
                    </a>
                  </div>
                )}
              </div>

              <Field label="Agent notes">
                {resultSummary ? (
                  <div className={cn(controlCls, "whitespace-pre-wrap bg-background")}>
                    {resultSummary}
                  </div>
                ) : (
                  <div className={cn(controlCls, "bg-background italic text-muted-foreground")}>
                    No agent notes yet — agents should run <code className="text-muted-foreground">orca task note --summary &quot;...&quot;</code> before exiting.
                  </div>
                )}
              </Field>

              {children.length > 0 && (
                <Field label={`Child tasks (${children.length})`}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    {children.map((c) => (
                      <div key={c.id} className="text-xs">
                        ↳ {c.title} <StatusBadge status={c.status} />
                      </div>
                    ))}
                  </div>
                </Field>
              )}

              {jobHistory.length > 0 && (
                <Field label={`Job runs (${jobHistory.length}) · Total cost: ${formatCost(usage?.costUsd)}`}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    {jobHistory.map((j) => (
                      <div key={j.id} style={{ fontSize: '0.8rem' }}>
                        <Link to="/jobs/$jobId" params={{ jobId: j.id }} className="text-primary hover:underline">
                          {j.id}
                        </Link>
                        <span className="text-muted-foreground"> · {j.status} · {j.model} · {formatCost(j.costUsd)}</span>
                      </div>
                    ))}
                  </div>
                </Field>
              )}
            </div>

            {showComplete && (
              <div className={actionPanelCls}>
                <Field label="Completion notes">
                  <textarea
                    value={completeSummary}
                    onChange={(e) => setCompleteSummary(e.target.value)}
                    placeholder="What was accomplished?"
                    className={cn(controlCls, "min-h-16 resize-y")}
                  />
                </Field>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" onClick={handleComplete} disabled={saving}>Confirm complete</button>
                  <button type="button" onClick={() => setShowComplete(false)} className="border border-border bg-transparent">Cancel</button>
                </div>
              </div>
            )}

            {showFail && (
              <div className={actionPanelCls}>
                <Field label="Failure reason">
                  <textarea
                    value={failReason}
                    onChange={(e) => setFailReason(e.target.value)}
                    placeholder="Why did this task fail?"
                    className={cn(controlCls, "min-h-16 resize-y")}
                    required
                  />
                </Field>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" onClick={handleFail} disabled={saving}>Confirm fail</button>
                  <button type="button" onClick={() => setShowFail(false)} className="border border-border bg-transparent">Cancel</button>
                </div>
              </div>
            )}

            {showRun && (
              <Field label="Model">
                <select value={model} onChange={(e) => setModel(e.target.value)} className={controlCls}>
                  {models.length === 0 && <option value="">Loading models…</option>}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>{m.name} ({m.provider})</option>
                  ))}
                </select>
              </Field>
            )}

            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.5rem' }}>
              {showRun && (
                <button type="button" onClick={handleRun} disabled={saving || !model}>
                  {saving ? 'Starting…' : status === 'Failed' ? 'Retry' : 'Run agent'}
                </button>
              )}
              {showApprove && (
                <button type="button" onClick={handleApprove} disabled={saving} className="border border-border bg-transparent">
                  Approve &amp; re-queue
                </button>
              )}
              <button type="button" onClick={handleSave} disabled={saving}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
              {!showComplete && !showFail && status !== 'Completed' && status !== 'Failed' && status !== 'Cancelled' && (
                <>
                  <button type="button" onClick={() => { setShowComplete(true); setShowFail(false); }} className="border border-border bg-transparent">
                    Mark completed
                  </button>
                  <button type="button" onClick={() => { setShowFail(true); setShowComplete(false); }} className="border border-border bg-transparent">
                    Mark failed
                  </button>
                </>
              )}
              <button type="button" onClick={onClose} className="border border-border bg-transparent">Close</button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function TaskCreatedBy({ task, compact = false }: { task: AgentTask; compact?: boolean }) {
  // Handle agent-created tasks: user structured field (phase 3+) takes priority over legacy CreatedBy parsing
  if (task.actorType === 'agent') {
    const jobId = task.triggeredByJobId;
    if (jobId && task.sourceJob) {
      const label = task.sourceJob.model || jobId;
      return (
        <span>
          {!compact && 'Created by '}
          {compact && 'via '}
          <Link
            to="/jobs/$jobId"
            params={{ jobId }}
            className="text-primary hover:underline"
            title={task.sourceJob.promptPreview || undefined}
            onClick={(e) => e.stopPropagation()}
          >
            {label}
          </Link>
          {task.sourceJob && !compact && (
            <span className="text-muted-foreground/70"> ({jobId})</span>
          )}
        </span>
      );
    }
    // Fallback when sourceJob is not populated
    return <span>{compact ? 'via agent' : 'Created by agent'}</span>;
  }

  // Handle system-created tasks: render the actor id (review-loop, failure-loop, job-continuation)
  if (task.actorType === 'system') {
    const systemActorName =
      task.actorId === 'review-loop' ? 'review loop' :
      task.actorId === 'failure-loop' ? 'failure loop' :
      task.actorId === 'job-continuation' ? 'job continuation' :
      task.actorId || 'system';
    return <span>{compact ? `by ${systemActorName}` : `Created by ${systemActorName}`}</span>;
  }

  // Default: user-created task (actorType === 'user' or unset in phase 3).
  // TODO(phase 8): show the person's display name. actorId is an opaque 12-char principal id,
  // so rendering it raw is worse than the generic label — resolving it needs the principal
  // lookup that arrives with the team/grant UI.
  if (task.actorType === 'user' || !task.actorType) {
    const userLabel = task.origin === 'cli' ? 'CLI' : 'dashboard';
    return <span>{compact ? `by ${userLabel}` : `Created by ${userLabel}`}</span>;
  }

  return <span>{compact ? 'by unknown' : 'Created by unknown'}</span>;
}

function CreateTaskForm({ onCreated }: { onCreated: () => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [roleId, setRoleId] = useState('');
  const [mode, setMode] = useState('wait-for-human');
  const [projectId, setProjectId] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchProjects().then((list) => {
      setProjects(list);
      if (list.length === 1) setProjectId(list[0].id);
    });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const req: CreateTaskRequest = { title, description };
      if (roleId) req.roleId = roleId;
      if (mode) req.mode = mode;
      if (projectId) req.projectId = projectId;
      await createTask(req);
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Create failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} style={{ marginBottom: '1rem', padding: '1rem', border: '1px solid #444', borderRadius: '8px' }}>
      {error && <div className="mb-2 text-sm text-destructive">{error}</div>}
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Title</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Task title..." className={controlCls} required />
      </div>
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Description</label>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What should the agent do?" className={cn(controlCls, "min-h-20 resize-y")} required />
      </div>
      {projects.length > 0 && (
        <div style={{ marginBottom: '0.5rem' }}>
          <label>Project</label>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} className={controlCls}>
            <option value="">None</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
            ))}
          </select>
        </div>
      )}
      <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '0.5rem' }}>
        <div style={{ flex: 1 }}>
          <label>Role</label>
          <select value={roleId} onChange={(e) => setRoleId(e.target.value)} className={controlCls}>
            <option value="">None</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>
        <div style={{ flex: 1 }}>
          <label>Mode</label>
          <select value={mode} onChange={(e) => setMode(e.target.value)} className={controlCls}>
            <option value="wait-for-human">Wait for Human</option>
            <option value="auto-continue">Auto Continue</option>
          </select>
        </div>
      </div>
      <button type="submit" disabled={submitting}>
        {submitting ? 'Creating...' : 'Create Task'}
      </button>
    </form>
  );
}

const STATUS_TONE: Record<string, BadgeProps['variant']> = {
  Pending: 'outline',
  Ready: 'warning',
  Assigned: 'success',
  WaitingHuman: 'info',
  InReview: 'info',
  Completed: 'info',
  Failed: 'destructive',
  Cancelled: 'default',
};

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge variant={STATUS_TONE[status] ?? 'default'}>
      {status === 'WaitingHuman' ? 'Waiting' : status === 'InReview' ? 'In Review' : status}
    </Badge>
  );
}

function RoleBadge({ role }: { role: string }) {
  return <Badge variant="outline">{role}</Badge>;
}

/**
 * Class constants replacing the eleven `React.CSSProperties` objects this file
 * used to carry. Kept as named constants rather than inlined so the board's
 * repeated chrome still has one definition each.
 */
const controlCls =
  'w-full rounded-md border border-input bg-card px-2.5 py-1.5 text-sm text-foreground ' +
  'placeholder:text-muted-foreground/70 focus:border-ring focus:outline-none ' +
  'disabled:cursor-not-allowed disabled:opacity-60';

const columnCls = 'flex min-h-72 flex-col rounded-xl border border-border bg-card/40';
const columnHeaderCls =
  'flex items-center justify-between border-b border-border px-3 py-2 text-sm font-semibold';
const actionPanelCls = 'mb-3 rounded-lg border border-border bg-background p-3';
