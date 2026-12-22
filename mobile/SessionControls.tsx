import { useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  Alert, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView,
  StyleSheet, Switch, Text, TextInput, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  FADE_SECONDS, MAX_MIX_NAME, SUNRISE_FADE_MINUTES, SUNRISE_PRESETS, TIMER_MINUTES,
  cleanMixName, computeSunriseSchedule, favoritesFirst, formatClockTime, formatRemaining,
  isTimerActive, parseClockTime, secondsUntilClockTime,
  type PersonalMix, type SunrisePreset, type SunriseSettings, type TimerSettings,
} from '../dist/session-settings.js';
import type { Tones } from './audioDsp.js';
import { uiIcons } from './icons';
import type { Levels } from './mix';
import { readPersonalMixes, savePersonalMixes } from './preferences';
import { colors } from './theme';

type BottomSheetProps = {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
};

export function BottomSheet({ visible, title, onClose, children }: BottomSheetProps) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView
        style={styles.modalWrap}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close sheet" />
        <View style={[styles.sheetCard, { paddingBottom: Math.max(22, insets.bottom + 14) }]}>
          <View style={styles.sheetHandle} />
          <View style={styles.sheetHeader}>
            <Text accessibilityRole="header" style={styles.sheetTitle}>{title}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close"
              onPress={onClose}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            >
              <Image source={uiIcons.close} style={styles.closeIcon} accessible={false} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.sheetBody} keyboardShouldPersistTaps="handled">
            {visible ? children : null}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

type ChipProps = {
  label: string;
  accessibilityLabel?: string;
  selected?: boolean;
  primary?: boolean;
  warm?: boolean;
  disabled?: boolean;
  onPress: () => void;
};

function Chip({ label, accessibilityLabel, selected, primary, warm, disabled, onPress }: ChipProps) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.chip,
        selected && (warm ? styles.chipWarmSelected : styles.chipSelected),
        primary && styles.chipPrimary,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Text style={[
        styles.chipLabel,
        selected && (warm ? styles.chipWarmLabelSelected : styles.chipLabelSelected),
        primary && styles.chipLabelPrimary,
      ]}>
        {label}
      </Text>
    </Pressable>
  );
}

