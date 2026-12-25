import { fromBase64Url, validateRelay } from '../signal/pairing';
import { validateStun } from '../rtc/ice';
import { captureModes, type CaptureMode } from '../baby/capture';
import type { Role } from '../signal/crypto';

// One saved pairing for each role this device has had. Opening the app resumes
// whichever was used last.
const keys: Record<Role, string> = { parent: 'bambicam.remembered.v1', baby: 'bambicam.baby.v1' };
export interface RememberedPairing {
  secret: string;
  relay: string;
  stun: string;
  /** Baby only: never turn the camera back on after someone chose audio only. */
  mode?: CaptureMode;
  last?: number;
}

export function loadRemembered(pageUrl: string, role: Role): RememberedPairing | null {
  try {
    const value = JSON.parse(localStorage.getItem(keys[role]) ?? 'null');
    if (
      !value ||
      value.version !== 1 ||
      typeof value.secret !== 'string' ||
      typeof value.relay !== 'string' ||
      typeof value.stun !== 'string'
    )
      return null;
    fromBase64Url(value.secret, 32);
    return {
      secret: value.secret,
      relay: validateRelay(value.relay, pageUrl),
      stun: validateStun(value.stun),
      mode: Object.hasOwn(captureModes, value.mode) ? value.mode : undefined,
      last: Number(value.last) || 0,
    };
  } catch {
    return null;
  } // Private browsing, blocked storage, or stale data.
}

export function saveRemembered(role: Role, pairing: RememberedPairing): RememberedPairing {
  const saved = { ...pairing, last: Date.now() };
  localStorage.setItem(keys[role], JSON.stringify({ version: 1, ...saved }));
  return saved;
}
export function forgetRemembered(role: Role) {
  localStorage.removeItem(keys[role]);
}
