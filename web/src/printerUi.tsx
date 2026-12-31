import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from './api';
import { useLive } from './live';
import { useSession } from './session';
import { useAction } from './ui';
import { Icon } from './icons';
import { dateTimeOf } from './format';
import { canPrintDirect, getDevicePrinter, setDevicePrinter } from './devicePrinter';
import { reportPrinter, type FoundPrinter, type SpoolerStatus } from './print';

/** Windows' own print service is stopped: no USB printer can work until it runs again. */
export const isSpoolerProblem = (msg: string) => /print spooler/i.test(msg);

/** This print's error appears in the red card, so no alert on top of it as well. */
export const shown = <T,>(p: Promise<T>) => p.catch((e) => { throw Object.assign(e instanceof Error ? e : new Error(String(e)), { shown: true }); });

/** Windows PC: says that YorMenu keeps the print service on, and lets the owner stop that. */
export function KeepPrintingOn() {
  const d = window.yormenuDesktop;
  const [st, setSt] = useState<SpoolerStatus | null>(null);
  const { run, busy } = useAction();
  useEffect(() => { if (d?.platform === 'win32') d.spoolerStatus?.().then(setSt).catch(() => {}); }, [d]);
  if (!st || !st.running) return null;
  const change = (mode: 'start' | 'release') => run(async () => setSt(await d!.repairSpooler!(mode)));
  return (
    <div className="card pad row between wrap">
      <div style={{ flex: '1 1 300px' }}><b>Keep Windows printing on: {st.kept ? 'yes' : 'no'}</b>
        <div className="small muted">{st.kept ? 'If the Windows print service stops, it is started again within a minute, even when YorMenu is closed.' : 'If Windows printing switches itself off on this PC, turn this on. Windows asks for permission once.'}</div></div>
      <button className="btn" disabled={busy} onClick={() => change(st.kept ? 'release' : 'start')}>{st.kept ? 'Turn off' : 'Turn on'}</button>
    </div>
  );
}

