const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const { LoopMixer } = require('../../mobile/loopMixer.ts');
const { masterMix } = require('../../mobile/mix.ts');
const {
  AudioSunriseFader,
  DEFAULT_TINNITUS,
  bandwidthOctavesToQ,
  clampNotchHz,
  formatCutoffLabel,
  generateNoiseChannels,
  hasAudibleSound,
  restoreTinnitusSettings,
  softnessToCutoffHz,
} = require('../../mobile/audioDsp.js');

const webMasterMix = vm.runInNewContext(
  fs.readFileSync('dist/master-mix.js', 'utf8') + '\ncalculateMasterMix',
);

test('native gains retain the web mix and its headroom', () => {
  for (const levels of [[70, 0, 0], [90, 0, 0], [70, 40, 0], [100, 100, 100], [0, 0, 0], [0, 0, 90]]) {
    for (const boost of [100, 125, 150]) {
      const actual = masterMix(levels, boost);
      const expected = webMasterMix(levels, boost);
      assert.deepEqual(actual.volumes, Array.from(expected.volumes));
      assert.equal(actual.limited, expected.limited);
    }
  }
});

function makeParam(initial = 0) {
  const events = [];
  return {
    events,
    param: {
      value: initial,
      cancelScheduledValues(when) {
        events.push({ op: 'cancel', when });
        return this;
      },
      setValueAtTime(volume, when) {
        events.push({ op: 'set', volume, when });
        this.value = volume;
        return this;
      },
      cancelAndHoldAtTime(when) {
        events.push({ op: 'hold', when });
        return this;
      },
      linearRampToValueAtTime(volume, when) {
        events.push({ op: 'ramp', volume, when });
        this.value = volume;
        return this;
      },
    },
  };
}

function audioGraph(options = {}) {
  const sources = [];
  const gains = [];
  const filters = [];
  const oscillators = [];
  const buffers = [];

  const context = {
    sampleRate: 24_000,
    currentTime: 0,
    destination: { kind: 'destination' },
    createBufferSource() {
      const source = {
        connect(dest) { this.connectedTo = dest; },
        start(...args) { this.started = args; },
        stop(when) { this.stoppedAt = when; },
      };
      sources.push(source);
      return source;
    },
    createGain() {
      const { param, events } = makeParam(1);
      const node = {
        events,
        gain: param,
        connect(dest) { this.connectedTo = dest; },
      };
      gains.push(node);
      return node;
    },
  };

  if (options.filters) {
    context.createBiquadFilter = () => {
      const freq = makeParam(350);
      const q = makeParam(1);
      const node = {
        type: 'lowpass',
        frequency: freq.param,
        freqEvents: freq.events,
        Q: q.param,
        qEvents: q.events,
        connect(dest) { this.connectedTo = dest; },
      };
      filters.push(node);
      return node;
    };
    context.createBuffer = (channels, length, sampleRate) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      const buf = {
        numberOfChannels: channels,
        length,
        sampleRate,
        duration: length / sampleRate,
        getChannelData: ch => data[ch],
      };
      buffers.push(buf);
      return buf;
    };
  }

  if (options.oscillators) {
    context.createOscillator = () => {
      const freq = makeParam(440);
      const osc = {
        type: '',
        frequency: freq.param,
        freqEvents: freq.events,
        connect(dest) { this.connectedTo = dest; },
        start(when) { this.startedAt = when; },
        stop(when) { this.stoppedAt = when; },
      };
      oscillators.push(osc);
      return osc;
    };
  }

  return { context, sources, gains, filters, oscillators, buffers };
}

const rain = { length: 128 * 24_000, duration: 128 };
const ocean = { length: 64 * 24_000, duration: 64 };

test('rain loops natively and volume changes anchor at current time without jumping', () => {
  const { context, sources, gains } = audioGraph();
  const mixer = new LoopMixer(context);
  mixer.setMix([0.47, 0], [rain]);
  assert.equal(sources.length, 1);
  assert.equal(sources[0].loop, true);
  assert.equal(sources[0].loopEnd, rain.duration);
  assert.equal(sources[0].started.length, 2);

  context.currentTime = 260;
  mixer.setMix([0.6, 0], [rain]);
  assert.equal(sources.length, 1);
  assert.deepEqual(gains.at(-1).events.slice(-3), [
    { op: 'cancel', when: 260 },
    { op: 'set', volume: 0.47, when: 260 },
    { op: 'ramp', volume: 0.6, when: 260.06 },
  ]);
});

