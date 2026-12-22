const assert = require('node:assert/strict');
const Module = require('node:module');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const {
  patchMainApplication,
  patchProguardRules,
  renderKeepAliveModule,
  renderKeepAlivePackage,
} = require('../../plugins/withAndroidPlayback.js');

const {
  patchAndroidManifest,
  patchMainActivity,
  patchQuickProguardRules,
  renderQuickControlsBridge,
  renderSunriseAlarmReceiver,
  renderTileService,
  renderWidgetProvider,
} = require('../../plugins/withAndroidQuickControls.js');

test('withAndroidPlayback patches MainApplication.kt and proguard-rules.pro idempotently', () => {
  const sampleMainApp = `
class MainApplication : Application(), ReactApplication {
  override val reactHost: ReactHost by lazy {
    ExpoReactHostFactory.getDefaultReactHost(
      context = applicationContext,
      packageList =
        PackageList(this).packages.apply {
          // add(MyReactNativePackage())
        }
    )
  }
}
`;
  const patched = patchMainApplication(sampleMainApp);
  assert.match(patched, /add\(PlaybackKeepAlivePackage\(\)\)/);
  assert.equal(patchMainApplication(patched), patched);

  const sampleProguard = '-keep class com.facebook.react.turbomodule.** { *; }\n';
  const patchedProguard = patchProguardRules(sampleProguard, 'com.rogersau.sleepsounds');
  assert.match(patchedProguard, /-keep class com\.rogersau\.sleepsounds\.PlaybackKeepAliveModule \{ \*; \}/);
  assert.match(patchedProguard, /-keep class com\.rogersau\.sleepsounds\.PlaybackKeepAlivePackage \{ \*; \}/);
  assert.equal(patchProguardRules(patchedProguard, 'com.rogersau.sleepsounds'), patchedProguard);

  const moduleKt = renderKeepAliveModule('com.rogersau.sleepsounds');
  assert.match(moduleKt, /PowerManager\.PARTIAL_WAKE_LOCK/);
  assert.match(moduleKt, /ForegroundServiceManager\.isServiceRunning\(\)/);
  assert.match(moduleKt, /isIgnoringBatteryOptimizations/);
  assert.match(moduleKt, /fun syncQuickMixState\(/);
  assert.match(moduleKt, /fun scheduleSunriseAlarm\(/);
  const packageKt = renderKeepAlivePackage('com.rogersau.sleepsounds');
  assert.match(packageKt, /class PlaybackKeepAlivePackage : BaseReactPackage\(\)/);
});

test('withAndroidQuickControls generates Quick Settings Tile, Home Screen Widget, Sunrise Alarm and patches idempotently', () => {
  const sampleMainActivity = `package com.rogersau.sleepsounds

import android.os.Build
import android.os.Bundle
import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    setTheme(R.style.AppTheme);
    super.onCreate(null)
  }

  override fun getMainComponentName(): String = "main"
}
`;
  const patchedActivity = patchMainActivity(sampleMainActivity);
  assert.match(patchedActivity, /import android\.content\.Intent/);
  assert.match(patchedActivity, /QuickControlsBridge\.handleIntent\(intent\)/);
  assert.match(patchedActivity, /override fun onNewIntent\(intent: Intent\)/);
  assert.equal(patchMainActivity(patchedActivity), patchedActivity);

  const sampleManifest = {
    manifest: {
      application: [{ $: { 'android:name': '.MainApplication' } }],
    },
  };
  patchAndroidManifest(sampleManifest, 'com.rogersau.sleepsounds');
  patchAndroidManifest(sampleManifest, 'com.rogersau.sleepsounds');
  const app = sampleManifest.manifest.application[0];
  assert.equal(app.service.length, 1);
  assert.equal(app.service[0].$['android:name'], '.SleepSoundsTileService');
  assert.equal(app.service[0].$['android:permission'], 'android.permission.BIND_QUICK_SETTINGS_TILE');
  assert.equal(app.receiver.length, 2);
  assert.equal(app.receiver[0].$['android:name'], '.SleepSoundsWidgetProvider');
  assert.equal(app.receiver[1].$['android:name'], '.SunriseAlarmReceiver');

  const proguard = patchQuickProguardRules('-keep class foo { *; }\n', 'com.rogersau.sleepsounds');
  assert.match(proguard, /SleepSoundsTileService/);
  assert.match(proguard, /SleepSoundsWidgetProvider/);
  assert.match(proguard, /SunriseAlarmReceiver/);
  assert.equal(patchQuickProguardRules(proguard, 'com.rogersau.sleepsounds'), proguard);

  const tileKt = renderTileService('com.rogersau.sleepsounds');
  assert.match(tileKt, /class SleepSoundsTileService : TileService\(\)/);
  assert.match(tileKt, /UPSIDE_DOWN_CAKE/);
  assert.match(tileKt, /startActivityAndCollapse\(pendingIntent\)/);

  const widgetKt = renderWidgetProvider('com.rogersau.sleepsounds');
  assert.match(widgetKt, /class SleepSoundsWidgetProvider : AppWidgetProvider\(\)/);
  assert.match(widgetKt, /ACTION_WIDGET_TOGGLE/);

  const bridgeKt = renderQuickControlsBridge('com.rogersau.sleepsounds');
  assert.match(bridgeKt, /setAndAllowWhileIdle/);
  assert.match(bridgeKt, /hasActiveReactInstance/);

  const alarmKt = renderSunriseAlarmReceiver('com.rogersau.sleepsounds');
  assert.match(alarmKt, /class SunriseAlarmReceiver : BroadcastReceiver\(\)/);
});

test('mobile/preferences uses synchronous writes and persists tones, tinnitus, sunrise, and live logs', async () => {
  const files = new Map();
  let asyncWriteCalls = 0;

  globalThis.__mockExpoFs = {
    files,
    bumpAsyncWrite() {
      asyncWriteCalls++;
    },
  };

  const hooks = Module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'expo-file-system') {
        return { url: 'mock:expo-file-system', shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === 'mock:expo-file-system') {
        return {
          format: 'module',
          shortCircuit: true,
          source: `
            export const Paths = { document: '/mock/doc' };
            export class File {
              constructor(_base, name) { this.name = name; }
              textSync() {
                const { files } = globalThis.__mockExpoFs;
                if (!files.has(this.name)) throw new Error('ENOENT');
                return files.get(this.name);
              }
              writeSync(content) {
                globalThis.__mockExpoFs.files.set(this.name, content);
              }
              write() {
                globalThis.__mockExpoFs.bumpAsyncWrite();
                return Promise.resolve();
              }
            }
          `,
        };
      }
      return nextLoad(url, context);
    },
  });

  try {
    const prefsUrl = pathToFileURL(require.resolve('../../mobile/preferences.ts')).href + '?test=1';
    const prefs = await import(prefsUrl);
    const seen = [];
    const unsubscribe = prefs.subscribePlaybackLog(entries => seen.push(entries.length));

    prefs.appendPlaybackLog('app_started');
    prefs.appendPlaybackLog('play', 'user');
    prefs.appendPlaybackLog('app_state', 'background');
    prefs.saveShowPlaybackLog(true);
    prefs.saveIgnoreExternalPause(true);
    prefs.saveModulation('gentle');
    prefs.saveBoost(135);
    prefs.saveTones([40, 0, 25, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    prefs.saveTinnitus({
      enabled: true,
      level: 55,
      noiseType: 'pink',
      notchHz: 5250,
      bandwidthOctaves: 0.5,
      notchAmbient: true,
    });
    prefs.saveSunriseSettings({
      enabled: true,
      wakeAt: '06:45',
      fadeMinutes: 10,
      soundPreset: 'stream',
    });
    prefs.saveTimerSettings({ minutes: 0, fadeSeconds: 60, stopAt: '23:15' });

    assert.equal(asyncWriteCalls, 0);
    assert.deepEqual(seen, [1, 2, 3]);
    assert.deepEqual(
      prefs.readPlaybackLog().map(entry => entry.event),
      ['app_state', 'play', 'app_started'],
    );
    assert.equal(prefs.readShowPlaybackLog(), true);
    assert.equal(prefs.readIgnoreExternalPause(), true);
    assert.equal(prefs.readModulation(), 'gentle');
    assert.equal(prefs.readBoost(), 135);
    assert.equal(prefs.readTones()[0], 40);
    assert.equal(prefs.readTones()[2], 25);
    assert.deepEqual(prefs.readTinnitus(), {
      enabled: true,
      level: 55,
      noiseType: 'pink',
      notchHz: 5250,
      bandwidthOctaves: 0.5,
      notchAmbient: true,
    });
    assert.deepEqual(prefs.readSunriseSettings(), {
      enabled: true,
      wakeAt: '06:45',
      fadeMinutes: 10,
      soundPreset: 'stream',
    });
    assert.deepEqual(prefs.readTimerSettings(), {
      minutes: 0,
      fadeSeconds: 60,
      stopAt: '23:15',
    });

    prefs.saveBoost(999);
    assert.equal(prefs.readBoost(), 150);

    const persisted = JSON.parse(files.get('sleep-sounds-log.json'));
    assert.equal(persisted.length, 3);

    prefs.clearPlaybackLog();
    assert.deepEqual(prefs.readPlaybackLog(), []);
    assert.equal(seen.at(-1), 0);
    unsubscribe();
  } finally {
    hooks.deregister();
    delete globalThis.__mockExpoFs;
  }
});
