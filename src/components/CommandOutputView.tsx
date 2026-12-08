import React, { useMemo, useState } from 'react';
import type { JobLogEntry, JobPhase } from '../types/recorder';

interface CommandOutputViewProps {
  logs: JobLogEntry[];
  phase: JobPhase;
}

export const CommandOutputView: React.FC<CommandOutputViewProps> = ({
  logs,
  phase,
}) => {
  const [filterPhase, setFilterPhase] = useState<'all' | JobPhase>('all');
  const safeLogs = Array.isArray(logs) ? logs : [];

  const filtered = useMemo(() => {
    if (filterPhase === 'all') return safeLogs;
    return safeLogs.filter((l) => l.phase === filterPhase);
  }, [safeLogs, filterPhase]);

  const filters: Array<{ id: 'all' | JobPhase; label: string }> = [
    { id: 'all', label: 'All Output' },
    { id: 'formatting', label: 'dvd+rw-format' },
    { id: 'recording', label: 'ffmpeg' },
    { id: 'authoring', label: 'dvdauthor' },
    { id: 'burning', label: 'growisofs' },
    { id: 'cleaning', label: 'Cleanup' },
  ];

  return (
    <section className="bg-[#12151b] border border-white/10 rounded-xl overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 border-b border-white/10">
        <div>
          <h2 className="font-[var(--font-display)] text-base font-semibold text-white">
            Command Execution Log
          </h2>
          <p className="text-xs font-mono text-slate-400">
            Current state: {phase} · {logs.length} log entries
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 bg-[#0b0d10] border border-white/10 rounded-lg p-1">
          {filters.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilterPhase(f.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                filterPhase === f.id
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-[#080a0d] p-4 font-mono text-xs leading-relaxed h-[520px] overflow-y-auto space-y-1">
        {filtered.length === 0 ? (
          <div className="text-slate-500 py-8 text-center">
            No command output recorded yet. Start a disc recording job to stream live output from dvd+rw-format, ffmpeg, dvdauthor, and growisofs.
          </div>
        ) : (
          filtered.map((entry, idx) => (
            <div key={`${entry.timestamp}-${idx}`} className="flex gap-3">
              <span className="text-slate-500 shrink-0 tabular-nums">
                {new Date(entry.timestamp).toLocaleTimeString()}
              </span>
              <span className="text-slate-400 shrink-0 w-20">
                [{entry.phase}]
              </span>
              <span
                className={`break-all ${
                  entry.stream === 'error'
                    ? 'text-red-400'
                    : entry.stream === 'info'
                    ? 'text-emerald-300'
                    : 'text-slate-200'
                }`}
              >
                {entry.message}
              </span>
            </div>
          ))
        )}
      </div>
    </section>
  );
};