test('a shorter source joins on its own phase after rain has wrapped', () => {
  const { context, sources, gains } = audioGraph();
  const mixer = new LoopMixer(context);
  mixer.setMix([0.47, 0, 0], [rain]);
  context.currentTime = 3 * rain.duration + 71;
  mixer.setMix([0.4, 0, 0.3], [rain, undefined, ocean]);

  assert.equal(sources.length, 2);
  const [rainStart] = sources[0].started;
  const [oceanStart, oceanOffset] = sources[1].started;
  const frameOffset = Math.round((oceanStart - rainStart) * context.sampleRate) % ocean.length;
  assert.equal(oceanOffset * context.sampleRate, frameOffset);
  assert.equal(sources[1].loop, true);
  assert.equal(sources[1].loopEnd, ocean.duration);
  assert.deepEqual(gains.at(-1).events, [
    { op: 'cancel', when: oceanStart },
    { op: 'set', volume: 0, when: oceanStart },
    { op: 'ramp', volume: 0.3, when: oceanStart + 0.06 },
  ]);

  context.currentTime++;
  mixer.setMix([0.6, 0, 0], [rain]);
  assert.equal(sources.length, 2);
  assert.equal(gains.at(-1).events.at(-1).volume, 0);
});

test('modulation creates no oscillators when off and lazily attaches out-of-phase LFOs when enabled', () => {
  const base = audioGraph({ oscillators: true });
  const mixer = new LoopMixer(base.context);
  mixer.setMix([0.5, 0, 0.4], [rain, undefined, ocean]);
  assert.equal(base.oscillators.length, 0);

  base.context.currentTime = 5;
  mixer.setModulation(0.48);
  assert.equal(base.oscillators.length, 2);
  assert.notEqual(base.oscillators[0].frequency.value, base.oscillators[1].frequency.value);
  assert.ok(base.oscillators[0].frequency.value < 0.05);

  base.context.currentTime = 10;
  mixer.setModulation(0);
  const modAnchors = base.gains.flatMap(g => g.events).filter(e => e.op === 'set' && e.when === 10);
  assert.equal(modAnchors.length, 4);
  const modTargets = base.gains.flatMap(g => g.events).filter(e => e.op === 'ramp' && e.when === 10.8).map(e => e.volume);
  // Both modGains (created during setMix) ramp to 1, and both lazily attached lfoGains ramp to 0.
  assert.deepEqual(modTargets, [1, 1, 0, 0]);
});

test('per-sound low-pass softening bypasses at Nyquist when 0 and smoothly ramps cutoff when softened', () => {
  assert.equal(softnessToCutoffHz(0, 24_000), 12_000);
  assert.equal(softnessToCutoffHz(0, 48_000), 24_000);
  assert.equal(softnessToCutoffHz(100, 24_000), 450);
  assert.ok(softnessToCutoffHz(50, 24_000) > 1900 && softnessToCutoffHz(50, 24_000) < 2300);
  assert.equal(formatCutoffLabel(0), 'Full');
  assert.match(formatCutoffLabel(50), /kHz$/);

  const graph = audioGraph({ filters: true });
  const mixer = new LoopMixer(graph.context);
  mixer.setMix([0.5, 0], [rain]);

  const lowpassFilters = graph.filters.filter(f => f.type === 'lowpass');
  assert.equal(lowpassFilters.length, 1);
  assert.equal(lowpassFilters[0].frequency.value, 12_000);

  graph.context.currentTime = 4;
  mixer.setTones([60, 0]);
  const expectedCutoff = softnessToCutoffHz(60, 24_000);
  assert.deepEqual(lowpassFilters[0].freqEvents.slice(-3), [
    { op: 'cancel', when: 4 },
    { op: 'set', volume: 12_000, when: 4 },
    { op: 'ramp', volume: expectedCutoff, when: 4.08 },
  ]);
});

