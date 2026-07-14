import { useEffect, useState } from 'react';
import {
  createRepo, deleteRepo, fetchCredentials, fetchRepos, updateRepo, verifyRepo,
  type GitCredentialInfo, type Repo,
} from '../services/api';

export function ReposPage() {
  const [repos, setRepos] = useState<Repo[]>([]);
  const [credentials, setCredentials] = useState<GitCredentialInfo[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Repo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<Record<string, string>>({});

  const load = async () => setRepos(await fetchRepos());

  useEffect(() => {
    load();
    fetchCredentials().then(setCredentials);
  }, []);

  const handleVerify = async (repo: Repo) => {
    setVerifyResult((v) => ({ ...v, [repo.id]: '…' }));
    try {
      const r = await verifyRepo(repo.id);
      setVerifyResult((v) => ({ ...v, [repo.id]: `✓ ${r.branch}` }));
    } catch (e) {
      setVerifyResult((v) => ({ ...v, [repo.id]: `✗ ${(e as Error).message}` }));
    }
  };

  const handleDelete = async (repo: Repo) => {
    if (!confirm(`Delete repo "${repo.name}"?`)) return;
    setError(null);
    try {
      await deleteRepo(repo.id);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
        <div>
          <h2 style={{ marginBottom: '0.25rem' }}>Repos</h2>
          <span style={{ color: '#8b949e', fontSize: '0.85rem' }}>
            Registry of clonable repositories — define a URL and credential once, reference it from projects.
          </span>
        </div>
        <button onClick={() => { setEditing(null); setShowForm(!showForm); }}>
          {showForm ? 'Cancel' : '+ New Repo'}
        </button>
      </div>

      {error && <div style={errorBox}>{error}</div>}

      {(showForm || editing) && (
        <RepoForm
          key={editing?.id ?? 'new'}
          repo={editing}
          credentials={credentials}
          onDone={() => { setShowForm(false); setEditing(null); load(); }}
        />
      )}

      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={th}>Name</th>
            <th style={th}>URL</th>
            <th style={th}>Default branch</th>
            <th style={th}>Provider</th>
            <th style={th}>Credential</th>
            <th style={th}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {repos.map((repo) => (
            <tr key={repo.id} style={{ borderBottom: '1px solid #333' }}>
              <td style={td}>
                <div style={{ fontWeight: 600 }}>{repo.name}</div>
                {repo.description && (
                  <div style={{ color: '#8b949e', fontSize: '0.8rem' }}>{repo.description}</div>
                )}
              </td>
              <td style={{ ...td, fontFamily: 'monospace', fontSize: '0.85rem' }}>{repo.url}</td>
              <td style={td}>{repo.defaultBranch}</td>
              <td style={td}>{repo.provider}</td>
              <td style={td}>{repo.credentialName || <span style={{ color: '#6e7681' }}>auto (by host)</span>}</td>
              <td style={td}>
                <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                  <button onClick={() => { setShowForm(false); setEditing(repo); }}>Edit</button>
                  <button onClick={() => handleVerify(repo)}>Verify</button>
                  <button onClick={() => handleDelete(repo)}>Delete</button>
                  {verifyResult[repo.id] && (
                    <span style={{
                      fontSize: '0.8rem',
                      color: verifyResult[repo.id].startsWith('✓') ? '#22c55e'
                        : verifyResult[repo.id] === '…' ? '#8b949e' : '#ef4444',
                      maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                    }}>
                      {verifyResult[repo.id]}
                    </span>
                  )}
                </div>
              </td>
            </tr>
          ))}
          {repos.length === 0 && (
            <tr><td colSpan={6} style={{ ...td, textAlign: 'center', color: '#888' }}>
              No repos registered yet
            </td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function RepoForm({ repo, credentials, onDone }: {
  repo: Repo | null;
  credentials: GitCredentialInfo[];
  onDone: () => void;
}) {
  const [name, setName] = useState(repo?.name ?? '');
  const [url, setUrl] = useState(repo?.url ?? '');
  const [defaultBranch, setDefaultBranch] = useState(repo?.defaultBranch ?? '');
  const [credentialName, setCredentialName] = useState(repo?.credentialName ?? '');
  const [description, setDescription] = useState(repo?.description ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      if (repo) {
        await updateRepo(repo.id, {
          name: name.trim() || undefined,
          url: url.trim() || undefined,
          defaultBranch: defaultBranch.trim() || undefined,
          credentialName, // empty string clears back to host inference
          description,
        });
      } else {
        await createRepo({
          name: name.trim() || undefined,
          url: url.trim(),
          defaultBranch: defaultBranch.trim() || undefined,
          credentialName: credentialName || undefined,
          description: description.trim() || undefined,
        });
      }
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} style={{ marginBottom: '1.5rem', padding: '1rem', border: '1px solid #444', borderRadius: '8px' }}>
      <h3 style={{ marginTop: 0 }}>{repo ? `Edit ${repo.name}` : 'New Repo'}</h3>
      {error && <div style={errorBox}>{error}</div>}
      <div style={{ marginBottom: '0.5rem' }}>
        <label>Clone URL</label>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/org/repo" style={input} required />
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem' }}>
        <div style={{ flex: 1 }}>
          <label>Name (slug — also the checkout folder)</label>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="derived from URL if empty" style={input} />
        </div>
        <div style={{ flex: 1 }}>
          <label>Default branch</label>
          <input value={defaultBranch} onChange={(e) => setDefaultBranch(e.target.value)} placeholder="auto-detect" style={input} />
        </div>
        <div style={{ flex: 1 }}>
          <label>Credential</label>
          <select value={credentialName} onChange={(e) => setCredentialName(e.target.value)} style={input}>
            <option value="">Auto (match by host)</option>
            {credentials.map((c) => (
              <option key={c.name} value={c.name}>{c.name} ({c.type})</option>
            ))}
          </select>
        </div>
      </div>
      <div style={{ marginBottom: '0.75rem' }}>
        <label>Description (shown to agents — what is this repo for?)</label>
        <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Order microservice — REST API + workers" style={input} />
      </div>
      <button type="submit" disabled={submitting}>
        {submitting ? 'Saving…' : repo ? 'Save changes' : 'Register repo'}
      </button>
    </form>
  );
}

const th: React.CSSProperties = { textAlign: 'left', padding: '8px', borderBottom: '2px solid #444' };
const td: React.CSSProperties = { padding: '8px' };
const input: React.CSSProperties = { width: '100%', padding: '6px', marginTop: '4px', backgroundColor: '#1a1a1a', color: '#fff', border: '1px solid #444', borderRadius: '4px' };
const errorBox: React.CSSProperties = { marginBottom: '0.75rem', padding: '0.5rem 0.75rem', border: '1px solid #f85149', borderRadius: '6px', color: '#f85149', fontSize: '0.85rem' };
