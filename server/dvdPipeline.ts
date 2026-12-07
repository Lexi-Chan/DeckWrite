import { ChildProcess, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  ActiveJobState,
  AspectRatioMode,
  BinaryCheck,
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

const OPTICAL_DEVICE_RE = /^\/dev\/sr[0-9]{1,2}$/;
const VIDEO_DEVICE_RE = /^\/dev\/video[0-9]{1,2}$/;
const AUDIO_ID_RE = /^[a-zA-Z0-9_.:@\/,-]{1,128}$/;
const VOLUME_LABEL_RE = /^[A-Z0-9_]{1,32}$/;

const CORE_BINARIES: Array<{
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
  if (!OPTICAL_DEVICE_RE.test(trimmed)) {
    throw new Error('Invalid optical drive path. Expected /dev/sr0..sr99.');
  }
  return trimmed;
}

export function validateVideoDevice(device: string): string {
  const trimmed = device.trim();
  if (!VIDEO_DEVICE_RE.test(trimmed)) {
    throw new Error('Invalid V4L2 video device path. Expected /dev/video0..video99.');
  }
  return trimmed;
}

export function validateAudioDeviceId(id: string): string {
  const trimmed = id.trim();
  if (!trimmed || trimmed.startsWith('-') || !AUDIO_ID_RE.test(trimmed)) {
    throw new Error('Invalid Linux audio device identifier.');
  }
  return trimmed;
}

async function resolveBinary(name: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('which', [name], { timeout: 2500 });
    const p = stdout.trim().split('\n')[0];
    return p || null;
  } catch {
    return null;
  }
}

