import { ChildProcess, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  ActiveJobState,
  AspectRatioMode,
  BinaryCheck,
  BrowserDeviceInventory,
  CaptureEngineMode,
  CompletedJobRecord,
  CpuProfile,
  FormatMode,
  JobLogEntry,
  JobPhase,
  LinuxAudioDevice,
  LinuxVideoDevice,
  OpticalDriveInfo,
  QualityMode,
  ScheduledRecording,
  StartJobPayload,
  SystemCapabilities,
  TvStandard,
} from '../src/types/recorder';
import {
  formatVideoKbps,
  planDiscBitrates,
  TARGET_DISC_BYTES,
} from '../src/lib/bitratePlanner';

const execFileAsync = promisify(execFile);

const LINUX_OPTICAL_RE = /^\/dev\/sr[0-9]{1,2}$/;
const MACOS_OPTICAL_RE = /^(\/dev\/disk[0-9]{1,2}|drutil:[0-9]{1,2})$/;
const WIN_OPTICAL_RE = /^[A-Z]:$/i;

const LINUX_VIDEO_RE = /^\/dev\/video[0-9]{1,2}$/;
const MACOS_VIDEO_RE = /^[0-9]{1,2}$/;
const WIN_DSHOW_NAME_RE = /^[a-zA-Z0-9 _().:\-\[\]\/,&+#]{1,128}$/;

const LINUX_AUDIO_ID_RE = /^[a-zA-Z0-9_.:@\/,-]{1,128}$/;
const VOLUME_LABEL_RE = /^[A-Z0-9_]{1,32}$/;

export function getHostOs(): 'linux' | 'darwin' | 'win32' | 'other' {
  const p = os.platform();
  if (p === 'linux' || p === 'darwin' || p === 'win32') return p;
  return 'other';
}

const LINUX_BINARIES: Array<{
  name: string;
  requiredFor: string;
  packageHint: string;
}> = [
  {
    name: 'ffmpeg',
    requiredFor: 'Real-time adaptive MPEG-2 / AC-3 encoding (min 0500k / 64k)',
    packageHint: 'ffmpeg',
  },
  {
    name: 'dvdauthor',
    requiredFor: 'VIDEO_TS / IFO / VOB authoring for ordinary DVD players',
    packageHint: 'dvdauthor',
  },
  {
    name: 'dvd+rw-format',
    requiredFor: 'Pre-recording DVD-RW / DVD+RW formatting & blanking',
    packageHint: 'dvd+rw-tools',
  },
  {
    name: 'growisofs',
    requiredFor: 'Finalized DVD-Video disc burning (-dvd-compat)',
    packageHint: 'dvd+rw-tools',
  },
  {
    name: 'dvd+rw-mediainfo',
    requiredFor: 'Optical disc media detection & capacity inspection',
    packageHint: 'dvd+rw-tools',
  },
  {
    name: 'genisoimage',
    requiredFor: 'ISO9660 / UDF DVD-Video filesystem generation',
    packageHint: 'genisoimage',
  },
  {
    name: 'eject',
    requiredFor: 'Optical drive tray control',
    packageHint: 'eject',
  },
  {
    name: 'v4l2-ctl',
    requiredFor: 'Direct Linux V4L2 capture card enumeration',
    packageHint: 'v4l-utils',
  },
  {
    name: 'arecord',
    requiredFor: 'ALSA hardware audio capture device listing',
    packageHint: 'alsa-utils',
  },
  {
    name: 'pactl',
    requiredFor: 'PipeWire / PulseAudio capture source listing',
    packageHint: 'pulseaudio-utils',
  },
];

const MACOS_BINARIES: Array<{
  name: string;
  requiredFor: string;
  packageHint: string;
}> = [
  {
    name: 'ffmpeg',
    requiredFor: 'Real-time adaptive MPEG-2 / AC-3 encoding & AVFoundation capture',
    packageHint: 'ffmpeg',
  },
  {
    name: 'dvdauthor',
    requiredFor: 'VIDEO_TS / IFO / VOB authoring for ordinary DVD players',
    packageHint: 'dvdauthor',
  },
  {
    name: 'hdiutil',
    requiredFor: 'Built-in macOS UDF ISO creation & DVD-Video burning',
    packageHint: 'macOS built-in',
  },
  {
    name: 'drutil',
    requiredFor: 'Built-in macOS optical drive detection, RW erase & eject',
    packageHint: 'macOS built-in',
  },
  {
    name: 'mkisofs',
    requiredFor: 'Optional DVD-Video UDF/ISO9660 mastering (cdrtools)',
    packageHint: 'cdrtools',
  },
];

const WINDOWS_BINARIES: Array<{
  name: string;
  requiredFor: string;
  packageHint: string;
}> = [
  {
    name: 'ffmpeg',
    requiredFor: 'Real-time adaptive MPEG-2 / AC-3 encoding & DirectShow capture',
    packageHint: 'Gyan.FFmpeg (winget/choco)',
  },
  {
    name: 'dvdauthor',
    requiredFor: 'VIDEO_TS / IFO / VOB authoring for ordinary DVD players',
    packageHint: 'dvdauthor (choco/portable)',
  },
  {
    name: 'powershell',
    requiredFor: 'Built-in Windows IMAPI2 DVD-RW formatting, burning & tray eject',
    packageHint: 'Windows built-in',
  },
  {
    name: 'growisofs',
    requiredFor: 'Optional dvd+rw-tools direct burner (IMAPI2 used if absent)',
    packageHint: 'dvd+rw-tools (optional)',
  },
];

function sanitizeVolumeLabel(raw: string): string {
  const cleaned = raw
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 32);
  return cleaned && VOLUME_LABEL_RE.test(cleaned) ? cleaned : 'DECKWRITE_DVD';
}

export function validateOpticalDevice(device: string): string {
  const trimmed = device.trim();
  const hostOs = getHostOs();
  if (hostOs === 'win32') {
    const normalized = trimmed.replace(/[\\/]+$/, '').toUpperCase();
    if (!WIN_OPTICAL_RE.test(normalized)) {
      throw new Error('Invalid Windows optical drive letter. Expected e.g. D: or E:.');
    }
    return normalized;
  }
  if (hostOs === 'darwin') {
    if (!MACOS_OPTICAL_RE.test(trimmed)) {
      throw new Error('Invalid macOS optical drive path. Expected drutil:1 or /dev/diskN.');
    }
    return trimmed;
  }
  if (!LINUX_OPTICAL_RE.test(trimmed)) {
    throw new Error('Invalid optical drive path. Expected /dev/sr0..sr99.');
  }
  return trimmed;
}

export function validateVideoDevice(device: string): string {
  const trimmed = device.trim();
  const hostOs = getHostOs();
  if (hostOs === 'darwin') {
    if (!MACOS_VIDEO_RE.test(trimmed)) {
      throw new Error('Invalid macOS AVFoundation video index. Expected 0..99.');
    }
    return trimmed;
  }
  if (hostOs === 'win32') {
    if (!trimmed || trimmed.startsWith('-') || !WIN_DSHOW_NAME_RE.test(trimmed)) {
      throw new Error('Invalid Windows DirectShow video device name.');
    }
    return trimmed;
  }
  if (!LINUX_VIDEO_RE.test(trimmed)) {
    throw new Error('Invalid V4L2 video device path. Expected /dev/video0..video99.');
  }
  return trimmed;
}

export function validateAudioDeviceId(id: string): string {
  const trimmed = id.trim();
  const hostOs = getHostOs();
  if (hostOs === 'darwin') {
    if (!MACOS_VIDEO_RE.test(trimmed)) {
      throw new Error('Invalid macOS AVFoundation audio index. Expected 0..99.');
    }
    return trimmed;
  }
  if (hostOs === 'win32') {
    if (!trimmed || trimmed.startsWith('-') || !WIN_DSHOW_NAME_RE.test(trimmed)) {
      throw new Error('Invalid Windows DirectShow audio device name.');
    }
    return trimmed;
  }
  if (!trimmed || trimmed.startsWith('-') || !LINUX_AUDIO_ID_RE.test(trimmed)) {
    throw new Error('Invalid Linux audio device identifier.');
  }
  return trimmed;
}

async function resolveBinary(name: string): Promise<string | null> {
  const hostOs = getHostOs();
  const exeName = hostOs === 'win32' && !name.endsWith('.exe') ? `${name}.exe` : name;

  // Check bundled bin/ beside executable first (supports portable Windows/macOS packages)
  const localCandidates = [
    path.join(process.cwd(), 'bin', exeName),
    path.join(path.dirname(process.argv[1] || process.cwd()), 'bin', exeName),
  ];
  for (const c of localCandidates) {
    if (fs.existsSync(c)) return c;
  }

  if (hostOs === 'win32') {
    try {
      const { stdout } = await execFileAsync('where', [exeName], { timeout: 2500 });
      const first = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      if (first) return first;
    } catch {
      // fall through to standard Windows paths
    }
    const winCandidates = [
      `C:\\Program Files\\ffmpeg\\bin\\${exeName}`,
      `C:\\Program Files\\dvdauthor\\${exeName}`,
      `C:\\Program Files\\dvdauthor\\bin\\${exeName}`,
      `C:\\Program Files\\cdrtools\\${exeName}`,
      `C:\\ProgramData\\chocolatey\\bin\\${exeName}`,
      `C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\${exeName}`,
    ];
    for (const c of winCandidates) {
      if (fs.existsSync(c)) return c;
    }
    return null;
  }

  if (hostOs === 'darwin') {
    const macCandidates = [
      `/opt/homebrew/bin/${name}`,
      `/usr/local/bin/${name}`,
      `/usr/bin/${name}`,
      `/usr/sbin/${name}`,
      `/bin/${name}`,
    ];
    for (const c of macCandidates) {
      if (fs.existsSync(c)) return c;
    }
  }

  try {
    const { stdout } = await execFileAsync('which', [name], { timeout: 2500 });
    const p = stdout.trim().split('\n')[0];
    return p || null;
  } catch {
    return null;
  }
}

async function resolveBinaryOrDefault(name: string): Promise<string> {
  return (await resolveBinary(name)) || name;
}

async function getTempDirFreeBytes(): Promise<number | null> {
  try {
    const stats = await fs.promises.statfs(os.tmpdir());
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

function parseDrutilDriveIndex(device: string): string | null {
  const m = device.match(/^drutil:(\d{1,2})$/);
  return m ? m[1] : null;
}

export async function inspectDiscMedia(device: string): Promise<{
  mediaStatus: string;
  isRewritable: boolean;
  isBlank: boolean;
  freeBytes: number | null;
  rawInfo: string;
}> {
  const validDevice = validateOpticalDevice(device);
  const hostOs = getHostOs();

  if (hostOs === 'darwin') {
    try {
      const idx = parseDrutilDriveIndex(validDevice);
      const args = idx ? ['-drive', idx, 'status'] : ['status'];
      const { stdout } = await execFileAsync('drutil', args, { timeout: 8000 });
      const raw = stdout.trim();
      if (/No Media Inserted/i.test(raw)) {
        return {
          mediaStatus: 'No disc inserted',
          isRewritable: false,
          isBlank: false,
          freeBytes: null,
          rawInfo: raw,
        };
      }
      const typeMatch = raw.match(/Type:\s*([^\n]+)/i);
      const isRewritable = /DVD-RW|DVD\+RW|DVD-RAM|CD-RW/i.test(raw);
      const isBlank = /Blank:\s*Yes|Status:\s*Blank/i.test(raw);
      return {
        mediaStatus: typeMatch ? typeMatch[1].trim() : 'Media detected',
        isRewritable,
        isBlank,
        freeBytes: 4_700_000_000,
        rawInfo: raw,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        mediaStatus: 'Unable to read disc media via drutil',
        isRewritable: false,
        isBlank: false,
        freeBytes: null,
        rawInfo: msg,
      };
    }
  }

  if (hostOs === 'win32') {
    try {
      const psScript = `
$target = ($env:DECKWRITE_DRIVE).TrimEnd('\\')
$dm = New-Object -ComObject IMAPI2.MsftDiscMaster2
foreach ($id in $dm) {
  $rec = New-Object -ComObject IMAPI2.MsftDiscRecorder2
  $rec.InitializeDiscRecorder($id)
  $vols = @($rec.VolumePathNames | ForEach-Object { $_.TrimEnd('\\').ToUpper() })
  if ($vols -contains $target.ToUpper()) {
    $fmt = New-Object -ComObject IMAPI2.MsftDiscFormat2Data
    if ($fmt.IsRecorderSupported($rec)) {
      $fmt.Recorder = $rec
      $type = $fmt.CurrentPhysicalMediaType
      $blank = $fmt.MediaHeuristicallyBlank
      $free = [int64]$fmt.FreeSectorsOnMedia * 2048
      [PSCustomObject]@{
        Loaded = $fmt.IsCurrentMediaSupported($rec)
        MediaType = [string]$type
        Blank = [bool]$blank
        FreeBytes = $free
        Vendor = ($rec.VendorId).Trim()
        Model = ($rec.ProductId).Trim()
      } | ConvertTo-Json -Compress
      exit 0
    }
  }
}
`;
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
        {
          timeout: 10000,
          env: { ...process.env, DECKWRITE_DRIVE: validDevice },
        }
      );
      const line = stdout.trim();
      if (!line) {
        return {
          mediaStatus: 'No disc inserted',
          isRewritable: false,
          isBlank: false,
          freeBytes: null,
          rawInfo: '',
        };
      }
      const parsed = JSON.parse(line) as {
        Loaded?: boolean;
        MediaType?: string;
        Blank?: boolean;
        FreeBytes?: number;
      };
      return {
        mediaStatus: parsed.Loaded
          ? `Disc ready (IMAPI2 type ${parsed.MediaType || 'DVD'})`
          : 'Disc inserted (format required)',
        isRewritable: true,
        isBlank: Boolean(parsed.Blank),
        freeBytes: typeof parsed.FreeBytes === 'number' ? parsed.FreeBytes : 4_700_000_000,
        rawInfo: line,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        mediaStatus: /no media|tray|0xC0AA/i.test(msg)
          ? 'No disc inserted'
          : 'Optical drive present (ready)',
        isRewritable: true,
        isBlank: false,
        freeBytes: null,
        rawInfo: msg,
      };
    }
  }

  if (!fs.existsSync(validDevice)) {
    return {
      mediaStatus: 'Device node not present on this host',
      isRewritable: false,
      isBlank: false,
      freeBytes: null,
      rawInfo: '',
    };
  }
  try {
    const mediainfoBin = await resolveBinaryOrDefault('dvd+rw-mediainfo');
    const { stdout, stderr } = await execFileAsync(
      mediainfoBin,
      [validDevice],
      { timeout: 10000 }
    );
    const raw = `${stdout}\n${stderr}`.trim();
    const isRewritable = /DVD-RW|DVD\+RW|DVD-RAM/i.test(raw);
    const isBlank = /Disc status:\s*blank/i.test(raw);
    const mediaLine =
      raw
        .split('\n')
        .find((line) => /Mounted Media:|Disc status:/i.test(line))
        ?.trim() || 'Media detected';

    let freeBytes: number | null = null;
    const freeMatch = raw.match(/Free Blocks:\s*(\d+)\*2KB/i);
    if (freeMatch) {
      freeBytes = Number(freeMatch[1]) * 2048;
    } else if (/4\.7GB|4\.38GiB|2295104\*2KB|2298496\*2KB/i.test(raw)) {
      freeBytes = 4700000000;
    }

    return {
      mediaStatus: mediaLine,
      isRewritable,
      isBlank,
      freeBytes,
      rawInfo: raw,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      mediaStatus: /no medium|tray open|not ready/i.test(msg)
        ? 'No disc inserted'
        : 'Unable to read disc media',
      isRewritable: false,
      isBlank: false,
      freeBytes: null,
      rawInfo: msg,
    };
  }
}

export async function listOpticalDrives(): Promise<OpticalDriveInfo[]> {
  const drives: OpticalDriveInfo[] = [];
  const hostOs = getHostOs();

  if (hostOs === 'darwin') {
    try {
      const { stdout } = await execFileAsync('drutil', ['list'], { timeout: 5000 });
      for (const line of stdout.split('\n')) {
        const m = line.match(/^\s*(\d+)\s+(.+)$/);
        if (m) {
          const device = `drutil:${m[1]}`;
          const model = m[2].trim();
          const media = await inspectDiscMedia(device);
          drives.push({
            device,
            model,
            vendor: 'Apple/USB',
            size: '4.7G',
            ...media,
          });
        }
      }
    } catch {
      // ignore if no optical drives
    }
    return drives;
  }

  if (hostOs === 'win32') {
    try {
      const psScript = `
Get-CimInstance Win32_CDROMDrive | ForEach-Object {
  [PSCustomObject]@{
    Drive = $_.Drive
    Caption = $_.Caption
    MediaLoaded = [bool]$_.MediaLoaded
    MediaType = $_.MediaType
  }
} | ConvertTo-Json -Compress
`;
      const { stdout } = await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
        { timeout: 6000 }
      );
      const rawJson = stdout.trim();
      if (rawJson) {
        const parsed = JSON.parse(rawJson);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          if (!item?.Drive) continue;
          const driveLetter = String(item.Drive).trim().toUpperCase();
          const media = await inspectDiscMedia(driveLetter);
          drives.push({
            device: driveLetter,
            model: String(item.Caption || 'Optical DVD Writer').trim(),
            vendor: '',
            size: '4.7G',
            ...media,
          });
        }
      }
    } catch {
      // ignore
    }
    return drives;
  }

  try {
    const { stdout } = await execFileAsync(
      'lsblk',
      ['-J', '-d', '-o', 'NAME,TYPE,MODEL,VENDOR,SIZE'],
      { timeout: 4000 }
    );
    const parsed = JSON.parse(stdout) as {
      blockdevices?: Array<{
        name?: string;
        type?: string;
        model?: string;
        vendor?: string;
        size?: string;
      }>;
    };
    const roms = (parsed.blockdevices || []).filter(
      (d) => d.type === 'rom' && d.name && /^sr[0-9]{1,2}$/.test(d.name)
    );
    for (const rom of roms) {
      const device = `/dev/${rom.name}`;
      const media = await inspectDiscMedia(device);
      drives.push({
        device,
        model: (rom.model || 'Optical DVD Writer').trim(),
        vendor: (rom.vendor || '').trim(),
        size: rom.size || '4.7G',
        mediaStatus: media.mediaStatus,
        isRewritable: media.isRewritable,
        isBlank: media.isBlank,
        freeBytes: media.freeBytes,
        rawInfo: media.rawInfo,
      });
    }
  } catch {
    if (fs.existsSync('/dev/sr0')) {
      const media = await inspectDiscMedia('/dev/sr0');
      drives.push({
        device: '/dev/sr0',
        model: 'Optical DVD Writer',
        vendor: '',
        size: '4.7G',
        ...media,
      });
    }
  }
  return drives;
}

