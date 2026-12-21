import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { AudioContext, AudioManager, PlaybackNotificationManager } from 'react-native-audio-api';

import type { TimerSettings } from '../dist/session-settings.js';
import {
  getPlaybackDiagnostics, openAndroidBatterySettings, setPlaybackKeepAlive,
  type AndroidPlaybackDiagnostics,
} from './keepAlive';
import { LoopMixer } from './loopMixer';
import { masterMix, type Levels } from './mix';
import {
  appendPlaybackLog, MODULATION_DEPTHS, readBoost, readIgnoreExternalPause, readLevels, readModulation, readTimerSettings,
  saveIgnoreExternalPause, saveModulation, saveTimerSettings, type ModulationMode,
} from './preferences';
import { loadActiveLayers, sampleRate } from './tracks';

type Mix = { levels: Levels; boost: number };
type BackgroundMark = { wallAt: number; audioAt: number };
type Session = {
  context?: AudioContext;
  mixer?: LoopMixer;
  mix: Mix;
  timerSettings: TimerSettings;
  pending: Promise<void>;
  pendingBusy: boolean;
  command: number;
  wantsPlayback: boolean;
  observingInterruptions: boolean;
  resumeAfterInterruption: boolean;
  pausedByRouteAt: number | null;
  ignoreExternalPause: boolean;
  modulation: ModulationMode;
  healAttempts: number;
  healTimer?: ReturnType<typeof setTimeout>;
  verifyFgsTimer?: ReturnType<typeof setTimeout>;
  routeCleanupTimer?: ReturnType<typeof setTimeout>;
  backgroundMark: BackgroundMark | null;
  notificationPermissionChecked: boolean;
  mounted: boolean;
};

const metadata = { title: 'Your soundscape', artist: 'Sleep Sounds', isLiveStream: true };
const ROUTE_RECONNECT_WINDOW_MS = 30_000;
const AUTO_RESUME_FADE_SECONDS = 2.0;
const MAX_HEAL_ATTEMPTS = 3;
const FGS_VERIFY_DELAY_MS = 450;
const AUTO_RESUME_REASONS = new Set(['route_reconnected', 'interruption_resume', 'context_auto_heal']);

function clearHealTimer(session: Session) {
  if (session.healTimer) {
    clearTimeout(session.healTimer);
    session.healTimer = undefined;
  }
}

function clearVerifyFgsTimer(session: Session) {
  if (session.verifyFgsTimer) {
    clearTimeout(session.verifyFgsTimer);
    session.verifyFgsTimer = undefined;
  }
}

function clearRouteCleanupTimer(session: Session) {
  if (session.routeCleanupTimer) {
    clearTimeout(session.routeCleanupTimer);
    session.routeCleanupTimer = undefined;
  }
}

function formatDiagnostics(d: AndroidPlaybackDiagnostics): string {
  const parts = [
    `fgs=${d.fgsRunning}(${d.fgsSubscribers})`,
    `wl=${d.wakeLockHeld}`,
    `batt=${d.batteryUnrestricted ? 'unrestricted' : 'optimized'}`,
    `notif=${d.notificationsEnabled}`,
  ];
  if (d.powerSaveMode) parts.push('saver=on');
  return parts.join(' ');
}

async function ensureNotificationPermission(session: Session) {
  if (session.notificationPermissionChecked || Platform.OS !== 'android' || Number(Platform.Version) < 33) {
    return;
  }
  session.notificationPermissionChecked = true;
  try {
    const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!permission) return;
    const alreadyGranted = await PermissionsAndroid.check(permission);
    if (alreadyGranted) {
      appendPlaybackLog('notification_permission', 'granted');
      return;
    }
    const result = await PermissionsAndroid.request(permission);
    appendPlaybackLog('notification_permission', result);
  } catch (err) {
    appendPlaybackLog('notification_permission', `error=${err instanceof Error ? err.message : String(err)}`);
  }
}

