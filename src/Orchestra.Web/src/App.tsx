import { useState } from 'react';
import { Dashboard } from './pages/Dashboard';
import { JobView } from './pages/JobView';

function App() {
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);

  return (
    <div style={{ maxWidth: '960px', margin: '0 auto', padding: '1rem' }}>
      <header style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.5rem', borderBottom: '1px solid #333', paddingBottom: '0.75rem' }}>
        <span style={{ fontSize: '1.5rem' }}>🎵</span>
        <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Orchestra</h1>
        <span style={{ color: '#888', fontSize: '0.85rem' }}>Agent Orchestration Platform</span>
      </header>

      {selectedJobId ? (
        <JobView jobId={selectedJobId} onBack={() => setSelectedJobId(null)} />
      ) : (
        <Dashboard onSelectJob={setSelectedJobId} />
      )}
    </div>
  );
}

export default App;