async function listMacAvFoundationDevices(): Promise<{
  video: LinuxVideoDevice[];
  audio: LinuxAudioDevice[];
}> {
  const video: LinuxVideoDevice[] = [];
  const audio: LinuxAudioDevice[] = [];
  try {
    const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
    const result = await new Promise<string>((resolve) => {
      const proc = spawn(
        ffmpegBin,
        ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''],
        { shell: false }
      );
      let out = '';
      proc.stderr.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      proc.on('close', () => resolve(out));
      proc.on('error', () => resolve(''));
    });

    let section: 'none' | 'video' | 'audio' = 'none';
    for (const line of result.split('\n')) {
      if (/AVFoundation video devices:/i.test(line)) {
        section = 'video';
        continue;
      }
      if (/AVFoundation audio devices:/i.test(line)) {
        section = 'audio';
        continue;
      }
      const m = line.match(/\[(\d+)\]\s+(.+)$/);
      if (m) {
        const idx = m[1];
        const label = m[2].trim();
        if (section === 'video') {
          video.push({ device: idx, name: `[${idx}] ${label}` });
        } else if (section === 'audio') {
          audio.push({
            id: idx,
            backend: 'avfoundation',
            label: `AVFoundation [${idx}] ${label}`,
          });
        }
      }
    }
  } catch {
    // ignore
  }
  return { video, audio };
}

async function listWindowsDirectShowDevices(): Promise<{
  video: LinuxVideoDevice[];
  audio: LinuxAudioDevice[];
}> {
  const video: LinuxVideoDevice[] = [];
  const audio: LinuxAudioDevice[] = [];
  try {
    const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
    const result = await new Promise<string>((resolve) => {
      const proc = spawn(
        ffmpegBin,
        ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
        { shell: false }
      );
      let out = '';
      proc.stderr.on('data', (d: Buffer) => {
        out += d.toString('utf8');
      });
      proc.on('close', () => resolve(out));
      proc.on('error', () => resolve(''));
    });

    for (const line of result.split(/\r?\n/)) {
      const m = line.match(/"([^"]+)"\s+\((video|audio)\)/i);
      if (m) {
        const devName = m[1].trim();
        const kind = m[2].toLowerCase();
        if (!WIN_DSHOW_NAME_RE.test(devName)) continue;
        if (kind === 'video') {
          video.push({ device: devName, name: devName });
        } else {
          audio.push({
            id: devName,
            backend: 'dshow',
            label: `DirectShow: ${devName}`,
          });
        }
      }
    }
  } catch {
    // ignore
  }
  return { video, audio };
}

export async function listLinuxVideoDevices(): Promise<LinuxVideoDevice[]> {
  const hostOs = getHostOs();
  if (hostOs === 'darwin') {
    return (await listMacAvFoundationDevices()).video;
  }
  if (hostOs === 'win32') {
    return (await listWindowsDirectShowDevices()).video;
  }

  const devices: LinuxVideoDevice[] = [];
  try {
    const sysDir = '/sys/class/video4linux';
    if (fs.existsSync(sysDir)) {
      const entries = await fs.promises.readdir(sysDir);
      for (const entry of entries.sort()) {
        if (!/^video[0-9]{1,2}$/.test(entry)) continue;
        let name = entry;
        try {
          name = (
            await fs.promises.readFile(path.join(sysDir, entry, 'name'), 'utf8')
          ).trim();
        } catch {
          // ignore
        }
        devices.push({
          device: `/dev/${entry}`,
          name: `${name} (/dev/${entry})`,
        });
      }
    }
  } catch {
    // ignore
  }
  return devices;
}

export async function listLinuxAudioDevices(): Promise<LinuxAudioDevice[]> {
  const hostOs = getHostOs();
  if (hostOs === 'darwin') {
    return (await listMacAvFoundationDevices()).audio;
  }
  if (hostOs === 'win32') {
    return (await listWindowsDirectShowDevices()).audio;
  }

  const devices: LinuxAudioDevice[] = [];
  // PipeWire / PulseAudio sources (preferred on Debian 13 desktop)
  try {
    const { stdout } = await execFileAsync('pactl', ['list', 'sources', 'short'], {
      timeout: 3000,
    });
    for (const line of stdout.split('\n')) {
      const cols = line.trim().split(/\s+/);
      if (cols.length >= 2 && cols[1] && !cols[1].endsWith('.monitor')) {
        devices.push({
          id: cols[1],
          backend: 'pulse',
          label: `Pulse/PipeWire: ${cols[1]}`,
        });
      }
    }
  } catch {
    // ignore if pulse/pipewire unavailable
  }

  // ALSA capture hardware devices
  try {
    const { stdout } = await execFileAsync('arecord', ['-l'], { timeout: 3000 });
    const cardRe = /^card\s+(\d+):\s+([^\[]+)\[([^\]]+)\],\s+device\s+(\d+):\s+([^\[]+)\[([^\]]+)\]/;
    for (const line of stdout.split('\n')) {
      const m = line.match(cardRe);
      if (m) {
        const cardNum = m[1];
        const cardName = m[3].trim();
        const devNum = m[4];
        const devName = m[6].trim();
        devices.push({
          id: `hw:${cardNum},${devNum}`,
          backend: 'alsa',
          label: `ALSA hw:${cardNum},${devNum} — ${cardName} (${devName})`,
        });
      }
    }
  } catch {
    // ignore
  }

  return devices;
}

export async function getSystemCapabilities(): Promise<SystemCapabilities> {
  const hostOs = getHostOs();
  const binarySpec =
    hostOs === 'darwin'
      ? MACOS_BINARIES
      : hostOs === 'win32'
      ? WINDOWS_BINARIES
      : LINUX_BINARIES;

  const binaryChecks: BinaryCheck[] = await Promise.all(
    binarySpec.map(async (b) => {
      const binPath = await resolveBinary(b.name);
      return {
        name: b.name,
        installed: Boolean(binPath),
        path: binPath,
        requiredFor: b.requiredFor,
        packageHint: b.packageHint,
      };
    })
  );

  let allCoreInstalled = false;
  let aptInstallCommand = '';

  if (hostOs === 'darwin') {
    const hasFfmpeg = binaryChecks.find((b) => b.name === 'ffmpeg')?.installed;
    const hasDvdauthor = binaryChecks.find((b) => b.name === 'dvdauthor')?.installed;
    const hasHdiutil = binaryChecks.find((b) => b.name === 'hdiutil')?.installed;
    allCoreInstalled = Boolean(hasFfmpeg && hasDvdauthor && hasHdiutil);
    const missingMac = binaryChecks
      .filter((b) => !b.installed && b.packageHint !== 'macOS built-in')
      .map((b) => b.packageHint);
    aptInstallCommand =
      missingMac.length > 0
        ? `brew install ${missingMac.join(' ')}`
        : 'brew install ffmpeg dvdauthor cdrtools';
  } else if (hostOs === 'win32') {
    const hasFfmpeg = binaryChecks.find((b) => b.name === 'ffmpeg')?.installed;
    const hasDvdauthor = binaryChecks.find((b) => b.name === 'dvdauthor')?.installed;
    const hasPs = binaryChecks.find((b) => b.name === 'powershell')?.installed;
    allCoreInstalled = Boolean(hasFfmpeg && hasDvdauthor && hasPs);
    aptInstallCommand =
      'winget install Gyan.FFmpeg && choco install dvdauthor cdrtools -y';
  } else {
    // genisoimage or mkisofs satisfies ISO generation on Linux
    const hasIsoTool =
      binaryChecks.find((b) => b.name === 'genisoimage')?.installed ||
      Boolean(await resolveBinary('mkisofs'));
    const coreNames = ['ffmpeg', 'dvdauthor', 'dvd+rw-format', 'growisofs'];
    allCoreInstalled =
      coreNames.every((n) => binaryChecks.find((b) => b.name === n)?.installed) &&
      hasIsoTool;
    const missingPackages = Array.from(
      new Set(
        binaryChecks
          .filter((b) => !b.installed)
          .map((b) => b.packageHint)
      )
    );
    aptInstallCommand =
      missingPackages.length > 0
        ? `sudo apt update && sudo apt install -y ${missingPackages.join(' ')}`
        : 'sudo apt install -y ffmpeg dvdauthor dvd+rw-tools genisoimage eject v4l-utils alsa-utils pulseaudio-utils';
  }

  const [opticalDrives, linuxVideoDevices, linuxAudioDevices, tempDirFreeBytes] =
    await Promise.all([
      listOpticalDrives(),
      listLinuxVideoDevices(),
      listLinuxAudioDevices(),
      getTempDirFreeBytes(),
    ]);

  return {
    hostOs,
    platform: `${os.platform()} ${os.release()} (${os.arch()})`,
    hostname: os.hostname(),
    binaries: binaryChecks,
    allCoreInstalled,
    aptInstallCommand,
    opticalDrives,
    linuxVideoDevices,
    linuxAudioDevices,
    tempDirFreeBytes,
  };
}

function buildChapterList(durationSeconds: number): string {
  const chapters: string[] = ['0'];
  const interval = 600; // 10-minute DVD chapters
  for (let sec = interval; sec < durationSeconds - 15; sec += interval) {
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const rem = sec % 60;
    const hh = hrs > 0 ? `${hrs}:` : '';
    const mm = String(mins).padStart(2, '0');
    const ss = String(rem).padStart(2, '0');
    chapters.push(`${hh}${mm}:${ss}`);
  }
  return chapters.join(',');
}

export class DvdRecorderEngine extends EventEmitter {
  private state: ActiveJobState;
  private history: CompletedJobRecord[] = [];
  private historyFilePath: string;
  private activeChild: ChildProcess | null = null;
  private recordingTimer: NodeJS.Timeout | null = null;
  private sizePollTimer: NodeJS.Timeout | null = null;
  private jobDir: string | null = null;
  private abortRequested = false;
  private stopRecordingResolver: (() => void) | null = null;
  private v4l2StreamClients = new Set<(chunk: Buffer) => void>();
  private previewProcess: ChildProcess | null = null;
  private preFormattedDrives = new Set<string>();
  private schedules: ScheduledRecording[] = [];
  private schedulesFilePath: string;
  private scheduleTimer: NodeJS.Timeout | null = null;
  private mjpegListeners = new Set<(jpeg: Buffer) => void>();
  private latestPreviewJpeg: Buffer | null = null;
  private lastRemoteFrameAt = 0;
  private lastBrowserFrameAt = 0;
  private lastRemoteViewerActivity = 0;
  private remoteSnapshotBusy = false;
  private remoteSamplerTimer: NodeJS.Timeout | null = null;
  private browserDevices: BrowserDeviceInventory = {
    videoDevices: [],
    audioDevices: [],
  };
  private pcmListeners = new Set<(pcm: Buffer) => void>();
  private mp3Listeners = new Set<(mp3: Buffer) => void>();
  private mp3EncoderProc: ChildProcess | null = null;
  private mp3Starting = false;
  private v4l2AudioDecoderProc: ChildProcess | null = null;
  private v4l2AudioStarting = false;
  private v4l2MjpegDecoderProc: ChildProcess | null = null;
  private v4l2MjpegStarting = false;
  private v4l2MjpegOutBuf = Buffer.alloc(0);
  private v4l2WebmInitSegment: Buffer | null = null;
  private v4l2WebmInspectBuf = Buffer.alloc(0);
  private v4l2AudioNeedsCluster = false;
  private v4l2MjpegNeedsCluster = false;
  private lastBrowserAudioAt = 0;
  private lastRemoteAudioAt = 0;
  private remoteAudioSilenceTimer: NodeJS.Timeout | null = null;
  private lastRokuViewerAt = 0;
  private previewAutoStartedForRemote = false;
  private lastHardwareVideoDevice: string | null = null;
  private lastHardwareAudioDevice: string | null = null;
  private lastHardwareAudioBackend: 'pulse' | 'alsa' | 'avfoundation' | 'dshow' = 'pulse';
  private rokuHlsDir: string | null = null;
  private rokuHlsProc: ChildProcess | null = null;
  private rokuHlsMode: 'none' | 'v4l2-webm' | 'pipe-av' = 'none';
  private rokuHlsNeedsCluster = false;
  private rokuHlsStarting = false;
  private rokuVideoSrv: net.Server | null = null;
  private rokuAudioSrv: net.Server | null = null;
  private rokuVideoSock: net.Socket | null = null;
  private rokuAudioSock: net.Socket | null = null;
  private rokuVideoTimer: NodeJS.Timeout | null = null;
  private rokuAudioKeepaliveTimer: NodeJS.Timeout | null = null;
  private rokuLastAudioChunkAt = 0;
  private rokuStandbyJpeg: Buffer | null = null;
  private rokuMonitorTimer: NodeJS.Timeout | null = null;
  private rokuAutoPreviewStarting = false;
  private rokuWasActive = false;

