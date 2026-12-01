const { withAppBuildGradle, withGradleProperties } = require('@expo/config-plugins');

const SIGNING_BLOCK = `        release {
            if (System.getenv("SLEEP_SOUNDS_KEYSTORE_PATH")) {
                storeFile file(System.getenv("SLEEP_SOUNDS_KEYSTORE_PATH"))
                storePassword System.getenv("SLEEP_SOUNDS_STORE_PASSWORD")
                keyAlias System.getenv("SLEEP_SOUNDS_KEY_ALIAS")
                keyPassword System.getenv("SLEEP_SOUNDS_KEY_PASSWORD")
            }
        }`;

function withAndroidRelease(config) {
  // Limit native libs to real ARM devices (drops x86/x86_64 emulator ABIs to shrink APK)
  config = withGradleProperties(config, mod => {
    const key = 'reactNativeArchitectures';
    const existing = mod.modResults.find(item => item.type === 'property' && item.key === key);
    if (existing) {
      existing.value = 'arm64-v8a,armeabi-v7a';
    } else {
      mod.modResults.push({ type: 'property', key, value: 'arm64-v8a,armeabi-v7a' });
    }
    return mod;
  });

  // Wire optional release signing config from environment variables
  config = withAppBuildGradle(config, mod => {
    let contents = mod.modResults.contents;
    if (!contents.includes('SLEEP_SOUNDS_KEYSTORE_PATH')) {
      contents = contents.replace(
        /signingConfigs\s*\{\s*debug\s*\{[\s\S]*?\}\s*\}/,
        match => match.replace(/\}\s*$/, `${SIGNING_BLOCK}\n    }`),
      );
      contents = contents.replace(
        /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?signingConfig\s+)signingConfigs\.debug/,
        '$1(System.getenv("SLEEP_SOUNDS_KEYSTORE_PATH") ? signingConfigs.release : signingConfigs.debug)',
      );
      mod.modResults.contents = contents;
    }
    return mod;
  });

  return config;
}

module.exports = withAndroidRelease;
