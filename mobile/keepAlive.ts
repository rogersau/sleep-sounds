import { NativeModules, Platform } from 'react-native';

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

type NativeKeepAlive = {
  setKeepAlive(active: boolean): Promise<boolean>;
  getDiagnostics(): Promise<AndroidPlaybackDiagnostics>;
  openBatterySettings(): Promise<boolean>;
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
