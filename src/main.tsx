import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('DeckWrite UI crash caught by ErrorBoundary:', error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen bg-[#0b0d10] text-[#e6e9ef] flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-[#12151b] border border-red-500/40 rounded-xl p-6 space-y-3">
            <h1 className="text-lg font-bold text-white">
              DeckWrite Interface Error
            </h1>
            <p className="text-xs text-slate-300">
              A browser runtime error prevented rendering. Reload the page or check the details below:
            </p>
            <pre className="bg-[#080a0d] border border-white/10 rounded-lg p-3 text-xs font-mono text-red-300 overflow-x-auto whitespace-pre-wrap">
              {this.state.error.message || String(this.state.error)}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 text-xs font-semibold bg-white text-slate-950 hover:bg-slate-200 rounded-lg transition-colors"
            >
              Reload DeckWrite
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <RootErrorBoundary>
    <App />
  </RootErrorBoundary>
);
