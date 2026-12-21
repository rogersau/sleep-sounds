const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');

const { LoopMixer } = require('../../mobile/loopMixer.ts');
const { masterMix } = require('../../mobile/mix.ts');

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

function audioGraph() {
  const sources = [];
  const gains = [];
  const context = {
    sampleRate: 24_000,
    currentTime: 0,
    createBufferSource() {
      const source = {
        connect() {},
        start(...args) { this.started = args; },
      };
      sources.push(source);
      return source;
    },
    createGain() {
      const events = [];
      const node = {
        events,
        gain: {
          value: 1,
          cancelScheduledValues(when) {
            events.push({ op: 'cancel', when });
            return this;
          },
          setValueAtTime(volume, when) {
            events.push({ op: 'set', volume, when });
            return this;
          },
          cancelAndHoldAtTime(when) {
            events.push({ op: 'hold', when });
            return this;
          },
          linearRampToValueAtTime(volume, when) {
            events.push({ op: 'ramp', volume, when });
            return this;
          },
        },
        connect() {},
      };
      gains.push(node);
      return node;
    },
  };
  return { context, sources, gains };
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
  assert.equal(gains.at(-1).gain.value, 0);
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
  const oscillators = [];
  const base = audioGraph();
  base.context.createOscillator = () => {
    const osc = {
      type: '',
      frequency: { value: 0 },
      connect() {},
      start(when) { this.startedAt = when; },
    };
    oscillators.push(osc);
    return osc;
  };
  const mixer = new LoopMixer(base.context);
  mixer.setMix([0.5, 0, 0.4], [rain, undefined, ocean]);
  assert.equal(oscillators.length, 0);

  base.context.currentTime = 5;
  mixer.setModulation(0.48);
  assert.equal(oscillators.length, 2);
  assert.notEqual(oscillators[0].frequency.value, oscillators[1].frequency.value);
  assert.ok(oscillators[0].frequency.value < 0.05);

  base.context.currentTime = 10;
  mixer.setModulation(0);
  const modAnchors = base.gains.flatMap(g => g.events).filter(e => e.op === 'set' && e.when === 10);
  assert.equal(modAnchors.length, 4);
  const modTargets = base.gains.flatMap(g => g.events).filter(e => e.op === 'ramp' && e.when === 10.8).map(e => e.volume);
  // Both modGains (created during setMix) ramp to 1, and both lazily attached lfoGains ramp to 0.
  assert.deepEqual(modTargets, [1, 1, 0, 0]);
});
