import { DEFAULT_LEVELS, restoreLevels, savedMix } from '../dist/sound-library.js';
import {
  DEFAULT_SUNRISE, DEFAULT_TIMER, restorePersonalMixes, restoreSunriseSettings, restoreTimerSettings,
  serializePersonalMixes, type PersonalMix, type SunriseSettings, type TimerSettings,
} from '../dist/session-settings.js';
import {
  DEFAULT_TINNITUS, DEFAULT_TONES, restoreTinnitusSettings, restoreTones, serializeTones,
  type TinnitusSettings, type Tones,
} from './audioDsp.js';
import type { Levels } from './mix';

const MIX_KEY = 'sleepSoundsMixV8';
const TIMER_KEY = 'sleepSoundsTimer';
const MIXES_KEY = 'sleepSoundsSavedMixes';
const LOG_KEY = 'sleepSoundsPlaybackLog';
const OPTIONS_KEY = 'sleepSoundsOptions';

export type PlaybackLogEntry = {
  time: number;
  event: string;
  detail?: string;
};

export type ModulationMode = 'off' | 'subtle' | 'gentle' | 'deep';
export const MODULATION_MODES: readonly ModulationMode[] = ['off', 'subtle', 'gentle', 'deep'];
export const MODULATION_DEPTHS: Record<ModulationMode, number> = {
  off: 0,
  subtle: 0.28,
  gentle: 0.48,
  deep: 0.7,
};

const MAX_LOG_ENTRIES = 60;
const logListeners = new Set<(entries: PlaybackLogEntry[]) => void>();

function notifyLogListeners(entries: PlaybackLogEntry[]) {
  for (const listener of logListeners) {
    try {
      listener(entries);
    } catch {
      // Listener errors must never disrupt logging or playback.
    }
  }
}

function getStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readLevels(): Levels {
  try {
    const raw = getStorage()?.getItem(MIX_KEY);
    return (raw ? restoreLevels(JSON.parse(raw)) : null) ?? DEFAULT_LEVELS;
  } catch {
    return DEFAULT_LEVELS;
  }
}

export function saveLevels(levels: Levels) {
  try {
    getStorage()?.setItem(MIX_KEY, JSON.stringify(savedMix(levels)));
  } catch {
    // Playback can still use the current in-memory mix.
  }
}

export function readTimerSettings(): TimerSettings {
  try {
    const raw = getStorage()?.getItem(TIMER_KEY);
    return raw ? restoreTimerSettings(JSON.parse(raw)) : DEFAULT_TIMER;
  } catch {
    return DEFAULT_TIMER;
  }
}

export function saveTimerSettings(timer: TimerSettings) {
  try {
    getStorage()?.setItem(TIMER_KEY, JSON.stringify(timer));
  } catch {
    // The current timer remains available for this session.
  }
}

export function readPersonalMixes(): PersonalMix[] {
  try {
    const raw = getStorage()?.getItem(MIXES_KEY);
    return raw ? restorePersonalMixes(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

export function savePersonalMixes(mixes: readonly PersonalMix[]) {
  const storage = getStorage();
  if (!storage) throw new Error('Storage unavailable');
  storage.setItem(MIXES_KEY, JSON.stringify(serializePersonalMixes(mixes)));
}

export function readPlaybackLog(): PlaybackLogEntry[] {
  try {
    const raw = getStorage()?.getItem(LOG_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendPlaybackLog(event: string, detail?: string): PlaybackLogEntry[] {
  const entry: PlaybackLogEntry = detail ? { time: Date.now(), event, detail } : { time: Date.now(), event };
  const next = [entry, ...readPlaybackLog()].slice(0, MAX_LOG_ENTRIES);
  try {
    getStorage()?.setItem(LOG_KEY, JSON.stringify(next));
  } catch {
    // Logging must never break playback.
  }
  notifyLogListeners(next);
  return next;
}

export function clearPlaybackLog() {
  try {
    getStorage()?.removeItem(LOG_KEY);
  } catch {
    // Ignore storage errors when clearing log.
  }
  notifyLogListeners([]);
}

export function subscribePlaybackLog(listener: (entries: PlaybackLogEntry[]) => void): () => void {
  logListeners.add(listener);
  return () => {
    logListeners.delete(listener);
  };
}

type SavedOptions = {
  ignoreExternalPause?: boolean;
  modulation?: ModulationMode;
  showPlaybackLog?: boolean;
  boost?: number;
  tones?: Record<string, number>;
  tinnitus?: TinnitusSettings;
  sunrise?: SunriseSettings;
};

function readOptions(): SavedOptions {
  try {
    const raw = getStorage()?.getItem(OPTIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeOptions(patch: SavedOptions) {
  try {
    getStorage()?.setItem(OPTIONS_KEY, JSON.stringify({ ...readOptions(), ...patch }));
  } catch {
    // Keep the setting in memory for this session.
  }
}

export function readIgnoreExternalPause(): boolean {
  return Boolean(readOptions().ignoreExternalPause);
}

export function saveIgnoreExternalPause(enabled: boolean) {
  writeOptions({ ignoreExternalPause: enabled });
}

export function readModulation(): ModulationMode {
  const value = readOptions().modulation;
  return value && value in MODULATION_DEPTHS ? value : 'off';
}

export function saveModulation(mode: ModulationMode) {
  writeOptions({ modulation: mode });
}

export function readShowPlaybackLog(): boolean {
  return Boolean(readOptions().showPlaybackLog);
}

export function saveShowPlaybackLog(enabled: boolean) {
  writeOptions({ showPlaybackLog: enabled });
}

export function readBoost(): number {
  const value = readOptions().boost;
  return typeof value === 'number' && Number.isFinite(value) && value >= 100 && value <= 150
    ? Math.round(value)
    : 100;
}

export function saveBoost(boost: number) {
  const clamped = Math.round(Math.max(100, Math.min(150, Number(boost) || 100)));
  writeOptions({ boost: clamped });
}

export function readTones(): Tones {
  const value = readOptions().tones;
  return value ? restoreTones(value) : DEFAULT_TONES;
}

export function saveTones(tones: Tones) {
  writeOptions({ tones: serializeTones(tones) });
}

export function readTinnitus(): TinnitusSettings {
  const value = readOptions().tinnitus;
  return value ? restoreTinnitusSettings(value) : { ...DEFAULT_TINNITUS };
}

export function saveTinnitus(tinnitus: TinnitusSettings) {
  writeOptions({ tinnitus: restoreTinnitusSettings(tinnitus) });
}

export function readSunriseSettings(): SunriseSettings {
  const value = readOptions().sunrise;
  return value ? restoreSunriseSettings(value) : { ...DEFAULT_SUNRISE };
}

export function saveSunriseSettings(sunrise: SunriseSettings) {
  writeOptions({ sunrise: restoreSunriseSettings(sunrise) });
}
