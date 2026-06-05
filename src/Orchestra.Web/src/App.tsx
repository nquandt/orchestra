import { Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { version } from '../package.json'

function App() {
  const navigate = useNavigate()
  const location = useLocation()

  // Determine current tab based on route
  const currentTab = location.pathname.split('/')[1] || 'jobs'

  // Redirect root to /jobs
  if (location.pathname === '/') {
    navigate({ to: '/jobs' })
    return null
  }

  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '1rem' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0', borderBottom: '1px solid #333', paddingBottom: '0.75rem', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <span style={{ fontSize: '1.5rem' }}>🎵</span>
          <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Orchestra</h1>
          <span style={{ color: '#888', fontSize: '0.85rem' }}>Agent Orchestration Platform</span>
        </div>
        <div style={{ color: '#666', fontSize: '0.75rem', fontFamily: 'monospace' }}>v{version}</div>
      </header>

      {/* Tab Nav */}
      {!location.pathname.includes('/jobs/') && (
        <nav style={{ display: 'flex', gap: 0, borderBottom: '1px solid #333', marginBottom: '1rem' }}>
          <TabButton label="Jobs" active={currentTab === 'jobs'} onClick={() => navigate({ to: '/jobs' })} />
          <TabButton label="Tasks" active={currentTab === 'tasks'} onClick={() => navigate({ to: '/tasks' })} />
          <TabButton label="Events" active={currentTab === 'events'} onClick={() => navigate({ to: '/events' })} />
        </nav>
      )}

      {/* Content */}
      <Outlet />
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

export default App
