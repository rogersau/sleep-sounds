import type { AudioBuffer, AudioContext, GainNode } from 'react-native-audio-api';

import { AudioSleepTimer } from '../dist/audio-sleep-timer.js';
import type { Levels } from './mix';

const fadeSeconds = 0.06;
const modulationRampSeconds = 0.8;
const schedulingLeadFrames = 2048;
// Prime-ratio slow periods (seconds) so layered sounds drift organically out of phase.
const modulationPeriods = [29, 37, 43, 53, 31, 47, 59, 41, 61, 35, 67, 51];

type TrackModulator = {
  modGain: GainNode;
  lfoGain: GainNode;
};

export class LoopMixer {
  readonly timer: AudioSleepTimer;
  private readonly context: AudioContext;
  private readonly output: GainNode;
  private readonly firstFrame: number;
  private readonly gains = new Map<number, GainNode>();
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
    this.modulationDepth = clamped;
    const now = this.context.currentTime;
    const base = 1 - clamped / 2;
    const amp = clamped / 2;
    for (const { modGain, lfoGain } of this.modulators.values()) {
      modGain.gain.cancelAndHoldAtTime(now).linearRampToValueAtTime(base, now + modulationRampSeconds);
      lfoGain.gain.cancelAndHoldAtTime(now).linearRampToValueAtTime(amp, now + modulationRampSeconds);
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
      let node = this.gains.get(index);
      if (!node && buffer) {
        const phase = (frame - this.firstFrame) % buffer.length;
        node = this.startLoop(index, buffer, frame, phase);
        this.gains.set(index, node);
      }
      if (!node) return;
      if (fadeFromZero) {
        node.gain.cancelScheduledValues(when);
        node.gain.setValueAtTime(0, when);
        node.gain.linearRampToValueAtTime(volume, when + rampSeconds);
      } else {
        node.gain.cancelAndHoldAtTime(when).linearRampToValueAtTime(volume, when + rampSeconds);
      }
    });
  }

  private nextStartFrame() {
    return Math.round(this.context.currentTime * this.context.sampleRate) + schedulingLeadFrames;
  }

  private startLoop(index: number, buffer: AudioBuffer, frame: number, offset: number) {
    const gain = this.context.createGain();
    gain.gain.value = 0;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    // The setter also enables wrapping in the native buffer processor.
    source.loop = true;
    source.loopEnd = buffer.duration;
    source.connect(gain);

    if (typeof this.context.createOscillator === 'function') {
      const modGain = this.context.createGain();
      modGain.gain.value = 1 - this.modulationDepth / 2;
      const lfoGain = this.context.createGain();
      lfoGain.gain.value = this.modulationDepth / 2;
      const lfo = this.context.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 1 / modulationPeriods[index % modulationPeriods.length];
      lfo.connect(lfoGain);
      lfoGain.connect(modGain.gain);
      lfo.start(frame / this.context.sampleRate);
      gain.connect(modGain);
      modGain.connect(this.output);
      this.modulators.set(index, { modGain, lfoGain });
    } else {
      gain.connect(this.output);
    }

    source.start(frame / this.context.sampleRate, offset / this.context.sampleRate);
    return gain;
  }
}
