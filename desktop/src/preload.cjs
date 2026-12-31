const { contextBridge, ipcRenderer } = require('electron');

// Electron prefixes main-process errors with "Error invoking remote method 'x': Error: ".
// Staff should only see the reason.
const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args).catch((e) => {
  throw new Error(String(e?.message ?? e).replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/, ''));
});

// The only things the YorMenu website can ask this PC to do: list printers and print.
contextBridge.exposeInMainWorld('yormenuDesktop', {
  isDesktop: true,
  /** HTML ticket to a printer installed on this PC (USB), no dialog. Without deviceName: the default printer. */
  print: (html, opts) => call('print:html', String(html), opts && typeof opts.deviceName === 'string' ? { deviceName: opts.deviceName } : undefined),
  /** Printers installed on this PC, and a hint when there are none. */
  listPrinters: () => call('printers:list'),
  /** ESC/POS bytes to a network thermal printer on the local network (Wi-Fi / LAN, no driver needed). */
  printRaw: (host, port, base64) => call('print:raw', String(host), Number(port), String(base64)),
});
