import React from 'react';
import { Check, Disc, Film, Flame, HardDrive, Trash2 } from 'lucide-react';
import { formatVideoKbps } from '../lib/bitratePlanner';
import type { ActiveJobState, JobPhase } from '../types/recorder';

interface PipelineStripProps {
  job: ActiveJobState;
  selectedDrive?: string;
  hostOs?: 'linux' | 'darwin' | 'win32' | 'other';
}

interface StageDef {
  id: JobPhase;
  label: string;
  command: string;
  icon: React.ComponentType<{ className?: string }>;
}

const STAGES: StageDef[] = [
  {
    id: 'formatting',
    label: '1. Format DVD-RW',
    command: 'dvd+rw-format',
    icon: Disc,
  },
  {
    id: 'recording',
    label: '2. Record MPG',
    command: 'ffmpeg 2500k/96k',
    icon: Film,
  },
  {
    id: 'authoring',
    label: '3. Author VIDEO_TS',
    command: 'dvdauthor',
    icon: HardDrive,
  },
  {
    id: 'burning',
    label: '4. Burn & Finalize',
    command: 'growisofs -dvd-compat',
    icon: Flame,
  },
  {
    id: 'cleaning',
    label: '5. Delete Temp MPG',
    command: 'rm temp .mpg',
    icon: Trash2,
  },
];

const ORDER: Record<JobPhase, number> = {
  idle: -1,
  formatting: 0,
  recording: 1,
  authoring: 2,
  burning: 3,
  cleaning: 4,
  completed: 5,
  error: -1,
  cancelled: -1,
};

export const PipelineStrip: React.FC<PipelineStripProps> = ({
  job,
  selectedDrive,
  hostOs = 'linux',
}) => {
  const currentIdx = ORDER[job.phase];
  const isSelectedPreFormatted = Boolean(
    selectedDrive &&
      Array.isArray(job.preFormattedDrives) &&
      job.preFormattedDrives.includes(selectedDrive)
  );

  const getDetailText = (stageId: JobPhase): string => {
    if (stageId === 'formatting') {
      if (job.phase === 'formatting') return 'Formatting disc...';
      if (job.skipFormat && (currentIdx >= 1 || job.phase === 'completed')) {
        return 'Skipped (Pre-formatted)';
      }
      if (currentIdx > 0) return 'Formatted';
      if (isSelectedPreFormatted) return 'Pre-formatted · Will skip';
      return 'Pre-record format';
    }
    if (stageId === 'recording') {
      const mb = (job.tempMpgBytes / (1024 * 1024)).toFixed(1);
      const specText = `${formatVideoKbps(job.videoBitrateKbps)}k + ${job.audioBitrateKbps}k AC-3`;
      if (job.phase === 'recording') return `${mb} MB (${specText})`;
      if (currentIdx > 1) return `MPG captured (${specText})`;
      return specText;
    }
    if (stageId === 'authoring') {
      if (job.phase === 'authoring') {
        return job.authorProgressPct !== null
          ? `Authoring ${job.authorProgressPct}%`
          : 'Building VIDEO_TS...';
      }
      if (currentIdx > 2) return 'IFO/BUP/VOB ready';
      return 'DVD-Video structure';
    }
    if (stageId === 'burning') {
      if (job.phase === 'burning') {
        return job.burnProgressPct !== null
          ? `Writing ${job.burnProgressPct.toFixed(1)}%`
          : 'Burning disc...';
      }
      if (currentIdx > 3) return 'Finalized disc';
      return 'Player compatible';
    }
    if (stageId === 'cleaning') {
      if (job.phase === 'cleaning') return 'Removing temp MPG...';
      if (job.phase === 'completed' && job.tempMpgDeleted) return 'Temp MPG deleted';
      return 'Auto-delete after burn';
    }
    return '';
  };

  return (
    <section className="bg-[#12151b] border border-white/10 rounded-xl p-4">
      <div className="flex items-center justify-between gap-4 mb-3">
        <h3 className="text-sm font-medium text-white">
          Automated Disc Pipeline
        </h3>
        <span className="text-xs font-mono text-slate-400 tabular-nums">
          {job.phase === 'idle' &&
            (isSelectedPreFormatted
              ? `Ready · ${selectedDrive} pre-formatted · Record & Burn skips format`
              : 'Ready · Formats RW beforehand · Deletes MPG after burn')}
          {job.phase === 'completed' &&
            `Completed · ${job.volumeLabel} finalized on ${job.drive} · Temp MPG deleted`}
          {job.phase === 'error' && `Error · ${job.errorMessage || 'Pipeline failed'}`}
          {job.phase === 'cancelled' && 'Cancelled · Temp files cleaned'}
          {['formatting', 'recording', 'authoring', 'burning', 'cleaning'].includes(
            job.phase
          ) && `Active Job · ${job.volumeLabel} on ${job.drive}`}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-5 gap-2.5">
        {STAGES.map((stage, idx) => {
          const Icon = stage.icon;
          const isDone =
            job.phase === 'completed' || (currentIdx > idx && currentIdx >= 0);
          const isActive = job.phase === stage.id;

          return (
            <div
              key={stage.id}
              className={`rounded-lg border p-3 transition-colors ${
                isActive
                  ? 'bg-[#1a1f29] border-amber-500/60'
                  : isDone
                  ? 'bg-[#121a16] border-emerald-500/30'
                  : 'bg-[#0d1015] border-white/8'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span
                  className={`text-xs font-medium whitespace-nowrap truncate ${
                    isActive
                      ? 'text-amber-300'
                      : isDone
                      ? 'text-emerald-400'
                      : 'text-slate-300'
                  }`}
                >
                  {stage.label}
                </span>
                {isDone ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : (
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isActive ? 'text-amber-400' : 'text-slate-500'
                    }`}
                  />
                )}
              </div>
              <div className="text-[11px] font-mono text-slate-400 truncate">
                {stage.id === 'recording'
                  ? `ffmpeg ${formatVideoKbps(job.videoBitrateKbps)}k/${job.audioBitrateKbps}k`
                  : stage.id === 'formatting'
                  ? hostOs === 'win32'
                    ? 'IMAPI2 erase'
                    : hostOs === 'darwin'
                    ? 'drutil erase'
                    : stage.command
                  : stage.id === 'burning'
                  ? hostOs === 'win32'
                    ? 'IMAPI2 UDF burn'
                    : hostOs === 'darwin'
                    ? 'hdiutil burn'
                    : stage.command
                  : stage.command}
              </div>
              <div
                className={`text-[11px] font-mono mt-1 tabular-nums truncate ${
                  isActive
                    ? 'text-amber-200'
                    : isDone
                    ? 'text-emerald-300/80'
                    : 'text-slate-500'
                }`}
              >
                {getDetailText(stage.id)}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
