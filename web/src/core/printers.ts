/** A network printer is saved by IP address, by MAC address, or (best) both. */
export type NetPrinter = { host: string; port: number; mac?: string };

/** "00-1A-2B-3C-4D-5E" or "001a2b3c4d5e" → "00:1a:2b:3c:4d:5e"; '' if it is not a MAC address. */
export function normaliseMac(value: string | null | undefined): string {
  const s = String(value ?? '').trim().toLowerCase();
  const parts = /^[0-9a-f]{12}$/.test(s) ? s.match(/../g)! : s.split(/[-:]/);
  if (parts.length !== 6 || !parts.every((p) => /^[0-9a-f]{1,2}$/.test(p))) return '';
  const mac = parts.map((p) => p.padStart(2, '0')).join(':');
  return mac === '00:00:00:00:00:00' || mac === 'ff:ff:ff:ff:ff:ff' ? '' : mac;
}

export function isLocalIp(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

export const hasPrinter = (p: NetPrinter | null | undefined): p is NetPrinter => !!(p && (p.host || p.mac));

/** What is wrong with a typed-in printer, in words for the owner; '' when it is fine. */
export function printerProblem(p: { host: string; mac?: string }): string {
  if (p.host && !isLocalIp(p.host)) return `"${p.host}" is not a printer IP address. It looks like 192.168.1.50.`;
  if (p.mac && !normaliseMac(p.mac)) return `"${p.mac}" is not a MAC address. It looks like 00-1A-2B-3C-4D-5E on the printer's self-test page.`;
  return '';
}
