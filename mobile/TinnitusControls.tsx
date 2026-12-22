import Slider from '@react-native-community/slider';
import { useState } from 'react';
import { Image, Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import { SOUNDS } from '../dist/sound-library.js';
import {
  DEFAULT_TONES, TINNITUS_BANDWIDTH_OCTAVES, TINNITUS_MAX_HZ, TINNITUS_MIN_HZ, TINNITUS_NOISE_TYPES,
  bandwidthOctavesToQ, formatCutoffLabel,
  type TinnitusNoiseType, type TinnitusSettings, type Tones,
} from './audioDsp.js';
import { soundIcons } from './icons';
import type { Levels } from './mix';
import { colors, defaultSoundAccent, soundAccents } from './theme';

export type ShapingTab = 'tinnitus' | 'tone';

type Props = {
  initialTab: ShapingTab;
  focusSoundIndex: number | null;
  levels: Levels;
  tones: Tones;
  tinnitus: TinnitusSettings;
  testToneActive: boolean;
  disabled: boolean;
  onChangeTones: (next: Tones) => void;
  onChangeTinnitus: (next: TinnitusSettings) => void;
  onToggleTestTone: (active: boolean) => void;
};

const noiseLabels: Record<TinnitusNoiseType, string> = {
  pink: 'Pink (soft)',
  white: 'White (even)',
  brown: 'Brown (deep)',
};

const quickFrequencies = [2000, 4000, 6000, 8000] as const;

const tonePresets = [
  { label: 'Full', value: 0 },
  { label: 'Warm', value: 38 },
  { label: 'Soft', value: 72 },
] as const;

function formatHz(hz: number): string {
  const rounded = Math.round(hz);
  if (rounded >= 1000) {
    const khz = rounded / 1000;
    return `${rounded.toLocaleString()} Hz (${Number.isInteger(khz) ? khz : khz.toFixed(2).replace(/0$/, '')} kHz)`;
  }
  return `${rounded} Hz`;
}

export function TinnitusAndToneSheet({
  initialTab,
  focusSoundIndex,
  levels,
  tones,
  tinnitus,
  testToneActive,
  disabled,
  onChangeTones,
  onChangeTinnitus,
  onToggleTestTone,
}: Props) {
  const [tab, setTab] = useState<ShapingTab>(initialTab);
  const [showAllSounds, setShowAllSounds] = useState(false);
  const [previewHz, setPreviewHz] = useState<number | null>(null);
  const [previewLevel, setPreviewLevel] = useState<number | null>(null);
  const [tonePreviews, setTonePreviews] = useState<Record<number, number>>({});

  const activeHz = Math.round(previewHz ?? tinnitus.notchHz);
  const activeLevel = Math.round(previewLevel ?? tinnitus.level);
  const notchQ = bandwidthOctavesToQ(tinnitus.bandwidthOctaves);

  function updateTinnitus(patch: Partial<TinnitusSettings>) {
    onChangeTinnitus({ ...tinnitus, ...patch });
  }

  function nudgeHz(delta: number) {
    const next = Math.max(TINNITUS_MIN_HZ, Math.min(TINNITUS_MAX_HZ, Math.round((tinnitus.notchHz + delta) / 50) * 50));
    setPreviewHz(null);
    updateTinnitus({ notchHz: next });
  }

  function setSoundTone(index: number, softness: number) {
    const clamped = Math.round(Math.max(0, Math.min(100, softness)));
    const next = tones.map((value, i) => (i === index ? clamped : value));
    onChangeTones(next);
  }

  const anySoftened = tones.some(v => v > 0);
  const baseIndices = SOUNDS.map((_, index) => index).filter(index =>
    showAllSounds || levels[index] > 0 || tones[index] > 0 || index === focusSoundIndex,
  );
  const visibleSoundIndices = focusSoundIndex != null && baseIndices.includes(focusSoundIndex)
    ? [focusSoundIndex, ...baseIndices.filter(i => i !== focusSoundIndex)]
    : baseIndices;

  return (
    <View style={styles.stack}>
      <View style={styles.tabRow}>
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: tab === 'tinnitus' }}
          onPress={() => setTab('tinnitus')}
          style={({ pressed }) => [styles.tabBtn, tab === 'tinnitus' && styles.tabBtnSelected, pressed && styles.pressed]}
        >
          <Text style={[styles.tabLabel, tab === 'tinnitus' && styles.tabLabelSelected]}>
            Tinnitus masker{tinnitus.enabled ? ' · On' : ''}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: tab === 'tone' }}
          onPress={() => setTab('tone')}
          style={({ pressed }) => [styles.tabBtn, tab === 'tone' && styles.tabBtnSelected, pressed && styles.pressed]}
        >
          <Text style={[styles.tabLabel, tab === 'tone' && styles.tabLabelSelected]}>
            Per-sound tone{anySoftened ? ` · ${tones.filter(v => v > 0).length}` : ''}
          </Text>
        </Pressable>
      </View>

      {tab === 'tinnitus' ? (
        <View style={styles.stack}>
          <View style={styles.card}>
            <View style={styles.switchRow}>
              <View style={styles.switchCopy}>
                <Text style={styles.cardTitle}>Notched-noise tinnitus masker</Text>
                <Text style={styles.note}>
                  Plays custom broadband noise with a steep notch carved around your tinnitus frequency.
                </Text>
              </View>
              <Switch
                accessibilityLabel="Enable notched-noise tinnitus masker"
                value={tinnitus.enabled}
                disabled={disabled}
                onValueChange={enabled => updateTinnitus({ enabled })}
                trackColor={{ false: colors.hairlineStrong, true: 'rgba(140, 196, 255, 0.45)' }}
                thumbColor={tinnitus.enabled ? '#8cc4ff' : colors.muted}
              />
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.cardTitle}>Notch frequency</Text>
              <Text style={styles.valueBadge}>{formatHz(activeHz)}</Text>
            </View>
            <Slider
              style={styles.slider}
              accessibilityLabel="Tinnitus notch frequency"
              minimumValue={TINNITUS_MIN_HZ}
              maximumValue={TINNITUS_MAX_HZ}
              step={50}
              value={tinnitus.notchHz}
              disabled={disabled}
              minimumTrackTintColor="#8cc4ff"
              maximumTrackTintColor={colors.hairlineStrong}
              thumbTintColor="#dce7f7"
              onValueChange={val => {
                const rounded = Math.round(val / 50) * 50;
                setPreviewHz(rounded);
                if (testToneActive) updateTinnitus({ notchHz: rounded });
              }}
              onSlidingComplete={val => {
                const rounded = Math.round(val / 50) * 50;
                setPreviewHz(null);
                updateTinnitus({ notchHz: rounded });
              }}
            />
            <View style={styles.chipRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Decrease notch frequency by 50 Hz"
                disabled={disabled}
                onPress={() => nudgeHz(-50)}
                style={({ pressed }) => [styles.smallChip, pressed && styles.pressed]}
              >
                <Text style={styles.chipText}>−50 Hz</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Increase notch frequency by 50 Hz"
                disabled={disabled}
                onPress={() => nudgeHz(50)}
                style={({ pressed }) => [styles.smallChip, pressed && styles.pressed]}
              >
                <Text style={styles.chipText}>+50 Hz</Text>
              </Pressable>
              {quickFrequencies.map(hz => {
                const selected = tinnitus.notchHz === hz;
                return (
                  <Pressable
                    key={hz}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    disabled={disabled}
                    onPress={() => {
                      setPreviewHz(null);
                      updateTinnitus({ notchHz: hz });
                    }}
                    style={({ pressed }) => [styles.smallChip, selected && styles.chipSelected, pressed && styles.pressed]}
                  >
                    <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{hz / 1000} kHz</Text>
                  </Pressable>
                );
              })}
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: testToneActive }}
              disabled={disabled}
              onPress={() => onToggleTestTone(!testToneActive)}
              style={({ pressed }) => [
                styles.toneMatchBtn,
                testToneActive && styles.toneMatchBtnActive,
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.toneMatchText, testToneActive && styles.toneMatchTextActive]}>
                {testToneActive ? `Stop pitch tone · ${activeHz.toLocaleString()} Hz` : 'Match pitch (quiet sine tone)'}
              </Text>
            </Pressable>
            <Text style={styles.note}>
              Sweep the slider while listening to the quiet sine tone until it matches your ringing pitch, then stop the tone.
            </Text>
          </View>

          <View style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.cardTitle}>Notch bandwidth</Text>
              <Text style={styles.valueBadge}>{tinnitus.bandwidthOctaves} oct · Q {notchQ.toFixed(1)}</Text>
            </View>
            <View style={styles.chipRow}>
              {TINNITUS_BANDWIDTH_OCTAVES.map(oct => {
                const selected = Math.abs(tinnitus.bandwidthOctaves - oct) < 0.01;
                const label = oct === 0.5 ? '0.5 oct (Classic)' : `${oct} oct`;
                return (
                  <Pressable
                    key={oct}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    disabled={disabled}
                    onPress={() => updateTinnitus({ bandwidthOctaves: oct })}
                    style={({ pressed }) => [styles.chip, selected && styles.chipSelected, pressed && styles.pressed]}
                  >
                    <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.note}>
              Half-octave (0.5 oct) is the standard notched-noise width; narrower focuses tightly, wider softens nearby frequencies.
            </Text>
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Masker noise colour</Text>
            <View style={styles.chipRow}>
              {TINNITUS_NOISE_TYPES.map(type => {
                const selected = tinnitus.noiseType === type;
                return (
                  <Pressable
                    key={type}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    disabled={disabled}
                    onPress={() => updateTinnitus({ noiseType: type })}
                    style={({ pressed }) => [styles.chip, selected && styles.chipSelected, pressed && styles.pressed]}
                  >
                    <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{noiseLabels[type]}</Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={[styles.rowBetween, { marginTop: 6 }]}>
              <Text style={styles.cardTitle}>Masker volume</Text>
              <Text style={styles.valueBadge}>{activeLevel}%</Text>
            </View>
            <Slider
              style={styles.slider}
              accessibilityLabel="Tinnitus masker volume"
              minimumValue={0}
              maximumValue={100}
              step={1}
              value={tinnitus.level}
              disabled={disabled}
              minimumTrackTintColor="#8cc4ff"
              maximumTrackTintColor={colors.hairlineStrong}
              thumbTintColor="#dce7f7"
              onValueChange={val => setPreviewLevel(Math.round(val))}
              onSlidingComplete={val => {
                setPreviewLevel(null);
                updateTinnitus({ level: Math.round(val) });
              }}
            />
          </View>

          <View style={styles.card}>
            <View style={styles.switchRow}>
              <View style={styles.switchCopy}>
                <Text style={styles.cardTitle}>Also notch ambient mix</Text>
                <Text style={styles.note}>
                  Route Rain, Ocean, and other active soundscape layers through the same notch filter.
                </Text>
              </View>
              <Switch
                accessibilityLabel="Also notch ambient mix"
                value={tinnitus.notchAmbient}
                disabled={disabled || !tinnitus.enabled}
                onValueChange={notchAmbient => updateTinnitus({ notchAmbient })}
                trackColor={{ false: colors.hairlineStrong, true: 'rgba(140, 196, 255, 0.45)' }}
                thumbColor={tinnitus.notchAmbient ? '#8cc4ff' : colors.muted}
              />
            </View>
          </View>
        </View>
      ) : (
        <View style={styles.stack}>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>High-frequency softening</Text>
            <Text style={styles.note}>
              Apply an individual low-pass filter to tame bright rain hiss, sharp crackles, or noise sibilance without dulling other sounds.
            </Text>
            <View style={styles.chipRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: !showAllSounds }}
                onPress={() => setShowAllSounds(false)}
                style={({ pressed }) => [styles.smallChip, !showAllSounds && styles.chipSelected, pressed && styles.pressed]}
              >
                <Text style={[styles.chipText, !showAllSounds && styles.chipTextSelected]}>Active sounds</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: showAllSounds }}
                onPress={() => setShowAllSounds(true)}
                style={({ pressed }) => [styles.smallChip, showAllSounds && styles.chipSelected, pressed && styles.pressed]}
              >
                <Text style={[styles.chipText, showAllSounds && styles.chipTextSelected]}>All 12 sounds</Text>
              </Pressable>
              {anySoftened && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => onChangeTones(DEFAULT_TONES)}
                  style={({ pressed }) => [styles.smallChip, pressed && styles.pressed]}
                >
                  <Text style={styles.chipText}>Reset all</Text>
                </Pressable>
              )}
            </View>
          </View>

          {visibleSoundIndices.length === 0 ? (
            <View style={styles.card}>
              <Text style={styles.note}>
                Turn on any sound in the mixer (or tap “All 12 sounds”) to shape its high-frequency softening.
              </Text>
            </View>
          ) : (
            visibleSoundIndices.map(index => {
              const sound = SOUNDS[index];
              const palette = soundAccents[sound.id] ?? defaultSoundAccent;
              const icon = soundIcons[sound.id];
              const softness = tonePreviews[index] ?? tones[index] ?? 0;
              const isFocused = index === focusSoundIndex;

              return (
                <View
                  key={sound.id}
                  style={[styles.card, isFocused && { borderColor: palette.border, backgroundColor: 'rgba(140, 196, 255, 0.06)' }]}
                >
                  <View style={styles.rowBetween}>
                    <View style={styles.soundHead}>
                      {icon && <Image source={icon} style={[styles.soundIcon, { tintColor: palette.accent }]} accessible={false} />}
                      <Text style={styles.cardTitle}>{sound.title}</Text>
                    </View>
                    <Text style={[styles.valueBadge, { color: softness > 0 ? palette.accent : colors.muted }]}>
                      {softness > 0 ? `${formatCutoffLabel(softness)} · ${softness}%` : 'Full'}
                    </Text>
                  </View>

                  <Slider
                    style={styles.slider}
                    accessibilityLabel={`${sound.title} high-frequency softening`}
                    minimumValue={0}
                    maximumValue={100}
                    step={1}
                    value={tones[index] ?? 0}
                    disabled={disabled}
                    minimumTrackTintColor={palette.accent}
                    maximumTrackTintColor={colors.hairlineStrong}
                    thumbTintColor="#dce7f7"
                    onValueChange={val => {
                      const rounded = Math.round(val);
                      setTonePreviews(prev => ({ ...prev, [index]: rounded }));
                      setSoundTone(index, rounded);
                    }}
                    onSlidingComplete={val => {
                      const rounded = Math.round(val);
                      setTonePreviews(prev => {
                        const copy = { ...prev };
                        delete copy[index];
                        return copy;
                      });
                      setSoundTone(index, rounded);
                    }}
                  />

                  <View style={styles.chipRow}>
                    {tonePresets.map(preset => {
                      const selected = Math.abs((tones[index] ?? 0) - preset.value) <= 2;
                      return (
                        <Pressable
                          key={preset.label}
                          accessibilityRole="button"
                          accessibilityState={{ selected }}
                          disabled={disabled}
                          onPress={() => setSoundTone(index, preset.value)}
                          style={({ pressed }) => [styles.smallChip, selected && styles.chipSelected, pressed && styles.pressed]}
                        >
                          <Text style={[styles.chipText, selected && styles.chipTextSelected]}>{preset.label}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              );
            })
          )}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: 12,
  },
  tabRow: {
    flexDirection: 'row',
    gap: 8,
    padding: 4,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  tabBtn: {
    flex: 1,
    minHeight: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  tabBtnSelected: {
    backgroundColor: colors.timerActiveBg,
    borderWidth: 1,
    borderColor: colors.timerActiveBorder,
  },
  tabLabel: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: '600',
  },
  tabLabelSelected: {
    color: colors.text,
  },
  card: {
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    gap: 8,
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
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  soundHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  soundIcon: {
    width: 18,
    height: 18,
  },
  cardTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
  },
  valueBadge: {
    color: '#8cc4ff',
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  note: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 18,
  },
  slider: {
    height: 36,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    minHeight: 38,
    paddingHorizontal: 13,
    paddingVertical: 6,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    justifyContent: 'center',
  },
  smallChip: {
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    justifyContent: 'center',
  },
  chipSelected: {
    backgroundColor: colors.timerActiveBg,
    borderColor: colors.timerActiveBorder,
  },
  chipText: {
    color: colors.textSoft,
    fontSize: 12,
    fontWeight: '500',
  },
  chipTextSelected: {
    color: colors.text,
    fontWeight: '600',
  },
  toneMatchBtn: {
    minHeight: 40,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.hairlineStrong,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    marginTop: 2,
  },
  toneMatchBtnActive: {
    backgroundColor: 'rgba(249, 184, 120, 0.16)',
    borderColor: 'rgba(249, 184, 120, 0.45)',
  },
  toneMatchText: {
    color: colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  toneMatchTextActive: {
    color: '#f9b878',
  },
  pressed: {
    opacity: 0.78,
  },
});
