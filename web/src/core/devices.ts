import { doc, runTransaction } from 'firebase/firestore';
import type { DB, Row } from './db';

/*
 * How many phones, tablets and PCs one login may be signed in on.
 *
 * members/{uid} holds `sessions` (what to show: device name, since when) and `session_times`
 * (the sign-in time of each of those devices, as it appears in the Firebase token). The security
 * rules refuse every read and write from a token whose sign-in time is not in the list, so
 * "log out that device" works at once, even if someone changed the app on it.
 * Restaurants from before this existed have no `device_limit`: nothing is listed or limited there,
 * and nobody is logged out, until their owner sets a limit.
 */
export const DEFAULT_DEVICE_LIMIT = 3;
export const MAX_DEVICE_LIMIT = 10;

export type DeviceSession = { name: string; auth_time: number; at: string };
export type DeviceInfo = { id: string; name: string; at: string; current: boolean };

/** null: this restaurant has no limit. */
export const deviceLimit = (rest: Row): number | null => (typeof rest?.device_limit === 'number' ? rest.device_limit : null);

/** The devices that are really still signed in, oldest first. */
export function liveSessions(member: Row | null | undefined): [string, DeviceSession][] {
  const times: number[] = member?.session_times ?? [];
  return (Object.entries(member?.sessions ?? {}) as [string, DeviceSession][])
    .filter(([, s]) => times.includes(s.auth_time)).sort((a, b) => a[1].auth_time - b[1].auth_time);
}
export const deviceList = (member: Row | null | undefined, here?: string): DeviceInfo[] =>
  liveSessions(member).map(([id, s]) => ({ id, name: s.name, at: s.at, current: id === here }));

export const sessionFields = (list: [string, DeviceSession][]) => ({
  sessions: Object.fromEntries(list), session_times: [...new Set(list.map(([, s]) => s.auth_time))],
});

const KEY = 'yormenu.device';
const random = () => `d${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
/** Stays the same on one device, so signing in again there never uses up a second place. */
export function thisDeviceId(): string {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && /^d[0-9a-f]{24}$/.test(saved)) return saved;
    const made = random();
    localStorage.setItem(KEY, made);
    return made;
  } catch { return random(); }
}

/** "Android phone · YorMenu app", "Windows PC · Chrome": enough to recognise it in the list. */
export function deviceName(): string {
  if (typeof navigator === 'undefined' || !navigator.userAgent) return 'Device';
  const ua = navigator.userAgent;
  const w = (typeof window === 'undefined' ? {} : window) as { yormenuDesktop?: unknown; Capacitor?: { isNativePlatform?: () => boolean } };
  const what = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Android phone' : 'Android tablet')
    : /Windows/.test(ua) ? 'Windows PC' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux PC' : 'Device';
  const app = w.yormenuDesktop || w.Capacitor?.isNativePlatform?.() ? 'YorMenu app'
    : /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox/.test(ua) ? 'Firefox' : /Chrome/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'browser';
  return `${what} · ${app}`;
}

/** Log a login out on one device, or on all of them (`id` left out). */
export async function logoutDevice(db: DB, uid: string, id?: string) {
  const ref = doc(db, `members/${uid}`);
  await runTransaction(db, async (tx) => {
    const m = (await tx.get(ref)).data();
    if (m) tx.update(ref, sessionFields(id ? liveSessions(m).filter(([d]) => d !== id) : []));
  });
}
