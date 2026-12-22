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

export async function setPlaybackKeepAlive(_active: boolean): Promise<boolean> {
  return false;
}

export async function getPlaybackDiagnostics(): Promise<AndroidPlaybackDiagnostics | null> {
  return null;
}

export async function openAndroidBatterySettings(): Promise<boolean> {
  return false;
}

export async function syncQuickMixState(_state: QuickMixState): Promise<boolean> {
  return false;
}

export async function consumePendingQuickAction(): Promise<QuickAction | null> {
  return null;
}

export async function scheduleAndroidSunriseAlarm(_triggerAtMs: number, _wakeAt: string, _fadeMinutes: number): Promise<boolean> {
  return false;
}

export async function cancelAndroidSunriseAlarm(): Promise<boolean> {
  return false;
}

export function subscribeQuickActions(_listener: (action: QuickAction) => void): () => void {
  return () => {};
}
