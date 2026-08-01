import { useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { Check, FolderGit2, Plus } from 'lucide-react';
import {
  createProject,
  fetchProjectUsage,
  formatCost,
  updateProject,
  type Model,
  type Project,
  type Repo,
} from '../services/api';
import { qk, useModels, useProjects, useRepos } from '../hooks/queries';
import { cn } from '../lib/cn';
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
  TH,
  THead,
  TR,
} from '../components/ui';

const ROOT_PROJECT_ID = '000000000000';

export function ProjectsPage() {
  const queryClient = useQueryClient();
  const { data: projects, isLoading, error } = useProjects();
  const { data: repos = [] } = useRepos();
  const { data: models = [] } = useModels();
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);

  // One query per project rather than a loop in an effect, so each rollup caches
  // and retries on its own and a single failure does not blank the column.
  const usage = useQueries({
    queries: (projects ?? []).map((p) => ({
      queryKey: ['project-usage', p.id] as const,
      queryFn: () => fetchProjectUsage(p.id),
      staleTime: 60_000,
    })),
  });
  const costFor = (i: number) => Number(usage[i]?.data?.costUsd ?? 0);

  const repoName = (id: string) => repos.find((r) => r.id === id)?.name ?? id;

  const reload = () => {
    queryClient.invalidateQueries({ queryKey: qk.projects });
    queryClient.invalidateQueries({ queryKey: ['project-usage'] });
  };

  return (
    <>
      <PageHeader
        title="Projects"
        description="Business-level groupings — each project links the repos its agents work in."
        actions={
          <Button
            variant={showForm ? 'ghost' : 'default'}
            onClick={() => {
              setEditing(null);
              setShowForm((v) => !v);
            }}
          >
            {showForm ? (
              'Cancel'
            ) : (
              <>
                <Plus />
                New project
              </>
            )}
          </Button>
        }
      />

      {error && (
        <Alert className="mb-4" title="Could not load projects">
          {error.message}
        </Alert>
      )}

      {(showForm || editing) && (
        <ProjectForm
          key={editing?.id ?? 'new'}
          project={editing}
          repos={repos}
          models={models}
          onDone={() => {
            setShowForm(false);
            setEditing(null);
            reload();
          }}
        />
      )}

      {isLoading && <LoadingState label="Loading projects…" />}

      {projects?.length === 0 && !showForm && (
        <EmptyState
          icon={<FolderGit2 />}
          title="No projects yet"
          description="A project groups the repos an agent works in, and supplies the default model and mode for its tasks."
          action={
            <Button variant="outline" onClick={() => setShowForm(true)}>
              <Plus />
              New project
            </Button>
          }
        />
      )}

      {!!projects?.length && (
        <Table>
          <THead>
            <TR className="hover:bg-transparent">
              <TH>Name</TH>
              <TH>Repos</TH>
              <TH>Default model</TH>
              <TH>Default mode</TH>
              <TH>Cost</TH>
              <TH>Created</TH>
              <TH className="text-right">Actions</TH>
            </TR>
          </THead>
          <TBody>
            {projects.map((p, i) => (
              <TR key={p.id}>
                <TD className="font-medium">
                  {p.name}
                  {p.id === ROOT_PROJECT_ID && (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                      default for unassigned tasks
                    </span>
                  )}
                </TD>
                <TD>
                  {p.repoIds.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {p.repoIds.map((id) => (
                        <Badge key={id} variant="outline">
                          {repoName(id)}
                        </Badge>
                      ))}
                    </div>
                  ) : p.repoUrl ? (
                    <span className="font-mono text-xs text-muted-foreground">{p.repoUrl}</span>
                  ) : (
                    <span className="text-muted-foreground/60">none</span>
                  )}
                </TD>
                <TD className="text-muted-foreground">{p.defaultModel}</TD>
                <TD className="text-muted-foreground">{p.defaultMode}</TD>
                <TD className="font-mono text-xs">{formatCost(costFor(i))}</TD>
                <TD className="whitespace-nowrap text-xs text-muted-foreground">
                  {new Date(p.createdAt).toLocaleDateString()}
                </TD>
                <TD className="text-right">
                  {p.id !== ROOT_PROJECT_ID && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setShowForm(false);
                        setEditing(p);
                      }}
                    >
                      Edit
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

function ProjectForm({
  project,
  repos,
  models,
  onDone,
}: {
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
    <Card className="mb-6">
      <form onSubmit={handleSubmit} className="flex flex-col gap-3 p-4">
        <h2 className="text-sm font-semibold">
          {project ? `Edit ${project.name}` : 'New project'}
        </h2>
        {error && <Alert onDismiss={() => setError(null)}>{error}</Alert>}

        <Field label="Name">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Checkout revamp"
            required
          />
        </Field>

        <Field
          label="Repos (agents clone these when tasks run)"
          hint={
            repoIds.length > 1
              ? 'Multiple repos linked — jobs currently clone the first one; multi-repo jobs are coming.'
              : undefined
          }
        >
          <div className="flex flex-wrap gap-1.5">
            {repos.map((r) => {
              const selected = repoIds.includes(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => toggleRepo(r.id)}
                  title={r.url}
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors',
                    selected
                      ? 'border-primary bg-primary/20 text-foreground'
                      : 'border-border text-muted-foreground hover:border-ring/40 hover:text-foreground',
                  )}
                >
                  {selected && <Check className="size-3" />}
                  {r.name}
                </button>
              );
            })}
            {repos.length === 0 && (
              <span className="text-sm text-muted-foreground">
                No repos registered — add them on the Repos page first.
              </span>
            )}
          </div>
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Default model">
            <Select value={defaultModel} onChange={(e) => setDefaultModel(e.target.value)}>
              <option value="">Platform default</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} ({m.provider})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Default mode">
            <Select value={defaultMode} onChange={(e) => setDefaultMode(e.target.value)}>
              <option value="wait-for-human">wait-for-human</option>
              <option value="auto-continue">auto-continue</option>
            </Select>
          </Field>
        </div>

        <div>
          <Button type="submit" disabled={submitting}>
            {submitting ? 'Saving…' : project ? 'Save changes' : 'Create project'}
          </Button>
        </div>
      </form>
    </Card>
  );
}
