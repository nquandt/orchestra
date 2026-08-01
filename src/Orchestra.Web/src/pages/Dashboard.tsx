import { useEffect, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Bot, Plus } from 'lucide-react';
import {
  archiveJob,
  cancelJob,
  createJob,
  DEFAULT_MODEL,
  fetchDefaultBranch,
  type GitCredentialInfo,
  type Model,
  type Project,
  type Repo,
} from '../services/api';
import { qk, useCredentials, useJobs, useModels, useProjects, useRepos } from '../hooks/queries';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Select,
  Table,
  TBody,
  TD,
  Textarea,
  TH,
  THead,
  TR,
  type BadgeProps,
} from '../components/ui';

const ROOT_PROJECT_ID = '000000000000';
const TERMINAL_STATUSES = new Set(['Completed', 'Failed', 'Cancelled']);
const CANCELLABLE = new Set(['Queued', 'Provisioning', 'Running']);

const TONE: Record<string, BadgeProps['variant']> = {
  Queued: 'outline',
  Provisioning: 'warning',
  Running: 'success',
  Paused: 'info',
  WaitingHuman: 'warning',
  Completed: 'info',
  Failed: 'destructive',
  Cancelled: 'default',
};

function StatusBadge({ status, archived }: { status: string; archived?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Badge variant={TONE[status] ?? 'default'}>
        {status === 'WaitingHuman' ? 'Needs input' : status}
      </Badge>
      {archived && <Badge variant="outline">Archived</Badge>}
    </span>
  );
}

