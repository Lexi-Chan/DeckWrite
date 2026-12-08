export type CaptureEngineMode = 'browser-stream' | 'linux-v4l2';
export type TvStandard = 'ntsc' | 'pal';
export type AspectRatioMode = '16:9' | '4:3';
export type FormatMode = 'quick' | 'full';
export type CpuProfile = 'standard' | 'legacy-fast';
export type QualityMode = 'adaptive-235' | 'lock-235' | 'fixed-2500';

export type JobPhase =
  | 'idle'
  | 'formatting'
  | 'recording'
  | 'authoring'
  | 'burning'
  | 'cleaning'
  | 'completed'
  | 'error'
  | 'cancelled';

export interface BinaryCheck {
  name: string;
  installed: boolean;
  path: string | null;
  requiredFor: string;
  packageHint: string;
}

export interface OpticalDriveInfo {
  device: string;
  model: string;
  vendor: string;
  size: string;
  mediaStatus: string;
  isRewritable: boolean;
  isBlank: boolean;
  freeBytes: number | null;
  rawInfo: string;
}

export interface LinuxVideoDevice {
  device: string;
  name: string;
}

export interface LinuxAudioDevice {
  id: string;
  backend: 'pulse' | 'alsa' | 'avfoundation' | 'dshow';
  label: string;
}

export interface SystemCapabilities {
  hostOs: 'linux' | 'darwin' | 'win32' | 'other';
  platform: string;
  hostname: string;
  binaries: BinaryCheck[];
  allCoreInstalled: boolean;
  aptInstallCommand: string;
  opticalDrives: OpticalDriveInfo[];
  linuxVideoDevices: LinuxVideoDevice[];
  linuxAudioDevices: LinuxAudioDevice[];
  tempDirFreeBytes: number | null;
}

export interface JobLogEntry {
  timestamp: string;
  phase: JobPhase;
  stream: 'info' | 'stdout' | 'stderr' | 'error';
  message: string;
}

export interface ActiveJobState {
  jobId: string | null;
  phase: JobPhase;
  captureEngine: CaptureEngineMode;
  drive: string;
  volumeLabel: string;
  tvStandard: TvStandard;
  aspectRatio: AspectRatioMode;
  formatMode: FormatMode;
  skipFormat: boolean;
  preFormattedDrives: string[];
  qualityMode: QualityMode;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  browserVideoDeviceId?: string;
  browserAudioDeviceId?: string;
  durationSeconds: number;
  elapsedSeconds: number;
  remainingSeconds: number;
  startedAt: string | null;
  recordingStartedAt: string | null;
  tempMpgPath: string | null;
  tempMpgBytes: number;
  tempMpgDeleted: boolean;
  burnProgressPct: number | null;
  authorProgressPct: number | null;
  errorMessage: string | null;
  logs: JobLogEntry[];
}

export interface CompletedJobRecord {
  jobId: string;
  volumeLabel: string;
  drive: string;
  tvStandard: TvStandard;
  durationSeconds: number;
  recordedBytes: number;
  tempMpgDeleted: boolean;
  status: 'completed' | 'failed' | 'cancelled';
  startedAt: string;
  finishedAt: string;
  summary: string;
}

export interface StartJobPayload {
  captureEngine: CaptureEngineMode;
  drive: string;
  volumeLabel: string;
  tvStandard: TvStandard;
  aspectRatio: AspectRatioMode;
  formatMode: FormatMode;
  qualityMode?: QualityMode;
  durationSeconds: number;
  linuxVideoDevice?: string;
  linuxAudioDevice?: string;
  linuxAudioBackend?: 'pulse' | 'alsa' | 'avfoundation' | 'dshow';
  browserVideoDeviceId?: string;
  browserAudioDeviceId?: string;
  browserMimeType?: string;
  cpuProfile?: CpuProfile;
}

export interface BrowserMediaDeviceSummary {
  deviceId: string;
  label: string;
}

export interface BrowserDeviceInventory {
  videoDevices: BrowserMediaDeviceSummary[];
  audioDevices: BrowserMediaDeviceSummary[];
}

export interface ScheduledRecording {
  id: string;
  scheduledAt: string;
  status: 'pending' | 'started' | 'cancelled' | 'failed';
  errorMessage: string | null;
  payload: StartJobPayload;
}

export interface UpnpStatus {
  enabled: boolean;
  listening: boolean;
  udn: string;
  friendlyName: string;
  httpPort: number;
  ssdpAddress: string;
  ssdpPort: number;
  deviceXmlUrl: string;
  remoteWebUrl: string;
  previewMjpegUrl: string;
  previewAudioUrl: string;
  lanUrls: string[];
  mSearchCount: number;
  notifyCount: number;
  lastError: string | null;
  activeRemoteViewers: number;
}


