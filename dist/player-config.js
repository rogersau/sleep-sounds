const PLAYER_VERSION = '20';
const CACHE = 'forest-rain-v' + PLAYER_VERSION;
const PREVIOUS_CACHES = ['forest-rain-v19', 'forest-rain-v18', 'forest-rain-v17', 'forest-rain-v16', 'forest-rain-v15', 'forest-rain-v14', 'forest-rain-v13', 'forest-rain-v12', 'forest-rain-v11', 'forest-rain-v10', 'forest-rain-v9', 'forest-rain-v8', 'forest-rain-v7', 'forest-rain-v6'];
const AUDIO_FILES = Object.freeze(Object.fromEntries(
  SOUNDS.map(({id, version}) => [id, id + '.wav?v=' + version])
));
const SHELL = ['./', 'index.html', 'style.css?v=17', 'sound-library.js?v=17',
  'player-config.js?v=20', 'app.js?v=16', 'gapless-player.js?v=9', 'session-settings.js?v=10',
  'audio-sleep-timer.js?v=10', 'saved-mixes.js?v=10', 'native-mix.js?v=14',
  'master-mix.js?v=8', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png'];
const FILES = [...SHELL, ...Object.values(AUDIO_FILES)];
const MIX_STORAGE_KEY = 'sleepSoundsMixV8';
function readSavedMix(storage) {
  for (const key of [MIX_STORAGE_KEY, 'forestMixV6', 'forestMix']) {
    try {
      const saved = JSON.parse(storage.getItem(key));
      if (key === 'forestMix') {
        if (Array.isArray(saved) && validLevel(saved[0])) return levelsFor({rain: saved[0] || 70});
      } else {
        const levels = restoreLevels(saved);
        if (levels) return levels;
      }
    } catch {}
  }
  return DEFAULT_LEVELS.slice();
}
