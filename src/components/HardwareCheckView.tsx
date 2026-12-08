import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Disc,
  Download,
  Laptop,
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

interface PackageArtifactInfo {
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

function formatPackageSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export const HardwareCheckView: React.FC<HardwareCheckViewProps> = ({
  capabilities,
  loading,
  onRefresh,
}) => {
  const [copied, setCopied] = useState(false);
  const [debInfo, setDebInfo] = useState<PackageArtifactInfo | null>(null);
  const [winInfo, setWinInfo] = useState<PackageArtifactInfo | null>(null);
  const [macInfo, setMacInfo] = useState<PackageArtifactInfo | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch('/api/package/deb/info')
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch('/api/package/windows/info')
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch('/api/package/macos/info')
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]).then(([deb, win, mac]) => {
      if (!active) return;
      if (deb) setDebInfo(deb as PackageArtifactInfo);
      if (win) setWinInfo(win as PackageArtifactInfo);
      if (mac) setMacInfo(mac as PackageArtifactInfo);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleCopyInstallCmd = async () => {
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
        Inspecting hardware devices and DVD burning toolchain...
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

  const hostOs = capabilities.hostOs ?? 'linux';
  const osLabel =
    hostOs === 'win32'
      ? 'Windows'
      : hostOs === 'darwin'
      ? 'macOS'
      : 'Debian 13 / Linux';

  const captureSectionTitle =
    hostOs === 'win32'
      ? 'Windows DirectShow Video & Audio Sources'
      : hostOs === 'darwin'
      ? 'macOS AVFoundation Video & Audio Sources'
      : 'Direct Linux V4L2 & Audio Sources';

  const opticalSectionTitle =
    hostOs === 'win32'
      ? 'Optical DVD Writers (Drive Letters)'
      : hostOs === 'darwin'
      ? 'Optical DVD Writers (drutil / DiskArbitration)'
      : 'Optical DVD Writers (/dev/sr*)';

  return (
    <div className="space-y-6">
      {/* Cross-Platform Installable Packages */}
      <section className="bg-[#12151b] border border-white/10 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-[var(--font-display)] text-lg font-semibold text-white inline-flex items-center gap-2">
              <Package className="w-5 h-5 text-slate-300" />
              Cross-Platform Installers &amp; Packages
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              Download prebuilt DeckWrite packages for Debian/Linux, Windows 10/11, or macOS (Apple Silicon &amp; Intel).
            </p>
          </div>
          <span className="text-xs font-mono text-slate-400">
            Host OS: <span className="text-white">{osLabel}</span>
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Debian .deb */}
          <div className="bg-[#0b0d10] border border-white/10 rounded-lg p-4 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-white inline-flex items-center gap-1.5">
                  <Laptop className="w-4 h-4 text-slate-300" />
                  Linux / Debian (.deb)
                </span>
                {hostOs === 'linux' && (
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/30">
                    THIS OS
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-1.5">
                Installs <span className="font-mono text-slate-300">/opt/deckwrite</span>, systemd user service, and pulls <span className="font-mono text-slate-300">ffmpeg, dvdauthor, dvd+rw-tools</span>.
              </p>
              {debInfo?.available && (
                <p className="text-[11px] font-mono text-slate-400 mt-2">
                  {debInfo.filename} · {formatPackageSize(debInfo.sizeBytes)}
                </p>
              )}
            </div>
            {debInfo?.available ? (
              <a
                href="/api/package/deb"
                download={debInfo.filename}
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold bg-white text-slate-950 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download .deb
              </a>
            ) : (
              <span className="text-[11px] font-mono text-amber-300">
                Run npm run build:deb
              </span>
            )}
          </div>

          {/* Windows x64 ZIP */}
          <div className="bg-[#0b0d10] border border-white/10 rounded-lg p-4 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-white inline-flex items-center gap-1.5">
                  <Laptop className="w-4 h-4 text-slate-300" />
                  Windows x64 (.zip)
                </span>
                {hostOs === 'win32' && (
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/30">
                    THIS OS
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-1.5">
                Includes <span className="font-mono text-slate-300">DeckWrite.bat</span>, PowerShell installer, DirectShow capture, and built-in <span className="font-mono text-slate-300">IMAPI2</span> DVD-RW formatting &amp; burning.
              </p>
              {winInfo?.available && (
                <p className="text-[11px] font-mono text-slate-400 mt-2">
                  {winInfo.filename} · {formatPackageSize(winInfo.sizeBytes)}
                </p>
              )}
            </div>
            {winInfo?.available ? (
              <a
                href="/api/package/windows"
                download={winInfo.filename}
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold bg-white text-slate-950 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download Windows ZIP
              </a>
            ) : (
              <span className="text-[11px] font-mono text-amber-300">
                Run npm run build:windows
              </span>
            )}
          </div>

          {/* macOS .app bundle */}
          <div className="bg-[#0b0d10] border border-white/10 rounded-lg p-4 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-white inline-flex items-center gap-1.5">
                  <Laptop className="w-4 h-4 text-slate-300" />
                  macOS Universal (.app)
                </span>
                {hostOs === 'darwin' && (
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-500/30">
                    THIS OS
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-1.5">
                Bundles <span className="font-mono text-slate-300">DeckWrite.app</span>, <span className="font-mono text-slate-300">install-macos.sh</span>, AVFoundation capture, and native <span className="font-mono text-slate-300">drutil / hdiutil</span> burning.
              </p>
              {macInfo?.available && (
                <p className="text-[11px] font-mono text-slate-400 mt-2">
                  {macInfo.filename} · {formatPackageSize(macInfo.sizeBytes)}
                </p>
              )}
            </div>
            {macInfo?.available ? (
              <a
                href="/api/package/macos"
                download={macInfo.filename}
                className="inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold bg-white text-slate-950 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download macOS Bundle
              </a>
            ) : (
              <span className="text-[11px] font-mono text-amber-300">
                Run npm run build:macos
              </span>
            )}
          </div>
        </div>
      </section>

      {/* Host Summary & Install Command */}
      <section className="bg-[#12151b] border border-white/10 rounded-xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="font-[var(--font-display)] text-lg font-semibold text-white">
              {osLabel} Toolchain &amp; Optical Hardware Check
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
                ? `All core ${osLabel} DVD recording & authoring tools are installed`
                : `Install missing ${osLabel} packages before burning`}
            </div>
            <code className="text-xs font-mono text-emerald-300 break-all">
              {capabilities.aptInstallCommand}
            </code>
          </div>
          <button
            type="button"
            onClick={handleCopyInstallCmd}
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
                <th className="py-2.5 px-5 font-medium">Package / Source</th>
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

      {/* Optical Drives & Capture Devices */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-[#12151b] border border-white/10 rounded-xl p-5">
          <h3 className="text-sm font-medium text-white mb-3">
            {opticalSectionTitle}
          </h3>
          {capabilities.opticalDrives.length === 0 ? (
            <p className="text-xs text-slate-400">
              No optical DVD writers detected on this host. Connect a DVD-RW drive and click Re-Scan Hardware.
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
            {captureSectionTitle}
          </h3>
          <div className="space-y-4">
            <div>
              <div className="text-xs font-medium text-slate-400 mb-1.5">
                {hostOs === 'win32'
                  ? 'DirectShow Video Devices'
                  : hostOs === 'darwin'
                  ? 'AVFoundation Video Devices'
                  : 'Video4Linux2 Devices (/dev/video*)'}
              </div>
              {capabilities.linuxVideoDevices.length === 0 ? (
                <p className="text-xs font-mono text-slate-500">
                  No direct video capture devices detected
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
                {hostOs === 'win32'
                  ? 'DirectShow Audio Capture Inputs'
                  : hostOs === 'darwin'
                  ? 'AVFoundation Audio Capture Inputs'
                  : 'PipeWire / PulseAudio & ALSA Capture Inputs'}
              </div>
              {capabilities.linuxAudioDevices.length === 0 ? (
                <p className="text-xs font-mono text-slate-500">
                  No audio capture inputs returned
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
