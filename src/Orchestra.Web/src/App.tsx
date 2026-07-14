import { Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { useMsal } from '@azure/msal-react'
import { version } from '../package.json'
import { AuthGuard } from './auth/AuthGuard'

function App() {
  const navigate = useNavigate()
  const location = useLocation()
  const [showVersionTooltip, setShowVersionTooltip] = useState(false)

  // Determine current tab based on route
  const currentTab = location.pathname.split('/')[1] || 'jobs'

  // Redirect root to /jobs
  if (location.pathname === '/') {
    navigate({ to: '/jobs', search: {} })
    return null
  }

  // Determine source of build (Docker or Git)
  const isDockerBuild = __DOCKER_IMAGE_ID__ !== 'unknown'
  const buildSource = isDockerBuild ? __DOCKER_IMAGE_ID__ : __GIT_COMMIT_HASH__
  const buildSourceLabel = isDockerBuild ? 'docker' : 'git'

  return (
    <AuthGuard>
    <div style={{ maxWidth: '1800px', margin: '0 auto', padding: '1rem' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0', borderBottom: '1px solid #333', paddingBottom: '0.75rem', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <span style={{ fontSize: '1.5rem' }}>🎵</span>
          <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Orchestra</h1>
          <span style={{ color: '#888', fontSize: '0.85rem' }}>Agent Orchestration Platform</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <UserInfo />
          <VersionDisplay 
            version={version}
            buildSource={buildSource}
            buildSourceLabel={buildSourceLabel}
            showTooltip={showVersionTooltip}
            onMouseEnter={() => setShowVersionTooltip(true)}
            onMouseLeave={() => setShowVersionTooltip(false)}
          />
        </div>
      </header>

      {/* Tab Nav */}
      {!/^\/(jobs|sessions)\/./.test(location.pathname) && (
        <nav style={{ display: 'flex', gap: 0, borderBottom: '1px solid #333', marginBottom: '1rem' }}>
          <TabButton label="Jobs" active={currentTab === 'jobs'} onClick={() => navigate({ to: '/jobs', search: {} })} />
          <TabButton label="Sessions" active={currentTab === 'sessions'} onClick={() => navigate({ to: '/sessions', search: {} })} />
          <TabButton label="Tasks" active={currentTab === 'tasks'} onClick={() => navigate({ to: '/tasks', search: {} })} />
          <TabButton label="Projects" active={currentTab === 'projects'} onClick={() => navigate({ to: '/projects', search: {} })} />
          <TabButton label="Repos" active={currentTab === 'repos'} onClick={() => navigate({ to: '/repos', search: {} })} />
          <TabButton label="Events" active={currentTab === 'events'} onClick={() => navigate({ to: '/events', search: {} })} />
        </nav>
      )}

      {/* Content */}
      <Outlet />
    </div>
    </AuthGuard>
  )
}

function VersionDisplay({
  version,
  buildSource,
  buildSourceLabel,
  showTooltip,
  onMouseEnter,
  onMouseLeave,
}: {
  version: string
  buildSource: string
  buildSourceLabel: 'docker' | 'git'
  showTooltip: boolean
  onMouseEnter: () => void
  onMouseLeave: () => void
}) {
  const isShort = buildSource.length <= 12
  const displayHash = isShort ? buildSource : buildSource.substring(0, 12)

  return (
    <div
      style={{ position: 'relative' }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div
        style={{
          color: '#666',
          fontSize: '0.75rem',
          fontFamily: 'monospace',
          cursor: 'help',
          padding: '4px 8px',
          borderRadius: '4px',
          border: '1px solid transparent',
          transition: 'all 0.15s',
          ...(showTooltip && {
            backgroundColor: '#1a1a1a',
            borderColor: '#444',
          }),
        }}
      >
        v{version} ({buildSourceLabel}: {displayHash})
      </div>

      {/* Tooltip */}
      {showTooltip && (
        <div
          style={{
            position: 'absolute',
            bottom: '100%',
            right: 0,
            marginBottom: '8px',
            backgroundColor: '#0d1117',
            border: '1px solid #30363d',
            borderRadius: '6px',
            padding: '12px',
            fontSize: '0.7rem',
            fontFamily: 'monospace',
            whiteSpace: 'nowrap',
            zIndex: 1000,
            boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
            color: '#8b949e',
          }}
        >
          <div>Version: {version}</div>
          <div>{buildSourceLabel}: {buildSource}</div>
          {__GIT_COMMIT_DATE__ !== 'unknown' && (
            <div>Date: {__GIT_COMMIT_DATE__}</div>
          )}
          {__APP_BUILD_TIME__ !== 'unknown' && (
            <div>Built: {new Date(__APP_BUILD_TIME__).toLocaleString()}</div>
          )}
        </div>
      )}
    </div>
  )
}

function TabButton({ label, active, onClick }: { label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      style={{
        padding: '0.6rem 1.25rem',
        border: 'none',
        borderBottom: active ? '2px solid #58a6ff' : '2px solid transparent',
        background: 'none',
        color: active ? '#c9d1d9' : '#8b949e',
        fontWeight: active ? 600 : 400,
        fontSize: '0.9rem',
        cursor: 'pointer',
        transition: 'color 0.15s, border-color 0.15s',
      }}
    >
      {label}
    </button>
  )
}

function UserInfo() {
  const { instance, accounts } = useMsal();
  const account = accounts[0];
  if (!account) return null;

  const handleSignOut = () => {
    instance.logoutRedirect({ postLogoutRedirectUri: window.location.origin });
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <span style={{ fontSize: '0.8rem', color: '#8b949e', maxWidth: '200px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {account.name || account.username}
      </span>
      <button
        onClick={handleSignOut}
        style={{ fontSize: '0.75rem', padding: '3px 10px', backgroundColor: 'transparent', border: '1px solid #444', color: '#8b949e' }}
      >
        Sign out
      </button>
    </div>
  );
}

export default App
