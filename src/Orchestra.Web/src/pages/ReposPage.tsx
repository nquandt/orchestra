import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GitBranch, Plus } from 'lucide-react';
import {
  createRepo,
  deleteRepo,
  updateRepo,
  verifyRepo,
  type GitCredentialInfo,
  type Repo,
} from '../services/api';
import { qk, useCredentials, useRepos } from '../hooks/queries';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Select,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '../components/ui';

export function ReposPage() {
  const queryClient = useQueryClient();
  const { data: repos, isLoading, error } = useRepos();
  const { data: credentials = [] } = useCredentials();
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Repo | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Repo | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [verifyResult, setVerifyResult] = useState<Record<string, string>>({});

  const reload = () => queryClient.invalidateQueries({ queryKey: qk.repos });

  const handleVerify = async (repo: Repo) => {
    setVerifyResult((v) => ({ ...v, [repo.id]: '…' }));
    try {
      const r = await verifyRepo(repo.id);
      setVerifyResult((v) => ({ ...v, [repo.id]: `ok · ${r.branch}` }));
    } catch (e) {
      setVerifyResult((v) => ({ ...v, [repo.id]: `failed · ${(e as Error).message}` }));
    }
  };

  const handleDelete = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    setActionError(null);
    try {
      await deleteRepo(confirmDelete.id);
      setConfirmDelete(null);
      reload();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Repos"
        description="Registry of clonable repositories — define a URL and credential once, reference it from projects."
        actions={
          <Button
            onClick={() => {
              setEditing(null);
              setShowForm((v) => !v);
            }}
            variant={showForm ? 'ghost' : 'default'}
          >
            {showForm ? (
              'Cancel'
            ) : (
              <>
                <Plus />
                New repo
              </>
            )}
          </Button>
        }
      />

      {error && (
        <Alert className="mb-4" title="Could not load repos">
          {error.message}
        </Alert>
      )}
      {actionError && (
        <Alert className="mb-4" onDismiss={() => setActionError(null)}>
          {actionError}
        </Alert>
      )}

      {(showForm || editing) && (
        <RepoForm
          key={editing?.id ?? 'new'}
          repo={editing}
          credentials={credentials}
          onDone={() => {
            setShowForm(false);
            setEditing(null);
            reload();
          }}
        />
      )}

      {isLoading && <LoadingState label="Loading repos…" />}

      {repos?.length === 0 && !showForm && (
        <EmptyState
          icon={<GitBranch />}
          title="No repos registered yet"
          description="Register a repository so projects and sessions can clone it without re-entering the URL and credential."
          action={
            <Button variant="outline" onClick={() => setShowForm(true)}>
              <Plus />
              New repo
            </Button>
          }
        />
      )}

      {!!repos?.length && (
        <Table>
          <THead>
            <TR className="hover:bg-transparent">
              <TH>Name</TH>
              <TH>URL</TH>
              <TH>Default branch</TH>
              <TH>Provider</TH>
              <TH>Credential</TH>
              <TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {repos.map((repo) => {
              const result = verifyResult[repo.id];
              return (
                <TR key={repo.id}>
                  <TD>
                    <div className="font-medium">{repo.name}</div>
                    {repo.description && (
                      <div className="text-xs text-muted-foreground">{repo.description}</div>
                    )}
                  </TD>
                  <TD className="max-w-80 truncate font-mono text-xs">{repo.url}</TD>
                  <TD className="font-mono text-xs">{repo.defaultBranch}</TD>
                  <TD className="text-muted-foreground">{repo.provider}</TD>
                  <TD className="text-muted-foreground">
                    {repo.credentialName || (
                      <span className="text-muted-foreground/60">auto (by host)</span>
                    )}
                  </TD>
                  <TD>
                    <div className="flex items-center justify-end gap-1.5">
                      {result && (
                        <Badge
                          variant={
                            result.startsWith('ok')
                              ? 'success'
                              : result === '…'
                                ? 'outline'
                                : 'destructive'
                          }
                          className="max-w-64 truncate"
                          title={result}
                        >
                          {result}
                        </Badge>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setShowForm(false);
                          setEditing(repo);
                        }}
                      >
                        Edit
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => handleVerify(repo)}>
                        Verify
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        onClick={() => setConfirmDelete(repo)}
                      >
                        Delete
                      </Button>
                    </div>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      )}

      <ConfirmDialog
        open={confirmDelete !== null}
        onOpenChange={(open) => !open && setConfirmDelete(null)}
        title={`Delete "${confirmDelete?.name}"?`}
        description="The repository itself is untouched — this only removes it from Orchestra's registry. Projects referencing it will lose the reference."
        confirmLabel="Delete repo"
        destructive
        busy={deleting}
        onConfirm={handleDelete}
      />
    </>
  );
}

function RepoForm({
  repo,
  credentials,
  onDone,
}: {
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
    <Card className="mb-6">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3 p-4">
        <h2 className="text-sm font-semibold">{repo ? `Edit ${repo.name}` : 'New repo'}</h2>
        {error && <Alert onDismiss={() => setError(null)}>{error}</Alert>}

        <Field label="Clone URL">
          <Input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/org/repo"
            required
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name (slug — also the checkout folder)">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="derived from URL if empty"
            />
          </Field>
          <Field label="Default branch">
            <Input
              value={defaultBranch}
              onChange={(e) => setDefaultBranch(e.target.value)}
              placeholder="auto-detect"
            />
          </Field>
          <Field label="Credential">
            <Select value={credentialName} onChange={(e) => setCredentialName(e.target.value)}>
              <option value="">Auto (match by host)</option>
              {credentials.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.type})
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <Field label="Description (shown to agents — what is this repo for?)">
          <Input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="e.g. Order microservice — REST API + workers"
          />
        </Field>

        <div>
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Saving…' : repo ? 'Save changes' : 'Register repo'}
          </Button>
        </div>
      </form>
    </Card>
  );
}
