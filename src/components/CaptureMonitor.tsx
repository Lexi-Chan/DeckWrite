import React, { useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  MonitorPlay,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AspectRatioMode,
  CaptureEngineMode,
  JobPhase,
} from '../types/recorder';

interface CaptureMonitorProps {
  captureEngine: CaptureEngineMode;
  aspectRatio: AspectRatioMode;
  onAspectRatioChange: (ratio: AspectRatioMode) => void;
  previewActive: boolean;
  onStartPreview: () => void;
  onStopPreview: () => void;
  mediaStream: MediaStream | null;
  v4l2StreamUrl: string | null;
  previewError: string | null;
  jobPhase: JobPhase;
  elapsedSeconds: number;
  durationSeconds: number;
  selectedVideoLabel: string;
  selectedAudioLabel: string;
  audioCtxRef?: React.MutableRefObject<AudioContext | null>;
  remotePreviewRequested?: boolean;
  onRemotePreviewFrame?: (jpegBytes: ArrayBuffer) => void;
  remoteAudioRequested?: boolean;
  onRemoteAudioFrame?: (pcmBytes: ArrayBuffer) => void;
}

function formatTimecode(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(
    2,
    '0'
  )}:${String(secs).padStart(2, '0')}`;
}

export const CaptureMonitor: React.FC<CaptureMonitorProps> = ({
  captureEngine,
  aspectRatio,
  onAspectRatioChange,
  previewActive,
  onStartPreview,
  onStopPreview,
  mediaStream,
  v4l2StreamUrl,
  previewError,
  jobPhase,
  elapsedSeconds,
  durationSeconds,
  selectedVideoLabel,
  selectedAudioLabel,
  audioCtxRef: externalAudioCtxRef,
  remotePreviewRequested = false,
  onRemotePreviewFrame,
  remoteAudioRequested = false,
  onRemoteAudioFrame,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const vuCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const localAudioCtxRef = useRef<AudioContext | null>(null);
  const audioCtxRef = externalAudioCtxRef ?? localAudioCtxRef;
  const gainNodeRef = useRef<GainNode | null>(null);
  const remoteAudioRequestedRef = useRef(remoteAudioRequested);
  const onRemoteAudioFrameRef = useRef(onRemoteAudioFrame);
  remoteAudioRequestedRef.current = remoteAudioRequested;
  onRemoteAudioFrameRef.current = onRemoteAudioFrame;

  const [audioMuted, setAudioMuted] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const [audioSuspended, setAudioSuspended] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number } | null>(
    null
  );

  // Attach MediaStream or V4L2 HTTP stream to <video>
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return;

    if (captureEngine === 'browser-stream') {
      if (mediaStream) {
        videoEl.src = '';
        videoEl.srcObject = mediaStream;
        // Mute <video> directly when Web Audio GainNode handles speaker monitoring without double audio
        videoEl.muted = Boolean(audioCtxRef.current);
        void videoEl.play().catch(() => {
          // Autoplay handled by user gesture on connect
        });
      } else {
        videoEl.srcObject = null;
        setVideoDims(null);
      }
    } else {
      videoEl.srcObject = null;
      if (previewActive && v4l2StreamUrl) {
        videoEl.src = v4l2StreamUrl;
        videoEl.muted = audioMuted;
        videoEl.volume = volume;
        void videoEl.play().catch(() => {
          // Unmute or play on user gesture
        });
      } else {
        videoEl.removeAttribute('src');
        videoEl.load();
        setVideoDims(null);
      }
    }
  }, [audioCtxRef, captureEngine, mediaStream, previewActive, v4l2StreamUrl]);

  // Sync V4L2 direct <video> audio volume/mute
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl || captureEngine !== 'linux-v4l2') return;
    videoEl.muted = audioMuted;
    videoEl.volume = volume;
    if (!audioMuted && previewActive) {
      void videoEl.play().catch(() => {});
    }
  }, [captureEngine, audioMuted, volume, previewActive]);

  // Web Audio API stereo monitor + real sample-driven VU meters for browser-stream
  useEffect(() => {
    if (captureEngine !== 'browser-stream' || !mediaStream) {
      setAudioSuspended(false);
      return;
    }

    const audioTracks = mediaStream.getAudioTracks();
    if (audioTracks.length === 0) {
      setAudioSuspended(false);
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) {
      if (videoRef.current) {
        videoRef.current.muted = audioMuted;
        videoRef.current.volume = volume;
      }
      return;
    }

    let ctx = audioCtxRef.current;
    if (!ctx || ctx.state === 'closed') {
      ctx = new AudioCtx();
      audioCtxRef.current = ctx;
    }
    if (videoRef.current) {
      videoRef.current.muted = true;
    }

    const syncCtxState = () => {
      setAudioSuspended(ctx?.state === 'suspended');
    };
    syncCtxState();
    ctx.addEventListener('statechange', syncCtxState);

    const source = ctx.createMediaStreamSource(mediaStream);
    const splitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    const analyserR = ctx.createAnalyser();
    analyserL.fftSize = 512;
    analyserR.fftSize = 512;

    const gainNode = ctx.createGain();
    gainNode.gain.value = audioMuted ? 0 : volume;
    gainNodeRef.current = gainNode;

    // PCM tap for remote mobile preview listeners (mixes stereo -> mono 22050Hz s16le)
    const numChannels = Math.min(
      2,
      Math.max(1, audioTracks[0].getSettings().channelCount || 2)
    );
    const processor = ctx.createScriptProcessor(2048, numChannels, 1);
    const silentSink = ctx.createGain();
    silentSink.gain.value = 0;
    const targetRate = 22050;
    const srcRate = ctx.sampleRate || 48000;
    processor.onaudioprocess = (ev) => {
      if (!remoteAudioRequestedRef.current || !onRemoteAudioFrameRef.current) {
        return;
      }
      const chCount = ev.inputBuffer.numberOfChannels;
      const in0 = ev.inputBuffer.getChannelData(0);
      const in1 = chCount > 1 ? ev.inputBuffer.getChannelData(1) : null;
      const ratio = srcRate / targetRate;
      const outLen = Math.max(1, Math.floor(in0.length / ratio));
      const pcm = new Int16Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const srcIdx = Math.min(in0.length - 1, Math.floor(i * ratio));
        const raw = in1 ? (in0[srcIdx] + in1[srcIdx]) * 0.5 : in0[srcIdx];
        const sample = Math.max(-1, Math.min(1, raw));
        pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
      }
      onRemoteAudioFrameRef.current(pcm.buffer);
    };

    source.connect(splitter);
    splitter.connect(analyserL, 0);
    splitter.connect(analyserR, audioTracks[0].getSettings().channelCount === 1 ? 0 : 1);
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    source.connect(processor);
    processor.connect(silentSink);
    silentSink.connect(ctx.destination);

    if (ctx.state === 'suspended') {
      void ctx.resume().then(syncCtxState).catch(() => {});
    }

    const onUserGesture = () => {
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().then(syncCtxState).catch(() => {});
      }
    };
    document.addEventListener('pointerdown', onUserGesture, { passive: true });
    document.addEventListener('keydown', onUserGesture, { passive: true });

    const bufL = new Float32Array(analyserL.fftSize);
    const bufR = new Float32Array(analyserR.fftSize);
    let rafId = 0;

    const drawVu = () => {
      const canvas = vuCanvasRef.current;
      if (canvas) {
        const c2d = canvas.getContext('2d');
        if (c2d) {
          analyserL.getFloatTimeDomainData(bufL);
          analyserR.getFloatTimeDomainData(bufR);

          const calcRms = (arr: Float32Array) => {
            let sum = 0;
            for (let i = 0; i < arr.length; i++) {
              sum += arr[i] * arr[i];
            }
            return Math.sqrt(sum / arr.length);
          };

          const rmsL = calcRms(bufL);
          const rmsR = calcRms(bufR);
          const dbL = rmsL > 0 ? Math.max(-60, 20 * Math.log10(rmsL)) : -60;
          const dbR = rmsR > 0 ? Math.max(-60, 20 * Math.log10(rmsR)) : -60;
          const normL = Math.max(0, Math.min(1, (dbL + 60) / 60));
          const normR = Math.max(0, Math.min(1, (dbR + 60) / 60));

          const w = canvas.width;
          const h = canvas.height;
          c2d.clearRect(0, 0, w, h);

          c2d.fillStyle = '#181c24';
          c2d.fillRect(0, 2, w, 6);
          c2d.fillRect(0, 12, w, 6);

          const drawBar = (y: number, level: number) => {
            const fillW = Math.round(w * level);
            const grad = c2d.createLinearGradient(0, 0, w, 0);
            grad.addColorStop(0, '#16a34a');
            grad.addColorStop(0.72, '#d97706');
            grad.addColorStop(0.92, '#dc2626');
            c2d.fillStyle = grad;
            c2d.fillRect(0, y, fillW, 6);
          };

          drawBar(2, normL);
          drawBar(12, normR);
        }
      }
      rafId = requestAnimationFrame(drawVu);
    };

    rafId = requestAnimationFrame(drawVu);

    return () => {
      cancelAnimationFrame(rafId);
      ctx?.removeEventListener('statechange', syncCtxState);
      document.removeEventListener('pointerdown', onUserGesture);
      document.removeEventListener('keydown', onUserGesture);
      processor.onaudioprocess = null;
      try {
        source.disconnect();
        splitter.disconnect();
        analyserL.disconnect();
        analyserR.disconnect();
        gainNode.disconnect();
        processor.disconnect();
        silentSink.disconnect();
      } catch {
        // ignore
      }
      gainNodeRef.current = null;
    };
  }, [audioCtxRef, captureEngine, mediaStream]);

  // Live gain adjustment without recreating AudioContext
  useEffect(() => {
    if (gainNodeRef.current && audioCtxRef.current) {
      gainNodeRef.current.gain.setTargetAtTime(
        audioMuted ? 0 : volume,
        audioCtxRef.current.currentTime,
        0.02
      );
      if (!audioMuted && audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
    }
  }, [audioCtxRef, audioMuted, volume]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      await containerRef.current.requestFullscreen();
    }
  };

  // Push lightweight 480x270 JPEG preview frames at 30 fps to server while mobile remote viewers are watching
  useEffect(() => {
    if (!remotePreviewRequested || !previewActive || !onRemotePreviewFrame) {
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 270;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const targetIntervalMs = 1000 / 30;
    let stopped = false;
    let inFlight = false;
    let lastPushAt = 0;
    let rafId = 0;
    let fallbackTimer: number | null = null;

    const captureOneFrame = () => {
      if (stopped || inFlight) return;
      const now = performance.now();
      if (now - lastPushAt < targetIntervalMs - 2) return;

      const videoEl = videoRef.current;
      if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth) return;

      inFlight = true;
      lastPushAt = now;
      try {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            if (!blob || stopped) {
              inFlight = false;
              return;
            }
            blob
              .arrayBuffer()
              .then((buf) => {
                if (!stopped) onRemotePreviewFrame(buf);
              })
              .catch(() => {})
              .finally(() => {
                inFlight = false;
              });
          },
          'image/jpeg',
          0.58
        );
      } catch {
        inFlight = false;
      }
    };

    const tick = () => {
      if (stopped) return;
      captureOneFrame();
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    // Secondary timer keeps pacing ticking even if rAF is coalesced
    fallbackTimer = window.setInterval(captureOneFrame, 33);

    return () => {
      stopped = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (fallbackTimer !== null) window.clearInterval(fallbackTimer);
    };
  }, [onRemotePreviewFrame, previewActive, remotePreviewRequested]);

  const isRecording = jobPhase === 'recording';

  return (
    <section
      ref={containerRef}
      className="bg-[#12151b] border border-white/10 rounded-xl overflow-hidden flex flex-col"
    >
      {/* Monitor Header Bar */}
      <div className="flex items-center justify-between gap-4 px-4 py-3 border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-medium text-white whitespace-nowrap shrink-0">
            Live Capture Monitor
          </span>
          <span className="text-xs font-mono text-slate-400 truncate">
            {previewActive
              ? `${selectedVideoLabel} · ${selectedAudioLabel}`
              : 'Capture standby · Connect video and audio devices to watch live feed'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isRecording && (
            <span className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-red-400 tabular-nums mr-2">
              <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
              REC {formatTimecode(elapsedSeconds)} / {formatTimecode(durationSeconds)}
            </span>
          )}

          <div className="flex items-center bg-[#0b0d10] border border-white/10 rounded-md p-0.5">
            <button
              type="button"
              onClick={() => onAspectRatioChange('16:9')}
              className={`px-2.5 py-1 text-xs font-mono rounded transition-colors whitespace-nowrap shrink-0 ${
                aspectRatio === '16:9'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              16:9
            </button>
            <button
              type="button"
              onClick={() => onAspectRatioChange('4:3')}
              className={`px-2.5 py-1 text-xs font-mono rounded transition-colors whitespace-nowrap shrink-0 ${
                aspectRatio === '4:3'
                  ? 'bg-[#1f2430] text-white'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              4:3
            </button>
          </div>

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            className="p-2 text-slate-300 hover:text-white hover:bg-white/5 rounded-md transition-colors"
          >
            {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Video Viewport */}
      <div className="relative bg-black flex items-center justify-center w-full aspect-video max-h-[560px]">
        <video
          ref={videoRef}
          playsInline
          autoPlay
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) {
              setVideoDims({ w: v.videoWidth, h: v.videoHeight });
            }
          }}
          className={`w-full h-full ${
            aspectRatio === '4:3' ? 'object-contain max-w-[75%]' : 'object-contain'
          } ${previewActive ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
        />

        {!previewActive && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[#090b0e]">
            <MonitorPlay className="w-10 h-10 text-slate-500 mb-3" />
            <h2 className="font-[var(--font-display)] text-lg font-semibold text-white mb-1">
              Capture Card Preview Idle
            </h2>
            <p className="text-sm text-slate-400 max-w-md mb-5">
              Connect your FiOS box, HDMI/composite capture card, and audio input to watch and listen continuously before, during, and after disc recording.
            </p>
            {previewError && (
              <p className="text-xs font-mono text-red-400 mb-4 max-w-lg">
                {previewError}
              </p>
            )}
            <button
              type="button"
              onClick={onStartPreview}
              className="px-4 py-2 text-sm font-medium bg-white text-slate-950 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              Start Live Video &amp; Audio Preview
            </button>
          </div>
        )}
      </div>

      {/* Monitor Audio & Signal Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 border-t border-white/10 bg-[#0e1116]">
        <div className="flex items-center gap-4 min-w-0">
          <button
            type="button"
            onClick={() => {
              const ctx = audioCtxRef.current;
              if (ctx && ctx.state === 'suspended') {
                void ctx.resume().then(() => setAudioSuspended(false)).catch(() => {});
                if (audioMuted) setAudioMuted(false);
                return;
              }
              if (videoRef.current && captureEngine === 'linux-v4l2') {
                void videoRef.current.play().catch(() => {});
              }
              setAudioMuted((m) => !m);
            }}
            disabled={!previewActive}
            className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium bg-[#181c24] hover:bg-[#222834] disabled:opacity-40 text-slate-200 border border-white/10 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            {audioMuted ? (
              <VolumeX className="w-3.5 h-3.5 text-red-400" />
            ) : (
              <Volume2
                className={`w-3.5 h-3.5 ${
                  audioSuspended ? 'text-amber-400' : 'text-emerald-400'
                }`}
              />
            )}
            {audioSuspended && !audioMuted
              ? 'Click to Enable Audio'
              : audioMuted
              ? 'Monitor Muted'
              : 'Monitor Audio On'}
          </button>

          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-slate-400">Vol</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={audioMuted ? 0 : volume}
              disabled={!previewActive}
              onChange={(e) => {
                const val = Number(e.target.value);
                setVolume(val);
                if (val > 0 && audioMuted) setAudioMuted(false);
              }}
              aria-label="Monitor audio volume"
              className="w-24 accent-emerald-500 cursor-pointer"
            />
          </div>

          <div className="hidden sm:flex items-center gap-2">
            <span className="text-[11px] font-mono text-slate-500">L/R</span>
            <canvas
              ref={vuCanvasRef}
              width={136}
              height={20}
              className="block rounded bg-[#0b0d10] border border-white/5"
            />
          </div>
        </div>

        <div className="flex items-center gap-4">
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            {videoDims ? `${videoDims.w}×${videoDims.h}` : 'No signal'} · MPEG-2 2500 kbps · AC-3 96 kbps
          </span>

          {previewActive && (
            <button
              type="button"
              onClick={onStopPreview}
              disabled={isRecording}
              title={
                isRecording
                  ? 'Preview stays active while recording'
                  : 'Disconnect capture preview'
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white bg-[#181c24] hover:bg-[#222834] disabled:opacity-40 border border-white/10 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Square className="w-3 h-3" />
              Stop Preview
            </button>
          )}
        </div>
      </div>
    </section>
  );
};
