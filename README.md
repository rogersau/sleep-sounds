<h1 align="center">Sleep Sounds</h1>

<p align="center"><em>Night air, softly mixed.</em></p>

<p align="center">An offline sound mixer and tinnitus masker for sleep and focus on the web, Android, and iOS.</p>

<p align="center">
  <a href="https://sleep.maybalco.com/">Open web app</a> ·
  <a href="https://github.com/rogersau/sleep-sounds/releases/tag/v1.5.0">Download v1.5.0 APK</a> ·
  <a href="#run-locally">Run locally</a> ·
  <a href="AUDIO-CREDITS.md">Audio credits</a>
</p>

<p align="center">
  <img src="docs/images/sleep-sounds-web.png" width="560" alt="The Midnight Obsidian web mixer with rain, fireplace, coffee shop, and pink noise layered together, full-tile volume faders, and a sleep timer in the floating bottom dock.">
</p>

## Mix a soundscape

- **Tactile full-tile mixer.** Built with an OLED-friendly Midnight Obsidian UI, custom icons for every sound, and subtle per-sound accent fills. Start from the horizontal presets strip or filter by **Nature**, **Ambience**, or **Noise**, then tap any tile to toggle it and drag horizontally across the tile to set its volume.
- **Per-sound high-frequency softening.** Tap the **Tone** pill on any active sound tile (or open **Tinnitus & tone shaping**) to apply a smooth low-pass filter (`10 kHz` down to `450 Hz`) and tame bright rain hiss, sharp crackles, or noise sibilance without dulling other layers.
- **Custom notched-noise tinnitus masker.** Generate seamless stereo pink, white, or brown noise with a steep cascaded notch filter tuned to your tinnitus frequency (`500–10,000 Hz`) and bandwidth (`0.25–1.5` octaves), complete with a quiet pitch-matching sine tone and an option to notch your ambient mix too.
- **Clock-time sleep timer & gentle sunrise wake-up.** Set a countdown duration (`15–120 min`) or a clock stop time (`stop at HH:MM`) with smooth fade-out up to 5 minutes, and optionally arm a gentle sunrise wake-up fade-in (`5–30 min`) with a 15-second preview.
- **Save your favourites & Android one-tap toggle.** Open **Saved mixes** to name, star, recall, rename, and delete mixes (including boost and per-sound tone). On Android, add the **Sleep Sounds Quick Settings tile** or **Home Screen widget** to toggle your top starred mix in one tap.
- **Listen offline.** MIT-licensed and completely local with no accounts, ads, or trackers. The mobile app bundles all twelve sounds, uses a foreground service plus partial wake lock on Android for reliable screen-off playback, and ships IzzyOnDroid-ready Fastlane metadata.

## Run locally

The web and mobile apps share a single Expo / React Native codebase (`App.tsx` and `mobile/`). The live web app is available at <https://sleep.maybalco.com/> (and mirrored on GitHub Pages at <https://rogersau.github.io/sleep-sounds/>).

Download the signed Android APK directly from the [v1.5.0 release](https://github.com/rogersau/sleep-sounds/releases/tag/v1.5.0), or grab the latest CI build from the [Android APK workflow](https://github.com/rogersau/sleep-sounds/actions/workflows/android-apk.yml) (retained for 30 days).

Install dependencies with Node.js 22.13+ or 24.3+:

```sh
npm ci
npm run web      # Run Expo web locally
npm run android  # Run on Android emulator or connected device
```

For Android, have the Android SDK and an emulator or connected phone ready. On a Mac with Xcode, use `npm run ios`. To export a static web build, run `npm run build:web`.

The native app bundles all twelve sounds for offline listening, remembers your mix, tone filters, tinnitus settings, timer, and sunrise schedule on device, and uses a foreground service plus partial wake lock on Android for overnight screen-off playback. To test offline and lock-screen listening, use an installed release build with the JavaScript bundle embedded.

## Development checks

```sh
# Web and shared audio
for test in tests/*.cjs; do node "$test" || exit; done
python3 tests/audio.py

# Native
npm run typecheck
npm run test:native
```

Run `npm run bundle:native` to export both native bundles to `.expo/native-export`. See the [test guide](tests/README.md) for audio test prerequisites and manual playback checks.

## Audio credits

See the [recording sources, licences, and regeneration instructions](AUDIO-CREDITS.md). Audio licensing is separate from the app source.