function formatFadeChip(seconds: number): string {
  if (!seconds) return 'None';
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} sec`;
}

function formatDurationSummary(seconds: number): string {
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (!hours) return `${mins}m`;
  if (!mins) return `${hours}h`;
  return `${hours}h ${mins}m`;
}

function shiftClock(hhmm: string, deltaMinutes: number): string {
  const parsed = parseClockTime(hhmm) ?? { hours: 23, minutes: 0 };
  const total = ((parsed.hours * 60 + parsed.minutes + deltaMinutes) % 1440 + 1440) % 1440;
  return formatClockTime(Math.floor(total / 60), total % 60);
}

const quickStopTimes = ['22:30', '23:00', '23:30', '00:00', '06:30', '07:00'] as const;
const quickWakeTimes = ['06:00', '06:30', '07:00', '07:30', '08:00'] as const;
const sunrisePresetLabels: Record<SunrisePreset, string> = {
  current: 'Current mix',
  stream: 'Forest stream',
  rain: 'Rain',
  ocean: 'Ocean surf',
  jungle: 'Night jungle',
};

type ClockPickerProps = {
  value: string;
  warm?: boolean;
  disabled?: boolean;
  quickTimes: readonly string[];
  onChange: (next: string) => void;
};

function ClockPicker({ value, warm, disabled, quickTimes, onChange }: ClockPickerProps) {
  return (
    <View style={styles.clockWrap}>
      <View style={styles.clockStepper}>
        <View style={styles.stepperCol}>
          <Chip label="−1h" accessibilityLabel="Subtract 1 hour" disabled={disabled} onPress={() => onChange(shiftClock(value, -60))} />
          <Chip label="−5m" accessibilityLabel="Subtract 5 minutes" disabled={disabled} onPress={() => onChange(shiftClock(value, -5))} />
        </View>
        <Text style={[styles.clockReadout, warm && styles.clockReadoutWarm]}>{value}</Text>
        <View style={styles.stepperCol}>
          <Chip label="+1h" accessibilityLabel="Add 1 hour" disabled={disabled} onPress={() => onChange(shiftClock(value, 60))} />
          <Chip label="+5m" accessibilityLabel="Add 5 minutes" disabled={disabled} onPress={() => onChange(shiftClock(value, 5))} />
        </View>
      </View>
      <View style={styles.actions}>
        {quickTimes.map(time => (
          <Chip
            key={time}
            label={time}
            selected={value === time}
            warm={warm}
            disabled={disabled}
            onPress={() => onChange(time)}
          />
        ))}
      </View>
    </View>
  );
}

type SleepTimerProps = {
  settings: TimerSettings;
  remaining: number | null;
  playing: boolean;
  finished: boolean;
  disabled: boolean;
  onChange: (settings: TimerSettings) => void;
  sunrise: SunriseSettings;
  sunriseFading: boolean;
  sunriseProgress: number | null;
  onChangeSunrise: (next: SunriseSettings) => void;
  onPreviewSunrise: () => void;
  onCancelSunriseFade: () => void;
};

export function SleepTimer({
  settings,
  remaining,
  playing,
  finished,
  disabled,
  onChange,
  sunrise,
  sunriseFading,
  sunriseProgress,
  onChangeSunrise,
  onPreviewSunrise,
  onCancelSunriseFade,
}: SleepTimerProps) {
  const [mode, setMode] = useState<'duration' | 'clock'>(() => (settings.stopAt ? 'clock' : 'duration'));
  const [draftClock, setDraftClock] = useState<string>(() => settings.stopAt ?? '23:30');
  const active = isTimerActive(settings);

  let status = '';
  if (finished) status = 'Sleep timer finished.';
  else if (remaining != null && remaining > 0) {
    const suffix = settings.stopAt ? ` (stops at ${settings.stopAt})` : '';
    status = (playing ? '' : 'Paused · ') + formatRemaining(remaining) + ' left' + suffix;
  } else if (settings.stopAt) {
    const secs = secondsUntilClockTime(settings.stopAt);
    status = secs ? `Stops at ${settings.stopAt} · in ${formatDurationSummary(secs)}` : `Stops at ${settings.stopAt}`;
  } else if (settings.minutes > 0) {
    status = `${settings.minutes} min timer ready`;
  }

  function selectDurationMode() {
    setMode('duration');
    if (settings.stopAt) {
      onChange({ minutes: 0, fadeSeconds: settings.fadeSeconds });
    }
  }

  function selectClockMode() {
    setMode('clock');
    if (!settings.stopAt) {
      onChange({ minutes: 0, fadeSeconds: settings.fadeSeconds, stopAt: draftClock });
    }
  }

  function updateClockTime(nextClock: string) {
    setDraftClock(nextClock);
    onChange({ minutes: 0, fadeSeconds: settings.fadeSeconds, stopAt: nextClock });
  }

  const sunriseSchedule = sunrise.enabled ? computeSunriseSchedule(sunrise.wakeAt, sunrise.fadeMinutes) : null;
  const sunriseStartClock = shiftClock(sunrise.wakeAt, -sunrise.fadeMinutes);

  return (
    <View style={styles.sectionStack}>
      <View style={styles.tabRow}>
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: mode === 'duration' }}
          onPress={selectDurationMode}
          style={({ pressed }) => [styles.tabBtn, mode === 'duration' && styles.tabBtnSelected, pressed && styles.pressed]}
        >
          <Text style={[styles.tabLabel, mode === 'duration' && styles.tabLabelSelected]}>After duration</Text>
        </Pressable>
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: mode === 'clock' }}
          onPress={selectClockMode}
          style={({ pressed }) => [styles.tabBtn, mode === 'clock' && styles.tabBtnSelected, pressed && styles.pressed]}
        >
          <Text style={[styles.tabLabel, mode === 'clock' && styles.tabLabelSelected]}>
            Stop at HH:MM{settings.stopAt ? ` · ${settings.stopAt}` : ''}
          </Text>
        </Pressable>
      </View>

      {mode === 'duration' ? (
        <View style={styles.group}>
          <Text style={styles.sectionLabel}>DURATION</Text>
          <View style={styles.actions}>
            {TIMER_MINUTES.map(minutes => (
              <Chip
                key={minutes}
                label={minutes ? minutes + ' min' : 'Off'}
                accessibilityLabel={minutes ? minutes + ' minute timer' : 'Turn off sleep timer'}
                selected={!settings.stopAt && settings.minutes === minutes}
                disabled={disabled}
                onPress={() => onChange({ minutes, fadeSeconds: settings.fadeSeconds })}
              />
            ))}
          </View>
        </View>
      ) : (
        <View style={styles.group}>
          <View style={styles.rowBetween}>
            <Text style={styles.sectionLabel}>STOP AT CLOCK TIME</Text>
            {settings.stopAt && (
              <Pressable
                accessibilityRole="button"
                onPress={() => onChange({ minutes: 0, fadeSeconds: settings.fadeSeconds })}
                style={({ pressed }) => [styles.inlineLinkBtn, pressed && styles.pressed]}
              >
                <Text style={styles.inlineLinkText}>Turn off</Text>
              </Pressable>
            )}
          </View>
          <ClockPicker
            value={settings.stopAt ?? draftClock}
            disabled={disabled}
            quickTimes={quickStopTimes}
            onChange={updateClockTime}
          />
        </View>
      )}

      {active && (
        <View style={styles.group}>
          <Text style={styles.sectionLabel}>FADE OUT</Text>
          <View style={styles.actions}>
            {FADE_SECONDS.map(fadeSeconds => (
              <Chip
                key={fadeSeconds}
                label={formatFadeChip(fadeSeconds)}
                accessibilityLabel={fadeSeconds ? `${formatFadeChip(fadeSeconds)} fade out` : 'No fade out'}
                selected={settings.fadeSeconds === fadeSeconds}
                disabled={disabled}
                onPress={() => onChange({ ...settings, fadeSeconds })}
              />
            ))}
          </View>
        </View>
      )}

      {Boolean(status) && <Text style={styles.note}>{status}</Text>}

      <View style={styles.sunriseCard}>
        <View style={styles.switchRow}>
          <View style={styles.switchCopy}>
            <Text style={styles.sunriseTitle}>Gentle sunrise wake-up</Text>
            <Text style={styles.note}>
              Gradually fades sound in from silence ahead of your wake-up time.
            </Text>
          </View>
          <Switch
            accessibilityLabel="Enable gentle sunrise wake-up fade-in"
            value={sunrise.enabled}
            disabled={disabled}
            onValueChange={enabled => onChangeSunrise({ ...sunrise, enabled })}
            trackColor={{ false: colors.hairlineStrong, true: 'rgba(249, 184, 120, 0.45)' }}
            thumbColor={sunrise.enabled ? '#f9b878' : colors.muted}
          />
        </View>

        {sunrise.enabled && (
          <View style={styles.sectionStack}>
            <View style={styles.group}>
              <Text style={styles.sectionLabel}>WAKE-UP TIME</Text>
              <ClockPicker
                value={sunrise.wakeAt}
                warm
                disabled={disabled}
                quickTimes={quickWakeTimes}
                onChange={wakeAt => onChangeSunrise({ ...sunrise, wakeAt })}
              />
            </View>

            <View style={styles.group}>
              <Text style={styles.sectionLabel}>FADE-IN DURATION</Text>
              <View style={styles.actions}>
                {SUNRISE_FADE_MINUTES.map(fadeMinutes => (
                  <Chip
                    key={fadeMinutes}
                    label={`${fadeMinutes} min`}
                    selected={sunrise.fadeMinutes === fadeMinutes}
                    warm
                    disabled={disabled}
                    onPress={() => onChangeSunrise({ ...sunrise, fadeMinutes })}
                  />
                ))}
              </View>
            </View>

            <View style={styles.group}>
              <Text style={styles.sectionLabel}>WAKE SOUND</Text>
              <View style={styles.actions}>
                {SUNRISE_PRESETS.map(preset => (
                  <Chip
                    key={preset}
                    label={sunrisePresetLabels[preset]}
                    selected={sunrise.soundPreset === preset}
                    warm
                    disabled={disabled}
                    onPress={() => onChangeSunrise({ ...sunrise, soundPreset: preset })}
                  />
                ))}
              </View>
            </View>

            <View style={styles.actions}>
              <Chip
                label="Preview fade-in (15s)"
                warm
                selected={sunriseFading}
                disabled={disabled}
                onPress={onPreviewSunrise}
              />
              {sunriseFading && (
                <Chip
                  label="Jump to full volume"
                  disabled={disabled}
                  onPress={onCancelSunriseFade}
                />
              )}
            </View>

            <Text style={styles.note}>
              {sunriseFading && sunriseProgress != null
                ? `Sunrise fade-in active · ${Math.round(sunriseProgress * 100)}% volume`
                : sunriseSchedule
                  ? `Starts fading in at ${sunriseStartClock} · full volume at ${sunrise.wakeAt} (in ${formatDurationSummary(sunriseSchedule.wakeInSeconds)}).`
                  : `Starts fading in at ${sunriseStartClock} · full volume at ${sunrise.wakeAt}.`}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

type SavedMixesProps = {
  levels: Levels;
  boost: number;
  tones: Tones;
  disabled: boolean;
  onRecall: (mix: PersonalMix) => void;
  onMixesChanged?: () => void;
};

export function SavedMixes({ levels, boost, tones, disabled, onRecall, onMixesChanged }: SavedMixesProps) {
  const [mixes, setMixes] = useState(readPersonalMixes);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [fieldFocused, setFieldFocused] = useState(false);
  const field = useRef<ComponentRef<typeof TextInput>>(null);

  function resetForm() {
    setName('');
    setEditing(null);
  }

  function store(next: PersonalMix[], message: string) {
    try {
      savePersonalMixes(next);
      setMixes(next);
      setStatus(message);
      onMixesChanged?.();
      return true;
    } catch {
      setStatus('Could not save changes on this device.');
      return false;
    }
  }

  function save() {
    const label = cleanMixName(name);
    if (!label) {
      setStatus('Enter a name for the mix.');
      return;
    }
    if (mixes.some(mix => mix.name !== editing && mix.name.toLowerCase() === label.toLowerCase())) {
      setStatus('A mix with this name already exists.');
      return;
    }
    if (!editing && !levels.some(level => level > 0)) {
      setStatus('Turn up a sound before saving this mix.');
      return;
    }
    const savedTones = tones.some(v => v > 0) ? tones : undefined;
    const next = editing
      ? mixes.map(mix => mix.name === editing ? { ...mix, name: label } : mix)
      : [...mixes, { name: label, favorite: false, levels, boost, ...(savedTones ? { tones: savedTones } : {}) }];
    if (store(next, 'Saved ' + label + '.')) resetForm();
  }

  function remove(mix: PersonalMix) {
    const performDelete = () => {
      if (store(mixes.filter(item => item !== mix), 'Deleted ' + mix.name + '.') && editing === mix.name) {
        resetForm();
      }
    };
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.confirm(`Delete “${mix.name}”?`)) {
        performDelete();
      }
      return;
    }
    Alert.alert('Delete saved mix?', mix.name, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: performDelete },
    ]);
  }

  const ordered = favoritesFirst(mixes);
  const quickTileMixName = ordered[0]?.name ?? null;

  return (
    <View style={styles.sectionStack}>
      {Platform.OS === 'android' && (
        <Text style={styles.note}>
          Your top starred mix powers the Android Quick Settings tile and Home Screen widget for one-tap playback.
        </Text>
      )}

      {ordered.length > 0 && (
        <View style={styles.mixList}>
          {ordered.map(mix => {
            const selected = boost === mix.boost && mix.levels.every((value, index) => value === levels[index]);
            const isQuickTileTarget = Platform.OS === 'android' && mix.name === quickTileMixName;
            return (
              <View key={mix.name} style={[styles.mixCard, selected && styles.mixCardSelected]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={'Load mix ' + mix.name}
                  accessibilityState={{ selected, disabled }}
                  disabled={disabled}
                  onPress={() => { onRecall(mix); setStatus('Loaded ' + mix.name + '.'); }}
                  style={styles.mixLoad}
                >
                  <View style={styles.rowBetween}>
                    <Text style={[styles.mixName, selected && styles.mixNameSelected]} numberOfLines={1}>
                      {mix.name}
                    </Text>
                    {isQuickTileTarget && (
                      <View style={styles.quickBadge}>
                        <Text style={styles.quickBadgeText}>Quick Tile</Text>
                      </View>
                    )}
                  </View>
                </Pressable>
                <View style={styles.mixActions}>
                  <Chip
                    label={mix.favorite ? 'Starred' : 'Star'}
                    accessibilityLabel={'Favorite ' + mix.name}
                    selected={mix.favorite}
                    disabled={disabled}
                    onPress={() => store(
                      mixes.map(item => item === mix ? { ...mix, favorite: !mix.favorite } : item),
                      mix.favorite ? 'Removed from favorites.' : 'Added to favorites.',
                    )}
                  />
                  <Chip
                    label="Rename"
                    accessibilityLabel={'Rename ' + mix.name}
                    disabled={disabled}
                    onPress={() => { setEditing(mix.name); setName(mix.name); field.current?.focus(); }}
                  />
                  <Chip
                    label="Delete"
                    accessibilityLabel={'Delete ' + mix.name}
                    disabled={disabled}
                    onPress={() => remove(mix)}
                  />
                </View>
              </View>
            );
          })}
        </View>
      )}

      <View style={styles.group}>
        <Text style={styles.sectionLabel}>{editing ? 'RENAME MIX' : 'SAVE CURRENT MIX'}</Text>
        <TextInput
          ref={field}
          accessibilityLabel="Mix name"
          placeholder="e.g. Rainy cabin"
          placeholderTextColor={colors.dim}
          editable={!disabled}
          maxLength={MAX_MIX_NAME}
          value={name}
          onChangeText={setName}
          onSubmitEditing={save}
          returnKeyType="done"
          onFocus={() => setFieldFocused(true)}
          onBlur={() => setFieldFocused(false)}
          style={[styles.input, fieldFocused && styles.inputFocused]}
        />
        <View style={styles.actions}>
          <Chip label={editing ? 'Save name' : 'Save mix'} primary disabled={disabled} onPress={save} />
          {editing && <Chip label="Cancel" disabled={disabled} onPress={resetForm} />}
        </View>
      </View>

      {Boolean(status) && <Text accessibilityLiveRegion="polite" style={styles.note}>{status}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  modalWrap: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(3, 6, 10, 0.72)',
  },
  sheetCard: {
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    backgroundColor: colors.surfaceSolid,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.09)',
    paddingHorizontal: 18,
    paddingTop: 10,
    maxHeight: '86%',
  },
  sheetHandle: {
    width: 36,
    height: 4,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 255, 255, 0.16)',
    alignSelf: 'center',
    marginBottom: 12,
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  sheetTitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeIcon: {
    width: 16,
    height: 16,
    tintColor: colors.muted,
  },
  sheetBody: {
    gap: 16,
    paddingBottom: 6,
  },
  sectionStack: {
    gap: 14,
  },
  group: {
    gap: 10,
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
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  inlineLinkBtn: {
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  inlineLinkText: {
    color: '#8cc4ff',
    fontSize: 12,
    fontWeight: '600',
  },
  clockWrap: {
    gap: 10,
  },
  clockStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
  },
  stepperCol: {
    flexDirection: 'row',
    gap: 6,
  },
  clockReadout: {
    color: colors.text,
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.5,
    fontVariant: ['tabular-nums'],
  },
  clockReadoutWarm: {
    color: '#f9b878',
  },
  sunriseCard: {
    marginTop: 4,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(249, 184, 120, 0.22)',
    backgroundColor: 'rgba(249, 184, 120, 0.05)',
    gap: 12,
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
  sunriseTitle: {
    color: '#f9d5ae',
    fontSize: 15,
    fontWeight: '600',
  },
  sectionLabel: {
    color: colors.muted,
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 1.1,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    minHeight: 38,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 6,
  },
  chipSelected: {
    backgroundColor: colors.timerActiveBg,
    borderColor: colors.timerActiveBorder,
  },
  chipWarmSelected: {
    backgroundColor: 'rgba(249, 184, 120, 0.16)',
    borderColor: 'rgba(249, 184, 120, 0.45)',
  },
  chipPrimary: {
    backgroundColor: colors.accent,
    borderColor: 'transparent',
  },
  chipLabel: {
    color: colors.textSoft,
    fontSize: 13,
    fontWeight: '500',
  },
  chipLabelSelected: {
    color: colors.text,
  },
  chipWarmLabelSelected: {
    color: '#f9d5ae',
    fontWeight: '600',
  },
  chipLabelPrimary: {
    color: colors.accentInk,
    fontWeight: '600',
  },
  pressed: { opacity: 0.78 },
  disabled: { opacity: 0.5 },
  note: {
    color: colors.muted,
    fontSize: 13,
    lineHeight: 18,
  },
  mixList: {
    gap: 10,
  },
  mixCard: {
    padding: 12,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.hairline,
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    gap: 10,
  },
  mixCardSelected: {
    borderColor: colors.timerActiveBorder,
    backgroundColor: 'rgba(140, 196, 255, 0.07)',
  },
  mixLoad: {
    paddingVertical: 2,
  },
  mixName: {
    color: colors.text,
    fontSize: 15,
    fontWeight: '600',
    flex: 1,
  },
  mixNameSelected: {
    color: colors.timerActiveText,
  },
  quickBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.timerActiveBorder,
    backgroundColor: colors.timerActiveBg,
  },
  quickBadgeText: {
    color: colors.timerActiveText,
    fontSize: 10,
    fontWeight: '600',
  },
  mixActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderColor: colors.hairlineStrong,
    borderRadius: 12,
    paddingHorizontal: 12,
    color: colors.text,
    backgroundColor: 'rgba(255, 255, 255, 0.05)',
    fontSize: 14,
  },
  inputFocused: {
    borderColor: '#8cc4ff',
  },
});
