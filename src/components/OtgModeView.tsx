import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  CalendarClock,
  Check,
  Copy,
  Disc,
  ExternalLink,
  Globe,
  HardDrive,
  KeyRound,
  Lock,
  LogOut,
  Play,
  QrCode,
  Radio,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wifi,
} from 'lucide-react';
import type {
  ActiveJobState,
  CaptureEngineMode,
  CompletedJobRecord,
  QualityMode,
  ScheduledRecording,
  SystemCapabilities,
  TvStandard,
} from '../types/recorder';

export type OtgSubTab = 'watch' | 'record' | 'schedule';
export type OtgBandwidthMode = 'audio-only' | 'eco' | 'balanced' | 'hd';

export interface OtgStatusResponse {
  authMode: 'env' | 'claimed' | 'unclaimed';
  hostOs: string;
  hostname: string;
  tunnelRunning: boolean;
  tunnelStarting: boolean;
  cloudflaredInstalled: boolean;
  installHint: string;
  activeOtgViewers: number;
  tunnelUrl?: string | null;
  tunnelError?: string | null;
  customPublicUrl?: string | null;
  activeUrl?: string | null;
  authenticated?: boolean;
}

interface OtgOverviewResponse {
  otg: OtgStatusResponse;
  jobState: ActiveJobState;
  schedules: ScheduledRecording[];
  history: CompletedJobRecord[];
  capabilities: Pick<
    SystemCapabilities,
    | 'hostOs'
    | 'hostname'
    | 'allCoreInstalled'
    | 'opticalDrives'
    | 'linuxVideoDevices'
    | 'linuxAudioDevices'
  >;
  browserDevices: {
    videoDevices: Array<{ deviceId: string; label: string }>;
    audioDevices: Array<{ deviceId: string; label: string }>;
  };
  previewState: {
    previewActive: boolean;
    videoDevice: string | null;
    audioDevice: string | null;
    audioBackend: 'pulse' | 'alsa' | 'avfoundation' | 'dshow';
    browserStreamRecent: boolean;
  };
}

interface OtgModeViewProps {
  standalone: boolean;
  onExitStandalone?: () => void;
  defaultDrive: string;
  defaultTvStandard: TvStandard;
  defaultQualityMode: QualityMode;
  defaultCaptureEngine: CaptureEngineMode;
  defaultLinuxVideo: string;
  defaultLinuxAudio: string;
}

