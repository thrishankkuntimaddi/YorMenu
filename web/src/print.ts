import type { BillTicket, KotTicket } from './types';

const rs = (p: number) => (p / 100).toFixed(2);
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

const BASE_CSS = `
  @page { size: 80mm auto; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 4mm 3mm; width: 80mm; font: 12px/1.35 'Courier New', ui-monospace, monospace; color: #000; }
  h1 { font-size: 16px; margin: 0; text-align: center; }
  .c { text-align: center; } .r { text-align: right; } .b { font-weight: 700; }
  .big { font-size: 20px; font-weight: 700; }
  hr { border: 0; border-top: 1px dashed #000; margin: 4px 0; }
  table { width: 100%; border-collapse: collapse; }
  td, th { padding: 1px 0; vertical-align: top; text-align: left; }
  th.r, td.r { text-align: right; }
  .row { display: flex; justify-content: space-between; gap: 8px; }
`;

export type SpoolerStatus = { running: boolean; kept: boolean; crashes: number; culprit: string };
export type FoundPrinter = { host: string; port: number; mac: string };
export type SystemPrinter = { name: string; displayName: string; description: string; virtual: boolean };

declare global {
  interface Window {
    yormenuDesktop?: {
      isDesktop: true;
      /** The second argument and listPrinters only exist in desktop apps built after 1.0.4. */
      print: (html: string, opts?: { deviceName?: string; verify?: boolean }) => Promise<void>;
      listPrinters?: () => Promise<{ printers: SystemPrinter[]; help: string }>;
      /** Desktop apps after 1.0.5 take `mac` and answer with the IP they used. */
      printRaw?: (host: string, port: number, base64: string, mac?: string) => Promise<{ host: string } | undefined>;
      searchPrinters?: (port: number) => Promise<{ printers: FoundPrinter[]; networks: string[] }>;
      printSystemRaw?: (name: string, base64: string, verify: boolean) => Promise<void>;
      spoolerStatus?: () => Promise<SpoolerStatus>;
      repairSpooler?: (mode: 'start' | 'clear' | 'release') => Promise<SpoolerStatus>;
      onPrintProblem?: (f: (message: string) => void) => void;
      platform?: string;
    };
  }
}

/** How this device's own printer is doing: '' = fine, otherwise what went wrong. The chip at the top listens. */
let lastReport = '';
const listeners = new Set<(problem: string) => void>();
export function reportPrinter(problem: string) { lastReport = problem; listeners.forEach((f) => f(problem)); }
export function onPrinterReport(f: (problem: string) => void): () => void { listeners.add(f); f(lastReport); return () => { listeners.delete(f); }; }

// Windows can accept a slip and still never print it; the desktop app looks again and tells us.
if (typeof window !== 'undefined') window.yormenuDesktop?.onPrintProblem?.(reportPrinter);

/** ESC/POS bytes through the desktop app. Returns the IP address that was used. */
export async function printRawOnDesktop(p: { host?: string; port?: number; mac?: string }, base64: string): Promise<string> {
  const d = window.yormenuDesktop!;
  if (!p.host && !d.searchPrinters) throw new Error('This printer is saved by MAC address only. Update the YorMenu desktop app on this PC (YorMenu menu → Check for updates), or also enter its IP address.');
  const r = await d.printRaw!(p.host ?? '', p.port ?? 9100, base64, p.mac || undefined);
  return r?.host || p.host || '';
}

/** Ticket CSS for the paper width (the default is 80 mm). */
export const ticketCss = (widthMm: '58' | '80' = '80') => (widthMm === '80' ? BASE_CSS : BASE_CSS.replace(/80mm/g, `${widthMm}mm`).replace('padding: 4mm 3mm', 'padding: 3mm 2mm'));