  constructor() {
    super();
    this.historyFilePath = this.resolveHistoryPath();
    this.schedulesFilePath = path.join(
      path.dirname(this.historyFilePath),
      'schedules.json'
    );
    this.history = this.loadHistory();
    this.schedules = this.loadSchedules();
    this.state = this.createIdleState();
    this.scheduleTimer = setInterval(() => {
      void this.tickScheduledJobs();
    }, 2000);
    this.remoteSamplerTimer = setInterval(() => {
      void this.maybeSampleActiveRecordingFrame();
    }, 650);
    this.remoteAudioSilenceTimer = setInterval(() => {
      this.pumpRemoteAudioSilenceKeepalive();
    }, 200);
    this.rokuMonitorTimer = setInterval(() => {
      this.tickRokuMonitor();
    }, 2000);
  }

  private resolveHistoryPath(): string {
    try {
      const dir = path.join(os.homedir(), '.deckwrite');
      fs.mkdirSync(dir, { recursive: true });
      return path.join(dir, 'history.json');
    } catch {
      return path.join(os.tmpdir(), 'deckwrite-history.json');
    }
  }

  private loadHistory(): CompletedJobRecord[] {
    try {
      if (fs.existsSync(this.historyFilePath)) {
        const raw = fs.readFileSync(this.historyFilePath, 'utf8');
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.slice(0, 50) : [];
      }
    } catch {
      // ignore
    }
    return [];
  }

  private saveHistory(): void {
    try {
      fs.writeFileSync(
        this.historyFilePath,
        JSON.stringify(this.history.slice(0, 50), null, 2),
        'utf8'
      );
    } catch {
      // ignore
    }
  }

  private createIdleState(): ActiveJobState {
    const initialPlan = planDiscBitrates(7200, 'adaptive-235');
    const hostOs = getHostOs();
    const defaultDrive =
      hostOs === 'win32' ? 'D:' : hostOs === 'darwin' ? 'drutil:1' : '/dev/sr0';
    return {
      jobId: null,
      phase: 'idle',
      captureEngine: 'browser-stream',
      drive: defaultDrive,
      volumeLabel: 'DECKWRITE_DVD',
      tvStandard: 'ntsc',
      aspectRatio: '16:9',
      formatMode: 'quick',
      skipFormat: false,
      preFormattedDrives: [],
      qualityMode: 'adaptive-235',
      videoBitrateKbps: initialPlan.videoBitrateKbps,
      audioBitrateKbps: initialPlan.audioBitrateKbps,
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
  }

  public getState(): ActiveJobState {
    if (
      this.state.phase === 'recording' &&
      this.state.recordingStartedAt
    ) {
      const elapsed = Math.max(
        0,
        Math.floor(
          (Date.now() - Date.parse(this.state.recordingStartedAt)) / 1000
        )
      );
      this.state.elapsedSeconds = Math.min(elapsed, this.state.durationSeconds);
      this.state.remainingSeconds = Math.max(
        0,
        this.state.durationSeconds - elapsed
      );
    }
    return {
      ...this.state,
      preFormattedDrives: Array.from(this.preFormattedDrives),
      logs: [...this.state.logs],
    };
  }

  public getHistory(): CompletedJobRecord[] {
    return [...this.history];
  }

  private appendLog(
    stream: JobLogEntry['stream'],
    message: string,
    phaseOverride?: JobPhase
  ): void {
    const clean = message.trim();
    if (!clean) return;
    const entry: JobLogEntry = {
      timestamp: new Date().toISOString(),
      phase: phaseOverride || this.state.phase,
      stream,
      message: clean,
    };
    this.state.logs.push(entry);
    if (this.state.logs.length > 400) {
      this.state.logs = this.state.logs.slice(-400);
    }
    this.emit('state', this.getState());
  }

  private setPhase(phase: JobPhase): void {
    this.state.phase = phase;
    this.emit('state', this.getState());
  }

  public isBusy(): boolean {
    return ['formatting', 'recording', 'authoring', 'burning', 'cleaning'].includes(
      this.state.phase
    );
  }

  public writeBrowserStreamChunk(chunk: Buffer): void {
    if (
      this.state.phase === 'recording' &&
      this.state.captureEngine === 'browser-stream' &&
      this.activeChild &&
      this.activeChild.stdin &&
      !this.activeChild.stdin.destroyed &&
      this.activeChild.stdin.writable
    ) {
      this.activeChild.stdin.write(chunk);
    }
  }

  public addV4l2PreviewListener(listener: (chunk: Buffer) => void): () => void {
    this.v4l2StreamClients.add(listener);
    return () => {
      this.v4l2StreamClients.delete(listener);
    };
  }

  private loadSchedules(): ScheduledRecording[] {
    try {
      if (fs.existsSync(this.schedulesFilePath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.schedulesFilePath, 'utf8')
        );
        return Array.isArray(parsed) ? parsed.slice(0, 40) : [];
      }
    } catch {
      // ignore
    }
    return [];
  }

  private saveSchedules(): void {
    try {
      fs.writeFileSync(
        this.schedulesFilePath,
        JSON.stringify(this.schedules.slice(0, 40), null, 2),
        'utf8'
      );
    } catch {
      // ignore
    }
  }

  public getScheduledRecordings(): ScheduledRecording[] {
    return [...this.schedules];
  }

  public scheduleRecording(opts: {
    scheduledAt?: string;
    delayMinutes?: number;
    payload: StartJobPayload;
  }): ScheduledRecording {
    const validDrive = validateOpticalDevice(opts.payload.drive);
    const delayMs =
      typeof opts.delayMinutes === 'number' && Number.isFinite(opts.delayMinutes)
        ? Math.max(0, opts.delayMinutes) * 60_000
        : 0;
    const parsedTime = opts.scheduledAt
      ? Date.parse(opts.scheduledAt)
      : Date.now() + delayMs;
    const targetMs = Number.isFinite(parsedTime)
      ? Math.max(Date.now(), parsedTime)
      : Date.now() + delayMs;

    const record: ScheduledRecording = {
      id: `sched_${Date.now()}_${randomUUID().slice(0, 6)}`,
      scheduledAt: new Date(targetMs).toISOString(),
      status: 'pending',
      errorMessage: null,
      payload: {
        ...opts.payload,
        drive: validDrive,
        volumeLabel: sanitizeVolumeLabel(opts.payload.volumeLabel || 'DECKWRITE_DVD'),
        durationSeconds: Math.max(
          10,
          Math.min(36000, Math.floor(Number(opts.payload.durationSeconds) || 7200))
        ),
      },
    };
    this.schedules.unshift(record);
    this.schedules = this.schedules.slice(0, 40);
    this.saveSchedules();
    this.emit('schedules', this.getScheduledRecordings());
    return record;
  }

  public cancelScheduledRecording(id: string): boolean {
    const item = this.schedules.find((s) => s.id === id);
    if (!item || item.status !== 'pending') return false;
    item.status = 'cancelled';
    this.saveSchedules();
    this.emit('schedules', this.getScheduledRecordings());
    return true;
  }

  private async tickScheduledJobs(): Promise<void> {
    if (this.isBusy()) return;
    const now = Date.now();
    const due = this.schedules
      .filter((s) => s.status === 'pending' && Date.parse(s.scheduledAt) <= now)
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0];
    if (!due) return;

    due.status = 'started';
    this.saveSchedules();
    this.emit('schedules', this.getScheduledRecordings());

