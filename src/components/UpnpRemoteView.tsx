import React, { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  Check,
  Copy,
  Download,
  Radio,
  RefreshCw,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type {
  ActiveJobState,
  AspectRatioMode,
  CaptureEngineMode,
  FormatMode,
  QualityMode,
  ScheduledRecording,
  SystemCapabilities,
  TvStandard,
  UpnpStatus,
} from '../types/recorder';

interface PackageInfo {
  available: boolean;
  filename: string;
  sizeBytes: number;
  sha256: string | null;
}

interface UpnpRemoteViewProps {
  schedules: ScheduledRecording[];
  capabilities: SystemCapabilities | null;
  jobState: ActiveJobState;
  defaultDrive: string;
  defaultTvStandard: TvStandard;
  defaultAspectRatio: AspectRatioMode;
  defaultFormatMode: FormatMode;
  defaultQualityMode: QualityMode;
  defaultCaptureEngine: CaptureEngineMode;
  defaultLinuxVideo: string;
  defaultLinuxAudio: string;
  onSchedulesUpdated: (schedules: ScheduledRecording[]) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function defaultLocalDatetimeValue(): string {
  const d = new Date(Date.now() + 15 * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export const UpnpRemoteView: React.FC<UpnpRemoteViewProps> = ({
  schedules,
  capabilities,
  jobState,
  defaultDrive,
  defaultTvStandard,
  defaultAspectRatio,
  defaultFormatMode,
  defaultQualityMode,
  defaultCaptureEngine,
  defaultLinuxVideo,
  defaultLinuxAudio,
  onSchedulesUpdated,
}) => {
  const [upnp, setUpnp] = useState<UpnpStatus | null>(null);
  const [friendlyName, setFriendlyName] = useState('');
  const [savingUpnp, setSavingUpnp] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [androidInfo, setAndroidInfo] = useState<PackageInfo | null>(null);
  const [iosInfo, setIosInfo] = useState<PackageInfo | null>(null);

  // Schedule form state
  const [scheduleMode, setScheduleMode] = useState<'delay' | 'exact'>('delay');
  const [delayMinutes, setDelayMinutes] = useState(15);
  const [exactDatetime, setExactDatetime] = useState(defaultLocalDatetimeValue);
  const [durationMinutes, setDurationMinutes] = useState(120);
  const [volumeLabel, setVolumeLabel] = useState('FIOS_SCHEDULED');
  const [drive, setDrive] = useState(defaultDrive);
  const [tvStandard, setTvStandard] = useState<TvStandard>(defaultTvStandard);
  const [qualityMode, setQualityMode] = useState<QualityMode>(defaultQualityMode);
  const [scheduling, setScheduling] = useState(false);
  const [schedError, setSchedError] = useState<string | null>(null);

  useEffect(() => {
    setDrive(defaultDrive);
  }, [defaultDrive]);

  const loadRemoteData = useCallback(async () => {
    try {
      const [uRes, aRes, iRes] = await Promise.all([
        fetch('/api/upnp/status'),
        fetch('/api/package/android/info'),
        fetch('/api/package/ios/info'),
      ]);
      if (uRes.ok) {
        const u = (await uRes.json()) as UpnpStatus;
        setUpnp(u);
        setFriendlyName((prev) => prev || u.friendlyName);
      }
      if (aRes.ok) {
        setAndroidInfo((await aRes.json()) as PackageInfo);
      }
      if (iRes.ok) {
        setIosInfo((await iRes.json()) as PackageInfo);
      }
    } catch {
      // ignore transient poll error
    }
  }, []);

  useEffect(() => {
    void loadRemoteData();
    const timer = window.setInterval(() => {
      void loadRemoteData();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [loadRemoteData]);

  const handleToggleUpnp = async (enabled: boolean) => {
    setSavingUpnp(true);
    try {
      const res = await fetch('/api/upnp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, friendlyName }),
      });
      if (res.ok) {
        const u = (await res.json()) as UpnpStatus;
        setUpnp(u);
      }
    } finally {
      setSavingUpnp(false);
    }
  };

  const handleSaveFriendlyName = async () => {
    setSavingUpnp(true);
    try {
      const res = await fetch('/api/upnp/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ friendlyName }),
      });
      if (res.ok) {
        const u = (await res.json()) as UpnpStatus;
        setUpnp(u);
      }
    } finally {
      setSavingUpnp(false);
    }
  };

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedUrl(value);
      window.setTimeout(() => setCopiedUrl(null), 1800);
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSchedError(null);
    setScheduling(true);
    try {
      const [audioBackendRaw, audioId] = defaultLinuxAudio
        ? defaultLinuxAudio.split('|')
        : ['', ''];
      const audioBackend =
        audioBackendRaw === 'alsa' ||
        audioBackendRaw === 'avfoundation' ||
        audioBackendRaw === 'dshow'
          ? audioBackendRaw
          : 'pulse';

      const scheduledAt =
        scheduleMode === 'exact' ? new Date(exactDatetime).toISOString() : undefined;

      const res = await fetch('/api/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheduledAt,
          delayMinutes: scheduleMode === 'delay' ? delayMinutes : undefined,
          payload: {
            captureEngine:
              defaultCaptureEngine === 'linux-v4l2' ||
              (capabilities?.linuxVideoDevices.length ?? 0) > 0
                ? 'linux-v4l2'
                : 'browser-stream',
            drive,
            volumeLabel,
            tvStandard,
            aspectRatio: defaultAspectRatio,
            formatMode: defaultFormatMode,
            qualityMode,
            durationSeconds: Math.max(10, durationMinutes * 60),
            linuxVideoDevice:
              defaultLinuxVideo || capabilities?.linuxVideoDevices[0]?.device,
            linuxAudioDevice: audioId || undefined,
            linuxAudioBackend: audioBackend,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Unable to schedule recording.');
      }
      const listRes = await fetch('/api/schedule');
      if (listRes.ok) {
        onSchedulesUpdated((await listRes.json()) as ScheduledRecording[]);
      }
    } catch (err) {
      setSchedError(
        err instanceof Error ? err.message : 'Unable to create schedule.'
      );
    } finally {
      setScheduling(false);
    }
  };

  const handleCancelSchedule = async (id: string) => {
    const res = await fetch(`/api/schedule/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
    });
    if (res.ok) {
      const data = (await res.json()) as { schedules?: ScheduledRecording[] };
      if (Array.isArray(data.schedules)) {
        onSchedulesUpdated(data.schedules);
      }
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Banner: UPnP Discovery & Legacy Mobile Bridge */}
      <section className="bg-[#12151b] border border-white/10 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <Radio className="w-5 h-5 text-emerald-400 shrink-0" />
              <h2 className="font-[var(--font-display)] text-xl font-semibold text-white">
                UPnP Discovery &amp; Mobile Remote Control
              </h2>
            </div>
            <p className="text-sm text-slate-400 max-w-3xl">
              Broadcasts a standard UPnP / SSDP recorder service (port 1900 UDP) with SOAP actions, plain HTTP REST, and universal MJPEG live video preview so Android 4.4–16 and iOS 8–27 devices can discover this computer without modern browser features.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={savingUpnp}
              onClick={() => void handleToggleUpnp(!(upnp?.enabled ?? true))}
              className={`px-3.5 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap ${
                upnp?.enabled
                  ? 'bg-emerald-950/60 hover:bg-emerald-900/60 text-emerald-200 border-emerald-500/40'
                  : 'bg-[#181c24] hover:bg-[#222834] text-slate-300 border-white/10'
              }`}
            >
              {upnp?.enabled ? 'UPnP Enabled' : 'UPnP Disabled'}
            </button>
            <button
              type="button"
              onClick={() => void loadRemoteData()}
              className="p-2 text-slate-300 hover:text-white bg-[#181c24] hover:bg-[#222834] border border-white/10 rounded-lg transition-colors"
              title="Refresh UPnP status"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {upnp?.lastError && (
          <div className="bg-[#1b1512] border border-amber-500/40 rounded-lg px-4 py-2.5 text-xs font-mono text-amber-200">
            {upnp.lastError}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="bg-[#0b0d10] border border-white/10 rounded-lg p-4 space-y-2.5">
            <div className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">
              UPnP / SSDP Status
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Multicast UDP 1900</span>
              <span
                className={`font-mono font-semibold ${
                  upnp?.listening ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {upnp?.listening ? 'ADVERTISING' : 'STANDBY / PORT BUSY'}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Active Mobile Viewers</span>
              <span className="font-mono text-white tabular-nums">
                {upnp?.activeRemoteViewers ?? 0}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">M-SEARCH / NOTIFY</span>
              <span className="font-mono text-slate-300 tabular-nums">
                {upnp?.mSearchCount ?? 0} / {upnp?.notifyCount ?? 0}
              </span>
            </div>
            <div className="pt-2 border-t border-white/10 flex items-center gap-2">
              <input
                type="text"
                value={friendlyName}
                onChange={(e) => setFriendlyName(e.target.value)}
                maxLength={64}
                placeholder="DeckWrite Name"
                className="flex-1 min-w-0 bg-[#12151b] border border-white/15 rounded px-2.5 py-1.5 text-xs font-mono text-white focus:outline-none focus:border-white/40"
              />
              <button
                type="button"
                disabled={savingUpnp}
                onClick={handleSaveFriendlyName}
                className="px-2.5 py-1.5 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-white border border-white/10 rounded transition-colors shrink-0"
              >
                Rename
              </button>
            </div>
          </div>

          <div className="lg:col-span-2 bg-[#0b0d10] border border-white/10 rounded-lg p-4 space-y-2.5">
            <div className="text-[11px] font-mono text-slate-400 uppercase tracking-wider">
              Endpoints for Android 4.4+ &amp; iOS 8–27
            </div>
            {[
              {
                label: 'Legacy Web Remote (Android 4.4 & iOS 8 Safari)',
                url: upnp?.remoteWebUrl || `${window.location.origin}/remote`,
              },
              {
                label: 'UPnP Device Description XML',
                url: upnp?.deviceXmlUrl || `${window.location.origin}/upnp/device.xml`,
              },
              {
                label: 'Live Capture MJPEG Stream (Preview While Burning)',
                url:
                  upnp?.previewMjpegUrl ||
                  `${window.location.origin}/api/remote/preview.mjpeg`,
              },
            ].map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-3 bg-[#12151b] border border-white/10 rounded px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="text-[11px] text-slate-400">{row.label}</div>
                  <div className="text-xs font-mono text-emerald-300 truncate">
                    {row.url}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopy(row.url)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-mono bg-[#181c24] hover:bg-[#222834] text-slate-200 border border-white/10 rounded transition-colors"
                  >
                    {copiedUrl === row.url ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
              </div>
            ))}
            {upnp && upnp.lanUrls.length > 0 && (
              <div className="text-[11px] font-mono text-slate-400 pt-1">
                LAN Addresses: {upnp.lanUrls.join(' · ')}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Mobile Native Apps Download Section */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Smartphone className="w-5 h-5 text-emerald-400 shrink-0" />
              <div>
                <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                  DeckWrite Remote for Android
                </h3>
                <p className="text-xs text-slate-400">
                  Android 4.4 KitKat (API 19) minimum – Latest Android (SDK 35)
                </p>
              </div>
            </div>
            <span className="text-[11px] font-mono text-emerald-300 bg-emerald-950/60 border border-emerald-500/30 rounded px-2 py-0.5">
              UPnP + MJPEG
            </span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Native Java Android app using MulticastLock UDP SSDP discovery + /24 subnet fallback, UPnP SOAP &amp; REST scheduling, and hardware-friendly BitmapFactory live MJPEG capture preview.
          </p>
          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[11px] font-mono text-slate-400 truncate">
              {androidInfo?.available
                ? `${androidInfo.filename} (${formatBytes(androidInfo.sizeBytes)})`
                : 'Build via GitHub Actions or npm run build:crossplatform'}
            </span>
            <a
              href="/api/package/android"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                androidInfo?.available
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                  : 'bg-[#181c24] text-slate-400 border border-white/10 pointer-events-none'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              Download Android
            </a>
          </div>
        </div>

        <div className="bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Smartphone className="w-5 h-5 text-sky-400 shrink-0" />
              <div>
                <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                  DeckWrite Remote for iOS
                </h3>
                <p className="text-xs text-slate-400">
                  iOS 8.0 minimum – iOS 27 maximum (Objective-C &amp; UIKit)
                </p>
              </div>
            </div>
            <span className="text-[11px] font-mono text-sky-300 bg-sky-950/60 border border-sky-500/30 rounded px-2 py-0.5">
              Xcode Project
            </span>
          </div>
          <p className="text-xs text-slate-300 leading-relaxed">
            Complete Xcode project written in Objective-C + UIKit for iOS 8 through iOS 27 with BSD UDP SSDP discovery, NSXMLParser UPnP reader, remote recording scheduler, and live MJPEG stream viewer.
          </p>
          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[11px] font-mono text-slate-400 truncate">
              {iosInfo?.available
                ? `${iosInfo.filename} (${formatBytes(iosInfo.sizeBytes)})`
                : 'Build via npm run build:crossplatform'}
            </span>
            <a
              href="/api/package/ios"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                iosInfo?.available
                  ? 'bg-sky-600 hover:bg-sky-500 text-white'
                  : 'bg-[#181c24] text-slate-400 border border-white/10 pointer-events-none'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              Download iOS Project
            </a>
          </div>
        </div>
      </section>

      {/* Remote & Local Recording Scheduler */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleCreateSchedule}
          className="lg:col-span-5 bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center gap-2">
            <CalendarClock className="w-5 h-5 text-red-400" />
            <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
              Schedule Recording
            </h3>
          </div>

          <div className="grid grid-cols-2 gap-1 bg-[#0b0d10] border border-white/10 rounded-md p-0.5">
            <button
              type="button"
              onClick={() => setScheduleMode('delay')}
              className={`px-2.5 py-1.5 text-xs font-medium rounded transition-colors ${
                scheduleMode === 'delay'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Start After Delay
            </button>
            <button
              type="button"
              onClick={() => setScheduleMode('exact')}
              className={`px-2.5 py-1.5 text-xs font-medium rounded transition-colors ${
                scheduleMode === 'exact'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Exact Date &amp; Time
            </button>
          </div>

          {scheduleMode === 'delay' ? (
            <div>
              <label
                htmlFor="sched-delay-mins"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Delay Before Recording (minutes)
              </label>
              <input
                id="sched-delay-mins"
                type="number"
                min={0}
                max={10080}
                value={delayMinutes}
                onChange={(e) =>
                  setDelayMinutes(Math.max(0, Number(e.target.value)))
                }
                className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white"
              />
            </div>
          ) : (
            <div>
              <label
                htmlFor="sched-exact-dt"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Start Date &amp; Time
              </label>
              <input
                id="sched-exact-dt"
                type="datetime-local"
                value={exactDatetime}
                onChange={(e) => setExactDatetime(e.target.value)}
                className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white"
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="sched-dur-mins"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Duration (minutes)
              </label>
              <input
                id="sched-dur-mins"
                type="number"
                min={1}
                max={600}
                value={durationMinutes}
                onChange={(e) =>
                  setDurationMinutes(Math.max(1, Math.min(600, Number(e.target.value))))
                }
                className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white"
              />
            </div>
            <div>
              <label
                htmlFor="sched-tv-std"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                TV Standard
              </label>
              <select
                id="sched-tv-std"
                value={tvStandard}
                onChange={(e) =>
                  setTvStandard(e.target.value === 'pal' ? 'pal' : 'ntsc')
                }
                className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
              >
                <option value="ntsc">NTSC</option>
                <option value="pal">PAL</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="sched-drive"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Optical Drive
              </label>
              <input
                id="sched-drive"
                type="text"
                value={drive}
                onChange={(e) => setDrive(e.target.value)}
                className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
              />
            </div>
            <div>
              <label
                htmlFor="sched-quality"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Quality Target
              </label>
              <select
                id="sched-quality"
                value={qualityMode}
                onChange={(e) =>
                  setQualityMode(e.target.value as QualityMode)
                }
                className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
              >
                <option value="adaptive-235">Adapt &lt;2.35G</option>
                <option value="lock-235">Exact 2.35G</option>
                <option value="fixed-2500">Fixed 2500k</option>
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="sched-label"
              className="block text-xs font-medium text-slate-300 mb-1"
            >
              DVD Volume Label
            </label>
            <input
              id="sched-label"
              type="text"
              maxLength={32}
              value={volumeLabel}
              onChange={(e) =>
                setVolumeLabel(
                  e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
                )
              }
              className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
            />
          </div>

          {schedError && (
            <div className="text-xs font-mono text-red-400">{schedError}</div>
          )}

          <button
            type="submit"
            disabled={scheduling}
            className="w-full py-2.5 text-sm font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white rounded-lg transition-colors"
          >
            {scheduling ? 'Scheduling...' : 'Queue Scheduled Recording'}
          </button>
        </form>

        <div className="lg:col-span-7 bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
              Scheduled Recordings Queue
            </h3>
            <span className="text-xs font-mono text-slate-400">
              Deck status: {jobState.phase.toUpperCase()}
            </span>
          </div>

          {schedules.length === 0 ? (
            <div className="bg-[#0b0d10] border border-white/10 rounded-lg p-6 text-center text-xs text-slate-400">
              No scheduled recordings queued. Create one here or directly from DeckWrite Remote on Android or iOS.
            </div>
          ) : (
            <div className="space-y-2.5">
              {schedules.map((item) => (
                <div
                  key={item.id}
                  className="bg-[#0b0d10] border border-white/10 rounded-lg px-4 py-3 flex items-center justify-between gap-4"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono font-semibold text-white">
                        {item.payload.volumeLabel}
                      </span>
                      <span
                        className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                          item.status === 'pending'
                            ? 'bg-amber-950/60 text-amber-300 border border-amber-500/30'
                            : item.status === 'started'
                            ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-500/30'
                            : item.status === 'failed'
                            ? 'bg-red-950/60 text-red-300 border border-red-500/30'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      Starts {new Date(item.scheduledAt).toLocaleString()} ·{' '}
                      {Math.round(item.payload.durationSeconds / 60)} min ·{' '}
                      {item.payload.drive} · {item.payload.tvStandard.toUpperCase()}
                    </div>
                    {item.errorMessage && (
                      <div className="text-[11px] font-mono text-red-400">
                        {item.errorMessage}
                      </div>
                    )}
                  </div>

                  {item.status === 'pending' && (
                    <button
                      type="button"
                      onClick={() => void handleCancelSchedule(item.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-[#181c24] hover:bg-red-950/60 text-red-300 border border-red-500/30 rounded-md transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Cancel
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