export function Dashboard() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const { data: jobs, isLoading, error } = useJobs(showArchived);

  const reload = () => queryClient.invalidateQueries({ queryKey: ['jobs'] });

  const guard = async (fn: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await fn();
      reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <>
      <PageHeader
        title="Jobs"
        description="Autonomous agent runs — provisioned, executed and closed without a human at the keyboard."
        actions={
          <>
            <label className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
              />
              Show archived
            </label>
            <Button
              variant={showForm ? 'ghost' : 'default'}
              onClick={() => setShowForm((v) => !v)}
            >
              {showForm ? (
                'Cancel'
              ) : (
                <>
                  <Plus />
                  New job
                </>
              )}
            </Button>
          </>
        }
      />

      {error && (
        <Alert className="mb-4" title="Could not load jobs">
          {error.message}
        </Alert>
      )}
      {actionError && (
        <Alert className="mb-4" onDismiss={() => setActionError(null)}>
          {actionError}
        </Alert>
      )}

      {showForm && (
        <NewJobForm
          onCreated={() => {
            setShowForm(false);
            reload();
          }}
        />
      )}

      {isLoading && <LoadingState label="Loading jobs…" />}

      {jobs?.length === 0 && !showForm && (
        <EmptyState
          icon={<Bot />}
          title={showArchived ? 'No archived jobs' : 'No jobs yet'}
          description="A job runs an agent unattended against a repo and opens a pull request when it is done."
          action={
            !showArchived && (
              <Button variant="outline" onClick={() => setShowForm(true)}>
                <Plus />
                New job
              </Button>
            )
          }
        />
      )}

      {!!jobs?.length && (
        <Table>
          <THead>
            <TR className="hover:bg-transparent">
              <TH>ID</TH>
              <TH>Prompt</TH>
              <TH>Task</TH>
              <TH>Model</TH>
              <TH>Status</TH>
              <TH>Created</TH>
              <TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {jobs.map((job) => (
              <TR key={job.id}>
                <TD>
                  <Link
                    to="/jobs/$jobId"
                    params={{ jobId: job.id }}
                    className="font-mono text-primary hover:underline"
                  >
                    {job.id.slice(0, 12)}
                  </Link>
                </TD>
                <TD className="max-w-96 truncate text-muted-foreground" title={job.prompt}>
                  {job.prompt}
                </TD>
                <TD>
                  {job.taskId ? (
                    <Link
                      to="/tasks"
                      search={{ task: job.taskId }}
                      className="font-mono text-xs text-primary hover:underline"
                    >
                      {job.taskId.slice(0, 8)}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground/60">—</span>
                  )}
                </TD>
                <TD className="text-muted-foreground">{job.model}</TD>
                <TD>
                  <StatusBadge status={job.status} archived={job.isArchived} />
                </TD>
                <TD className="whitespace-nowrap text-xs text-muted-foreground">
                  {new Date(job.createdAt).toLocaleTimeString()}
                </TD>
                <TD className="text-right">
                  {CANCELLABLE.has(job.status) && (
                    <Button size="sm" variant="ghost" onClick={() => guard(() => cancelJob(job.id))}>
                      Cancel
                    </Button>
                  )}
                  {TERMINAL_STATUSES.has(job.status) && !job.isArchived && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => guard(() => archiveJob(job.id))}
                    >
                      Archive
                    </Button>
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </>
  );
}

function NewJobForm({ onCreated }: { onCreated: () => void }) {
  const { data: projects = [] } = useProjects();
  const { data: repos = [] } = useRepos();
  const { data: models = [] } = useModels();
  const { data: credentials = [] } = useCredentials();

  const [projectId, setProjectId] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [prompt, setPrompt] = useState('');
  const [branch, setBranch] = useState('');
  const [detectedBranch, setDetectedBranch] = useState<string | null>(null);
  const [model, setModel] = useState('');
  const [credentialName, setCredentialName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [initialised, setInitialised] = useState(false);

  const scopedProjects = projects.filter((p) => p.id !== ROOT_PROJECT_ID);

  const applyProjectDefaults = (
    id: string,
    projectList: Project[],
    repoList: Repo[],
    modelList: Model[],
  ) => {
    const project = projectList.find((p) => p.id === id);
    if (!project) return;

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

    if (project.defaultModel) {
      setModel(project.defaultModel);
    } else if (modelList.length > 0) {
      const preferred =
        modelList.find((m) => m.id === DEFAULT_MODEL) ??
        modelList.find((m) => m.id.toLowerCase().includes('deepseek'));
      setModel(preferred?.id ?? modelList[0].id);
    }
  };

  const handleProjectChange = (id: string) => {
    setProjectId(id);
    if (id) applyProjectDefaults(id, projects, repos, models);
  };

  // Seed the form once the reference data has arrived. Guarded by `initialised`
  // rather than an empty dependency list because the queries resolve after mount.
  useEffect(() => {
    if (initialised || models.length === 0) return;
    setInitialised(true);
    const scoped = projects.filter((p) => p.id !== ROOT_PROJECT_ID);
    const initial =
      scoped.length === 1
        ? scoped[0].id
        : (scoped.find((p) => p.name.includes('orchestra'))?.id ?? '');
    if (initial) {
      setProjectId(initial);
      applyProjectDefaults(initial, projects, repos, models);
    } else {
      const preferred =
        models.find((m) => m.id === DEFAULT_MODEL) ??
        models.find((m) => m.id.toLowerCase().includes('deepseek'));
      setModel(preferred?.id ?? models[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialised, projects, repos, models]);

  // Auto-select a credential matching the repo host.
  useEffect(() => {
    if (!repoUrl || credentials.length === 0) return;
    const isGithub = repoUrl.includes('github.com');
    const isAdo = repoUrl.includes('dev.azure.com') || repoUrl.includes('visualstudio.com');
    const matchType = isGithub ? 'github' : isAdo ? 'ado' : null;
    if (!matchType) return;
    const match = credentials.find((c: GitCredentialInfo) => c.type === matchType);
    if (!match) return;
    if (!credentialName) {
      setCredentialName(match.name);
      return;
    }
    const current = credentials.find((c: GitCredentialInfo) => c.name === credentialName);
    if (current && current.type !== matchType) setCredentialName(match.name);
  }, [repoUrl, credentials, credentialName]);

  // Preview the discovered default branch, unless the user typed one.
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
    <Card className="mb-6">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3 p-4">
        {error && <Alert onDismiss={() => setError(null)}>{error}</Alert>}

        {scopedProjects.length > 0 ? (
          <Field label="Project">
            <Select
              value={projectId}
              onChange={(e) => handleProjectChange(e.target.value)}
              required
            >
              <option value="">Select a project…</option>
              {scopedProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <Alert tone="warning">
            No repo-backed projects yet —{' '}
            <Link to="/projects" className="underline">
              create one on Projects
            </Link>{' '}
            to avoid Unscoped ad-hoc tasks.
          </Alert>
        )}

        <Field label="Repo URL">
          <Input
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            placeholder="https://github.com/org/repo"
            required
          />
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Branch"
            hint={
              !branch.trim() && detectedBranch ? `Detected: ${detectedBranch}` : undefined
            }
          >
            <Input
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder="default (auto-detect)"
            />
          </Field>
          <Field label="Git credential">
            <Select value={credentialName} onChange={(e) => setCredentialName(e.target.value)}>
              <option value="">None (public repo)</option>
              {credentials.map((c: GitCredentialInfo) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.type})
                </option>
              ))}
            </Select>
          </Field>
        </div>

        <Field label="Task">
          <Textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe the task…"
            rows={4}
            required
          />
        </Field>

        <Field label="Model">
          <Select value={model} onChange={(e) => setModel(e.target.value)}>
            {models.length === 0 && <option value="">Loading models…</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.provider})
              </option>
            ))}
          </Select>
        </Field>

        <div>
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Submitting…' : 'Submit job'}
          </Button>
        </div>
      </form>
    </Card>
  );
}
