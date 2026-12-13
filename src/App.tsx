import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Disc,
  HardDrive,
  Play,
  RefreshCw,
  Square,
  Upload,
} from 'lucide-react';
import { CaptureMonitor } from './components/CaptureMonitor';
import { CommandOutputView } from './components/CommandOutputView';
import { DeckWriteOsView } from './components/DeckWriteOsView';
import { HardwareCheckView } from './components/HardwareCheckView';
import { HistoryView } from './components/HistoryView';
import { OtgModeView } from './components/OtgModeView';
import { PipelineStrip } from './components/PipelineStrip';
import { UpnpRemoteView } from './components/UpnpRemoteView';
import { formatVideoKbps, planDiscBitrates } from './lib/bitratePlanner';
import type {
  ActiveJobState,
  AspectRatioMode,
  CaptureEngineMode,
  CompletedJobRecord,
  CpuProfile,
  FormatMode,
  QualityMode,
  ScheduledRecording,
  SystemCapabilities,
  TvStandard,
} from './types/recorder';

type ActiveTab = 'deck' | 'otg' | 'logs' | 'hardware' | 'os' | 'remote' | 'history';

const INITIAL_BITRATE_PLAN = planDiscBitrates(7200, 'adaptive-235');

const INITIAL_JOB_STATE: ActiveJobState = {
  jobId: null,
  phase: 'idle',
  captureEngine: 'browser-stream',
  drive: '/dev/sr0',
  volumeLabel: 'FIOS_RECORDING',
  tvStandard: 'ntsc',
  aspectRatio: '16:9',
  formatMode: 'quick',
  skipFormat: false,
  preFormattedDrives: [],
  qualityMode: 'adaptive-235',
  videoBitrateKbps: INITIAL_BITRATE_PLAN.videoBitrateKbps,
  audioBitrateKbps: INITIAL_BITRATE_PLAN.audioBitrateKbps,
  durationSeconds: 7200,
  elapsedSeconds: 0,
  remainingSeconds: 7200,
  startedAt: null,
  recordingStartedAt: null,
  tempMpgPath: null,
  tempMpgBytes: 0,
  tempMpgDeleted: false,
  burnProgressPct: null,
  authorProgressPct: null,
  errorMessage: null,
  logs: [],
};

function normalizeJobState(raw: unknown): ActiveJobState {
  if (!raw || typeof raw !== 'object') {
    return INITIAL_JOB_STATE;
  }
  const obj = raw as Partial<ActiveJobState>;
  return {
    ...INITIAL_JOB_STATE,
    ...obj,
    preFormattedDrives: Array.isArray(obj.preFormattedDrives)
      ? obj.preFormattedDrives
      : [],
    logs: Array.isArray(obj.logs) ? obj.logs : [],
  };
}