const doc = (body: string, css: string) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`;

/**
 * Turn a desktop-app print error into words for the counter staff. Older desktop apps pass
 * Electron's raw message, e.g. "Error invoking remote method 'print:html': Error: Failed to
 * enumerate printers", which is what Windows gives when it has no default printer and cannot
 * list its printers (often after a printer is swapped, or when the Print Spooler has stopped).
 */
export function desktopPrintError(e: unknown): Error {
  const msg = String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, '');
  if (/enumerate printers|no printers available|invalid devicename/i.test(msg)) {
    return new Error('This PC could not find its printer. In Windows Settings → Printers & scanners, check the new printer is listed (install its driver if not) and set it as the default printer, then print again. If no printer is listed, restart the PC. A Wi-Fi / LAN printer can be set up by IP in YorMenu → Printer.');
  }
  return new Error(msg);
}

/** In the desktop app: print straight to a printer installed on this PC, no dialog. Without deviceName, the default printer. */
export async function printHtmlOnDesktop(body: string, opts: { deviceName?: string; width?: '58' | '80'; verify?: boolean } = {}): Promise<void> {
  const d = window.yormenuDesktop!;
  try {
    await (opts.deviceName ? d.print(doc(body, ticketCss(opts.width)), { deviceName: opts.deviceName, verify: opts.verify }) : d.print(doc(body, ticketCss(opts.width))));
  } catch (e) { throw desktopPrintError(e); }
}

/** Print HTML through a hidden iframe (works with any USB/Bluetooth thermal printer set as default). */
export function printHtml(body: string, css = BASE_CSS): Promise<void> {
  if (window.yormenuDesktop?.print) {
    return window.yormenuDesktop.print(doc(body, css)).then(() => reportPrinter(''), (e) => { const err = desktopPrintError(e); reportPrinter(err.message); throw err; });
  }
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
    document.body.appendChild(iframe);
    const d = iframe.contentDocument!;
    d.open();
    d.write(doc(body, css));
    d.close();
    const done = () => { setTimeout(() => iframe.remove(), 500); resolve(); };
    setTimeout(() => {
      iframe.contentWindow!.focus();
      iframe.contentWindow!.addEventListener('afterprint', done, { once: true });
      iframe.contentWindow!.print();
      setTimeout(done, 3000);
    }, 50);
  });
}

export function kotHtml(k: KotTicket): string {
  return `
    <div class="c b">${esc(k.restaurant)}</div>
    <div class="c big">KOT #${k.kotNo}</div>
    <div class="c big">${esc(k.where)}</div>
    <div class="c">${esc(k.createdAt)} · ${esc(k.by)}</div><hr>
    <table>${k.items.map((i) => `
      <tr><td class="b" style="font-size:15px">${esc(i.name)}</td><td class="r b" style="font-size:15px">x${i.qty}</td></tr>
      ${i.note ? `<tr><td colspan="2">&gt; ${esc(i.note)}</td></tr>` : ''}`).join('')}
    </table><hr>`;
}

export function billHtml(b: BillTicket): string {
  return `
    <h1>${esc(b.restaurant)}</h1>
    ${b.address ? `<div class="c">${esc(b.address)}</div>` : ''}
    ${b.phone ? `<div class="c">Ph: ${esc(b.phone)}</div>` : ''}
    ${b.gstin ? `<div class="c">GSTIN: ${esc(b.gstin)}</div>` : ''}
    ${b.docTitle ? `<div class="c b">${esc(b.docTitle)}</div>` : ''}
    <hr>
    <div>Name: ${esc(b.customer || '')}</div><hr>
    <div class="row"><span>Date: ${esc(b.date)}</span><span class="b">${esc(b.where)}</span></div>
    <div class="row"><span>Cashier: ${esc(b.cashier)}</span><span>Bill No.: <b>${esc(b.billNo)}</b></span></div>
    ${b.billId && b.printBillId ? `<div>Bill ID: <b>${esc(b.billId)}</b></div>` : ''}
    <hr>
    <table>
      <tr><th>Item</th><th class="r">Qty.</th><th class="r">Price</th><th class="r">Amount</th></tr>
      <tr><td colspan="4"><hr></td></tr>
      ${b.lines.map((l) => `<tr><td>${esc(l.name)}</td><td class="r">${l.qty}</td><td class="r">${rs(l.price)}</td><td class="r">${rs(l.amount)}</td></tr>`).join('')}
    </table><hr>
    <div class="row"><span>Total Qty: ${b.totalQty}</span><span>Sub Total ${rs(b.subtotal)}</span></div>
    ${b.discount ? `<div class="row"><span>Discount</span><span>-${rs(b.discount)}</span></div>` : ''}
    ${b.serviceCharge ? `<div class="row"><span>Service charge</span><span>${rs(b.serviceCharge)}</span></div>` : ''}
    ${b.taxes.map((t) => `<div class="row"><span>${esc(t.name)} ${t.rate}%</span><span>${rs(t.amount)}</span></div>`).join('')}
    ${b.roundOff ? `<div class="row"><span>Round off</span><span>${rs(b.roundOff)}</span></div>` : ''}
    <hr><div class="row big"><span>Grand Total</span><span>₹${rs(b.grandTotal)}</span></div><hr>
    ${b.taxNote ? `<div class="c">${esc(b.taxNote)}</div>` : ''}
    ${b.status === 'void' ? '<div class="c big">*** VOID ***</div>' : ''}
    <div class="c">${esc(b.footer)}</div>`;
}
