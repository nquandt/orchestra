import { useQuery } from "@tanstack/react-query";
import { MessageCircle, Plus } from "lucide-react";
import { Button } from "@orchestra/ui-session/components/ui/button.tsx";
import { KeyCap } from "@orchestra/ui-session/components/ui/key-cap.tsx";
import { Meta } from "@orchestra/ui-session/components/ui/meta.tsx";
import type { Project } from "@orchestra/orchestra-contract";
import type { ReactNode } from "react";
import type { OrchestraApi } from "./api.ts";
import { PageHeader, StableLabel, WIDTH_CLASS } from "./layout.tsx";
import { AUTOMATIONS_PROPOSAL_TAB, projectTabsFor, type ProjectTabId } from "./project-tabs.tsx";
import { reposQuery } from "./queries.ts";
import type { PageWidth } from "./layout-model.ts";

const TRACKING_MODE_LABELS = { threads: "Threads", simple: "Simple", workflow: "Workflow" } as const;

/** The project header and tabs: same width and chrome on every project surface, including a full work-item page. */
export function ProjectChrome({ api, project, tab, width, back, onAskLead, onNewWorkItem }: {
  api: OrchestraApi;
  project: Project;
  tab: ProjectTabId;
  width: PageWidth;
  back?: ReactNode;
  onAskLead?: () => void;
  onNewWorkItem?: () => void;
}) {
  const repos = useQuery(reposQuery(api, project.id));
  const tabs = projectTabsFor(project);
  return (
    <>
      <PageHeader width={width} title={project.name}
        leading={<span className="flex size-[18px] shrink-0 items-center justify-center rounded-[5px] border border-border bg-muted text-[10px] font-medium text-muted-foreground">{project.name.trim().slice(0, 1).toUpperCase() || "P"}</span>}
        meta={<Meta parts={[...(repos.data ? [`${repos.data.length} ${repos.data.length === 1 ? "repo" : "repos"}`] : []), TRACKING_MODE_LABELS[project.trackingMode]]} />}
        className="border-b-0" back={back} actions={(
          <>
            {onAskLead && <Button variant="ghost" size="sm" onClick={onAskLead}><MessageCircle className="size-3.5" />Ask the lead</Button>}
            {onNewWorkItem && <Button variant="outline" size="sm" onClick={onNewWorkItem}><Plus className="size-3.5" />New work item<KeyCap>C</KeyCap></Button>}
          </>
        )} />
      <nav aria-label={`${project.name} project sections`} className="shrink-0 border-b border-border px-4 sm:px-6">
        <div role="tablist" className={`mx-auto flex h-9 w-full min-w-0 gap-6 overflow-x-auto overflow-y-hidden ${WIDTH_CLASS[width]}`}>
          {tabs.map((projectTab) => (
            <a key={projectTab.id} href={`#/projects/${encodeURIComponent(project.id)}/${projectTab.id}`} role="tab" aria-selected={projectTab.id === tab}
              className={`flex h-9 shrink-0 items-center border-b-2 text-[13px] leading-5 first:ml-0 ${projectTab.id === tab ? "border-foreground font-medium text-foreground" : "border-transparent font-medium text-muted-foreground hover:text-foreground"}`}>
              <StableLabel text={projectTab.label} />
            </a>
          ))}
          <button type="button" disabled role="tab" aria-selected="false" aria-label={`${AUTOMATIONS_PROPOSAL_TAB.label}, proposal`}
            className="flex h-9 shrink-0 items-center gap-1.5 border-b-2 border-transparent text-[13px] leading-5 font-medium text-muted-foreground">
            <StableLabel text={AUTOMATIONS_PROPOSAL_TAB.label} /><span className="text-xs leading-4 font-normal text-faint">proposal</span>
          </button>
        </div>
      </nav>
    </>
  );
}
