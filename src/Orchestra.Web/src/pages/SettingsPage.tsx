import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch } from 'lucide-react';
import {
  fetchPreferences,
  savePreferences,
  type UserPreferences,
} from '../services/api';
import { Alert, Button, LoadingState, Select } from '../components/ui';

/**
 * Account settings for the signed-in person.
 *
 * The API has no notion of editing anyone else's preferences — there is no id in the route — so
 * this page cannot become an administrative surface by accident. ADR-16 removed the platform
 * administrator role, so there would be nobody to hold that authority anyway.
 *
 * Every preference is **tri-state**: "use the default", on, or off. That is not UI decoration. A
 * two-state toggle would have to pick a value for someone who has never chosen, which silently
 * records a decision they did not make and pins them to it even if the deployment default later
 * changes. The default option therefore says what it currently resolves to, rather than leaving
 * "default" as an unexplained third choice.
 */
export function SettingsPage() {
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ['preferences'],
    queryFn: fetchPreferences,
    staleTime: 30_000,
  });

  const [autoPush, setAutoPush] = useState<string>('default');
  const [saved, setSaved] = useState(false);

  // Seed local state once the server value arrives; the select is controlled from here so an
  // in-flight edit is not clobbered by a refetch.
  useEffect(() => {
    if (!data) return;
    setAutoPush(data.sessionAutoPush === null ? 'default' : String(data.sessionAutoPush));
  }, [data]);

  const mutation = useMutation({
    mutationFn: (value: boolean | null) => savePreferences({ sessionAutoPush: value }),
    onSuccess: (updated: UserPreferences) => {
      queryClient.setQueryData(['preferences'], updated);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2500);
    },
  });

  if (isLoading) return <LoadingState label="Loading settings…" />;
  if (error) {
    return (
      <Alert title="Could not load settings">
        {error instanceof Error ? error.message : String(error)}
      </Alert>
    );
  }

  const dirty = data
    ? autoPush !== (data.sessionAutoPush === null ? 'default' : String(data.sessionAutoPush))
    : false;

  const handleSave = () => {
    mutation.mutate(autoPush === 'default' ? null : autoPush === 'true');
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 py-4">
      <div>
        <h1 className="text-lg font-semibold text-foreground">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Preferences for your account. They apply to sessions you start, not to sessions started by
          anyone else.
        </p>
      </div>

      <section className="flex flex-col gap-3 rounded-lg border border-border p-4">
        <div className="flex items-center gap-2">
          <GitBranch className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-medium text-foreground">Sessions</h2>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="auto-push" className="text-sm text-foreground">
            Push my branch automatically
          </label>
          <p className="text-xs text-muted-foreground">
            When on, a session publishes its work branch to the remote at the end of every turn.
            When off, nothing is pushed until you choose <strong>Push branch</strong> — and anything
            unpushed is lost when the session ends and its sandbox is deleted.
          </p>
          <Select
            id="auto-push"
            className="mt-1 max-w-xs"
            value={autoPush}
            onChange={(e) => setAutoPush(e.target.value)}
          >
            <option value="default">
              Use the default ({data?.defaultSessionAutoPush ? 'on' : 'off'})
            </option>
            <option value="true">On — push automatically</option>
            <option value="false">Off — only when I ask</option>
          </Select>
        </div>

        <div className="flex items-center gap-3">
          <Button size="sm" onClick={handleSave} disabled={!dirty || mutation.isPending}>
            {mutation.isPending ? 'Saving…' : 'Save'}
          </Button>
          {saved && <span className="text-xs text-muted-foreground">Saved</span>}
          {mutation.error && (
            <span className="text-xs text-destructive">
              {mutation.error instanceof Error ? mutation.error.message : 'Save failed'}
            </span>
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          Changing this affects sessions you start from now on. A session already running keeps the
          setting it was created with.
        </p>
      </section>
    </div>
  );
}
