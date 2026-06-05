import { useState, useEffect } from 'react';
import {
  fetchTasks,
  createTask,
  type AgentTask,
  type TaskStatus,
  type CreateTaskRequest,
} from '../services/api';

const COLUMNS: { key: TaskStatus | 'active'; label: string; statuses: TaskStatus[] }[] = [
  { key: 'Pending', label: 'Pending', statuses: ['Pending'] },
  { key: 'Ready', label: 'Ready', statuses: ['Ready'] },
  { key: 'active', label: 'Running', statuses: ['Assigned', 'WaitingHuman'] },
  { key: 'Completed', label: 'Completed', statuses: ['Completed'] },
  { key: 'Failed', label: 'Failed', statuses: ['Failed', 'Cancelled'] },
];

const ROLES = ['product-owner', 'architect', 'engineer', 'reviewer', 'integrator'];

export function TaskBoard({ onSelectJob }: { onSelectJob?: (id: string) => void }) {
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [filterRole, setFilterRole] = useState('');
  const [filterStatus, setFilterStatus] = useState('');

  const loadTasks = async () => {
    const filters: Record<string, string> = {};
    if (filterRole) filters.roleId = filterRole;
    if (filterStatus) filters.status = filterStatus;
    setTasks(await fetchTasks(Object.keys(filters).length ? filters : undefined));
  };

  useEffect(() => {
    loadTasks();
    const interval = setInterval(loadTasks, 5000);
    return () => clearInterval(interval);
  }, [filterRole, filterStatus]);

  const tasksByColumn = (statuses: TaskStatus[]) =>
    tasks.filter((t) => statuses.includes(t.status as TaskStatus));

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <h2 style={{ margin: 0 }}>Task Board</h2>
        <button onClick={() => setShowForm(!showForm)}>
          {showForm ? 'Cancel' : '+ Create Task'}
        </button>
      </div>

      {/* Filters */}
      <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
        <select value={filterRole} onChange={(e) => setFilterRole(e.target.value)} style={selectStyle}>
          <option value="">All Roles</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
        <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)} style={selectStyle}>
          <option value="">All Statuses</option>
          <option value="Pending">Pending</option>
          <option value="Ready">Ready</option>
          <option value="Assigned">Assigned</option>
          <option value="WaitingHuman">Waiting Human</option>
          <option value="Completed">Completed</option>
          <option value="Failed">Failed</option>
          <option value="Cancelled">Cancelled</option>
        </select>
        <span style={{ color: '#8b949e', fontSize: '0.85rem', alignSelf: 'center' }}>
          {tasks.length} task{tasks.length !== 1 ? 's' : ''}
        </span>
      </div>

      {/* Create Task Form */}
      {showForm && (
        <CreateTaskForm
          onCreated={() => { setShowForm(false); loadTasks(); }}
        />
      )}

      {/* Kanban Board */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${COLUMNS.length}, 1fr)`,
        gap: '0.75rem',
        minHeight: '400px',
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
                    isExpanded={expandedId === task.id}
                    onToggle={() => setExpandedId(expandedId === task.id ? null : task.id)}
                    onSelectJob={onSelectJob}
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
    </div>
  );
}

// --- Task Card ---

function TaskCard({
  task,
  isExpanded,
  onToggle,
  onSelectJob,
  allTasks,
}: {
  task: AgentTask;
  isExpanded: boolean;
  onToggle: () => void;
  onSelectJob?: (id: string) => void;
  allTasks: AgentTask[];
}) {
  const children = allTasks.filter((t) => t.parentId === task.id);
  const parent = task.parentId ? allTasks.find((t) => t.id === task.parentId) : null;

  return (
    <div
      style={{
        backgroundColor: '#161b22',
        border: `1px solid ${isExpanded ? '#58a6ff' : '#30363d'}`,
        borderRadius: '6px',
        padding: '0.6rem',
        cursor: 'pointer',
        transition: 'border-color 0.15s',
      }}
      onClick={onToggle}
    >
      {/* Card Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.4rem', marginBottom: '0.3rem' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: '0.85rem', fontWeight: 500, color: '#c9d1d9', lineHeight: 1.3 }}>
            {task.title}
          </div>
        </div>
      </div>

      {/* Badges Row */}
      <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginBottom: '0.25rem' }}>
        {task.roleId && <RoleBadge role={task.roleId} />}
        <StatusBadge status={task.status} />
        {task.mode === 'auto-continue' && (
          <span style={{ ...badgeBase, backgroundColor: '#1f3d2a', color: '#3fb950' }}>auto</span>
        )}
      </div>

      {/* Meta */}
      <div style={{ fontSize: '0.7rem', color: '#484f58' }}>
        {task.id} · {new Date(task.createdAt).toLocaleString()}
        {parent && <span> · parent: {parent.title.slice(0, 20)}</span>}
      </div>

      {/* Expanded Details */}
      {isExpanded && (
        <div style={{ marginTop: '0.5rem', borderTop: '1px solid #21262d', paddingTop: '0.5rem' }} onClick={(e) => e.stopPropagation()}>
          {task.description && (
            <div style={{ fontSize: '0.8rem', color: '#8b949e', marginBottom: '0.4rem', whiteSpace: 'pre-wrap' }}>
              {task.description}
            </div>
          )}

          {task.resultSummary && (
            <div style={{ fontSize: '0.8rem', marginBottom: '0.4rem' }}>
              <span style={{ color: '#8b949e' }}>Result: </span>
              <span style={{ color: '#c9d1d9' }}>{task.resultSummary}</span>
            </div>
          )}

          {task.dependencyIds && (
            <div style={{ fontSize: '0.75rem', color: '#8b949e', marginBottom: '0.25rem' }}>
              Depends on: {task.dependencyIds}
            </div>
          )}

          {task.assignedJobId && onSelectJob && (
            <button
              onClick={() => onSelectJob(task.assignedJobId!)}
              style={{ ...linkBtnStyle, fontSize: '0.8rem', marginBottom: '0.25rem' }}
            >
              🔗 View Job {task.assignedJobId}
            </button>
          )}

          {task.gitBranch && (
            <div style={{ fontSize: '0.75rem', color: '#8b949e', marginBottom: '0.25rem' }}>
              🌿 {task.gitBranch}
            </div>
          )}

          {children.length > 0 && (
            <div style={{ marginTop: '0.3rem' }}>
              <div style={{ fontSize: '0.75rem', color: '#8b949e', marginBottom: '0.2rem' }}>
                Children ({children.length}):
              </div>
              {children.map((c) => (
                <div key={c.id} style={{ fontSize: '0.75rem', color: '#58a6ff', paddingLeft: '0.5rem' }}>
                  ↳ {c.title} <StatusBadge status={c.status} />
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// --- Create Task Form ---

function CreateTaskForm({ onCreated }: { onCreated: () => void }) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [roleId, setRoleId] = useState('');
  const [mode, setMode] = useState('wait-for-human');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const req: CreateTaskRequest = { title, description };
      if (roleId) req.roleId = roleId;
      if (mode) req.mode = mode;
      await createTask(req);
      onCreated();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} style={{ marginBottom: '1rem', padding: '1rem', border: '1px solid #444', borderRadius: '8px' }}>
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Title</label>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Task title..." style={inputStyle} required />
      </div>
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Description</label>
        <textarea value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What should the agent do?" style={{ ...inputStyle, minHeight: '80px' }} required />
      </div>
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

// --- Shared Components ---

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    Pending: '#666',
    Ready: '#f59e0b',
    Assigned: '#22c55e',
    WaitingHuman: '#3b82f6',
    Completed: '#06b6d4',
    Failed: '#ef4444',
    Cancelled: '#888',
  };
  return (
    <span style={{ ...badgeBase, backgroundColor: colors[status] || '#666' }}>
      {status === 'WaitingHuman' ? 'Waiting' : status}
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

// --- Styles ---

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
};

const linkBtnStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  color: '#58a6ff',
  cursor: 'pointer',
  padding: 0,
  textDecoration: 'underline',
};
