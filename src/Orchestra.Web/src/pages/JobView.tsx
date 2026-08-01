import { useState } from 'react';
import { getRouteApi, Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  Bot,
  CircleDollarSign,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  ListTodo,
  Monitor,
  Package,
  Square,
} from 'lucide-react';
import {
  archiveJob,
  cancelJob,
  createJobPr,
  followUpJob,
  formatCost,
  sendHitlResponse,
  steerJob,
  type Job,
} from '../services/api';
import { Thread } from '../components/transcript/Thread';
import { useJobTranscript } from '../hooks/useJobTranscript';
import { qk, useJob } from '../hooks/queries';
import { AccessErrorState } from './RouteStatus';
import {
  Alert,
  Badge,
  Button,
  Card,
  Input,
  LoadingState,
  Tooltip,
  type BadgeProps,
} from '../components/ui';

const INPUT_ACCEPTING_STATUSES = new Set(['Running', 'Paused', 'WaitingHuman']);
const CANCELLABLE = new Set(['Running', 'Queued', 'Provisioning', 'WaitingHuman', 'Paused']);
const TERMINAL = new Set(['Completed', 'Failed', 'Cancelled']);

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

function JobStatusBadge({ status }: { status: string }) {
  const label =
    status === 'WaitingHuman' ? 'Needs input' : status === 'Paused' ? 'Turn complete' : status;
  return <Badge variant={TONE[status] ?? 'default'}>{label}</Badge>;
}

function sandboxPortalUrl(containerId: string): string | null {
  const sub = import.meta.env.VITE_ACA_SUBSCRIPTION_ID;
  const rg = import.meta.env.VITE_ACA_RESOURCE_GROUP;
  const group = import.meta.env.VITE_ACA_SANDBOX_GROUP;
  if (!sub || !rg || !group) return null;
  return `https://sandboxes.azure.com/sandbox-groups/${sub}/${rg}/${group}/sandboxes/${containerId}`;
}

// Legacy HITL extension-UI request shape (older workers only).
type HitlEvent = Record<string, any>;

const routeApi = getRouteApi('/jobs/$jobId');

export function JobViewRoute() {
  const { jobId } = routeApi.useParams();
  return <JobView key={jobId} jobId={jobId} />;
}

