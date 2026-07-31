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
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <h2 style={{ margin: 0 }}>Task Board</h2>
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <button
            type="button"
            onClick={() => void refreshPrStatus()}
            disabled={refreshingPr}
            title="Poll GitHub/ADO for merged or closed PRs and update In Review tasks"
          >
            {refreshingPr ? 'Refreshing…' : 'Refresh PRs'}
          </button>
          <button onClick={() => setShowForm(!showForm)}>
            {showForm ? 'Cancel' : '+ Create Task'}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
        <select value={filterRole} onChange={(e) => setFilterRole(e.target.value)} style={selectStyle}>
          <option value="">All Roles</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
        <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} style={selectStyle}>
          <option value="">All Statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s === 'WaitingHuman' ? 'Waiting Human' : s === 'InReview' ? 'In Review' : s}
            </option>
          ))}
        </select>
        {projects.length > 0 && (
          <select value={filterProjectId} onChange={(e) => setFilterProjectId(e.target.value)} style={selectStyle}>
            <option value="">All Projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.id})</option>
            ))}
          </select>
        )}
        <span style={{ color: '#8b949e', fontSize: '0.85rem', alignSelf: 'center' }}>
          {tasks.length} task{tasks.length !== 1 ? 's' : ''}
        </span>
        {refreshMessage && (
          <span style={{ color: '#8b949e', fontSize: '0.85rem', alignSelf: 'center' }}>
            {refreshMessage}
          </span>
        )}
      </div>

      {showForm && (
        <CreateTaskForm
          onCreated={() => { setShowForm(false); loadTasks(); }}
        />
      )}

      <div style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${COLUMNS.length}, minmax(220px, 1fr))`,
        gap: '0.75rem',
        minHeight: '400px',
        overflowX: 'auto',
      }}>
        {COLUMNS.map((col) => {
          const colTasks = tasksByColumn(col.statuses);
          return (
            <div key={col.key} style={columnStyle}>
              <div style={columnHeaderStyle}>
                <span>{col.label}</span>
                <span style={{ backgroundColor: '#30363d', padding: '0 6px', borderRadius: '10px', fontSize: '0.75rem' }}>
                  {colTasks.length}
                </span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', padding: '0.5rem' }}>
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
                  <div style={{ color: '#484f58', fontSize: '0.8rem', textAlign: 'center', padding: '1rem' }}>
                    No tasks
                  </div>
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
    </div>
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
    <div
      style={{
        backgroundColor: '#161b22',
        border: '1px solid #30363d',
        borderRadius: '6px',
        padding: '0.6rem',
        cursor: 'pointer',
        transition: 'border-color 0.15s',
      }}
      onClick={onOpen}
      onMouseEnter={(e) => { e.currentTarget.style.borderColor = '#58a6ff'; }}
      onMouseLeave={(e) => { e.currentTarget.style.borderColor = '#30363d'; }}
    >
      <div style={{ fontSize: '0.85rem', fontWeight: 500, color: '#c9d1d9', lineHeight: 1.3, marginBottom: '0.3rem' }}>
        {task.title}
      </div>
      <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginBottom: '0.25rem' }}>
        {task.roleId && <RoleBadge role={task.roleId} />}
        <StatusBadge status={task.status} />
        {task.mode === 'auto-continue' && (
          <span style={{ ...badgeBase, backgroundColor: '#1f3d2a', color: '#3fb950' }}>auto</span>
        )}
      </div>
      <div style={{ fontSize: '0.7rem', color: '#484f58' }}>
        {task.id} · {new Date(task.createdAt).toLocaleString()}
        {children.length > 0 && <span> · {children.length} child{children.length !== 1 ? 'ren' : ''}</span>}
      </div>
      {task.sourceJob && (
        <div style={{ fontSize: '0.7rem', marginTop: '0.25rem' }}>
          <TaskCreatedBy task={task} compact />
        </div>
      )}
    </div>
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
    <div style={modalOverlayStyle} onClick={onClose}>
      <div style={modalPanelStyle} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' }}>
          <div>
            <h3 style={{ margin: 0, color: '#c9d1d9' }}>Task Details</h3>
            {task && (
              <div style={{ fontSize: '0.8rem', color: '#8b949e', marginTop: '0.25rem' }}>
                {task.id}
                {task.projectId && <span> · project {task.projectId}</span>}
                {typeof task.childrenCount === 'number' && <span> · {task.childrenCount} direct children</span>}
              </div>
            )}
          </div>
          <button type="button" onClick={onClose} style={ghostButtonStyle}>✕</button>
        </div>

        {loading && <div style={{ color: '#8b949e' }}>Loading…</div>}
        {error && <div style={{ color: '#f85149', marginBottom: '0.75rem', fontSize: '0.85rem' }}>{error}</div>}

        {!loading && task && (
          <>
            <div style={{ display: 'grid', gap: '0.75rem', marginBottom: '1rem' }}>
              <Field label="Title">
                <input value={title} onChange={(e) => setTitle(e.target.value)} style={inputStyle} />
              </Field>
              <Field label="Description">
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  style={{ ...inputStyle, minHeight: '100px', resize: 'vertical' }}
                />
              </Field>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <Field label="Status">
                  <select value={status} onChange={(e) => setStatus(e.target.value as TaskStatus)} style={inputStyle}>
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
                    style={inputStyle}
                  />
                </Field>
                <Field label="Role">
                  <select value={roleId} onChange={(e) => setRoleId(e.target.value)} style={inputStyle}>
                    <option value="">None</option>
                    {ROLES.map((r) => (
                      <option key={r} value={r}>{r}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Mode">
                  <select value={mode} onChange={(e) => setMode(e.target.value)} style={inputStyle}>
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
                    style={inputStyle}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </Field>
              </div>

              <div style={{ fontSize: '0.8rem', color: '#8b949e', display: 'grid', gap: '0.25rem' }}>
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
                    <Link to="/jobs/$jobId" params={{ jobId: task.assignedJobId }} style={{ color: '#58a6ff' }}>
                      {task.assignedJobId}
                    </Link>
                  </div>
                )}
                {task.assignedJob?.prUrl && (
                  <div>
                    PR ({task.assignedJob.prStatus ?? 'open'}):{' '}
                    <a href={task.assignedJob.prUrl} target="_blank" rel="noreferrer" style={{ color: '#58a6ff' }}>
                      {task.assignedJob.prUrl}
                    </a>
                  </div>
                )}
              </div>

              <Field label="Agent notes">
                {resultSummary ? (
                  <div style={{ ...inputStyle, backgroundColor: '#0d1117', minHeight: 'auto', whiteSpace: 'pre-wrap' }}>
                    {resultSummary}
                  </div>
                ) : (
                  <div style={{ ...inputStyle, backgroundColor: '#0d1117', minHeight: 'auto', color: '#6e7681', fontStyle: 'italic' }}>
                    No agent notes yet — agents should run <code style={{ color: '#8b949e' }}>orca task note --summary &quot;...&quot;</code> before exiting.
                  </div>
                )}
              </Field>

              {children.length > 0 && (
                <Field label={`Child tasks (${children.length})`}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    {children.map((c) => (
                      <div key={c.id} style={{ fontSize: '0.8rem', color: '#c9d1d9' }}>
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
                        <Link to="/jobs/$jobId" params={{ jobId: j.id }} style={{ color: '#58a6ff' }}>
                          {j.id}
                        </Link>
                        <span style={{ color: '#8b949e' }}> · {j.status} · {j.model} · {formatCost(j.costUsd)}</span>
                      </div>
                    ))}
                  </div>
                </Field>
              )}
            </div>

            {showComplete && (
              <div style={actionPanelStyle}>
                <Field label="Completion notes">
                  <textarea
                    value={completeSummary}
                    onChange={(e) => setCompleteSummary(e.target.value)}
                    placeholder="What was accomplished?"
                    style={{ ...inputStyle, minHeight: '70px' }}
                  />
                </Field>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" onClick={handleComplete} disabled={saving}>Confirm complete</button>
                  <button type="button" onClick={() => setShowComplete(false)} style={ghostButtonStyle}>Cancel</button>
                </div>
              </div>
            )}

            {showFail && (
              <div style={actionPanelStyle}>
                <Field label="Failure reason">
                  <textarea
                    value={failReason}
                    onChange={(e) => setFailReason(e.target.value)}
                    placeholder="Why did this task fail?"
                    style={{ ...inputStyle, minHeight: '70px' }}
                    required
                  />
                </Field>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <button type="button" onClick={handleFail} disabled={saving}>Confirm fail</button>
                  <button type="button" onClick={() => setShowFail(false)} style={ghostButtonStyle}>Cancel</button>
                </div>
              </div>
            )}

            {showRun && (
              <Field label="Model">
                <select value={model} onChange={(e) => setModel(e.target.value)} style={inputStyle}>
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
                <button type="button" onClick={handleApprove} disabled={saving} style={ghostButtonStyle}>
                  Approve &amp; re-queue
                </button>
              )}
              <button type="button" onClick={handleSave} disabled={saving}>
                {saving ? 'Saving…' : 'Save changes'}
              </button>
              {!showComplete && !showFail && status !== 'Completed' && status !== 'Failed' && status !== 'Cancelled' && (
                <>
                  <button type="button" onClick={() => { setShowComplete(true); setShowFail(false); }} style={ghostButtonStyle}>
                    Mark completed
                  </button>
                  <button type="button" onClick={() => { setShowFail(true); setShowComplete(false); }} style={ghostButtonStyle}>
                    Mark failed
                  </button>
                </>
              )}
              <button type="button" onClick={onClose} style={ghostButtonStyle}>Close</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'block' }}>
      <span style={{ display: 'block', fontSize: '0.75rem', color: '#8b949e', marginBottom: '0.25rem' }}>{label}</span>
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
            style={{ color: '#58a6ff' }}
            title={task.sourceJob.promptPreview || undefined}
            onClick={(e) => e.stopPropagation()}
          >
            {label}
          </Link>
          {task.sourceJob && !compact && (
            <span style={{ color: '#6e7681' }}> ({jobId})</span>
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
      {error && <div style={{ color: '#f85149', marginBottom: '0.5rem', fontSize: '0.85rem' }}>{error}</div>}
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Title</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Task title..." style={inputStyle} required />
      </div>
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Description</label>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What should the agent do?" style={{ ...inputStyle, minHeight: '80px' }} required />
      </div>
      {projects.length > 0 && (
        <div style={{ marginBottom: '0.5rem' }}>
          <label>Project</label>
          <select value={projectId} onChange={(e) => setProjectId(e.target.value)} style={inputStyle}>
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
          <select value={roleId} onChange={(e) => setRoleId(e.target.value)} style={inputStyle}>
            <option value="">None</option>
            {ROLES.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>
        <div style={{ flex: 1 }}>
          <label>Mode</label>
          <select value={mode} onChange={(e) => setMode(e.target.value)} style={inputStyle}>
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

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    Pending: '#666',
    Ready: '#f59e0b',
    Assigned: '#22c55e',
    WaitingHuman: '#3b82f6',
    InReview: '#a855f7',
    Completed: '#06b6d4',
    Failed: '#ef4444',
    Cancelled: '#888',
  };
  return (
    <span style={{ ...badgeBase, backgroundColor: colors[status] || '#666' }}>
      {status === 'WaitingHuman' ? 'Waiting' : status === 'InReview' ? 'In Review' : status}
    </span>
  );
}

function RoleBadge({ role }: { role: string }) {
  const colors: Record<string, string> = {
    'product-owner': '#8957e5',
    architect: '#da3633',
    engineer: '#1f6feb',
    reviewer: '#bf8700',
    integrator: '#238636',
  };
  return (
    <span style={{ ...badgeBase, backgroundColor: colors[role] || '#30363d' }}>
      {role}
    </span>
  );
}

const badgeBase: React.CSSProperties = {
  padding: '1px 6px',
  borderRadius: '3px',
  color: '#fff',
  fontSize: '0.7rem',
  fontWeight: 500,
  whiteSpace: 'nowrap',
};

const columnStyle: React.CSSProperties = {
  backgroundColor: '#0d1117',
  border: '1px solid #21262d',
  borderRadius: '8px',
  minHeight: '300px',
  display: 'flex',
  flexDirection: 'column',
};

const columnHeaderStyle: React.CSSProperties = {
  padding: '0.6rem 0.75rem',
  borderBottom: '1px solid #21262d',
  fontSize: '0.85rem',
  fontWeight: 600,
  color: '#c9d1d9',
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
};

const selectStyle: React.CSSProperties = {
  padding: '4px 8px',
  backgroundColor: '#161b22',
  color: '#c9d1d9',
  border: '1px solid #30363d',
  borderRadius: '4px',
  fontSize: '0.8rem',
};

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '6px',
  marginTop: '4px',
  backgroundColor: '#1a1a1a',
  color: '#fff',
  border: '1px solid #444',
  borderRadius: '4px',
  boxSizing: 'border-box',
};

const modalOverlayStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  backgroundColor: 'rgba(1, 4, 9, 0.75)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '1rem',
  zIndex: 1000,
};

const modalPanelStyle: React.CSSProperties = {
  width: 'min(720px, 100%)',
  maxHeight: '90vh',
  overflowY: 'auto',
  backgroundColor: '#161b22',
  border: '1px solid #30363d',
  borderRadius: '12px',
  padding: '1.25rem',
  boxShadow: '0 16px 48px rgba(0,0,0,0.45)',
};

const actionPanelStyle: React.CSSProperties = {
  marginBottom: '0.75rem',
  padding: '0.75rem',
  border: '1px solid #30363d',
  borderRadius: '8px',
  backgroundColor: '#0d1117',
};

const ghostButtonStyle: React.CSSProperties = {
  backgroundColor: 'transparent',
  border: '1px solid #30363d',
  color: '#c9d1d9',
};
