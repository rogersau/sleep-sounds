const TIMER_MINUTES = [0, 15, 30, 45, 60, 90, 120];
const FADE_SECONDS = [0, 15, 30, 60, 180, 300];
const DEFAULT_TIMER = Object.freeze({ minutes: 0, fadeSeconds: 30 });
const SUNRISE_FADE_MINUTES = [5, 10, 15, 30];
const SUNRISE_PRESETS = /** @type {const} */ (['current', 'stream', 'rain', 'ocean', 'jungle']);
const DEFAULT_SUNRISE = Object.freeze({
  enabled: false,
  wakeAt: '07:00',
  fadeMinutes: 15,
  soundPreset: /** @type {'current' | 'stream' | 'rain' | 'ocean' | 'jungle'} */ ('current'),
});
const MAX_MIX_NAME = 40;
const sessionSoundLibrary = typeof module !== 'undefined'
  ? require('./sound-library.js')
  : { SOUNDS, restoreLevels, savedMix, validLevel };

/** @typedef {{ minutes: number, fadeSeconds: number, stopAt?: string }} TimerSettings */
/** @typedef {'current' | 'stream' | 'rain' | 'ocean' | 'jungle'} SunrisePreset */
/** @typedef {{ enabled: boolean, wakeAt: string, fadeMinutes: number, soundPreset: SunrisePreset }} SunriseSettings */
/** @typedef {{ name: string, levels: readonly number[], boost: number, favorite: boolean, tones?: readonly number[] }} PersonalMix */

/** @param {unknown} value @returns {{ hours: number, minutes: number } | null} */
function parseClockTime(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    return null;
  }
  return { hours, minutes };
}

/** @param {number} hours @param {number} minutes @returns {string} */
function formatClockTime(hours, minutes) {
  const h = ((Math.floor(hours) % 24) + 24) % 24;
  const m = ((Math.floor(minutes) % 60) + 60) % 60;
  return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
}

/** @param {string} hhmm @param {Date} [now] @returns {number | null} */
function secondsUntilClockTime(hhmm, now = new Date()) {
  const parsed = parseClockTime(hhmm);
  if (!parsed) return null;
  const target = new Date(now.getTime());
  target.setHours(parsed.hours, parsed.minutes, 0, 0);
  let diffMs = target.getTime() - now.getTime();
  if (diffMs <= 1000) {
    target.setDate(target.getDate() + 1);
    diffMs = target.getTime() - now.getTime();
  }
  return Math.max(1, Math.round(diffMs / 1000));
}

/** @param {string} wakeAt @param {number} fadeMinutes @param {Date} [now] @returns {{ startInSeconds: number, fadeSeconds: number, wakeInSeconds: number, inProgress: boolean } | null} */
function computeSunriseSchedule(wakeAt, fadeMinutes, now = new Date()) {
  const wakeInSeconds = secondsUntilClockTime(wakeAt, now);
  if (wakeInSeconds == null) return null;
  const fadeSeconds = Math.max(60, Math.round(fadeMinutes * 60));
  const startInSeconds = Math.max(0, wakeInSeconds - fadeSeconds);
  return {
    startInSeconds,
    fadeSeconds: wakeInSeconds < fadeSeconds ? wakeInSeconds : fadeSeconds,
    wakeInSeconds,
    inProgress: wakeInSeconds <= fadeSeconds,
  };
}

/** @param {unknown} value @returns {TimerSettings} */
function restoreTimerSettings(value) {
  if (!value || typeof value !== 'object') return DEFAULT_TIMER;
  const raw = /** @type {TimerSettings} */ (value);
  const fadeSeconds = FADE_SECONDS.includes(raw.fadeSeconds) ? raw.fadeSeconds : DEFAULT_TIMER.fadeSeconds;
  const parsedClock = parseClockTime(raw.stopAt);
  if (parsedClock) {
    return {
      minutes: 0,
      fadeSeconds,
      stopAt: formatClockTime(parsedClock.hours, parsedClock.minutes),
    };
  }
  return {
    minutes: TIMER_MINUTES.includes(raw.minutes) ? raw.minutes : DEFAULT_TIMER.minutes,
    fadeSeconds,
  };
}

/** @param {TimerSettings} settings @returns {boolean} */
function isTimerActive(settings) {
  return settings.minutes > 0 || Boolean(parseClockTime(settings.stopAt));
}

