const { SOUNDS, levelsFor, restoreLevels, savedMix } = require('../dist/sound-library.js');

const DEFAULT_TONES = Object.freeze(SOUNDS.map(() => 0));
const LOWPASS_MIN_HZ = 450;
const LOWPASS_MAX_HZ = 10_000;

const TINNITUS_NOISE_TYPES = Object.freeze(['pink', 'white', 'brown']);
const TINNITUS_MIN_HZ = 500;
const TINNITUS_MAX_HZ = 10_000;
const TINNITUS_BANDWIDTH_OCTAVES = Object.freeze([0.25, 0.5, 0.75, 1.0, 1.5]);

const DEFAULT_TINNITUS = Object.freeze({
  enabled: false,
  level: 45,
  noiseType: 'pink',
  notchHz: 4000,
  bandwidthOctaves: 0.5,
  notchAmbient: false,
});

function softnessToCutoffHz(softness, sampleRate) {
  const nyquist = Math.max(1000, sampleRate / 2);
  const clamped = Math.max(0, Math.min(100, Number(softness) || 0));
  if (clamped <= 0) return nyquist;
  const maxFreq = Math.min(LOWPASS_MAX_HZ, sampleRate * 0.44);
  const minFreq = Math.min(LOWPASS_MIN_HZ, maxFreq * 0.25);
  return Math.round(maxFreq * Math.pow(minFreq / maxFreq, clamped / 100));
}

function formatCutoffLabel(softness, sampleRate = 24_000) {
  const clamped = Math.round(Math.max(0, Math.min(100, Number(softness) || 0)));
  if (clamped <= 0) return 'Full';
  const hz = softnessToCutoffHz(clamped, sampleRate);
  if (hz >= 1000) return `${(hz / 1000).toFixed(1)} kHz`;
  return `${hz} Hz`;
}

function formatShortCutoff(softness, sampleRate = 24_000) {
  const clamped = Math.round(Math.max(0, Math.min(100, Number(softness) || 0)));
  if (clamped <= 0) return 'Tone';
  const hz = softnessToCutoffHz(clamped, sampleRate);
  if (hz >= 1000) return `${(hz / 1000).toFixed(1)}k`;
  return `${hz}`;
}

function restoreTones(value) {
  const restored = restoreLevels(value);
  return restored ?? DEFAULT_TONES;
}

function serializeTones(tones) {
  return savedMix(tones);
}

function bandwidthOctavesToQ(octaves) {
  const bw = Math.max(0.15, Math.min(2.5, Number(octaves) || 0.5));
  return 1 / (2 * Math.sinh((Math.LN2 / 2) * bw));
}

function clampNotchHz(hz, sampleRate = 24_000) {
  const maxSafe = Math.min(TINNITUS_MAX_HZ, Math.floor(sampleRate * 0.44));
  const value = Number.isFinite(hz) ? hz : DEFAULT_TINNITUS.notchHz;
  return Math.round(Math.max(TINNITUS_MIN_HZ, Math.min(maxSafe, value)));
}

function restoreTinnitusSettings(value) {
  if (!value || typeof value !== 'object') return { ...DEFAULT_TINNITUS };
  const noiseType = typeof value.noiseType === 'string' && TINNITUS_NOISE_TYPES.includes(value.noiseType)
    ? value.noiseType
    : DEFAULT_TINNITUS.noiseType;
  const level = typeof value.level === 'number' && Number.isFinite(value.level)
    ? Math.round(Math.max(0, Math.min(100, value.level)))
    : DEFAULT_TINNITUS.level;
  const notchHz = typeof value.notchHz === 'number' && Number.isFinite(value.notchHz)
    ? Math.round(Math.max(TINNITUS_MIN_HZ, Math.min(TINNITUS_MAX_HZ, value.notchHz)))
    : DEFAULT_TINNITUS.notchHz;
  const bandwidthOctaves = typeof value.bandwidthOctaves === 'number' && Number.isFinite(value.bandwidthOctaves)
    ? Math.max(0.25, Math.min(1.5, Math.round(value.bandwidthOctaves * 100) / 100))
    : DEFAULT_TINNITUS.bandwidthOctaves;
  return {
    enabled: value.enabled === true,
    level,
    noiseType,
    notchHz,
    bandwidthOctaves,
    notchAmbient: value.notchAmbient === true,
  };
}

function tinnitusMasterGain(settings, boostPercent) {
  if (!settings.enabled || settings.level <= 0) return 0;
  const boostScale = Math.min(1.5, Math.max(1.0, (Number(boostPercent) || 100) / 100));
  return (settings.level / 100) * 0.35 * boostScale;
}

function hasAudibleSound(levels, tinnitus) {
  return levels.some(level => level > 0) || (tinnitus.enabled && tinnitus.level > 0);
}

