import type {
  AudioBuffer, AudioBufferSourceNode, AudioContext, AudioParam, BiquadFilterNode, GainNode, OscillatorNode,
} from 'react-native-audio-api';

import { AudioSleepTimer } from '../dist/audio-sleep-timer.js';
import {
  AudioSunriseFader, DEFAULT_TINNITUS, DEFAULT_TONES, bandwidthOctavesToQ, clampNotchHz,
  generateNoiseChannels, softnessToCutoffHz, tinnitusMasterGain,
  type TinnitusNoiseType, type TinnitusSettings, type Tones,
} from './audioDsp.js';
import type { Levels } from './mix';

const fadeSeconds = 0.06;
const filterRampSeconds = 0.08;
const modulationRampSeconds = 0.8;
const testToneGainLevel = 0.06;
const testToneRampSeconds = 0.08;
const schedulingLeadFrames = 2048;
// Prime-ratio slow periods (seconds) so layered sounds drift organically out of phase.
const modulationPeriods = [29, 37, 43, 53, 31, 47, 59, 41, 61, 35, 67, 51];

type RampState = {
  startTime: number;
  endTime: number;
  startValue: number;
  endValue: number;
};

type TrackGain = {
  node: GainNode;
  ramp: RampState;
};

type TrackFilter = {
  node: BiquadFilterNode;
  freqRamp: RampState;
};

type TrackModulator = {
  index: number;
  modGain: GainNode;
  modRamp: RampState;
  lfoGain?: GainNode;
  lfoRamp?: RampState;
};

