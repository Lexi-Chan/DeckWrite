import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Disc,
  Download,
  Package,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import type { SystemCapabilities } from '../types/recorder';

interface HardwareCheckViewProps {
  capabilities: SystemCapabilities | null;
  loading: boolean;
  onRefresh: () => void;
}

interface DebInfo {
  available: boolean;
  filename: string;
  sizeBytes: number;
  sha256: string | null;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'Unknown';
  const gb = bytes / (1024 * 1024 * 1024);
  return `${gb.toFixed(2)} GiB`;
}

export const HardwareCheckView: React.FC<HardwareCheckViewProps> = ({
  capabilities,
  loading,
  onRefresh,
}) => {
  const [copied, setCopied] = useState(false);
  const [debInfo, setDebInfo] = useState<DebInfo | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/package/deb/info')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) setDebInfo(data as DebInfo);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleCopyApt = async () => {
    if (!capabilities) return;
    try {
      await navigator.clipboard.writeText(capabilities.aptInstallCommand);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  if (loading && !capabilities) {
    return (
      <div className="bg-[#12151b] border border-white/10 rounded-xl p-6 text-sm text-slate-400">
        Inspecting Debian 13 hardware devices and DVD tooling...
      </div>
    );
  }

  if (!capabilities) {
    return (
      <div className="bg-[#12151b] border border-white/10 rounded-xl p-6 text-sm text-slate-400">
        Unable to load system diagnostics.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Installable Debian 13 .deb Package */}
      <section className="bg-[#12151b] border border-white/10 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-[var(--font-display)] text-lg font-semibold text-white inline-flex items-center gap-2">
              <Package className="w-5 h-5 text-slate-300" />
              Debian 13 Installable Package (.deb)
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Bundles the standalone server, web UI, systemd user unit, desktop launcher, and declares Debian 13 dependencies (<span className="font-mono text-slate-300">nodejs, ffmpeg, dvdauthor, dvd+rw-tools, genisoimage, eject, v4l-utils, alsa-utils</span>).
            </p>
            {debInfo?.available && (
              <p className="text-xs font-mono text-slate-400 mt-2 tabular-nums">
                {debInfo.filename} · {(debInfo.sizeBytes / 1024).toFixed(1)} KB · Install:{' '}
                <span className="text-emerald-300">
                  sudo apt install ./{debInfo.filename}
                </span>
              </p>
            )}
          </div>

          {debInfo?.available ? (
            <a
              href="/api/package/deb"
              download={debInfo.filename}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold bg-white text-slate-950 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              Download {debInfo.filename}
            </a>
          ) : (
            <span className="text-xs font-mono text-amber-300">
              Run npm run build:deb to build package
            </span>
          )}
        </div>
      </section>

      {/* Host Summary & Apt Command */}
      <section className="bg-[#12151b] border border-white/10 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="font-[var(--font-display)] text-lg font-semibold text-white">
              Debian 13 Toolchain &amp; Optical Hardware Check
            </h2>
            <p className="text-xs font-mono text-slate-400 mt-1">
              {capabilities.hostname} · {capabilities.platform} · Temp Disk Free:{' '}
              {formatBytes(capabilities.tempDirFreeBytes)}
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-[#1b2029] hover:bg-[#232936] text-white border border-white/10 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Re-Scan Hardware
          </button>
        </div>

        <div className="bg-[#0b0d10] border border-white/10 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-300 mb-1">
              {capabilities.allCoreInstalled
                ? 'All core DVD recording & authoring tools are installed'
                : 'Install missing Debian 13 packages before burning'}
            </div>
            <code className="text-xs font-mono text-emerald-300 break-all">
              {capabilities.aptInstallCommand}
            </code>
          </div>
          <button
            type="button"
            onClick={handleCopyApt}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#181c24] hover:bg-[#222834] text-slate-200 border border-white/10 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <Copy className="w-3.5 h-3.5" />
            {copied ? 'Copied' : 'Copy Command'}
          </button>
        </div>
      </section>

      {/* Binary Grid */}
      <section className="bg-[#12151b] border border-white/10 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-white/10">
          <h3 className="text-sm font-medium text-white">Required System Binaries</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-white/10 text-xs font-mono text-slate-400">
                <th className="py-2.5 px-5 font-medium">Binary</th>
                <th className="py-2.5 px-5 font-medium">Purpose</th>
                <th className="py-2.5 px-5 font-medium">Debian Package</th>
                <th className="py-2.5 px-5 font-medium">Status</th>
                <th className="py-2.5 px-5 font-medium">Path</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-sm">
              {capabilities.binaries.map((bin) => (
                <tr key={bin.name} className="hover:bg-white/[0.02]">
                  <td className="py-2.5 px-5 font-mono text-xs text-white">
                    {bin.name}
                  </td>
                  <td className="py-2.5 px-5 text-xs text-slate-300">
                    {bin.requiredFor}
                  </td>
                  <td className="py-2.5 px-5 font-mono text-xs text-slate-400">
                    {bin.packageHint}
                  </td>
                  <td className="py-2.5 px-5 text-xs">
                    {bin.installed ? (
                      <span className="inline-flex items-center gap-1.5 text-emerald-400 font-medium">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Installed
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-red-400 font-medium">
                        <XCircle className="w-3.5 h-3.5" />
                        Missing
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-5 font-mono text-xs text-slate-500">
                    {bin.path || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Optical Drives & Linux Capture Devices */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-[#12151b] border border-white/10 rounded-xl p-5">
          <h3 className="text-sm font-medium text-white mb-3">
            Optical DVD Writers (/dev/sr*)
          </h3>
          {capabilities.opticalDrives.length === 0 ? (
            <p className="text-xs text-slate-400">
              No /dev/sr* optical drives detected on this host. On your Debian 13 machine with a DVD writer connected, click Re-Scan Hardware.
            </p>
          ) : (
            <div className="space-y-3">
              {capabilities.opticalDrives.map((drive) => (
                <div
                  key={drive.device}
                  className="bg-[#0b0d10] border border-white/10 rounded-lg p-3.5"
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="inline-flex items-center gap-2 text-sm font-medium text-white">
                      <Disc className="w-4 h-4 text-slate-300" />
                      {drive.vendor} {drive.model}
                    </span>
                    <span className="text-xs font-mono text-slate-400">
                      {drive.device}
                    </span>
                  </div>
                  <p className="text-xs font-mono text-slate-300 mb-2">
                    {drive.mediaStatus} · Free: {formatBytes(drive.freeBytes)}
                  </p>
                  {drive.rawInfo && (
                    <pre className="text-[11px] font-mono text-slate-500 bg-black/40 p-2.5 rounded max-h-40 overflow-auto whitespace-pre-wrap">
                      {drive.rawInfo}
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="bg-[#12151b] border border-white/10 rounded-xl p-5">
          <h3 className="text-sm font-medium text-white mb-3">
            Direct Linux V4L2 &amp; Audio Sources
          </h3>
          <div className="space-y-4">
            <div>
              <div className="text-xs font-medium text-slate-400 mb-1.5">
                Video4Linux2 Devices (/dev/video*)
              </div>
              {capabilities.linuxVideoDevices.length === 0 ? (
                <p className="text-xs font-mono text-slate-500">
                  None found in /sys/class/video4linux
                </p>
              ) : (
                <ul className="space-y-1">
                  {capabilities.linuxVideoDevices.map((v) => (
                    <li
                      key={v.device}
                      className="text-xs font-mono text-slate-200 bg-[#0b0d10] border border-white/8 rounded px-3 py-1.5"
                    >
                      {v.name}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <div className="text-xs font-medium text-slate-400 mb-1.5">
                PipeWire / PulseAudio &amp; ALSA Capture Inputs
              </div>
              {capabilities.linuxAudioDevices.length === 0 ? (
                <p className="text-xs font-mono text-slate-500">
                  No ALSA/PulseAudio capture devices returned
                </p>
              ) : (
                <ul className="space-y-1 max-h-44 overflow-auto">
                  {capabilities.linuxAudioDevices.map((a) => (
                    <li
                      key={`${a.backend}-${a.id}`}
                      className="text-xs font-mono text-slate-200 bg-[#0b0d10] border border-white/8 rounded px-3 py-1.5 truncate"
                    >
                      {a.label}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
