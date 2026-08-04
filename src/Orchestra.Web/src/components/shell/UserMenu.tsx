import { useMsal } from '@azure/msal-react';
import { Link } from '@tanstack/react-router';
import { LogOut, Settings, UserCog } from 'lucide-react';
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui';
import { clearLocalDevSubject, isLocalDevAuth } from '../../auth/msalConfig';
import { useMe } from '../../hooks/queries';
import type { Me } from '../../services/api';

/**
 * Who am I, and how do I stop being them.
 *
 * The version this replaces called `useMsal()` unconditionally, so under local-dev
 * header auth — where `main.tsx` skips `MsalProvider` entirely — it rendered
 * nothing at all. The header showed no identity and no way to sign out, and
 * `TESTING-LOCALLY.md` had to tell people to change identity by typing into the
 * browser console.
 *
 * The mode is chosen the same way `AuthGuard` chooses it: a branch on
 * `isLocalDevAuth()`, which is a module constant after bootstrap, so each subtree
 * calls a fixed set of hooks and only the MSAL subtree touches `useMsal`.
 */
export function UserMenu() {
  const { data: me } = useMe();
  return isLocalDevAuth() ? <LocalDevUserMenu me={me} /> : <MsalUserMenu me={me} />;
}

function initials(name: string): string {
  return (
    name
      .split(/[\s@._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() ?? '')
      .join('') || '?'
  );
}

function Trigger({ label, dev }: { label: string; dev?: boolean }) {
  return (
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="sm" className="gap-2 pl-1 pr-2">
        <span className="flex size-6 items-center justify-center rounded-full bg-primary/20 text-[0.65rem] font-semibold text-primary">
          {initials(label)}
        </span>
        <span className="hidden max-w-36 truncate sm:inline">{label}</span>
        {dev && (
          <Badge variant="warning" className="hidden md:inline-flex">
            dev
          </Badge>
        )}
      </Button>
    </DropdownMenuTrigger>
  );
}

/** Tenant and teams, shown in both modes — it is the context every rule is evaluated in. */
function Identity({ me }: { me?: Me }) {
  if (!me) return null;
  return (
    <>
      <DropdownMenuLabel className="font-normal">
        <div className="truncate text-sm font-medium text-foreground">{me.displayName}</div>
        {me.email && <div className="truncate text-xs">{me.email}</div>}
        <div className="mt-1 truncate text-xs">
          {me.tenant.name} · {me.tenant.mode}
        </div>
        {me.teams.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {me.teams.map((t) => (
              <Badge key={t.id} variant="outline" title={`role: ${t.role}`}>
                {t.name} · {t.role}
              </Badge>
            ))}
          </div>
        )}
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
    </>
  );
}

/** Account settings. Present in both modes: the preference is the person's, not the auth scheme's. */
function SettingsItem() {
  return (
    <DropdownMenuItem asChild>
      <Link to="/settings">
        <Settings />
        Settings
      </Link>
    </DropdownMenuItem>
  );
}

function MsalUserMenu({ me }: { me?: Me }) {
  const { instance, accounts } = useMsal();
  const account = accounts[0];
  const label = me?.displayName || account?.name || account?.username;
  if (!label) return null;

  return (
    <DropdownMenu>
      <Trigger label={label} />
      <DropdownMenuContent>
        <Identity me={me} />
        <SettingsItem />
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => instance.logoutRedirect({ postLogoutRedirectUri: window.location.origin })}
        >
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LocalDevUserMenu({ me }: { me?: Me }) {
  // A full reload rather than a router navigation, deliberately: the identity is
  // read at request time by every cache entry already in memory, and there is no
  // correct way to keep a TanStack Query cache that was populated as somebody
  // else. Throwing the whole page away is the only honest reset.
  const switchIdentity = () => {
    clearLocalDevSubject();
    window.location.href = '/';
  };

  return (
    <DropdownMenu>
      <Trigger label={me?.displayName || 'Signing in…'} dev />
      <DropdownMenuContent className="min-w-56">
        <Identity me={me} />
        <SettingsItem />
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={switchIdentity}>
          <UserCog />
          Switch identity
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={switchIdentity}>
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