async function showPlayingNotification(forceRestart: boolean) {
  if (forceRestart) {
    await PlaybackNotificationManager.hide().catch(() => {});
  }
  await PlaybackNotificationManager.show({ ...metadata, state: 'playing' });
  await PlaybackNotificationManager.enableControl('play', true);
  await PlaybackNotificationManager.enableControl('pause', true);
  // Re-show after enabling controls so Android MediaSessionCompat publishes PlaybackState with actions.
  await PlaybackNotificationManager.show({ ...metadata, state: 'playing' });
}

async function closeAudio(session: Session) {
  clearHealTimer(session);
  clearVerifyFgsTimer(session);
  clearRouteCleanupTimer(session);
  session.backgroundMark = null;
  const context = session.context;
  session.mixer?.timer.cancelSignal();
  session.context = undefined;
  session.mixer = undefined;
  if (context) {
    context.onstatechange = null;
    context.onerror = null;
    await context.close().catch(() => {});
  }
  if (session.observingInterruptions) {
    session.observingInterruptions = false;
    AudioManager.observeAudioInterruptions(false);
  }
  await Promise.allSettled([
    setPlaybackKeepAlive(false),
    PlaybackNotificationManager.hide(),
    AudioManager.setAudioSessionActivity(false),
  ]);
}