function formatClock(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(
    2,
    '0'
  )}:${String(sec).padStart(2, '0')}`;
}

function pickSupportedRecorderMime(): string {
  const candidates = [
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm;codecs=vp9,opus',
    'video/webm',
    'video/mp4',
  ];
  if (typeof MediaRecorder === 'undefined') return 'video/webm';
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return 'video/webm';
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

export function App() {
  const [isOtgStandalone, setIsOtgStandalone] = useState<boolean>(
    () =>
      /^\/otg\/?$/i.test(window.location.pathname) ||
      new URLSearchParams(window.location.search).has('pair')
  );
  const [otgToken, setOtgToken] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('deck');
  const [capabilities, setCapabilities] = useState<SystemCapabilities | null>(
    null
  );
  const [loadingCaps, setLoadingCaps] = useState(false);

  const [jobState, setJobState] = useState<ActiveJobState>(INITIAL_JOB_STATE);
  const [history, setHistory] = useState<CompletedJobRecord[]>([]);
  const [schedules, setSchedules] = useState<ScheduledRecording[]>([]);
  const [remotePreviewRequested, setRemotePreviewRequested] = useState(false);
  const [remoteAudioRequested, setRemoteAudioRequested] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  // Capture Engine & Browser Device Enumeration
  const [captureEngine, setCaptureEngine] =
    useState<CaptureEngineMode>('browser-stream');
  const [browserVideoDevices, setBrowserVideoDevices] = useState<
    MediaDeviceInfo[]
  >([]);
  const [browserAudioDevices, setBrowserAudioDevices] = useState<
    MediaDeviceInfo[]
  >([]);
  const [selectedBrowserVideoId, setSelectedBrowserVideoId] =
    useState<string>('');
  const [selectedBrowserAudioId, setSelectedBrowserAudioId] =
    useState<string>('');

  // Linux V4L2/ALSA selection
  const [selectedLinuxVideo, setSelectedLinuxVideo] =
    useState<string>('/dev/video0');
  const [selectedLinuxAudio, setSelectedLinuxAudio] = useState<string>('');

  // Live Preview State
  const [previewActive, setPreviewActive] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null);
  const [v4l2StreamUrl, setV4l2StreamUrl] = useState<string | null>(null);
  const v4l2PreviewWantedRef = useRef(false);

  // Recording & Burn Parameters
  const [drive, setDrive] = useState('/dev/sr0');
  const [volumeLabel, setVolumeLabel] = useState('FIOS_RECORDING');
  const [tvStandard, setTvStandard] = useState<TvStandard>('ntsc');
  const [aspectRatio, setAspectRatio] = useState<AspectRatioMode>('16:9');
  const [formatMode, setFormatMode] = useState<FormatMode>('quick');
  const [qualityMode, setQualityMode] = useState<QualityMode>('adaptive-235');
  const [cpuProfile, setCpuProfile] = useState<CpuProfile>('standard');
  const [hours, setHours] = useState(2);
  const [minutes, setMinutes] = useState(0);
  const [seconds, setSeconds] = useState(0);

  const [formattingDisc, setFormattingDisc] = useState(false);
  const [startingJob, setStartingJob] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const prevPhaseRef = useRef<string>('idle');
  const sharedAudioCtxRef = useRef<AudioContext | null>(null);
  const startingPreviewRef = useRef(false);

  const prewarmAudioContext = useCallback(() => {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      if (!sharedAudioCtxRef.current || sharedAudioCtxRef.current.state === 'closed') {
        sharedAudioCtxRef.current = new AudioCtx();
      }
      if (sharedAudioCtxRef.current.state === 'suspended') {
        void sharedAudioCtxRef.current.resume().catch(() => {});
      }
    } catch {
      // ignore
    }
  }, []);

  const durationSeconds = useMemo(
    () => Math.max(10, hours * 3600 + minutes * 60 + seconds),
    [hours, minutes, seconds]
  );

  const bitratePlan = useMemo(
    () => planDiscBitrates(durationSeconds, qualityMode),
    [durationSeconds, qualityMode]
  );
  const estimatedGb = bitratePlan.estimatedGb;
  const exceedsSingleLayer = estimatedGb > 4.65;

  const isBusy = useMemo(
    () =>
      ['formatting', 'recording', 'authoring', 'burning', 'cleaning'].includes(
        jobState.phase
      ),
    [jobState.phase]
  );

  const enumerateBrowserDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const vids = list.filter((d) => d.kind === 'videoinput');
      const auds = list.filter((d) => d.kind === 'audioinput');
      setBrowserVideoDevices(vids);
      setBrowserAudioDevices(auds);
      if (vids.length > 0 && !selectedBrowserVideoId) {
        setSelectedBrowserVideoId(vids[0].deviceId);
      }
      if (auds.length > 0 && !selectedBrowserAudioId) {
        setSelectedBrowserAudioId(auds[0].deviceId);
      }
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'browser-devices',
            data: {
              videoDevices: vids.map((d, i) => ({
                deviceId: d.deviceId,
                label: d.label || `Video Input ${i + 1}`,
              })),
              audioDevices: auds.map((d, i) => ({
                deviceId: d.deviceId,
                label: d.label || `Audio Input ${i + 1}`,
              })),
            },
          })
        );
      }
    } catch {
      // ignore
    }
  }, [selectedBrowserVideoId, selectedBrowserAudioId]);

  const refreshSystemStatus = useCallback(async () => {
    setLoadingCaps(true);
    try {
      const res = await fetch('/api/system/status');
      if (res.ok) {
        const parsed = await parseJsonSafe<SystemCapabilities>(res);
        if (!parsed.data) return;
        const data = parsed.data;
        setCapabilities(data);
        if (data.opticalDrives.length > 0) {
          setDrive((prev) =>
            data.opticalDrives.some((d) => d.device === prev)
              ? prev
              : data.opticalDrives[0].device
          );
        } else {
          setDrive((prev) => {
            if (prev !== '/dev/sr0' && prev !== 'D:' && prev !== 'drutil:1') {
              return prev;
            }
            if (data.hostOs === 'win32') return 'D:';
            if (data.hostOs === 'darwin') return 'drutil:1';
            return '/dev/sr0';
          });
        }
        if (data.linuxVideoDevices.length > 0) {
          setSelectedLinuxVideo((prev) =>
            data.linuxVideoDevices.some((v) => v.device === prev)
              ? prev
              : data.linuxVideoDevices[0].device
          );
        } else if (data.hostOs === 'darwin') {
          setSelectedLinuxVideo((prev) => (prev === '/dev/video0' ? '0' : prev));
        }
        if (data.linuxAudioDevices.length > 0 && !selectedLinuxAudio) {
          const first = data.linuxAudioDevices[0];
          setSelectedLinuxAudio(`${first.backend}|${first.id}`);
        }
      }
    } catch {
      // ignore
    } finally {
      setLoadingCaps(false);
    }
    await enumerateBrowserDevices();
  }, [enumerateBrowserDevices, selectedLinuxAudio]);

  // Initial load + device change listener
  useEffect(() => {
    void refreshSystemStatus();
    void (async () => {
      try {
        const [sRes, hRes, scRes] = await Promise.all([
          fetch('/api/job/state'),
          fetch('/api/job/history'),
          fetch('/api/schedule'),
        ]);
        if (sRes.ok) {
          const parsed = await parseJsonSafe<unknown>(sRes);
          if (parsed.data) setJobState(normalizeJobState(parsed.data));
        }
        if (hRes.ok) {
          const parsed = await parseJsonSafe<unknown>(hRes);
          if (Array.isArray(parsed.data)) setHistory(parsed.data as CompletedJobRecord[]);
        }
        if (scRes.ok) {
          const parsed = await parseJsonSafe<unknown>(scRes);
          if (Array.isArray(parsed.data)) setSchedules(parsed.data as ScheduledRecording[]);
        }
      } catch {
        // ignore
      }
    })();

    const onDevChange = () => {
      void enumerateBrowserDevices();
    };
    navigator.mediaDevices?.addEventListener('devicechange', onDevChange);
    return () => {
      navigator.mediaDevices?.removeEventListener('devicechange', onDevChange);
    };
  }, [enumerateBrowserDevices, refreshSystemStatus]);

  // Persistent WebSocket connection to /ws/capture
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      try {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${proto}//${window.location.host}/ws/capture`);
        ws.binaryType = 'arraybuffer';
        wsRef.current = ws;

        ws.onopen = () => {
          void enumerateBrowserDevices();
        };

        ws.onmessage = (evt) => {
          if (typeof evt.data === 'string') {
            try {
              const msg = JSON.parse(evt.data) as {
                type: string;
                data: unknown;
              };
              if (msg.type === 'state') {
                setJobState(normalizeJobState(msg.data));
              } else if (msg.type === 'history' && Array.isArray(msg.data)) {
                setHistory(msg.data as CompletedJobRecord[]);
              } else if (msg.type === 'schedules' && Array.isArray(msg.data)) {
                setSchedules(msg.data as ScheduledRecording[]);
              } else if (msg.type === 'remote-preview-requested') {
                setRemotePreviewRequested(Boolean(msg.data));
              } else if (msg.type === 'remote-audio-requested') {
                setRemoteAudioRequested(Boolean(msg.data));
              }
            } catch {
              // ignore
            }
          }
        };

        ws.onerror = () => {
          // handled by onclose reconnect
        };

        ws.onclose = () => {
          if (!closed) {
            reconnectTimer = window.setTimeout(connect, 1500);
          }
        };
      } catch {
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      }
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  // Start / Restart Browser Capture Preview
  const startBrowserPreview = useCallback(
    async (overrideVideoId?: string, overrideAudioId?: string): Promise<MediaStream | null> => {
      setPreviewError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setPreviewError(
          'Browser MediaDevices API unavailable. Ensure HTTPS or localhost in your browser.'
        );
        return null;
      }

      if (startingPreviewRef.current) {
        return mediaStream;
      }
      startingPreviewRef.current = true;

      // Stop old tracks cleanly
      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
      }

      const vidId = overrideVideoId ?? selectedBrowserVideoId;
      const audId = overrideAudioId ?? selectedBrowserAudioId;
      const videoConstraint: MediaTrackConstraints | boolean = vidId
        ? {
            deviceId: { exact: vidId },
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 },
          }
        : {
            width: { ideal: 1280 },
            height: { ideal: 720 },
          };

      try {
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraint,
            audio: audId
              ? {
                  deviceId: { exact: audId },
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                  channelCount: { ideal: 2 },
                  sampleRate: { ideal: 48000 },
                }
              : {
                  echoCancellation: false,
                  noiseSuppression: false,
                  autoGainControl: false,
                  channelCount: { ideal: 2 },
                  sampleRate: { ideal: 48000 },
                },
          });
        } catch (audioErr) {
          // Retry with video-only so capture doesn't fail outright if USB audio input fails constraints
          stream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraint,
            audio: false,
          });
          const errMsg =
            audioErr instanceof Error ? audioErr.message : 'audio device unavailable';
          setPreviewError(`Video preview active without audio (${errMsg}).`);
        }

        setMediaStream(stream);
        setPreviewActive(true);
        // Re-enumerate now that permission is granted so full device labels appear!
        await enumerateBrowserDevices();
        return stream;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to open capture card video/audio device.';
        setPreviewError(msg);
        setPreviewActive(false);
        return null;
      } finally {
        startingPreviewRef.current = false;
      }
    },
    [
      enumerateBrowserDevices,
      mediaStream,
      selectedBrowserAudioId,
      selectedBrowserVideoId,
    ]
  );

  // Start Direct Capture (V4L2 / AVFoundation / DirectShow) Preview
  const parseDirectAudioBackend = (
    raw: string
  ): 'pulse' | 'alsa' | 'avfoundation' | 'dshow' => {
    if (raw === 'alsa' || raw === 'avfoundation' || raw === 'dshow') {
      return raw;
    }
    return 'pulse';
  };

  const startV4l2Preview = useCallback(async () => {
    setPreviewError(null);
    v4l2PreviewWantedRef.current = true;
    const [backend, audioId] = selectedLinuxAudio
      ? selectedLinuxAudio.split('|')
      : ['', ''];
    try {
      const res = await fetch('/api/preview/v4l2/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoDevice: selectedLinuxVideo,
          audioDevice: audioId || undefined,
          audioBackend: parseDirectAudioBackend(backend),
        }),
      });
      if (!res.ok) {
        const parsed = await parseJsonSafe<{ error?: string }>(res);
        throw new Error(parsed.data?.error || parsed.text || 'Failed to open direct capture preview.');
      }
      setV4l2StreamUrl(`/api/preview/v4l2-stream?t=${Date.now()}`);
      setPreviewActive(true);
    } catch (err) {
      setPreviewError(
        err instanceof Error ? err.message : 'Direct capture preview failed.'
      );
      setPreviewActive(false);
    }
  }, [selectedLinuxAudio, selectedLinuxVideo]);

  const handleStartPreview = useCallback(async () => {
    prewarmAudioContext();
    if (captureEngine === 'browser-stream') {
      await startBrowserPreview();
    } else {
      await startV4l2Preview();
    }
  }, [captureEngine, prewarmAudioContext, startBrowserPreview, startV4l2Preview]);

  const handleStopPreview = useCallback(async () => {
    if (isBusy) return;
    if (captureEngine === 'browser-stream') {
      mediaStream?.getTracks().forEach((t) => t.stop());
      setMediaStream(null);
      setPreviewActive(false);
    } else {
      v4l2PreviewWantedRef.current = false;
      await fetch('/api/preview/v4l2/stop', { method: 'POST' }).catch(() => {});
      setV4l2StreamUrl(null);
      setPreviewActive(false);
    }
  }, [captureEngine, isBusy, mediaStream]);

  // Synchronize MediaRecorder lifecycle with server job phases
  // IMPORTANT: When recording ends, ONLY MediaRecorder stops — live preview stays running!
  useEffect(() => {
    const prevPhase = prevPhaseRef.current;
    prevPhaseRef.current = jobState.phase;

    if (
      jobState.captureEngine === 'browser-stream' &&
      jobState.phase === 'recording'
    ) {
      if (!mediaStream) {
        void startBrowserPreview(
          jobState.browserVideoDeviceId,
          jobState.browserAudioDeviceId
        );
      } else if (!recorderRef.current || recorderRef.current.state === 'inactive') {
        const mimeType = pickSupportedRecorderMime();
        try {
          const sourceVideoBps = Math.max(
            4_500_000,
            Math.min(12_000_000, jobState.videoBitrateKbps * 1300)
          );
          const sourceAudioBps = Math.max(
            128_000,
            Math.min(320_000, jobState.audioBitrateKbps * 1000)
          );
          const rec = new MediaRecorder(mediaStream, {
            mimeType,
            videoBitsPerSecond: sourceVideoBps,
            audioBitsPerSecond: sourceAudioBps,
          });
          recorderRef.current = rec;
          rec.ondataavailable = async (evt) => {
            if (evt.data && evt.data.size > 0 && wsRef.current?.readyState === WebSocket.OPEN) {
              const buf = await evt.data.arrayBuffer();
              wsRef.current.send(buf);
            }
          };
          rec.start(500);
        } catch (err) {
          setActionError(
            err instanceof Error
              ? `MediaRecorder failed: ${err.message}`
              : 'MediaRecorder failed to start.'
          );
        }
      }
    }

    if (prevPhase === 'recording' && jobState.phase !== 'recording') {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      recorderRef.current = null;

      // If in V4L2 mode and user had preview active, seamlessly resume standby preview so entertainment continues
      if (
        jobState.captureEngine === 'linux-v4l2' &&
        v4l2PreviewWantedRef.current
      ) {
        void startV4l2Preview();
      }
    }
  }, [
    jobState.audioBitrateKbps,
    jobState.browserAudioDeviceId,
    jobState.browserVideoDeviceId,
    jobState.captureEngine,
    jobState.phase,
    jobState.videoBitrateKbps,
    mediaStream,
    startBrowserPreview,
    startV4l2Preview,
  ]);

  const handleStartJob = async () => {
    setActionError(null);
    setActionNotice(null);
    prewarmAudioContext();
    setStartingJob(true);

    try {
      let activeStream = mediaStream;
      if (captureEngine === 'browser-stream' && !activeStream) {
        activeStream = await startBrowserPreview();
        if (!activeStream) {
          setStartingJob(false);
          return;
        }
      }

      const [backend, audioId] = selectedLinuxAudio
        ? selectedLinuxAudio.split('|')
        : ['', ''];

      const res = await fetch('/api/job/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          captureEngine,
          drive,
          volumeLabel,
          tvStandard,
          aspectRatio,
          formatMode,
          qualityMode,
          durationSeconds,
          linuxVideoDevice:
            captureEngine === 'linux-v4l2' ? selectedLinuxVideo : undefined,
          linuxAudioDevice:
            captureEngine === 'linux-v4l2' && audioId ? audioId : undefined,
          linuxAudioBackend: parseDirectAudioBackend(backend),
          browserMimeType:
            captureEngine === 'browser-stream'
              ? pickSupportedRecorderMime()
              : undefined,
          cpuProfile,
        }),
      });

      const parsed = await parseJsonSafe<{ error?: string } & Partial<ActiveJobState>>(res);
      if (!res.ok || !parsed.data) {
        throw new Error(parsed.data?.error || parsed.text || 'Failed to start recording job.');
      }
      setJobState(normalizeJobState(parsed.data));
      if (captureEngine === 'linux-v4l2' && previewActive) {
        // Re-bind <video> to live recording tee stream
        setV4l2StreamUrl(`/api/preview/v4l2-stream?t=${Date.now()}`);
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to start recording job.'
      );
    } finally {
      setStartingJob(false);
    }
  };

  const handleStopEarly = async () => {
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch('/api/job/stop', { method: 'POST' });
      const parsed = await parseJsonSafe<{ error?: string; state?: unknown }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Failed to stop recording.');
      if (parsed.data?.state) setJobState(normalizeJobState(parsed.data.state));
      setActionNotice('Stopping recording early and authoring DVD-Video...');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to stop recording.');
    }
  };

  const handleAbort = async () => {
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch('/api/job/abort', { method: 'POST' });
      const parsed = await parseJsonSafe<{ error?: string; state?: unknown }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Failed to abort job.');
      if (parsed.data?.state) setJobState(normalizeJobState(parsed.data.state));
      setActionNotice('Abort signal sent to active job.');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to abort job.');
    }
  };

  const handleFormatOnly = async () => {
    setActionError(null);
    setActionNotice(null);
    setFormattingDisc(true);
    try {
      const res = await fetch('/api/disc/format', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drive, formatMode }),
      });
      const parsed = await parseJsonSafe<{ error?: string }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Disc format failed.');
      setActionNotice(
        `DVD-RW in ${drive} formatted — next job on ${drive} will skip formatting and run Record & Burn directly.`
      );
      const stateRes = await fetch('/api/job/state');
      if (stateRes.ok) {
        const parsedState = await parseJsonSafe<unknown>(stateRes);
        if (parsedState.data) setJobState(normalizeJobState(parsedState.data));
      }
      await refreshSystemStatus();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Format failed.');
    } finally {
      setFormattingDisc(false);
    }
  };

  const handleEject = async () => {
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch('/api/disc/eject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drive }),
      });
      const parsed = await parseJsonSafe<{ error?: string }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Eject failed.');
      setActionNotice(`Ejected tray for ${drive}.`);
      const stateRes = await fetch('/api/job/state');
      if (stateRes.ok) {
        const parsedState = await parseJsonSafe<unknown>(stateRes);
        if (parsedState.data) setJobState(normalizeJobState(parsedState.data));
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Eject failed.');
    }
  };

  const handleRemotePreviewFrame = useCallback((jpegBytes: ArrayBuffer) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const src = new Uint8Array(jpegBytes);
    const packet = new Uint8Array(4 + src.length);
    packet[0] = 0x44; // 'D'
    packet[1] = 0x57; // 'W'
    packet[2] = 0x52; // 'R'
    packet[3] = 0x4a; // 'J'
    packet.set(src, 4);
    ws.send(packet.buffer);
  }, []);

  const handleRemoteAudioFrame = useCallback((pcmBytes: ArrayBuffer) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const src = new Uint8Array(pcmBytes);
    const packet = new Uint8Array(4 + src.length);
    packet[0] = 0x44; // 'D'
    packet[1] = 0x57; // 'W'
    packet[2] = 0x52; // 'R'
    packet[3] = 0x41; // 'A'
    packet.set(src, 4);
    ws.send(packet.buffer);
  }, []);

  const isDrivePreFormatted = (jobState.preFormattedDrives || []).includes(drive);

  const currentDriveInfo = capabilities?.opticalDrives.find(
    (d) => d.device === drive
  );

  const selectedVideoLabel =
    captureEngine === 'browser-stream'
      ? browserVideoDevices.find((d) => d.deviceId === selectedBrowserVideoId)
          ?.label || 'Video Capture Input'
      : selectedLinuxVideo;

  const selectedAudioLabel =
    captureEngine === 'browser-stream'
      ? browserAudioDevices.find((d) => d.deviceId === selectedBrowserAudioId)
          ?.label || 'Audio Capture Input'
      : selectedLinuxAudio.split('|')[1] || 'No Audio';

  const hostOs = capabilities?.hostOs ?? 'linux';
  const osDisplayName =
    hostOs === 'win32'
      ? 'Windows'
      : hostOs === 'darwin'
      ? 'macOS'
      : 'Debian 13';
  const directEngineLabel =
    hostOs === 'win32'
      ? 'DirectShow'
      : hostOs === 'darwin'
      ? 'AVFoundation'
      : 'V4L2 Direct';
  const directVideoLabel =
    hostOs === 'win32'
      ? 'Windows DirectShow Video Device'
      : hostOs === 'darwin'
      ? 'macOS AVFoundation Video Index'
      : 'Linux V4L2 Video Node';
  const directAudioLabel =
    hostOs === 'win32'
      ? 'Windows DirectShow Audio Input'
      : hostOs === 'darwin'
      ? 'macOS AVFoundation Audio Input'
      : 'Linux Audio Capture Source (Pulse / ALSA)';
  const defaultDriveFallback =
    hostOs === 'win32' ? 'D:' : hostOs === 'darwin' ? 'drutil:1' : '/dev/sr0';
  const formatToolLabel =
    hostOs === 'win32'
      ? 'Windows IMAPI2'
      : hostOs === 'darwin'
      ? 'drutil erase'
      : 'dvd+rw-format';
  const burnToolLabel =
    hostOs === 'win32'
      ? 'IMAPI2 UDF Burn'
      : hostOs === 'darwin'
      ? 'hdiutil burn'
      : 'growisofs -dvd-compat';

  if (isOtgStandalone) {
    return (
      <OtgModeView
        standalone={true}
        otgToken={otgToken}
        onOtgTokenChange={setOtgToken}
        onExitStandalone={() => {
          window.history.pushState({}, '', '/');
          setIsOtgStandalone(false);
          setActiveTab('deck');
        }}
        defaultDrive={drive}
        defaultTvStandard={tvStandard}
        defaultQualityMode={qualityMode}
        defaultCaptureEngine={captureEngine}
        defaultLinuxVideo={selectedLinuxVideo}
        defaultLinuxAudio={selectedLinuxAudio}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0b0d10] text-[#e6e9ef] flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="border-b border-white/10 bg-[#0e1116]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-4 sm:gap-8">
          <a
            href="#deck"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('deck');
            }}
            className="font-[var(--font-display)] text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            DeckWrite
          </a>

          <nav className="flex items-center gap-4 sm:gap-6 text-sm font-medium overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab('deck')}
              className={`whitespace-nowrap shrink-0 transition-colors pb-0.5 border-b-2 ${
                activeTab === 'deck'
                  ? 'text-white border-red-500'
                  : 'text-slate-400 border-transparent hover:text-white'
              }`}
            >
              Live Deck
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('otg')}
              className={`whitespace-nowrap shrink-0 transition-colors pb-0.5 border-b-2 ${
                activeTab === 'otg'
                  ? 'text-white border-red-500'
                  : 'text-slate-400 border-transparent hover:text-white'
              }`}
            >
              OTG Mode
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('logs')}
              className={`whitespace-nowrap shrink-0 transition-colors pb-0.5 border-b-2 ${
                activeTab === 'logs'
                  ? 'text-white border-red-500'
                  : 'text-slate-400 border-transparent hover:text-white'
              }`}
            >
              Command Output
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('hardware')}
              className={`whitespace-nowrap shrink-0 transition-colors pb-0.5 border-b-2 ${
                activeTab === 'hardware'
                  ? 'text-white border-red-500'
                  : 'text-slate-400 border-transparent hover:text-white'
              }`}
            >
              Hardware Check
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('os')}
              className={`whitespace-nowrap shrink-0 transition-colors pb-0.5 border-b-2 ${
                activeTab === 'os'
                  ? 'text-white border-red-500'
                  : 'text-slate-400 border-transparent hover:text-white'
              }`}
            >
              DeckWrite OS
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('remote')}
              className={`whitespace-nowrap shrink-0 transition-colors pb-0.5 border-b-2 ${
                activeTab === 'remote'
                  ? 'text-white border-red-500'
                  : 'text-slate-400 border-transparent hover:text-white'
              }`}
            >
              Remote / UPnP
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`whitespace-nowrap shrink-0 transition-colors pb-0.5 border-b-2 ${
                activeTab === 'history'
                  ? 'text-white border-red-500'
                  : 'text-slate-400 border-transparent hover:text-white'
              }`}
            >
              History
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={refreshSystemStatus}
              disabled={loadingCaps}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-white border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loadingCaps ? 'animate-spin' : ''}`}
              />
              Refresh Devices
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-6 py-6 space-y-6">
        {/* Missing Debian Binaries Banner */}
        {capabilities && !capabilities.allCoreInstalled && (
          <div className="bg-[#1b1512] border border-amber-500/40 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-medium text-amber-200">
                  {osDisplayName} DVD toolchain packages missing on this host
                </div>
                <div className="text-xs font-mono text-amber-300/80 mt-0.5">
                  {capabilities.aptInstallCommand}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('hardware')}
              className="px-3.5 py-2 text-xs font-medium bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Inspect Hardware Check
            </button>
          </div>
        )}

        {actionError && (
          <div className="bg-[#201215] border border-red-500/40 rounded-xl px-4 py-3 text-xs font-mono text-red-300 flex items-center justify-between gap-4">
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="text-red-200 hover:text-white underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {actionNotice && (
          <div className="bg-[#111c17] border border-emerald-500/40 rounded-xl px-4 py-3 text-xs font-mono text-emerald-300 flex items-center justify-between gap-4">
            <span>{actionNotice}</span>
            <button
              type="button"
              onClick={() => setActionNotice(null)}
              className="text-emerald-200 hover:text-white underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <div
          className={
            activeTab === 'deck'
              ? 'grid grid-cols-1 xl:grid-cols-12 gap-6 items-start'
              : 'hidden'
          }
        >
            {/* Left Primary Anchor: Live Capture Monitor + 5-Stage Pipeline */}
            <div className="xl:col-span-8 space-y-6">
              <CaptureMonitor
                captureEngine={captureEngine}
                aspectRatio={aspectRatio}
                onAspectRatioChange={setAspectRatio}
                previewActive={previewActive}
                onStartPreview={handleStartPreview}
                onStopPreview={handleStopPreview}
                mediaStream={mediaStream}
                v4l2StreamUrl={v4l2StreamUrl}
                previewError={previewError}
                jobPhase={jobState.phase}
                elapsedSeconds={jobState.elapsedSeconds}
                durationSeconds={jobState.durationSeconds}
                selectedVideoLabel={selectedVideoLabel}
                selectedAudioLabel={selectedAudioLabel}
                audioCtxRef={sharedAudioCtxRef}
                remotePreviewRequested={remotePreviewRequested}
                onRemotePreviewFrame={handleRemotePreviewFrame}
                remoteAudioRequested={remoteAudioRequested}
                onRemoteAudioFrame={handleRemoteAudioFrame}
              />

              <PipelineStrip
                job={jobState}
                selectedDrive={drive}
                hostOs={hostOs}
              />
            </div>

            {/* Right Control Deck */}
            <aside className="xl:col-span-4 space-y-5">
              {/* Source & Audio Device Card */}
              <section className="bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-[var(--font-display)] text-base font-semibold text-white">
                    Capture &amp; Audio Input
                  </h2>
                  <div className="flex items-center bg-[#0b0d10] border border-white/10 rounded-md p-0.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setCaptureEngine('browser-stream')}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                        captureEngine === 'browser-stream'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Capture Card
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setCaptureEngine('linux-v4l2')}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                        captureEngine === 'linux-v4l2'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {directEngineLabel}
                    </button>
                  </div>
                </div>

                {captureEngine === 'browser-stream' ? (
                  <>
                    <div>
                      <label
                        htmlFor="browser-video-select"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Video Capture Device
                      </label>
                      <select
                        id="browser-video-select"
                        disabled={isBusy}
                        value={selectedBrowserVideoId}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSelectedBrowserVideoId(val);
                          if (previewActive) {
                            void startBrowserPreview(val, selectedBrowserAudioId);
                          }
                        }}
                        className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-white/40"
                      >
                        {browserVideoDevices.length === 0 ? (
                          <option value="">
                            Default Video Capture Device (grant permission to list)
                          </option>
                        ) : (
                          browserVideoDevices.map((dev, idx) => (
                            <option key={dev.deviceId || idx} value={dev.deviceId}>
                              {dev.label || `Video Input ${idx + 1}`}
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="browser-audio-select"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Audio Capture Device
                      </label>
                      <select
                        id="browser-audio-select"
                        disabled={isBusy}
                        value={selectedBrowserAudioId}
                        onChange={(e) => {
                          const val = e.target.value;
                          setSelectedBrowserAudioId(val);
                          if (previewActive) {
                            void startBrowserPreview(selectedBrowserVideoId, val);
                          }
                        }}
                        className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-white/40"
                      >
                        {browserAudioDevices.length === 0 ? (
                          <option value="">
                            Default Audio Input (grant permission to list)
                          </option>
                        ) : (
                          browserAudioDevices.map((dev, idx) => (
                            <option key={dev.deviceId || idx} value={dev.deviceId}>
                              {dev.label || `Audio Input ${idx + 1}`}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </>
                ) : (
                  <>
                    <div>
                      <label
                        htmlFor="linux-video-select"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        {directVideoLabel}
                      </label>
                      <select
                        id="linux-video-select"
                        disabled={isBusy}
                        value={selectedLinuxVideo}
                        onChange={(e) => setSelectedLinuxVideo(e.target.value)}
                        className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-white/40"
                      >
                        {(capabilities?.linuxVideoDevices.length || 0) === 0 ? (
                          <option
                            value={hostOs === 'darwin' ? '0' : '/dev/video0'}
                          >
                            {hostOs === 'win32'
                              ? 'No DirectShow video devices found'
                              : hostOs === 'darwin'
                              ? '0 (Default Camera / Capture)'
                              : '/dev/video0'}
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
                        htmlFor="linux-audio-select"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        {directAudioLabel}
                      </label>
                      <select
                        id="linux-audio-select"
                        disabled={isBusy}
                        value={selectedLinuxAudio}
                        onChange={(e) => setSelectedLinuxAudio(e.target.value)}
                        className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-white/40"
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
                )}

                <div className="pt-1 border-t border-white/10 space-y-3">
                  <div>
                    <label
                      htmlFor="optical-drive-select"
                      className="block text-xs font-medium text-slate-300 mb-1.5"
                    >
                      Optical DVD-RW Writer
                    </label>
                    <div className="flex items-center gap-2">
                      <select
                        id="optical-drive-select"
                        disabled={isBusy}
                        value={drive}
                        onChange={(e) => setDrive(e.target.value)}
                        className="flex-1 bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-white/40"
                      >
                        {(capabilities?.opticalDrives.length || 0) === 0 ? (
                          <option value={defaultDriveFallback}>
                            {defaultDriveFallback} (Default)
                          </option>
                        ) : (
                          capabilities!.opticalDrives.map((d) => (
                            <option key={d.device} value={d.device}>
                              {d.device} — {d.model}
                            </option>
                          ))
                        )}
                      </select>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={handleEject}
                        title="Eject disc tray"
                        className="px-3 py-2 text-xs font-medium bg-[#181c24] hover:bg-[#222834] disabled:opacity-40 text-slate-200 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        <Upload className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p
                      className={`text-[11px] font-mono mt-1.5 truncate ${
                        isDrivePreFormatted ? 'text-emerald-300' : 'text-slate-400'
                      }`}
                    >
                      {isDrivePreFormatted
                        ? `Pre-formatted via Format Now · Will skip format on start`
                        : currentDriveInfo
                        ? `${currentDriveInfo.mediaStatus} · Will format before recording`
                        : 'Not pre-formatted · Format DVD-RW runs before recording'}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center bg-[#0b0d10] border border-white/10 rounded-md p-0.5">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setFormatMode('quick')}
                        className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          formatMode === 'quick'
                            ? 'bg-[#1f2430] text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Quick Format
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setFormatMode('full')}
                        className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                          formatMode === 'full'
                            ? 'bg-[#1f2430] text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Full Format
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={isBusy || formattingDisc}
                      onClick={handleFormatOnly}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium disabled:opacity-40 border rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        isDrivePreFormatted
                          ? 'bg-emerald-950/60 hover:bg-emerald-900/60 text-emerald-200 border-emerald-500/40'
                          : 'bg-[#181c24] hover:bg-[#222834] text-slate-200 border-white/10'
                      }`}
                    >
                      <Disc className="w-3.5 h-3.5" />
                      {formattingDisc
                        ? 'Formatting...'
                        : isDrivePreFormatted
                        ? 'Formatted (Re-format)'
                        : 'Format Now'}
                    </button>
                  </div>
                </div>
              </section>

              {/* Recording Timer, Bitrate Spec & Transport Deck */}
              <section className="bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-[var(--font-display)] text-base font-semibold text-white">
                    Timer &amp; Disc Encoding
                  </h2>
                  <div className="flex items-center bg-[#0b0d10] border border-white/10 rounded-md p-0.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setTvStandard('ntsc')}
                      className={`px-2.5 py-1 text-[11px] font-mono rounded transition-colors whitespace-nowrap shrink-0 ${
                        tvStandard === 'ntsc'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      NTSC
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setTvStandard('pal')}
                      className={`px-2.5 py-1 text-[11px] font-mono rounded transition-colors whitespace-nowrap shrink-0 ${
                        tvStandard === 'pal'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      PAL
                    </button>
                  </div>
                </div>

                {/* Adaptive 2.35 GB Quality Mode */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-slate-300">
                      Quality &amp; Size Target
                    </span>
                    <span className="text-[11px] font-mono text-slate-400">
                      Min 0500k / 64k
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 bg-[#0b0d10] border border-white/10 rounded-md p-0.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setQualityMode('adaptive-235')}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                        qualityMode === 'adaptive-235'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Adapt &lt;2.35G
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setQualityMode('lock-235')}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                        qualityMode === 'lock-235'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Exact 2.35G
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setQualityMode('fixed-2500')}
                      className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                        qualityMode === 'fixed-2500'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Fixed 2500k
                    </button>
                  </div>
                </div>

                {/* Live Bitrate Spec Row */}
                <div className="bg-[#0b0d10] border border-white/10 rounded-lg px-3.5 py-2.5 space-y-1">
                  <div className="flex items-center justify-between gap-2 text-xs font-mono">
                    <span className="text-slate-400">MPEG-2</span>
                    <span className="text-white tabular-nums">
                      {formatVideoKbps(
                        isBusy ? jobState.videoBitrateKbps : bitratePlan.videoBitrateKbps
                      )}{' '}
                      kbps
                    </span>
                    <span className="text-slate-600">·</span>
                    <span className="text-slate-400">AC-3</span>
                    <span className="text-white tabular-nums">
                      {isBusy ? jobState.audioBitrateKbps : bitratePlan.audioBitrateKbps} kbps
                    </span>
                  </div>
                  {!isBusy && bitratePlan.adapted && (
                    <div className="text-[11px] font-mono text-emerald-300/90">
                      {bitratePlan.cappedAtDvdMax
                        ? 'Adapted to DVD-Video max (9000k / 448k)'
                        : bitratePlan.flooredAtMinimum
                        ? 'Floored at minimum (0500k video / 64k audio)'
                        : `Adapted ${bitratePlan.adaptedDirection === 'up' ? 'up' : 'down'} from ${(bitratePlan.baselineBytes / 1_000_000_000).toFixed(2)} GB -> 2.35 GB`}
                    </div>
                  )}
                </div>

                {/* CPU Profile for Legacy XP / RPi 1-3 Hardware */}
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs font-medium text-slate-300">
                    Encoder CPU Profile
                  </span>
                  <div className="flex items-center bg-[#0b0d10] border border-white/10 rounded-md p-0.5">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setCpuProfile('standard')}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                        cpuProfile === 'standard'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Standard
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setCpuProfile('legacy-fast')}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                        cpuProfile === 'legacy-fast'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Legacy Fast CPU
                    </button>
                  </div>
                </div>

                {/* Volume Label */}
                <div>
                  <label
                    htmlFor="disc-label-input"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    DVD Volume Label
                  </label>
                  <input
                    id="disc-label-input"
                    type="text"
                    disabled={isBusy}
                    maxLength={32}
                    value={volumeLabel}
                    onChange={(e) =>
                      setVolumeLabel(
                        e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
                      )
                    }
                    className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-white/40"
                  />
                </div>

                {/* Duration Inputs & Presets */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-xs font-medium text-slate-300">
                      Recording Duration
                    </span>
                    <div className="flex items-center gap-1">
                      {[
                        { label: '30m', h: 0, m: 30, s: 0 },
                        { label: '1h', h: 1, m: 0, s: 0 },
                        { label: '2h', h: 2, m: 0, s: 0 },
                        { label: '3h', h: 3, m: 0, s: 0 },
                      ].map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setHours(preset.h);
                            setMinutes(preset.m);
                            setSeconds(preset.s);
                          }}
                          className={`px-2 py-0.5 text-[11px] font-mono rounded border transition-colors ${
                            hours === preset.h &&
                            minutes === preset.m &&
                            seconds === preset.s
                              ? 'bg-[#1f2430] border-white/25 text-white'
                              : 'bg-[#0b0d10] border-white/10 text-slate-400 hover:text-white'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label
                        htmlFor="dur-hours"
                        className="block text-[11px] font-mono text-slate-500 mb-1"
                      >
                        Hours
                      </label>
                      <input
                        id="dur-hours"
                        type="number"
                        min={0}
                        max={8}
                        disabled={isBusy}
                        value={hours}
                        onChange={(e) =>
                          setHours(Math.max(0, Math.min(8, Number(e.target.value))))
                        }
                        className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white tabular-nums"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="dur-mins"
                        className="block text-[11px] font-mono text-slate-500 mb-1"
                      >
                        Minutes
                      </label>
                      <input
                        id="dur-mins"
                        type="number"
                        min={0}
                        max={59}
                        disabled={isBusy}
                        value={minutes}
                        onChange={(e) =>
                          setMinutes(
                            Math.max(0, Math.min(59, Number(e.target.value)))
                          )
                        }
                        className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white tabular-nums"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="dur-secs"
                        className="block text-[11px] font-mono text-slate-500 mb-1"
                      >
                        Seconds
                      </label>
                      <input
                        id="dur-secs"
                        type="number"
                        min={0}
                        max={59}
                        disabled={isBusy}
                        value={seconds}
                        onChange={(e) =>
                          setSeconds(
                            Math.max(0, Math.min(59, Number(e.target.value)))
                          )
                        }
                        className="w-full bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white tabular-nums"
                      />
                    </div>
                  </div>
                </div>

                {/* Live Countdown Readout & Disc Capacity */}
                <div className="bg-[#080a0d] border border-white/10 rounded-lg p-3.5 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {jobState.phase === 'recording'
                        ? 'Time Remaining'
                        : 'Scheduled Length'}
                    </div>
                    <div className="text-2xl font-mono font-semibold text-white tabular-nums tracking-tight">
                      {jobState.phase === 'recording'
                        ? formatClock(jobState.remainingSeconds)
                        : formatClock(durationSeconds)}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-[11px] font-mono text-slate-400">
                      Est. Disc Usage
                    </div>
                    <div
                      className={`text-sm font-mono font-medium tabular-nums ${
                        exceedsSingleLayer ? 'text-amber-400' : 'text-emerald-400'
                      }`}
                    >
                      {estimatedGb.toFixed(2)} / 4.70 GB
                    </div>
                  </div>
                </div>

                {exceedsSingleLayer && (
                  <p className="text-xs text-amber-300">
                    Duration exceeds single-layer 4.7 GB DVD-RW capacity ({bitratePlan.totalBitrateKbps} kbps). Switch to Exact 2.35G or reduce duration under 3h 55m.
                  </p>
                )}

                {/* Primary Transport Actions */}
                {!isBusy ? (
                  <button
                    type="button"
                    disabled={startingJob}
                    onClick={handleStartJob}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    {startingJob
                      ? 'Starting Pipeline...'
                      : isDrivePreFormatted
                      ? 'Record & Burn'
                      : 'Format DVD-RW, Record & Burn'}
                  </button>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5">
                    {jobState.phase === 'recording' && (
                      <button
                        type="button"
                        onClick={handleStopEarly}
                        className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white rounded-lg transition-colors whitespace-nowrap"
                      >
                        <HardDrive className="w-3.5 h-3.5" />
                        Stop &amp; Author Now
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleAbort}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold bg-[#1f2430] hover:bg-red-900/60 text-red-200 border border-red-500/30 rounded-lg transition-colors whitespace-nowrap ${
                        jobState.phase !== 'recording' ? 'col-span-2' : ''
                      }`}
                    >
                      <Square className="w-3.5 h-3.5" />
                      Abort Job
                    </button>
                  </div>
                )}

                <p className="text-[11px] text-slate-400 leading-relaxed">
                  {isDrivePreFormatted ? (
                    <>
                      Pre-format detected on <span className="font-mono text-emerald-300">{drive}</span> — skips <span className="font-mono text-slate-300">{formatToolLabel}</span> and jumps straight to recording (min <span className="font-mono text-slate-300">0500k</span> / <span className="font-mono text-slate-300">64k</span>), <span className="font-mono text-slate-300">dvdauthor</span> + <span className="font-mono text-slate-300">{burnToolLabel}</span>, and temp cleanup.
                    </>
                  ) : (
                    <>
                      Automatically runs <span className="font-mono text-slate-300">{formatToolLabel}</span> beforehand, adapts quality to 2.35 GB when under target (min <span className="font-mono text-slate-300">0500k</span> video / <span className="font-mono text-slate-300">64k</span> audio), executes <span className="font-mono text-slate-300">dvdauthor</span> + <span className="font-mono text-slate-300">{burnToolLabel}</span>, and deletes the temporary MPG after burning while keeping live preview active.
                    </>
                  )}
                </p>
              </section>
            </aside>
          </div>

        {activeTab === 'otg' && (
          <OtgModeView
            standalone={false}
            otgToken={otgToken}
            onOtgTokenChange={setOtgToken}
            defaultDrive={drive}
            defaultTvStandard={tvStandard}
            defaultQualityMode={qualityMode}
            defaultCaptureEngine={captureEngine}
            defaultLinuxVideo={selectedLinuxVideo}
            defaultLinuxAudio={selectedLinuxAudio}
          />
        )}

        {activeTab === 'logs' && (
          <CommandOutputView logs={jobState.logs} phase={jobState.phase} />
        )}

        {activeTab === 'hardware' && (
          <HardwareCheckView
            capabilities={capabilities}
            loading={loadingCaps}
            onRefresh={refreshSystemStatus}
          />
        )}

        {activeTab === 'os' && <DeckWriteOsView />}

        {activeTab === 'remote' && (
          <UpnpRemoteView
            schedules={schedules}
            capabilities={capabilities}
            jobState={jobState}
            defaultDrive={drive}
            defaultTvStandard={tvStandard}
            defaultAspectRatio={aspectRatio}
            defaultFormatMode={formatMode}
            defaultQualityMode={qualityMode}
            defaultCaptureEngine={captureEngine}
            defaultLinuxVideo={selectedLinuxVideo}
            defaultLinuxAudio={selectedLinuxAudio}
            browserVideoDevices={browserVideoDevices}
            browserAudioDevices={browserAudioDevices}
            defaultBrowserVideoId={selectedBrowserVideoId}
            defaultBrowserAudioId={selectedBrowserAudioId}
            onSchedulesUpdated={setSchedules}
          />
        )}

        {activeTab === 'history' && <HistoryView history={history} />}
      </main>
    </div>
  );
}

export default App;
