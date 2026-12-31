// The Windows "Print Spooler" service. Every USB printer needs it, and on some PCs it keeps stopping:
// usually an old or wrong printer driver (or a damaged document) crashes it, or a "PC cleaner" turns it off.
// Windows then still says "printed", because it only took the slip into its queue.
//
// No Electron in here, so it can be tested with plain Node.
const TASK = 'YorMenu keep Windows printing on';

const encode = (ps) => ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')];

/**
 * Fixed administrator commands; nothing typed by a person or sent by the website goes in here.
 *  start  start the service, restart it after a crash, and check every minute that it is on
 *  clear  the same, after deleting the documents stuck in the print queue
 *  release  stop keeping it on (removes the every-minute check)
 */
function adminCommand(mode) {
  if (mode === 'release') return `schtasks /Delete /F /TN "${TASK}"`;
  return [
    'sc config Spooler start= auto',
    ...(mode === 'clear' ? ['net stop Spooler /y', 'del /Q /F "%SystemRoot%\\System32\\spool\\PRINTERS\\*.*"'] : []),
    'net start Spooler',
    'sc failure Spooler reset= 3600 actions= restart/2000/restart/5000/restart/10000',
    `schtasks /Create /F /RU SYSTEM /SC MINUTE /MO 1 /TN "${TASK}" /TR "sc.exe start Spooler"`,
  ].join(' & ');
}

/**
 * Hands ready-made receipt commands (ESC/POS) to an installed printer without letting its driver draw
 * anything. Drawing is where a wrong or old driver crashes the print service. Version 4 drivers call
 * this XPS_PASS, all others RAW. Printer name and file come in through the environment.
 */
const RAW_PS = `$ErrorActionPreference='Stop'
try {
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class YmRaw {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] public class Doc { public string Name; public string Output; public string Type; }
  [DllImport("winspool.drv", EntryPoint="OpenPrinterW", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool OpenPrinter(string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint="StartDocPrinterW", SetLastError=true, CharSet=CharSet.Unicode)] static extern int StartDocPrinter(IntPtr h, int level, [In, MarshalAs(UnmanagedType.LPStruct)] Doc d);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError=true)] static extern bool WritePrinter(IntPtr h, byte[] b, int n, out int w);
  static int Err() { int e = Marshal.GetLastWin32Error(); return e == 0 ? -1 : e; }
  public static int Send(string printer, byte[] data, string type) {
    IntPtr h; int w;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) return Err();
    try {
      Doc d = new Doc(); d.Name = "YorMenu"; d.Type = type;
      if (StartDocPrinter(h, 1, d) == 0) return Err();
      try {
        if (!StartPagePrinter(h)) return Err();
        if (!WritePrinter(h, data, data.Length, out w)) return Err();
        if (w != data.Length) return -2;
        return EndPagePrinter(h) ? 0 : Err();
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
'@
$type = 'RAW'
try { if ((Get-PrinterDriver -Name (Get-Printer -Name $env:YM_PRINTER).DriverName).MajorVersion -eq 4) { $type = 'XPS_PASS' } } catch { }
"RESULT:$([YmRaw]::Send($env:YM_PRINTER, [IO.File]::ReadAllBytes($env:YM_FILE), $type))"
} catch { "RESULT:$($_.Exception.Message)" }`;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** `exec(file, args, timeout, env)` resolves to the output, or '' when the command failed. */
function createSpooler({ exec, platform = process.platform, sleep = wait }) {
  const win = platform === 'win32';

  async function stopped() {
    if (!win) return false;
    const out = await exec('sc', ['query', 'Spooler']);
    return !!out && !/RUNNING/i.test(out);
  }

  /** Is it on, does YorMenu keep it on, and which file made it crash in the last 7 days? */
  async function status() {
    if (!win) return { running: true, kept: false, crashes: 0, culprit: '' };
    const crashPs = `$e = @(Get-WinEvent -FilterHashtable @{LogName='Application';ProviderName='Application Error';Id=1000;StartTime=(Get-Date).AddDays(-7)} -ErrorAction SilentlyContinue | Where-Object { $_.Properties[0].Value -eq 'spoolsv.exe' }); "$($e.Count)|$(if ($e.Count) { $e[0].Properties[3].Value })"`;
    const [off, task, crash] = await Promise.all([stopped(), exec('schtasks', ['/Query', '/TN', TASK]), exec('powershell.exe', encode(crashPs), 15_000)]);
    const [n, file] = crash.trim().split('|');
    return { running: !off, kept: !!task, crashes: Number(n) || 0, culprit: /^[\w .()-]{1,80}$/.test(file ?? '') ? file : '' };
  }

  /** Windows shows its permission window; we wait for the answer. */
  async function repair(mode) {
    if (!win) throw new Error('This is only needed on Windows');
    const ps = `Start-Process -FilePath $env:ComSpec -ArgumentList '/d /c ${adminCommand(mode)}' -Verb RunAs -WindowStyle Hidden -Wait`;
    await exec('powershell.exe', encode(ps), 120_000);
    // A service that crashes on a bad driver or document does so in the first seconds.
    if (mode !== 'release') await sleep(4000);
    return status();
  }

  /**
   * After Windows took a slip: did it really leave the queue? '' when it did.
   * The printer name goes in through the environment, never into the command text.
   */
  async function printProblem(printer) {
    if (!win) return '';
    const count = printer ? `$j = @(Get-PrintJob -PrinterName $env:YM_PRINTER -ErrorAction SilentlyContinue); "$($j.Count)"` : '';
    for (let i = 0; i < 5; i++) {
      await sleep(i ? 3000 : 1500);
      if (await stopped()) return 'Windows took the slip, then its print service (the Print Spooler) stopped, so nothing was printed. Open YorMenu → Printer and tap "Start Windows printing".';
      if (!count) { if (i) return ''; continue; }
      const n = (await exec('powershell.exe', encode(count), 10_000, { YM_PRINTER: printer })).trim();
      // Empty: Windows could not say. Do not invent a problem.
      if (n === '' || n === '0') { if (i) return ''; continue; }
    }
    return `Windows took the slip but "${printer}" has not printed it: it is still waiting in the Windows queue. Check the printer is on, its USB cable is in, and it has paper. If you changed the USB port or the printer, pick it again in YorMenu → Printer.`;
  }

  /** Receipt commands to an installed printer, past its driver. `file` holds the bytes. */
  async function printRaw(printer, file) {
    const out = await exec('powershell.exe', encode(RAW_PS), 30_000, { YM_PRINTER: printer, YM_FILE: file });
    const r = out.match(/RESULT:([^\r\n]*)/)?.[1]?.trim();
    if (r === '0') return;
    if (await stopped()) throw new Error('Windows printing is switched off on this PC (the Print Spooler service is stopped). Open YorMenu → Printer and tap "Start Windows printing".');
    throw new Error(`Windows could not send the slip to "${printer}"${r ? ` (${/^-?\d+$/.test(r) ? `error ${r}` : r})` : ''}. Check it is on and its USB cable is in, or choose "Through the Windows driver" in YorMenu → Printer.`);
  }

  return { stopped, status, repair, printProblem, printRaw };
}

module.exports = { createSpooler, adminCommand, TASK };