async function getTempDirFreeBytes(): Promise<number | null> {
  try {
    const stats = await fs.promises.statfs(os.tmpdir());
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

export async function inspectDiscMedia(device: string): Promise<{
  mediaStatus: string;
  isRewritable: boolean;
  isBlank: boolean;
  freeBytes: number | null;
  rawInfo: string;
}> {
  const validDevice = validateOpticalDevice(device);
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
    const { stdout, stderr } = await execFileAsync(
      'dvd+rw-mediainfo',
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
    // Fallback check for /dev/sr0 if lsblk unavailable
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

export async function listLinuxVideoDevices(): Promise<LinuxVideoDevice[]> {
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
  const binaryChecks: BinaryCheck[] = await Promise.all(
    CORE_BINARIES.map(async (b) => {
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

  // genisoimage or mkisofs satisfies ISO generation
  const hasIsoTool =
    binaryChecks.find((b) => b.name === 'genisoimage')?.installed ||
    Boolean(await resolveBinary('mkisofs'));

  const coreNames = ['ffmpeg', 'dvdauthor', 'dvd+rw-format', 'growisofs'];
  const allCoreInstalled =
    coreNames.every((n) => binaryChecks.find((b) => b.name === n)?.installed) &&
    hasIsoTool;

  const missingPackages = Array.from(
    new Set(
      binaryChecks
        .filter((b) => !b.installed)
        .map((b) => b.packageHint)
    )
  );

  const aptInstallCommand =
    missingPackages.length > 0
      ? `sudo apt update && sudo apt install -y ${missingPackages.join(' ')}`
      : 'sudo apt install -y ffmpeg dvdauthor dvd+rw-tools genisoimage eject v4l-utils alsa-utils pulseaudio-utils';

  const [opticalDrives, linuxVideoDevices, linuxAudioDevices, tempDirFreeBytes] =
    await Promise.all([
      listOpticalDrives(),
      listLinuxVideoDevices(),
      listLinuxAudioDevices(),
      getTempDirFreeBytes(),
    ]);

  return {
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

  constructor() {
    super();
    this.historyFilePath = this.resolveHistoryPath();
    this.history = this.loadHistory();
    this.state = this.createIdleState();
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
    return {
      jobId: null,
      phase: 'idle',
      captureEngine: 'browser-stream',
      drive: '/dev/sr0',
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

  public async startStandbyV4l2Preview(
    videoDevice: string,
    audioDevice?: string,
    audioBackend: 'pulse' | 'alsa' = 'pulse'
  ): Promise<void> {
    this.stopStandbyV4l2Preview();
    if (this.isBusy() && this.state.captureEngine === 'linux-v4l2') {
      return; // active recording already feeds preview listeners
    }
    const validVideo = validateVideoDevice(videoDevice);
    const args: string[] = [
      '-hide_banner',
      '-loglevel',
      'warning',
      '-f',
      'v4l2',
      '-i',
      validVideo,
    ];
    if (audioDevice) {
      const validAudio = validateAudioDeviceId(audioDevice);
      args.push('-f', audioBackend === 'alsa' ? 'alsa' : 'pulse', '-i', validAudio);
    }
    args.push(
      '-c:v',
      'libvpx',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-b:v',
      '1200k',
      '-vf',
      'yadif'
    );
    if (audioDevice) {
      args.push('-c:a', 'libopus', '-b:a', '96k');
    } else {
      args.push('-an');
    }
    args.push('-f', 'webm', 'pipe:1');

    const proc = spawn('ffmpeg', args, { shell: false });
    this.previewProcess = proc;
    proc.stdout.on('data', (chunk: Buffer) => {
      for (const listener of this.v4l2StreamClients) {
        listener(chunk);
      }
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
    });
  }

  public stopStandbyV4l2Preview(): void {
    if (this.previewProcess) {
      try {
        this.previewProcess.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.previewProcess = null;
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
    await execFileAsync('eject', [validDrive], { timeout: 10000 });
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
        throw new Error('Select a Linux /dev/videoX capture device.');
      }
      validVideoDev = validateVideoDevice(payload.linuxVideoDevice);
      if (payload.linuxAudioDevice) {
        validAudioDev = validateAudioDeviceId(payload.linuxAudioDevice);
      }
    }

    // Stop standby preview if using V4L2 so recording process can open /dev/videoX cleanly
    if (captureEngine === 'linux-v4l2') {
      this.stopStandbyV4l2Preview();
    }

    const jobId = `dvd_${Date.now()}_${randomUUID().slice(0, 6)}`;
    const tmpRoot = path.resolve(os.tmpdir());
    const jobDir = path.resolve(tmpRoot, `deckwrite_${jobId}`);
    if (!jobDir.startsWith(tmpRoot + path.sep)) {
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
    if (this.activeChild) {
      try {
        this.activeChild.kill('SIGTERM');
      } catch {
        // ignore
      }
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
    audioBackend: 'pulse' | 'alsa';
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

      // Phase 4: Burn & Finalize Disc (growisofs -dvd-compat)
      this.setPhase('burning');
      this.state.burnProgressPct = 0;
      this.appendLog(
        'info',
        `Step 4/5: Burning & finalizing DVD-Video disc on ${opts.validDrive} via growisofs -dvd-compat...`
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
    // Attempt umount first in case Debian desktop automounted the RW disc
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

    this.appendLog('info', `Executing: dvd+rw-format ${args.join(' ')}`);

    return await new Promise<string>((resolve, reject) => {
      const proc = spawn('dvd+rw-format', args, { shell: false });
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
    audioBackend: 'pulse' | 'alsa';
    browserMimeType?: string;
    cpuProfile: CpuProfile;
  }): Promise<void> {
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

    // In direct V4L2 mode, simultaneously output a live WebM preview stream for the browser <video> element
    if (opts.captureEngine === 'linux-v4l2') {
      args.push(
        '-map',
        '0:v',
        '-map',
        '1:a',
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
        '-f',
        'webm',
        'pipe:1'
      );
    }

    this.appendLog('info', `Executing: ffmpeg ${args.join(' ')}`);

    await new Promise<void>((resolve, reject) => {
      const proc = spawn('ffmpeg', args, { shell: false });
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
            if (!proc.killed) {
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
        proc.stdout.on('data', (chunk: Buffer) => {
          for (const listener of this.v4l2StreamClients) {
            listener(chunk);
          }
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
      const { stdout } = await execFileAsync(
        'ffprobe',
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

    this.appendLog('info', `Executing adaptive quality pass: ffmpeg ${args.join(' ')}`);

    await new Promise<void>((resolve, reject) => {
      const proc = spawn('ffmpeg', args, { shell: false });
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

    await new Promise<void>((resolve, reject) => {
      const proc = spawn('dvdauthor', ['-x', xmlPath], {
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
      const proc = spawn('growisofs', args, { shell: false });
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
    if (!resolved.startsWith(tmpRoot + path.sep)) {
      throw new Error('Refusing to remove directory outside system temp directory.');
    }
    if (fs.existsSync(mpgPath)) {
      fs.unlinkSync(mpgPath);
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}
