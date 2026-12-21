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

export async function setPlaybackKeepAlive(_active: boolean): Promise<boolean> {
  return false;
}

export async function getPlaybackDiagnostics(): Promise<AndroidPlaybackDiagnostics | null> {
  return null;
}

export async function openAndroidBatterySettings(): Promise<boolean> {
  return false;
}
