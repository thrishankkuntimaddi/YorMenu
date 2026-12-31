import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from './api';
import { useLive } from './live';
import { useSession } from './session';
import { checkDevicePrinter, getDevicePrinter } from './devicePrinter';
import { onPrinterReport, printRawOnDesktop } from './print';

const KEY = 'yormenu.printStation';
export function stationEnabled() { try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; } }
export function setStationEnabled(on: boolean) { try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* ignore */ } }

/**
 * Runs inside the YorMenu desktop app on the counter PC: picks up KOT/bill print jobs
 * from the cloud and sends them to the LAN thermal printers. Its chip at the top also shows
 * the health of this device's own printer; tap it to open the Printer screen.
 */
export default function PrintStation() {
  const { can, me } = useSession();
  const d = window.yormenuDesktop;
  const active = !!d?.printRaw && can('print.station') && stationEnabled();
  const busy = useRef(false);
  const again = useRef(false);
  /** Last problem of each printer (IP / MAC), so one printer working does not hide that the other is failing. */
  const [failing, setFailing] = useState<Record<string, string>>({});
  const [printed, setPrinted] = useState(0);
  const [own, setOwn] = useState('');

  const work = useCallback(async () => {
    if (!active) return;
    // A new job while printing: look again as soon as this round ends, instead of waiting 30 s.
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    try {
      do {
      again.current = false;
      const jobs = await api.get<any[]>('/print-jobs');
      for (const j of jobs) {
        const { job } = await api.post<{ job: any }>(`/print-jobs/${j.id}/claim`);
        if (!job) continue;
        const printer = job.target;
        try {
          await printRawOnDesktop(job, job.data);
          await api.post(`/print-jobs/${job.id}/done`, { ok: true });
          setPrinted((n) => n + 1);
          setFailing(({ [printer]: _, ...rest }) => rest);
        } catch (e: any) {
          const error = String(e?.message ?? e).slice(0, 300);
          await api.post(`/print-jobs/${job.id}/done`, { ok: false, error }).catch(() => {});
          setFailing((f) => ({ ...f, [printer]: `${job.label}: ${error}` }));
        }
      }
      } while (again.current);
    } catch { /* offline: next signal or tick retries */ } finally { busy.current = false; }
  }, [active]);

  useLive(['print:new', 'reconnect'], work);
  useEffect(() => {
    if (!active) return;
    work();
    const t = setInterval(work, 30_000);
    return () => clearInterval(t);
  }, [active, work]);

  // This device's own printer: every print reports how it went, and a PC printer is checked before the rush, not during it.
  useEffect(() => onPrinterReport(setOwn), []);
  useEffect(() => {
    if (!d?.listPrinters) return;
    checkDevicePrinter();
    const t = setInterval(checkDevicePrinter, 120_000);
    return () => clearInterval(t);
  }, [d]);

  const error = own || Object.values(failing)[0] || '';
  if (!active && !own) return null;
  const s = me?.restaurant.settings;
  const none = !getDevicePrinter() && !s?.hasKotPrinter && !s?.hasBillPrinter;
  return (
    <Link to="/printer" className={`pill station-chip ${error ? 'void' : none ? 'unpaid' : 'served'}`}
      title={error || (none ? 'No printer is set up yet. Tap to choose one.' : `This PC prints KOTs and bills (${printed} printed)`)}>
      🖨 {error ? 'Printer problem' : none ? 'Set up printer' : 'Print station'}
    </Link>
  );
}