/** @param {unknown} value @returns {SunriseSettings} */
function restoreSunriseSettings(value) {
  if (!value || typeof value !== 'object') return DEFAULT_SUNRISE;
  const raw = /** @type {Partial<SunriseSettings>} */ (value);
  const parsedWake = parseClockTime(raw.wakeAt);
  const wakeAt = parsedWake ? formatClockTime(parsedWake.hours, parsedWake.minutes) : DEFAULT_SUNRISE.wakeAt;
  const fadeMinutes = typeof raw.fadeMinutes === 'number' && SUNRISE_FADE_MINUTES.includes(raw.fadeMinutes)
    ? raw.fadeMinutes
    : DEFAULT_SUNRISE.fadeMinutes;
  const soundPreset = typeof raw.soundPreset === 'string' && SUNRISE_PRESETS.includes(/** @type {SunrisePreset} */ (raw.soundPreset))
    ? /** @type {SunrisePreset} */ (raw.soundPreset)
    : DEFAULT_SUNRISE.soundPreset;
  return {
    enabled: raw.enabled === true,
    wakeAt,
    fadeMinutes,
    soundPreset,
  };
}

/** @param {number} seconds */
function formatRemaining(seconds) {
  const total = Math.max(0, Math.ceil(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  const rest = String(total % 60).padStart(2, '0');
  return hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + rest : minutes + ':' + rest;
}

/** @param {unknown} value */
function cleanMixName(value) {
  return typeof value === 'string' ? value.trim().slice(0, MAX_MIX_NAME) : '';
}

/** @param {unknown} value @returns {number[] | undefined} */
function restoreMixTones(value) {
  if (!value || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    const arr = sessionSoundLibrary.SOUNDS.map((_, i) => sessionSoundLibrary.validLevel(value[i]) ? Math.round(value[i]) : 0);
    return arr.some(v => v > 0) ? arr : undefined;
  }
  const map = /** @type {Record<string, unknown>} */ (value);
  const arr = sessionSoundLibrary.SOUNDS.map(({ id }) => sessionSoundLibrary.validLevel(map[id]) ? Math.round(/** @type {number} */ (map[id])) : 0);
  return arr.some(v => v > 0) ? arr : undefined;
}

/** @param {unknown} value @returns {PersonalMix[]} */
function restorePersonalMixes(value) {
  if (!Array.isArray(value)) return [];
  const names = new Set();
  const mixes = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const name = cleanMixName(entry.name);
    const key = name.toLowerCase();
    const levels = sessionSoundLibrary.restoreLevels(entry.levels);
    if (!name || names.has(key) || !levels?.some(level => level > 0)) continue;
    const boost = Number.isFinite(entry.boost) && entry.boost >= 100 && entry.boost <= 150
      ? entry.boost : 100;
    const tones = restoreMixTones(entry.tones);
    names.add(key);
    /** @type {PersonalMix} */
    const mix = { name, levels, boost, favorite: entry.favorite === true };
    if (tones) mix.tones = tones;
    mixes.push(mix);
  }
  return mixes;
}

/** @param {readonly PersonalMix[]} mixes */
function serializePersonalMixes(mixes) {
  return mixes.map(mix => {
    const out = { ...mix, levels: sessionSoundLibrary.savedMix(mix.levels) };
    if (mix.tones && mix.tones.some(v => v > 0)) {
      out.tones = sessionSoundLibrary.savedMix(mix.tones);
    } else {
      delete out.tones;
    }
    return out;
  });
}

/** @param {readonly PersonalMix[]} mixes */
function favoritesFirst(mixes) {
  return [...mixes.filter(mix => mix.favorite), ...mixes.filter(mix => !mix.favorite)];
}

if (typeof module !== 'undefined') {
  module.exports = {
    TIMER_MINUTES, FADE_SECONDS, DEFAULT_TIMER, SUNRISE_FADE_MINUTES, SUNRISE_PRESETS, DEFAULT_SUNRISE,
    MAX_MIX_NAME, parseClockTime, formatClockTime, secondsUntilClockTime, computeSunriseSchedule,
    restoreTimerSettings, isTimerActive, restoreSunriseSettings,
    formatRemaining, cleanMixName, restorePersonalMixes, serializePersonalMixes, favoritesFirst,
  };
}
