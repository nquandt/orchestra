import { LogOut, Monitor, Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { AppSettingsFrame } from "./app-settings.tsx";
import { useAppWide } from "./app-frame.tsx";
import { Button } from "./ui/button.tsx";
import { setTheme, useTheme, type ThemeChoice } from "../lib/theme.ts";
import { cn } from "../lib/utils.ts";

const THEMES: [ThemeChoice, typeof Monitor, string][] = [
  ["system", Monitor, "System"],
  ["light", Sun, "Light"],
  ["dark", Moon, "Dark"],
];

/**
 * The header bar of a page. Its line runs the full width; its title and actions sit in an inner column
 * (`innerClassName`, for example `mx-auto max-w-list`), so they line up with the content column under them. The
 * side padding is the same as the page column's (px-4, sm:px-6).
 */
export function PageHeader({ title, sub, back, actions, className, innerClassName }: {
  title: ReactNode;
  sub?: ReactNode;
  back?: ReactNode;
  actions?: ReactNode;
  className?: string;
  innerClassName?: string;
}) {
  const wide = useAppWide();
  return (
    <header className={cn("sticky top-0 z-10 shrink-0 border-b border-border bg-background px-4 sm:px-6", className)}>
      <div className={cn("flex h-12 w-full items-center gap-2", innerClassName)}>
        {back && !wide && <div className="-ml-2 shrink-0">{back}</div>}
        <div className="min-w-0 flex-1">
          <div className="type-page-title truncate">{title}</div>
          {sub && <div className="truncate text-[11px] leading-4 text-muted-foreground">{sub}</div>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
      </div>
    </header>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="type-section-title">{title}</h2>
        {hint && <p className="type-meta">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function ThemeChoices() {
  const { choice } = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className="inline-flex w-fit rounded-md border border-border p-0.5">
      {THEMES.map(([value, Icon, label]) => (
        <button key={value} role="radio" aria-checked={choice === value} onClick={() => setTheme(value)}
          className={`flex min-h-10 items-center gap-1.5 rounded px-3 py-1 text-[13px] ${choice === value ? "bg-accent font-medium" : "text-muted-foreground"}`}>
          <Icon className="size-3.5" />{label}
        </button>
      ))}
    </div>
  );
}

export function SettingsPageFrame({ appName, version, baseUrl, back, appContent, accountContent, children }: {
  appName: string;
  version: string;
  baseUrl: string;
  back?: ReactNode;
  appContent?: ReactNode;
  accountContent: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader back={back} title="Settings" innerClassName="mx-auto max-w-reading" />
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 [scrollbar-gutter:stable_both-edges] sm:px-6">
        <div className="mx-auto max-w-reading space-y-8 py-6">
          <Section title="Theme"><ThemeChoices /></Section>
          <Section title="The app" hint="Build information and cache-clearing reload.">
            {appContent}
            <AppSettingsFrame appName={appName} version={version} baseUrl={baseUrl} />
          </Section>
          <Section title="Account">{accountContent}</Section>
          {children}
        </div>
      </div>
    </div>
  );
}

export function SettingsSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <Section title={title} hint={hint}>{children}</Section>;
}

export function SettingsSignOutButton({ onSignOut }: { onSignOut: () => void }) {
  return <Button variant="outline" className="text-danger" onClick={onSignOut}><LogOut />Sign out</Button>;
}
