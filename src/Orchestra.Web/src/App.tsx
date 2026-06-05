import { useState } from 'react';
import { Dashboard } from './pages/Dashboard';
import { JobView } from './pages/JobView';
import { TaskBoard } from './pages/TaskBoard';
import { EventsFeed } from './pages/EventsFeed';

type Tab = 'jobs' | 'tasks' | 'events';

function App() {
  const [tab, setTab] = useState<Tab>('jobs');
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  const handleSelectJob = (id: string) => {
    setSelectedJobId(id);
    setTab('jobs');
  };

  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto', padding: '1rem' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0', borderBottom: '1px solid #333', paddingBottom: '0.75rem' }}>
        <span style={{ fontSize: '1.5rem' }}>🎵</span>
        <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Orchestra</h1>
        <span style={{ color: '#888', fontSize: '0.85rem' }}>Agent Orchestration Platform</span>
      </header>

      {/* Tab Nav */}
      {!selectedJobId && (
        <nav style={{ display: 'flex', gap: 0, borderBottom: '1px solid #333', marginBottom: '1rem' }}>
          <TabButton label="Jobs" active={tab === 'jobs'} onClick={() => setTab('jobs')} />
          <TabButton label="Tasks" active={tab === 'tasks'} onClick={() => setTab('tasks')} />
          <TabButton label="Events" active={tab === 'events'} onClick={() => setTab('events')} />
        </nav>
      )}

      {/* Content */}
      {selectedJobId ? (
        <JobView jobId={selectedJobId} onBack={() => setSelectedJobId(null)} />
      ) : tab === 'jobs' ? (
        <Dashboard onSelectJob={handleSelectJob} />
      ) : tab === 'tasks' ? (
        <TaskBoard onSelectJob={handleSelectJob} />
      ) : (
        <EventsFeed onSelectJob={handleSelectJob} />
      )}
    </div>
  );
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
  );
}

export default App;
