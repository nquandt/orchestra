import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import {
  createSession,
  fetchModels,
  fetchProjects,
  fetchRepos,
  DEFAULT_MODEL,
  type Model,
  type Project,
  type Repo,
} from '../services/api';

function defaultBranchName(): string {
  const ts = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `remote/${ts.getFullYear()}${pad(ts.getMonth() + 1)}${pad(ts.getDate())}-${pad(ts.getHours())}${pad(ts.getMinutes())}${pad(ts.getSeconds())}`;
}

const NO_REPO = '__none__';

/**
 * Start an interactive session from the portal (web-portal-agent.md Phase W3):
 * pick a registry repo (a project pre-fills it) or none for a chat-only agent.
 */
export function NewSessionPage() {
  const navigate = useNavigate();
  const [projects, setProjects] = useState<Project[]>([]);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [models, setModels] = useState<Model[]>([]);

  const [projectId, setProjectId] = useState('');
  const [repoId, setRepoId] = useState<string>(NO_REPO);
  const [branch, setBranch] = useState(defaultBranchName);
  const [model, setModel] = useState(DEFAULT_MODEL);
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchProjects().then(setProjects).catch(() => undefined);
    fetchRepos().then(setRepos).catch(() => undefined);
    fetchModels().then(setModels).catch(() => undefined);
  }, []);

  const hasRepo = repoId !== NO_REPO;
  const selectedRepo = useMemo(() => repos.find((r) => r.id === repoId), [repos, repoId]);

  const handleProjectChange = (id: string) => {
    setProjectId(id);
    const project = projects.find((p) => p.id === id);
    if (!project) return;
    if (project.defaultModel) setModel(project.defaultModel);
    if (project.repoIds.length > 0) setRepoId(project.repoIds[0]); // repo set → first repo until multi-repo lands
  };

  const handleCreate = async () => {
    setCreating(true);
    setError(null);
    try {
      const session = await createSession({
        repoIds: hasRepo ? [repoId] : [],
        branch: hasRepo ? branch.trim() : undefined,
        prompt: prompt.trim() || undefined,
        model,
        projectId: projectId || undefined,
        title: title.trim() || undefined,
      });
      navigate({ to: '/sessions/$sessionId', params: { sessionId: session.id } });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCreating(false);
    }
  };

  const canCreate = !creating && (!hasRepo || !!branch.trim());

  const fieldStyle = { display: 'flex', flexDirection: 'column' as const, gap: '0.3rem' };
  const labelStyle = { fontSize: '0.8rem', color: '#8b949e' };
  const inputStyle = {
    padding: '8px', backgroundColor: '#161b22', color: '#c9d1d9',
    border: '1px solid #30363d', borderRadius: 6, fontSize: '0.9rem',
  };

  return (
    <div style={{ maxWidth: 640 }}>
      <h2 style={{ fontSize: '1.1rem', marginTop: 0 }}>New session</h2>
      <p style={{ color: '#8b949e', fontSize: '0.85rem', marginTop: '-0.4rem' }}>
        Starts an interactive agent on a cloud sandbox. Pick a repo to work on code
        (the agent commits to the branch every turn), or no repo for a chat-only session.
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
        <div style={fieldStyle}>
          <label style={labelStyle}>Project (optional — pre-fills repo and model)</label>
          <select value={projectId} onChange={(e) => handleProjectChange(e.target.value)} style={inputStyle}>
            <option value="">—</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>

        <div style={fieldStyle}>
          <label style={labelStyle}>Repository</label>
          <select value={repoId} onChange={(e) => setRepoId(e.target.value)} style={inputStyle}>
            <option value={NO_REPO}>No repository — chat-only session</option>
            {repos.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.url})</option>)}
          </select>
          {selectedRepo?.description && (
            <span style={{ fontSize: '0.75rem', color: '#6e7681' }}>{selectedRepo.description}</span>
          )}
        </div>

        {hasRepo && (
          <div style={fieldStyle}>
            <label style={labelStyle}>Session branch (created from the trunk if it doesn't exist; never the default branch)</label>
            <input value={branch} onChange={(e) => setBranch(e.target.value)} style={{ ...inputStyle, fontFamily: 'monospace' }} />
          </div>
        )}

        <div style={fieldStyle}>
          <label style={labelStyle}>Model</label>
          <select value={model} onChange={(e) => setModel(e.target.value)} style={inputStyle}>
            {!models.some((m) => m.id === model) && <option value={model}>{model}</option>}
            {models.map((m) => <option key={m.id} value={m.id}>{m.name || m.id}</option>)}
          </select>
        </div>

        <div style={fieldStyle}>
          <label style={labelStyle}>Title (optional)</label>
          <input value={title} onChange={(e) => setTitle(e.target.value)} style={inputStyle} placeholder={hasRepo ? `Remote session on ${branch}` : 'Chat session (no repo)'} />
        </div>

        <div style={fieldStyle}>
          <label style={labelStyle}>Opening message (optional — leave empty to start with a blank chat)</label>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            style={{ ...inputStyle, resize: 'vertical' }}
            placeholder="What should the agent start on?"
          />
        </div>

        {error && <div style={{ color: '#f85149', fontSize: '0.85rem' }}>{error}</div>}

        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button
            onClick={handleCreate}
            disabled={!canCreate}
            style={{ backgroundColor: '#1f6feb', padding: '8px 20px' }}
          >
            {creating ? 'Starting…' : 'Start session'}
          </button>
          <button onClick={() => navigate({ to: '/sessions', search: {} })} disabled={creating}>Cancel</button>
        </div>
      </div>
    </div>
  );
}
