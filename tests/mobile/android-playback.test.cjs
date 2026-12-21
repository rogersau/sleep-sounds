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
  const packageKt = renderKeepAlivePackage('com.rogersau.sleepsounds');
  assert.match(packageKt, /class PlaybackKeepAlivePackage : BaseReactPackage\(\)/);
});

test('mobile/preferences uses synchronous writes and delivers live playback log updates', async () => {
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