type AmbientNotchBus = {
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

type TinnitusGraph = {
  noiseType: TinnitusNoiseType;
  source: AudioBufferSourceNode;
  notch1: BiquadFilterNode;
  notch2: BiquadFilterNode;
  gain: GainNode;
  gainRamp: RampState;
  freqRamp: RampState;
  qRamp: RampState;
};

type TestToneGraph = {
  osc: OscillatorNode;
  gain: GainNode;
  gainRamp: RampState;
  freqRamp: RampState;
  active: boolean;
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

export class LoopMixer {
  readonly timer: AudioSleepTimer;
  readonly sunrise: AudioSunriseFader;
  private readonly context: AudioContext;
  private readonly output: GainNode;
  private readonly sunriseGain: GainNode;
  private readonly ambientBus: AmbientNotchBus | null;
  private readonly firstFrame: number;
  private readonly gains = new Map<number, TrackGain>();
  private readonly filters = new Map<number, TrackFilter>();
  private readonly modulators = new Map<number, TrackModulator>();
  private readonly noiseBuffers = new Map<TinnitusNoiseType, AudioBuffer>();
  private tinnitusGraph: TinnitusGraph | null = null;
  private testToneGraph: TestToneGraph | null = null;
  private modulationDepth = 0;
  private tones: Tones = DEFAULT_TONES;
  private tinnitusSettings: TinnitusSettings = { ...DEFAULT_TINNITUS };
  private boost = 100;

  constructor(context: AudioContext) {
    this.context = context;
    this.output = context.createGain();
    this.output.connect(context.destination);
    this.sunriseGain = context.createGain();
    this.sunriseGain.connect(this.output);
    this.timer = new AudioSleepTimer(context, this.output);
    this.sunrise = new AudioSunriseFader(context, this.sunriseGain);
    this.firstFrame = this.nextStartFrame();
    this.ambientBus = this.createAmbientNotchBus();
  }

  private createAmbientNotchBus(): AmbientNotchBus | null {
    if (typeof this.context.createBiquadFilter !== 'function') return null;
    const now = this.context.currentTime;
    const initialHz = clampNotchHz(DEFAULT_TINNITUS.notchHz, this.context.sampleRate);
    const initialQ = bandwidthOctavesToQ(DEFAULT_TINNITUS.bandwidthOctaves);

    const input = this.context.createGain();
    const dryGain = this.context.createGain();
    dryGain.gain.value = 1;
    const wetGain = this.context.createGain();
    wetGain.gain.value = 0;

    const notch1 = this.context.createBiquadFilter();
    notch1.type = 'notch';
    notch1.frequency.value = initialHz;
    notch1.Q.value = initialQ;

    const notch2 = this.context.createBiquadFilter();
    notch2.type = 'notch';
    notch2.frequency.value = initialHz;
    notch2.Q.value = initialQ;

    input.connect(dryGain);
    dryGain.connect(this.sunriseGain);

    input.connect(notch1);
    notch1.connect(notch2);
    notch2.connect(wetGain);
    wetGain.connect(this.sunriseGain);

    return {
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

  private ambientDestination(): GainNode {
    return this.ambientBus ? this.ambientBus.input : this.sunriseGain;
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
      track.modRamp = scheduleRamp(track.modGain.gain, fromMod, base, now, modulationRampSeconds);

      if (amp > 0 && !track.lfoGain) {
        this.attachOscillator(track, now, 0);
      }
      if (track.lfoGain && track.lfoRamp) {
        const fromLfo = valueAt(track.lfoRamp, now);
        track.lfoRamp = scheduleRamp(track.lfoGain.gain, fromLfo, amp, now, modulationRampSeconds);
      }
    }
  }

  setTones(tones: Tones) {
    this.tones = tones;
    const now = this.context.currentTime;
    for (const [index, filter] of this.filters.entries()) {
      const softness = tones[index] ?? 0;
      const targetHz = softnessToCutoffHz(softness, this.context.sampleRate);
      const fromHz = valueAt(filter.freqRamp, now);
      if (fromHz === targetHz && filter.freqRamp.endValue === targetHz && filter.freqRamp.endTime <= now) {
        continue;
      }
      filter.freqRamp = scheduleRamp(filter.node.frequency, fromHz, targetHz, now, filterRampSeconds);
    }
  }

  setTinnitus(settings: TinnitusSettings, boost = this.boost) {
    this.tinnitusSettings = settings;
    this.boost = boost;
    if (typeof this.context.createBiquadFilter !== 'function') return;

    const now = this.context.currentTime;
    const targetHz = clampNotchHz(settings.notchHz, this.context.sampleRate);
    const targetQ = bandwidthOctavesToQ(settings.bandwidthOctaves);
    const targetGain = tinnitusMasterGain(settings, boost);

    // Update optional ambient mix notching via click-free dry/wet crossfade.
    if (this.ambientBus) {
      const notchAmbientActive = settings.enabled && settings.notchAmbient;
      const dryTarget = notchAmbientActive ? 0 : 1;
      const wetTarget = notchAmbientActive ? 1 : 0;

      const fromHz = valueAt(this.ambientBus.freqRamp, now);
      const fromQ = valueAt(this.ambientBus.qRamp, now);
      this.ambientBus.freqRamp = scheduleRamp(this.ambientBus.notch1.frequency, fromHz, targetHz, now, filterRampSeconds);
      scheduleRamp(this.ambientBus.notch2.frequency, fromHz, targetHz, now, filterRampSeconds);
      this.ambientBus.qRamp = scheduleRamp(this.ambientBus.notch1.Q, fromQ, targetQ, now, filterRampSeconds);
      scheduleRamp(this.ambientBus.notch2.Q, fromQ, targetQ, now, filterRampSeconds);

      const fromDry = valueAt(this.ambientBus.dryRamp, now);
      const fromWet = valueAt(this.ambientBus.wetRamp, now);
      this.ambientBus.dryRamp = scheduleRamp(this.ambientBus.dryGain.gain, fromDry, dryTarget, now, fadeSeconds);
      this.ambientBus.wetRamp = scheduleRamp(this.ambientBus.wetGain.gain, fromWet, wetTarget, now, fadeSeconds);
    }

    // Lazily create or swap the dedicated notched-noise generator when audible.
    if (targetGain > 0 && (!this.tinnitusGraph || this.tinnitusGraph.noiseType !== settings.noiseType)) {
      this.startTinnitusNoise(settings.noiseType, targetHz, targetQ, targetGain, now);
      return;
    }

    if (!this.tinnitusGraph) return;

    const graph = this.tinnitusGraph;
    const fromHz = valueAt(graph.freqRamp, now);
    const fromQ = valueAt(graph.qRamp, now);
    const fromGain = valueAt(graph.gainRamp, now);

    graph.freqRamp = scheduleRamp(graph.notch1.frequency, fromHz, targetHz, now, filterRampSeconds);
    scheduleRamp(graph.notch2.frequency, fromHz, targetHz, now, filterRampSeconds);
    graph.qRamp = scheduleRamp(graph.notch1.Q, fromQ, targetQ, now, filterRampSeconds);
    scheduleRamp(graph.notch2.Q, fromQ, targetQ, now, filterRampSeconds);
    graph.gainRamp = scheduleRamp(graph.gain.gain, fromGain, targetGain, now, fadeSeconds);
  }

  setTestTone(active: boolean, hz: number) {
    if (typeof this.context.createOscillator !== 'function') return;
    const now = this.context.currentTime;
    const targetHz = clampNotchHz(hz, this.context.sampleRate);

    if (!active) {
      if (!this.testToneGraph) return;
      const fromGain = valueAt(this.testToneGraph.gainRamp, now);
      this.testToneGraph.gainRamp = scheduleRamp(this.testToneGraph.gain.gain, fromGain, 0, now, testToneRampSeconds);
      this.testToneGraph.active = false;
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
        gainRamp: scheduleRamp(gain.gain, 0, testToneGainLevel, now, testToneRampSeconds),
        freqRamp: { startTime: now, endTime: now, startValue: targetHz, endValue: targetHz },
        active: true,
      };
      return;
    }

    const fromHz = valueAt(this.testToneGraph.freqRamp, now);
    this.testToneGraph.freqRamp = scheduleRamp(this.testToneGraph.osc.frequency, fromHz, targetHz, now, 0.04);
    const fromGain = valueAt(this.testToneGraph.gainRamp, now);
    this.testToneGraph.gainRamp = scheduleRamp(this.testToneGraph.gain.gain, fromGain, testToneGainLevel, now, testToneRampSeconds);
    this.testToneGraph.active = true;
  }

  private getNoiseBuffer(type: TinnitusNoiseType): AudioBuffer | null {
    if (typeof this.context.createBuffer !== 'function') return null;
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
    if (!buffer) return;

    if (this.tinnitusGraph) {
      const prev = this.tinnitusGraph;
      const fromGain = valueAt(prev.gainRamp, now);
      scheduleRamp(prev.gain.gain, fromGain, 0, now, fadeSeconds);
      try {
        prev.source.stop(now + fadeSeconds + 0.02);
      } catch {
        // Ignore if source already stopped.
      }
      this.tinnitusGraph = null;
    }

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.loopEnd = buffer.duration;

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
      gainRamp: scheduleRamp(gain.gain, 0, targetGain, now, fadeSeconds),
      freqRamp: { startTime: now, endTime: now, startValue: targetHz, endValue: targetHz },
      qRamp: { startTime: now, endTime: now, startValue: targetQ, endValue: targetQ },
    };
  }

  setMix(volumes: Levels, buffers: readonly (AudioBuffer | undefined)[], rampSeconds = fadeSeconds, fadeFromZero = false) {
    let frame = Math.max(this.firstFrame, Math.round(this.context.currentTime * this.context.sampleRate));
    if (buffers.some((buffer, index) => buffer && !this.gains.has(index))) {
      frame = Math.max(this.firstFrame, this.nextStartFrame());
    }

    const when = frame / this.context.sampleRate;
    volumes.forEach((volume, index) => {
      const buffer = buffers[index];
      let track = this.gains.get(index);
      const created = !track && Boolean(buffer);
      if (!track && buffer) {
        const phase = (frame - this.firstFrame) % buffer.length;
        const node = this.startLoop(index, buffer, frame, phase);
        track = {
          node,
          ramp: { startTime: when, endTime: when, startValue: 0, endValue: 0 },
        };
        this.gains.set(index, track);
      }
      if (!track) return;
      const fromValue = (fadeFromZero || created) ? 0 : valueAt(track.ramp, when);
      if (!fadeFromZero && !created && fromValue === volume && track.ramp.endValue === volume && track.ramp.endTime <= when) {
        return;
      }
      track.ramp = scheduleRamp(track.node.gain, fromValue, volume, when, rampSeconds);
    });
  }

  private nextStartFrame() {
    return Math.round(this.context.currentTime * this.context.sampleRate) + schedulingLeadFrames;
  }

  private attachOscillator(track: TrackModulator, startTime: number, initialAmp: number) {
    if (typeof this.context.createOscillator !== 'function') return;
    const lfoGain = this.context.createGain();
    lfoGain.gain.value = initialAmp;
    lfoGain.gain.setValueAtTime(initialAmp, startTime);
    const lfo = this.context.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 1 / modulationPeriods[track.index % modulationPeriods.length];
    lfo.connect(lfoGain);
    lfoGain.connect(track.modGain.gain);
    lfo.start(startTime);
    track.lfoGain = lfoGain;
    track.lfoRamp = { startTime, endTime: startTime, startValue: initialAmp, endValue: initialAmp };
  }

  private startLoop(index: number, buffer: AudioBuffer, frame: number, offset: number) {
    const startTime = frame / this.context.sampleRate;
    const gain = this.context.createGain();
    gain.gain.value = 0;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    // The setter also enables wrapping in the native buffer processor.
    source.loop = true;
    source.loopEnd = buffer.duration;

    if (typeof this.context.createBiquadFilter === 'function') {
      const filter = this.context.createBiquadFilter();
      const cutoffHz = softnessToCutoffHz(this.tones[index] ?? 0, this.context.sampleRate);
      filter.type = 'lowpass';
      filter.Q.value = 0;
      filter.frequency.value = cutoffHz;
      filter.frequency.setValueAtTime(cutoffHz, startTime);
      source.connect(filter);
      filter.connect(gain);
      this.filters.set(index, {
        node: filter,
        freqRamp: { startTime, endTime: startTime, startValue: cutoffHz, endValue: cutoffHz },
      });
    } else {
      source.connect(gain);
    }

    const dest = this.ambientDestination();
    if (typeof this.context.createOscillator === 'function') {
      const base = 1 - this.modulationDepth / 2;
      const amp = this.modulationDepth / 2;
      const modGain = this.context.createGain();
      modGain.gain.value = base;
      modGain.gain.setValueAtTime(base, startTime);
      gain.connect(modGain);
      modGain.connect(dest);
      const track: TrackModulator = {
        index,
        modGain,
        modRamp: { startTime, endTime: startTime, startValue: base, endValue: base },
      };
      // Only create and attach an LFO oscillator when modulation is actually enabled.
      if (amp > 0) {
        this.attachOscillator(track, startTime, amp);
      }
      this.modulators.set(index, track);
    } else {
      gain.connect(dest);
    }

    source.start(startTime, offset / this.context.sampleRate);
    return gain;
  }
}
