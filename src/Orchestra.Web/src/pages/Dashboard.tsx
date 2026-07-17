import { useState, useEffect } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { fetchJobs, createJob, cancelJob, archiveJob, fetchCredentials, fetchModels, fetchDefaultBranch, fetchProjects, fetchRepos, DEFAULT_MODEL, type Job, type GitCredentialInfo, type Model, type Project, type Repo } from '../services/api';
import { usePolling } from '../hooks/usePolling';

const ROOT_PROJECT_ID = '000000000000';

const TERMINAL_STATUSES = new Set(['Completed', 'Failed', 'Cancelled']);

export function Dashboard() {
  const navigate = useNavigate();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const loadJobs = async () => {
    setJobs(await fetchJobs({ includeArchived: showArchived }));
  };

  usePolling(loadJobs, 5000, [showArchived]);

  const handleSelectJob = (id: string) => {
    navigate({ to: '/jobs/$jobId', params: { jobId: id } });
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <h2>Jobs</h2>
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85rem', color: '#8b949e', cursor: 'pointer', userSelect: 'none' }}>
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            Show archived
          </label>
          <button onClick={() => setShowForm(!showForm)}>
            {showForm ? 'Cancel' : '+ New Job'}
          </button>
        </div>
      </div>

      {showForm && <NewJobForm onCreated={() => { setShowForm(false); loadJobs(); }} />}

      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={th}>ID</th>
            <th style={th}>Prompt</th>
            <th style={th}>Task</th>
            <th style={th}>Model</th>
            <th style={th}>Status</th>
            <th style={th}>Created</th>
            <th style={th}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job.id} style={{ borderBottom: '1px solid #333' }}>
              <td style={td}>
                <button onClick={() => handleSelectJob(job.id)} style={linkBtn}>
                  {job.id}
                </button>
              </td>
              <td style={td}>{job.prompt.slice(0, 60)}{job.prompt.length > 60 ? '...' : ''}</td>
              <td style={td}>
                {job.taskId ? (
                  <a href={`/tasks?task=${job.taskId}`} style={{ color: '#58a6ff', cursor: 'pointer', textDecoration: 'none' }}>
                    {job.taskId.slice(0, 8)}...
                  </a>
                ) : (
                  <span style={{ color: '#6e7681' }}>—</span>
                )}
              </td>
              <td style={td}>{job.model}</td>
              <td style={td}><StatusBadge status={job.status} archived={job.isArchived} /></td>
              <td style={td}>{new Date(job.createdAt).toLocaleTimeString()}</td>
              <td style={td}>
                {['Queued', 'Provisioning', 'Running'].includes(job.status) && (
                  <button onClick={async () => { await cancelJob(job.id); loadJobs(); }}>Cancel</button>
                )}
                {TERMINAL_STATUSES.has(job.status) && !job.isArchived && (
                  <button onClick={async () => { await archiveJob(job.id); loadJobs(); }}>Archive</button>
                )}
              </td>
            </tr>
          ))}
          {jobs.length === 0 && (
            <tr><td colSpan={7} style={{ ...td, textAlign: 'center', color: '#888' }}>
              {showArchived ? 'No archived jobs' : 'No jobs yet'}
            </td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function StatusBadge({ status, archived }: { status: string; archived?: boolean }) {
  const colors: Record<string, string> = {
    Queued: '#666',
    Provisioning: '#f59e0b',
    Running: '#22c55e',
    Paused: '#3b82f6',
    WaitingHuman: '#f59e0b',
    Completed: '#06b6d4',
    Failed: '#ef4444',
    Cancelled: '#888',
  };
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
      <span style={{
        padding: '2px 8px',
        borderRadius: '4px',
        backgroundColor: colors[status] || '#666',
        color: '#fff',
        fontSize: '0.8rem',
      }}>
        {status === 'WaitingHuman' ? 'Needs input' : status}
      </span>
      {archived && (
        <span style={{
          padding: '2px 6px',
          borderRadius: '4px',
          backgroundColor: '#333',
          color: '#8b949e',
          fontSize: '0.75rem',
        }}>
          Archived
        </span>
      )}
    </span>
  );
}

function NewJobForm({ onCreated }: { onCreated: () => void }) {
  const [projectId, setProjectId] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [repoUrl, setRepoUrl] = useState('');
  const [prompt, setPrompt] = useState('');
  const [branch, setBranch] = useState('');
  const [detectedBranch, setDetectedBranch] = useState<string | null>(null);
  const [model, setModel] = useState('');
  const [credentialName, setCredentialName] = useState('');
  const [credentials, setCredentials] = useState<GitCredentialInfo[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scopedProjects = projects.filter((p) => p.id !== ROOT_PROJECT_ID);

  const applyProjectDefaults = (
    id: string,
    projectList: Project[],
    repoList: Repo[],
    modelList: Model[],
    resetRepoFields: boolean,
  ) => {
    const project = projectList.find((p) => p.id === id);
    if (!project) return;

    if (resetRepoFields) {
      const linked = project.repoIds?.length
        ? repoList.find((r) => r.id === project.repoIds[0])
        : undefined;
      if (linked) {
        setRepoUrl(linked.url);
        setBranch(linked.defaultBranch ?? project.branch ?? '');
        setCredentialName(linked.credentialName ?? '');
      } else if (project.repoUrl) {
        setRepoUrl(project.repoUrl);
        setBranch(project.branch ?? '');
      }
    }

    if (project.defaultModel) {
      setModel(project.defaultModel);
    } else if (modelList.length > 0) {
      const preferred = modelList.find((m) => m.id === DEFAULT_MODEL)
        ?? modelList.find((m) => m.id.toLowerCase().includes('deepseek'));
      setModel(preferred?.id ?? modelList[0].id);
    }
  };

  const handleProjectChange = (id: string) => {
    setProjectId(id);
    if (id) applyProjectDefaults(id, projects, repos, models, true);
  };

  useEffect(() => {
    Promise.all([fetchCredentials(), fetchModels(), fetchProjects(), fetchRepos()]).then(
      ([creds, ms, projectList, repoList]) => {
        setCredentials(creds);
        setModels(ms);
        setProjects(projectList);
        setRepos(repoList);

        const scoped = projectList.filter((p) => p.id !== ROOT_PROJECT_ID);
        const initial = scoped.length === 1 ? scoped[0].id : scoped.find((p) => p.name.includes('orchestra'))?.id ?? '';
        if (initial) {
          setProjectId(initial);
          applyProjectDefaults(initial, projectList, repoList, ms, true);
        } else if (ms.length > 0) {
          const preferred = ms.find((m) => m.id === DEFAULT_MODEL)
            ?? ms.find((m) => m.id.toLowerCase().includes('deepseek'));
          setModel(preferred?.id ?? ms[0].id);
        }
      },
    );
  }, []);

  // Auto-select credential based on repo URL type
  useEffect(() => {
    if (!repoUrl || credentials.length === 0) return;
    const isGithub = repoUrl.includes('github.com');
    const isAdo = repoUrl.includes('dev.azure.com') || repoUrl.includes('visualstudio.com');
    const matchType = isGithub ? 'github' : isAdo ? 'ado' : null;
    if (matchType) {
      const match = credentials.find(c => c.type === matchType);
      if (match && !credentialName) setCredentialName(match.name);
      // If current selection doesn't match, auto-switch
      if (match && credentialName) {
        const current = credentials.find(c => c.name === credentialName);
        if (current && current.type !== matchType) setCredentialName(match.name);
      }
    }
  }, [repoUrl, credentials]);

  // Preview discovered default branch when repo URL changes (unless user typed a branch)
  useEffect(() => {
    if (!repoUrl || branch.trim()) {
      setDetectedBranch(null);
      return;
    }
    const ctrl = new AbortController();
    fetchDefaultBranch(repoUrl, credentialName || undefined, ctrl.signal)
      .then((r) => setDetectedBranch(r.branch))
      .catch(() => setDetectedBranch(null));
    return () => ctrl.abort();
  }, [repoUrl, credentialName, branch]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (scopedProjects.length > 0 && !projectId) {
      setError('Select a project so the linked task is repo-scoped (not Unscoped).');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await createJob({
        repoUrl,
        prompt,
        branch: branch.trim() || undefined,
        model,
        credentialName: credentialName || undefined,
        projectId: projectId || undefined,
        title: prompt.trim().slice(0, 80) || 'Ad-hoc job',
        description: prompt,
      });
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create job');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} style={{ marginBottom: '1.5rem', padding: '1rem', border: '1px solid #444', borderRadius: '8px' }}>
      {error && <div style={{ color: '#f85149', marginBottom: '0.5rem', fontSize: '0.85rem' }}>{error}</div>}
      {scopedProjects.length > 0 ? (
        <div style={{ marginBottom: '0.5rem' }}>
          <label>Project</label>
          <select
            value={projectId}
            onChange={(e) => handleProjectChange(e.target.value)}
            style={input}
            required
          >
            <option value="">Select a project…</option>
            {scopedProjects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
      ) : (
        <div style={{ marginBottom: '0.75rem', color: '#f59e0b', fontSize: '0.85rem' }}>
          No repo-backed projects yet — <a href="/projects" style={{ color: '#58a6ff' }}>create one on Projects</a> to avoid Unscoped ad-hoc tasks.
        </div>
      )}
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Repo URL</label>
        <input
          value={repoUrl}
          onChange={(e) => setRepoUrl(e.target.value)}
          placeholder="https://github.com/org/repo"
          style={input}
          required
        />
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
        <div style={{ flex: 1 }}>
          <label>
            Branch
            {!branch.trim() && detectedBranch && (
              <span style={{ marginLeft: '0.5rem', color: '#9ca3af', fontWeight: 'normal' }}>
                (detected: {detectedBranch})
              </span>
            )}
          </label>
          <input
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder="default (auto-detect)"
            style={input}
          />
        </div>
        <div style={{ flex: 1 }}>
          <label>Git Credential</label>
          <select value={credentialName} onChange={(e) => setCredentialName(e.target.value)} style={input}>
            <option value="">None (public repo)</option>
            {credentials.map((c) => (
              <option key={c.name} value={c.name}>
                {c.name} ({c.type})
              </option>
            ))}
          </select>
        </div>
      </div>
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Task</label>
        <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe the task..." style={{ ...input, minHeight: '80px' }} required />
      </div>
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Model</label>
        <select value={model} onChange={(e) => setModel(e.target.value)} style={input}>
          {models.length === 0 && <option value="">Loading models...</option>}
          {models.map(m => (
            <option key={m.id} value={m.id}>{m.name} ({m.provider})</option>
          ))}
        </select>
      </div>
      <button type="submit" disabled={submitting}>
        {submitting ? 'Submitting...' : 'Submit Job'}
      </button>
    </form>
  );
}

const th: React.CSSProperties = { textAlign: 'left', padding: '8px', borderBottom: '2px solid #444' };
const td: React.CSSProperties = { padding: '8px' };
const input: React.CSSProperties = { width: '100%', padding: '6px', marginTop: '4px', backgroundColor: '#1a1a1a', color: '#fff', border: '1px solid #444', borderRadius: '4px' };
const linkBtn: React.CSSProperties = { background: 'none', border: 'none', color: '#60a5fa', cursor: 'pointer', padding: 0, textDecoration: 'underline' };