    try {
      await this.startJob(due.payload);
    } catch (err) {
      due.status = 'failed';
      due.errorMessage =
        err instanceof Error ? err.message : 'Scheduled job failed to start.';
      this.saveSchedules();
      this.emit('schedules', this.getScheduledRecordings());
    }
  }

  public pushRemotePreviewFrame(jpeg: Buffer, fromBrowser = false): void {
    if (!jpeg || jpeg.length < 16 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
      return;
    }
    this.latestPreviewJpeg = jpeg;
    const now = Date.now();
    this.lastRemoteFrameAt = now;
    if (fromBrowser) {
      this.lastBrowserFrameAt = now;
    }
    for (const listener of this.mjpegListeners) {
      try {
        listener(jpeg);
      } catch {
        // ignore closed listener
      }
    }
  }

  public addMjpegListener(listener: (jpeg: Buffer) => void): () => void {
    this.mjpegListeners.add(listener);
    this.lastRemoteViewerActivity = Date.now();
    this.emit('remote-viewer-change', this.isRemotePreviewRequested());
    return () => {
      this.mjpegListeners.delete(listener);
      if (!this.isRemotePreviewRequested() && this.v4l2MjpegDecoderProc) {
        try {
          this.v4l2MjpegDecoderProc.kill('SIGTERM');
        } catch {
          // ignore
        }
        this.v4l2MjpegDecoderProc = null;
      }
      if (
        this.previewAutoStartedForRemote &&
        !this.isRemotePreviewRequested() &&
        !this.isRemoteAudioRequested()
      ) {
        this.stopStandbyV4l2Preview();
      }
      this.emit('remote-viewer-change', this.isRemotePreviewRequested());
    };
  }

  public notifyRemoteSnapshotPoll(): void {
    const prev = this.isRemotePreviewRequested();
    this.lastRemoteViewerActivity = Date.now();
    if (!prev) {
      this.emit('remote-viewer-change', true);
    }
  }

  public isRokuViewerActive(): boolean {
    return Date.now() - this.lastRokuViewerAt < 15000;
  }

  public isRemotePreviewRequested(): boolean {
    return (
      this.mjpegListeners.size > 0 ||
      Date.now() - this.lastRemoteViewerActivity < 6000 ||
      this.isRokuViewerActive()
    );
  }

  public getRemoteViewerCount(): number {
    return this.mjpegListeners.size + (this.isRokuViewerActive() ? 1 : 0);
  }

  public getLatestPreviewJpeg(): Buffer {
    this.notifyRemoteSnapshotPoll();
    if (this.latestPreviewJpeg && Date.now() - this.lastRemoteFrameAt < 15000) {
      return this.latestPreviewJpeg;
    }
    // Valid 1x1 dark pixel JPEG fallback so iOS 8 / Android 4.4 <img> never breaks on idle
    return Buffer.from(
      '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
      'base64'
    );
  }

  private async maybeSampleActiveRecordingFrame(): Promise<void> {
    if (this.remoteSnapshotBusy || !this.isRemotePreviewRequested()) return;
    // If desktop browser is already streaming live frames recently, skip disk FFmpeg probe
    if (Date.now() - this.lastRemoteFrameAt < 1100) return;
    if (
      this.state.phase !== 'recording' ||
      !this.state.tempMpgPath ||
      !fs.existsSync(this.state.tempMpgPath)
    ) {
      return;
    }
    try {
      const stat = fs.statSync(this.state.tempMpgPath);
      if (stat.size < 32768) return;
    } catch {
      return;
    }

    this.remoteSnapshotBusy = true;
    try {
      const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
      const jpeg = await new Promise<Buffer | null>((resolve) => {
        const proc = spawn(
          ffmpegBin,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-sseof',
            '-0.35',
            '-i',
            this.state.tempMpgPath!,
            '-frames:v',
            '1',
            '-s',
            '480x270',
            '-q:v',
            '9',
            '-f',
            'image2pipe',
            '-vcodec',
            'mjpeg',
            'pipe:1',
          ],
          { shell: false }
        );
        const chunks: Buffer[] = [];
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve(null);
        }, 2500);
        proc.stdout.on('data', (c: Buffer) => chunks.push(c));
        proc.on('error', () => {
          clearTimeout(timer);
          resolve(null);
        });
        proc.on('close', () => {
          clearTimeout(timer);
          resolve(chunks.length > 0 ? Buffer.concat(chunks) : null);
        });
      });
      if (jpeg) {
        this.pushRemotePreviewFrame(jpeg);
      }
    } catch {
      // ignore snapshot extraction error
    } finally {
      this.remoteSnapshotBusy = false;
    }
  }

  public setBrowserDevices(inv: BrowserDeviceInventory): void {
    this.browserDevices = {
      videoDevices: Array.isArray(inv?.videoDevices)
        ? inv.videoDevices.slice(0, 32).map((d) => ({
            deviceId: String(d.deviceId || ''),
            label: String(d.label || 'Capture Video'),
          }))
        : [],
      audioDevices: Array.isArray(inv?.audioDevices)
        ? inv.audioDevices.slice(0, 32).map((d) => ({
            deviceId: String(d.deviceId || ''),
            label: String(d.label || 'Capture Audio'),
          }))
        : [],
    };
  }

  public getBrowserDevices(): BrowserDeviceInventory {
    return this.browserDevices;
  }

  public isRemoteAudioRequested(): boolean {
    return (
      this.pcmListeners.size > 0 ||
      this.mp3Listeners.size > 0 ||
      this.isRokuViewerActive()
    );
  }

  public pushRemoteAudioPcm(pcm: Buffer, fromBrowser = false): void {
    if (!pcm || pcm.length < 2) return;
    const now = Date.now();
    this.lastRemoteAudioAt = now;
    if (fromBrowser) {
      this.lastBrowserAudioAt = now;
    }
    if (
      this.rokuHlsMode === 'pipe-av' &&
      this.rokuAudioSock &&
      !this.rokuAudioSock.destroyed &&
      this.rokuAudioSock.writable
    ) {
      this.rokuLastAudioChunkAt = now;
      if (this.rokuAudioSock.writableLength < 65536) {
        this.rokuAudioSock.write(pcm);
      }
    }
    for (const listener of this.pcmListeners) {
      try {
        listener(pcm);
      } catch {
        // ignore closed client
      }
    }
    if (
      this.mp3Listeners.size > 0 &&
      this.mp3EncoderProc &&
      this.mp3EncoderProc.stdin &&
      !this.mp3EncoderProc.stdin.destroyed &&
      this.mp3EncoderProc.stdin.writable
    ) {
      this.mp3EncoderProc.stdin.write(pcm);
    }
  }

  private pumpRemoteAudioSilenceKeepalive(): void {
    if (!this.isRemoteAudioRequested()) return;
    if (Date.now() - this.lastRemoteAudioAt < 220) return;
    // 200ms of silent 22050Hz mono 16-bit LE PCM (8820 bytes) keeps MP3/PCM HTTP streams alive
    const silence = Buffer.alloc(8820);
    this.lastRemoteAudioAt = Date.now();
    for (const listener of this.pcmListeners) {
      try {
        listener(silence);
      } catch {
        // ignore
      }
    }
    if (
      this.mp3Listeners.size > 0 &&
      this.mp3EncoderProc &&
      this.mp3EncoderProc.stdin &&
      !this.mp3EncoderProc.stdin.destroyed &&
      this.mp3EncoderProc.stdin.writable
    ) {
      this.mp3EncoderProc.stdin.write(silence);
    }
  }

  private async ensureMp3Encoder(): Promise<void> {
    if (this.mp3EncoderProc || this.mp3Starting || this.mp3Listeners.size === 0) {
      return;
    }
    this.mp3Starting = true;
    try {
      const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
      if (this.mp3Listeners.size === 0) return;
      const proc = spawn(
        ffmpegBin,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-fflags',
          '+nobuffer',
          '-flags',
          '+low_delay',
          '-probesize',
          '32',
          '-analyzeduration',
          '0',
          '-f',
          's16le',
          '-ar',
          '22050',
          '-ac',
          '1',
          '-i',
          'pipe:0',
          '-c:a',
          'libmp3lame',
          '-b:a',
          '96k',
          '-write_xing',
          '0',
          '-id3v2_version',
          '0',
          '-flush_packets',
          '1',
          '-f',
          'mp3',
          'pipe:1',
        ],
        { shell: false }
      );
      this.mp3EncoderProc = proc;
      proc.stdout.on('data', (chunk: Buffer) => {
        for (const listener of this.mp3Listeners) {
          try {
            listener(chunk);
          } catch {
            // ignore
          }
        }
      });
      proc.on('error', () => {
        if (this.mp3EncoderProc === proc) {
          this.mp3EncoderProc = null;
        }
      });
      proc.on('close', () => {
        if (this.mp3EncoderProc === proc) {
          this.mp3EncoderProc = null;
        }
        if (this.mp3Listeners.size > 0) {
          setTimeout(() => void this.ensureMp3Encoder(), 800);
        }
      });
      // Kickstart MP3 frame output immediately with 200ms silence
      if (proc.stdin && proc.stdin.writable) {
        proc.stdin.write(Buffer.alloc(8820));
      }
    } catch {
      // ignore if ffmpeg unavailable
    } finally {
      this.mp3Starting = false;
    }
  }

  private stopAudioWorkersIfIdle(): void {
    if (this.mp3Listeners.size === 0 && this.mp3EncoderProc) {
      try {
        this.mp3EncoderProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.mp3EncoderProc = null;
    }
    if (!this.isRemoteAudioRequested() && this.v4l2AudioDecoderProc) {
      try {
        this.v4l2AudioDecoderProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.v4l2AudioDecoderProc = null;
    }
    if (
      this.previewAutoStartedForRemote &&
      !this.isRemotePreviewRequested() &&
      !this.isRemoteAudioRequested()
    ) {
      this.stopStandbyV4l2Preview();
    }
  }

  public addRemoteAudioPcmListener(listener: (pcm: Buffer) => void): () => void {
    const wasRequested = this.isRemoteAudioRequested();
    this.pcmListeners.add(listener);
    // Emit immediate small silence priming chunk so HTTP clients start playback immediately
    try {
      listener(Buffer.alloc(4410));
    } catch {
      // ignore
    }
    if (!wasRequested) {
      this.emit('remote-audio-change', true);
    }
    return () => {
      this.pcmListeners.delete(listener);
      this.stopAudioWorkersIfIdle();
      this.emit('remote-audio-change', this.isRemoteAudioRequested());
    };
  }

  public addRemoteAudioMp3Listener(listener: (mp3: Buffer) => void): () => void {
    const wasRequested = this.isRemoteAudioRequested();
    this.mp3Listeners.add(listener);
    if (
      this.mp3EncoderProc &&
      this.mp3EncoderProc.stdin &&
      !this.mp3EncoderProc.stdin.destroyed &&
      this.mp3EncoderProc.stdin.writable
    ) {
      try {
        this.mp3EncoderProc.stdin.write(Buffer.alloc(2205));
      } catch {
        // ignore
      }
    } else {
      void this.ensureMp3Encoder();
    }
    if (!wasRequested) {
      this.emit('remote-audio-change', true);
    }
    return () => {
      this.mp3Listeners.delete(listener);
      this.stopAudioWorkersIfIdle();
      this.emit('remote-audio-change', this.isRemoteAudioRequested());
    };
  }

  private resetV4l2AudioTap(): void {
    this.v4l2WebmInitSegment = null;
    this.v4l2WebmInspectBuf = Buffer.alloc(0);
    this.v4l2AudioNeedsCluster = false;
    this.v4l2MjpegNeedsCluster = false;
    this.rokuHlsNeedsCluster = false;
    this.v4l2MjpegOutBuf = Buffer.alloc(0);
    if (this.rokuHlsMode === 'v4l2-webm') {
      this.stopRokuHls();
    }
    if (this.v4l2AudioDecoderProc) {
      try {
        this.v4l2AudioDecoderProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.v4l2AudioDecoderProc = null;
    }
    if (this.v4l2MjpegDecoderProc) {
      try {
        this.v4l2MjpegDecoderProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.v4l2MjpegDecoderProc = null;
    }
  }

  private async ensureV4l2AudioTap(): Promise<void> {
    if (this.v4l2AudioDecoderProc || this.v4l2AudioStarting) return;
    if (!this.isRemoteAudioRequested()) return;
    if (!this.v4l2WebmInitSegment) return;

    this.v4l2AudioStarting = true;
    try {
      const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
      if (!this.isRemoteAudioRequested() || !this.v4l2WebmInitSegment) return;
      const proc = spawn(
        ffmpegBin,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-fflags',
          '+nobuffer',
          '-probesize',
          '32',
          '-analyzeduration',
          '0',
          '-f',
          'webm',
          '-i',
          'pipe:0',
          '-vn',
          '-ac',
          '1',
          '-ar',
          '22050',
          '-f',
          's16le',
          'pipe:1',
        ],
        { shell: false }
      );
      this.v4l2AudioDecoderProc = proc;
      this.v4l2AudioNeedsCluster = true;
      if (proc.stdin && proc.stdin.writable) {
        proc.stdin.write(this.v4l2WebmInitSegment);
      }
      proc.stdout.on('data', (pcm: Buffer) => {
        this.pushRemoteAudioPcm(pcm, false);
      });
      proc.on('error', () => {
        if (this.v4l2AudioDecoderProc === proc) {
          this.v4l2AudioDecoderProc = null;
        }
      });
      proc.on('close', () => {
        if (this.v4l2AudioDecoderProc === proc) {
          this.v4l2AudioDecoderProc = null;
        }
      });
    } catch {
      // ignore
    } finally {
      this.v4l2AudioStarting = false;
    }
  }

  private async ensureV4l2MjpegTap(): Promise<void> {
    if (this.v4l2MjpegDecoderProc || this.v4l2MjpegStarting) return;
    if (!this.isRemotePreviewRequested()) return;
    if (!this.v4l2WebmInitSegment) return;

    this.v4l2MjpegStarting = true;
    try {
      const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
      if (!this.isRemotePreviewRequested() || !this.v4l2WebmInitSegment) return;
      const proc = spawn(
        ffmpegBin,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-fflags',
          '+nobuffer',
          '-probesize',
          '32',
          '-analyzeduration',
          '0',
          '-f',
          'webm',
          '-i',
          'pipe:0',
          '-an',
          '-s',
          '480x270',
          '-r',
          '30',
          '-q:v',
          '6',
          '-f',
          'image2pipe',
          '-vcodec',
          'mjpeg',
          'pipe:1',
        ],
        { shell: false }
      );
      this.v4l2MjpegDecoderProc = proc;
      this.v4l2MjpegNeedsCluster = true;
      this.v4l2MjpegOutBuf = Buffer.alloc(0);

      if (proc.stdin && proc.stdin.writable) {
        proc.stdin.write(this.v4l2WebmInitSegment);
      }

      const soi = Buffer.from([0xff, 0xd8]);
      const eoi = Buffer.from([0xff, 0xd9]);
      proc.stdout.on('data', (chunk: Buffer) => {
        this.v4l2MjpegOutBuf = Buffer.concat([this.v4l2MjpegOutBuf, chunk]);
        if (this.v4l2MjpegOutBuf.length > 2 * 1024 * 1024) {
          this.v4l2MjpegOutBuf = Buffer.alloc(0);
          return;
        }
        while (true) {
          const start = this.v4l2MjpegOutBuf.indexOf(soi);
          if (start < 0) {
            if (this.v4l2MjpegOutBuf.length > 1) {
              this.v4l2MjpegOutBuf = this.v4l2MjpegOutBuf.subarray(
                this.v4l2MjpegOutBuf.length - 1
              );
            }
            break;
          }
          const end = this.v4l2MjpegOutBuf.indexOf(eoi, start + 2);
          if (end < 0) {
            if (start > 0) {
              this.v4l2MjpegOutBuf = this.v4l2MjpegOutBuf.subarray(start);
            }
            break;
          }
          const frame = Buffer.from(
            this.v4l2MjpegOutBuf.subarray(start, end + 2)
          );
          this.v4l2MjpegOutBuf = this.v4l2MjpegOutBuf.subarray(end + 2);
          this.pushRemotePreviewFrame(frame, false);
        }
      });

      proc.on('error', () => {
        if (this.v4l2MjpegDecoderProc === proc) {
          this.v4l2MjpegDecoderProc = null;
        }
      });
      proc.on('close', () => {
        if (this.v4l2MjpegDecoderProc === proc) {
          this.v4l2MjpegDecoderProc = null;
        }
      });
    } catch {
      // ignore
    } finally {
      this.v4l2MjpegStarting = false;
    }
  }

  private feedV4l2AudioTap(webmChunk: Buffer): void {
    const clusterMagic = Buffer.from([0x1f, 0x43, 0xb6, 0x75]);
    let streamData = webmChunk;

    if (!this.v4l2WebmInitSegment) {
      this.v4l2WebmInspectBuf = Buffer.concat([this.v4l2WebmInspectBuf, webmChunk]);
      const clusterPos = this.v4l2WebmInspectBuf.indexOf(clusterMagic);
      if (clusterPos > 0) {
        this.v4l2WebmInitSegment = Buffer.from(
          this.v4l2WebmInspectBuf.subarray(0, clusterPos)
        );
        streamData = Buffer.from(this.v4l2WebmInspectBuf.subarray(clusterPos));
        this.v4l2WebmInspectBuf = Buffer.alloc(0);
      } else {
        if (this.v4l2WebmInspectBuf.length > 256 * 1024) {
          this.v4l2WebmInitSegment = Buffer.from(this.v4l2WebmInspectBuf);
          this.v4l2WebmInspectBuf = Buffer.alloc(0);
        }
        return;
      }
    }

    if (this.isRemoteAudioRequested() && Date.now() - this.lastBrowserAudioAt >= 1500) {
      if (
        this.v4l2AudioDecoderProc &&
        this.v4l2AudioDecoderProc.stdin &&
        !this.v4l2AudioDecoderProc.stdin.destroyed &&
        this.v4l2AudioDecoderProc.stdin.writable
      ) {
        if (this.v4l2AudioNeedsCluster) {
          const cIdx = streamData.indexOf(clusterMagic);
          if (cIdx >= 0) {
            this.v4l2AudioNeedsCluster = false;
            this.v4l2AudioDecoderProc.stdin.write(streamData.subarray(cIdx));
          }
        } else {
          this.v4l2AudioDecoderProc.stdin.write(streamData);
        }
      } else if (!this.v4l2AudioStarting) {
        void this.ensureV4l2AudioTap();
      }
    }

    const wantDirectMjpeg =
      this.isRemotePreviewRequested() && Date.now() - this.lastBrowserFrameAt > 750;
    if (wantDirectMjpeg) {
      if (
        this.v4l2MjpegDecoderProc &&
        this.v4l2MjpegDecoderProc.stdin &&
        !this.v4l2MjpegDecoderProc.stdin.destroyed &&
        this.v4l2MjpegDecoderProc.stdin.writable
      ) {
        if (this.v4l2MjpegNeedsCluster) {
          const cIdx = streamData.indexOf(clusterMagic);
          if (cIdx >= 0) {
            this.v4l2MjpegNeedsCluster = false;
            this.v4l2MjpegDecoderProc.stdin.write(streamData.subarray(cIdx));
          }
        } else {
          this.v4l2MjpegDecoderProc.stdin.write(streamData);
        }
      } else if (!this.v4l2MjpegStarting) {
        void this.ensureV4l2MjpegTap();
      }
    } else if (this.v4l2MjpegDecoderProc) {
      try {
        this.v4l2MjpegDecoderProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.v4l2MjpegDecoderProc = null;
    }

    if (this.isRokuViewerActive() && Date.now() - this.lastBrowserFrameAt > 1200) {
      if (
        this.rokuHlsMode === 'v4l2-webm' &&
        this.rokuHlsProc &&
        this.rokuHlsProc.stdin &&
        !this.rokuHlsProc.stdin.destroyed &&
        this.rokuHlsProc.stdin.writable
      ) {
        if (this.rokuHlsNeedsCluster) {
          const cIdx = streamData.indexOf(clusterMagic);
          if (cIdx >= 0) {
            this.rokuHlsNeedsCluster = false;
            this.rokuHlsProc.stdin.write(streamData.subarray(cIdx));
          }
        } else {
          this.rokuHlsProc.stdin.write(streamData);
        }
      } else if (!this.rokuHlsStarting && this.rokuHlsMode !== 'v4l2-webm') {
        void this.ensureRokuHlsActive();
      }
    }
  }

  public async startStandbyV4l2Preview(
    videoDevice: string,
    audioDevice?: string,
    audioBackend: 'pulse' | 'alsa' | 'avfoundation' | 'dshow' = 'pulse',
    autoStartedForRemote = false
  ): Promise<void> {
    this.stopStandbyV4l2Preview();
    if (this.isBusy() && this.state.captureEngine === 'linux-v4l2') {
      return; // active recording already feeds preview listeners
    }
    const hostOs = getHostOs();
    const validVideo = validateVideoDevice(videoDevice);
    const validAudio = audioDevice ? validateAudioDeviceId(audioDevice) : undefined;
    this.lastHardwareVideoDevice = validVideo;
    this.lastHardwareAudioDevice = validAudio ?? null;
    this.lastHardwareAudioBackend = audioBackend;
    this.previewAutoStartedForRemote = autoStartedForRemote;
    const args: string[] = ['-hide_banner', '-loglevel', 'warning'];

    if (hostOs === 'darwin') {
      args.push(
        '-f',
        'avfoundation',
        '-framerate',
        '29.97',
        '-i',
        `${validVideo}:${validAudio ?? 'none'}`
      );
      if (!validAudio) {
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000');
      }
    } else if (hostOs === 'win32') {
      const dshowInput = validAudio
        ? `video=${validVideo}:audio=${validAudio}`
        : `video=${validVideo}`;
      args.push('-f', 'dshow', '-i', dshowInput);
      if (!validAudio) {
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000');
      }
    } else {
      args.push('-f', 'v4l2', '-i', validVideo);
      if (validAudio) {
        args.push('-f', audioBackend === 'alsa' ? 'alsa' : 'pulse', '-i', validAudio);
      } else {
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000');
      }
    }

    const hasCombinedAudio =
      (hostOs === 'darwin' || hostOs === 'win32') && Boolean(validAudio);
    args.push(
      '-map',
      '0:v',
      '-map',
      hasCombinedAudio ? '0:a' : '1:a',
      '-c:v',
      'libvpx',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-b:v',
      '1200k'
    );
    if (hostOs === 'linux') {
      args.push('-vf', 'yadif');
    }
    args.push(
      '-c:a',
      'libopus',
      '-b:a',
      '96k',
      '-cluster_time_limit',
      '200',
      '-f',
      'webm',
      'pipe:1'
    );

    const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
    this.resetV4l2AudioTap();
    const proc = spawn(ffmpegBin, args, { shell: false });
    this.previewProcess = proc;
    proc.stdout.on('data', (chunk: Buffer) => {
      for (const listener of this.v4l2StreamClients) {
        listener(chunk);
      }
      this.feedV4l2AudioTap(chunk);
    });
    proc.stderr.on('data', (d: Buffer) => {
      const line = d.toString('utf8').trim();
      if (line) {
        this.emit('preview-log', line);
      }
    });
    proc.on('close', () => {
      if (this.previewProcess === proc) {
        this.previewProcess = null;
      }
      this.resetV4l2AudioTap();
    });
  }

  public stopStandbyV4l2Preview(): void {
    this.previewAutoStartedForRemote = false;
    if (this.previewProcess) {
      try {
        this.previewProcess.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.previewProcess = null;
    }
  }

  public getHardwarePreviewStatus(): {
    previewActive: boolean;
    autoStartedForRemote: boolean;
    videoDevice: string | null;
    audioDevice: string | null;
    audioBackend: 'pulse' | 'alsa' | 'avfoundation' | 'dshow';
    rokuMode: 'none' | 'v4l2-webm' | 'pipe-av';
    browserStreamRecent: boolean;
  } {
    return {
      previewActive: Boolean(this.previewProcess),
      autoStartedForRemote: this.previewAutoStartedForRemote,
      videoDevice: this.lastHardwareVideoDevice,
      audioDevice: this.lastHardwareAudioDevice,
      audioBackend: this.lastHardwareAudioBackend,
      rokuMode: this.rokuHlsMode,
      browserStreamRecent: Date.now() - this.lastBrowserFrameAt < 3000,
    };
  }

  private async ensureStandbyJpeg(): Promise<Buffer> {
    if (this.rokuStandbyJpeg) return this.rokuStandbyJpeg;
    try {
      const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
      const generated = await new Promise<Buffer | null>((resolve) => {
        const proc = spawn(
          ffmpegBin,
          [
            '-hide_banner',
            '-loglevel',
            'error',
            '-f',
            'lavfi',
            '-i',
            'color=c=#0b0d10:s=848x480',
            '-frames:v',
            '1',
            '-f',
            'image2',
            '-vcodec',
            'mjpeg',
            'pipe:1',
          ],
          { shell: false }
        );
        const chunks: Buffer[] = [];
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve(null);
        }, 2000);
        proc.stdout.on('data', (c: Buffer) => chunks.push(c));
        proc.on('error', () => {
          clearTimeout(timer);
          resolve(null);
        });
        proc.on('close', () => {
          clearTimeout(timer);
          resolve(chunks.length > 0 ? Buffer.concat(chunks) : null);
        });
      });
      if (generated && generated.length > 32) {
        this.rokuStandbyJpeg = generated;
        return generated;
      }
    } catch {
      // ignore
    }
    return this.getLatestPreviewJpeg();
  }

  private getRokuFrameJpeg(): Buffer {
    if (this.latestPreviewJpeg && Date.now() - this.lastRemoteFrameAt < 15000) {
      return this.latestPreviewJpeg;
    }
    return this.rokuStandbyJpeg || this.getLatestPreviewJpeg();
  }

  private tickRokuMonitor(): void {
    const active = this.isRokuViewerActive();
    if (this.rokuWasActive && !active) {
      this.rokuWasActive = false;
      this.stopRokuHls();
      this.stopAudioWorkersIfIdle();
      this.emit('remote-viewer-change', this.isRemotePreviewRequested());
      this.emit('remote-audio-change', this.isRemoteAudioRequested());
      if (
        this.previewAutoStartedForRemote &&
        !this.isRemotePreviewRequested() &&
        !this.isRemoteAudioRequested()
      ) {
        this.stopStandbyV4l2Preview();
      }
    } else if (active) {
      this.rokuWasActive = true;
    }
  }

  public markRokuViewerActive(): void {
    const prevPreview = this.isRemotePreviewRequested();
    const prevAudio = this.isRemoteAudioRequested();
    this.lastRokuViewerAt = Date.now();
    this.rokuWasActive = true;
    if (!prevPreview) {
      this.emit('remote-viewer-change', true);
    }
    if (!prevAudio) {
      this.emit('remote-audio-change', true);
    }
    if (
      !this.isBusy() &&
      !this.previewProcess &&
      Date.now() - this.lastBrowserFrameAt > 2500
    ) {
      void this.ensureAutoHardwarePreviewForRemote().then(() => {
        if (this.isRokuViewerActive()) {
          void this.ensureRokuHlsActive();
        }
      });
      return;
    }
    void this.ensureRokuHlsActive();
  }

  public async ensureRemoteHardwarePreview(): Promise<void> {
    this.notifyRemoteSnapshotPoll();
    await this.ensureAutoHardwarePreviewForRemote();
  }

  private async ensureAutoHardwarePreviewForRemote(): Promise<void> {
    if (
      this.rokuAutoPreviewStarting ||
      this.isBusy() ||
      this.previewProcess ||
      Date.now() - this.lastBrowserFrameAt <= 2500
    ) {
      return;
    }
    this.rokuAutoPreviewStarting = true;
    try {
      const [videos, audios] = await Promise.all([
        listLinuxVideoDevices(),
        listLinuxAudioDevices(),
      ]);
      if (
        videos.length === 0 ||
        this.isBusy() ||
        this.previewProcess ||
        Date.now() - this.lastBrowserFrameAt <= 2500
      ) {
        return;
      }
      const chosenVideo =
        (this.lastHardwareVideoDevice &&
          videos.find((v) => v.device === this.lastHardwareVideoDevice)?.device) ||
        videos[0].device;

      let chosenAudioId: string | undefined;
      let chosenBackend: 'pulse' | 'alsa' | 'avfoundation' | 'dshow' = 'pulse';

      if (this.lastHardwareAudioDevice) {
        const matched = audios.find((a) => a.id === this.lastHardwareAudioDevice);
        chosenAudioId = this.lastHardwareAudioDevice;
        chosenBackend = matched ? matched.backend : this.lastHardwareAudioBackend;
      } else if (audios.length > 0) {
        const preferred =
          audios.find((a) =>
            /usb|capture|hdmi|av|elgato|cam|macro|line|digital audio/i.test(a.label)
          ) || audios[0];
        chosenAudioId = preferred.id;
        chosenBackend = preferred.backend;
      }

      await this.startStandbyV4l2Preview(
        chosenVideo,
        chosenAudioId,
        chosenBackend,
        true
      );
      // Give ffmpeg briefly to emit the WebM EBML/Tracks init header before starting HLS
      const waitEnd = Date.now() + 1200;
      while (!this.v4l2WebmInitSegment && Date.now() < waitEnd && this.previewProcess) {
        await new Promise((r) => setTimeout(r, 40));
      }
    } catch {
      // ignore if capture card busy or absent
    } finally {
      this.rokuAutoPreviewStarting = false;
    }
  }

  public stopRokuHls(): void {
    this.rokuHlsMode = 'none';
    this.rokuHlsNeedsCluster = false;
    if (this.rokuVideoTimer) {
      clearInterval(this.rokuVideoTimer);
      this.rokuVideoTimer = null;
    }
    if (this.rokuAudioKeepaliveTimer) {
      clearInterval(this.rokuAudioKeepaliveTimer);
      this.rokuAudioKeepaliveTimer = null;
    }
    if (this.rokuVideoSock) {
      try {
        this.rokuVideoSock.destroy();
      } catch {
        // ignore
      }
      this.rokuVideoSock = null;
    }
    if (this.rokuAudioSock) {
      try {
        this.rokuAudioSock.destroy();
      } catch {
        // ignore
      }
      this.rokuAudioSock = null;
    }
    if (this.rokuVideoSrv) {
      try {
        this.rokuVideoSrv.close();
      } catch {
        // ignore
      }
      this.rokuVideoSrv = null;
    }
    if (this.rokuAudioSrv) {
      try {
        this.rokuAudioSrv.close();
      } catch {
        // ignore
      }
      this.rokuAudioSrv = null;
    }
    if (this.rokuHlsProc) {
      try {
        this.rokuHlsProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      const dying = this.rokuHlsProc;
      setTimeout(() => {
        if (dying.exitCode === null && !dying.killed) {
          try {
            dying.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 1200);
      this.rokuHlsProc = null;
    }
    if (this.rokuHlsDir && fs.existsSync(this.rokuHlsDir)) {
      try {
        fs.rmSync(this.rokuHlsDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }

  private async ensureRokuHlsActive(): Promise<void> {
    if (!this.isRokuViewerActive() || this.rokuHlsStarting) return;

    const wantV4l2Mode = Boolean(
      this.v4l2WebmInitSegment && Date.now() - this.lastBrowserFrameAt > 1200
    );
    const targetMode: 'v4l2-webm' | 'pipe-av' = wantV4l2Mode
      ? 'v4l2-webm'
      : 'pipe-av';

    if (this.rokuHlsProc && this.rokuHlsMode === targetMode) {
      return;
    }

    this.rokuHlsStarting = true;
    try {
      this.stopRokuHls();
      if (!this.isRokuViewerActive()) return;

      const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
      const dir = path.join(os.tmpdir(), `deckwrite_roku_hls_${process.pid}`);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      this.rokuHlsDir = dir;

      const segPattern = path.join(dir, 'seg_%05d.ts');
      const playlistPath = path.join(dir, 'stream.m3u8');

      const commonEncodeArgs = [
        '-vf',
        'scale=848:480:flags=fast_bilinear,format=yuv420p',
        '-pix_fmt',
        'yuv420p',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-tune',
        'zerolatency',
        '-profile:v',
        'main',
        '-level',
        '3.1',
        '-r',
        '30',
        '-g',
        '30',
        '-keyint_min',
        '30',
        '-sc_threshold',
        '0',
        '-b:v',
        '2000k',
        '-maxrate',
        '2400k',
        '-bufsize',
        '2400k',
        '-af',
        'aresample=async=1:first_pts=0',
        '-c:a',
        'aac',
        '-profile:a',
        'aac_low',
        '-b:a',
        '128k',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-f',
        'hls',
        '-hls_time',
        '1',
        '-hls_list_size',
        '6',
        '-hls_flags',
        'delete_segments+omit_endlist+temp_file',
        '-hls_segment_filename',
        segPattern,
        playlistPath,
      ];

      if (targetMode === 'v4l2-webm' && this.v4l2WebmInitSegment) {
        const proc = spawn(
          ffmpegBin,
          [
            '-hide_banner',
            '-loglevel',
            'warning',
            '-fflags',
            '+nobuffer',
            '-probesize',
            '32768',
            '-analyzeduration',
            '250000',
            '-f',
            'webm',
            '-i',
            'pipe:0',
            ...commonEncodeArgs,
          ],
          { shell: false }
        );
        this.rokuHlsProc = proc;
        this.rokuHlsMode = 'v4l2-webm';
        this.rokuHlsNeedsCluster = true;
        if (proc.stdin && proc.stdin.writable) {
          proc.stdin.write(this.v4l2WebmInitSegment);
        }
        proc.stderr?.on('data', (d: Buffer) => {
          const line = d.toString('utf8').trim();
          if (line) this.emit('preview-log', `[Roku HLS] ${line}`);
        });
        proc.on('error', () => {
          if (this.rokuHlsProc === proc) {
            this.rokuHlsProc = null;
            this.rokuHlsMode = 'none';
          }
        });
        proc.on('close', () => {
          if (this.rokuHlsProc === proc) {
            this.rokuHlsProc = null;
            this.rokuHlsMode = 'none';
          }
        });
      } else {
        await this.ensureStandbyJpeg();
        if (!this.isRokuViewerActive()) return;

        const vSrv = net.createServer((sock) => {
          sock.setNoDelay(true);
          this.rokuVideoSock = sock;
          sock.on('error', () => {});
          sock.on('close', () => {
            if (this.rokuVideoSock === sock) this.rokuVideoSock = null;
          });
        });
        const aSrv = net.createServer((sock) => {
          sock.setNoDelay(true);
          this.rokuAudioSock = sock;
          this.rokuLastAudioChunkAt = Date.now();
          try {
            sock.write(Buffer.alloc(1764));
          } catch {
            // ignore
          }
          sock.on('error', () => {});
          sock.on('close', () => {
            if (this.rokuAudioSock === sock) this.rokuAudioSock = null;
          });
        });

        await new Promise<void>((resolve) => {
          vSrv.listen(0, '127.0.0.1', () => {
            aSrv.listen(0, '127.0.0.1', () => resolve());
          });
        });

        this.rokuVideoSrv = vSrv;
        this.rokuAudioSrv = aSrv;
        const vAddr = vSrv.address() as net.AddressInfo;
        const aAddr = aSrv.address() as net.AddressInfo;

        const proc = spawn(
          ffmpegBin,
          [
            '-hide_banner',
            '-loglevel',
            'warning',
            '-fflags',
            '+nobuffer+genpts',
            '-probesize',
            '32768',
            '-analyzeduration',
            '100000',
            '-use_wallclock_as_timestamps',
            '1',
            '-f',
            'mjpeg',
            '-framerate',
            '30',
            '-i',
            `tcp://127.0.0.1:${vAddr.port}`,
            '-use_wallclock_as_timestamps',
            '1',
            '-f',
            's16le',
            '-ar',
            '22050',
            '-ac',
            '1',
            '-i',
            `tcp://127.0.0.1:${aAddr.port}`,
            ...commonEncodeArgs,
          ],
          { shell: false }
        );
        this.rokuHlsProc = proc;
        this.rokuHlsMode = 'pipe-av';
        this.rokuLastAudioChunkAt = Date.now();

        this.rokuVideoTimer = setInterval(() => {
          const sock = this.rokuVideoSock;
          if (!sock || sock.destroyed || !sock.writable) return;
          if (sock.writableLength > 256 * 1024) return;
          try {
            sock.write(this.getRokuFrameJpeg());
          } catch {
            // ignore
          }
        }, 33);

        const silence40ms = Buffer.alloc(1764);
        this.rokuAudioKeepaliveTimer = setInterval(() => {
          const sock = this.rokuAudioSock;
          if (!sock || sock.destroyed || !sock.writable) return;
          if (Date.now() - this.rokuLastAudioChunkAt < 65) return;
          if (sock.writableLength > 32768) return;
          try {
            this.rokuLastAudioChunkAt = Date.now();
            sock.write(silence40ms);
          } catch {
            // ignore
          }
        }, 40);

        proc.stderr?.on('data', (d: Buffer) => {
          const line = d.toString('utf8').trim();
          if (line) this.emit('preview-log', `[Roku HLS] ${line}`);
        });
        proc.on('error', () => {
          if (this.rokuHlsProc === proc) {
            this.stopRokuHls();
          }
        });
        proc.on('close', () => {
          if (this.rokuHlsProc === proc) {
            this.stopRokuHls();
          }
        });
      }
    } catch {
      this.stopRokuHls();
    } finally {
      this.rokuHlsStarting = false;
    }
  }

  public async readRokuPlaylist(): Promise<string | null> {
    this.markRokuViewerActive();
    const startMs = Date.now();
    const deadline = startMs + 7500;
    while (Date.now() < deadline) {
      if (this.rokuHlsDir) {
        const m3u8Path = path.join(this.rokuHlsDir, 'stream.m3u8');
        if (fs.existsSync(m3u8Path)) {
          try {
            const content = fs.readFileSync(m3u8Path, 'utf8');
            const segMatches = content.match(/#EXTINF:/g);
            const segCount = segMatches ? segMatches.length : 0;
            // Prefer >= 2 segments for smooth Roku HLS demuxing, or >= 1 after 3.2s
            if (
              (segCount >= 2 || (segCount >= 1 && Date.now() - startMs > 3200)) &&
              content.includes('.ts')
            ) {
              return content;
            }
          } catch {
            // retry briefly while temp_file swaps
          }
        }
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    return null;
  }

  public readRokuSegment(segmentName: string): Buffer | null {
    this.markRokuViewerActive();
    if (!/^seg_\d{5}\.ts$/.test(segmentName) || !this.rokuHlsDir) {
      return null;
    }
    const segPath = path.join(this.rokuHlsDir, segmentName);
    if (!fs.existsSync(segPath)) return null;
    try {
      return fs.readFileSync(segPath);
    } catch {
      return null;
    }
  }

  public async formatDiscOnly(
    drive: string,
    formatMode: FormatMode
  ): Promise<{ success: boolean; output: string }> {
    if (this.isBusy()) {
      throw new Error('Cannot format disc while a recording or burn job is active.');
    }
    const validDrive = validateOpticalDevice(drive);
    const output = await this.runFormatStep(validDrive, formatMode);
    this.preFormattedDrives.add(validDrive);
    this.state.preFormattedDrives = Array.from(this.preFormattedDrives);
    this.emit('state', this.getState());
    return { success: true, output };
  }

  public async ejectDisc(drive: string): Promise<void> {
    if (this.isBusy()) {
      throw new Error('Cannot eject disc while a job is active.');
    }
    const validDrive = validateOpticalDevice(drive);
    const hostOs = getHostOs();
    if (hostOs === 'darwin') {
      const idx = parseDrutilDriveIndex(validDrive);
      const args = idx ? ['-drive', idx, 'eject'] : ['eject'];
      try {
        await execFileAsync('drutil', args, { timeout: 10000 });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`macOS tray eject failed (${validDrive}): ${msg}`);
      }
    } else if (hostOs === 'win32') {
      const psScript = `
$target = ($env:DECKWRITE_DRIVE).TrimEnd('\\')
$ejected = $false
try {
  $dm = New-Object -ComObject IMAPI2.MsftDiscMaster2
  foreach ($id in $dm) {
    $rec = New-Object -ComObject IMAPI2.MsftDiscRecorder2
    $rec.InitializeDiscRecorder($id)
    $vols = @($rec.VolumePathNames | ForEach-Object { $_.TrimEnd('\\').ToUpper() })
    if ($vols -contains $target.ToUpper()) {
      $rec.EjectMedia()
      $ejected = $true
      break
    }
  }
} catch {}
if (-not $ejected) {
  try {
    $shell = New-Object -ComObject Shell.Application
    $driveItem = $shell.Namespace(17).ParseName($target + '\\')
    if ($null -ne $driveItem) {
      $driveItem.InvokeVerb('Eject')
      $ejected = $true
    }
  } catch {}
}
if (-not $ejected) {
  Write-Error "Optical drive $target not found or cannot eject"
  exit 1
}
`;
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
        {
          timeout: 12000,
          env: { ...process.env, DECKWRITE_DRIVE: validDrive },
        }
      );
    } else {
      if (!fs.existsSync(validDrive)) {
        throw new Error(`Optical drive ${validDrive} not present on this host.`);
      }
      try {
        await execFileAsync('umount', [validDrive], { timeout: 5000 });
      } catch {
        // ignore if not mounted
      }
      let ejected = false;
      let lastErr = '';
      const ejectBin = await resolveBinary('eject');
      if (ejectBin) {
        try {
          await execFileAsync(ejectBin, [validDrive], { timeout: 10000 });
          ejected = true;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      if (!ejected) {
        const udisks = await resolveBinary('udisksctl');
        if (udisks) {
          try {
            await execFileAsync(udisks, ['eject', '-b', validDrive], { timeout: 10000 });
            ejected = true;
          } catch (err) {
            lastErr = err instanceof Error ? err.message : String(err);
          }
        }
      }
      if (!ejected) {
        const py3 = await resolveBinary('python3');
        if (py3) {
          try {
            await execFileAsync(
              py3,
              [
                '-c',
                'import sys, os, fcntl; fd = os.open(sys.argv[1], os.O_RDONLY | os.O_NONBLOCK);\ntry: fcntl.ioctl(fd, 0x5309)\nfinally: os.close(fd)',
                validDrive,
              ],
              { timeout: 6000 }
            );
            ejected = true;
          } catch (err) {
            lastErr = err instanceof Error ? err.message : String(err);
          }
        }
      }
      if (!ejected) {
        throw new Error(
          lastErr
            ? `Failed to eject ${validDrive}: ${lastErr}`
            : `No eject tool installed for ${validDrive} (install eject or udisks2).`
        );
      }
    }
    this.preFormattedDrives.delete(validDrive);
    this.state.preFormattedDrives = Array.from(this.preFormattedDrives);
    this.emit('state', this.getState());
  }

  public async startJob(payload: StartJobPayload): Promise<ActiveJobState> {
    if (this.isBusy()) {
      throw new Error('A recording/burn job is already in progress.');
    }

    const validDrive = validateOpticalDevice(payload.drive);
    const volumeLabel = sanitizeVolumeLabel(payload.volumeLabel);
    const durationSeconds = Math.max(
      10,
      Math.min(36000, Math.floor(Number(payload.durationSeconds) || 7200))
    );
    const tvStandard: TvStandard = payload.tvStandard === 'pal' ? 'pal' : 'ntsc';
    const aspectRatio: AspectRatioMode =
      payload.aspectRatio === '4:3' ? '4:3' : '16:9';
    const formatMode: FormatMode =
      payload.formatMode === 'full' ? 'full' : 'quick';
    const qualityMode: QualityMode =
      payload.qualityMode === 'lock-235'
        ? 'lock-235'
        : payload.qualityMode === 'fixed-2500'
        ? 'fixed-2500'
        : 'adaptive-235';
    const captureEngine: CaptureEngineMode =
      payload.captureEngine === 'linux-v4l2' ? 'linux-v4l2' : 'browser-stream';

    const plan = planDiscBitrates(durationSeconds, qualityMode);

    let validVideoDev: string | undefined;
    let validAudioDev: string | undefined;
    if (captureEngine === 'linux-v4l2') {
      if (!payload.linuxVideoDevice) {
        throw new Error('Select a direct capture video device.');
      }
      validVideoDev = validateVideoDevice(payload.linuxVideoDevice);
      if (payload.linuxAudioDevice) {
        validAudioDev = validateAudioDeviceId(payload.linuxAudioDevice);
      }
    }

    // Stop standby preview if using direct capture so recording process opens hardware cleanly
    if (captureEngine === 'linux-v4l2') {
      this.lastHardwareVideoDevice = validVideoDev ?? null;
      this.lastHardwareAudioDevice = validAudioDev ?? null;
      this.lastHardwareAudioBackend = payload.linuxAudioBackend || 'pulse';
      this.stopStandbyV4l2Preview();
    }

    const jobId = `dvd_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const tmpRoot = path.resolve(os.tmpdir());
    const jobDir = path.resolve(tmpRoot, `deckwrite_${jobId}`);
    const isWin = getHostOs() === 'win32';
    const normJob = isWin ? jobDir.toLowerCase() : jobDir;
    const normRoot = isWin ? (tmpRoot + path.sep).toLowerCase() : tmpRoot + path.sep;
    if (!normJob.startsWith(normRoot)) {
      throw new Error('Unsafe temp directory path.');
    }
    fs.mkdirSync(jobDir, { recursive: true });
    this.jobDir = jobDir;
    this.abortRequested = false;

    const tempMpgPath = path.join(jobDir, 'recording.mpg');
    const skipFormat = this.preFormattedDrives.has(validDrive);
    this.preFormattedDrives.delete(validDrive);

    this.state = {
      jobId,
      phase: skipFormat ? 'recording' : 'formatting',
      captureEngine,
      drive: validDrive,
      volumeLabel,
      tvStandard,
      aspectRatio,
      formatMode,
      skipFormat,
      preFormattedDrives: Array.from(this.preFormattedDrives),
      qualityMode,
      videoBitrateKbps: plan.videoBitrateKbps,
      audioBitrateKbps: plan.audioBitrateKbps,
      browserVideoDeviceId: payload.browserVideoDeviceId,
      browserAudioDeviceId: payload.browserAudioDeviceId,
      durationSeconds,
      elapsedSeconds: 0,
      remainingSeconds: durationSeconds,
      startedAt: new Date().toISOString(),
      recordingStartedAt: null,
      tempMpgPath,
      tempMpgBytes: 0,
      tempMpgDeleted: false,
      burnProgressPct: null,
      authorProgressPct: null,
      errorMessage: null,
      logs: [],
    };
    this.emit('state', this.getState());

    // Run full pipeline asynchronously
    void this.executePipeline({
      jobId,
      jobDir,
      tempMpgPath,
      validDrive,
      volumeLabel,
      tvStandard,
      aspectRatio,
      formatMode,
      skipFormat,
      qualityMode,
      videoBitrateKbps: plan.videoBitrateKbps,
      audioBitrateKbps: plan.audioBitrateKbps,
      baselineGb: plan.baselineBytes / 1_000_000_000,
      adapted: plan.adapted,
      durationSeconds,
      captureEngine,
      validVideoDev,
      validAudioDev,
      audioBackend: payload.linuxAudioBackend || 'pulse',
      browserMimeType: payload.browserMimeType,
      cpuProfile: payload.cpuProfile === 'legacy-fast' ? 'legacy-fast' : 'standard',
    });

    return this.getState();
  }

  public stopRecordingEarly(): void {
    if (this.state.phase === 'recording' && this.stopRecordingResolver) {
      this.appendLog('info', 'Manual stop requested — closing MPG stream and proceeding to DVD authoring.');
      this.stopRecordingResolver();
    }
  }

  public abortJob(): void {
    if (!this.isBusy()) return;
    this.abortRequested = true;
    this.appendLog('error', 'Abort requested by operator.');
    if (this.recordingTimer) {
      clearTimeout(this.recordingTimer);
      this.recordingTimer = null;
    }
    const targetProc = this.activeChild;
    if (targetProc) {
      try {
        targetProc.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (targetProc.exitCode === null && !targetProc.killed) {
          try {
            targetProc.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 2500);
    }
    if (this.stopRecordingResolver) {
      this.stopRecordingResolver();
    }
  }

  private async executePipeline(opts: {
    jobId: string;
    jobDir: string;
    tempMpgPath: string;
    validDrive: string;
    volumeLabel: string;
    tvStandard: TvStandard;
    aspectRatio: AspectRatioMode;
    formatMode: FormatMode;
    skipFormat: boolean;
    qualityMode: QualityMode;
    videoBitrateKbps: number;
    audioBitrateKbps: number;
    baselineGb: number;
    adapted: boolean;
    durationSeconds: number;
    captureEngine: CaptureEngineMode;
    validVideoDev?: string;
    validAudioDev?: string;
    audioBackend: 'pulse' | 'alsa' | 'avfoundation' | 'dshow';
    browserMimeType?: string;
    cpuProfile: CpuProfile;
  }): Promise<void> {
    let recordedBytes = 0;

    try {
      // Phase 1: Format DVD-RW beforehand (skipped if already formatted via Format Now)
      if (opts.skipFormat) {
        this.appendLog(
          'info',
          `Step 1/5: Pre-format detected for ${opts.validDrive} — skipping dvd+rw-format and starting Record & Burn directly.`,
          'recording'
        );
      } else {
        this.setPhase('formatting');
        this.appendLog(
          'info',
          `Step 1/5: Formatting DVD-RW in ${opts.validDrive} (${opts.formatMode} mode)...`
        );
        await this.runFormatStep(opts.validDrive, opts.formatMode);
        if (this.abortRequested) throw new Error('Job aborted during formatting.');
      }

      // Phase 2: Real-Time MPG Recording (adaptive 2.35 GB target or configured bitrate)
      this.setPhase('recording');
      this.state.recordingStartedAt = new Date().toISOString();
      const vStr = formatVideoKbps(opts.videoBitrateKbps);
      if (opts.adapted) {
        this.appendLog(
          'info',
          `Adaptive 2.35 GB Quality (${opts.qualityMode}): baseline ${opts.baselineGb.toFixed(2)} GB -> adapted to ${vStr} kbps MPEG-2 video / ${opts.audioBitrateKbps} kbps AC-3 audio (min 0500k / 64k).`
        );
      }
      this.appendLog(
        'info',
        `Step 2/5: Recording real-time ${opts.tvStandard.toUpperCase()} DVD MPG (${vStr} kbps MPEG-2 / ${opts.audioBitrateKbps} kbps AC-3) for ${opts.durationSeconds}s -> ${opts.tempMpgPath}`
      );
      this.emit('state', this.getState());

      await this.runRecordingStep(opts);
      if (this.abortRequested) throw new Error('Job aborted during recording.');

      if (!fs.existsSync(opts.tempMpgPath)) {
        throw new Error('Temporary MPG file was not produced by ffmpeg.');
      }
      recordedBytes = fs.statSync(opts.tempMpgPath).size;
      this.state.tempMpgBytes = recordedBytes;
      if (recordedBytes < 1024) {
        throw new Error('Recorded MPG file is empty (< 1 KB). Check input video/audio capture.');
      }
      this.appendLog(
        'info',
        `Recording finished cleanly (${(recordedBytes / (1024 * 1024)).toFixed(2)} MB). Live preview remains active.`
      );

      // Phase 3: Automatic DVD-Video Authoring (dvdauthor) + Pre-burn < 2.35 GB adaptive check
      this.setPhase('authoring');
      this.state.authorProgressPct = 5;

      if (
        opts.qualityMode !== 'fixed-2500' &&
        recordedBytes < TARGET_DISC_BYTES - 70_000_000
      ) {
        const actualDur = await this.probeDurationSeconds(
          opts.tempMpgPath,
          Math.max(10, this.state.elapsedSeconds || opts.durationSeconds)
        );
        const postPlan = planDiscBitrates(actualDur, opts.qualityMode);
        if (postPlan.videoBitrateKbps > opts.videoBitrateKbps * 1.15) {
          this.appendLog(
            'info',
            `Recorded MPG (${(recordedBytes / 1_000_000_000).toFixed(2)} GB) is under 2.35 GB — adapting to ${formatVideoKbps(postPlan.videoBitrateKbps)} kbps video / ${postPlan.audioBitrateKbps} kbps AC-3 before DVD authoring...`
          );
          recordedBytes = await this.adaptMpgBeforeAuthoring({
            mpgPath: opts.tempMpgPath,
            jobDir: opts.jobDir,
            tvStandard: opts.tvStandard,
            aspectRatio: opts.aspectRatio,
            cpuProfile: opts.cpuProfile,
            videoBitrateKbps: postPlan.videoBitrateKbps,
            audioBitrateKbps: postPlan.audioBitrateKbps,
          });
          this.state.videoBitrateKbps = postPlan.videoBitrateKbps;
          this.state.audioBitrateKbps = postPlan.audioBitrateKbps;
          this.state.tempMpgBytes = recordedBytes;
          this.emit('state', this.getState());
          if (this.abortRequested) throw new Error('Job aborted during adaptive quality pass.');
        }
      }

      this.state.authorProgressPct = 15;
      const dvdImageDir = path.join(opts.jobDir, 'DVD_IMAGE');
      this.appendLog(
        'info',
        `Step 3/5: Authoring DVD-Video VIDEO_TS structure with dvdauthor (${opts.tvStandard.toUpperCase()}, ${opts.aspectRatio})...`
      );
      await this.runDvdAuthorStep(
        opts.tempMpgPath,
        dvdImageDir,
        opts.jobDir,
        opts.tvStandard,
        opts.aspectRatio,
        this.state.elapsedSeconds || opts.durationSeconds
      );
      this.state.authorProgressPct = 100;
      if (this.abortRequested) throw new Error('Job aborted during authoring.');

      // Phase 4: Burn & Finalize Disc
      this.setPhase('burning');
      this.state.burnProgressPct = 0;
      const burnerLabel =
        getHostOs() === 'win32'
          ? 'Windows IMAPI2 / growisofs'
          : getHostOs() === 'darwin'
          ? 'macOS hdiutil'
          : 'growisofs -dvd-compat';
      this.appendLog(
        'info',
        `Step 4/5: Burning & finalizing DVD-Video disc on ${opts.validDrive} via ${burnerLabel}...`
      );
      await this.runBurnStep(opts.validDrive, opts.volumeLabel, dvdImageDir);
      if (this.abortRequested) throw new Error('Job aborted during burn.');

      // Phase 5: Delete temporary MPG & staging folder
      this.setPhase('cleaning');
      this.appendLog(
        'info',
        `Step 5/5: Deleting temporary MPG file (${opts.tempMpgPath}) and staging directory...`
      );
      await this.cleanupTempDir(opts.jobDir, opts.tempMpgPath);
      this.state.tempMpgDeleted = !fs.existsSync(opts.tempMpgPath);
      this.state.tempMpgBytes = 0;

      this.setPhase('completed');
      this.appendLog(
        'info',
        `Disc burned, finalized for standalone DVD players, and temporary MPG deleted.`
      );

      this.recordHistory({
        jobId: opts.jobId,
        volumeLabel: opts.volumeLabel,
        drive: opts.validDrive,
        tvStandard: opts.tvStandard,
        durationSeconds: this.state.elapsedSeconds || opts.durationSeconds,
        recordedBytes,
        tempMpgDeleted: this.state.tempMpgDeleted,
        status: 'completed',
        startedAt: this.state.startedAt || new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        summary: `Burned & finalized on ${opts.validDrive}; temp MPG deleted.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.state.errorMessage = msg;
      this.appendLog('error', msg);
      // Clean up temporary directory if it exists to avoid stranding large temp MPGs on failure/abort
      if (this.jobDir && fs.existsSync(this.jobDir)) {
        try {
          await this.cleanupTempDir(this.jobDir, opts.tempMpgPath);
          this.state.tempMpgDeleted = !fs.existsSync(opts.tempMpgPath);
          this.appendLog('info', 'Temporary staging files cleaned up.');
        } catch {
          // ignore
        }
      }
      this.setPhase(this.abortRequested ? 'cancelled' : 'error');
      this.recordHistory({
        jobId: opts.jobId,
        volumeLabel: opts.volumeLabel,
        drive: opts.validDrive,
        tvStandard: opts.tvStandard,
        durationSeconds: this.state.elapsedSeconds,
        recordedBytes,
        tempMpgDeleted: this.state.tempMpgDeleted,
        status: this.abortRequested ? 'cancelled' : 'failed',
        startedAt: this.state.startedAt || new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        summary: msg,
      });
    } finally {
      if (this.recordingTimer) {
        clearTimeout(this.recordingTimer);
        this.recordingTimer = null;
      }
      if (this.sizePollTimer) {
        clearInterval(this.sizePollTimer);
        this.sizePollTimer = null;
      }
      this.activeChild = null;
      this.stopRecordingResolver = null;
      this.jobDir = null;
    }
  }

  private recordHistory(record: CompletedJobRecord): void {
    this.history.unshift(record);
    if (this.history.length > 50) {
      this.history = this.history.slice(0, 50);
    }
    this.saveHistory();
    this.emit('history', this.getHistory());
  }

  private async runFormatStep(
    drive: string,
    formatMode: FormatMode
  ): Promise<string> {
    const hostOs = getHostOs();

    if (hostOs === 'darwin') {
      if (drive.startsWith('/dev/disk')) {
        try {
          await execFileAsync('diskutil', ['unmountDisk', drive], { timeout: 6000 });
          this.appendLog('info', `Unmounted ${drive} before erasing.`);
        } catch {
          // ignore
        }
      }
      const media = await inspectDiscMedia(drive);
      if (/No disc inserted/i.test(media.mediaStatus)) {
        throw new Error(`No disc inserted (${drive}). Insert a DVD-RW / DVD+RW disc.`);
      }
      const idx = parseDrutilDriveIndex(drive);
      const args = idx
        ? ['-drive', idx, 'erase', formatMode === 'full' ? 'full' : 'quick']
        : ['erase', formatMode === 'full' ? 'full' : 'quick'];
      this.appendLog('info', `Executing: drutil ${args.join(' ')}`);
      return await new Promise<string>((resolve, reject) => {
        const proc = spawn('drutil', args, { shell: false });
        this.activeChild = proc;
        let combined = '';
        proc.stdout.on('data', (d: Buffer) => {
          const t = d.toString('utf8');
          combined += t;
          this.appendLog('stdout', t);
        });
        proc.stderr.on('data', (d: Buffer) => {
          const t = d.toString('utf8');
          combined += t;
          this.appendLog('stderr', t);
        });
        proc.on('error', (err) => reject(new Error(`drutil erase failed: ${err.message}`)));
        proc.on('close', (code) => {
          this.activeChild = null;
          if (code === 0) {
            resolve(combined);
          } else if (/DVD\+RW/i.test(media.mediaStatus)) {
            this.appendLog('info', 'DVD+RW random-access disc ready for direct overwrite.');
            resolve(combined || 'DVD+RW ready');
          } else {
            reject(new Error(`drutil erase exited with code ${code}. Ensure a writable DVD-RW is inserted.`));
          }
        });
      });
    }

    if (hostOs === 'win32') {
      this.appendLog('info', `Executing Windows IMAPI2 erase on ${drive} (${formatMode})...`);
      const psScript = `
$target = ($env:DECKWRITE_DRIVE).TrimEnd('\\')
$fullErase = ($env:DECKWRITE_FULL -eq '1')
$dm = New-Object -ComObject IMAPI2.MsftDiscMaster2
$found = $false
foreach ($id in $dm) {
  $rec = New-Object -ComObject IMAPI2.MsftDiscRecorder2
  $rec.InitializeDiscRecorder($id)
  $vols = @($rec.VolumePathNames | ForEach-Object { $_.TrimEnd('\\').ToUpper() })
  if ($vols -contains $target.ToUpper()) {
    $found = $true
    $fmt = New-Object -ComObject IMAPI2.MsftDiscFormat2Data
    $fmt.Recorder = $rec
    $mediaType = [int]$fmt.CurrentPhysicalMediaType
    # 10=DVD+RW, 19=DVD+RW DL: random-access overwriteable (no erase needed)
    if ($mediaType -eq 10 -or $mediaType -eq 19) {
      Write-Output "DVD+RW media ready for overwrite on $target"
      exit 0
    }
    $eraser = New-Object -ComObject IMAPI2.MsftDiscFormat2Erase
    $eraser.Recorder = $rec
    $eraser.ClientName = 'DeckWrite'
    $eraser.FullErase = $fullErase
    $eraser.EraseMedia()
    Write-Output "Formatted RW disc on $target"
    exit 0
  }
}
if (-not $found) { Write-Error "Optical drive $target not found"; exit 1 }
`;
      return await new Promise<string>((resolve, reject) => {
        const proc = spawn(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
          {
            shell: false,
            env: {
              ...process.env,
              DECKWRITE_DRIVE: drive,
              DECKWRITE_FULL: formatMode === 'full' ? '1' : '0',
            },
          }
        );
        this.activeChild = proc;
        let combined = '';
        proc.stdout.on('data', (d: Buffer) => {
          const t = d.toString('utf8');
          combined += t;
          this.appendLog('stdout', t);
        });
        proc.stderr.on('data', (d: Buffer) => {
          const t = d.toString('utf8');
          combined += t;
          this.appendLog('stderr', t);
        });
        proc.on('error', (err) => reject(new Error(`IMAPI2 format failed: ${err.message}`)));
        proc.on('close', (code) => {
          this.activeChild = null;
          if (code === 0) resolve(combined);
          else reject(new Error(`Windows disc format failed (exit ${code}). Insert a DVD-RW/DVD+RW disc.`));
        });
      });
    }

    // Linux: Attempt umount first in case Debian desktop automounted the RW disc
    try {
      await execFileAsync('umount', [drive], { timeout: 5000 });
      this.appendLog('info', `Unmounted ${drive} before formatting.`);
    } catch {
      // Not mounted — expected
    }

    const media = await inspectDiscMedia(drive);
    if (/No disc inserted|Device node not present/i.test(media.mediaStatus)) {
      throw new Error(`${media.mediaStatus} (${drive}). Insert a DVD-RW / DVD+RW disc.`);
    }

    const isSequentialDvdrw = /Sequential/i.test(media.rawInfo);
    const args: string[] = [];
    if (isSequentialDvdrw) {
      args.push(formatMode === 'full' ? '-blank=full' : '-blank', drive);
    } else {
      args.push(formatMode === 'full' ? '-force=full' : '-force', drive);
    }

    const formatBin = await resolveBinaryOrDefault('dvd+rw-format');
    this.appendLog('info', `Executing: dvd+rw-format ${args.join(' ')}`);

    return await new Promise<string>((resolve, reject) => {
      const proc = spawn(formatBin, args, { shell: false });
      this.activeChild = proc;
      let combined = '';

      proc.stdout.on('data', (d: Buffer) => {
        const text = d.toString('utf8');
        combined += text;
        this.appendLog('stdout', text);
      });
      proc.stderr.on('data', (d: Buffer) => {
        const text = d.toString('utf8');
        combined += text;
        this.appendLog('stderr', text);
      });
      proc.on('error', (err) => {
        reject(new Error(`Failed to start dvd+rw-format: ${err.message}`));
      });
      proc.on('close', (code) => {
        this.activeChild = null;
        if (code === 0) {
          resolve(combined);
        } else {
          reject(
            new Error(
              `dvd+rw-format exited with code ${code}. Ensure a writable DVD-RW/DVD+RW disc is inserted.`
            )
          );
        }
      });
    });
  }

  private async runRecordingStep(opts: {
    tempMpgPath: string;
    tvStandard: TvStandard;
    aspectRatio: AspectRatioMode;
    videoBitrateKbps: number;
    audioBitrateKbps: number;
    durationSeconds: number;
    captureEngine: CaptureEngineMode;
    validVideoDev?: string;
    validAudioDev?: string;
    audioBackend: 'pulse' | 'alsa' | 'avfoundation' | 'dshow';
    browserMimeType?: string;
    cpuProfile: CpuProfile;
  }): Promise<void> {
    const hostOs = getHostOs();
    const targetPreset = opts.tvStandard === 'pal' ? 'pal-dvd' : 'ntsc-dvd';
    const args: string[] = ['-hide_banner', '-y'];

    if (opts.captureEngine === 'browser-stream') {
      args.push('-fflags', '+genpts');
      if (opts.browserMimeType?.includes('mp4')) {
        args.push('-f', 'mp4');
      } else if (opts.browserMimeType?.includes('matroska')) {
        args.push('-f', 'matroska');
      } else {
        args.push('-f', 'webm');
      }
      args.push('-i', 'pipe:0');
    } else if (hostOs === 'darwin') {
      args.push(
        '-f',
        'avfoundation',
        '-framerate',
        opts.tvStandard === 'pal' ? '25' : '29.97',
        '-i',
        `${opts.validVideoDev!}:${opts.validAudioDev ?? 'none'}`
      );
      if (!opts.validAudioDev) {
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
      }
      args.push('-t', String(opts.durationSeconds));
    } else if (hostOs === 'win32') {
      const dshowInput = opts.validAudioDev
        ? `video=${opts.validVideoDev!}:audio=${opts.validAudioDev}`
        : `video=${opts.validVideoDev!}`;
      args.push('-f', 'dshow', '-i', dshowInput);
      if (!opts.validAudioDev) {
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
      }
      args.push('-t', String(opts.durationSeconds));
    } else {
      args.push('-f', 'v4l2', '-i', opts.validVideoDev!);
      if (opts.validAudioDev) {
        args.push(
          '-f',
          opts.audioBackend === 'alsa' ? 'alsa' : 'pulse',
          '-i',
          opts.validAudioDev
        );
      } else {
        // Generate silent 48kHz stereo track if no audio source was attached so dvdauthor never rejects missing audio
        args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
      }
      args.push('-t', String(opts.durationSeconds));
    }

    // Output 1: DVD-Video MPEG-2 Program Stream at planned CBR video & AC-3 audio bitrates
    const vBit = `${opts.videoBitrateKbps}k`;
    const aBit = `${opts.audioBitrateKbps}k`;
    args.push(
      '-target',
      targetPreset,
      '-aspect',
      opts.aspectRatio,
      '-b:v',
      vBit,
      '-minrate',
      vBit,
      '-maxrate',
      vBit,
      '-bufsize',
      '1835k',
      '-c:a',
      'ac3',
      '-b:a',
      aBit,
      '-ar',
      '48000',
      '-ac',
      '2'
    );
    if (opts.cpuProfile === 'legacy-fast') {
      args.push('-me_method', 'epzs', '-bf', '0', '-threads', '0');
    }
    args.push(opts.tempMpgPath);

    // In direct capture mode, simultaneously output a live WebM preview stream for the browser <video> element
    if (opts.captureEngine === 'linux-v4l2') {
      const hasCombinedAudioStream =
        (hostOs === 'darwin' || hostOs === 'win32') && Boolean(opts.validAudioDev);
      args.push(
        '-map',
        '0:v',
        '-map',
        hasCombinedAudioStream ? '0:a' : '1:a',
        '-c:v',
        'libvpx',
        '-deadline',
        'realtime',
        '-cpu-used',
        '8',
        '-b:v',
        '1000k',
        '-c:a',
        'libopus',
        '-b:a',
        '96k',
        '-cluster_time_limit',
        '200',
        '-f',
        'webm',
        'pipe:1'
      );
    }

    const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
    this.appendLog('info', `Executing: ffmpeg ${args.join(' ')}`);

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegBin, args, { shell: false });
      this.activeChild = proc;
      let finished = false;

      const finishRecording = () => {
        if (finished) return;
        finished = true;
        if (this.recordingTimer) {
          clearTimeout(this.recordingTimer);
          this.recordingTimer = null;
        }
        if (opts.captureEngine === 'browser-stream') {
          try {
            if (proc.stdin && !proc.stdin.destroyed) {
              proc.stdin.end();
            }
          } catch {
            // ignore
          }
          // Safety fallback if stdin end doesn't flush ffmpeg within 6s
          setTimeout(() => {
            if (proc.exitCode === null && !proc.killed) {
              try {
                proc.kill('SIGINT');
              } catch {
                // ignore
              }
            }
          }, 6000);
        } else {
          try {
            if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
              proc.stdin.write('q\n');
            } else {
              proc.kill('SIGINT');
            }
          } catch {
            try {
              proc.kill('SIGINT');
            } catch {
              // ignore
            }
          }
          setTimeout(() => {
            if (proc.exitCode === null && !proc.killed) {
              try {
                proc.kill('SIGINT');
              } catch {
                // ignore
              }
            }
          }, 5000);
          setTimeout(() => {
            if (proc.exitCode === null && !proc.killed) {
              try {
                proc.kill('SIGTERM');
              } catch {
                // ignore
              }
            }
          }, 8500);
        }
      };

      this.stopRecordingResolver = finishRecording;

      // Exact wall-clock timer so recording automatically stops when configured duration expires
      this.recordingTimer = setTimeout(() => {
        this.appendLog(
          'info',
          `Configured duration (${opts.durationSeconds}s) reached. Stopping recording automatically.`
        );
        finishRecording();
      }, opts.durationSeconds * 1000);

      // Poll temp .mpg file size every second so UI shows real disk consumption
      this.sizePollTimer = setInterval(() => {
        try {
          if (fs.existsSync(opts.tempMpgPath)) {
            this.state.tempMpgBytes = fs.statSync(opts.tempMpgPath).size;
            this.emit('state', this.getState());
          }
        } catch {
          // ignore
        }
      }, 1000);

      if (opts.captureEngine === 'linux-v4l2') {
        this.resetV4l2AudioTap();
        proc.stdout.on('data', (chunk: Buffer) => {
          for (const listener of this.v4l2StreamClients) {
            listener(chunk);
          }
          this.feedV4l2AudioTap(chunk);
        });
      }

      proc.stderr.on('data', (d: Buffer) => {
        const line = d.toString('utf8').trim();
        if (line && !line.startsWith('frame=')) {
          this.appendLog('stderr', line);
        }
      });

      proc.on('error', (err) => {
        if (this.sizePollTimer) {
          clearInterval(this.sizePollTimer);
          this.sizePollTimer = null;
        }
        reject(new Error(`Failed to start ffmpeg: ${err.message}`));
      });

      proc.on('close', (code) => {
        if (this.recordingTimer) {
          clearTimeout(this.recordingTimer);
          this.recordingTimer = null;
        }
        if (this.sizePollTimer) {
          clearInterval(this.sizePollTimer);
          this.sizePollTimer = null;
        }
        this.activeChild = null;
        this.stopRecordingResolver = null;
        if (this.abortRequested || code === 0 || code === 255) {
          resolve();
        } else {
          reject(new Error(`ffmpeg exited unexpectedly with code ${code}.`));
        }
      });
    });
  }

  private async probeDurationSeconds(
    mpgPath: string,
    fallbackSeconds: number
  ): Promise<number> {
    try {
      const ffprobeBin = await resolveBinaryOrDefault('ffprobe');
      const { stdout } = await execFileAsync(
        ffprobeBin,
        [
          '-v',
          'error',
          '-show_entries',
          'format=duration',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          mpgPath,
        ],
        { timeout: 5000 }
      );
      const parsed = Number(stdout.trim());
      if (Number.isFinite(parsed) && parsed >= 5) {
        return Math.round(parsed);
      }
    } catch {
      // fall back to elapsed seconds
    }
    return fallbackSeconds;
  }

  private async adaptMpgBeforeAuthoring(opts: {
    mpgPath: string;
    jobDir: string;
    tvStandard: TvStandard;
    aspectRatio: AspectRatioMode;
    cpuProfile: CpuProfile;
    videoBitrateKbps: number;
    audioBitrateKbps: number;
  }): Promise<number> {
    const adaptedPath = path.join(opts.jobDir, 'recording.adapted.mpg');
    const targetPreset = opts.tvStandard === 'pal' ? 'pal-dvd' : 'ntsc-dvd';
    const vBit = `${opts.videoBitrateKbps}k`;
    const aBit = `${opts.audioBitrateKbps}k`;
    const args = [
      '-hide_banner',
      '-y',
      '-i',
      opts.mpgPath,
      '-target',
      targetPreset,
      '-aspect',
      opts.aspectRatio,
      '-b:v',
      vBit,
      '-minrate',
      vBit,
      '-maxrate',
      vBit,
      '-bufsize',
      '1835k',
      '-c:a',
      'ac3',
      '-b:a',
      aBit,
      '-ar',
      '48000',
      '-ac',
      '2',
    ];
    if (opts.cpuProfile === 'legacy-fast') {
      args.push('-me_method', 'epzs', '-bf', '0', '-threads', '0');
    }
    args.push(adaptedPath);

    const ffmpegBin = await resolveBinaryOrDefault('ffmpeg');
    this.appendLog('info', `Executing adaptive quality pass: ffmpeg ${args.join(' ')}`);

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegBin, args, { shell: false });
      this.activeChild = proc;
      proc.stderr.on('data', (d: Buffer) => {
        const line = d.toString('utf8').trim();
        if (line && !line.startsWith('frame=')) {
          this.appendLog('stderr', line);
        }
      });
      proc.on('error', (err) => {
        reject(new Error(`Adaptive ffmpeg pass failed: ${err.message}`));
      });
      proc.on('close', (code) => {
        this.activeChild = null;
        if (code === 0 && fs.existsSync(adaptedPath)) {
          resolve();
        } else {
          reject(new Error(`Adaptive ffmpeg pass exited with code ${code}.`));
        }
      });
    });

    fs.renameSync(adaptedPath, opts.mpgPath);
    return fs.statSync(opts.mpgPath).size;
  }

  private async runDvdAuthorStep(
    mpgPath: string,
    dvdImageDir: string,
    jobDir: string,
    tvStandard: TvStandard,
    aspectRatio: AspectRatioMode,
    durationSeconds: number
  ): Promise<void> {
    const chapters = buildChapterList(durationSeconds);
    const xmlPath = path.join(jobDir, 'dvdauthor.xml');
    const xmlContent = [
      `<dvdauthor dest="${dvdImageDir}">`,
      `  <vmgm />`,
      `  <titleset>`,
      `    <titles>`,
      `      <video format="${tvStandard}" aspect="${aspectRatio}" />`,
      `      <audio format="ac3" channels="2" samplerate="48khz" />`,
      `      <pgc>`,
      `        <vob file="${mpgPath}" chapters="${chapters}" />`,
      `      </pgc>`,
      `    </titles>`,
      `  </titleset>`,
      `</dvdauthor>`,
      '',
    ].join('\n');

    fs.writeFileSync(xmlPath, xmlContent, 'utf8');
    this.appendLog('info', `Generated dvdauthor.xml with chapters: ${chapters}`);

    const dvdauthorBin = await resolveBinaryOrDefault('dvdauthor');
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(dvdauthorBin, ['-x', xmlPath], {
        shell: false,
        env: {
          ...process.env,
          VIDEO_FORMAT: tvStandard,
        },
      });
      this.activeChild = proc;

      proc.stdout.on('data', (d: Buffer) => {
        this.appendLog('stdout', d.toString('utf8'));
      });
      proc.stderr.on('data', (d: Buffer) => {
        const text = d.toString('utf8');
        this.appendLog('stderr', text);
        if (/STAT:\s*fixing VOBU/i.test(text)) {
          this.state.authorProgressPct = 75;
          this.emit('state', this.getState());
        }
      });
      proc.on('error', (err) => {
        reject(new Error(`Failed to start dvdauthor: ${err.message}`));
      });
      proc.on('close', (code) => {
        this.activeChild = null;
        if (code === 0) {
          const videoTsIfo = path.join(dvdImageDir, 'VIDEO_TS', 'VIDEO_TS.IFO');
          if (!fs.existsSync(videoTsIfo)) {
            reject(
              new Error('dvdauthor finished without creating VIDEO_TS/VIDEO_TS.IFO.')
            );
            return;
          }
          // Ensure AUDIO_TS directory exists for standalone DVD player compatibility
          fs.mkdirSync(path.join(dvdImageDir, 'AUDIO_TS'), { recursive: true });
          resolve();
        } else {
          reject(new Error(`dvdauthor exited with code ${code}.`));
        }
      });
    });
  }

  private async runBurnStep(
    drive: string,
    volumeLabel: string,
    dvdImageDir: string
  ): Promise<void> {
    const hostOs = getHostOs();

    if (hostOs === 'darwin') {
      const isoPath = path.join(path.dirname(dvdImageDir), 'deckwrite_dvd.iso');
      const isoTool =
        (await resolveBinary('mkisofs')) || (await resolveBinary('genisoimage'));

      if (isoTool) {
        this.appendLog('info', `Mastering DVD-Video ISO via ${path.basename(isoTool)}...`);
        await execFileAsync(
          isoTool,
          ['-dvd-video', '-V', volumeLabel, '-o', isoPath, dvdImageDir],
          { timeout: 300000 }
        );
      } else {
        this.appendLog('info', 'Mastering UDF 1.02 DVD image via hdiutil makehybrid...');
        await execFileAsync(
          'hdiutil',
          [
            'makehybrid',
            '-udf',
            '-udf-version',
            '1.02',
            '-default-volume-name',
            volumeLabel,
            '-o',
            isoPath,
            dvdImageDir,
          ],
          { timeout: 300000 }
        );
      }

      const burnArgs = ['burn', isoPath, '-noverifyburn'];
      this.appendLog('info', `Executing: hdiutil ${burnArgs.join(' ')}`);
      await new Promise<void>((resolve, reject) => {
        const proc = spawn('hdiutil', burnArgs, { shell: false });
        this.activeChild = proc;
        const handleOutput = (stream: 'stdout' | 'stderr', d: Buffer) => {
          const text = d.toString('utf8');
          const pctMatch = text.match(/(\d+(?:\.\d+)?)%/);
          if (pctMatch) {
            this.state.burnProgressPct = Math.min(100, Number(pctMatch[1]));
            this.emit('state', this.getState());
          }
          this.appendLog(stream, text);
        };
        proc.stdout.on('data', (d: Buffer) => handleOutput('stdout', d));
        proc.stderr.on('data', (d: Buffer) => handleOutput('stderr', d));
        proc.on('error', (err) => reject(new Error(`Failed to start hdiutil burn: ${err.message}`)));
        proc.on('close', (code) => {
          this.activeChild = null;
          if (code === 0) {
            this.state.burnProgressPct = 100;
            resolve();
          } else {
            reject(new Error(`hdiutil burn exited with code ${code}.`));
          }
        });
      });
      return;
    }

    if (hostOs === 'win32') {
      const growisofsWin = await resolveBinary('growisofs');
      if (!growisofsWin) {
        this.appendLog(
          'info',
          `Burning UDF 1.02 DVD-Video image to ${drive} via Windows IMAPI2...`
        );
        const psBurn = `
$target = ($env:DECKWRITE_DRIVE).TrimEnd('\\')
$label = $env:DECKWRITE_LABEL
$srcDir = $env:DECKWRITE_IMAGE_DIR
$dm = New-Object -ComObject IMAPI2.MsftDiscMaster2
$rec = $null
foreach ($id in $dm) {
  $cand = New-Object -ComObject IMAPI2.MsftDiscRecorder2
  $cand.InitializeDiscRecorder($id)
  $vols = @($cand.VolumePathNames | ForEach-Object { $_.TrimEnd('\\').ToUpper() })
  if ($vols -contains $target.ToUpper()) { $rec = $cand; break }
}
if ($null -eq $rec) { Write-Error "Optical drive $target not found"; exit 1 }

$fmt = New-Object -ComObject IMAPI2.MsftDiscFormat2Data
$fmt.Recorder = $rec
$fmt.ClientName = 'DeckWrite'
$fmt.ForceMediaToBeClosed = $true
$fmt.ForceOverwrite = $true

$fsi = New-Object -ComObject IMAPI2FS.MsftFileSystemImage
$fsi.ChooseImageDefaults($rec)
$fsi.FileSystemsToCreate = 4 # FsiFileSystemUDF (UDF 1.02 DVD-Video)
$fsi.UDFRevision = 0x102
$fsi.VolumeName = $label
$fsi.Root.AddTree($srcDir, $false)
$res = $fsi.CreateResultImage()
$stream = $res.ImageStream

Register-ObjectEvent -InputObject $fmt -EventName Update -Action {
  $argsObj = $Event.SourceEventArgs
  if ($argsObj.TotalSectors -gt 0) {
    $pct = [math]::Round(($argsObj.WrittenSectors / $argsObj.TotalSectors) * 100, 1)
    Write-Output "$pct% done"
  }
} | Out-Null

$fmt.Write($stream)
Write-Output "100.0% done"
`;
        await new Promise<void>((resolve, reject) => {
          const proc = spawn(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psBurn],
            {
              shell: false,
              env: {
                ...process.env,
                DECKWRITE_DRIVE: drive,
                DECKWRITE_LABEL: volumeLabel,
                DECKWRITE_IMAGE_DIR: dvdImageDir,
              },
            }
          );
          this.activeChild = proc;
          const handleOutput = (stream: 'stdout' | 'stderr', d: Buffer) => {
            const text = d.toString('utf8');
            const pctMatch = text.match(/(\d+(?:\.\d+)?)%\s+done/i);
            if (pctMatch) {
              this.state.burnProgressPct = Math.min(100, Number(pctMatch[1]));
              this.emit('state', this.getState());
            }
            this.appendLog(stream, text);
          };
          proc.stdout.on('data', (d: Buffer) => handleOutput('stdout', d));
          proc.stderr.on('data', (d: Buffer) => handleOutput('stderr', d));
          proc.on('error', (err) => reject(new Error(`IMAPI2 burn failed: ${err.message}`)));
          proc.on('close', (code) => {
            this.activeChild = null;
            if (code === 0) {
              this.state.burnProgressPct = 100;
              resolve();
            } else {
              reject(new Error(`Windows IMAPI2 burn exited with code ${code}.`));
            }
          });
        });
        return;
      }
    }

    const growisofsBin = await resolveBinaryOrDefault('growisofs');
    const args = [
      '-dvd-compat',
      '-Z',
      drive,
      '-V',
      volumeLabel,
      '-dvd-video',
      dvdImageDir,
    ];
    this.appendLog('info', `Executing: growisofs ${args.join(' ')}`);

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(growisofsBin, args, { shell: false });
      this.activeChild = proc;

      const handleOutput = (stream: 'stdout' | 'stderr', d: Buffer) => {
        const text = d.toString('utf8');
        const pctMatch = text.match(/(\d+(?:\.\d+)?)%\s+done/i);
        if (pctMatch) {
          this.state.burnProgressPct = Math.min(100, Number(pctMatch[1]));
          this.emit('state', this.getState());
        }
        this.appendLog(stream, text);
      };

      proc.stdout.on('data', (d: Buffer) => handleOutput('stdout', d));
      proc.stderr.on('data', (d: Buffer) => handleOutput('stderr', d));
      proc.on('error', (err) => {
        reject(new Error(`Failed to start growisofs: ${err.message}`));
      });
      proc.on('close', (code) => {
        this.activeChild = null;
        if (code === 0) {
          this.state.burnProgressPct = 100;
          resolve();
        } else {
          reject(new Error(`growisofs exited with code ${code}.`));
        }
      });
    });
  }

  private async cleanupTempDir(jobDir: string, mpgPath: string): Promise<void> {
    const tmpRoot = path.resolve(os.tmpdir());
    const resolved = path.resolve(jobDir);
    const isWin = getHostOs() === 'win32';
    const normRes = isWin ? resolved.toLowerCase() : resolved;
    const normRoot = isWin ? (tmpRoot + path.sep).toLowerCase() : tmpRoot + path.sep;
    if (!normRes.startsWith(normRoot)) {
      throw new Error('Refusing to remove directory outside system temp directory.');
    }
    if (fs.existsSync(mpgPath)) {
      fs.unlinkSync(mpgPath);
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
