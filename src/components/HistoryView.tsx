import React from 'react';
import { CheckCircle2, Trash2, XCircle } from 'lucide-react';
import type { CompletedJobRecord } from '../types/recorder';

interface HistoryViewProps {
  history: CompletedJobRecord[];
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(
    r
  ).padStart(2, '0')}`;
}

export const HistoryView: React.FC<HistoryViewProps> = ({ history }) => {
  return (
    <section className="bg-[#12151b] border border-white/10 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-white/10">
        <h2 className="font-[var(--font-display)] text-base font-semibold text-white">
          Disc Burn &amp; Cleanup Log
        </h2>
        <p className="text-xs text-slate-400 mt-0.5">
          Completed DVD-RW sessions and verification that temporary MPG files were deleted after burning.
        </p>
      </div>

      {history.length === 0 ? (
        <div className="p-8 text-center text-sm text-slate-400">
          No completed or attempted disc burns recorded yet on this system.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/10 text-xs font-mono text-slate-400">
                <th className="py-2.5 px-5 font-medium">Finished</th>
                <th className="py-2.5 px-5 font-medium">Volume Label</th>
                <th className="py-2.5 px-5 font-medium">Drive</th>
                <th className="py-2.5 px-5 font-medium">Standard</th>
                <th className="py-2.5 px-5 font-medium text-right">Duration</th>
                <th className="py-2.5 px-5 font-medium text-right">MPG Size</th>
                <th className="py-2.5 px-5 font-medium">Temp MPG</th>
                <th className="py-2.5 px-5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-sm">
              {history.map((item) => (
                <tr key={item.jobId} className="hover:bg-white/[0.02]">
                  <td className="py-3 px-5 font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                    {new Date(item.finishedAt).toLocaleString()}
                  </td>
                  <td className="py-3 px-5 font-mono text-xs text-white">
                    {item.volumeLabel}
                  </td>
                  <td className="py-3 px-5 font-mono text-xs text-slate-300">
                    {item.drive}
                  </td>
                  <td className="py-3 px-5 font-mono text-xs text-slate-300 uppercase">
                    {item.tvStandard}
                  </td>
                  <td className="py-3 px-5 font-mono text-xs text-slate-200 text-right tabular-nums">
                    {formatDuration(item.durationSeconds)}
                  </td>
                  <td className="py-3 px-5 font-mono text-xs text-slate-200 text-right tabular-nums">
                    {(item.recordedBytes / (1024 * 1024)).toFixed(1)} MB
                  </td>
                  <td className="py-3 px-5 text-xs">
                    {item.tempMpgDeleted ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-400">
                        <Trash2 className="w-3.5 h-3.5" />
                        Deleted
                      </span>
                    ) : (
                      <span className="text-slate-400">Not created</span>
                    )}
                  </td>
                  <td className="py-3 px-5 text-xs">
                    {item.status === 'completed' ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Finalized
                      </span>
                    ) : (
                      <span
                        className="inline-flex items-center gap-1.5 text-red-400 font-medium"
                        title={item.summary}
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        {item.status}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};
