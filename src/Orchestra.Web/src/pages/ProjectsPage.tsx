import { useEffect, useState } from 'react';
import {
  createProject, fetchModels, fetchProjects, fetchProjectUsage, fetchRepos, formatCost, updateProject,
  type Model, type Project, type Repo,
} from '../services/api';

const ROOT_PROJECT_ID = '000000000000';

export function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [costByProject, setCostByProject] = useState<Record<string, number>>({});

  const load = async () => {
    const list = await fetchProjects();
    setProjects(list);
    const totals = await Promise.all(list.map((p) => fetchProjectUsage(p.id).catch(() => null)));
    setCostByProject(Object.fromEntries(
      list.map((p, i) => [p.id, Number(totals[i]?.costUsd ?? 0)]),
    ));
  };

  useEffect(() => {
    load();
    fetchRepos().then(setRepos);
    fetchModels().then(setModels);
  }, []);

  const repoName = (id: string) => repos.find((r) => r.id === id)?.name ?? id;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <div>
          <h2 style={{ marginBottom: '0.25rem' }}>Projects</h2>
          <span style={{ color: '#8b949e', fontSize: '0.85rem' }}>
            Business-level groupings — each project links the repos its agents work in.
          </span>
        </div>
        <button onClick={() => { setEditing(null); setShowForm(!showForm); }}>
          {showForm ? 'Cancel' : '+ New Project'}
        </button>
      </div>

      {(showForm || editing) && (
        <ProjectForm
          key={editing?.id ?? 'new'}
          project={editing}
          repos={repos}
          models={models}
          onDone={() => { setShowForm(false); setEditing(null); load(); }}
        />
      )}

      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={th}>Name</th>
            <th style={th}>Repos</th>
            <th style={th}>Default model</th>
            <th style={th}>Default mode</th>
            <th style={th}>Cost</th>
            <th style={th}>Created</th>
            <th style={th}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {projects.map((p) => (
            <tr key={p.id} style={{ borderBottom: '1px solid #333' }}>
              <td style={{ ...td, fontWeight: 600 }}>
                {p.name}
                {p.id === ROOT_PROJECT_ID && (
                  <span style={{ marginLeft: '0.5rem', color: '#6e7681', fontWeight: 400, fontSize: '0.8rem' }}>
                    (default for unassigned tasks)
                  </span>
                )}
              </td>
              <td style={td}>
                {p.repoIds.length > 0 ? (
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                    {p.repoIds.map((id) => (
                      <span key={id} style={chip}>{repoName(id)}</span>
                    ))}
                  </div>
                ) : p.repoUrl ? (
                  <span style={{ fontFamily: 'monospace', fontSize: '0.8rem', color: '#8b949e' }}>{p.repoUrl}</span>
                ) : (
                  <span style={{ color: '#6e7681' }}>none</span>
                )}
              </td>
              <td style={td}>{p.defaultModel}</td>
              <td style={td}>{p.defaultMode}</td>
              <td style={td}>{formatCost(costByProject[p.id])}</td>
              <td style={td}>{new Date(p.createdAt).toLocaleDateString()}</td>
              <td style={td}>
                {p.id !== ROOT_PROJECT_ID && (
                  <button onClick={() => { setShowForm(false); setEditing(p); }}>Edit</button>
                )}
              </td>
            </tr>
          ))}
          {projects.length === 0 && (
            <tr><td colSpan={7} style={{ ...td, textAlign: 'center', color: '#888' }}>No projects yet</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function ProjectForm({ project, repos, models, onDone }: {
  project: Project | null;
  repos: Repo[];
  models: Model[];
  onDone: () => void;
}) {
  const [name, setName] = useState(project?.name ?? '');
  const [repoIds, setRepoIds] = useState<string[]>(project?.repoIds ?? []);
  const [defaultModel, setDefaultModel] = useState(project?.defaultModel ?? '');
  const [defaultMode, setDefaultMode] = useState(project?.defaultMode ?? 'wait-for-human');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleRepo = (id: string) =>
    setRepoIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const req = {
        name: name.trim(),
        repoIds,
        defaultModel: defaultModel || undefined,
        defaultMode,
      };
      if (project) await updateProject(project.id, req);
      else await createProject(req);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} style={{ marginBottom: '1.5rem', padding: '1rem', border: '1px solid #444', borderRadius: '8px' }}>
      <h3 style={{ marginTop: 0 }}>{project ? `Edit ${project.name}` : 'New Project'}</h3>
      {error && (
        <div style={{ marginBottom: '0.75rem', padding: '0.5rem 0.75rem', border: '1px solid #f85149', borderRadius: '6px', color: '#f85149', fontSize: '0.85rem' }}>
          {error}
        </div>
      )}
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Name</label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Checkout revamp" style={input} required />
      </div>
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Repos (agents clone these when tasks run)</label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '4px' }}>
          {repos.map((r) => {
            const selected = repoIds.includes(r.id);
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => toggleRepo(r.id)}
                title={r.url}
                style={{
                  ...chip,
                  cursor: 'pointer',
                  border: selected ? '1px solid #58a6ff' : '1px solid #444',
                  backgroundColor: selected ? '#0d419d' : '#1a1a1a',
                  color: selected ? '#c9d1d9' : '#8b949e',
                }}
              >
                {selected ? '✓ ' : ''}{r.name}
              </button>
            );
          })}
          {repos.length === 0 && (
            <span style={{ color: '#8b949e', fontSize: '0.85rem' }}>
              No repos registered — add them on the Repos tab first.
            </span>
          )}
        </div>
        {repoIds.length > 1 && (
          <div style={{ color: '#d29922', fontSize: '0.8rem', marginTop: '0.35rem' }}>
            Multiple repos linked — jobs currently clone the first one; multi-repo jobs are coming.
          </div>
        )}
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
        <div style={{ flex: 1 }}>
          <label>Default model</label>
          <select value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)} style={input}>
            <option value="">Platform default</option>
            {models.map((m) => (
              <option key={m.id} value={m.id}>{m.name} ({m.provider})</option>
            ))}
          </select>
        </div>
        <div style={{ flex: 1 }}>
          <label>Default mode</label>
          <select value={defaultMode} onChange={(e) => setDefaultMode(e.target.value)} style={input}>
            <option value="wait-for-human">wait-for-human</option>
            <option value="auto-continue">auto-continue</option>
          </select>
        </div>
      </div>
      <button type="submit" disabled={submitting}>
        {submitting ? 'Saving…' : project ? 'Save changes' : 'Create project'}
      </button>
    </form>
  );
}

const th: React.CSSProperties = { textAlign: 'left', padding: '8px', borderBottom: '2px solid #444' };
const td: React.CSSProperties = { padding: '8px' };
const input: React.CSSProperties = { width: '100%', padding: '6px', marginTop: '4px', backgroundColor: '#1a1a1a', color: '#fff', border: '1px solid #444', borderRadius: '4px' };
const chip: React.CSSProperties = { padding: '2px 10px', borderRadius: '12px', backgroundColor: '#21262d', border: '1px solid #30363d', fontSize: '0.8rem', color: '#c9d1d9' };
