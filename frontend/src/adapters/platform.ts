import { Capacitor } from '@capacitor/core';
import { CoreMidi } from 'capacitor-core-midi';

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export function isNativeIos(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';
}

export async function setScreenKeepAwake(enabled: boolean): Promise<void> {
  if (!isNativeIos()) return;
  try {
    await CoreMidi.setKeepAwake({ enabled });
  } catch {
    // Non-fatal if plugin isn't registered
  }
}
