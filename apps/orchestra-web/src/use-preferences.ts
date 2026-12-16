// The person's preferences for any page: `usePreferences(api, projectId)` gives the values that apply in the project
// (project value, else the person's default, else the built-in value) and saves changes. The server keeps them
// (`/v1/me/preferences`); the cache keeps a copy in IndexedDB (query-keys.ts, PERSISTED_RESOURCES), so a page shows the
// person's values at once. An older server has no preferences: then the built-in values apply and a change is not kept.
import { useCallback, useMemo } from "react";
import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient, type UseMutationOptions } from "@tanstack/react-query";
import {
  preferenceSource,
  resolvePreferences,
  type PreferenceDocument,
  type PreferenceKey,
  type Preferences,
  type SetPreferencesBody,
} from "@orchestra/orchestra-contract";
import type { OrchestraApi } from "./api.ts";
import { applyPreferenceChange, EMPTY_PREFERENCES } from "./preferences-model.ts";
import { keys } from "./query-keys.ts";

export const preferencesQuery = (api: OrchestraApi) =>
  queryOptions({ queryKey: keys.preferences(), queryFn: () => api.preferences(), staleTime: 60_000 });

const SAVE_KEY = ["preferences", "save"] as const;

/** Save preferences: the cache changes at once and goes back on an error. */
export function savePreferencesMutation(
  qc: QueryClient,
  api: Pick<OrchestraApi, "setPreferences">,
): UseMutationOptions<PreferenceDocument, Error, SetPreferencesBody, { saved: PreferenceDocument | undefined }> {
  return {
    mutationKey: SAVE_KEY,
    mutationFn: (change) => api.setPreferences(change),
    onMutate: async (change) => {
      await qc.cancelQueries({ queryKey: keys.preferences() });
      const saved = qc.getQueryData<PreferenceDocument>(keys.preferences());
      qc.setQueryData<PreferenceDocument>(keys.preferences(), applyPreferenceChange(saved ?? EMPTY_PREFERENCES, change));
      return { saved };
    },
    onError: (_error, _change, context) => {
      qc.setQueryData(keys.preferences(), context?.saved);
    },
    // Only the answer to the last change replaces the cache: an earlier answer does not hold a later change.
    onSuccess: (document) => {
      if (qc.isMutating({ mutationKey: SAVE_KEY }) <= 1) qc.setQueryData(keys.preferences(), document);
    },
  };
}

export function useSavePreferences(api: OrchestraApi) {
  const qc = useQueryClient();
  return useMutation(savePreferencesMutation(qc, api));
}

export interface PreferencesHandle {
  /** The values that apply (in the project, when one is given). */
  preferences: Preferences;
  /** The person's document: the defaults and the values per project. */
  document: PreferenceDocument;
  /** True until the first answer (or a cached copy) is there. */
  loading: boolean;
  /** True when the document came from the server (or its cached copy): not on an error or an older server. */
  ready: boolean;
  /** Where a value comes from: the project, the person's default, or the built-in value. */
  source: (key: PreferenceKey) => "project" | "default" | "built-in";
  /**
   * Change values where they apply now: a value the project has stays a project value; any other changes the person's
   * default. Use `save` to choose the place.
   */
  update: (values: Partial<Preferences>) => void;
  /** Set (or with null, clear) values: projectId null for the defaults. */
  save: (values: SetPreferencesBody["values"], projectId: string | null) => Promise<PreferenceDocument>;
  error: unknown;
}

export function usePreferences(api: OrchestraApi, projectId?: string | null): PreferencesHandle {
  const result = useQuery(preferencesQuery(api));
  const document = result.data ?? EMPTY_PREFERENCES;
  const mutation = useSavePreferences(api);
  const preferences = useMemo(() => resolvePreferences(document, projectId), [document, projectId]);
  const source = useCallback((key: PreferenceKey) => preferenceSource(document, key, projectId), [document, projectId]);
  const { mutateAsync } = mutation;
  const save = useCallback((values: SetPreferencesBody["values"], target: string | null) =>
    mutateAsync(target ? { projectId: target, values } : { values }), [mutateAsync]);
  const update = useCallback((values: Partial<Preferences>) => {
    const inProject: Record<string, unknown> = {};
    const inDefaults: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
      if (projectId && preferenceSource(document, key as PreferenceKey, projectId) === "project") inProject[key] = value;
      else inDefaults[key] = value;
    }
    if (projectId && Object.keys(inProject).length > 0) void save(inProject, projectId).catch(() => undefined);
    if (Object.keys(inDefaults).length > 0) void save(inDefaults, null).catch(() => undefined);
  }, [document, projectId, save]);
  return {
    preferences,
    document,
    loading: result.data === undefined && result.isPending,
    ready: result.data !== undefined,
    source,
    update,
    save,
    error: mutation.error ?? (result.data === undefined ? result.error : null),
  };
}
