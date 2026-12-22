import Slider from '@react-native-community/slider';
import { useCallback, useEffect, useState } from 'react';
import { Image, Linking, Platform, Pressable, ScrollView, StatusBar, StyleSheet, Switch, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { SOUNDS, SOUND_GROUPS, PRESETS, levelsFor } from './dist/sound-library.js';
import { favoritesFirst, formatRemaining, isTimerActive } from './dist/session-settings.js';
import { DEFAULT_TONES, type TinnitusSettings, type Tones } from './mobile/audioDsp.js';
import { BottomSheet, SavedMixes, SleepTimer } from './mobile/SessionControls';
import { MiniPlayer } from './mobile/MiniPlayer';
import { SoundTile } from './mobile/SoundTile';
import { TinnitusAndToneSheet, type ShapingTab } from './mobile/TinnitusControls';
import { uiIcons } from './mobile/icons';
import {
  clearPlaybackLog, MODULATION_MODES, readBoost, readLevels, readPersonalMixes, readPlaybackLog,
  readShowPlaybackLog, saveBoost, saveLevels, saveShowPlaybackLog, subscribePlaybackLog,
  type ModulationMode, type PlaybackLogEntry,
} from './mobile/preferences';
import { useSoundscape } from './mobile/useSoundscape';
import { masterMix, type Levels } from './mobile/mix';
import { colors } from './mobile/theme';

const icon = require('./dist/icon-192.png');
const presets = PRESETS.map(preset => ({ ...preset, levels: levelsFor(preset.mix) }));
const defaultSoundLevels = SOUNDS.map((_, index) => presets.find(preset => preset.levels[index] > 0)?.levels[index] ?? 60);

type VolumeControlProps = {
  title: string;
  description: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled: boolean;
  onChange: (value: number) => void;
};

function VolumeControl({ title, description, value, min = 0, max = 100, step = 1, disabled, onChange }: VolumeControlProps) {
  const [preview, setPreview] = useState<number | null>(null);
  return (
    <View style={styles.settingCard}>
      <View style={styles.levelLabel}>
        <Text style={styles.levelTitle}>{title}</Text>
        <Text style={styles.levelValue}>{Math.round(preview ?? value)}%</Text>
      </View>
      <Slider
        style={styles.slider}
        accessibilityLabel={title}
        accessibilityHint={description}
        minimumValue={min}
        maximumValue={max}
        step={step}
        value={value}
        disabled={disabled}
        minimumTrackTintColor="#8cc4ff"
        maximumTrackTintColor={colors.hairlineStrong}
        thumbTintColor="#dce7f7"
        onValueChange={setPreview}
        onSlidingComplete={next => {
          setPreview(null);
          onChange(Math.round(next));
        }}
      />
      <Text style={styles.small}>{description}</Text>
    </View>
  );
}

function summarizeActive(levels: Levels, tinnitus: TinnitusSettings) {
  const active: { title: string; level: number }[] = SOUNDS.map((sound, index) => ({
    title: sound.title as string,
    level: levels[index],
  })).filter(item => item.level > 0);
  if (tinnitus.enabled && tinnitus.level > 0) {
    active.push({ title: `Notch ${(tinnitus.notchHz / 1000).toFixed(1)}k`, level: tinnitus.level });
  }
  if (!active.length) return { subtitle: 'Night air, softly mixed.', dock: 'No sounds active', count: 0 };
  if (active.length === 1) {
    const label = `${active[0].title} · ${active[0].level}%`;
    return { subtitle: label, dock: label, count: 1 };
  }
  const names = active.slice(0, 2).map(item => item.title).join(', ');
  const extra = active.length > 2 ? ` +${active.length - 2}` : '';
  return {
    subtitle: `${names}${extra}`,
    dock: `${active.length} sounds · ${names}${extra}`,
    count: active.length,
  };
}

const modulationLabels: Record<ModulationMode, string> = {
  off: 'Off',
  subtle: 'Subtle',
  gentle: 'Gentle',
  deep: 'Deep',
};

function formatLogTime(timestamp: number) {
  const date = new Date(timestamp);
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()];
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function PlayerScreen() {
  const insets = useSafeAreaInsets();
  const [levels, setLevels] = useState(readLevels);
  const [boost, setBoost] = useState(readBoost);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);
  const [sheet, setSheet] = useState<'timer' | 'saved' | 'settings' | 'shaping' | null>(null);
  const [shapingTab, setShapingTab] = useState<ShapingTab>('tinnitus');
  const [focusSoundIndex, setFocusSoundIndex] = useState<number | null>(null);
  const [showPlaybackLog, setShowPlaybackLog] = useState(readShowPlaybackLog);
  const [playbackLog, setPlaybackLog] = useState<PlaybackLogEntry[]>(() => (readShowPlaybackLog() ? readPlaybackLog() : []));
  const [linkError, setLinkError] = useState(false);
  const [draggingSound, setDraggingSound] = useState(false);

  const getFavoriteMix = useCallback(() => {
    const saved = favoritesFirst(readPersonalMixes());
    const top = saved[0];
    if (top) {
      return { name: top.name, levels: top.levels, boost: top.boost, tones: top.tones };
    }
    const currentLevels = levels.some(l => l > 0) ? levels : presets[0].levels;
    return { name: 'Current mix', levels: currentLevels, boost };
  }, [boost, levels]);

  const onApplyExternalMix = useCallback((update: { levels: Levels; boost: number; tones?: Tones }) => {
    setLevels(update.levels);
    setBoost(update.boost);
    saveLevels(update.levels);
    saveBoost(update.boost);
  }, []);

  const audio = useSoundscape({ getFavoriteMix, onApplyExternalMix });

  useEffect(() => {
    if (!showPlaybackLog) return;
    setPlaybackLog(readPlaybackLog());
    return subscribePlaybackLog(setPlaybackLog);
  }, [showPlaybackLog]);

  function openSettings() {
    if (showPlaybackLog) setPlaybackLog(readPlaybackLog());
    void audio.refreshDiagnostics();
    setSheet('settings');
  }

  function openShaping(tab: ShapingTab, soundIndex: number | null = null) {
    setShapingTab(tab);
    setFocusSoundIndex(soundIndex);
    setSheet('shaping');
  }

  function closeSheet() {
    if (sheet === 'shaping' && audio.testToneActive) {
      audio.setTestToneActive(false);
    }
    setSheet(null);
  }

  function togglePlaybackLog(enabled: boolean) {
    setShowPlaybackLog(enabled);
    saveShowPlaybackLog(enabled);
    if (enabled) setPlaybackLog(readPlaybackLog());
  }

  function applyLevels(next: Levels, nextBoost = boost, nextTones?: Tones) {
    setLevels(next);
    setBoost(nextBoost);
    saveLevels(next);
    saveBoost(nextBoost);
    if (nextTones) {
      audio.setTones(nextTones);
    }
    audio.updateMix(next, nextBoost);
  }

  function applyBoost(next: number) {
    setBoost(next);
    saveBoost(next);
    audio.updateMix(levels, next);
  }

  function changeSound(index: number, value: number, commit: boolean) {
    const next = levels.map((level, i) => i === index ? value : level);
    if (commit) applyLevels(next);
    else audio.updateMix(next, boost);
  }

  function clearAll() {
    const zeros = SOUNDS.map(() => 0);
    setLevels(zeros);
    saveLevels(zeros);
    if (audio.tinnitus.enabled) {
      audio.setTinnitus({ ...audio.tinnitus, enabled: false });
    }
    if (audio.playing) {
      audio.toggle(zeros, boost);
    } else {
      audio.updateMix(zeros, boost);
    }
  }

  const summary = summarizeActive(levels, audio.tinnitus);
  const softenedCount = audio.tones.filter(value => value > 0).length;
  const shapingActive = audio.tinnitus.enabled || softenedCount > 0;
  const boostDescription = masterMix(levels, boost).limited
    ? 'Headroom protection is active. The sound balance is unchanged.'
    : 'Increase gradually, especially with headphones.';

  const playbackStatus = audio.error
    ?? (audio.sunriseFading && audio.sunriseProgress != null
      ? `Sunrise fade-in · ${Math.round(audio.sunriseProgress * 100)}%`
      : audio.timerFinished ? 'Sleep timer finished'
        : audio.preparing ? 'Preparing audio…'
          : audio.playing
            ? (audio.tinnitus.enabled ? `Playing · Notched ${(audio.tinnitus.notchHz / 1000).toFixed(1)} kHz` : 'Playing · Screen-off safe')
            : audio.sunriseSettings.enabled
              ? `Sunrise ready · ${audio.sunriseSettings.wakeAt}`
              : 'Tap play to listen');

  const timerActive = isTimerActive(audio.timerSettings) || audio.sunriseSettings.enabled;
  const timerBadge = audio.timerSettings.stopAt
    ? (audio.timerRemaining != null && audio.timerRemaining > 0
      ? formatRemaining(audio.timerRemaining)
      : `→ ${audio.timerSettings.stopAt}`)
    : audio.timerSettings.minutes
      ? (audio.timerRemaining != null && audio.timerRemaining > 0
        ? formatRemaining(audio.timerRemaining)
        : `${audio.timerSettings.minutes}m`)
      : audio.sunriseSettings.enabled
        ? `☀ ${audio.sunriseSettings.wakeAt}`
        : 'Off';

  const orderedSounds = SOUND_GROUPS.flatMap(group =>
    SOUNDS.map((sound, index) => ({ sound, index })).filter(({ sound }) => sound.group === group),
  );
  const visibleSounds = activeGroup
    ? orderedSounds.filter(({ sound }) => sound.group === activeGroup)
    : orderedSounds;

  const ambientGradient: [string, string] = audio.sunriseFading
    ? ['rgba(249, 184, 120, 0.30)', 'rgba(7, 10, 15, 0)']
    : [audio.playing ? 'rgba(66, 112, 174, 0.26)' : 'rgba(56, 94, 146, 0.16)', 'rgba(7, 10, 15, 0)'];

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'left', 'right']}>
      <StatusBar barStyle="light-content" />
      <LinearGradient
        pointerEvents="none"
        colors={ambientGradient}
        style={styles.ambientTop}
      />

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: 112 + insets.bottom }]}
        scrollEnabled={!draggingSound}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.content}>
          <View style={styles.topbar}>
            <View style={styles.brandWrap}>
              <Image source={icon} style={styles.appIcon} accessible={false} />
              <View style={styles.brandCopy}>
                <Text accessibilityRole="header" style={styles.appTitle}>Sleep Sounds</Text>
                <Text style={styles.subtitle} numberOfLines={1}>{summary.subtitle}</Text>
              </View>
            </View>
            <View style={styles.headerActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Tinnitus masker and tone shaping"
                onPress={() => openShaping('tinnitus', null)}
                style={({ pressed }) => [
                  styles.shapingBtn,
                  shapingActive && styles.shapingBtnActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.shapingBtnText, shapingActive && styles.shapingBtnTextActive]}>
                  {audio.tinnitus.enabled ? `Notch ${(audio.tinnitus.notchHz / 1000).toFixed(1)}k` : 'Tinnitus'}
                </Text>
                {shapingActive && <View style={styles.activeDot} />}
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Saved mixes"
                onPress={() => setSheet('saved')}
                style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              >
                <Image source={uiIcons.saved} style={styles.iconBtnImg} accessible={false} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Settings"
                onPress={openSettings}
                style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
              >
                <Image source={uiIcons.settings} style={styles.iconBtnImg} accessible={false} />
              </Pressable>
            </View>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presets}>
            {presets.map(preset => {
              const selected = preset.levels.every((level, index) => level === levels[index]);
              return (
                <Pressable
                  key={preset.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected, disabled: audio.preparing }}
                  disabled={audio.preparing}
                  style={({ pressed }) => [styles.preset, selected && styles.presetSelected, pressed && styles.pressed]}
                  onPress={() => applyLevels(preset.levels)}
                >
                  <Text style={[styles.presetText, selected && styles.presetTextSelected]}>{preset.title}</Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={styles.filterBar}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
              {[null, ...SOUND_GROUPS].map(group => {
                const count = group ? SOUNDS.filter(sound => sound.group === group).length : SOUNDS.length;
                const selected = activeGroup === group;
                return (
                  <Pressable
                    key={group ?? 'all'}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setActiveGroup(group)}
                    style={({ pressed }) => [styles.filterPill, selected && styles.filterPillSelected, pressed && styles.pressed]}
                  >
                    <Text style={[styles.filterText, selected && styles.filterTextSelected]}>
                      {group ?? 'All'} {count}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            {summary.count > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Clear active sounds"
                disabled={audio.preparing}
                onPress={clearAll}
                style={({ pressed }) => [styles.clearBtn, pressed && styles.pressed]}
              >
                <Text style={styles.clearText}>Clear</Text>
              </Pressable>
            )}
          </View>

          <View style={styles.soundTiles}>
            {visibleSounds.map(({ sound, index }) => (
              <SoundTile
                key={sound.id}
                id={sound.id}
                title={sound.title}
                description={sound.description}
                value={levels[index]}
                defaultValue={defaultSoundLevels[index]}
                softness={audio.tones[index] ?? 0}
                disabled={audio.preparing}
                onChange={(value, commit) => changeSound(index, value, commit)}
                onOpenTone={() => openShaping('tone', index)}
                onDragChange={setDraggingSound}
              />
            ))}
          </View>

          <Text style={styles.hint}>Tap to toggle · Drag for volume · Tap Tone on active tiles to soften highs</Text>
        </View>
      </ScrollView>

      <View style={[styles.dockWrap, { bottom: 12 + insets.bottom }]} pointerEvents="box-none">
        <View style={styles.dockInner}>
          <MiniPlayer
            playing={audio.playing}
            preparing={audio.preparing}
            mixTitle={summary.dock}
            statusText={playbackStatus}
            isError={Boolean(audio.error)}
            timerBadge={timerBadge}
            timerActive={timerActive}
            onToggle={() => audio.toggle(levels, boost)}
            onOpenTimer={() => setSheet('timer')}
          />
        </View>
      </View>

      <BottomSheet visible={sheet === 'timer'} title="Sleep timer & sunrise" onClose={closeSheet}>
        <SleepTimer
          settings={audio.timerSettings}
          remaining={audio.timerRemaining}
          playing={audio.playing}
          finished={audio.timerFinished}
          disabled={audio.preparing}
          onChange={audio.updateTimer}
          sunrise={audio.sunriseSettings}
          sunriseFading={audio.sunriseFading}
          sunriseProgress={audio.sunriseProgress}
          onChangeSunrise={audio.updateSunrise}
          onPreviewSunrise={() => audio.previewSunrise(levels, boost)}
          onCancelSunriseFade={audio.cancelSunriseFade}
        />
      </BottomSheet>

      <BottomSheet visible={sheet === 'shaping'} title="Tinnitus & tone shaping" onClose={closeSheet}>
        <TinnitusAndToneSheet
          initialTab={shapingTab}
          focusSoundIndex={focusSoundIndex}
          levels={levels}
          tones={audio.tones}
          tinnitus={audio.tinnitus}
          testToneActive={audio.testToneActive}
          disabled={audio.preparing}
          onChangeTones={audio.setTones}
          onChangeTinnitus={audio.setTinnitus}
          onToggleTestTone={audio.setTestToneActive}
        />
      </BottomSheet>

      <BottomSheet visible={sheet === 'saved'} title="Saved mixes" onClose={closeSheet}>
        <SavedMixes
          levels={levels}
          boost={boost}
          tones={audio.tones}
          disabled={audio.preparing}
          onRecall={mix => {
            applyLevels(mix.levels, mix.boost, mix.tones ?? DEFAULT_TONES);
            setSheet(null);
          }}
          onMixesChanged={audio.notifyFavoriteMixChanged}
        />
      </BottomSheet>

      <BottomSheet visible={sheet === 'settings'} title="Settings" onClose={closeSheet}>
        {Platform.OS === 'android' && audio.androidDiagnostics && (
          <View style={styles.settingCard}>
            <View style={styles.levelLabel}>
              <Text style={styles.levelTitle}>Background playback</Text>
              <Text style={audio.androidDiagnostics.batteryUnrestricted ? styles.statusGood : styles.statusWarn}>
                {audio.androidDiagnostics.batteryUnrestricted ? 'Unrestricted' : 'Optimized'}
              </Text>
            </View>
            <Text style={styles.small}>
              {audio.androidDiagnostics.batteryUnrestricted
                ? 'Android battery optimization is disabled for Sleep Sounds so background playback can run uninterrupted.'
                : 'Android may pause or freeze background audio while Battery usage is set to Optimized or Restricted. Open App info → Battery → Unrestricted.'}
            </Text>
            {!audio.androidDiagnostics.batteryUnrestricted && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Open Android battery settings"
                onPress={() => { void audio.openBatterySettings(); }}
                style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
              >
                <Text style={styles.actionBtnText}>Open battery settings</Text>
              </Pressable>
            )}
          </View>
        )}

        {Platform.OS === 'android' && (
          <View style={styles.settingCard}>
            <Text style={styles.levelTitle}>Quick Settings tile &amp; widget</Text>
            <Text style={styles.small}>
              Pull down Android Quick Settings → Edit to add the Sleep Sounds tile, or place the Sleep Sounds Favourite widget on your home screen for one-tap playback of your starred mix.
            </Text>
          </View>
        )}

        <View style={styles.settingCard}>
          <View style={styles.switchRow}>
            <View style={styles.switchCopy}>
              <Text style={styles.levelTitle}>Ignore headphone pause</Text>
              <Text style={styles.small}>
                Keep playing if your sleep headphones or lock-screen pause button is pressed accidentally. You can still pause inside the app.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Ignore headphone pause"
              value={audio.ignoreExternalPause}
              onValueChange={audio.setIgnoreExternalPause}
              trackColor={{ false: colors.hairlineStrong, true: 'rgba(140, 196, 255, 0.45)' }}
              thumbColor={audio.ignoreExternalPause ? '#8cc4ff' : colors.muted}
            />
          </View>
        </View>

        <View style={styles.settingCard}>
          <Text style={styles.levelTitle}>Volume modulation</Text>
          <View style={styles.modChips}>
            {MODULATION_MODES.map(mode => {
              const selected = audio.modulation === mode;
              return (
                <Pressable
                  key={mode}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => audio.setModulation(mode)}
                  style={({ pressed }) => [
                    styles.modChip,
                    selected && styles.modChipSelected,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.modChipText, selected && styles.modChipTextSelected]}>
                    {modulationLabels[mode]}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={styles.small}>
            Slowly swells each active sound at its own pace so the soundscape feels organic and never static.
          </Text>
        </View>

        <VolumeControl
          title="Volume boost"
          description={boostDescription}
          value={boost}
          min={100}
          max={150}
          step={5}
          disabled={audio.preparing}
          onChange={applyBoost}
        />

        <View style={styles.settingCard}>
          <Text style={styles.sectionLabel}>OFFLINE &amp; AUDIO CREDITS</Text>
          <Text style={styles.small}>
            Every sound is bundled for offline listening. Start playback before locking your screen.
          </Text>
          <Text style={styles.small}>
            Recordings are CC0. Noise tracks are generated.
          </Text>
          <View style={styles.creditsList}>
            {SOUNDS.map(sound => 'source' in sound && (
              <Text
                key={sound.id}
                accessibilityRole="link"
                style={styles.link}
                onPress={() => {
                  setLinkError(false);
                  void Linking.openURL(sound.source).catch(() => setLinkError(true));
                }}
              >
                {sound.title} · {sound.credit}
              </Text>
            ))}
          </View>
          {linkError && (
            <Text accessibilityLiveRegion="polite" style={[styles.small, styles.error]}>
              The source link could not open.
            </Text>
          )}
        </View>

        <View style={styles.settingCard}>
          <View style={styles.switchRow}>
            <View style={styles.switchCopy}>
              <Text style={styles.levelTitle}>Diagnostics log</Text>
              <Text style={styles.small}>
                Show recent playback, Bluetooth route, and interruption events for troubleshooting.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Diagnostics log"
              value={showPlaybackLog}
              onValueChange={togglePlaybackLog}
              trackColor={{ false: colors.hairlineStrong, true: 'rgba(140, 196, 255, 0.45)' }}
              thumbColor={showPlaybackLog ? '#8cc4ff' : colors.muted}
            />
          </View>
          {showPlaybackLog && (
            <>
              {Platform.OS === 'android' && audio.androidDiagnostics && (
                <Text style={styles.logDetail}>
                  FGS: {audio.androidDiagnostics.fgsRunning ? 'running' : 'stopped'} · WakeLock: {audio.androidDiagnostics.wakeLockHeld ? 'held' : 'off'} · Battery: {audio.androidDiagnostics.batteryUnrestricted ? 'unrestricted' : 'optimized'} · Notifications: {audio.androidDiagnostics.notificationsEnabled ? 'on' : 'off'}
                </Text>
              )}
              <View style={styles.logHeader}>
                <Text style={styles.sectionLabel}>PLAYBACK LOG</Text>
                {playbackLog.length > 0 && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Clear playback log"
                    onPress={() => {
                      clearPlaybackLog();
                      setPlaybackLog([]);
                    }}
                    style={({ pressed }) => [styles.logClearBtn, pressed && styles.pressed]}
                  >
                    <Text style={styles.logClearText}>Clear</Text>
                  </Pressable>
                )}
              </View>
              {playbackLog.length === 0 ? (
                <Text style={styles.small}>No events recorded yet.</Text>
              ) : (
                <View style={styles.logList}>
                  {playbackLog.slice(0, 30).map((entry, idx) => (
                    <Text key={`${entry.time}-${idx}`} style={styles.logLine}>
                      <Text style={styles.logTime}>{formatLogTime(entry.time)} </Text>
                      <Text style={styles.logEvent}>{entry.event}</Text>
                      {entry.detail ? <Text style={styles.logDetail}> · {entry.detail}</Text> : null}
                    </Text>
                  ))}
                </View>
              )}
            </>
          )}
        </View>
      </BottomSheet>
    </SafeAreaView>
  );
}

export default function App() {
  return <SafeAreaProvider><PlayerScreen /></SafeAreaProvider>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.background,
  },
  ambientTop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 260,
  },
  scroll: {
    paddingHorizontal: 16,
    paddingTop: 14,
    alignItems: 'center',
  },
  content: {
    width: '100%',
    maxWidth: 640,
    gap: 14,
  },
  topbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  brandWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    flex: 1,
  },
  appIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
  },
  brandCopy: {
    flex: 1,
    gap: 1,
  },
  appTitle: {
    color: colors.text,
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  subtitle: {
    color: colors.muted,
    fontSize: 13,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  shapingBtn: {
    height: 42,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surface,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  shapingBtnActive: {
    backgroundColor: colors.timerActiveBg,
    borderColor: colors.timerActiveBorder,
  },
  shapingBtnText: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  shapingBtnTextActive: {
    color: colors.timerActiveText,
  },
  activeDot: {
    width: 6,
    height: 6,
    borderRadius: 999,
    backgroundColor: '#8cc4ff',
  },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtnImg: {
    width: 19,
    height: 19,
    tintColor: colors.muted,
  },
  presets: {
    flexDirection: 'row',
    gap: 8,
    paddingRight: 4,
  },
  preset: {
    minHeight: 36,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: colors.surface,
    justifyContent: 'center',
  },
  presetSelected: {
    backgroundColor: colors.pillActiveBg,
    borderColor: colors.pillActiveBorder,
  },
  presetText: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: '500',
  },
  presetTextSelected: {
    color: colors.text,
  },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  filters: {
    flexDirection: 'row',
    gap: 6,
    paddingRight: 4,
  },
  filterPill: {
    minHeight: 34,
    paddingHorizontal: 12,
    borderRadius: 10,
    justifyContent: 'center',
  },
  filterPillSelected: {
    backgroundColor: 'rgba(255, 255, 255, 0.09)',
  },
  filterText: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: '500',
  },
  filterTextSelected: {
    color: colors.text,
  },
  clearBtn: {
    minHeight: 32,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
    justifyContent: 'center',
  },
  clearText: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: '500',
  },
  soundTiles: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: 11,
  },
  hint: {
    color: colors.dim,
    fontSize: 12,
    textAlign: 'center',
    marginTop: 2,
  },
  dockWrap: {
    position: 'absolute',
    left: 14,
    right: 14,
    alignItems: 'center',
  },
  dockInner: {
    width: '100%',
    maxWidth: 640,
  },
  settingCard: {
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    gap: 8,
  },
  sectionLabel: {
    color: colors.muted,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1.1,
  },
  levelLabel: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: 10,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchCopy: {
    flex: 1,
    gap: 4,
  },
  modChips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  modChip: {
    minHeight: 38,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    justifyContent: 'center',
  },
  modChipSelected: {
    backgroundColor: colors.timerActiveBg,
    borderColor: colors.timerActiveBorder,
  },
  modChipText: {
    color: colors.textSoft,
    fontSize: 13,
    fontWeight: '500',
  },
  modChipTextSelected: {
    color: colors.text,
  },
  levelTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  levelValue: {
    color: '#8cc4ff',
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  slider: {
    height: 38,
  },
  small: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 19,
  },
  creditsList: {
    gap: 6,
    marginTop: 4,
  },
  link: {
    color: '#8cc4ff',
    fontSize: 13,
    textDecorationLine: 'underline',
  },
  error: {
    color: colors.error,
  },
  logHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  logClearBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  logClearText: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: '500',
  },
  logList: {
    gap: 4,
  },
  logLine: {
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  logTime: {
    color: colors.dim,
  },
  logEvent: {
    color: colors.text,
    fontWeight: '600',
  },
  logDetail: {
    color: colors.muted,
  },
  statusGood: {
    color: '#8fd9a8',
    fontSize: 12,
    fontWeight: '600',
  },
  statusWarn: {
    color: '#f5c27b',
    fontSize: 12,
    fontWeight: '600',
  },
  actionBtn: {
    marginTop: 4,
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.timerActiveBorder,
    backgroundColor: colors.timerActiveBg,
    alignSelf: 'flex-start',
    justifyContent: 'center',
  },
  actionBtnText: {
    color: colors.timerActiveText,
    fontSize: 13,
    fontWeight: '600',
  },
  pressed: { opacity: 0.78 },
});
