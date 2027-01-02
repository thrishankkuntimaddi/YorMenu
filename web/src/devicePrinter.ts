import { billEscPos, kotEscPos, toBase64 } from './core/printing';
import { billHtml, kotHtml, printHtmlOnDesktop, printRawOnDesktop, reportPrinter, type SystemPrinter } from './print';
import type { BillTicket, KotTicket } from './types';

/*
 * The thermal printer connected to THIS phone, tablet or PC (saved on the device):
 *  - bluetooth: a paired portable printer (Android app)
 *  - usb:       a printer on a USB / OTG cable (Android app)
 *  - network:   a Wi-Fi / LAN printer, usually port 9100 (Android app and desktop app)
 *  - system:    a printer installed in Windows / macOS on this PC, usually USB (desktop app);
 *               saved by its OS name, so a swapped printer is noticed instead of printing elsewhere
 * Small shops need nothing else: no laptop, no counter PC.
 */
export type DevicePrinter = {
  kind: 'bluetooth' | 'usb' | 'network' | 'system';
  name: string;
  address?: string;            // bluetooth (its Bluetooth MAC)
  vendorId?: number; productId?: number; // usb
  host?: string; port?: number; // network
  mac?: string;                 // network: finds the printer again when its IP changes (desktop app)
  deviceName?: string;          // system
  /**
   * system, Windows: 'direct' sends receipt commands past the driver; 'driver' lets the Windows driver draw
   * the slip (needed for A4 / non-receipt printers). Printers saved before this existed have none = 'driver'.
   */
  method?: 'direct' | 'driver';
  width: '58' | '80';
  bills: boolean;
  kots: boolean;
};

type Cap = { isNativePlatform?: () => boolean; nativePromise?: (p: string, m: string, o?: object) => Promise<any> };
const cap = () => (window as unknown as { Capacitor?: Cap }).Capacitor;
const desktop = () => window.yormenuDesktop;

/** Which kinds of printer this device can talk to directly. */
export function supportedKinds(): DevicePrinter['kind'][] {
  if (cap()?.isNativePlatform?.() && cap()?.nativePromise) return ['bluetooth', 'usb', 'network'];
  if (desktop()?.listPrinters) return ['system', 'network'];
  if (desktop()?.printRaw) return ['network'];
  return [];
}

const KEY = 'yormenu.devicePrinter';
export function getDevicePrinter(): DevicePrinter | null {
  try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); return v && supportedKinds().includes(v.kind) ? v : null; } catch { return null; }
}
export function setDevicePrinter(p: DevicePrinter | null) {
  try { if (p) localStorage.setItem(KEY, JSON.stringify(p)); else localStorage.removeItem(KEY); } catch { /* private mode */ }
}

const native = (method: string, options: object = {}) => cap()!.nativePromise!('YorPrinter', method, options);

export async function listBluetooth(): Promise<{ name: string; address: string }[]> {
  return (await native('listBluetooth')).devices ?? [];
}
/** Newer versions of the Android app can find and pair a printer themselves. Older ones only list printers paired in the phone's settings. */
export function canScanBluetooth(): boolean {
  const headers = (window as unknown as { Capacitor?: { PluginHeaders?: { name: string; methods: { name: string }[] }[] } }).Capacitor?.PluginHeaders;
  return !!headers?.find((h) => h.name === 'YorPrinter')?.methods.some((m) => m.name === 'scanBluetooth');
}
export type FoundBluetooth = { name: string; address: string; paired: boolean; printer: boolean };
/** Bluetooth devices switched on nearby, printers first. Takes about 12 seconds. */
export async function scanBluetooth(): Promise<FoundBluetooth[]> {
  const all: FoundBluetooth[] = (await native('scanBluetooth')).devices ?? [];
  return all.sort((a, b) => Number(b.printer) - Number(a.printer) || Number(b.paired) - Number(a.paired));
}
export const pairBluetooth = (address: string): Promise<void> => native('pairBluetooth', { address });

export async function listUsb(): Promise<{ name: string; vendorId: number; productId: number }[]> {
  return (await native('listUsb')).devices ?? [];
}
/** Printers installed on this PC (desktop app), real ones first, and a hint when there are none. */
export async function listSystemPrinters(): Promise<{ printers: SystemPrinter[]; help: string }> {
  const r = await desktop()!.listPrinters!();
  return { help: r.help, printers: [...r.printers].sort((a, b) => Number(a.virtual) - Number(b.virtual)) };
}

