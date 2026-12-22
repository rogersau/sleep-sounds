import type { SunrisePreset } from '../dist/session-settings.js';
import type { Levels } from './mix';

export type Tones = readonly number[];
export type TinnitusNoiseType = 'pink' | 'white' | 'brown';

export type TinnitusSettings = {
  enabled: boolean;
  level: number;
  noiseType: TinnitusNoiseType;
  notchHz: number;
  bandwidthOctaves: number;
  notchAmbient: boolean;
};

export type MinimalAudioParam = {
  value: number;
  cancelScheduledValues(cancelTime: number): unknown;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
};

export type MinimalGainNode = {
  gain: MinimalAudioParam;
};

export type MinimalClockContext = {
  currentTime: number;
};

export declare const DEFAULT_TONES: Tones;
export declare const LOWPASS_MIN_HZ: number;
export declare const LOWPASS_MAX_HZ: number;
export declare const TINNITUS_NOISE_TYPES: readonly TinnitusNoiseType[];
export declare const TINNITUS_MIN_HZ: number;
export declare const TINNITUS_MAX_HZ: number;
export declare const TINNITUS_BANDWIDTH_OCTAVES: readonly [0.25, 0.5, 0.75, 1.0, 1.5];
export declare const DEFAULT_TINNITUS: Readonly<TinnitusSettings>;

export declare function softnessToCutoffHz(softness: number, sampleRate: number): number;
export declare function formatCutoffLabel(softness: number, sampleRate?: number): string;
export declare function formatShortCutoff(softness: number, sampleRate?: number): string;
export declare function restoreTones(value: unknown): Tones;
export declare function serializeTones(tones: Tones): Record<string, number>;
export declare function bandwidthOctavesToQ(octaves: number): number;
export declare function clampNotchHz(hz: number, sampleRate?: number): number;
export declare function restoreTinnitusSettings(value: unknown): TinnitusSettings;
export declare function tinnitusMasterGain(settings: TinnitusSettings, boostPercent: number): number;
export declare function hasAudibleSound(levels: Levels, tinnitus: TinnitusSettings): boolean;
export declare function levelsForSunrisePreset(preset: SunrisePreset, currentLevels: Levels): Levels;
export declare function generateNoiseChannels(
  type: TinnitusNoiseType,
  sampleRate: number,
  durationSeconds?: number,
): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];

export declare class AudioSunriseFader {
  constructor(context: MinimalClockContext, node: MinimalGainNode);
  readonly active: boolean;
  readonly progress: number | null;
  startFadeIn(durationSeconds: number): void;
  cancel(restoreToFull?: boolean): void;
}