/** A printing problem that stays on screen, in full, with what to do about it. */
export function PrinterProblem({ message, onFixed }: { message: string; onFixed?: () => void }) {
  const { me } = useSession();
  const { run, busy } = useAction();
  const d = window.yormenuDesktop;
  const spooler = isSpoolerProblem(message);
  const [st, setSt] = useState<SpoolerStatus | null>(null);
  const [tried, setTried] = useState(false);
  useEffect(() => { if (spooler) d?.spoolerStatus?.().then(setSt).catch(() => {}); }, [spooler, d]);
  const saved = getDevicePrinter();
  const throughDriver = canPrintDirect() && saved?.kind === 'system' && saved.method !== 'direct';
  const stillStopped = tried && !!st && !st.running;
  const start = (mode: 'start' | 'clear') => run(async () => {
    const now = await d!.repairSpooler!(mode);
    setSt(now); setTried(true);
    if (!now.running) throw Object.assign(new Error('Windows printing is still off'), { shown: true });
    // A receipt printer whose driver crashes Windows printing: stop using that driver.
    const own = getDevicePrinter();
    if (throughDriver && own) setDevicePrinter({ ...own, method: 'direct' });
    reportPrinter('');
    onFixed?.();
  }, 'Windows printing is on. Do a test print now.');
  const s = me?.support;
  const wa = (s?.supportWhatsapp || s?.supportPhone || '').replace(/\D/g, '');
  const text = `Hi, this is ${me?.user.name} from ${me?.restaurant.name} (${me?.restaurant.code}). Printer problem: ${message}`;
  return (
    <div className="card pad stack printer-problem" role="alert">
      <b>{spooler ? 'Windows printing is switched off on this PC' : 'The printer did not print'}</b>
      <div>{spooler ? 'Your printer may be connected correctly. Windows itself has stopped its print service (the "Print Spooler"), so no app on this PC can see or use a USB printer.' : message}</div>
      {spooler && d?.repairSpooler && (
        <>
          <div className="row wrap">
            <button className="btn primary" disabled={busy} onClick={() => start('start')}>{busy ? 'Working… answer the Windows question' : 'Start Windows printing'}</button>
            {(stillStopped || (st?.crashes ?? 0) > 0) && <button className="btn" disabled={busy} onClick={() => start('clear')}>Delete stuck print jobs and start</button>}
          </div>
          <div className="small muted">Windows will ask "Do you want to allow this app to make changes?". Choose <b>Yes</b> (an administrator password may be needed). YorMenu then also sets Windows to switch printing back on by itself whenever it stops.</div>
          {!!st?.crashes && <div className="callout"><b>It crashed {st.crashes} time{st.crashes === 1 ? '' : 's'} in the last 7 days{st.culprit ? <> because of <code>{st.culprit}</code></> : ''}.</b> {st.culprit && !/^(ntdll|kernelbase|ucrtbase|spoolsv|localspl)/i.test(st.culprit) ? 'That file belongs to a printer driver. Remove that driver in Windows and install the right one for this printer.' : 'Usually an old printer driver or a damaged document does this.'} If the printer has a LAN port, Wi-Fi / LAN avoids the problem completely.</div>}
        </>
      )}
      {spooler && throughDriver && <div className="callout"><b>Did it stop just after a print?</b> Then the printer's Windows driver is crashing it. After starting Windows printing, YorMenu will print directly to the receipt printer instead of through that driver.</div>}
      {spooler && (!d?.repairSpooler || stillStopped) && (
        <ol className="steps small">
          {stillStopped && <li>If it stops again each time, a damaged document or printer driver is crashing it. <b>Delete stuck print jobs and start</b> removes every document waiting to print on this PC. If that does not help, remove the old printer's driver in Windows and install the new one.</li>}
          <li>By hand: press <b>Windows key + R</b>, type <b>services.msc</b>, press Enter. Find <b>Print Spooler</b>, right-click, <b>Start</b>. In its Properties set <b>Startup type: Automatic</b>.</li>
          <li>Does the printer also have a <b>LAN port</b>? Connect it to the router and choose <b>Wi-Fi / LAN</b>. That way does not use Windows printing at all.</li>
          {!d?.repairSpooler && d && <li>Update the YorMenu desktop app (YorMenu menu → Check for updates) to fix this with one button.</li>}
        </ol>
      )}
      <div className="row wrap">
        <Link className="btn sm" to="/help?s=printer"><Icon name="help" size={16} />Printer help</Link>
        {wa && <a className="btn sm" target="_blank" rel="noreferrer" href={`https://wa.me/${wa.length === 10 ? `91${wa}` : wa}?text=${encodeURIComponent(text)}`}><Icon name="whatsapp" size={16} />Send this to support</a>}
      </div>
    </div>
  );
}

/** Desktop app: list every printer answering on this PC's network, with IP and MAC. */
export function FindNetworkPrinters({ port = 9100, disabled, action, onPick }: { port?: number; disabled?: boolean; action: string; onPick: (p: FoundPrinter) => void }) {
  const { run, busy } = useAction();
  const [r, setR] = useState<{ printers: FoundPrinter[]; networks: string[] } | null>(null);
  const search = window.yormenuDesktop?.searchPrinters;
  if (!search) return null;
  return (
    <div className="stack">
      <button className="btn" disabled={busy || disabled} onClick={() => run(async () => { setR(null); setR(await search(port)); })}>
        <Icon name="search" size={16} />{busy ? 'Searching the network… (about 10 seconds)' : 'Find printers on the network'}
      </button>
      {r && r.printers.length === 0 && (
        <div className="callout">
          <b>No printer answered{r.networks.length ? ` on ${r.networks.map((n) => `${n}.x`).join(', ')}` : ''}.</b>
          <ol className="steps small">
            {!r.networks.length && <li>This PC is not connected to a Wi-Fi or LAN network. Connect it first.</li>}
            <li>Connect the printer's LAN cable to the <b>same router</b> as this PC (not straight into the PC) and check the small light at the socket.</li>
            <li>Wait 30 seconds, then print the self-test page (hold FEED while switching on). <b>No IP address on it means the router has not given one yet:</b> try another cable or router port.</li>
            <li>The IP should start like this PC's{r.networks[0] ? ` (${r.networks[0]}.)` : ''}. If not, the printer has an old fixed IP: switch on DHCP with the maker's tool.</li>
            <li>PC on "Guest" Wi-Fi? Guest networks hide other devices. Use the main Wi-Fi.</li>
          </ol>
        </div>
      )}
      {r?.printers.map((p) => (
        <button key={p.host} className="btn block" style={{ justifyContent: 'space-between' }} disabled={disabled} onClick={() => onPick(p)}>
          <span>🖨 {p.host}<span className="small muted"> {p.mac ? `MAC ${p.mac.toUpperCase().replace(/:/g, '-')}` : ''}</span></span><span className="small muted">{action}</span>
        </button>
      ))}
    </div>
  );
}

type Failed = { id: number; target: 'kot' | 'bill'; label: string; error: string; created_at: string };

/** KOTs and bills that never came out of the network printer: print again or remove. */
export function FailedJobs() {
  const { can } = useSession();
  const allowed = can('print.station');
  const [jobs, setJobs] = useState<Failed[]>([]);
  const { run, busy } = useAction();
  const load = useCallback(() => { if (allowed) api.get<Failed[]>('/print-jobs/failed').then(setJobs).catch(() => {}); }, [allowed]);
  useEffect(() => { load(); const t = setInterval(load, 20_000); return () => clearInterval(t); }, [load]);
  useLive(['print:new', 'reconnect'], load);
  if (!jobs.length) return null;
  const act = (id: number, what: 'retry' | 'dismiss') => run(async () => { await api.post(`/print-jobs/${id}/${what}`); load(); }, what === 'retry' ? 'Sent to the printer again' : undefined);
  return (
    <div className="card pad stack">
      <h2>Not printed ({jobs.length})</h2>
      <div className="small muted">These did not come out in the last 12 hours. Fix the printer, then print them again.</div>
      {jobs.map((j) => (
        <div key={j.id} className="row between wrap">
          <div style={{ flex: '1 1 260px' }}><b>{j.label}</b> <span className="small faint">{dateTimeOf(j.created_at)}</span><div className="small muted">{j.error}</div></div>
          <div className="row"><button className="btn sm primary" disabled={busy} onClick={() => act(j.id, 'retry')}>Print again</button><button className="btn sm" disabled={busy} onClick={() => act(j.id, 'dismiss')}>Remove</button></div>
        </div>
      ))}
    </div>
  );
}

/** Sends a test slip through the counter PC and waits for the real answer. */
export async function testNetworkPrinter(target: 'kot' | 'bill'): Promise<void> {
  const { id } = await api.post<{ id: number }>('/printers/test', { target });
  let status = 'queued';
  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const s = await api.get<{ status: string; error: string }>(`/print-jobs/${id}/status`);
    if (s.status === 'done') return;
    if (s.status === 'failed') throw new Error(s.error || 'The printer did not print');
    status = s.status;
  }
  throw new Error(status === 'queued'
    ? 'No counter PC picked up the test. Open the YorMenu desktop app on the counter PC, log in, and check the 🖨 Print station sign at the top. The test prints when it is back.'
    : 'The counter PC is still looking for the printer. Check the printer is on and connected to the same router.');
}

export function TestNetworkPrinters({ kot = true, bill = true }: { kot?: boolean; bill?: boolean }) {
  const { run, busy } = useAction();
  const [problem, setProblem] = useState('');
  const test = (target: 'kot' | 'bill') => run(async () => {
    setProblem('');
    try { await testNetworkPrinter(target); } catch (e: any) { setProblem(e?.message ?? String(e)); throw Object.assign(new Error(), { shown: true }); }
  }, 'The printer took the test slip. Check that it came out.');
  return (
    <>
      <div className="row wrap">
        {kot && <button className="btn" disabled={busy} onClick={() => test('kot')}><Icon name="printer" size={16} />{busy ? 'Waiting for the printer…' : 'Test kitchen printer'}</button>}
        {bill && <button className="btn" disabled={busy} onClick={() => test('bill')}><Icon name="printer" size={16} />Test bill printer</button>}
      </div>
      {problem && <PrinterProblem message={problem} />}
    </>
  );
}