function formatClock(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(
    2,
    '0'
  )}:${String(sec).padStart(2, '0')}`;
}

function defaultDatetimeInput(): string {
  const d = new Date(Date.now() + 30 * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

async function parseResponseJson<T>(
  res: Response
): Promise<{ ok: boolean; status: number; data?: T; text: string }> {
  const text = await res.text();
  try {
    const data = JSON.parse(text) as T;
    return { ok: res.ok, status: res.status, data, text };
  } catch {
    const looksLikeHtml =
      /<!doctype\\s+html|<html[\\s>]|Cannot\\s+(GET|POST|PUT|DELETE|OPTIONS)\\s/i.test(text);
    return {
      ok: res.ok,
      status: res.status,
      text: looksLikeHtml
        ? `The configured address did not return the DeckWrite OTG API (HTTP ${res.status}). Set “DeckWrite server address” to the HTTPS URL of the computer running DeckWrite, not the Google Sites page.`
        : text,
    };
  }
}

function normalizeOtgApiOrigin(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return window.location.origin;
  const parsed = new URL(trimmed, window.location.origin);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('DeckWrite server address must use http:// or https://.');
  }
  return parsed.origin;
}

function getInitialOtgApiOrigin(): string {
  const params = new URLSearchParams(window.location.search);
  const queryOrigin = params.get('api');
  if (queryOrigin) {
    try {
      const normalized = normalizeOtgApiOrigin(queryOrigin);
      window.localStorage.setItem('deckwrite.otg.apiOrigin', normalized);
      return normalized;
    } catch {
      // Ignore an invalid query override and fall back to the saved origin.
    }
  }
  try {
    return normalizeOtgApiOrigin(
      window.localStorage.getItem('deckwrite.otg.apiOrigin') || ''
    );
  } catch {
    return window.location.origin;
  }
}

function buildOtgApiUrl(path: string, origin: string): string {
  return new URL(path, `${normalizeOtgApiOrigin(origin)}/`).toString();
}

export const OtgModeView: React.FC<OtgModeViewProps> = ({
  standalone,
  onExitStandalone,
  defaultDrive,
  defaultTvStandard,
  defaultQualityMode,
  defaultCaptureEngine,
  defaultLinuxVideo,
  defaultLinuxAudio,
}) => {
  // OTG session token stays in memory; API origin is a non-secret connection setting.
  const [apiOrigin, setApiOrigin] = useState(getInitialOtgApiOrigin);
  const [apiOriginInput, setApiOriginInput] = useState(getInitialOtgApiOrigin);
  const [otgToken, setOtgToken] = useState<string | null>(null);
  const [status, setStatus] = useState<OtgStatusResponse | null>(null);
  const [overview, setOverview] = useState<OtgOverviewResponse | null>(null);

  // Auth / Passcode / Tunnel Setup State
  const [passcodeInput, setPasscodeInput] = useState('');
  const [confirmPasscodeInput, setConfirmPasscodeInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [newPasscodeInput, setNewPasscodeInput] = useState('');
  const [customUrlInput, setCustomUrlInput] = useState('');
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [pairCodeInfo, setPairCodeInfo] = useState<{
    url: string;
    qrDataUrl: string;
    expiresAt: number;
  } | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const [showHostSetupOnStandalone, setShowHostSetupOnStandalone] = useState(false);

  // Active OTG Sub-navigation (Watch / Record / Schedule)
  const [subTab, setSubTab] = useState<OtgSubTab>('watch');

  // Watch State (Adaptive Cellular Video + Live Audio)
  const [bandwidthMode, setBandwidthMode] = useState<OtgBandwidthMode>('balanced');
  const [watchingVideo, setWatchingVideo] = useState(true);
  const [listeningAudio, setListeningAudio] = useState(false);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const prevObjectUrlRef = useRef<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioNextTimeRef = useRef(0);
  const audioAbortRef = useRef<AbortController | null>(null);

  // Record & Schedule Controls State
  const [drive, setDrive] = useState(defaultDrive);
  const [captureEngine, setCaptureEngine] =
    useState<CaptureEngineMode>(defaultCaptureEngine);
  const [linuxVideo, setLinuxVideo] = useState(defaultLinuxVideo);
  const [linuxAudio, setLinuxAudio] = useState(defaultLinuxAudio);
  const [browserVideoId, setBrowserVideoId] = useState('');
  const [browserAudioId, setBrowserAudioId] = useState('');
  const [tvStandard, setTvStandard] = useState<TvStandard>(defaultTvStandard);
  const [qualityMode, setQualityMode] = useState<QualityMode>(defaultQualityMode);
  const [volumeLabel, setVolumeLabel] = useState('OTG_RECORDING');
  const [durationMinutes, setDurationMinutes] = useState(120);
  const [scheduleTiming, setScheduleTiming] = useState<'delay' | 'exact'>('delay');
  const [delayMinutes, setDelayMinutes] = useState(15);
  const [exactDatetime, setExactDatetime] = useState(defaultDatetimeInput);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const authedFetch = useCallback(
    async (url: string, init: RequestInit = {}): Promise<Response> => {
      const headers = new Headers(init.headers);
      if (otgToken) {
        headers.set('Authorization', `Bearer ${otgToken}`);
      }
      return fetch(buildOtgApiUrl(url, apiOrigin), { ...init, headers });
    },
    [apiOrigin, otgToken]
  );

  // Redeem ?pair= query parameter automatically once (and scrub URL immediately)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pairCode = params.get('pair');
    if (!pairCode) return;

    window.history.replaceState({}, '', window.location.pathname || '/otg');
    void (async () => {
      setAuthBusy(true);
      setAuthError(null);
      try {
        const res = await fetch(buildOtgApiUrl('/api/otg/pair', apiOrigin), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: pairCode }),
        });
        const parsed = await parseResponseJson<{ token?: string; error?: string }>(res);
        if (!res.ok || !parsed.data?.token) {
          throw new Error(parsed.data?.error || parsed.text || 'Pairing code invalid or expired.');
        }
        setOtgToken(parsed.data.token);
        setAuthNotice('Paired with your home DeckWrite deck.');
      } catch (err) {
        setAuthError(
          err instanceof Error ? err.message : 'Unable to pair OTG session.'
        );
      } finally {
        setAuthBusy(false);
      }
    })();
  }, [apiOrigin]);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await authedFetch('/api/otg/status');
      if (res.ok) {
        const parsed = await parseResponseJson<OtgStatusResponse>(res);
        if (parsed.data) {
          const data = parsed.data;
          setStatus(data);
          if (data.customPublicUrl !== undefined && data.customPublicUrl !== null) {
            setCustomUrlInput((prev) => prev || data.customPublicUrl || '');
          }
        }
      }
    } catch {
      // ignore transient network drop while switching cell towers
    }
  }, [authedFetch]);

  const refreshOverview = useCallback(async () => {
    if (!otgToken) return;
    try {
      const res = await authedFetch('/api/otg/overview');
      if (res.status === 401) {
        setOtgToken(null);
        setOverview(null);
        setAuthError('OTG session expired or revoked. Enter passcode to reconnect.');
        return;
      }
      if (res.ok) {
        const parsed = await parseResponseJson<OtgOverviewResponse>(res);
        if (parsed.data) {
          const data = parsed.data;
          setOverview(data);
          setStatus(data.otg);
          if (data.capabilities.opticalDrives.length > 0) {
            setDrive((prev) =>
              data.capabilities.opticalDrives.some((d) => d.device === prev)
                ? prev
                : data.capabilities.opticalDrives[0].device
            );
          }
          if (data.capabilities.linuxVideoDevices.length > 0) {
            setLinuxVideo((prev) =>
              data.capabilities.linuxVideoDevices.some((v) => v.device === prev)
                ? prev
                : data.capabilities.linuxVideoDevices[0].device
            );
          }
          if (data.capabilities.linuxAudioDevices.length > 0) {
            setLinuxAudio((prev) => {
              if (prev) return prev;
              const first = data.capabilities.linuxAudioDevices[0];
              return `${first.backend}|${first.id}`;
            });
          }
        }
      }
    } catch {
      // resilient retry on next poll
    }
  }, [authedFetch, otgToken]);

  useEffect(() => {
    void refreshStatus();
    const t = window.setInterval(() => {
      void refreshStatus();
    }, 6000);
    return () => window.clearInterval(t);
  }, [refreshStatus]);

  useEffect(() => {
    if (!otgToken) {
      setOverview(null);
      return;
    }
    void refreshOverview();
    const t = window.setInterval(() => {
      void refreshOverview();
    }, 2000);
    return () => window.clearInterval(t);
  }, [otgToken, refreshOverview]);

  // Authenticated MJPEG / JPEG cellular preview pump (keeps Bearer token out of URLs)
  useEffect(() => {
    if (!otgToken || !watchingVideo || bandwidthMode === 'audio-only' || subTab !== 'watch') {
      return;
    }

    let cancelled = false;
    const ctrl = new AbortController();
    const targetFps =
      bandwidthMode === 'eco' ? 4 : bandwidthMode === 'hd' ? 24 : 12;

    const updateFrame = (jpegSlice: Uint8Array) => {
      if (cancelled || jpegSlice.byteLength < 32) return;
      const copy = new Uint8Array(jpegSlice.byteLength);
      copy.set(jpegSlice);
      const blob = new Blob([copy], { type: 'image/jpeg' });
      const nextUrl = URL.createObjectURL(blob);
      const oldUrl = prevObjectUrlRef.current;
      prevObjectUrlRef.current = nextUrl;
      setPreviewObjectUrl(nextUrl);
      if (oldUrl) {
        URL.revokeObjectURL(oldUrl);
      }
    };

    const runStream = async () => {
      while (!cancelled) {
        try {
          setStreamError(null);
          const res = await fetch(
            buildOtgApiUrl(`/api/otg/preview.mjpeg?fps=${targetFps}`, apiOrigin),
            {
              headers: { Authorization: `Bearer ${otgToken}` },
              signal: ctrl.signal,
              cache: 'no-store',
            }
          );
          if (res.status === 401) {
            setOtgToken(null);
            return;
          }
          if (!res.ok || !res.body) {
            throw new Error(`HTTP ${res.status}`);
          }

          const reader = res.body.getReader();
          let buf = new Uint8Array(0);
          while (!cancelled) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || value.length === 0) continue;

            const merged = new Uint8Array(buf.length + value.length);
            merged.set(buf, 0);
            merged.set(value, buf.length);
            buf = merged;

            if (buf.length > 2 * 1024 * 1024) {
              buf = new Uint8Array(0);
              continue;
            }

            // Scan for JPEG SOI (0xFF 0xD8) and EOI (0xFF 0xD9)
            while (!cancelled) {
              let soi = -1;
              for (let i = 0; i < buf.length - 1; i++) {
                if (buf[i] === 0xff && buf[i + 1] === 0xd8) {
                  soi = i;
                  break;
                }
              }
              if (soi < 0) {
                buf = buf.length > 1 ? buf.slice(buf.length - 1) : buf;
                break;
              }
              let eoi = -1;
              for (let i = soi + 2; i < buf.length - 1; i++) {
                if (buf[i] === 0xff && buf[i + 1] === 0xd9) {
                  eoi = i + 2;
                  break;
                }
              }
              if (eoi < 0) {
                if (soi > 0) buf = buf.slice(soi);
                break;
              }
              updateFrame(buf.slice(soi, eoi));
              buf = buf.slice(eoi);
            }
          }
        } catch (err) {
          if (cancelled || ctrl.signal.aborted) break;
          setStreamError(
            err instanceof Error
              ? `Reconnecting video (${err.message})...`
              : 'Reconnecting live video...'
          );
          // Single-frame JPEG fallback while cellular connection settles
          try {
            const snap = await fetch(buildOtgApiUrl(`/api/otg/preview.jpg?t=${Date.now()}`, apiOrigin), {
              headers: { Authorization: `Bearer ${otgToken}` },
              signal: ctrl.signal,
              cache: 'no-store',
            });
            if (snap.ok) {
              const ab = await snap.arrayBuffer();
              updateFrame(new Uint8Array(ab));
            }
          } catch {
            // ignore
          }
          await new Promise((r) => setTimeout(r, 1200));
        }
      }
    };

    void runStream();

    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [apiOrigin, bandwidthMode, otgToken, subTab, watchingVideo]);

  // Clean up preview ObjectURL on unmount
  useEffect(() => {
    return () => {
      if (prevObjectUrlRef.current) {
        URL.revokeObjectURL(prevObjectUrlRef.current);
        prevObjectUrlRef.current = null;
      }
    };
  }, []);

  const stopAudioStream = useCallback(() => {
    if (audioAbortRef.current) {
      audioAbortRef.current.abort();
      audioAbortRef.current = null;
    }
    audioNextTimeRef.current = 0;
  }, []);

  const startAudioStream = useCallback(async () => {
    if (!otgToken) return;
    stopAudioStream();

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) {
      setStreamError('Web Audio API unavailable in this browser.');
      return;
    }

    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      audioCtxRef.current = new AudioCtx();
    }
    const ctx = audioCtxRef.current;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    const ctrl = new AbortController();
    audioAbortRef.current = ctrl;
    audioNextTimeRef.current = 0;

    let carry = -1;
    try {
      const resp = await fetch(buildOtgApiUrl(`/api/otg/preview.pcm?t=${Date.now()}`, apiOrigin), {
        headers: { Authorization: `Bearer ${otgToken}` },
        signal: ctrl.signal,
        cache: 'no-store',
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const reader = resp.body.getReader();
      while (!ctrl.signal.aborted) {
        const { done, value } = await reader.read();
        if (done || ctrl.signal.aborted) break;
        if (!value || value.length === 0) continue;

        let bytes = value;
        if (carry >= 0) {
          const merged = new Uint8Array(value.length + 1);
          merged[0] = carry;
          merged.set(value, 1);
          bytes = merged;
          carry = -1;
        }
        const usable = bytes.length & ~1;
        if (bytes.length > usable) {
          carry = bytes[usable];
        }
        const samples = usable >> 1;
        if (samples > 0) {
          const buffer = ctx.createBuffer(1, samples, 22050);
          const channel = buffer.getChannelData(0);
          for (let i = 0; i < samples; i++) {
            const lo = bytes[i * 2];
            const hi = bytes[i * 2 + 1];
            let val = (hi << 8) | lo;
            if (val >= 0x8000) val -= 0x10000;
            channel[i] = val / 32768.0;
          }
          const now = ctx.currentTime;
          if (
            audioNextTimeRef.current < now ||
            audioNextTimeRef.current > now + 0.75
          ) {
            audioNextTimeRef.current = now + 0.05;
          }
          const src = ctx.createBufferSource();
          src.buffer = buffer;
          src.connect(ctx.destination);
          src.start(audioNextTimeRef.current);
          audioNextTimeRef.current += buffer.duration;
        }
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setListeningAudio(false);
        setStreamError(
          err instanceof Error
            ? `Audio stream interrupted (${err.message}).`
            : 'Audio stream interrupted.'
        );
      }
    }
  }, [apiOrigin, otgToken, stopAudioStream]);

  useEffect(() => {
    if (!otgToken) {
      setListeningAudio(false);
      stopAudioStream();
    }
    return () => {
      stopAudioStream();
    };
  }, [otgToken, stopAudioStream]);

  const handleToggleAudio = () => {
    if (listeningAudio) {
      setListeningAudio(false);
      stopAudioStream();
    } else {
      setListeningAudio(true);
      void startAudioStream();
    }
  };

  const handleSaveApiOrigin = () => {
    try {
      const normalized = normalizeOtgApiOrigin(apiOriginInput);
      window.localStorage.setItem('deckwrite.otg.apiOrigin', normalized);
      setApiOrigin(normalized);
      setApiOriginInput(normalized);
      setStatus(null);
      setAuthError(null);
      setAuthNotice(`DeckWrite server set to ${normalized}. Checking connection...`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid DeckWrite server address.');
    }
  };

  const handleClaimOrLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthNotice(null);

    const isUnclaimed = status?.authMode === 'unclaimed';
    if (isUnclaimed && passcodeInput !== confirmPasscodeInput) {
      setAuthError('Passcodes do not match.');
      return;
    }

    setAuthBusy(true);
    try {
      const endpoint = isUnclaimed ? '/api/otg/claim' : '/api/otg/login';
      const res = await fetch(buildOtgApiUrl(endpoint, apiOrigin), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: passcodeInput }),
      });
      const parsed = await parseResponseJson<{ token?: string; error?: string }>(res);
      if (!res.ok || !parsed.data?.token) {
        throw new Error(parsed.data?.error || parsed.text || 'Authentication failed.');
      }
      setOtgToken(parsed.data.token);
      setPasscodeInput('');
      setConfirmPasscodeInput('');
      setAuthNotice(
        isUnclaimed
          ? 'OTG Passcode claimed and saved securely on server.'
          : 'OTG Mode unlocked.'
      );
      await refreshStatus();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to unlock OTG Mode.'
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    stopAudioStream();
    setListeningAudio(false);
    await authedFetch('/api/otg/logout', { method: 'POST' }).catch(() => {});
    setOtgToken(null);
    setOverview(null);
  };

  const handleStartTunnel = async () => {
    setTunnelBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const res = await authedFetch('/api/otg/tunnel/start', { method: 'POST' });
      const parsed = await parseResponseJson<OtgStatusResponse & { error?: string }>(res);
      if (!res.ok) {
        throw new Error(parsed.data?.error || parsed.text || 'Unable to start Cloudflare Quick Tunnel.');
      }
      if (parsed.data) {
        setStatus(parsed.data);
        setAuthNotice(`Encrypted OTG tunnel active at ${parsed.data.tunnelUrl}`);
      }
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to start encrypted tunnel.'
      );
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleStopTunnel = async () => {
    setTunnelBusy(true);
    try {
      const res = await authedFetch('/api/otg/tunnel/stop', { method: 'POST' });
      if (res.ok) {
        const parsed = await parseResponseJson<OtgStatusResponse>(res);
        if (parsed.data) {
          setStatus(parsed.data);
          setAuthNotice('OTG tunnel stopped.');
        }
      }
    } finally {
      setTunnelBusy(false);
    }
  };

  const handleSaveCustomUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthNotice(null);
    try {
      const res = await authedFetch('/api/otg/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customPublicUrl: customUrlInput }),
      });
      const parsed = await parseResponseJson<OtgStatusResponse & { error?: string }>(res);
      if (!res.ok) {
        throw new Error(parsed.data?.error || parsed.text || 'Failed to save public OTG URL.');
      }
      if (parsed.data) {
        setStatus(parsed.data);
        setAuthNotice('Public OTG URL updated.');
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid OTG URL.');
    }
  };

  const handleUpdatePasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthNotice(null);
    try {
      const res = await authedFetch('/api/otg/passcode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: newPasscodeInput }),
      });
      const parsed = await parseResponseJson<{ error?: string }>(res);
      if (!res.ok) {
        throw new Error(parsed.data?.error || parsed.text || 'Unable to update passcode.');
      }
      setNewPasscodeInput('');
      setAuthNotice(
        'Passcode updated and previous remote tokens signed out. Sign in with the new passcode if prompted.'
      );
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to update passcode.'
      );
    }
  };

  const handleGenerateQrPair = async () => {
    setAuthError(null);
    try {
      const res = await authedFetch('/api/otg/pairing-code', {
        method: 'POST',
      });
      const parsed = await parseResponseJson<{
        code?: string;
        expiresAt?: number;
        error?: string;
      }>(res);
      if (!res.ok || !parsed.data?.code) {
        throw new Error(parsed.data?.error || parsed.text || 'Unable to generate pairing QR.');
      }
      const data = parsed.data;
      const baseOrigin =
        status?.activeUrl || status?.tunnelUrl || status?.customPublicUrl || window.location.origin;
      const pairUrl = `${baseOrigin.replace(/\/+$/, '')}/otg?pair=${encodeURIComponent(data.code!)}`;
      const qrDataUrl = await QRCode.toDataURL(pairUrl, {
        width: 220,
        margin: 2,
        color: { dark: '#0b0d10', light: '#ffffff' },
      });
      setPairCodeInfo({
        url: pairUrl,
        qrDataUrl,
        expiresAt: data.expiresAt || Date.now() + 600_000,
      });
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to generate mobile QR.'
      );
    }
  };

  const handleRevokeAll = async () => {
    await authedFetch('/api/otg/revoke-all', { method: 'POST' });
    setPairCodeInfo(null);
    setAuthNotice('All remote OTG sessions and pairing links revoked.');
  };

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
      window.setTimeout(() => setCopiedText(null), 1800);
    } catch {
      // ignore
    }
  };

  const buildPayloadFromControls = () => {
    const [audioBackendRaw, audioId] = linuxAudio
      ? linuxAudio.split('|')
      : ['', ''];
    const audioBackend =
      audioBackendRaw === 'alsa' ||
      audioBackendRaw === 'avfoundation' ||
      audioBackendRaw === 'dshow'
        ? audioBackendRaw
        : 'pulse';
    return {
      captureEngine,
      drive,
      volumeLabel: volumeLabel || 'OTG_RECORDING',
      tvStandard,
      aspectRatio: '16:9' as const,
      formatMode: 'quick' as const,
      qualityMode,
      durationSeconds: Math.max(10, durationMinutes * 60),
      linuxVideoDevice: captureEngine === 'linux-v4l2' ? linuxVideo : undefined,
      linuxAudioDevice:
        captureEngine === 'linux-v4l2' && audioId ? audioId : undefined,
      linuxAudioBackend: audioBackend,
      browserVideoDeviceId:
        captureEngine === 'browser-stream' ? browserVideoId || undefined : undefined,
      browserAudioDeviceId:
        captureEngine === 'browser-stream' ? browserAudioId || undefined : undefined,
    };
  };

  const handleStartNow = async () => {
    setActionError(null);
    setActionNotice(null);
    setActionBusy(true);
    try {
      const res = await authedFetch('/api/otg/job/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayloadFromControls()),
      });
      const parsed = await parseResponseJson<{ error?: string }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Failed to start recording.');
      setActionNotice('Recording started remotely on home DeckWrite PC.');
      await refreshOverview();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to start recording.'
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleStopEarly = async () => {
    setActionError(null);
    setActionBusy(true);
    try {
      const res = await authedFetch('/api/otg/job/stop', { method: 'POST' });
      const parsed = await parseResponseJson<{ error?: string }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Failed to stop recording.');
      setActionNotice('Stopping recording early & authoring DVD-Video...');
      await refreshOverview();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to stop recording.'
      );
    } finally {
      setActionBusy(false);
    }
  };

  const handleAbort = async () => {
    setActionError(null);
    setActionBusy(true);
    try {
      const res = await authedFetch('/api/otg/job/abort', { method: 'POST' });
      const parsed = await parseResponseJson<{ error?: string }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Failed to abort job.');
      setActionNotice('Abort signal sent.');
      await refreshOverview();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to abort.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleFormatDisc = async () => {
    setActionError(null);
    setActionNotice(null);
    setActionBusy(true);
    try {
      const res = await authedFetch('/api/otg/disc/format', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drive, formatMode: 'quick' }),
      });
      const parsed = await parseResponseJson<{ error?: string }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Format failed.');
      setActionNotice(`Formatted DVD-RW in ${drive}.`);
      await refreshOverview();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Format failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleEjectDisc = async () => {
    setActionError(null);
    setActionNotice(null);
    setActionBusy(true);
    try {
      const res = await authedFetch('/api/otg/disc/eject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ drive }),
      });
      const parsed = await parseResponseJson<{ error?: string }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Eject failed.');
      setActionNotice(`Ejected ${drive} remotely.`);
      await refreshOverview();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Eject failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleWakeHardwarePreview = async () => {
    setActionError(null);
    const [audioBackendRaw, audioId] = linuxAudio
      ? linuxAudio.split('|')
      : ['', ''];
    const audioBackend =
      audioBackendRaw === 'alsa' ||
      audioBackendRaw === 'avfoundation' ||
      audioBackendRaw === 'dshow'
        ? audioBackendRaw
        : 'pulse';
    try {
      const res = await authedFetch('/api/otg/preview/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          videoDevice:
            linuxVideo ||
            overview?.capabilities.linuxVideoDevices[0]?.device ||
            '',
          audioDevice: audioId || undefined,
          audioBackend,
        }),
      });
      const parsed = await parseResponseJson<{ error?: string }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Unable to start capture input.');
      setActionNotice('Capture card feed refreshed for OTG viewing.');
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Hardware preview wake failed.'
      );
    }
  };

  const handleQueueSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionError(null);
    setActionNotice(null);
    setActionBusy(true);
    try {
      const scheduledAt =
        scheduleTiming === 'exact'
          ? new Date(exactDatetime).toISOString()
          : undefined;
      const res = await authedFetch('/api/otg/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheduledAt,
          delayMinutes: scheduleTiming === 'delay' ? delayMinutes : undefined,
          payload: buildPayloadFromControls(),
        }),
      });
      const parsed = await parseResponseJson<{ error?: string }>(res);
      if (!res.ok) throw new Error(parsed.data?.error || parsed.text || 'Scheduling failed.');
      setActionNotice(
        scheduleTiming === 'delay'
          ? `Scheduled recording starting in ${delayMinutes} min.`
          : `Scheduled recording for ${new Date(exactDatetime).toLocaleString()}.`
      );
      await refreshOverview();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Scheduling failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancelSchedule = async (id: string) => {
    const res = await authedFetch(
      `/api/otg/schedule/${encodeURIComponent(id)}/cancel`,
      { method: 'POST' }
    );
    if (res.ok) {
      await refreshOverview();
    }
  };

  const jobState = overview?.jobState;
  const schedules = overview?.schedules ?? [];
  const isBusy = Boolean(
    jobState &&
      ['formatting', 'recording', 'authoring', 'burning', 'cleaning'].includes(
        jobState.phase
      )
  );
  const directEngineLabel = useMemo(() => {
    const hos = overview?.capabilities.hostOs || status?.hostOs || 'linux';
    if (hos === 'win32') return 'DirectShow Hardware';
    if (hos === 'darwin') return 'AVFoundation Hardware';
    return 'V4L2 Direct Hardware';
  }, [overview?.capabilities.hostOs, status?.hostOs]);

  const activeOtgUrl = useMemo(() => {
    const base =
      status?.activeUrl ||
      status?.tunnelUrl ||
      status?.customPublicUrl ||
      window.location.origin;
    return `${base.replace(/\/+$/, '')}/otg`;
  }, [status?.activeUrl, status?.customPublicUrl, status?.tunnelUrl]);

  const showHostBridgeCards = !standalone || showHostSetupOnStandalone;

  return (
    <div
      className={
        standalone
          ? 'min-h-screen bg-[#0b0d10] text-[#e6e9ef] flex flex-col pb-20 md:pb-8'
          : 'space-y-6'
      }
    >
      {/* Standalone Mobile-First Sticky Top Bar (compact <= 56px) */}
      {standalone && (
        <header className="sticky top-0 z-30 h-14 bg-[#0e1116]/95 backdrop-blur-md border-b border-white/10 px-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-[var(--font-display)] text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0">
              DeckWrite OTG
            </span>
            {jobState && (
              <span className="text-xs font-mono text-slate-400 truncate tabular-nums">
                {jobState.phase.toUpperCase()} · {formatClock(jobState.elapsedSeconds)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onExitStandalone && (
              <button
                type="button"
                onClick={onExitStandalone}
                className="min-h-[40px] px-3 text-xs font-medium text-slate-300 hover:text-white bg-[#181c24] border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Full Deck
              </button>
            )}
            {otgToken && (
              <>
                <button
                  type="button"
                  onClick={() => setShowHostSetupOnStandalone((v) => !v)}
                  className="min-h-[40px] px-3 text-xs font-medium text-slate-300 hover:text-white bg-[#181c24] border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  {showHostSetupOnStandalone ? 'Hide Setup' : 'Bridge'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  title="Lock OTG Session"
                  className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center text-slate-300 hover:text-white bg-[#181c24] border border-white/10 rounded-lg transition-colors shrink-0"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </>
            )}
          </div>
        </header>
      )}

      <div
        className={
          standalone
            ? 'flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-5 space-y-6'
            : 'space-y-6'
        }
      >
        {/* Host Setup & Anywhere Tunnel Bridge (Desktop tab or toggled in Standalone) */}
        {showHostBridgeCards && (
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Tunnel / Roadtrip Connectivity */}
            <div className="lg:col-span-7 bg-[#12151b] border border-white/10 rounded-xl p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Globe className="w-5 h-5 text-emerald-400 shrink-0" />
                    <h2 className="font-[var(--font-display)] text-lg font-semibold text-white">
                      On-The-Go Anywhere Bridge
                    </h2>
                  </div>
                  <p className="text-sm text-slate-400">
                    Connect to your home DeckWrite deck over LTE/5G or public Wi-Fi from the mall, gym, school commute, or cross-country roadtrips without router port forwarding.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void refreshStatus()}
                  className="min-h-[40px] px-3 inline-flex items-center gap-1.5 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-slate-200 border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Refresh Bridge
                </button>
              </div>

              <div className="border-t border-white/10 pt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                  <span className="text-slate-400">
                    Host: <span className="font-mono text-white">{status?.hostname || 'DeckWrite'}</span>
                    <span className="mx-2 text-slate-600">·</span>
                    Tunnel:{' '}
                    <span
                      className={`font-mono font-semibold ${
                        status?.tunnelRunning ? 'text-emerald-400' : 'text-slate-300'
                      }`}
                    >
                      {status?.tunnelRunning
                        ? 'Encrypted Cloudflare Tunnel Live'
                        : 'Direct / Custom Origin'}
                    </span>
                    <span className="mx-2 text-slate-600">·</span>
                    Active OTG Viewers:{' '}
                    <span className="font-mono text-white tabular-nums">
                      {status?.activeOtgViewers ?? 0}
                    </span>
                  </span>
                </div>

                {/* Primary Tunnel Controls */}
                <div className="flex flex-wrap items-center gap-3">
                  {!status?.tunnelRunning ? (
                    <button
                      type="button"
                      disabled={tunnelBusy}
                      onClick={() => void handleStartTunnel()}
                      className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Wifi className="w-4 h-4" />
                      {tunnelBusy
                        ? 'Connecting Encrypted Tunnel...'
                        : 'Start Encrypted OTG Tunnel'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={tunnelBusy}
                      onClick={() => void handleStopTunnel()}
                      className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#181c24] hover:bg-red-950/60 text-red-200 border border-red-500/30 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Square className="w-4 h-4" />
                      Stop OTG Tunnel
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleCopy(activeOtgUrl)}
                    className="min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-white border border-white/10 rounded-lg transition-colors whitespace-nowrap"
                  >
                    {copiedText === activeOtgUrl ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        Copied OTG Link
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Copy OTG URL
                      </>
                    )}
                  </button>

                  {!standalone && (
                    <a
                      href="/otg"
                      className="min-h-[44px] inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-slate-200 border border-white/10 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Open Mobile /otg View
                    </a>
                  )}
                </div>

                {!status?.cloudflaredInstalled && (
                  <p className="text-xs text-slate-400 leading-relaxed">
                    One-command tunnel CLI install for zero-config home NAT traversal:{' '}
                    <span className="font-mono text-slate-200 select-all">
                      {status?.installHint || 'brew install cloudflared'}
                    </span>
                  </p>
                )}

                <div className="text-xs font-mono text-emerald-300 break-all pt-1">
                  {activeOtgUrl}
                </div>

                {/* Custom Public / Tailscale Funnel / WireGuard URL */}
                <form
                  onSubmit={handleSaveCustomUrl}
                  className="pt-3 border-t border-white/10 flex flex-col sm:flex-row gap-2.5"
                >
                  <input
                    type="url"
                    value={customUrlInput}
                    onChange={(e) => setCustomUrlInput(e.target.value)}
                    placeholder="Optional Tailscale Funnel / HTTPS URL (e.g. https://deckwrite.tailnet.ts.net)"
                    className="flex-1 min-w-0 min-h-[42px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-white/40"
                  />
                  <button
                    type="submit"
                    className="min-h-[42px] px-4 py-2 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-white border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Save Public URL
                  </button>
                </form>
              </div>
            </div>

            {/* Mobile Pairing QR & Passcode Guard */}
            <div className="lg:col-span-5 bg-[#12151b] border border-white/10 rounded-xl p-5 sm:p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                  <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                    Mobile Pairing &amp; Security
                  </h3>
                </div>
                <span className="text-xs font-mono text-slate-400">
                  {status?.authMode === 'env'
                    ? 'Env Passcode'
                    : status?.authMode === 'claimed'
                    ? 'Passcode Active'
                    : 'Setup Required'}
                </span>
              </div>

              <p className="text-xs text-slate-400 leading-relaxed">
                Generate a 10-minute single-use QR pairing link to connect your phone camera before leaving home, or sign in anywhere with your OTG passcode.
              </p>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleGenerateQrPair()}
                  className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-500 text-white rounded-lg transition-colors whitespace-nowrap"
                >
                  <QrCode className="w-4 h-4" />
                  Generate Phone QR
                </button>
                <button
                  type="button"
                  onClick={() => void handleRevokeAll()}
                  className="min-h-[44px] inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-[#181c24] hover:bg-red-950/60 text-red-200 border border-red-500/30 rounded-lg transition-colors whitespace-nowrap"
                >
                  Revoke Remote Sessions
                </button>
              </div>

              {pairCodeInfo && (
                <div className="pt-3 border-t border-white/10 flex flex-col sm:flex-row items-center gap-4">
                  <div className="bg-white p-2 rounded-lg shrink-0">
                    <img
                      src={pairCodeInfo.qrDataUrl}
                      alt="DeckWrite OTG Pairing QR Code"
                      className="w-36 h-36 block"
                    />
                  </div>
                  <div className="space-y-2 min-w-0 flex-1 text-center sm:text-left">
                    <div className="text-xs font-semibold text-white">
                      Scan on iPhone or Android Camera
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Single-use link expires at{' '}
                      {new Date(pairCodeInfo.expiresAt).toLocaleTimeString()}.
                    </p>
                    <button
                      type="button"
                      onClick={() => void handleCopy(pairCodeInfo.url)}
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono bg-[#181c24] hover:bg-[#222834] text-emerald-300 border border-white/10 rounded-lg transition-colors"
                    >
                      {copiedText === pairCodeInfo.url ? (
                        <>
                          <Check className="w-3.5 h-3.5" />
                          Copied Link
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Copy Pairing Link
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {status?.authMode === 'claimed' && (
                <form
                  onSubmit={handleUpdatePasscode}
                  className="pt-3 border-t border-white/10 flex items-center gap-2"
                >
                  <input
                    type="password"
                    minLength={6}
                    value={newPasscodeInput}
                    onChange={(e) => setNewPasscodeInput(e.target.value)}
                    placeholder="Change OTG passcode (6+ chars)"
                    className="flex-1 min-w-0 min-h-[40px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-white/40"
                  />
                  <button
                    type="submit"
                    disabled={newPasscodeInput.trim().length < 6}
                    className="min-h-[40px] px-3 py-2 text-xs font-medium bg-[#181c24] hover:bg-[#222834] disabled:opacity-40 text-white border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    Update
                  </button>
                </form>
              )}
            </div>
          </section>
        )}

        {authError && (
          <div className="bg-[#201215] border border-red-500/40 rounded-xl px-4 py-3 text-xs font-mono text-red-300">
            {authError}
          </div>
        )}
        {authNotice && (
          <div className="bg-[#111c17] border border-emerald-500/40 rounded-xl px-4 py-3 text-xs font-mono text-emerald-300">
            {authNotice}
          </div>
        )}

        {/* Auth Gate: First-Run Claim OR Unlock OTG Console */}
        {!otgToken ? (
          <section className="max-w-lg mx-auto bg-[#12151b] border border-white/10 rounded-xl p-6 space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-[#181c24] border border-white/10 flex items-center justify-center shrink-0">
                {status?.authMode === 'unclaimed' ? (
                  <KeyRound className="w-5 h-5 text-emerald-400" />
                ) : (
                  <Lock className="w-5 h-5 text-red-400" />
                )}
              </div>
              <div className="space-y-1">
                <h2 className="font-[var(--font-display)] text-lg font-semibold text-white">
                  {status?.authMode === 'unclaimed'
                    ? 'Create Your OTG Access Passcode'
                    : 'Unlock DeckWrite OTG Mode'}
                </h2>
                <p className="text-sm text-slate-400">
                  {status?.authMode === 'unclaimed'
                    ? 'Set a personal passcode (minimum 6 characters) to protect watching, recording, and scheduling when accessing your home PC from the road.'
                    : 'Enter your OTG passcode to watch live video/audio, control discs, and queue scheduled recordings from anywhere.'}
                </p>
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-[#0b0d10] p-3 space-y-2">
              <label htmlFor="otg-api-origin" className="block text-xs font-medium text-slate-300">
                DeckWrite server address
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="otg-api-origin"
                  type="url"
                  value={apiOriginInput}
                  onChange={(e) => setApiOriginInput(e.target.value)}
                  placeholder="https://your-deckwrite-server.example"
                  className="min-w-0 flex-1 min-h-[42px] bg-[#12151b] border border-white/15 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-white/40"
                />
                <button
                  type="button"
                  onClick={handleSaveApiOrigin}
                  className="min-h-[42px] px-3 text-xs font-semibold bg-[#252c38] hover:bg-[#30394a] text-white rounded-lg"
                >
                  Use server
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-500">
                Set this to the HTTPS address that serves your DeckWrite backend, not the Google Sites page. You can also pass it as ?api=https://server.example.
              </p>
              <p className="text-[11px] font-mono text-slate-500 break-all">API: {apiOrigin}</p>
            </div>

            <form onSubmit={handleClaimOrLogin} className="space-y-4">
              <div>
                <label
                  htmlFor="otg-passcode-input"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  {status?.authMode === 'unclaimed'
                    ? 'New OTG Passcode'
                    : 'OTG Passcode'}
                </label>
                <input
                  id="otg-passcode-input"
                  type="password"
                  required
                  minLength={6}
                  autoComplete={
                    status?.authMode === 'unclaimed'
                      ? 'new-password'
                      : 'current-password'
                  }
                  value={passcodeInput}
                  onChange={(e) => setPasscodeInput(e.target.value)}
                  placeholder="Enter at least 6 characters"
                  className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-white/40"
                />
              </div>

              {status?.authMode === 'unclaimed' && (
                <div>
                  <label
                    htmlFor="otg-passcode-confirm"
                    className="block text-xs font-medium text-slate-300 mb-1.5"
                  >
                    Confirm OTG Passcode
                  </label>
                  <input
                    id="otg-passcode-confirm"
                    type="password"
                    required
                    minLength={6}
                    autoComplete="new-password"
                    value={confirmPasscodeInput}
                    onChange={(e) => setConfirmPasscodeInput(e.target.value)}
                    placeholder="Re-enter passcode"
                    className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-white/40"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={authBusy || passcodeInput.trim().length < 6}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 text-sm font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white rounded-lg transition-colors"
              >
                <Smartphone className="w-4 h-4" />
                {authBusy
                  ? 'Connecting...'
                  : status?.authMode === 'unclaimed'
                  ? 'Save Passcode & Enter OTG Mode'
                  : 'Unlock OTG Watch, Record & Schedule'}
              </button>
            </form>
          </section>
        ) : (
          /* Authenticated OTG Control Surface: Watch + Record + Schedule */
          <div className="space-y-5">
            {/* Desktop / Tablet Segmented Nav + Connection Strip */}
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-3">
              <div className="hidden md:flex items-center gap-1 p-1 bg-[#12151b] border border-white/10 rounded-lg">
                {(
                  [
                    { id: 'watch', label: 'Watch Live' },
                    { id: 'record', label: 'Record & Disc' },
                    { id: 'schedule', label: 'Schedule Anywhere' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSubTab(item.id)}
                    className={`min-h-[38px] px-4 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      subTab === item.id
                        ? 'bg-red-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs font-mono text-slate-400 tabular-nums">
                <span className="text-white font-semibold">
                  {(jobState?.phase || 'idle').toUpperCase()}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {formatClock(jobState?.elapsedSeconds || 0)} /{' '}
                  {formatClock(jobState?.durationSeconds || 7200)}
                </span>
                <span aria-hidden="true">·</span>
                <span>Drive: {jobState?.drive || drive}</span>
                {!standalone && (
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    className="ml-2 px-2.5 py-1 text-xs font-sans text-slate-300 hover:text-white bg-[#181c24] border border-white/10 rounded transition-colors"
                  >
                    Lock Session
                  </button>
                )}
              </div>
            </div>

            {actionError && (
              <div className="bg-[#201215] border border-red-500/40 rounded-xl px-4 py-3 text-xs font-mono text-red-300">
                {actionError}
              </div>
            )}
            {actionNotice && (
              <div className="bg-[#111c17] border border-emerald-500/40 rounded-xl px-4 py-3 text-xs font-mono text-emerald-300">
                {actionNotice}
              </div>
            )}

            {/* TAB 1: WATCH LIVE (Video + Mandatory Audio + Roadtrip Data Saver) */}
            {subTab === 'watch' && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <section className="lg:col-span-8 bg-[#12151b] border border-white/10 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 border-b border-white/10 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Radio
                        className={`w-4 h-4 ${
                          watchingVideo || listeningAudio
                            ? 'text-emerald-400'
                            : 'text-slate-400'
                        }`}
                      />
                      <h3 className="font-[var(--font-display)] text-sm font-semibold text-white">
                        Live Home Capture Monitor
                      </h3>
                    </div>

                    <div className="flex items-center gap-1 bg-[#0b0d10] border border-white/10 rounded-lg p-1 overflow-x-auto">
                      {(
                        [
                          { id: 'audio-only', label: 'Audio Only' },
                          { id: 'eco', label: 'Roadtrip 4fps' },
                          { id: 'balanced', label: 'LTE 12fps' },
                          { id: 'hd', label: '5G / Wi-Fi' },
                        ] as const
                      ).map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setBandwidthMode(preset.id);
                            if (preset.id === 'audio-only' && !listeningAudio) {
                              setListeningAudio(true);
                              void startAudioStream();
                            }
                          }}
                          className={`min-h-[34px] px-2.5 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                            bandwidthMode === preset.id
                              ? 'bg-[#1f2430] text-white'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Live Viewport */}
                  <div className="aspect-video bg-black flex items-center justify-center relative">
                    {bandwidthMode === 'audio-only' ? (
                      <div className="p-6 text-center space-y-2">
                        <Volume2 className="w-10 h-10 text-emerald-400 mx-auto" />
                        <div className="text-sm font-semibold text-white">
                          Roadtrip Audio-Only Mode Active
                        </div>
                        <p className="text-xs text-slate-400 max-w-sm">
                          Video frames paused to save cellular data while streaming live audio and recorder status.
                        </p>
                      </div>
                    ) : previewObjectUrl ? (
                      <img
                        src={previewObjectUrl}
                        alt="Live DeckWrite Capture Feed"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="p-6 text-center space-y-2">
                        <div className="text-sm font-medium text-slate-300">
                          {watchingVideo
                            ? 'Connecting to live home capture feed...'
                            : 'Video feed paused'}
                        </div>
                        <p className="text-xs text-slate-500">
                          Tap Wake Capture Input if your home capture card was in standby.
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Mobile-Friendly Media Transport Strip */}
                  <div className="p-4 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={handleToggleAudio}
                        className={`min-h-[44px] inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                          listeningAudio
                            ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                            : 'bg-amber-600 hover:bg-amber-500 text-white'
                        }`}
                      >
                        {listeningAudio ? (
                          <>
                            <Volume2 className="w-4 h-4" />
                            Audio Live · Tap to Mute
                          </>
                        ) : (
                          <>
                            <VolumeX className="w-4 h-4" />
                            Listen to Live Audio
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => setWatchingVideo((v) => !v)}
                        className="min-h-[44px] px-3.5 py-2 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-slate-200 border border-white/10 rounded-lg transition-colors whitespace-nowrap"
                      >
                        {watchingVideo ? 'Pause Video' : 'Resume Video'}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleWakeHardwarePreview()}
                        className="min-h-[44px] px-3.5 py-2 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-slate-200 border border-white/10 rounded-lg transition-colors whitespace-nowrap"
                      >
                        Wake Capture Input
                      </button>
                    </div>

                    {streamError && (
                      <span className="text-xs font-mono text-amber-300">
                        {streamError}
                      </span>
                    )}
                  </div>
                </section>

                {/* Live Job Summary & Quick Actions Beside Player */}
                <aside className="lg:col-span-4 bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-4">
                  <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                    Home Deck Telemetry
                  </h3>

                  <div className="space-y-3 text-xs font-mono">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-sans">Phase</span>
                      <span className="text-white font-semibold uppercase">
                        {jobState?.phase || 'idle'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-sans">Clock</span>
                      <span className="text-white tabular-nums">
                        {formatClock(jobState?.elapsedSeconds || 0)} /{' '}
                        {formatClock(jobState?.durationSeconds || 7200)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-sans">Volume</span>
                      <span className="text-white truncate max-w-[180px]">
                        {jobState?.volumeLabel || volumeLabel}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-sans">Bitrate Spec</span>
                      <span className="text-emerald-300 tabular-nums">
                        {jobState?.videoBitrateKbps || 2500}k /{' '}
                        {jobState?.audioBitrateKbps || 96}k AC-3
                      </span>
                    </div>
                    {jobState?.phase === 'recording' && (
                      <div className="flex items-center justify-between">
                        <span className="text-slate-400 font-sans">Recorded</span>
                        <span className="text-white tabular-nums">
                          {((jobState.tempMpgBytes || 0) / (1024 * 1024)).toFixed(1)} MB
                        </span>
                      </div>
                    )}
                    {jobState?.phase === 'burning' &&
                      jobState.burnProgressPct !== null && (
                        <div className="flex items-center justify-between">
                          <span className="text-slate-400 font-sans">Burn Progress</span>
                          <span className="text-amber-300 tabular-nums">
                            {jobState.burnProgressPct.toFixed(1)}%
                          </span>
                        </div>
                      )}
                  </div>

                  <div className="pt-3 border-t border-white/10 space-y-2.5">
                    {!isBusy ? (
                      <button
                        type="button"
                        onClick={() => setSubTab('record')}
                        className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-red-600 hover:bg-red-500 text-white rounded-lg transition-colors"
                      >
                        <Play className="w-4 h-4 fill-current" />
                        Start Recording Now
                      </button>
                    ) : (
                      <div className="space-y-2">
                        {jobState?.phase === 'recording' && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handleStopEarly()}
                            className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white rounded-lg transition-colors"
                          >
                            <HardDrive className="w-4 h-4" />
                            Stop &amp; Author DVD Now
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleAbort()}
                          className="w-full min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-[#181c24] hover:bg-red-950/60 text-red-200 border border-red-500/30 rounded-lg transition-colors"
                        >
                          <Square className="w-4 h-4" />
                          Abort Active Job
                        </button>
                      </div>
                    )}
                  </div>
                </aside>
              </div>
            )}

            {/* TAB 2: RECORD & DISC CONTROL FROM ANYWHERE */}
            {subTab === 'record' && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <section className="lg:col-span-7 bg-[#12151b] border border-white/10 rounded-xl p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                      Remote Record &amp; Capture Configuration
                    </h3>
                    <span className="text-xs font-mono text-slate-400">
                      {isBusy ? 'RECORDING BUSY' : 'READY'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="otg-rec-drive"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Optical DVD-RW Writer
                      </label>
                      <div className="flex items-center gap-2">
                        <select
                          id="otg-rec-drive"
                          disabled={isBusy}
                          value={drive}
                          onChange={(e) => setDrive(e.target.value)}
                          className="flex-1 min-w-0 min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                        >
                          {(overview?.capabilities.opticalDrives.length || 0) === 0 ? (
                            <option value={drive}>{drive}</option>
                          ) : (
                            overview!.capabilities.opticalDrives.map((d) => (
                              <option key={d.device} value={d.device}>
                                {d.device} — {d.model}
                              </option>
                            ))
                          )}
                        </select>
                        <button
                          type="button"
                          disabled={isBusy || actionBusy}
                          onClick={() => void handleEjectDisc()}
                          title="Eject disc tray"
                          className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center bg-[#181c24] hover:bg-[#222834] disabled:opacity-40 text-slate-200 border border-white/10 rounded-lg transition-colors shrink-0"
                        >
                          <Upload className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="otg-rec-engine"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Capture Engine
                      </label>
                      <select
                        id="otg-rec-engine"
                        disabled={isBusy}
                        value={captureEngine}
                        onChange={(e) =>
                          setCaptureEngine(
                            e.target.value === 'linux-v4l2'
                              ? 'linux-v4l2'
                              : 'browser-stream'
                          )
                        }
                        className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      >
                        <option value="linux-v4l2">{directEngineLabel}</option>
                        <option value="browser-stream">Desktop Browser Capture</option>
                      </select>
                    </div>
                  </div>

                  {captureEngine === 'linux-v4l2' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor="otg-hw-video"
                          className="block text-xs font-medium text-slate-300 mb-1.5"
                        >
                          Video Capture Device
                        </label>
                        <select
                          id="otg-hw-video"
                          disabled={isBusy}
                          value={linuxVideo}
                          onChange={(e) => setLinuxVideo(e.target.value)}
                          className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                        >
                          {(overview?.capabilities.linuxVideoDevices.length || 0) === 0 ? (
                            <option value={linuxVideo || '/dev/video0'}>
                              {linuxVideo || '/dev/video0'}
                            </option>
                          ) : (
                            overview!.capabilities.linuxVideoDevices.map((v) => (
                              <option key={v.device} value={v.device}>
                                {v.name}
                              </option>
                            ))
                          )}
                        </select>
                      </div>

                      <div>
                        <label
                          htmlFor="otg-hw-audio"
                          className="block text-xs font-medium text-slate-300 mb-1.5"
                        >
                          Audio Capture Device
                        </label>
                        <select
                          id="otg-hw-audio"
                          disabled={isBusy}
                          value={linuxAudio}
                          onChange={(e) => setLinuxAudio(e.target.value)}
                          className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                        >
                          <option value="">No Audio / Silent</option>
                          {overview?.capabilities.linuxAudioDevices.map((a) => (
                            <option
                              key={`${a.backend}-${a.id}`}
                              value={`${a.backend}|${a.id}`}
                            >
                              {a.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor="otg-br-video"
                          className="block text-xs font-medium text-slate-300 mb-1.5"
                        >
                          Desktop Browser Video
                        </label>
                        <select
                          id="otg-br-video"
                          disabled={isBusy}
                          value={browserVideoId}
                          onChange={(e) => setBrowserVideoId(e.target.value)}
                          className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                        >
                          <option value="">Default Browser Video Device</option>
                          {overview?.browserDevices.videoDevices.map((v, i) => (
                            <option key={v.deviceId || i} value={v.deviceId}>
                              {v.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label
                          htmlFor="otg-br-audio"
                          className="block text-xs font-medium text-slate-300 mb-1.5"
                        >
                          Desktop Browser Audio
                        </label>
                        <select
                          id="otg-br-audio"
                          disabled={isBusy}
                          value={browserAudioId}
                          onChange={(e) => setBrowserAudioId(e.target.value)}
                          className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                        >
                          <option value="">Default Browser Audio Device</option>
                          {overview?.browserDevices.audioDevices.map((a, i) => (
                            <option key={a.deviceId || i} value={a.deviceId}>
                              {a.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label
                        htmlFor="otg-rec-label"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        DVD Volume Label
                      </label>
                      <input
                        id="otg-rec-label"
                        type="text"
                        maxLength={32}
                        disabled={isBusy}
                        value={volumeLabel}
                        onChange={(e) =>
                          setVolumeLabel(
                            e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
                          )
                        }
                        className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="otg-rec-std"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        TV Standard
                      </label>
                      <select
                        id="otg-rec-std"
                        disabled={isBusy}
                        value={tvStandard}
                        onChange={(e) =>
                          setTvStandard(e.target.value === 'pal' ? 'pal' : 'ntsc')
                        }
                        className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                      >
                        <option value="ntsc">NTSC (720x480)</option>
                        <option value="pal">PAL (720x576)</option>
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="otg-rec-qual"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Quality Target
                      </label>
                      <select
                        id="otg-rec-qual"
                        disabled={isBusy}
                        value={qualityMode}
                        onChange={(e) =>
                          setQualityMode(e.target.value as QualityMode)
                        }
                        className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                      >
                        <option value="adaptive-235">Adapt &lt;2.35G</option>
                        <option value="lock-235">Exact 2.35G</option>
                        <option value="fixed-2500">Fixed 2500k</option>
                      </select>
                    </div>
                  </div>

                  {/* Quick Duration Chips */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="otg-rec-dur"
                        className="text-xs font-medium text-slate-300"
                      >
                        Duration (minutes)
                      </label>
                      <div className="flex items-center gap-1.5">
                        {[30, 60, 120, 180].map((mins) => (
                          <button
                            key={mins}
                            type="button"
                            disabled={isBusy}
                            onClick={() => setDurationMinutes(mins)}
                            className={`min-h-[34px] px-2.5 text-xs font-mono rounded border transition-colors ${
                              durationMinutes === mins
                                ? 'bg-[#1f2430] border-white/30 text-white'
                                : 'bg-[#0b0d10] border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            {mins >= 60 ? `${mins / 60}h` : `${mins}m`}
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      id="otg-rec-dur"
                      type="number"
                      min={1}
                      max={600}
                      disabled={isBusy}
                      value={durationMinutes}
                      onChange={(e) =>
                        setDurationMinutes(
                          Math.max(1, Math.min(600, Number(e.target.value)))
                        )
                      }
                      className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white tabular-nums"
                    />
                  </div>

                  <div className="pt-2 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={isBusy || actionBusy}
                      onClick={() => void handleFormatDisc()}
                      className="min-h-[48px] inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold bg-[#181c24] hover:bg-[#222834] disabled:opacity-40 text-white border border-white/10 rounded-lg transition-colors whitespace-nowrap"
                    >
                      <Disc className="w-4 h-4" />
                      Format DVD-RW Now
                    </button>

                    {!isBusy ? (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() => void handleStartNow()}
                        className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 text-sm font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap"
                      >
                        <Play className="w-4 h-4 fill-current" />
                        Start Recording &amp; Burn Now
                      </button>
                    ) : (
                      <div className="flex-1 flex flex-wrap gap-2">
                        {jobState?.phase === 'recording' && (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={() => void handleStopEarly()}
                            className="flex-1 min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white rounded-lg transition-colors whitespace-nowrap"
                          >
                            <HardDrive className="w-4 h-4" />
                            Stop &amp; Author Now
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() => void handleAbort()}
                          className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-[#181c24] hover:bg-red-950/60 text-red-200 border border-red-500/30 rounded-lg transition-colors whitespace-nowrap"
                        >
                          <Square className="w-4 h-4" />
                          Abort
                        </button>
                      </div>
                    )}
                  </div>
                </section>

                {/* Recent Completed Burns */}
                <aside className="lg:col-span-5 bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-3">
                  <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                    Recent Disc Activity
                  </h3>
                  {(overview?.history.length || 0) === 0 ? (
                    <p className="text-xs text-slate-400">
                      No completed recordings yet in this session.
                    </p>
                  ) : (
                    <div className="divide-y divide-white/10">
                      {overview!.history.slice(0, 6).map((item) => (
                        <div key={item.jobId} className="py-2.5 space-y-0.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono font-semibold text-white truncate">
                              {item.volumeLabel}
                            </span>
                            <span className="font-mono text-slate-400 uppercase">
                              {item.status}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                            {new Date(item.finishedAt).toLocaleString()} ·{' '}
                            {Math.round(item.durationSeconds / 60)}m · {item.drive}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </aside>
              </div>
            )}

            {/* TAB 3: SCHEDULE RECORDING FROM ANYWHERE */}
            {subTab === 'schedule' && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <form
                  onSubmit={handleQueueSchedule}
                  className="lg:col-span-5 bg-[#12151b] border border-white/10 rounded-xl p-5 sm:p-6 space-y-4"
                >
                  <div className="flex items-center gap-2">
                    <CalendarClock className="w-5 h-5 text-red-400 shrink-0" />
                    <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                      Schedule Recording Remotely
                    </h3>
                  </div>

                  <div className="grid grid-cols-2 gap-1 bg-[#0b0d10] border border-white/10 rounded-lg p-1">
                    <button
                      type="button"
                      onClick={() => setScheduleTiming('delay')}
                      className={`min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        scheduleTiming === 'delay'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Quick Delay
                    </button>
                    <button
                      type="button"
                      onClick={() => setScheduleTiming('exact')}
                      className={`min-h-[38px] px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        scheduleTiming === 'exact'
                          ? 'bg-[#1f2430] text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Exact Date &amp; Time
                    </button>
                  </div>

                  {scheduleTiming === 'delay' ? (
                    <div className="space-y-2.5">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {[
                          { m: 15, label: '+15m Mall' },
                          { m: 30, label: '+30m Gym' },
                          { m: 60, label: '+1h Commute' },
                          { m: 180, label: '+3h Trip' },
                        ].map((preset) => (
                          <button
                            key={preset.m}
                            type="button"
                            onClick={() => setDelayMinutes(preset.m)}
                            className={`min-h-[40px] px-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                              delayMinutes === preset.m
                                ? 'bg-[#1f2430] border-white/30 text-white'
                                : 'bg-[#0b0d10] border-white/10 text-slate-400 hover:text-white'
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                      <div>
                        <label
                          htmlFor="otg-sched-delay"
                          className="block text-xs font-medium text-slate-300 mb-1"
                        >
                          Minutes Until Start
                        </label>
                        <input
                          id="otg-sched-delay"
                          type="number"
                          min={0}
                          max={10080}
                          value={delayMinutes}
                          onChange={(e) =>
                            setDelayMinutes(Math.max(0, Number(e.target.value)))
                          }
                          className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white tabular-nums"
                        />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label
                        htmlFor="otg-sched-exact"
                        className="block text-xs font-medium text-slate-300 mb-1.5"
                      >
                        Start Date &amp; Time
                      </label>
                      <input
                        id="otg-sched-exact"
                        type="datetime-local"
                        value={exactDatetime}
                        onChange={(e) => setExactDatetime(e.target.value)}
                        className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white"
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label
                        htmlFor="otg-sched-dur"
                        className="block text-xs font-medium text-slate-300 mb-1"
                      >
                        Length (min)
                      </label>
                      <input
                        id="otg-sched-dur"
                        type="number"
                        min={1}
                        max={600}
                        value={durationMinutes}
                        onChange={(e) =>
                          setDurationMinutes(
                            Math.max(1, Math.min(600, Number(e.target.value)))
                          )
                        }
                        className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-sm font-mono text-white tabular-nums"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="otg-sched-drive"
                        className="block text-xs font-medium text-slate-300 mb-1"
                      >
                        Drive
                      </label>
                      <input
                        id="otg-sched-drive"
                        type="text"
                        value={drive}
                        onChange={(e) => setDrive(e.target.value)}
                        className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="otg-sched-vol"
                      className="block text-xs font-medium text-slate-300 mb-1"
                    >
                      DVD Volume Label
                    </label>
                    <input
                      id="otg-sched-vol"
                      type="text"
                      maxLength={32}
                      value={volumeLabel}
                      onChange={(e) =>
                        setVolumeLabel(
                          e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_')
                        )
                      }
                      className="w-full min-h-[44px] bg-[#0b0d10] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={actionBusy}
                    className="w-full min-h-[48px] px-4 py-3 text-sm font-semibold bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white rounded-lg transition-colors"
                  >
                    {actionBusy ? 'Queueing...' : 'Queue Scheduled Recording'}
                  </button>
                </form>

                {/* Queue List */}
                <section className="lg:col-span-7 bg-[#12151b] border border-white/10 rounded-xl p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="font-[var(--font-display)] text-base font-semibold text-white">
                      Scheduled Queue ({schedules.filter((s) => s.status === 'pending').length} pending)
                    </h3>
                    <button
                      type="button"
                      onClick={() => void refreshOverview()}
                      className="min-h-[36px] px-3 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-slate-200 border border-white/10 rounded-lg transition-colors"
                    >
                      Sync Queue
                    </button>
                  </div>

                  {schedules.length === 0 ? (
                    <p className="text-xs text-slate-400 py-4">
                      No scheduled recordings queued. Use the timer form to schedule a recording before you get home.
                    </p>
                  ) : (
                    <div className="divide-y divide-white/10">
                      {schedules.map((item) => (
                        <div
                          key={item.id}
                          className="py-3.5 flex items-center justify-between gap-4"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="text-xs font-mono text-white">
                              <span className="font-semibold">
                                {item.payload.volumeLabel}
                              </span>
                              <span className="mx-2 text-slate-600">·</span>
                              <span
                                className={
                                  item.status === 'pending'
                                    ? 'text-amber-300 uppercase'
                                    : item.status === 'started'
                                    ? 'text-emerald-400 uppercase'
                                    : item.status === 'failed'
                                    ? 'text-red-400 uppercase'
                                    : 'text-slate-400 uppercase'
                                }
                              >
                                {item.status}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                              {new Date(item.scheduledAt).toLocaleString()} ·{' '}
                              {Math.round(item.payload.durationSeconds / 60)}m ·{' '}
                              {item.payload.drive}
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
                              className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#181c24] hover:bg-red-950/60 text-red-300 border border-red-500/30 rounded-lg transition-colors shrink-0"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Cancel
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Mobile Bottom Thumb Tab Bar (< 15% viewport height, only on standalone /otg when authenticated) */}
      {standalone && otgToken && (
        <nav
          aria-label="OTG Mobile Navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-[#0e1116]/95 backdrop-blur-md border-t border-white/10 grid grid-cols-3 items-center"
        >
          {(
            [
              { id: 'watch', label: 'Watch', icon: Radio },
              { id: 'record', label: 'Record', icon: Disc },
              { id: 'schedule', label: 'Schedule', icon: CalendarClock },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={`h-full min-h-[48px] flex flex-col items-center justify-center gap-1 transition-colors ${
                  active ? 'text-red-400' : 'text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[11px] font-medium tracking-tight">
                  {tab.label}
                </span>
              </button>
            );
          })}
        </nav>
      )}
    </div>
  );
};
