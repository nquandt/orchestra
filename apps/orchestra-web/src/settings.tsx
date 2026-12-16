// Personal preferences, account and build information under the app's Settings page.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ArrowLeft, LogIn } from "lucide-react";
import type { Me } from "@orchestra/orchestra-contract";
import { AppSettingsFrame } from "@orchestra/ui-session/components/app-settings.tsx";
import { ErrorState } from "@orchestra/ui-session/components/app-state.tsx";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { PageHeader, SettingsSignOutButton } from "@orchestra/ui-session/components/settings-page.tsx";
import { describe, type OrchestraApi } from "./api.ts";
import { DelayedPending } from "./pending.tsx";
import { projectsQuery, sandSettingsStatusQuery } from "./queries.ts";
import { PreferencesTable } from "./settings-layers.tsx";
import { StableLabel } from "./layout.tsx";

type SettingsTab = "preferences" | "account" | "about";

export function SettingsPage({ api, me, onSignOut }: { api: OrchestraApi; me: Me; onSignOut: () => void }) {
  const status = useQuery(sandSettingsStatusQuery(api));
  const sand = status.data ?? (status.error ? { silent: false, connected: false, error: describe(status.error) } : undefined);
  const [signInError, setSignInError] = useState<string | null>(null);
  const projects = useQuery(projectsQuery(api));
  const [preferenceProjectId, setPreferenceProjectId] = useState<string | null>(null);
  const preferenceProject = projects.data?.find((project) => project.id === preferenceProjectId) ?? null;
  const [tab, setTab] = useState<SettingsTab>("preferences");
  const tabs: { id: SettingsTab; label: string }[] = [
    { id: "preferences", label: "My preferences" },
    { id: "account", label: "Account" },
    { id: "about", label: "About" },
  ];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Settings" back={<a href="#/" aria-label="Back to the start page" className="flex size-10 items-center justify-center rounded-md hover:bg-accent"><ArrowLeft className="size-5" /></a>} />
      <nav aria-label="Settings pages" className="shrink-0 border-b border-border px-4 sm:px-6">
        <div role="tablist" className="flex h-9 items-stretch gap-6">
          {tabs.map((item) => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} onClick={() => setTab(item.id)}
            className={`relative flex items-center border-b-2 text-[13px] font-medium ${tab === item.id ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            <StableLabel text={item.label} />
          </button>)}
        </div>
      </nav>
      <div className="scrollbar-thin gutter-stable-both min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-reading px-4 pt-4 pb-12 sm:px-6">
          {tab === "preferences" && <PreferencesTable api={api} project={preferenceProject} projects={projects.data ?? []} onProjectChange={setPreferenceProjectId} />}
          {tab === "account" && <div className="space-y-8">
            <section className="space-y-3" aria-labelledby="account-title">
              <h2 id="account-title" className="type-section-title">Account</h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
                <dt className="text-muted-foreground">Name</dt><dd>{me.login}</dd>
              </dl>
              <SettingsSignOutButton onSignOut={onSignOut} />
            </section>
            <section className="space-y-3" aria-labelledby="sand-connection-title">
              <h2 id="sand-connection-title" className="type-section-title">Sand connection</h2>
              {sand ? <p className="text-[13px]">{sand.connected ? "Connected" : "Not connected"}</p> : <DelayedPending label="Checking Sand connection…" />}
              {(sand?.error || signInError) && <ErrorState>{signInError ?? sand?.error}</ErrorState>}
              {sand && !sand.silent && api.sandSessionConfigured && <Button className="min-h-10" onClick={() => void api.connectSand().catch((failure: unknown) => setSignInError(describe(failure)))}><LogIn />Sign in to Sand</Button>}
            </section>
          </div>}
          {tab === "about" && <section className="space-y-3" aria-labelledby="about-title">
            <h2 id="about-title" className="type-section-title">About Orchestra</h2>
            <AppSettingsFrame appName="Orchestra" version={__APP_VERSION__} baseUrl={import.meta.env.BASE_URL} />
          </section>}
        </div>
      </div>
    </div>
  );
}
