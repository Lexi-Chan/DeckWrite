import type { QualityMode } from '../types/recorder';

export const TARGET_DISC_BYTES = 2_350_000_000; // 2.35 GB decimal
export const SINGLE_LAYER_DVD_BYTES = 4_700_000_000; // 4.70 GB decimal

export const BASE_VIDEO_KBPS = 2500;
export const BASE_AUDIO_KBPS = 96;

export const MIN_VIDEO_KBPS = 500; // 0500 kbps minimum video
export const MIN_AUDIO_KBPS = 64; // 64 kbps minimum AC-3 audio

export const MAX_VIDEO_KBPS = 9000; // DVD-Video safe MPEG-2 ceiling
export const MAX_AUDIO_KBPS = 448; // DVD-Video AC-3 stereo ceiling

export const VALID_AC3_KBPS = [
  64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448,
] as const;

export interface BitratePlan {
  qualityMode: QualityMode;
  videoBitrateKbps: number;
  audioBitrateKbps: number;
  totalBitrateKbps: number;
  baselineBytes: number;
  estimatedBytes: number;
  estimatedGb: number;
  adapted: boolean;
  adaptedDirection: 'none' | 'up' | 'down';
  cappedAtDvdMax: boolean;
  flooredAtMinimum: boolean;
}

export function formatVideoKbps(kbps: number): string {
  return kbps < 1000 ? String(kbps).padStart(4, '0') : String(kbps);
}

function pickAudioKbps(
  targetTotalKbps: number,
  isScalingUp: boolean
): number {
  const minAllowed = isScalingUp ? BASE_AUDIO_KBPS : MIN_AUDIO_KBPS;

  // If total bitrate is already enough for max DVD-Video, give full 448 kbps AC-3
  if (targetTotalKbps >= MAX_VIDEO_KBPS + MAX_AUDIO_KBPS) {
    return MAX_AUDIO_KBPS;
  }

  // Target ~6% of total bitrate for stereo AC-3 audio while keeping video >= MIN_VIDEO_KBPS
  const idealAudioCap = isScalingUp
    ? Math.max(minAllowed, targetTotalKbps * 0.06)
    : Math.max(minAllowed, targetTotalKbps * 0.075);

  let chosen: number = minAllowed;
  for (const step of VALID_AC3_KBPS) {
    if (step < minAllowed) continue;
    if (step <= idealAudioCap && targetTotalKbps - step >= MIN_VIDEO_KBPS) {
      chosen = step;
    }
  }

  // Keep video <= MAX_VIDEO_KBPS by letting audio step up when video hits 9000k ceiling
  if (targetTotalKbps - chosen > MAX_VIDEO_KBPS) {
    for (const step of VALID_AC3_KBPS) {
      if (step < chosen) continue;
      chosen = step;
      if (targetTotalKbps - chosen <= MAX_VIDEO_KBPS) break;
    }
  }

  return Math.max(MIN_AUDIO_KBPS, Math.min(MAX_AUDIO_KBPS, chosen));
}

export function planDiscBitrates(
  durationSeconds: number,
  qualityMode: QualityMode = 'adaptive-235'
): BitratePlan {
  const safeDuration = Math.max(10, Math.floor(durationSeconds || 7200));
  const baselineTotalKbps = BASE_VIDEO_KBPS + BASE_AUDIO_KBPS;
  const baselineBytes = (baselineTotalKbps * 1000 * safeDuration) / 8;

  if (qualityMode === 'fixed-2500') {
    return {
      qualityMode,
      videoBitrateKbps: BASE_VIDEO_KBPS,
      audioBitrateKbps: BASE_AUDIO_KBPS,
      totalBitrateKbps: baselineTotalKbps,
      baselineBytes,
      estimatedBytes: baselineBytes,
      estimatedGb: baselineBytes / 1_000_000_000,
      adapted: false,
      adaptedDirection: 'none',
      cappedAtDvdMax: false,
      flooredAtMinimum: false,
    };
  }

  const underTarget = baselineBytes < TARGET_DISC_BYTES;

  // In 'adaptive-235', adapt whenever < 2.35 GB would be burned at base 2500/96.
  // In 'lock-235', adapt both up (< 2.35 GB) and down (> 2.35 GB) to target 2.35 GB.
  if (qualityMode === 'adaptive-235' && !underTarget) {
    return {
      qualityMode,
      videoBitrateKbps: BASE_VIDEO_KBPS,
      audioBitrateKbps: BASE_AUDIO_KBPS,
      totalBitrateKbps: baselineTotalKbps,
      baselineBytes,
      estimatedBytes: baselineBytes,
      estimatedGb: baselineBytes / 1_000_000_000,
      adapted: false,
      adaptedDirection: 'none',
      cappedAtDvdMax: false,
      flooredAtMinimum: false,
    };
  }

  const targetTotalKbps = (TARGET_DISC_BYTES * 8) / (safeDuration * 1000);
  const isScalingUp = targetTotalKbps >= baselineTotalKbps;
  const audioBitrateKbps = pickAudioKbps(targetTotalKbps, isScalingUp);
  const rawVideoKbps = Math.round(targetTotalKbps - audioBitrateKbps);

  const videoBitrateKbps = Math.max(
    MIN_VIDEO_KBPS,
    Math.min(MAX_VIDEO_KBPS, rawVideoKbps)
  );
  const totalBitrateKbps = videoBitrateKbps + audioBitrateKbps;
  const estimatedBytes = (totalBitrateKbps * 1000 * safeDuration) / 8;

  const cappedAtDvdMax =
    videoBitrateKbps === MAX_VIDEO_KBPS &&
    audioBitrateKbps === MAX_AUDIO_KBPS &&
    rawVideoKbps > MAX_VIDEO_KBPS;

  const flooredAtMinimum =
    videoBitrateKbps === MIN_VIDEO_KBPS &&
    audioBitrateKbps === MIN_AUDIO_KBPS &&
    rawVideoKbps < MIN_VIDEO_KBPS;

  return {
    qualityMode,
    videoBitrateKbps,
    audioBitrateKbps,
    totalBitrateKbps,
    baselineBytes,
    estimatedBytes,
    estimatedGb: estimatedBytes / 1_000_000_000,
    adapted:
      videoBitrateKbps !== BASE_VIDEO_KBPS ||
      audioBitrateKbps !== BASE_AUDIO_KBPS,
    adaptedDirection: isScalingUp ? 'up' : 'down',
    cappedAtDvdMax,
    flooredAtMinimum,
  };
}
