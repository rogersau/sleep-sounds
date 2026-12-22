import { useCallback, useEffect, useRef, useState } from 'react';

import { AudioSleepTimer } from '../dist/audio-sleep-timer.js';
import {
  computeSunriseSchedule, isTimerActive, secondsUntilClockTime,
  type SunriseSettings, type TimerSettings,
} from '../dist/session-settings.js';
import {
  AudioSunriseFader, DEFAULT_TINNITUS, DEFAULT_TONES, bandwidthOctavesToQ, clampNotchHz,
  generateNoiseChannels, hasAudibleSound, levelsForSunrisePreset, softnessToCutoffHz,
  tinnitusMasterGain, type TinnitusNoiseType, type TinnitusSettings, type Tones,
} from './audioDsp.js';
import { masterMix, type Levels } from './mix';
import {
  appendPlaybackLog, MODULATION_DEPTHS, readBoost, readIgnoreExternalPause, readLevels,
  readModulation, readSunriseSettings, readTimerSettings, readTinnitus, readTones,
  saveIgnoreExternalPause, saveModulation, saveSunriseSettings, saveTimerSettings,
  saveTinnitus, saveTones, type ModulationMode,
} from './preferences.web';
import { loadActiveLayers } from './tracks.web';

export type SoundscapeCallbacks = {
  onApplyExternalMix?: (update: { levels: Levels; boost: number; tones?: Tones; label?: string }) => void;
  getFavoriteMix?: () => { name: string; levels: Levels; boost: number; tones?: Tones };
};

type Mix = { levels: Levels; boost: number };

const WEB_MOD_PERIODS = [29, 37, 43, 53, 31, 47, 59, 41, 61, 35, 67, 51];
const FADE_SECONDS = 0.06;
const FILTER_RAMP_SECONDS = 0.08;
const MODULATION_RAMP_SECONDS = 0.8;
const SUNRISE_PREVIEW_SECONDS = 15;
const TEST_TONE_GAIN = 0.06;
const TEST_TONE_RAMP_SECONDS = 0.08;

type RampState = {
  startTime: number;
  endTime: number;
  startValue: number;
  endValue: number;
};

type WebTrackGain = {
  node: GainNode;
  ramp: RampState;
};

type WebTrackFilter = {
  node: BiquadFilterNode;
  freqRamp: RampState;
};

type WebTrackModulator = {
  index: number;
  modGain: GainNode;
  modRamp: RampState;
  lfoGain?: GainNode;
  lfoRamp?: RampState;
};

type WebAmbientNotchBus = {
  input: GainNode;
  dryGain: GainNode;
  dryRamp: RampState;
  wetGain: GainNode;
  wetRamp: RampState;
  notch1: BiquadFilterNode;
  notch2: BiquadFilterNode;
  freqRamp: RampState;
  qRamp: RampState;
};

type WebTinnitusGraph = {
  noiseType: TinnitusNoiseType;
  source: AudioBufferSourceNode;
  notch1: BiquadFilterNode;
  notch2: BiquadFilterNode;
  gain: GainNode;
  gainRamp: RampState;
  freqRamp: RampState;
  qRamp: RampState;
};

type WebTestToneGraph = {
  osc: OscillatorNode;
  gain: GainNode;
  gainRamp: RampState;
  freqRamp: RampState;
};

function valueAt(ramp: RampState, time: number): number {
  if (time <= ramp.startTime) return ramp.startValue;
  if (time >= ramp.endTime || ramp.endTime <= ramp.startTime) return ramp.endValue;
  const fraction = (time - ramp.startTime) / (ramp.endTime - ramp.startTime);
  return ramp.startValue + (ramp.endValue - ramp.startValue) * fraction;
}

function scheduleRamp(param: AudioParam, fromValue: number, targetValue: number, when: number, duration: number): RampState {
  const endTime = when + Math.max(0, duration);
  param.cancelScheduledValues(when);
  param.setValueAtTime(fromValue, when);
  if (endTime > when) {
    param.linearRampToValueAtTime(targetValue, endTime);
  } else {
    param.setValueAtTime(targetValue, when);
  }
  return { startTime: when, endTime, startValue: fromValue, endValue: targetValue };
}

function timerDurationSeconds(settings: TimerSettings): number {
  if (settings.stopAt) {
    return secondsUntilClockTime(settings.stopAt) ?? 0;
  }
  return settings.minutes > 0 ? settings.minutes * 60 : 0;
}

