const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  DEFAULT_TIMER, DEFAULT_SUNRISE, restoreTimerSettings, restoreSunriseSettings,
  parseClockTime, formatClockTime, secondsUntilClockTime, computeSunriseSchedule, isTimerActive,
  formatRemaining, cleanMixName, restorePersonalMixes, serializePersonalMixes, favoritesFirst,
} = require('../dist/session-settings.js');

test('restores valid timer settings, clock times, and rejects invalid controls', () => {
  assert.deepEqual(restoreTimerSettings(null), DEFAULT_TIMER);
  assert.deepEqual(restoreTimerSettings({ minutes: 90, fadeSeconds: 15 }), { minutes: 90, fadeSeconds: 15 });
  assert.deepEqual(restoreTimerSettings({ minutes: 45, fadeSeconds: 300 }), { minutes: 45, fadeSeconds: 300 });
  assert.deepEqual(restoreTimerSettings({ minutes: 61, fadeSeconds: '60' }), DEFAULT_TIMER);

  assert.deepEqual(restoreTimerSettings({ minutes: 30, fadeSeconds: 60, stopAt: '23:30' }), {
    minutes: 0,
    fadeSeconds: 60,
    stopAt: '23:30',
  });
  assert.deepEqual(restoreTimerSettings({ minutes: 0, fadeSeconds: 30, stopAt: '7:05' }), {
    minutes: 0,
    fadeSeconds: 30,
    stopAt: '07:05',
  });
  assert.deepEqual(restoreTimerSettings({ minutes: 0, fadeSeconds: 30, stopAt: '25:99' }), DEFAULT_TIMER);

  assert.equal(isTimerActive(DEFAULT_TIMER), false);
  assert.equal(isTimerActive({ minutes: 30, fadeSeconds: 30 }), true);
  assert.equal(isTimerActive({ minutes: 0, fadeSeconds: 30, stopAt: '06:30' }), true);

  assert.deepEqual(parseClockTime('06:45'), { hours: 6, minutes: 45 });
  assert.equal(parseClockTime('24:00'), null);
  assert.equal(formatClockTime(6, 5), '06:05');

  const lateNight = new Date(2026, 11, 22, 22, 45, 0, 0);
  assert.equal(secondsUntilClockTime('23:30', lateNight), 45 * 60);
  assert.equal(secondsUntilClockTime('06:30', lateNight), (7 * 60 + 45) * 60);
  assert.equal(secondsUntilClockTime('22:45', lateNight), 24 * 60 * 60);

  assert.equal(formatRemaining(61.2), '1:02');
  assert.equal(formatRemaining(3660), '1:01:00');
  assert.equal(formatRemaining(-1), '0:00');
});

test('restores sunrise settings and computes fade-in start schedule cleanly', () => {
  assert.deepEqual(restoreSunriseSettings(null), DEFAULT_SUNRISE);
  assert.deepEqual(
    restoreSunriseSettings({ enabled: true, wakeAt: '6:30', fadeMinutes: 10, soundPreset: 'stream' }),
    { enabled: true, wakeAt: '06:30', fadeMinutes: 10, soundPreset: 'stream' },
  );
  assert.deepEqual(
    restoreSunriseSettings({ enabled: true, wakeAt: '99:99', fadeMinutes: 999, soundPreset: 'unknown' }),
    { enabled: true, wakeAt: '07:00', fadeMinutes: 15, soundPreset: 'current' },
  );

  const atSixForty = new Date(2026, 11, 22, 6, 40, 0, 0);
  const sched = computeSunriseSchedule('07:00', 15, atSixForty);
  assert.deepEqual(sched, {
    startInSeconds: 5 * 60,
    fadeSeconds: 15 * 60,
    wakeInSeconds: 20 * 60,
    inProgress: false,
  });

  const atSixFifty = new Date(2026, 11, 22, 6, 50, 0, 0);
  const inProgressSched = computeSunriseSchedule('07:00', 15, atSixFifty);
  assert.deepEqual(inProgressSched, {
    startInSeconds: 0,
    fadeSeconds: 10 * 60,
    wakeInSeconds: 10 * 60,
    inProgress: true,
  });
});

test('round-trips mix levels, boost, per-sound tones and favorites by sound ID', () => {
  const mixes = restorePersonalMixes([
    { name: ' Coast ', levels: { ocean: 80, brown: 22 }, boost: 120 },
    { name: 'Fireside', levels: { fireplace: 60, pink: 30 }, boost: 145, favorite: true, tones: { fireplace: 45 } },
    { name: 'COAST', levels: { rain: 80 } },
    { name: 'Silent', levels: { ocean: 0 } },
    { name: 'Invalid', levels: {}, boost: 900 },
  ]);
  assert.deepEqual(mixes.map(mix => mix.name), ['Coast', 'Fireside']);
  assert.deepEqual(favoritesFirst(mixes).map(mix => mix.name), ['Fireside', 'Coast']);
  assert.equal(mixes[0].boost, 120);
  assert.equal(mixes[0].tones, undefined);
  assert.equal(mixes[1].tones[3], 45);
  assert.deepEqual(restorePersonalMixes(serializePersonalMixes(mixes)), mixes);
  assert.equal(cleanMixName('  '), '');
  assert.equal(cleanMixName('x'.repeat(80)).length, 40);
});