/**
 * What is wrong with a saved PC printer, given what Windows / macOS lists; '' when it is there.
 * An empty list means the OS is not answering (print service stopped, or no printers at all).
 * It does not mean this printer was removed, so never say that.
 */
export function systemPrinterProblem(saved: DevicePrinter | null, r: { printers: SystemPrinter[]; help: string }): string {
  if (!r.printers.length) return r.help || 'This PC did not report any printer.';
  if (saved?.kind === 'system' && !r.printers.some((p) => p.name === saved.deviceName)) return `"${saved.name}" is not in this PC's printer list any more. Pick the printer you use now.`;
  return '';
}

/** Is the printer chosen for this PC still there? Reports a problem to the chip at the top. */
export async function checkDevicePrinter() {
  const p = getDevicePrinter();
  if (p?.kind !== 'system') return;
  try { const problem = systemPrinterProblem(p, await listSystemPrinters()); if (problem || missing) reportPrinter(problem); missing = !!problem; } catch { /* next check */ }
}
/** The last check found the printer gone, so a later good check may clear that. A good check says nothing about a failed print. */
let missing = false;

/** Send raw ESC/POS bytes to the printer. */
export async function sendBytes(p: DevicePrinter, bytes: Uint8Array) {
  if (p.kind === 'system') throw new Error('This printer prints through the computer, not raw bytes');
  const data = toBase64(bytes);
  if (p.kind === 'network') {
    if (desktop()?.printRaw) {
      const host = await printRawOnDesktop(p, data);
      // The router gave it a new IP: remember it, so the next print goes straight there.
      const saved = getDevicePrinter();
      if (p.mac && host !== p.host && saved?.kind === 'network' && saved.mac === p.mac) setDevicePrinter({ ...saved, host });
      return;
    }
    return native('printNetwork', { host: p.host, port: p.port ?? 9100, data });
  }
  if (p.kind === 'bluetooth') return native('printBluetooth', { address: p.address, data });
  return native('printUsb', { vendorId: p.vendorId, productId: p.productId, data });
}

const cols = (p: DevicePrinter) => (p.width === '58' ? 32 : 48);
async function reported<T>(job: Promise<T>): Promise<T> {
  try { const r = await job; reportPrinter(''); return r; } catch (e) { reportPrinter(String((e as Error)?.message ?? e)); throw e; }
}
export const canPrintDirect = () => !!desktop()?.printSystemRaw;

/** One slip, as receipt commands or (PC printer through its driver) as an HTML page. */
function print(p: DevicePrinter, bytes: (cols: number) => Uint8Array, html: () => string, verify: boolean) {
  if (p.kind !== 'system') return sendBytes(p, bytes(cols(p)));
  if (p.method === 'direct' && canPrintDirect()) return desktop()!.printSystemRaw!(p.deviceName!, toBase64(bytes(cols(p))), verify);
  return printHtmlOnDesktop(html(), { deviceName: p.deviceName, width: p.width, verify });
}
/** `verify`: wait until Windows has really printed it (test prints). */
export const printBillOn = (p: DevicePrinter, t: BillTicket, verify = false) => reported<unknown>(print(p, (c) => billEscPos(t, c), () => billHtml(t), verify));
export const printKotOn = (p: DevicePrinter, t: KotTicket) => reported<unknown>(print(p, (c) => kotEscPos(t, c), () => kotHtml(t), false));

export function testTicket(p: DevicePrinter): BillTicket {
  return {
    restaurant: 'YorMenu test print', address: 'If you can read this,', phone: '', gstin: '', billNo: 'TEST', date: new Date().toLocaleString(),
    where: p.name, cashier: '', customer: '', customerPhone: '', status: 'paid',
    lines: [{ name: 'the printer works!', qty: 1, price: 100, amount: 100 }], totalQty: 1, subtotal: 100, discount: 0, serviceCharge: 0,
    taxes: [], roundOff: 0, grandTotal: 100, footer: 'YorMenu',
  };
}
