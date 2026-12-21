import { useCallback, useEffect, useRef, useState } from 'react';

import { AudioSleepTimer } from '../dist/audio-sleep-timer.js';
import type { TimerSettings } from '../dist/session-settings.js';
import { masterMix, type Levels } from './mix';
import {
  appendPlaybackLog, MODULATION_DEPTHS, readBoost, readIgnoreExternalPause, readLevels, readModulation, readTimerSettings,
  saveIgnoreExternalPause, saveModulation, saveTimerSettings, type ModulationMode,
} from './preferences.web';
import { loadActiveLayers } from './tracks.web';

type Mix = { levels: Levels; boost: number };

const WEB_MOD_PERIODS = [29, 37, 43, 53, 31, 47, 59, 41, 61, 35, 67, 51];
const FADE_SECONDS = 0.06;
const MODULATION_RAMP_SECONDS = 0.8;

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

type WebTrackModulator = {
  index: number;
  modGain: GainNode;
  modRamp: RampState;
  lfoGain?: GainNode;
  lfoRamp?: RampState;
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

class WebLoopMixer {
  readonly timer: AudioSleepTimer;
  private readonly context: AudioContext;
  private readonly output: GainNode;
  private readonly startedAt: number;
  private readonly gains = new Map<number, WebTrackGain>();
  private readonly modulators = new Map<number, WebTrackModulator>();
  private modulationDepth = 0;

  constructor(context: AudioContext) {
    this.context = context;
    this.output = context.createGain();
    this.output.connect(context.destination);
    this.timer = new AudioSleepTimer(context, this.output);
    this.startedAt = context.currentTime + 0.05;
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

  setMix(volumes: Levels, buffers: readonly (AudioBuffer | undefined)[]) {
    const now = this.context.currentTime;
    const hasNew = buffers.some((buffer, index) => buffer && !this.gains.has(index));
    const when = hasNew ? Math.max(this.startedAt, now + 0.04) : Math.max(this.startedAt, now);
    volumes.forEach((volume, index) => {
      const buffer = buffers[index];
      let track = this.gains.get(index);
      const created = !track && Boolean(buffer);
      if (!track && buffer) {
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
        source.connect(node);
        node.connect(modGain);
        modGain.connect(this.output);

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

type Session = {
  context?: AudioContext;
  mixer?: WebLoopMixer;
  mix: Mix;
  timerSettings: TimerSettings;
  pending: Promise<void>;
  command: number;
  wantsPlayback: boolean;
  ignoreExternalPause: boolean;
  modulation: ModulationMode;
  mounted: boolean;
};

function createAudioContext(): AudioContext {
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  return new Ctor();
}

export function useSoundscape() {
  const [timerSettings, setTimerSettings] = useState(readTimerSettings);
  const [ignoreExternalPause, setIgnoreExternalPauseState] = useState(readIgnoreExternalPause);
  const [modulation, setModulationState] = useState<ModulationMode>(readModulation);
  const session = useRef<Session>({
    mix: { levels: readLevels(), boost: readBoost() },
    timerSettings,
    pending: Promise.resolve(),
    command: 0,
    wantsPlayback: false,
    ignoreExternalPause,
    modulation,
    mounted: false,
  }).current;
  const [playing, setPlaying] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timerRemaining, setTimerRemaining] = useState<number | null>(null);
  const [timerFinished, setTimerFinished] = useState(false);

  const finishTimer = useCallback((pause: () => void) => {
    if (!session.mounted || !session.wantsPlayback) return;
    appendPlaybackLog('timer_finished');
    setTimerRemaining(0);
    setTimerFinished(true);
    pause();
  }, [session]);

  const requestPlayback = useCallback(function request(play: boolean, reason = 'user') {
    if (session.wantsPlayback === play) return;
    if (play && session.mix.levels.every(level => level === 0)) {
      setError('Turn up a sound to start listening.');
      return;
    }
    appendPlaybackLog(play ? 'play' : 'pause', reason);
    session.wantsPlayback = play;
    if (play) setTimerFinished(false);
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
      session.mixer.setMix(volumes, buffers);
      const timer = session.mixer.timer;
      const { minutes, fadeSeconds } = session.timerSettings;
      if (minutes && (timer.remaining ?? 0) <= 0) {
        timer.schedule(minutes * 60, fadeSeconds, () => finishTimer(() => request(false, 'timer')));
      }
      setTimerRemaining(timer.remaining);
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
        setError('Audio could not play. Tap play to try again.');
      }
    }).finally(() => {
      if (current()) setPreparing(false);
    });
  }, [finishTimer, session]);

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
      if (ctx) void ctx.close().catch(() => {});
    };
  }, [requestPlayback, session]);

  useEffect(() => {
    if (!playing || !timerSettings.minutes) return;
    const tick = setInterval(() => {
      const remaining = session.mixer?.timer.remaining;
      if (remaining == null) return;
      setTimerRemaining(Math.ceil(remaining));
      if (remaining <= 0) finishTimer(() => requestPlayback(false, 'timer'));
    }, 500);
    return () => clearInterval(tick);
  }, [playing, timerSettings.minutes, finishTimer, requestPlayback, session]);

  function updateTimer(settings: TimerSettings) {
    const sameDuration = settings.minutes === session.timerSettings.minutes;
    if (sameDuration && settings.fadeSeconds === session.timerSettings.fadeSeconds) return;
    session.timerSettings = settings;
    setTimerSettings(settings);
    saveTimerSettings(settings);
    setTimerFinished(false);

    const timer = session.mixer?.timer;
    if (!timer) return;
    const remaining = timer.remaining ?? 0;
    const activePlayback = session.wantsPlayback && session.context?.state === 'running';
    const seconds = settings.minutes
      ? (sameDuration && remaining > 0 ? remaining : activePlayback ? settings.minutes * 60 : 0)
      : 0;
    timer.schedule(seconds, settings.fadeSeconds, () => finishTimer(() => requestPlayback(false, 'timer')));
    setTimerRemaining(timer.remaining);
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

  return {
    playing, preparing, error, toggle, updateMix,
    timerSettings, timerRemaining, timerFinished, updateTimer,
    ignoreExternalPause, setIgnoreExternalPause,
    modulation, setModulation,
    androidDiagnostics: null,
    refreshDiagnostics: async () => null,
    openBatterySettings: async () => false,
  };
}
