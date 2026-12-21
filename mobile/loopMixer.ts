import type { AudioBuffer, AudioContext, AudioParam, GainNode } from 'react-native-audio-api';

import { AudioSleepTimer } from '../dist/audio-sleep-timer.js';
import type { Levels } from './mix';

const fadeSeconds = 0.06;
const modulationRampSeconds = 0.8;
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

type TrackModulator = {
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

export class LoopMixer {
  readonly timer: AudioSleepTimer;
  private readonly context: AudioContext;
  private readonly output: GainNode;
  private readonly firstFrame: number;
  private readonly gains = new Map<number, TrackGain>();
  private readonly modulators = new Map<number, TrackModulator>();
  private modulationDepth = 0;

  constructor(context: AudioContext) {
    this.context = context;
    this.output = context.createGain();
    this.output.connect(context.destination);
    this.timer = new AudioSleepTimer(context, this.output);
    this.firstFrame = this.nextStartFrame();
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
    source.connect(gain);

    if (typeof this.context.createOscillator === 'function') {
      const base = 1 - this.modulationDepth / 2;
      const amp = this.modulationDepth / 2;
      const modGain = this.context.createGain();
      modGain.gain.value = base;
      modGain.gain.setValueAtTime(base, startTime);
      gain.connect(modGain);
      modGain.connect(this.output);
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
      gain.connect(this.output);
    }

    source.start(startTime, offset / this.context.sampleRate);
    return gain;
  }
}
