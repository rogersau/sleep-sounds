import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

export type AndroidPlaybackDiagnostics = {
  wakeLockHeld: boolean;
  fgsRunning: boolean;
  fgsSubscribers: number;
  batteryUnrestricted: boolean;
  notificationsEnabled: boolean;
  powerSaveMode: boolean;
  androidSdk: number;
  manufacturer: string;
};

export type QuickMixState = {
  mixName: string;
  playing: boolean;
};

export type QuickAction = {
  type: 'toggle_favorite_mix' | 'sunrise_wake';
  fadeMinutes?: number;
};

type NativeKeepAlive = {
  setKeepAlive(active: boolean): Promise<boolean>;
  getDiagnostics(): Promise<AndroidPlaybackDiagnostics>;
  openBatterySettings(): Promise<boolean>;
  syncQuickMixState?(mixName: string, playing: boolean): Promise<boolean>;
  consumePendingQuickAction?(): Promise<QuickAction | null>;
  scheduleSunriseAlarm?(triggerAtMs: number, wakeAt: string, fadeMinutes: number): Promise<boolean>;
  cancelSunriseAlarm?(): Promise<boolean>;
};

function nativeModule(): NativeKeepAlive | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as { PlaybackKeepAlive?: NativeKeepAlive }).PlaybackKeepAlive;
  return mod ?? null;
}

export async function setPlaybackKeepAlive(active: boolean): Promise<boolean> {
  const mod = nativeModule();
  if (!mod) return false;
  try {
    return await mod.setKeepAlive(active);
  } catch {
    return false;
  }
}

export async function getPlaybackDiagnostics(): Promise<AndroidPlaybackDiagnostics | null> {
  const mod = nativeModule();
  if (!mod) return null;
  try {
    return await mod.getDiagnostics();
  } catch {
    return null;
  }
}

export async function openAndroidBatterySettings(): Promise<boolean> {
  const mod = nativeModule();
  if (!mod) return false;
  try {
    return await mod.openBatterySettings();
  } catch {
    return false;
  }
}

export async function syncQuickMixState(state: QuickMixState): Promise<boolean> {
  const mod = nativeModule();
  if (!mod?.syncQuickMixState) return false;
  try {
    return await mod.syncQuickMixState(state.mixName, state.playing);
  } catch {
    return false;
  }
}

export async function consumePendingQuickAction(): Promise<QuickAction | null> {
  const mod = nativeModule();
  if (!mod?.consumePendingQuickAction) return null;
  try {
    const action = await mod.consumePendingQuickAction();
    if (action && (action.type === 'toggle_favorite_mix' || action.type === 'sunrise_wake')) {
      return action;
    }
    return null;
  } catch {
    return null;
  }
}

export async function scheduleAndroidSunriseAlarm(triggerAtMs: number, wakeAt: string, fadeMinutes: number): Promise<boolean> {
  const mod = nativeModule();
  if (!mod?.scheduleSunriseAlarm) return false;
  try {
    return await mod.scheduleSunriseAlarm(triggerAtMs, wakeAt, fadeMinutes);
  } catch {
    return false;
  }
}

export async function cancelAndroidSunriseAlarm(): Promise<boolean> {
  const mod = nativeModule();
  if (!mod?.cancelSunriseAlarm) return false;
  try {
    return await mod.cancelSunriseAlarm();
  } catch {
    return false;
  }
}

export function subscribeQuickActions(listener: (action: QuickAction) => void): () => void {
  if (Platform.OS !== 'android') return () => {};
  const sub = DeviceEventEmitter.addListener('SleepSoundsQuickAction', (payload: unknown) => {
    if (!payload || typeof payload !== 'object') return;
    const action = payload as Partial<QuickAction>;
    if (action.type === 'toggle_favorite_mix' || action.type === 'sunrise_wake') {
      listener({ type: action.type, fadeMinutes: typeof action.fadeMinutes === 'number' ? action.fadeMinutes : undefined });
    }
  });
  return () => {
    sub.remove();
  };
}