export function useSoundscape() {
  const [timerSettings, setTimerSettings] = useState(readTimerSettings);
  const [ignoreExternalPause, setIgnoreExternalPauseState] = useState(readIgnoreExternalPause);
  const [modulation, setModulationState] = useState<ModulationMode>(readModulation);
  const [androidDiagnostics, setAndroidDiagnostics] = useState<AndroidPlaybackDiagnostics | null>(null);
  const session = useRef<Session>({
    mix: { levels: readLevels(), boost: readBoost() },
    timerSettings,
    pending: Promise.resolve(),
    pendingBusy: false,
    command: 0,
    wantsPlayback: false,
    observingInterruptions: false,
    resumeAfterInterruption: false,
    pausedByRouteAt: null,
    ignoreExternalPause,
    modulation,
    healAttempts: 0,
    backgroundMark: null,
    notificationPermissionChecked: false,
    mounted: false,
  }).current;
  const [playing, setPlaying] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [timerRemaining, setTimerRemaining] = useState<number | null>(null);
  const [timerFinished, setTimerFinished] = useState(false);

  const refreshDiagnostics = useCallback(async () => {
    const diag = await getPlaybackDiagnostics();
    if (session.mounted && diag) {
      setAndroidDiagnostics(diag);
    }
    return diag;
  }, [session]);

  const scheduleHeal = useCallback((context: AudioContext, trigger: string) => {
    if (!session.mounted || !session.wantsPlayback || session.context !== context) return;
    if (session.healAttempts >= MAX_HEAL_ATTEMPTS || session.healTimer) return;
    const attempt = ++session.healAttempts;
    appendPlaybackLog('context_auto_heal', `${trigger} (${attempt}/${MAX_HEAL_ATTEMPTS})`);
    session.healTimer = setTimeout(() => {
      session.healTimer = undefined;
      if (!session.mounted || !session.wantsPlayback || session.context !== context) return;
      void setPlaybackKeepAlive(true).then(() => context.resume()).then(() => {
        if (!session.mounted || !session.wantsPlayback || session.context !== context) {
          if (context.state === 'running') void context.suspend().catch(() => {});
          void setPlaybackKeepAlive(false);
          return;
        }
        session.healAttempts = 0;
        setPlaying(true);
        if (session.mixer) {
          const { volumes: currentVolumes } = masterMix(session.mix.levels, session.mix.boost);
          void loadActiveLayers(currentVolumes).then(currentBuffers => {
            if (session.mounted && session.wantsPlayback && session.mixer) {
              session.mixer.setMix(currentVolumes, currentBuffers, AUTO_RESUME_FADE_SECONDS, true);
            }
          }).catch(() => {});
        }
      }).catch(err => {
        appendPlaybackLog('heal_failed', err instanceof Error ? err.message : String(err));
      });
    }, 1200 * attempt);
  }, [session]);

  const verifyForegroundService = useCallback((allowRestart: boolean) => {
    if (Platform.OS !== 'android') return;
    clearVerifyFgsTimer(session);
    session.verifyFgsTimer = setTimeout(() => {
      session.verifyFgsTimer = undefined;
      if (!session.mounted || !session.wantsPlayback) return;
      void refreshDiagnostics().then(async diag => {
        if (!diag || !session.mounted || !session.wantsPlayback) return;
        appendPlaybackLog('android_health', formatDiagnostics(diag));
        if (!diag.fgsRunning && allowRestart && AppState.currentState === 'active') {
          appendPlaybackLog('fgs_restart', 'service not running after start');
          await showPlayingNotification(true).catch(err => {
            appendPlaybackLog('fgs_restart_error', err instanceof Error ? err.message : String(err));
          });
          verifyForegroundService(false);
        }
      });
    }, FGS_VERIFY_DELAY_MS);
  }, [refreshDiagnostics, session]);

  const finishTimer = useCallback((pause: () => void) => {
    if (!session.mounted || !session.wantsPlayback) return;
    appendPlaybackLog('timer_finished');
    setTimerRemaining(0);
    setTimerFinished(true);
    pause();
  }, [session]);

  const requestPlayback = useCallback(function request(play: boolean, reason = 'user', interrupted = false) {
    clearHealTimer(session);
    clearVerifyFgsTimer(session);
    if (!interrupted) {
      clearRouteCleanupTimer(session);
      session.resumeAfterInterruption = false;
      session.pausedByRouteAt = null;
    }
    if (session.wantsPlayback === play) return;
    if (play && session.mix.levels.every(level => level === 0)) {
      setError('Turn up a sound to start listening.');
      return;
    }
    const softFadeIn = play && AUTO_RESUME_REASONS.has(reason);
    appendPlaybackLog(play ? 'play' : 'pause', reason);
    session.wantsPlayback = play;
    if (play) {
      session.healAttempts = 0;
      setTimerFinished(false);
    } else {
      session.backgroundMark = null;
    }
    const command = ++session.command;
    const current = () => session.mounted && session.command === command;
    setPreparing(play);
    setError(null);

    session.pendingBusy = true;
    session.pending = session.pending.then(async () => {
      if (!current()) return;
      if (!play) {
        if (session.context?.state === 'running') await session.context.suspend();
        await setPlaybackKeepAlive(false);
        if (current()) setPlaying(false);
        if (interrupted) {
          if (session.context) await PlaybackNotificationManager.show({ state: 'paused' }).catch(() => {});
        } else {
          // Stop the foreground service cleanly when paused so the OS cannot kill an idle service into stale state.
          await PlaybackNotificationManager.hide().catch(() => {});
          if (session.observingInterruptions) {
            session.observingInterruptions = false;
            AudioManager.observeAudioInterruptions(false);
          }
          await AudioManager.setAudioSessionActivity(false).catch(() => {});
        }
        return;
      }

      await ensureNotificationPermission(session);
      if (!current()) return;

      const { levels, boost } = session.mix;
      const { volumes } = masterMix(levels, boost);
      const buffers = await loadActiveLayers(volumes);
      if (!current()) return;

      // On Android, 'balanced' maps to Oboe PerformanceMode::None (standard AudioFlinger path)
      // instead of PowerSaving deep-buffer sleep mode.
      const latencyHint = Platform.OS === 'android' ? 'balanced' : 'playback';
      const context = session.context ??= new AudioContext({ sampleRate, latencyHint });
      const wakeLockHeld = await setPlaybackKeepAlive(true);
      if (!current()) return;

      const isForeground = AppState.currentState === 'active';
      const diagBefore = Platform.OS === 'android' ? await getPlaybackDiagnostics() : null;
      const shouldForceRestartFgs = Platform.OS === 'android' && isForeground && (!diagBefore || !diagBefore.fgsRunning);
      if (isForeground) {
        await showPlayingNotification(shouldForceRestartFgs);
      } else {
        await PlaybackNotificationManager.show({ ...metadata, state: 'playing' });
      }
      if (!current()) return;

      if (!session.observingInterruptions || isForeground) {
        AudioManager.observeAudioInterruptions(true);
        session.observingInterruptions = true;
      }
      await AudioManager.setAudioSessionActivity(true);
      if (!current()) return;

      context.onstatechange = () => {
        appendPlaybackLog('context_state', context.state);
        if (!session.mounted) return;
        const isRunning = context.state === 'running';
        setPlaying(isRunning);
        if (isRunning) {
          session.healAttempts = 0;
          clearHealTimer(session);
        } else if (context.state === 'suspended' && session.wantsPlayback) {
          scheduleHeal(context, 'context_suspended');
        }
      };

      context.onerror = () => {
        appendPlaybackLog('context_error', `state=${context.state}`);
        if (!session.mounted) return;
        setPlaying(false);
        if (session.wantsPlayback) {
          scheduleHeal(context, 'context_error');
        }
      };

      await context.resume();
      if (!current()) return;
      if (!session.mixer) {
        session.mixer = new LoopMixer(context);
        session.mixer.setModulation(MODULATION_DEPTHS[session.modulation]);
      }
      if (softFadeIn) {
        session.mixer.setMix(volumes, buffers, AUTO_RESUME_FADE_SECONDS, true);
      } else {
        session.mixer.setMix(volumes, buffers);
      }
      const timer = session.mixer.timer;
      const { minutes, fadeSeconds } = session.timerSettings;
      if (minutes && (timer.remaining ?? 0) <= 0) {
        timer.schedule(minutes * 60, fadeSeconds, () => finishTimer(() => request(false, 'timer')));
      }
      setTimerRemaining(timer.remaining);
      if (current()) setPlaying(true);

      if (Platform.OS === 'android') {
        if (!wakeLockHeld) {
          appendPlaybackLog('wake_lock', 'unavailable');
        }
        verifyForegroundService(true);
      }
    }).catch(async err => {
      appendPlaybackLog('error', err instanceof Error ? err.message : String(err));
      await closeAudio(session);
      if (current()) {
        session.wantsPlayback = false;
        setPlaying(false);
        setTimerRemaining(null);
        setError('Audio could not play. Tap play to try again.');
      }
    }).finally(() => {
      if (session.command === command) session.pendingBusy = false;
      if (current()) setPreparing(false);
    });
  }, [finishTimer, scheduleHeal, session, verifyForegroundService]);

  useEffect(() => {
    session.mounted = true;
    appendPlaybackLog('app_started');
    AudioManager.setSystemOptions({ ios: { category: 'playback', mode: 'default' } });
    if (Platform.OS === 'android') {
      void refreshDiagnostics().then(diag => {
        if (diag) {
          appendPlaybackLog(
            'device',
            `${diag.manufacturer} SDK ${diag.androidSdk} batt=${diag.batteryUnrestricted ? 'unrestricted' : 'optimized'} notif=${diag.notificationsEnabled}`,
          );
        }
      });
    }

    const handleExternalPause = (source: string) => {
      if (session.ignoreExternalPause && session.wantsPlayback) {
        appendPlaybackLog('ignored_pause', source);
        void PlaybackNotificationManager.show({ ...metadata, state: 'playing' }).catch(() => {});
        return;
      }
      requestPlayback(false, source);
    };

    const appStateSub = AppState.addEventListener('change', nextState => {
      const context = session.context;
      if (nextState !== 'active') {
        if (session.wantsPlayback && context) {
          session.backgroundMark = { wallAt: Date.now(), audioAt: context.currentTime };
          appendPlaybackLog('app_state', `${nextState} (ctx=${context.state}, t=${context.currentTime.toFixed(1)}s)`);
        } else {
          session.backgroundMark = null;
          appendPlaybackLog('app_state', nextState);
        }
        return;
      }

      const mark = session.backgroundMark;
      session.backgroundMark = null;
      if (mark && context) {
        const wallElapsed = (Date.now() - mark.wallAt) / 1000;
        const audioElapsed = context.currentTime - mark.audioAt;
        appendPlaybackLog(
          'app_state',
          `active (ctx=${context.state}, bg=${wallElapsed.toFixed(1)}s, audio=${audioElapsed.toFixed(1)}s)`,
        );
        if (session.wantsPlayback && wallElapsed >= 3 && audioElapsed < wallElapsed - 2) {
          appendPlaybackLog(
            'audio_stalled',
            `missed ${(wallElapsed - audioElapsed).toFixed(1)}s of ${wallElapsed.toFixed(1)}s in background`,
          );
        }
      } else {
        appendPlaybackLog('app_state', context ? `active (ctx=${context.state})` : 'active');
      }

      if (Platform.OS === 'android') {
        void refreshDiagnostics().then(async diag => {
          if (!session.mounted || !session.wantsPlayback || !session.context || session.pendingBusy) return;
          if (diag && (!diag.fgsRunning || !diag.wakeLockHeld || !diag.batteryUnrestricted)) {
            appendPlaybackLog('android_health', formatDiagnostics(diag));
          }
          await setPlaybackKeepAlive(true);
          if (!session.mounted || !session.wantsPlayback || session.pendingBusy) return;
          if (diag && !diag.fgsRunning && AppState.currentState === 'active') {
            appendPlaybackLog('fgs_recovered', 'restarting foreground service');
            await showPlayingNotification(true).catch(() => {});
          }
          const activeContext = session.context;
          if (activeContext && activeContext.state !== 'running' && session.wantsPlayback && !session.pendingBusy) {
            appendPlaybackLog('foreground_recover', `ctx=${activeContext.state}`);
            void activeContext.resume().then(() => {
              if (!session.mounted || !session.wantsPlayback || session.context !== activeContext) {
                if (activeContext.state === 'running') void activeContext.suspend().catch(() => {});
                void setPlaybackKeepAlive(false);
                return;
              }
              session.healAttempts = 0;
              setPlaying(true);
            }).catch(err => {
              appendPlaybackLog('recover_failed', err instanceof Error ? err.message : String(err));
            });
          }
        });
      }
    });

    const subscriptions = [
      PlaybackNotificationManager.addEventListener('playbackNotificationPlay', () => requestPlayback(true, 'notification')),
      PlaybackNotificationManager.addEventListener('playbackNotificationPause', () => handleExternalPause('notification')),
      PlaybackNotificationManager.addEventListener('playbackNotificationStop', () => handleExternalPause('notification_stop')),
      PlaybackNotificationManager.addEventListener('playbackNotificationDismissed', () => {
        appendPlaybackLog('notification_dismissed', `playing=${session.wantsPlayback}`);
        if (!session.wantsPlayback) {
          void PlaybackNotificationManager.hide().catch(() => {});
        } else if (AppState.currentState === 'active') {
          void showPlayingNotification(true).catch(() => {});
        }
      }),
      AudioManager.addSystemEventListener('duck', () => {
        appendPlaybackLog('audio_duck', `playing=${session.wantsPlayback}`);
      }),
      AudioManager.addSystemEventListener('routeChange', ({ reason }) => {
        appendPlaybackLog('route_change', `${reason} (playing=${session.wantsPlayback})`);
        if (reason === 'OldDeviceUnavailable' && session.wantsPlayback) {
          session.pausedByRouteAt = Date.now();
          requestPlayback(false, 'route_unavailable', true);
          clearRouteCleanupTimer(session);
          session.routeCleanupTimer = setTimeout(() => {
            session.routeCleanupTimer = undefined;
            if (!session.mounted || session.wantsPlayback || session.pausedByRouteAt == null) return;
            session.pausedByRouteAt = null;
            appendPlaybackLog('route_window_expired', 'stopping idle foreground service');
            if (session.observingInterruptions) {
              session.observingInterruptions = false;
              AudioManager.observeAudioInterruptions(false);
            }
            void PlaybackNotificationManager.hide().catch(() => {});
            void AudioManager.setAudioSessionActivity(false).catch(() => {});
          }, ROUTE_RECONNECT_WINDOW_MS + 500);
        } else if (
          reason === 'NewDeviceAvailable'
          && session.pausedByRouteAt != null
          && Date.now() - session.pausedByRouteAt <= ROUTE_RECONNECT_WINDOW_MS
        ) {
          clearRouteCleanupTimer(session);
          session.pausedByRouteAt = null;
          requestPlayback(true, 'route_reconnected');
        }
      }),
      AudioManager.addSystemEventListener('interruption', ({ type, shouldResume }) => {
        appendPlaybackLog('interruption', `${type} (shouldResume=${String(shouldResume)})`);
        if (type === 'began' && session.wantsPlayback) {
          session.resumeAfterInterruption = true;
          requestPlayback(false, 'interruption', true);
        } else if (type === 'ended' && session.resumeAfterInterruption) {
          session.resumeAfterInterruption = false;
          if (shouldResume || session.ignoreExternalPause) {
            requestPlayback(true, 'interruption_resume');
          }
        }
      }),
    ];
    return () => {
      appStateSub.remove();
      for (const subscription of subscriptions) subscription?.remove();
      session.mounted = false;
      session.wantsPlayback = false;
      session.command++;
      clearHealTimer(session);
      clearVerifyFgsTimer(session);
      clearRouteCleanupTimer(session);
      session.pending = session.pending.then(() => closeAudio(session));
    };
  }, [refreshDiagnostics, requestPlayback, session]);

  useEffect(() => {
    if (!playing || !timerSettings.minutes) return;
    const tick = setInterval(() => {
      const remaining = session.mixer?.timer.remaining;
      if (remaining == null) return;
      setTimerRemaining(Math.ceil(remaining));
      if (remaining <= 0) finishTimer(() => requestPlayback(false, 'timer'));
    }, 500);
    return () => clearInterval(tick);
  }, [playing, timerSettings.minutes, finishTimer, requestPlayback, session]);

  function updateTimer(settings: TimerSettings) {
    const sameDuration = settings.minutes === session.timerSettings.minutes;
    if (sameDuration && settings.fadeSeconds === session.timerSettings.fadeSeconds) return;
    session.timerSettings = settings;
    setTimerSettings(settings);
    saveTimerSettings(settings);
    setTimerFinished(false);

    const timer = session.mixer?.timer;
    if (!timer) return;
    const remaining = timer.remaining ?? 0;
    const activePlayback = session.wantsPlayback && session.context?.state === 'running';
    const seconds = settings.minutes
      ? (sameDuration && remaining > 0 ? remaining : activePlayback ? settings.minutes * 60 : 0)
      : 0;
    timer.schedule(seconds, settings.fadeSeconds, () => finishTimer(() => requestPlayback(false, 'timer')));
    setTimerRemaining(timer.remaining);
  }

  function toggle(levels: Levels, boost: number) {
    session.mix = { levels, boost };
    requestPlayback(!session.wantsPlayback, 'user');
  }

  function updateMix(levels: Levels, boost: number) {
    const mix = { levels, boost };
    session.mix = mix;
    const mixer = session.mixer;
    setError(null);
    if (!mixer || !session.wantsPlayback || session.context?.state !== 'running') return;
    const { volumes } = masterMix(levels, boost);
    void loadActiveLayers(volumes).then(buffers => {
      if (session.mixer === mixer && session.mix === mix && session.wantsPlayback) {
        mixer.setMix(volumes, buffers);
      }
    }).catch(() => {
      if (session.mounted && session.mix === mix && session.wantsPlayback) {
        setError('The mix could not change. Adjust a volume to try again.');
      }
    });
  }

  function setIgnoreExternalPause(enabled: boolean) {
    session.ignoreExternalPause = enabled;
    setIgnoreExternalPauseState(enabled);
    saveIgnoreExternalPause(enabled);
    appendPlaybackLog('setting', `ignore_headphone_pause=${enabled}`);
  }

  function setModulation(mode: ModulationMode) {
    session.modulation = mode;
    setModulationState(mode);
    saveModulation(mode);
    session.mixer?.setModulation(MODULATION_DEPTHS[mode]);
    appendPlaybackLog('setting', `modulation=${mode}`);
  }

  return {
    playing, preparing, error, toggle, updateMix,
    timerSettings, timerRemaining, timerFinished, updateTimer,
    ignoreExternalPause, setIgnoreExternalPause,
    modulation, setModulation,
    androidDiagnostics, refreshDiagnostics, openBatterySettings: openAndroidBatterySettings,
  };
}
