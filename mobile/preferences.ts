import { File, Paths } from 'expo-file-system';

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

const preferences = new File(Paths.document, 'sleep-sounds-mix.json');
const timerFile = new File(Paths.document, 'sleep-sounds-timer.json');
const mixesFile = new File(Paths.document, 'sleep-sounds-presets.json');
const logFile = new File(Paths.document, 'sleep-sounds-log.json');
const optionsFile = new File(Paths.document, 'sleep-sounds-options.json');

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

let cachedLog: PlaybackLogEntry[] | null = null;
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

export function readLevels(): Levels {
  try {
    return restoreLevels(JSON.parse(preferences.textSync())) ?? DEFAULT_LEVELS;
  } catch {
    return DEFAULT_LEVELS;
  }
}

export function saveLevels(levels: Levels) {
  try {
    preferences.writeSync(JSON.stringify(savedMix(levels)));
  } catch {
    // Playback can still use the current in-memory mix.
  }
}

export function readTimerSettings(): TimerSettings {
  try {
    return restoreTimerSettings(JSON.parse(timerFile.textSync()));
  } catch {
    return DEFAULT_TIMER;
  }
}

export function saveTimerSettings(timer: TimerSettings) {
  try {
    timerFile.writeSync(JSON.stringify(timer));
  } catch {
    // The current timer remains available for this session.
  }
}

export function readPersonalMixes(): PersonalMix[] {
  try {
    return restorePersonalMixes(JSON.parse(mixesFile.textSync()));
  } catch {
    return [];
  }
}

export function savePersonalMixes(mixes: readonly PersonalMix[]) {
  mixesFile.writeSync(JSON.stringify(serializePersonalMixes(mixes)));
}

export function readPlaybackLog(): PlaybackLogEntry[] {
  if (cachedLog !== null) return cachedLog;
  try {
    const parsed = JSON.parse(logFile.textSync());
    cachedLog = Array.isArray(parsed) ? parsed : [];
  } catch {
    cachedLog = [];
  }
  return cachedLog;
}

export function appendPlaybackLog(event: string, detail?: string): PlaybackLogEntry[] {
  const entry: PlaybackLogEntry = detail ? { time: Date.now(), event, detail } : { time: Date.now(), event };
  const next = [entry, ...readPlaybackLog()].slice(0, MAX_LOG_ENTRIES);
  cachedLog = next;
  try {
    logFile.writeSync(JSON.stringify(next));
  } catch {
    // Keep the in-memory log intact even if storage fails.
  }
  notifyLogListeners(next);
  return next;
}

export function clearPlaybackLog() {
  cachedLog = [];
  try {
    logFile.writeSync('[]');
  } catch {
    // Ignore storage errors when clearing log.
  }
  notifyLogListeners(cachedLog);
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
    const parsed = JSON.parse(optionsFile.textSync());
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeOptions(patch: SavedOptions) {
  try {
    optionsFile.writeSync(JSON.stringify({ ...readOptions(), ...patch }));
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