function sunriseTriggerKey(wakeAt: string, now = new Date()): string {
  return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}@${wakeAt}`;
}

class WebLoopMixer {
  readonly timer: AudioSleepTimer;
  readonly sunrise: AudioSunriseFader;
  private readonly context: AudioContext;
  private readonly output: GainNode;
  private readonly sunriseGain: GainNode;
  private readonly ambientBus: WebAmbientNotchBus;
  private readonly startedAt: number;
  private readonly gains = new Map<number, WebTrackGain>();
  private readonly filters = new Map<number, WebTrackFilter>();
  private readonly modulators = new Map<number, WebTrackModulator>();
  private readonly noiseBuffers = new Map<TinnitusNoiseType, AudioBuffer>();
  private tinnitusGraph: WebTinnitusGraph | null = null;
  private testToneGraph: WebTestToneGraph | null = null;
  private modulationDepth = 0;
  private tones: Tones = DEFAULT_TONES;
  private boost = 100;

  constructor(context: AudioContext) {
    this.context = context;
    this.output = context.createGain();
    this.output.connect(context.destination);
    this.sunriseGain = context.createGain();
    this.sunriseGain.connect(this.output);
    this.timer = new AudioSleepTimer(context, this.output);
    this.sunrise = new AudioSunriseFader(context, this.sunriseGain);
    this.startedAt = context.currentTime + 0.05;

    const now = context.currentTime;
    const initialHz = clampNotchHz(DEFAULT_TINNITUS.notchHz, context.sampleRate);
    const initialQ = bandwidthOctavesToQ(DEFAULT_TINNITUS.bandwidthOctaves);
    const input = context.createGain();
    const dryGain = context.createGain();
    dryGain.gain.value = 1;
    const wetGain = context.createGain();
    wetGain.gain.value = 0;

    const notch1 = context.createBiquadFilter();
    notch1.type = 'notch';
    notch1.frequency.value = initialHz;
    notch1.Q.value = initialQ;

    const notch2 = context.createBiquadFilter();
    notch2.type = 'notch';
    notch2.frequency.value = initialHz;
    notch2.Q.value = initialQ;

    input.connect(dryGain);
    dryGain.connect(this.sunriseGain);
    input.connect(notch1);
    notch1.connect(notch2);
    notch2.connect(wetGain);
    wetGain.connect(this.sunriseGain);

    this.ambientBus = {
      input,
      dryGain,
      dryRamp: { startTime: now, endTime: now, startValue: 1, endValue: 1 },
      wetGain,
      wetRamp: { startTime: now, endTime: now, startValue: 0, endValue: 0 },
      notch1,
      notch2,
      freqRamp: { startTime: now, endTime: now, startValue: initialHz, endValue: initialHz },
      qRamp: { startTime: now, endTime: now, startValue: initialQ, endValue: initialQ },
    };
  }

  private attachOscillator(track: WebTrackModulator, startTime: number, initialAmp: number) {
    const lfoGain = this.context.createGain();
    lfoGain.gain.value = initialAmp;
    lfoGain.gain.setValueAtTime(initialAmp, startTime);
    const lfo = this.context.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 1 / WEB_MOD_PERIODS[track.index % WEB_MOD_PERIODS.length];
    lfo.connect(lfoGain);
    lfoGain.connect(track.modGain.gain);
    lfo.start(startTime);
    track.lfoGain = lfoGain;
    track.lfoRamp = { startTime, endTime: startTime, startValue: initialAmp, endValue: initialAmp };
  }

  setModulation(depth: number) {
    const clamped = Math.max(0, Math.min(0.85, depth));
    if (clamped === this.modulationDepth) return;
    this.modulationDepth = clamped;
    const now = this.context.currentTime;
    const base = 1 - clamped / 2;
    const amp = clamped / 2;
    for (const track of this.modulators.values()) {
      const fromMod = valueAt(track.modRamp, now);
      track.modRamp = scheduleRamp(track.modGain.gain, fromMod, base, now, MODULATION_RAMP_SECONDS);
      if (amp > 0 && !track.lfoGain) {
        this.attachOscillator(track, now, 0);
      }
      if (track.lfoGain && track.lfoRamp) {
        const fromLfo = valueAt(track.lfoRamp, now);
        track.lfoRamp = scheduleRamp(track.lfoGain.gain, fromLfo, amp, now, MODULATION_RAMP_SECONDS);
      }
    }
  }

  setTones(tones: Tones) {
    this.tones = tones;
    const now = this.context.currentTime;
    for (const [index, filter] of this.filters.entries()) {
      const targetHz = softnessToCutoffHz(tones[index] ?? 0, this.context.sampleRate);
      const fromHz = valueAt(filter.freqRamp, now);
      if (fromHz === targetHz && filter.freqRamp.endValue === targetHz && filter.freqRamp.endTime <= now) {
        continue;
      }
      filter.freqRamp = scheduleRamp(filter.node.frequency, fromHz, targetHz, now, FILTER_RAMP_SECONDS);
    }
  }

  setTinnitus(settings: TinnitusSettings, boost = this.boost) {
    this.boost = boost;
    const now = this.context.currentTime;
    const targetHz = clampNotchHz(settings.notchHz, this.context.sampleRate);
    const targetQ = bandwidthOctavesToQ(settings.bandwidthOctaves);
    const targetGain = tinnitusMasterGain(settings, boost);

    const notchAmbientActive = settings.enabled && settings.notchAmbient;
    const dryTarget = notchAmbientActive ? 0 : 1;
    const wetTarget = notchAmbientActive ? 1 : 0;

    const fromAmbHz = valueAt(this.ambientBus.freqRamp, now);
    const fromAmbQ = valueAt(this.ambientBus.qRamp, now);
    this.ambientBus.freqRamp = scheduleRamp(this.ambientBus.notch1.frequency, fromAmbHz, targetHz, now, FILTER_RAMP_SECONDS);
    scheduleRamp(this.ambientBus.notch2.frequency, fromAmbHz, targetHz, now, FILTER_RAMP_SECONDS);
    this.ambientBus.qRamp = scheduleRamp(this.ambientBus.notch1.Q, fromAmbQ, targetQ, now, FILTER_RAMP_SECONDS);
    scheduleRamp(this.ambientBus.notch2.Q, fromAmbQ, targetQ, now, FILTER_RAMP_SECONDS);

    const fromDry = valueAt(this.ambientBus.dryRamp, now);
    const fromWet = valueAt(this.ambientBus.wetRamp, now);
    this.ambientBus.dryRamp = scheduleRamp(this.ambientBus.dryGain.gain, fromDry, dryTarget, now, FADE_SECONDS);
    this.ambientBus.wetRamp = scheduleRamp(this.ambientBus.wetGain.gain, fromWet, wetTarget, now, FADE_SECONDS);

    if (targetGain > 0 && (!this.tinnitusGraph || this.tinnitusGraph.noiseType !== settings.noiseType)) {
      this.startTinnitusNoise(settings.noiseType, targetHz, targetQ, targetGain, now);
      return;
    }

    if (!this.tinnitusGraph) return;
    const graph = this.tinnitusGraph;
    const fromHz = valueAt(graph.freqRamp, now);
    const fromQ = valueAt(graph.qRamp, now);
    const fromGain = valueAt(graph.gainRamp, now);

    graph.freqRamp = scheduleRamp(graph.notch1.frequency, fromHz, targetHz, now, FILTER_RAMP_SECONDS);
    scheduleRamp(graph.notch2.frequency, fromHz, targetHz, now, FILTER_RAMP_SECONDS);
    graph.qRamp = scheduleRamp(graph.notch1.Q, fromQ, targetQ, now, FILTER_RAMP_SECONDS);
    scheduleRamp(graph.notch2.Q, fromQ, targetQ, now, FILTER_RAMP_SECONDS);
    graph.gainRamp = scheduleRamp(graph.gain.gain, fromGain, targetGain, now, FADE_SECONDS);
  }

  setTestTone(active: boolean, hz: number) {
    const now = this.context.currentTime;
    const targetHz = clampNotchHz(hz, this.context.sampleRate);
    if (!active) {
      if (!this.testToneGraph) return;
      const fromGain = valueAt(this.testToneGraph.gainRamp, now);
      this.testToneGraph.gainRamp = scheduleRamp(this.testToneGraph.gain.gain, fromGain, 0, now, TEST_TONE_RAMP_SECONDS);
      return;
    }

    if (!this.testToneGraph) {
      const osc = this.context.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = targetHz;
      osc.frequency.setValueAtTime(targetHz, now);

      const gain = this.context.createGain();
      gain.gain.value = 0;
      gain.gain.setValueAtTime(0, now);

      osc.connect(gain);
      gain.connect(this.context.destination);
      osc.start(now);

      this.testToneGraph = {
        osc,
        gain,
        gainRamp: scheduleRamp(gain.gain, 0, TEST_TONE_GAIN, now, TEST_TONE_RAMP_SECONDS),
        freqRamp: { startTime: now, endTime: now, startValue: targetHz, endValue: targetHz },
      };
      return;
    }

    const fromHz = valueAt(this.testToneGraph.freqRamp, now);
    this.testToneGraph.freqRamp = scheduleRamp(this.testToneGraph.osc.frequency, fromHz, targetHz, now, 0.04);
    const fromGain = valueAt(this.testToneGraph.gainRamp, now);
    this.testToneGraph.gainRamp = scheduleRamp(this.testToneGraph.gain.gain, fromGain, TEST_TONE_GAIN, now, TEST_TONE_RAMP_SECONDS);
  }

  private getNoiseBuffer(type: TinnitusNoiseType): AudioBuffer {
    const cached = this.noiseBuffers.get(type);
    if (cached) return cached;
    const [left, right] = generateNoiseChannels(type, this.context.sampleRate, 6);
    const buffer = this.context.createBuffer(2, left.length, this.context.sampleRate);
    buffer.getChannelData(0).set(left);
    buffer.getChannelData(1).set(right);
    this.noiseBuffers.set(type, buffer);
    return buffer;
  }

  private startTinnitusNoise(
    noiseType: TinnitusNoiseType,
    targetHz: number,
    targetQ: number,
    targetGain: number,
    now: number,
  ) {
    const buffer = this.getNoiseBuffer(noiseType);
    if (this.tinnitusGraph) {
      const prev = this.tinnitusGraph;
      const fromGain = valueAt(prev.gainRamp, now);
      scheduleRamp(prev.gain.gain, fromGain, 0, now, FADE_SECONDS);
      try {
        prev.source.stop(now + FADE_SECONDS + 0.02);
      } catch {
        // Ignore if already stopped.
      }
      this.tinnitusGraph = null;
    }

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const notch1 = this.context.createBiquadFilter();
    notch1.type = 'notch';
    notch1.frequency.value = targetHz;
    notch1.Q.value = targetQ;

    const notch2 = this.context.createBiquadFilter();
    notch2.type = 'notch';
    notch2.frequency.value = targetHz;
    notch2.Q.value = targetQ;

    const gain = this.context.createGain();
    gain.gain.value = 0;
    gain.gain.setValueAtTime(0, now);

    source.connect(notch1);
    notch1.connect(notch2);
    notch2.connect(gain);
    gain.connect(this.sunriseGain);
    source.start(now);

    this.tinnitusGraph = {
      noiseType,
      source,
      notch1,
      notch2,
      gain,
      gainRamp: scheduleRamp(gain.gain, 0, targetGain, now, FADE_SECONDS),
      freqRamp: { startTime: now, endTime: now, startValue: targetHz, endValue: targetHz },
      qRamp: { startTime: now, endTime: now, startValue: targetQ, endValue: targetQ },
    };
  }

  setMix(volumes: Levels, buffers: readonly (AudioBuffer | undefined)[]) {
    const now = this.context.currentTime;
    const hasNew = buffers.some((buffer, index) => buffer && !this.gains.has(index));
    const when = hasNew ? Math.max(this.startedAt, now + 0.04) : Math.max(this.startedAt, now);
    volumes.forEach((volume, index) => {
      const buffer = buffers[index];
      let track = this.gains.get(index);
      const created = !track && Boolean(buffer);
      if (!track && buffer) {
        const filter = this.context.createBiquadFilter();
        const cutoffHz = softnessToCutoffHz(this.tones[index] ?? 0, this.context.sampleRate);
        filter.type = 'lowpass';
        filter.Q.value = 0;
        filter.frequency.value = cutoffHz;
        filter.frequency.setValueAtTime(cutoffHz, when);

        const node = this.context.createGain();
        node.gain.value = 0;
        node.gain.setValueAtTime(0, when);

        const base = 1 - this.modulationDepth / 2;
        const amp = this.modulationDepth / 2;
        const modGain = this.context.createGain();
        modGain.gain.value = base;
        modGain.gain.setValueAtTime(base, when);

        const source = this.context.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(filter);
        filter.connect(node);
        node.connect(modGain);
        modGain.connect(this.ambientBus.input);

        const modulator: WebTrackModulator = {
          index,
          modGain,
          modRamp: { startTime: when, endTime: when, startValue: base, endValue: base },
        };
        if (amp > 0) {
          this.attachOscillator(modulator, when, amp);
        }

        const offset = Math.max(0, (when - this.startedAt) % buffer.duration);
        source.start(when, offset);
        track = {
          node,
          ramp: { startTime: when, endTime: when, startValue: 0, endValue: 0 },
        };
        this.filters.set(index, {
          node: filter,
          freqRamp: { startTime: when, endTime: when, startValue: cutoffHz, endValue: cutoffHz },
        });
        this.gains.set(index, track);
        this.modulators.set(index, modulator);
      }
      if (!track) return;
      const fromValue = created ? 0 : valueAt(track.ramp, when);
      if (!created && fromValue === volume && track.ramp.endValue === volume && track.ramp.endTime <= when) {
        return;
      }
      track.ramp = scheduleRamp(track.node.gain, fromValue, volume, when, FADE_SECONDS);
    });
  }
}

type StandaloneTone = {
  context: AudioContext;
  osc: OscillatorNode;
  gain: GainNode;
};

type Session = {
  context?: AudioContext;
  mixer?: WebLoopMixer;
  mix: Mix;
  tones: Tones;
  tinnitus: TinnitusSettings;
  timerSettings: TimerSettings;
  sunriseSettings: SunriseSettings;
  pending: Promise<void>;
  command: number;
  wantsPlayback: boolean;
  ignoreExternalPause: boolean;
  modulation: ModulationMode;
  testToneActive: boolean;
  standaloneTone: StandaloneTone | null;
  pendingSunriseFadeSeconds: number | null;
  lastSunriseTriggerKey: string | null;
  mounted: boolean;
};

function createAudioContext(): AudioContext {
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  return new Ctor();
}

async function closeStandaloneTone(session: Session) {
  const tone = session.standaloneTone;
  session.standaloneTone = null;
  if (!tone) return;
  try {
    const now = tone.context.currentTime;
    tone.gain.gain.cancelScheduledValues(now);
    tone.gain.gain.setValueAtTime(tone.gain.gain.value, now);
    tone.gain.gain.linearRampToValueAtTime(0, now + 0.05);
    tone.osc.stop(now + 0.06);
  } catch {
    // Ignore cleanup errors.
  }
  await tone.context.close().catch(() => {});
}

export function useSoundscape(callbacks?: SoundscapeCallbacks) {
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const [timerSettings, setTimerSettings] = useState(readTimerSettings);
  const [sunriseSettings, setSunriseSettingsState] = useState(readSunriseSettings);
  const [ignoreExternalPause, setIgnoreExternalPauseState] = useState(readIgnoreExternalPause);
  const [modulation, setModulationState] = useState<ModulationMode>(readModulation);
  const [tones, setTonesState] = useState<Tones>(readTones);
  const [tinnitus, setTinnitusState] = useState<TinnitusSettings>(readTinnitus);
  const [testToneActive, setTestToneActiveState] = useState(false);

  const session = useRef<Session>({
    mix: { levels: readLevels(), boost: readBoost() },
    tones,
    tinnitus,
    timerSettings,
    sunriseSettings,
    pending: Promise.resolve(),
    command: 0,
    wantsPlayback: false,
    ignoreExternalPause,
    modulation,
    testToneActive: false,
    standaloneTone: null,
    pendingSunriseFadeSeconds: null,
    lastSunriseTriggerKey: null,
    mounted: false,
  }).current;
  const [playing, setPlaying] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timerRemaining, setTimerRemaining] = useState<number | null>(null);
  const [timerFinished, setTimerFinished] = useState(false);
  const [sunriseFading, setSunriseFading] = useState(false);
  const [sunriseProgress, setSunriseProgress] = useState<number | null>(null);

  const finishTimer = useCallback((pause: () => void) => {
    if (!session.mounted || !session.wantsPlayback) return;
    appendPlaybackLog('timer_finished');
    setTimerRemaining(0);
    setTimerFinished(true);
    pause();
  }, [session]);

  const requestPlayback = useCallback(function request(play: boolean, reason = 'user') {
    if (session.wantsPlayback === play) return;
    if (play && !hasAudibleSound(session.mix.levels, session.tinnitus)) {
      setError('Turn up a sound or enable the tinnitus masker to start listening.');
      return;
    }
    const sunriseSeconds = play ? session.pendingSunriseFadeSeconds : null;
    if (play) session.pendingSunriseFadeSeconds = null;

    appendPlaybackLog(play ? 'play' : 'pause', reason);
    session.wantsPlayback = play;
    if (play) {
      setTimerFinished(false);
    } else {
      session.mixer?.sunrise.cancel(false);
      setSunriseFading(false);
      setSunriseProgress(null);
    }
    const command = ++session.command;
    const current = () => session.mounted && session.command === command;
    setPreparing(play);
    setError(null);

    // Create/resume AudioContext synchronously inside the user gesture on web
    if (play) {
      session.context ??= createAudioContext();
      if (session.context.state === 'suspended') {
        void session.context.resume().catch(() => {});
      }
    }

    session.pending = session.pending.then(async () => {
      if (!current()) return;
      if (!play) {
        if (session.context?.state === 'running') await session.context.suspend();
        if (current()) setPlaying(false);
        if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused';
        return;
      }

      if (session.standaloneTone) {
        await closeStandaloneTone(session);
      }

      const context = session.context ??= createAudioContext();
      const { levels, boost } = session.mix;
      const { volumes } = masterMix(levels, boost);
      const buffers = await loadActiveLayers(context, volumes);
      if (!current()) return;

      context.onstatechange = () => {
        appendPlaybackLog('context_state', context.state);
        if (session.mounted) setPlaying(context.state === 'running');
      };
      await context.resume();
      if (!current()) return;

      if (!session.mixer) {
        session.mixer = new WebLoopMixer(context);
        session.mixer.setModulation(MODULATION_DEPTHS[session.modulation]);
      }
      session.mixer.setTones(session.tones);
      session.mixer.setTinnitus(session.tinnitus, boost);
      if (session.testToneActive) {
        session.mixer.setTestTone(true, session.tinnitus.notchHz);
      }

      if (sunriseSeconds != null && sunriseSeconds > 0) {
        session.mixer.sunrise.startFadeIn(sunriseSeconds);
        setSunriseFading(true);
        setSunriseProgress(0);
      } else {
        session.mixer.sunrise.cancel(false);
        setSunriseFading(false);
        setSunriseProgress(null);
      }

      session.mixer.setMix(volumes, buffers);

      const timer = session.mixer.timer;
      if (sunriseSeconds != null && sunriseSeconds > 0) {
        timer.schedule(0, 0);
        setTimerRemaining(null);
      } else {
        const seconds = timerDurationSeconds(session.timerSettings);
        const shouldSchedule = seconds > 0 && (Boolean(session.timerSettings.stopAt) || (timer.remaining ?? 0) <= 0);
        if (shouldSchedule) {
          timer.schedule(seconds, session.timerSettings.fadeSeconds, () => finishTimer(() => request(false, 'timer')));
        } else if (seconds === 0 && (timer.remaining ?? 0) === 0) {
          timer.schedule(0, 0);
        }
        setTimerRemaining(timer.remaining);
      }
      if ('mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing';
      if (current()) setPlaying(true);
    }).catch(async err => {
      appendPlaybackLog('error', err instanceof Error ? err.message : String(err));
      const ctx = session.context;
      session.mixer?.timer.cancelSignal();
      session.context = undefined;
      session.mixer = undefined;
      if (ctx) await ctx.close().catch(() => {});
      if (current()) {
        session.wantsPlayback = false;
        setPlaying(false);
        setTimerRemaining(null);
        setSunriseFading(false);
        setSunriseProgress(null);
        setError('Audio could not play. Tap play to try again.');
      }
    }).finally(() => {
      if (current()) setPreparing(false);
    });
  }, [finishTimer, session]);

  const triggerSunriseFade = useCallback((durationSeconds: number, preset: SunriseSettings['soundPreset'], reason: string) => {
    const nextLevels = levelsForSunrisePreset(preset, session.mix.levels);
    session.mix = { levels: nextLevels, boost: session.mix.boost };
    callbacksRef.current?.onApplyExternalMix?.({
      levels: nextLevels,
      boost: session.mix.boost,
      label: reason === 'sunrise_preview' ? 'Sunrise preview' : 'Sunrise wake-up',
    });

    appendPlaybackLog('sunrise_start', `${reason} (${Math.round(durationSeconds)}s)`);
    if (session.wantsPlayback && session.mixer && session.context?.state === 'running') {
      session.mixer.timer.schedule(0, 0);
      setTimerRemaining(null);
      setTimerFinished(false);
      session.mixer.sunrise.startFadeIn(durationSeconds);
      setSunriseFading(true);
      setSunriseProgress(0);
      const { volumes } = masterMix(nextLevels, session.mix.boost);
      void loadActiveLayers(session.context, volumes).then(buffers => {
        if (session.mounted && session.wantsPlayback && session.mixer) {
          session.mixer.setMix(volumes, buffers);
        }
      }).catch(() => {});
    } else {
      session.pendingSunriseFadeSeconds = durationSeconds;
      requestPlayback(true, reason);
    }
  }, [requestPlayback, session]);

  useEffect(() => {
    session.mounted = true;
    appendPlaybackLog('app_started');
    if ('mediaSession' in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: 'Your soundscape',
          artist: 'Sleep Sounds',
          album: 'Sleep Sounds',
        });
        const handleExternalPause = () => {
          if (session.ignoreExternalPause && session.wantsPlayback) {
            appendPlaybackLog('ignored_pause', 'media_key');
            navigator.mediaSession.playbackState = 'playing';
            return;
          }
          requestPlayback(false, 'media_key');
        };
        navigator.mediaSession.setActionHandler('play', () => requestPlayback(true, 'media_key'));
        navigator.mediaSession.setActionHandler('pause', handleExternalPause);
        navigator.mediaSession.setActionHandler('stop', handleExternalPause);
      } catch {
        // Ignore unsupported media session environments.
      }
    }
    return () => {
      session.mounted = false;
      session.wantsPlayback = false;
      session.command++;
      const ctx = session.context;
      session.mixer?.timer.cancelSignal();
      session.context = undefined;
      session.mixer = undefined;
      void closeStandaloneTone(session);
      if (ctx) void ctx.close().catch(() => {});
    };
  }, [requestPlayback, session]);

  useEffect(() => {
    if (!playing || !isTimerActive(timerSettings)) return;
    const tick = setInterval(() => {
      const remaining = session.mixer?.timer.remaining;
      if (remaining == null) return;
      setTimerRemaining(Math.ceil(remaining));
      if (remaining <= 0) finishTimer(() => requestPlayback(false, 'timer'));
    }, 500);
    return () => clearInterval(tick);
  }, [playing, timerSettings, finishTimer, requestPlayback, session]);

  useEffect(() => {
    if (!playing || !sunriseFading) return;
    const tick = setInterval(() => {
      const progress = session.mixer?.sunrise.progress;
      if (progress == null) {
        setSunriseFading(false);
        setSunriseProgress(null);
        return;
      }
      setSunriseProgress(progress);
      if (progress >= 1) {
        setSunriseFading(false);
        setSunriseProgress(null);
        appendPlaybackLog('sunrise_finished');
      }
    }, 500);
    return () => clearInterval(tick);
  }, [playing, sunriseFading, session]);

  useEffect(() => {
    if (!sunriseSettings.enabled) return;
    const checkSunrise = () => {
      const schedule = computeSunriseSchedule(sunriseSettings.wakeAt, sunriseSettings.fadeMinutes);
      if (!schedule) return;
      const key = sunriseTriggerKey(sunriseSettings.wakeAt);
      if (session.lastSunriseTriggerKey === key) return;
      if (schedule.startInSeconds <= 15) {
        session.lastSunriseTriggerKey = key;
        triggerSunriseFade(schedule.fadeSeconds, sunriseSettings.soundPreset, 'sunrise_schedule');
      }
    };
    const interval = setInterval(checkSunrise, 15_000);
    return () => clearInterval(interval);
  }, [sunriseSettings, session, triggerSunriseFade]);

  function updateTimer(settings: TimerSettings) {
    const sameDuration = settings.minutes === session.timerSettings.minutes && settings.stopAt === session.timerSettings.stopAt;
    if (sameDuration && settings.fadeSeconds === session.timerSettings.fadeSeconds) return;
    session.timerSettings = settings;
    setTimerSettings(settings);
    saveTimerSettings(settings);
    setTimerFinished(false);

    const timer = session.mixer?.timer;
    if (!timer) return;
    const remaining = timer.remaining ?? 0;
    const activePlayback = session.wantsPlayback && session.context?.state === 'running';
    let seconds = 0;
    if (settings.stopAt) {
      seconds = activePlayback ? (secondsUntilClockTime(settings.stopAt) ?? 0) : 0;
    } else if (settings.minutes > 0) {
      seconds = sameDuration && remaining > 0 ? remaining : activePlayback ? settings.minutes * 60 : 0;
    }
    timer.schedule(seconds, settings.fadeSeconds, () => finishTimer(() => requestPlayback(false, 'timer')));
    setTimerRemaining(timer.remaining);
  }

  function updateSunrise(next: SunriseSettings) {
    session.sunriseSettings = next;
    session.lastSunriseTriggerKey = null;
    setSunriseSettingsState(next);
    saveSunriseSettings(next);
    if (!next.enabled && sunriseFading) {
      session.mixer?.sunrise.cancel(true);
      setSunriseFading(false);
      setSunriseProgress(null);
    }
    appendPlaybackLog('setting', `sunrise=${next.enabled ? `${next.wakeAt}/${next.fadeMinutes}m` : 'off'}`);
  }

  function previewSunrise(levels: Levels, boost: number) {
    session.mix = { levels, boost };
    triggerSunriseFade(SUNRISE_PREVIEW_SECONDS, session.sunriseSettings.soundPreset, 'sunrise_preview');
  }

  function cancelSunriseFade() {
    session.mixer?.sunrise.cancel(true);
    setSunriseFading(false);
    setSunriseProgress(null);
  }

  function toggle(levels: Levels, boost: number) {
    session.mix = { levels, boost };
    requestPlayback(!session.wantsPlayback, 'user');
  }

  function updateMix(levels: Levels, boost: number) {
    const mix = { levels, boost };
    session.mix = mix;
    const mixer = session.mixer;
    const context = session.context;
    setError(null);
    if (!mixer || !context || !session.wantsPlayback || context.state !== 'running') return;
    mixer.setTinnitus(session.tinnitus, boost);
    const { volumes } = masterMix(levels, boost);
    void loadActiveLayers(context, volumes).then(buffers => {
      if (session.mixer === mixer && session.mix === mix && session.wantsPlayback) {
        mixer.setMix(volumes, buffers);
      }
    }).catch(() => {
      if (session.mounted && session.mix === mix && session.wantsPlayback) {
        setError('The mix could not change. Adjust a volume to try again.');
      }
    });
  }

  function setTones(next: Tones) {
    session.tones = next;
    setTonesState(next);
    saveTones(next);
    session.mixer?.setTones(next);
  }

  function setTinnitus(next: TinnitusSettings) {
    session.tinnitus = next;
    setTinnitusState(next);
    saveTinnitus(next);
    setError(null);
    if (session.mixer && session.wantsPlayback && session.context?.state === 'running') {
      session.mixer.setTinnitus(next, session.mix.boost);
    }
    if (session.testToneActive) {
      const hz = clampNotchHz(next.notchHz, session.context?.sampleRate ?? 48_000);
      if (session.mixer && session.context?.state === 'running') {
        session.mixer.setTestTone(true, hz);
      } else if (session.standaloneTone) {
        const now = session.standaloneTone.context.currentTime;
        session.standaloneTone.osc.frequency.cancelScheduledValues(now);
        session.standaloneTone.osc.frequency.setValueAtTime(session.standaloneTone.osc.frequency.value, now);
        session.standaloneTone.osc.frequency.linearRampToValueAtTime(hz, now + 0.04);
      }
    }
  }

  function setTestToneActive(active: boolean) {
    session.testToneActive = active;
    setTestToneActiveState(active);
    const hz = clampNotchHz(session.tinnitus.notchHz, session.context?.sampleRate ?? 48_000);

    if (!active) {
      session.mixer?.setTestTone(false, hz);
      void closeStandaloneTone(session);
      return;
    }

    if (session.mixer && session.context?.state === 'running') {
      session.mixer.setTestTone(true, hz);
      return;
    }

    // Create/resume synchronously inside user click gesture on web.
    try {
      const ctx = createAudioContext();
      void ctx.resume().catch(() => {});
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = hz;
      osc.frequency.setValueAtTime(hz, now);

      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(TEST_TONE_GAIN, now + TEST_TONE_RAMP_SECONDS);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      void closeStandaloneTone(session);
      session.standaloneTone = { context: ctx, osc, gain };
    } catch {
      session.testToneActive = false;
      setTestToneActiveState(false);
    }
  }

  function setIgnoreExternalPause(enabled: boolean) {
    session.ignoreExternalPause = enabled;
    setIgnoreExternalPauseState(enabled);
    saveIgnoreExternalPause(enabled);
    appendPlaybackLog('setting', `ignore_headphone_pause=${enabled}`);
  }

  function setModulation(mode: ModulationMode) {
    session.modulation = mode;
    setModulationState(mode);
    saveModulation(mode);
    session.mixer?.setModulation(MODULATION_DEPTHS[mode]);
    appendPlaybackLog('setting', `modulation=${mode}`);
  }

  function notifyFavoriteMixChanged() {
    // Web does not have an Android Quick Settings tile.
  }

  return {
    playing, preparing, error, toggle, updateMix,
    tones, setTones,
    tinnitus, setTinnitus, testToneActive, setTestToneActive,
    timerSettings, timerRemaining, timerFinished, updateTimer,
    sunriseSettings, updateSunrise, sunriseFading, sunriseProgress, previewSunrise, cancelSunriseFade,
    ignoreExternalPause, setIgnoreExternalPause,
    modulation, setModulation,
    androidDiagnostics: null,
    refreshDiagnostics: async () => null,
    openBatterySettings: async () => false,
    notifyFavoriteMixChanged,
  };
}
