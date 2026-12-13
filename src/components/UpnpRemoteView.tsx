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
  Tv,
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
  browserVideoDevices: MediaDeviceInfo[];
  browserAudioDevices: MediaDeviceInfo[];
  defaultBrowserVideoId: string;
  defaultBrowserAudioId: string;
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

async function parseJsonSafe<T>(
  res: Response
): Promise<{ data?: T; text: string }> {
  const text = await res.text();
  try {
    return { data: JSON.parse(text) as T, text };
  } catch {
    return { text };
  }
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
  browserVideoDevices,
  browserAudioDevices,
  defaultBrowserVideoId,
  defaultBrowserAudioId,
  onSchedulesUpdated,
}) => {
  const [upnp, setUpnp] = useState<UpnpStatus | null>(null);
  const [friendlyName, setFriendlyName] = useState('');
  const [savingUpnp, setSavingUpnp] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [androidInfo, setAndroidInfo] = useState<PackageInfo | null>(null);
  const [iosInfo, setIosInfo] = useState<PackageInfo | null>(null);
  const [rokuInfo, setRokuInfo] = useState<PackageInfo | null>(null);

  // Schedule form state (explicitly asks for Video & Audio capture devices)
  const [scheduleMode, setScheduleMode] = useState<'delay' | 'exact'>('delay');
  const [delayMinutes, setDelayMinutes] = useState(15);
  const [exactDatetime, setExactDatetime] = useState(defaultLocalDatetimeValue);
  const [durationMinutes, setDurationMinutes] = useState(120);
  const [volumeLabel, setVolumeLabel] = useState('FIOS_SCHEDULED');
  const [drive, setDrive] = useState(defaultDrive);
  const [captureEngine, setCaptureEngine] =
    useState<CaptureEngineMode>(defaultCaptureEngine);
  const [linuxVideo, setLinuxVideo] = useState(defaultLinuxVideo);
  const [linuxAudio, setLinuxAudio] = useState(defaultLinuxAudio);
  const [browserVideoId, setBrowserVideoId] = useState(defaultBrowserVideoId);
  const [browserAudioId, setBrowserAudioId] = useState(defaultBrowserAudioId);
  const [tvStandard, setTvStandard] = useState<TvStandard>(defaultTvStandard);
  const [qualityMode, setQualityMode] = useState<QualityMode>(defaultQualityMode);
  const [scheduling, setScheduling] = useState(false);
  const [schedError, setSchedError] = useState<string | null>(null);

  useEffect(() => {
    setDrive(defaultDrive);
  }, [defaultDrive]);

  useEffect(() => {
    if (defaultLinuxVideo) setLinuxVideo((prev) => prev || defaultLinuxVideo);
    if (defaultLinuxAudio) setLinuxAudio((prev) => prev || defaultLinuxAudio);
  }, [defaultLinuxVideo, defaultLinuxAudio]);

  useEffect(() => {
    if (defaultBrowserVideoId) {
      setBrowserVideoId((prev) => prev || defaultBrowserVideoId);
    }
    if (defaultBrowserAudioId) {
      setBrowserAudioId((prev) => prev || defaultBrowserAudioId);
    }
  }, [defaultBrowserVideoId, defaultBrowserAudioId]);

  const loadRemoteData = useCallback(async () => {
    try {
      const [uRes, aRes, iRes, rRes] = await Promise.all([
        fetch('/api/upnp/status'),
        fetch('/api/package/android/info'),
        fetch('/api/package/ios/info'),
        fetch('/api/package/roku/info'),
      ]);
      if (uRes.ok) {
        const parsed = await parseJsonSafe<UpnpStatus>(uRes);
        if (parsed.data) {
          const u = parsed.data;
          setUpnp(u);
          setFriendlyName((prev) => prev || u.friendlyName);
        }
      }
      if (aRes.ok) {
        const parsed = await parseJsonSafe<PackageInfo>(aRes);
        if (parsed.data) setAndroidInfo(parsed.data);
      }
      if (iRes.ok) {
        const parsed = await parseJsonSafe<PackageInfo>(iRes);
        if (parsed.data) setIosInfo(parsed.data);
      }
      if (rRes.ok) {
        const parsed = await parseJsonSafe<PackageInfo>(rRes);
        if (parsed.data) setRokuInfo(parsed.data);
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
        const parsed = await parseJsonSafe<UpnpStatus>(res);
        if (parsed.data) setUpnp(parsed.data);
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
        const parsed = await parseJsonSafe<UpnpStatus>(res);
        if (parsed.data) setUpnp(parsed.data);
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
      const [audioBackendRaw, audioId] = linuxAudio
        ? linuxAudio.split('|')
        : ['', ''];
      const audioBackend =
        audioBackendRaw === 'alsa' ||
        audioBackendRaw === 'avfoundation' ||
        audioBackendRaw === 'dshow'
          ? audioBackendRaw
          : 'pulse';

      const scheduledAt =
        scheduleMode === 'exact'
          ? new Date(exactDatetime).toISOString()
          : undefined;

      const res = await fetch('/api/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheduledAt,
          delayMinutes: scheduleMode === 'delay' ? delayMinutes : undefined,
          payload: {
            captureEngine,
            drive,
            volumeLabel,
            tvStandard,
            aspectRatio: defaultAspectRatio,
            formatMode: defaultFormatMode,
            qualityMode,
            durationSeconds: Math.max(10, durationMinutes * 60),
            linuxVideoDevice:
              captureEngine === 'linux-v4l2'
                ? linuxVideo || capabilities?.linuxVideoDevices[0]?.device
                : undefined,
            linuxAudioDevice:
              captureEngine === 'linux-v4l2' && audioId ? audioId : undefined,
            linuxAudioBackend: audioBackend,
            browserVideoDeviceId:
              captureEngine === 'browser-stream'
                ? browserVideoId || undefined
                : undefined,
            browserAudioDeviceId:
              captureEngine === 'browser-stream'
                ? browserAudioId || undefined
                : undefined,
          },
        }),
      });
      const parsed = await parseJsonSafe<{ error?: string }>(res);
      if (!res.ok) {
        throw new Error(parsed.data?.error || parsed.text || 'Unable to schedule recording.');
      }
      const listRes = await fetch('/api/schedule');
      if (listRes.ok) {
        const listParsed = await parseJsonSafe<ScheduledRecording[]>(listRes);
        if (Array.isArray(listParsed.data)) {
          onSchedulesUpdated(listParsed.data);
        }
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
    try {
      const res = await fetch(`/api/schedule/${encodeURIComponent(id)}/cancel`, {
        method: 'POST',
      });
      if (res.ok) {
        const parsed = await parseJsonSafe<{ schedules?: ScheduledRecording[] }>(res);
        if (Array.isArray(parsed.data?.schedules)) {
          onSchedulesUpdated(parsed.data.schedules);
        }
      }
    } catch {
      // ignore transient error
    }
  };

  const hostOs = capabilities?.hostOs ?? 'linux';
  const directEngineLabel =
    hostOs === 'win32'
      ? 'DirectShow Hardware'
      : hostOs === 'darwin'
      ? 'AVFoundation Hardware'
      : 'V4L2 Hardware Direct';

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
              Broadcasts a standard UPnP / SSDP recorder service (port 1900 UDP) with SOAP actions, plain HTTP REST, live MJPEG video preview, and live audio streaming so Android 4.4–16 and iOS 8–27 devices can discover and listen/watch while discs burn.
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
                label: 'Live Capture MJPEG Video + MP3 Audio',
                url:
                  upnp?.previewMjpegUrl ||
                  `${window.location.origin}/api/remote/preview.mjpeg`,
              },
              {
                label: 'DeckCast Roku Live Video + AAC Audio (HLS)',
                url: `${
                  upnp?.lanUrls?.[0] || window.location.origin
                }/api/remote/roku/stream.m3u8`,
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

      {/* Mobile & TV Native Apps Download Section */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="bg-[#12151b] border border-white/10 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <Tv className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                  DeckCast for Roku TV &amp; Sticks
                </h3>
                <p className="text-xs text-slate-400">
                  Roku OS 9.4+ · Auto SSDP Discovery · H.264 + AAC Audio
                </p>
              </div>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Discovers DeckWrite computers automatically via SSDP and LAN scan so you can watch live capture card video with mandatory 48kHz stereo audio from your TV without sitting at the PC. Sideload the ZIP via Roku Developer Mode.
            </p>
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[11px] font-mono text-slate-400 truncate tabular-nums">
              {rokuInfo?.available
                ? `${rokuInfo.filename} (${formatBytes(rokuInfo.sizeBytes)})`
                : 'Build via npm run build:crossplatform'}
            </span>
            <a
              href="/api/package/roku"
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                rokuInfo?.available
                  ? 'bg-red-600 hover:bg-red-500 text-white'
                  : 'bg-[#181c24] text-slate-400 border border-white/10 pointer-events-none'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              Download Roku
            </a>
          </div>
        </div>

        <div className="bg-[#12151b] border border-white/10 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <Smartphone className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                  DeckWrite Remote for Android
                </h3>
                <p className="text-xs text-slate-400">
                  Android 4.4–16 · UPnP + AudioTrack + MJPEG
                </p>
              </div>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Native Java Android app using MulticastLock UDP SSDP discovery + /24 subnet fallback, video/audio capture device scheduling, MJPEG preview, and AudioTrack live preview audio.
            </p>
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[11px] font-mono text-slate-400 truncate tabular-nums">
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

        <div className="bg-[#12151b] border border-white/10 rounded-xl p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <Smartphone className="w-5 h-5 text-sky-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                  DeckWrite Remote for iOS
                </h3>
                <p className="text-xs text-slate-400">
                  iOS 8.0–27 · Objective-C + UIKit + AudioQueue
                </p>
              </div>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Complete Xcode project written in Objective-C + UIKit for iOS 8 through iOS 27 with BSD UDP SSDP discovery, video &amp; audio device scheduler, MJPEG video viewer, and AudioQueue live preview audio.
            </p>
          </div>
          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[11px] font-mono text-slate-400 truncate tabular-nums">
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

          {/* Capture Engine & Video/Audio Device Selection */}
          <div className="space-y-3 bg-[#0b0d10] border border-white/10 rounded-lg p-3.5">
            <div>
              <label
                htmlFor="sched-engine"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Capture Engine
              </label>
              <select
                id="sched-engine"
                value={captureEngine}
                onChange={(e) =>
                  setCaptureEngine(
                    e.target.value === 'linux-v4l2'
                      ? 'linux-v4l2'
                      : 'browser-stream'
                  )
                }
                className="w-full bg-[#12151b] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="linux-v4l2">{directEngineLabel}</option>
                <option value="browser-stream">Browser Capture Card</option>
              </select>
            </div>

            {captureEngine === 'linux-v4l2' ? (
              <>
                <div>
                  <label
                    htmlFor="sched-video-hw"
                    className="block text-xs font-medium text-slate-300 mb-1"
                  >
                    Video Capture Device
                  </label>
                  <select
                    id="sched-video-hw"
                    value={linuxVideo}
                    onChange={(e) => setLinuxVideo(e.target.value)}
                    className="w-full bg-[#12151b] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  >
                    {(capabilities?.linuxVideoDevices.length ?? 0) === 0 ? (
                      <option
                        value={hostOs === 'darwin' ? '0' : '/dev/video0'}
                      >
                        {hostOs === 'darwin'
                          ? '0 (Default Camera / Capture)'
                          : '/dev/video0 (Default)'}
                      </option>
                    ) : (
                      capabilities!.linuxVideoDevices.map((v) => (
                        <option key={v.device} value={v.device}>
                          {v.name}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="sched-audio-hw"
                    className="block text-xs font-medium text-slate-300 mb-1"
                  >
                    Audio Capture Device
                  </label>
                  <select
                    id="sched-audio-hw"
                    value={linuxAudio}
                    onChange={(e) => setLinuxAudio(e.target.value)}
                    className="w-full bg-[#12151b] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  >
                    <option value="">No Audio / Silent Track</option>
                    {capabilities?.linuxAudioDevices.map((a) => (
                      <option
                        key={`${a.backend}-${a.id}`}
                        value={`${a.backend}|${a.id}`}
                      >
                        {a.label}
                      </option>
                    ))}
                  </select>
                </div>
              </>
            ) : (
              <>
                <div>
                  <label
                    htmlFor="sched-video-br"
                    className="block text-xs font-medium text-slate-300 mb-1"
                  >
                    Video Capture Device (Browser)
                  </label>
                  <select
                    id="sched-video-br"
                    value={browserVideoId}
                    onChange={(e) => setBrowserVideoId(e.target.value)}
                    className="w-full bg-[#12151b] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    {browserVideoDevices.length === 0 ? (
                      <option value="">
                        Default Browser Video Input (grant permission on Live Deck)
                      </option>
                    ) : (
                      browserVideoDevices.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Video Input ${idx + 1}`}
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="sched-audio-br"
                    className="block text-xs font-medium text-slate-300 mb-1"
                  >
                    Audio Capture Device (Browser)
                  </label>
                  <select
                    id="sched-audio-br"
                    value={browserAudioId}
                    onChange={(e) => setBrowserAudioId(e.target.value)}
                    className="w-full bg-[#12151b] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    {browserAudioDevices.length === 0 ? (
                      <option value="">Default Browser Audio Input</option>
                    ) : (
                      browserAudioDevices.map((d, idx) => (
                        <option key={d.deviceId || idx} value={d.deviceId}>
                          {d.label || `Audio Input ${idx + 1}`}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </>
            )}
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
                    <div className="text-[11px] font-mono text-slate-500 truncate">
                      {item.payload.captureEngine === 'linux-v4l2'
                        ? `Video: ${item.payload.linuxVideoDevice || 'Default'} · Audio: ${
                            item.payload.linuxAudioDevice || 'Silent'
                          }`
                        : `Browser Capture · Video: ${
                            item.payload.browserVideoDeviceId || 'Default'
                          } · Audio: ${item.payload.browserAudioDeviceId || 'Default'}`}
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
