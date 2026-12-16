// The settings page: its own chunk (React.lazy).
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, LogIn } from "lucide-react";
import { type Me } from "@orchestra/orchestra-contract";

import { ErrorState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";

import { SettingsPageFrame, SettingsSection, SettingsSignOutButton } from "@orchestra/ui-session/components/settings-page.tsx";

import { describe, type OrchestraApi } from "./api.ts";

import { DelayedPending } from "./pending.tsx";

import { projectsQuery, sandSettingsStatusQuery } from "./queries.ts";
import { AccessibilityPreferences, PreferencesTable } from "./settings-layers.tsx";

export function SettingsPage({ api, me, onSignOut }: { api: OrchestraApi; me: Me; onSignOut: () => void }) {
  const status = useQuery(sandSettingsStatusQuery(api));
  const sand = status.data ?? (status.error ? { silent: false, connected: false, error: describe(status.error) } : undefined);
  const [signInError, setSignInError] = useState<string | null>(null);
  // My preferences: the defaults, and the values of one project that the person picks.
  const projects = useQuery(projectsQuery(api));
  const [preferenceProjectId, setPreferenceProjectId] = useState<string | null>(null);
  const preferenceProject = projects.data?.find((project) => project.id === preferenceProjectId) ?? null;
  return (
    <SettingsPageFrame appName="Orchestra" version={__APP_VERSION__} baseUrl={import.meta.env.BASE_URL}
      back={<a href="#/" aria-label="Back to the start page" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>}
      accountContent={<div className="space-y-3"><dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]"><dt className="text-muted-foreground">Name</dt><dd>{me.login}</dd></dl><SettingsSignOutButton onSignOut={onSignOut} /></div>}>
      <SettingsSection title="Sand connection">
        {sand ? <p className="text-[13px]">{sand.connected ? "Connected" : "Not connected"}</p> : <DelayedPending label="Checking Sand connection…" />}
        {(sand?.error || signInError) && <ErrorState>{signInError ?? sand?.error}</ErrorState>}
        {sand && !sand.silent && api.sandSessionConfigured && <Button className="min-h-10" onClick={() => void api.connectSand().catch((failure: unknown) => setSignInError(describe(failure)))}><LogIn />Sign in to Sand</Button>}
      </SettingsSection>
      <SettingsSection title="My preferences">
        <PreferencesTable api={api} project={preferenceProject} projects={projects.data ?? []} onProjectChange={setPreferenceProjectId} />
        <AccessibilityPreferences api={api} />
      </SettingsSection>
    </SettingsPageFrame>
  );
}
