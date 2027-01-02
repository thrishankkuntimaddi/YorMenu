/** Set while this device is given to customers for ordering; cleared only with the staff password. */
const KEY = 'yormenu.kiosk';
export const kioskLocked = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
export const setKioskLocked = (on: boolean) => { try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* private mode */ } };
