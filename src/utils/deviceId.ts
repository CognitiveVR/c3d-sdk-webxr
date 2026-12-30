import FingerprintJS from '@fingerprintjs/fingerprintjs';

export interface DeviceIdentity {
  deviceId: string;
  /** FingerprintJS confidence score, 0 to 1, from when the id was computed. */
  confidence: number;
}

// Released storage key and value shape: changing either gives every known browser a new device id.
export const DEVICE_ID_STORAGE_KEY = 'c3d.deviceid';

function readStoredIdentity(): DeviceIdentity | null {
  try {
    const stored = JSON.parse(window.localStorage.getItem(DEVICE_ID_STORAGE_KEY) ?? 'null');
    if (typeof stored?.deviceId === 'string' && stored.deviceId !== '' && typeof stored.confidence === 'number') {
      return { deviceId: stored.deviceId, confidence: stored.confidence };
    }
  } catch {
    // Storage is blocked, or the value is not ours.
  }
  return null;
}

function storeIdentity(identity: DeviceIdentity): void {
  try {
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, JSON.stringify(identity));
  } catch {
    // Storage is blocked or full: the id is computed again on the next page load.
  }
}

/**
 * The fingerprint's inputs include the screen size, which on a headset differs between the 2D
 * browser window and immersive pages. The first id computed for an origin is therefore stored and reused.
 */
export async function resolveDeviceIdentity(): Promise<DeviceIdentity> {
  const stored = readStoredIdentity();
  if (stored) { return stored; }

  const agent = await FingerprintJS.load();
  const result = await agent.get();

  // Another page of this origin may have stored its id while this one was computing.
  const storedMeanwhile = readStoredIdentity();
  if (storedMeanwhile) { return storedMeanwhile; }

  const identity = { deviceId: result.visitorId, confidence: result.confidence.score };
  storeIdentity(identity);
  return identity;
}
