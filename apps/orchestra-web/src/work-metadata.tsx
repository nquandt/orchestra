import { Check, ChevronDown } from "lucide-react";
import type { Member, WorkLabel } from "@orchestra/orchestra-contract";
import { Avatar, Tag } from "@orchestra/ui-session";
import { Menu, MenuItem } from "@orchestra/ui-session/components/ui/menu.tsx";

export function memberDisplayName(member: Pick<Member, "login" | "you">): string {
  return member.you ? "You" : member.login ?? "Project member";
}

export function memberInitials(name: string): string {
  const parts = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (parts.length > 1) return `${parts[0]![0]}${parts.at(-1)![0]}`.toUpperCase();
  return Array.from(name).slice(0, 2).join("").toUpperCase();
}

export function PersonAvatar({ member, size = "sm" }: { member: Pick<Member, "login" | "you" | "userId">; size?: "sm" | "md" | "lg" }) {
  const name = memberDisplayName(member);
  return <Avatar kind="person" size={size} initials={memberInitials(name)} label={name} />;
}

export function WorkLabelTag({ label }: { label: WorkLabel }) {
  return <Tag hue={label.color} title={label.name}>{label.name}</Tag>;
}

export function WorkLabelPicker({ labels, selectedIds, onChange, disabled = false, className = "" }: {
  labels: readonly WorkLabel[];
  selectedIds: readonly string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  className?: string;
}) {
  const selected = labels.filter((label) => selectedIds.includes(label.id));
  return <Menu align="start" className="w-56" trigger={({ open, toggle }) => <button type="button" aria-label="Labels" aria-haspopup="menu" aria-expanded={open} disabled={disabled}
    onClick={toggle} className={`inline-flex min-h-7 max-w-full items-center gap-1 rounded-md px-1 text-[13px] text-foreground hover:bg-field-hover disabled:opacity-50 ${className}`}>
    {selected.length > 0
      ? <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">{selected.map((label) => <WorkLabelTag key={label.id} label={label} />)}</span>
      : <span className="text-muted-foreground">Label</span>}
    <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-faint" />
  </button>}>
    {(close) => <>
      {labels.length === 0
        ? <p className="px-3 py-2 text-xs text-muted-foreground">No project labels.</p>
        : labels.map((label) => {
          const checked = selectedIds.includes(label.id);
          return <button key={label.id} type="button" role="menuitemcheckbox" aria-checked={checked}
            onClick={() => onChange(checked ? selectedIds.filter((id) => id !== label.id) : [...selectedIds, label.id])}
            className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-accent">
            {checked ? <Check aria-hidden="true" className="size-3.5 text-info" /> : <span aria-hidden="true" className="size-3.5" />}
            <WorkLabelTag label={label} />
          </button>;
        })}
      {selected.length > 0 && <MenuItem onClick={() => { onChange([]); close(); }}>Clear labels</MenuItem>}
    </>}
  </Menu>;
}

export function SponsorPicker({ members, selectedUserId, onChange, disabled = false }: {
  members: readonly Member[];
  selectedUserId: string | null;
  onChange: (userId: string | null) => void;
  disabled?: boolean;
}) {
  const selected = members.find((member) => member.userId === selectedUserId);
  return <Menu align="start" className="w-64" trigger={({ open, toggle }) => <button type="button" aria-label="Sponsor" aria-haspopup="menu" aria-expanded={open} disabled={disabled}
    onClick={toggle} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md px-1 text-[13px] text-foreground hover:bg-field-hover disabled:opacity-50">
    {selected ? <><PersonAvatar member={selected} /><span className="max-w-40 truncate">{memberDisplayName(selected)}</span></>
      : <span className="text-muted-foreground">Sponsor</span>}
    <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-faint" />
  </button>}>
    {(close) => <>
      <MenuItem onClick={() => { onChange(null); close(); }}>Unassigned</MenuItem>
      {members.map((member) => <MenuItem key={member.userId} onClick={() => { onChange(member.userId); close(); }}>
        <PersonAvatar member={member} />{memberDisplayName(member)}
      </MenuItem>)}
      {members.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">Project members are unavailable.</p>}
    </>}
  </Menu>;
}

export function AgentAssigneeField({ value, onChange, onCommit, disabled = false, compact = false }: {
  value: string;
  onChange: (value: string) => void;
  onCommit?: () => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  return <label className={`field-focus inline-flex min-w-0 items-center gap-1.5 rounded-md border border-input bg-field px-2 ${compact ? "h-7" : "h-8"}`}>
    <Avatar kind="agent" size="sm" label={value || "Agent assignee"} />
    <input aria-label="Agent assignee" value={value} onChange={(event) => onChange(event.target.value)} onBlur={onCommit} disabled={disabled}
      maxLength={128} placeholder="Agent name" className="h-7 min-w-0 w-32 bg-transparent text-[13px] text-foreground placeholder:text-faint disabled:opacity-50" />
  </label>;
}