function JobView({ jobId }: { jobId: string }) {
  const queryClient = useQueryClient();
  const [hitlPrompt, setHitlPrompt] = useState<HitlEvent | null>(null);
  const [hitlInput, setHitlInput] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [showWorkerLogs, setShowWorkerLogs] = useState(
    () => localStorage.getItem('orchestra.showWorkerLogs') !== 'false',
  );
  const [creatingPr, setCreatingPr] = useState(false);

  const { data: job, isLoading, error } = useJob(jobId);

  // Shared event pipeline (agent-clients.md reducer migration): same mapping,
  // reducer, and late-delta handling as the TUI/session views.
  const { transcript, addLocalUserMessage } = useJobTranscript(jobId, setHitlPrompt);

  const patchJob = (patch: Partial<Job>) =>
    queryClient.setQueryData<Job>(qk.job(jobId), (prev) => (prev ? { ...prev, ...patch } : prev));

  const acceptsInput = !!job && INPUT_ACCEPTING_STATUSES.has(job.status);

  // Show the job prompt as the opening user message when history predates user.message events.
  const messages =
    job?.prompt && !transcript.messages.some((m) => m.role === 'user')
      ? [
          {
            id: 'job-prompt',
            role: 'user' as const,
            content: job.prompt,
            timestamp: new Date(job.createdAt).getTime(),
          },
          ...transcript.messages,
        ]
      : transcript.messages;

  const toggleWorkerLogs = () => {
    setShowWorkerLogs((prev) => {
      const next = !prev;
      localStorage.setItem('orchestra.showWorkerLogs', String(next));
      return next;
    });
  };

  const guard = async (fn: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await fn();
      queryClient.invalidateQueries({ queryKey: qk.job(jobId) });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleHitlRespond = async (value: Record<string, unknown>) => {
    const hitlId = hitlPrompt?.id || hitlPrompt?.request?.id;
    const payload = hitlId && !value.id ? { ...value, id: hitlId } : value;
    await guard(async () => {
      await sendHitlResponse(jobId, payload);
      setHitlPrompt(null);
      setHitlInput('');
      if (job && (job.status === 'Paused' || job.status === 'WaitingHuman')) {
        patchJob({ status: 'Running' });
      }
    });
  };

  const handleSend = async (text: string) => {
    if (!acceptsInput) return;
    addLocalUserMessage(text);
    setActionError(null);
    try {
      if (job?.status === 'Running') {
        await steerJob(jobId, text);
      } else {
        await followUpJob(jobId, text);
        if (job?.status === 'Paused' || job?.status === 'WaitingHuman') {
          patchJob({ status: 'Running' });
        }
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to send message');
    }
  };

  const handleCreatePr = async () => {
    if (!job) return;
    if (job.prUrl) {
      window.open(job.prUrl, '_blank');
      return;
    }
    setCreatingPr(true);
    setActionError(null);
    try {
      const result = await createJobPr(job.id);
      patchJob({ prUrl: result.url });
      window.open(result.url, '_blank');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to create pull request');
    } finally {
      setCreatingPr(false);
    }
  };

  if (isLoading && !job) return <LoadingState label="Loading job…" />;

  // A colleague's job is a routine 404 under the phase-6 rules, not an error
  // condition — so this is the ordinary path, and it must render as "not found"
  // rather than as anything that confirms the job exists.
  if (error) {
    return (
      <AccessErrorState
        error={error}
        kind="job"
        notFoundHint="If you followed a link to an interactive session rather than an autonomous job, look under Sessions — the two use the same kind of id."
      />
    );
  }

  const empty =
    job?.status === 'Provisioning'
      ? 'Provisioning worker…'
      : job?.status === 'Running'
        ? 'Waiting for agent output…'
        : job?.status === 'WaitingHuman'
          ? 'Agent is waiting for your input — reply below'
          : job?.status === 'Paused'
            ? 'Turn complete — auto-closing soon, or send a follow-up to continue'
            : job?.status === 'Queued'
              ? 'Queued…'
              : 'No messages';

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border pb-2">
        <h1 className="font-mono text-sm font-semibold">{jobId.slice(0, 12)}</h1>
        {job && <JobStatusBadge status={job.status} />}
        {job?.status === 'Paused' && (
          <span className="text-xs text-primary">Turn complete — or send a follow-up ↓</span>
        )}
        {job?.status === 'WaitingHuman' && (
          <Badge variant="warning" className="font-bold">
            Agent needs input ↓
          </Badge>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-muted-foreground">
            <input type="checkbox" checked={showWorkerLogs} onChange={toggleWorkerLogs} />
            Worker logs
          </label>
          {job?.containerId && sandboxPortalUrl(job.containerId) && (
            <Button size="sm" variant="outline" asChild>
              <a href={sandboxPortalUrl(job.containerId)!} target="_blank" rel="noreferrer">
                <Monitor />
                Sandbox
              </a>
            </Button>
          )}
          {job && (job.prUrl || job.gitCommitSha || job.status === 'Completed') && (
            <Tooltip content={!job.gitCommitSha && !job.prUrl ? 'Waiting for git push' : null}>
              <Button
                size="sm"
                variant="success"
                onClick={handleCreatePr}
                disabled={
                  creatingPr || (!job.prUrl && !job.gitCommitSha && job.status !== 'Completed')
                }
              >
                <GitPullRequest />
                {creatingPr ? 'Creating PR…' : job.prUrl ? 'View Pull Request' : 'Create Pull Request'}
              </Button>
            </Tooltip>
          )}
          {job && CANCELLABLE.has(job.status) && (
            <Button size="sm" variant="outline" onClick={() => guard(() => cancelJob(jobId))}>
              <Square />
              Cancel
            </Button>
          )}
          {job && TERMINAL.has(job.status) && !job.isArchived && (
            <Button size="sm" variant="outline" onClick={() => guard(() => archiveJob(jobId))}>
              <Archive />
              Archive
            </Button>
          )}
        </div>
      </div>

      {job && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 py-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Package className="size-3.5" />
            {job.repoUrl.split('/').slice(-1)[0]}
          </span>
          <span className="inline-flex items-center gap-1 font-mono">
            <GitBranch className="size-3.5" />
            {job.workBranch ?? job.branch}
          </span>
          {job.gitCommitSha && (
            <Tooltip content="Pushed commit">
              <span className="inline-flex cursor-help items-center gap-1 font-mono">
                <GitCommitHorizontal className="size-3.5" />
                {job.gitCommitSha.slice(0, 7)}
              </span>
            </Tooltip>
          )}
          <span className="inline-flex items-center gap-1">
            <Bot className="size-3.5" />
            {messages.find((m) => m.role === 'assistant')?.model || transcript.model || job.model}
          </span>
          <Tooltip content={`${job.inputTokens ?? 0} in / ${job.outputTokens ?? 0} out tokens`}>
            <span className="inline-flex cursor-help items-center gap-1">
              <CircleDollarSign className="size-3.5" />
              {formatCost(job.costUsd)}
            </span>
          </Tooltip>
          {job.errorMessage && <span className="text-destructive">{job.errorMessage}</span>}
          {job.taskId && (
            <Link
              to="/tasks"
              search={{ task: job.taskId }}
              className="ml-auto inline-flex items-center gap-1 text-primary hover:underline"
            >
              <ListTodo className="size-3.5" />
              View task
            </Link>
          )}
        </div>
      )}

      {job?.resultSummary && (
        <Card className="mb-2 shrink-0">
          <div className="px-3 py-2">
            <div className="mb-1 text-[0.65rem] font-semibold uppercase tracking-wide text-muted-foreground">
              Summary
            </div>
            <div className="whitespace-pre-wrap break-words font-mono text-xs">
              {job.resultSummary}
            </div>
          </div>
        </Card>
      )}

      {actionError && (
        <Alert className="mb-2 shrink-0" onDismiss={() => setActionError(null)}>
          {actionError}
        </Alert>
      )}

      {/* Legacy HITL extension-UI requests, from older workers only. */}
      {hitlPrompt && (
        <Alert tone="warning" className="mb-2 shrink-0" title="Agent needs input">
          <div className="mb-2">{hitlPrompt.request?.message || hitlPrompt.request?.title}</div>
          {hitlPrompt.request?.type === 'confirm' && (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="success"
                onClick={() => handleHitlRespond({ type: 'confirm_response', confirmed: true })}
              >
                Yes
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => handleHitlRespond({ type: 'confirm_response', confirmed: false })}
              >
                No
              </Button>
            </div>
          )}
          {hitlPrompt.request?.type === 'input' && (
            <div className="flex gap-2">
              <Input
                value={hitlInput}
                onChange={(e) => setHitlInput(e.target.value)}
                onKeyDown={(e) =>
                  e.key === 'Enter' && handleHitlRespond({ type: 'input_response', value: hitlInput })
                }
              />
              <Button
                size="sm"
                onClick={() => handleHitlRespond({ type: 'input_response', value: hitlInput })}
              >
                Send
              </Button>
            </div>
          )}
        </Alert>
      )}

      <Thread
        messages={messages}
        showLogs={showWorkerLogs}
        isRunning={job?.status === 'Running'}
        onSend={handleSend}
        canSend={acceptsInput}
        composerPlaceholder={
          !job
            ? 'Loading…'
            : job.status === 'WaitingHuman'
              ? 'Agent needs your input — reply to continue…'
              : job.status === 'Paused'
                ? 'Send a follow-up to continue…'
                : 'Send a message to steer the agent…'
        }
        composerNote={
          !job
            ? 'Loading job…'
            : job.status === 'Running'
              ? 'Steer the agent while it runs'
              : acceptsInput
                ? 'Send a follow-up to continue the agent'
                : 'This job has finished — the transcript is read-only'
        }
        empty={empty}
      />
    </div>
  );
}