test('notched-noise tinnitus masker builds cascaded notch filters, swaps noise colours, and supports ambient notching & test tone', () => {
  assert.ok(Math.abs(bandwidthOctavesToQ(0.5) - 2.87) < 0.03);
  assert.ok(Math.abs(bandwidthOctavesToQ(1.0) - Math.SQRT2) < 0.01);
  assert.equal(clampNotchHz(99_000, 24_000), 10_000);
  assert.equal(clampNotchHz(100, 24_000), 500);

  const sanitized = restoreTinnitusSettings({
    enabled: true,
    level: 140,
    noiseType: 'white',
    notchHz: 6250,
    bandwidthOctaves: 0.25,
    notchAmbient: true,
  });
  assert.deepEqual(sanitized, {
    enabled: true,
    level: 100,
    noiseType: 'white',
    notchHz: 6250,
    bandwidthOctaves: 0.25,
    notchAmbient: true,
  });
  assert.equal(hasAudibleSound([0, 0, 0], sanitized), true);
  assert.equal(hasAudibleSound([0, 0, 0], DEFAULT_TINNITUS), false);

  // Verify seamless stereo noise generation has bounded amplitude & near-zero DC offset
  for (const type of ['pink', 'white', 'brown']) {
    const [left, right] = generateNoiseChannels(type, 24_000, 1);
    assert.equal(left.length, 24_000);
    assert.equal(right.length, 24_000);
    let sum = 0;
    let maxAbs = 0;
    for (let i = 0; i < left.length; i++) {
      sum += left[i];
      maxAbs = Math.max(maxAbs, Math.abs(left[i]), Math.abs(right[i]));
    }
    assert.ok(Math.abs(sum / left.length) < 0.01, `${type} DC offset too high`);
    assert.ok(maxAbs > 0.05 && maxAbs <= 0.85, `${type} amplitude out of expected bounds: ${maxAbs}`);
  }

  const graph = audioGraph({ filters: true, oscillators: true });
  const mixer = new LoopMixer(graph.context);
  // 2 ambient notch filters are initialized in constructor
  assert.equal(graph.filters.filter(f => f.type === 'notch').length, 2);

  graph.context.currentTime = 2;
  mixer.setTinnitus({
    enabled: true,
    level: 50,
    noiseType: 'pink',
    notchHz: 4500,
    bandwidthOctaves: 0.5,
    notchAmbient: true,
  }, 100);

  // Tinnitus masker adds 2 cascaded notch filters + 1 looping noise source
  assert.equal(graph.filters.filter(f => f.type === 'notch').length, 4);
  assert.equal(graph.sources.length, 1);
  assert.equal(graph.sources[0].loop, true);
  assert.equal(graph.buffers.length, 1);

  // Switching noise colour smoothly stops old source and starts new buffer
  graph.context.currentTime = 5;
  mixer.setTinnitus({
    enabled: true,
    level: 50,
    noiseType: 'white',
    notchHz: 6000,
    bandwidthOctaves: 0.25,
    notchAmbient: false,
  }, 100);
  assert.equal(graph.sources.length, 2);
  assert.ok(graph.sources[0].stoppedAt > 5);

  // Pitch-matching test tone starts gently and ramps down cleanly
  graph.context.currentTime = 7;
  mixer.setTestTone(true, 6000);
  assert.equal(graph.oscillators.length, 1);
  assert.equal(graph.oscillators[0].type, 'sine');
  assert.equal(graph.oscillators[0].frequency.value, 6000);

  graph.context.currentTime = 8;
  mixer.setTestTone(false, 6000);
  const toneGain = graph.gains.at(-1);
  assert.equal(toneGain.events.at(-1).volume, 0);
});

test('AudioSunriseFader schedules smooth audio-clock fade-in and cancels cleanly', () => {
  const { param, events } = makeParam(1);
  const ctx = { currentTime: 10 };
  const fader = new AudioSunriseFader(ctx, { gain: param });
  assert.equal(fader.active, false);
  assert.equal(fader.progress, null);

  fader.startFadeIn(600);
  assert.equal(fader.active, true);
  assert.deepEqual(events, [
    { op: 'cancel', when: 10 },
    { op: 'set', volume: 0, when: 10 },
    { op: 'ramp', volume: 1, when: 610 },
  ]);

  ctx.currentTime = 310;
  assert.equal(fader.progress, 0.5);

  fader.cancel(true);
  assert.equal(fader.active, false);
  assert.deepEqual(events.slice(-3), [
    { op: 'cancel', when: 310 },
    { op: 'set', volume: 0.5, when: 310 },
    { op: 'ramp', volume: 1, when: 310.08 },
  ]);
});
