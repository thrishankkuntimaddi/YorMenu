const { contextBridge, ipcRenderer } = require('electron');

// Electron prefixes main-process errors with "Error invoking remote method 'x': Error: ".
// Staff should only see the reason.
const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args).catch((e) => {
  throw new Error(String(e?.message ?? e).replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, ''));
});

// The only things the YorMenu website can ask this PC to do: find printers, start Windows printing, and print.
contextBridge.exposeInMainWorld('yormenuDesktop', {
  isDesktop: true,
  /** HTML ticket to a printer installed on this PC (USB), no dialog. Without deviceName: the default printer. */
  print: (html, opts) => call('print:html', String(html), { deviceName: typeof opts?.deviceName === 'string' ? opts.deviceName : '', verify: opts?.verify === true }),
  /** Windows: receipt commands straight to an installed printer, past its driver. */
  ...(process.platform === 'win32' ? { printSystemRaw: (name, base64, verify) => call('print:system-raw', String(name), String(base64), { verify: verify === true }) } : {}),
  /** Printers installed on this PC, and a hint when there are none. */
  listPrinters: () => call('printers:list'),
  /** ESC/POS bytes to a network thermal printer on the local network. With `mac`, it is found again if its IP changed. */
  printRaw: (host, port, base64, mac) => call('print:raw', String(host ?? ''), Number(port), String(base64), mac ? String(mac) : ''),
  /** Printers answering on this PC's network: { printers: [{ host, port, mac }], networks }. */
  searchPrinters: (port) => call('printers:search', Number(port) || 9100),
  /** Windows print service: { running, kept, crashes, culprit }. */
  spoolerStatus: () => call('printers:spoolerStatus'),
  /** 'start' (and keep it on), 'clear' (also empty the stuck queue) or 'release'. Windows asks for administrator permission. */
  repairSpooler: (mode) => call('printers:repairSpooler', String(mode)),
  /** Told when Windows accepted a slip that then never printed. */
  onPrintProblem: (f) => { ipcRenderer.on('print:problem', (_e, message) => f(String(message))); },
  platform: process.platform,
});