function levelsForSunrisePreset(preset, currentLevels) {
  switch (preset) {
    case 'stream':
      return levelsFor({ stream: 70 });
    case 'rain':
      return levelsFor({ rain: 65 });
    case 'ocean':
      return levelsFor({ ocean: 70 });
    case 'jungle':
      return levelsFor({ jungle: 65 });
    case 'current':
    default:
      return currentLevels.some(level => level > 0) ? currentLevels : levelsFor({ stream: 70 });
  }
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateNoiseChannels(type, sampleRate, durationSeconds = 6) {
  const length = Math.max(1024, Math.round(sampleRate * durationSeconds));
  const fadeFrames = Math.min(Math.floor(length / 4), Math.max(256, Math.round(sampleRate * 0.25)));
  const total = length + fadeFrames;
  const seedBase = type === 'pink' ? 0x13579BDF : type === 'brown' ? 0x2468ACE1 : 0x9E3779B9;

  const makeChannel = channelIndex => {
    const rand = mulberry32(seedBase + channelIndex * 0x45D9F3B);
    const raw = new Float32Array(total);

    if (type === 'white') {
      for (let i = 0; i < total; i++) {
        raw[i] = (rand() * 2 - 1) * 0.32;
      }
    } else if (type === 'pink') {
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < total; i++) {
        const white = rand() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.095;
        b6 = white * 0.115926;
        raw[i] = pink;
      }
    } else {
      let last = 0;
      const leak = Math.exp(-2 * Math.PI * 18 / sampleRate);
      for (let i = 0; i < total; i++) {
        const white = rand() * 2 - 1;
        last = leak * last + white * 0.09;
        raw[i] = last * 0.95;
      }
    }

    let rawSum = 0;
    for (let i = 0; i < total; i++) rawSum += raw[i];
    const rawMean = rawSum / total;

    const out = new Float32Array(new ArrayBuffer(length * 4));
    let outSum = 0;
    for (let i = 0; i < length; i++) {
      let sample = raw[i] - rawMean;
      if (i < fadeFrames) {
        const t = i / fadeFrames;
        const tail = raw[length + i] - rawMean;
        sample = sample * Math.sin(t * Math.PI * 0.5) + tail * Math.cos(t * Math.PI * 0.5);
      }
      out[i] = sample;
      outSum += sample;
    }
    const outMean = outSum / length;
    let sumSq = 0;
    for (let i = 0; i < length; i++) {
      const centered = out[i] - outMean;
      out[i] = centered;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / length) || 1;
    let peak = 0;
    for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(out[i]));
    const scale = Math.min(0.16 / rms, peak > 0 ? 0.72 / peak : 1);
    for (let i = 0; i < length; i++) {
      out[i] *= scale;
    }
    return out;
  };

  return [makeChannel(0), makeChannel(1)];
}

class AudioSunriseFader {
  constructor(context, node) {
    this.context = context;
    this.node = node;
    this.startTime = null;
    this.endTime = null;
    this.node.gain.value = 1;
  }

  get active() {
    return this.startTime != null && this.endTime != null && this.context.currentTime < this.endTime;
  }

  get progress() {
    if (this.startTime == null || this.endTime == null) return null;
    const duration = this.endTime - this.startTime;
    if (duration <= 0) return 1;
    return Math.max(0, Math.min(1, (this.context.currentTime - this.startTime) / duration));
  }

  startFadeIn(durationSeconds) {
    const now = this.context.currentTime;
    const duration = Math.max(1, durationSeconds);
    this.startTime = now;
    this.endTime = now + duration;
    this.node.gain.cancelScheduledValues(now);
    this.node.gain.setValueAtTime(0, now);
    this.node.gain.linearRampToValueAtTime(1, now + duration);
  }

  cancel(restoreToFull = true) {
    const now = this.context.currentTime;
    const current = this.progress ?? 1;
    this.startTime = null;
    this.endTime = null;
    this.node.gain.cancelScheduledValues(now);
    if (restoreToFull) {
      this.node.gain.setValueAtTime(current, now);
      this.node.gain.linearRampToValueAtTime(1, now + 0.08);
    } else {
      this.node.gain.setValueAtTime(1, now);
    }
  }
}

module.exports = {
  DEFAULT_TONES,
  LOWPASS_MIN_HZ,
  LOWPASS_MAX_HZ,
  TINNITUS_NOISE_TYPES,
  TINNITUS_MIN_HZ,
  TINNITUS_MAX_HZ,
  TINNITUS_BANDWIDTH_OCTAVES,
  DEFAULT_TINNITUS,
  softnessToCutoffHz,
  formatCutoffLabel,
  formatShortCutoff,
  restoreTones,
  serializeTones,
  bandwidthOctavesToQ,
  clampNotchHz,
  restoreTinnitusSettings,
  tinnitusMasterGain,
  hasAudibleSound,
  levelsForSunrisePreset,
  generateNoiseChannels,
  AudioSunriseFader,
};
