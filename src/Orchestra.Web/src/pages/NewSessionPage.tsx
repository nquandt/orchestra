import { useEffect, useState } from 'react';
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
  const [selectedRepoIds, setSelectedRepoIds] = useState<string[]>([]);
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

  const hasRepo = selectedRepoIds.length > 0;

  const toggleRepo = (id: string) => {
    setSelectedRepoIds((prev) => (prev.includes(id) ? prev.filter((r) => r !== id) : [...prev, id]));
  };

  const handleProjectChange = (id: string) => {
    setProjectId(id);
    const project = projects.find((p) => p.id === id);
    if (!project) return;
    if (project.defaultModel) setModel(project.defaultModel);
    if (project.repoIds.length > 0) setSelectedRepoIds(project.repoIds); // pre-fill the whole repo set
  };

  const handleCreate = async () => {
    setCreating(true);
    setError(null);
    try {
      const session = await createSession({
        repoIds: selectedRepoIds,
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
          <label style={labelStyle}>
            Repositories {hasRepo ? `(${selectedRepoIds.length} selected)` : '— none selected = chat-only session'}
          </label>
          <div style={{ ...inputStyle, maxHeight: 180, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            {repos.length === 0 && <span style={{ color: '#6e7681', fontSize: '0.8rem' }}>No repos registered — add some on the Repos page.</span>}
            {repos.map((r) => (
              <label key={r.id} style={{ display: 'flex', gap: '0.4rem', alignItems: 'baseline', cursor: 'pointer', fontSize: '0.85rem' }}>
                <input type="checkbox" checked={selectedRepoIds.includes(r.id)} onChange={() => toggleRepo(r.id)} />
                <span>{r.name}</span>
                {r.description && <span style={{ color: '#6e7681', fontSize: '0.75rem' }}>— {r.description}</span>}
              </label>
            ))}
          </div>
          {selectedRepoIds.length > 1 && (
            <span style={{ fontSize: '0.75rem', color: '#6e7681' }}>
              Multi-repo: the agent works all selected repos on one branch; a PR opens per changed repo.
            </span>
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
