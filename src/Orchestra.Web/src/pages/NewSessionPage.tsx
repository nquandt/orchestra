import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { createSession, DEFAULT_MODEL, type AgentMode } from '../services/api';
import { useHarnesses, useModels, useProjects, useRepos } from '../hooks/queries';
import { Alert, Button, Card, Field, Input, PageHeader, Select, Textarea } from '../components/ui';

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
  const { data: projects = [] } = useProjects();
  const { data: repos = [] } = useRepos();
  const { data: models = [] } = useModels();
  const { data: harnesses = [] } = useHarnesses();

  const [projectId, setProjectId] = useState('');
  const [selectedRepoIds, setSelectedRepoIds] = useState<string[]>([]);
  const [branch, setBranch] = useState(defaultBranchName);
  const [model, setModel] = useState(DEFAULT_MODEL);
  // 'orca' and null mean the same thing to the backend; the empty string keeps "the
  // caller said nothing" distinguishable from "the caller asked for the default".
  const [harness, setHarness] = useState('');
  const [agentMode, setAgentMode] = useState<AgentMode>('agent');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasRepo = selectedRepoIds.length > 0;

  const toggleRepo = (id: string) =>
    setSelectedRepoIds((prev) =>
      prev.includes(id) ? prev.filter((r) => r !== id) : [...prev, id],
    );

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
        harness: harness || undefined,
        // 'agent' is the default and today's behavior, so it is sent as absent rather
        // than as an explicit value — the column records what was actually asked for.
        agentMode: agentMode === 'agent' ? undefined : agentMode,
      });
      navigate({ to: '/sessions/$sessionId', params: { sessionId: session.id } });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCreating(false);
    }
  };

  const canCreate = !creating && (!hasRepo || !!branch.trim());

  return (
    <div className="max-w-2xl">
      <PageHeader
        title="New session"
        description="Starts an interactive agent on a cloud sandbox. Pick a repo to work on code (the agent commits to the branch every turn), or no repo for a chat-only session."
      />

      <div className="flex flex-col gap-4">
        <Field label="Project (optional — pre-fills repo and model)">
          <Select value={projectId} onChange={(e) => handleProjectChange(e.target.value)}>
            <option value="">—</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          label={`Repositories ${
            hasRepo
              ? `(${selectedRepoIds.length} selected)`
              : '— none selected means a chat-only session'
          }`}
          hint={
            selectedRepoIds.length > 1
              ? 'Multi-repo: the agent works all selected repos on one branch; a PR opens per changed repo.'
              : undefined
          }
        >
          <Card className="flex max-h-48 flex-col gap-1.5 overflow-y-auto p-2.5">
            {repos.length === 0 && (
              <span className="text-xs text-muted-foreground">
                No repos registered — add some on the Repos page.
              </span>
            )}
            {repos.map((r) => (
              <label key={r.id} className="flex cursor-pointer items-baseline gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={selectedRepoIds.includes(r.id)}
                  onChange={() => toggleRepo(r.id)}
                />
                <span>{r.name}</span>
                {r.description && (
                  <span className="text-xs text-muted-foreground">{r.description}</span>
                )}
              </label>
            ))}
          </Card>
        </Field>

        {hasRepo && (
          <Field label="Session branch (created from the trunk if it does not exist; never the default branch)">
            <Input
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              className="font-mono"
            />
          </Field>
        )}

        <Field label="Model">
          <Select value={model} onChange={(e) => setModel(e.target.value)}>
            {!models.some((m) => m.id === model) && <option value={model}>{model}</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name || m.id}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="Mode">
          <Select
            value={agentMode}
            onChange={(e) => setAgentMode(e.target.value as AgentMode)}
            data-testid="new-session-mode"
          >
            <option value="agent">Agent — full tool access, can edit and commit</option>
            <option value="plan">Plan — read-only, publishes a plan to review</option>
            <option value="ask">Ask — read-only, answers questions about the repo</option>
          </Select>
        </Field>

        {/* Only when the deployment advertises more than the built-in. A picker with one
            option teaches nothing and takes up the space that matters on this form. */}
        {harnesses.length > 1 && (
          <Field label="Agent harness">
            <Select
              value={harness}
              onChange={(e) => setHarness(e.target.value)}
              data-testid="new-session-harness"
            >
              {harnesses.map((h) => (
                <option key={h.id} value={h.isDefault ? '' : h.id}>
                  {h.name} — {h.description}
                </option>
              ))}
            </Select>
          </Field>
        )}

        <Field label="Title (optional)">
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={hasRepo ? `Remote session on ${branch}` : 'Chat session (no repo)'}
          />
        </Field>

        <Field label="Opening message (optional — leave empty to start with a blank chat)">
          <Textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            placeholder="What should the agent start on?"
          />
        </Field>

        {error && (
          <Alert title="Could not start the session" onDismiss={() => setError(null)}>
            {error}
          </Alert>
        )}

        <div className="flex gap-2">
          <Button size="lg" onClick={handleCreate} disabled={!canCreate}>
            {creating ? 'Starting…' : 'Start session'}
          </Button>
          <Button
            size="lg"
            variant="ghost"
            onClick={() => navigate({ to: '/sessions' })}
            disabled={creating}
          >
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
