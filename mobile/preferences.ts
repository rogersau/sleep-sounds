import { File, Paths } from 'expo-file-system';

import { DEFAULT_LEVELS, restoreLevels, savedMix } from '../dist/sound-library.js';
import { DEFAULT_TIMER, restoreTimerSettings, restorePersonalMixes, serializePersonalMixes,
  type TimerSettings, type PersonalMix } from '../dist/session-settings.js';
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

const MAX_LOG_ENTRIES = 40;

export function readLevels(): Levels {
  try {
    return restoreLevels(JSON.parse(preferences.textSync())) ?? DEFAULT_LEVELS;
  } catch {
    return DEFAULT_LEVELS;
  }
}

export function saveLevels(levels: Levels) {
  try {
    preferences.write(JSON.stringify(savedMix(levels)));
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
    timerFile.write(JSON.stringify(timer));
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
  mixesFile.write(JSON.stringify(serializePersonalMixes(mixes)));
}

export function readPlaybackLog(): PlaybackLogEntry[] {
  try {
    const parsed = JSON.parse(logFile.textSync());
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendPlaybackLog(event: string, detail?: string): PlaybackLogEntry[] {
  const entry: PlaybackLogEntry = detail ? { time: Date.now(), event, detail } : { time: Date.now(), event };
  const next = [entry, ...readPlaybackLog()].slice(0, MAX_LOG_ENTRIES);
  try {
    logFile.write(JSON.stringify(next));
  } catch {
    // Logging must never break playback.
  }
  return next;
}

export function clearPlaybackLog() {
  try {
    logFile.write('[]');
  } catch {
    // Ignore storage errors when clearing log.
  }
}

function readOptions(): { ignoreExternalPause?: boolean; modulation?: ModulationMode; showPlaybackLog?: boolean } {
  try {
    const parsed = JSON.parse(optionsFile.textSync());
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeOptions(patch: { ignoreExternalPause?: boolean; modulation?: ModulationMode; showPlaybackLog?: boolean }) {
  try {
    optionsFile.write(JSON.stringify({ ...readOptions(), ...patch }));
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
