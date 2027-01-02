import { useEffect, useState } from 'react';
import { useAction, useToast } from '../ui';
import { useSession } from '../session';
import { FailedJobs, FindNetworkPrinters, KeepPrintingOn, PrinterProblem, shown } from '../printerUi';
import { isLocalIp, normaliseMac } from '../core/printers';
import { onPrinterReport, reportPrinter } from '../print';
import { Link } from 'react-router-dom';
import { Icon } from '../icons';
import {
  canPrintDirect, DevicePrinter, getDevicePrinter, listBluetooth, listSystemPrinters, listUsb, printBillOn, setDevicePrinter, supportedKinds, systemPrinterProblem, testTicket,
  canScanBluetooth, pairBluetooth, scanBluetooth,
} from '../devicePrinter';
import type { SystemPrinter } from '../print';

const KIND_LABEL = { bluetooth: 'Bluetooth', usb: 'USB cable', network: 'Wi-Fi / LAN', system: 'USB (installed on this PC)' } as const;

/** Connect a thermal printer to this phone, tablet or PC. */
export default function PrinterSetup() {
  const toast = useToast();
  const { can, me } = useSession();
  const kinds = supportedKinds();
  const [saved, setSaved] = useState<DevicePrinter | null>(getDevicePrinter());
  const [kind, setKind] = useState<DevicePrinter['kind']>(saved?.kind ?? kinds[0] ?? 'bluetooth');
  const [found, setFound] = useState<{ name: string; address?: string; paired?: boolean; vendorId?: number; productId?: number }[] | null>(null);
  const [pcPrinters, setPcPrinters] = useState<{ printers: SystemPrinter[]; help: string } | null>(null);
  const [host, setHost] = useState(saved?.host ?? '');
  const [mac, setMac] = useState(saved?.mac ?? '');
  const [port, setPort] = useState(String(saved?.port ?? 9100));
  const [width, setWidth] = useState<DevicePrinter['width']>(saved?.width ?? (kinds[0] === 'system' ? '80' : '58'));
  const [bills, setBills] = useState(saved?.bills ?? true);
  const [kots, setKots] = useState(saved?.kots ?? (kinds[0] === 'system' && !me?.restaurant.settings.hasKotPrinter));
  const [method, setMethod] = useState<'direct' | 'driver'>(saved?.kind === 'system' ? saved.method ?? 'driver' : 'direct');
  const { run, busy } = useAction();
  const [problem, setProblem] = useState('');
  useEffect(() => onPrinterReport(setProblem), []);
  const canMac = !!window.yormenuDesktop?.searchPrinters;
  const cleanMac = normaliseMac(mac);
  const st = me?.restaurant.settings;
  /** Paper width and "print here" ticks of the printer already connected are kept straight away. */
  const option = (patch: Partial<Pick<DevicePrinter, 'width' | 'bills' | 'kots' | 'method'>>) => {
    if (patch.method) setMethod(patch.method);
    if (patch.width) setWidth(patch.width);
    if (patch.bills !== undefined) setBills(patch.bills);
    if (patch.kots !== undefined) setKots(patch.kots);
    if (saved) { const next = { ...saved, ...patch }; setDevicePrinter(next); setSaved(next); }
  };

  const save = (p: Omit<DevicePrinter, 'width' | 'bills' | 'kots'>) => run(async () => {
    const full: DevicePrinter = { ...p, width, bills, kots };
    await shown(printBillOn(full, testTicket(full), true));
    setDevicePrinter(full);
    setSaved(getDevicePrinter());
    setFound(null);
    setPcPrinters(null);
  }, 'Printer connected. A test slip was printed.');

  const scan = () => { setFound(null); void run(async () => setFound(await scanBluetooth())); };
  /** A printer seen nearby is paired first; then the test slip shows that it works. */
  const pickBluetooth = async (d: { name: string; address?: string; paired?: boolean }) => {
    if (d.paired === false && !(await run(async () => { await pairBluetooth(d.address!); return true; }))) return;
    await save({ kind: 'bluetooth', name: d.name, address: d.address });
  };

  const search = () => run(async () => {
    if (kind === 'system') {
      const r = await listSystemPrinters();
      setPcPrinters(r);
      if (saved?.kind === 'system' || !r.printers.length) reportPrinter(systemPrinterProblem(saved, r));
      return;
    }
    setFound(kind === 'bluetooth' ? await listBluetooth() : await listUsb());
  });

  if (!kinds.length) {
    return (
      <div className="page" style={{ maxWidth: 720 }}>
        <div className="page-head"><h1>Printer</h1></div>
        <div className="card pad stack">
          <b>Install the YorMenu app to print from this device</b>
          <div className="muted">Browsers can't reach Bluetooth or USB receipt printers. In the YorMenu Android app (phones and tablets) you can print over Bluetooth, USB cable or Wi-Fi. On a PC, use the YorMenu desktop app.</div>
          <div className="muted">In a browser, the Print button opens the normal print window instead.</div>
        </div>
      </div>
    );
  }

  return (
    <div className="page" style={{ maxWidth: 720 }}>
      <div className="page-head"><h1>Printer for this device</h1><Link className="btn" to="/help?s=printer"><Icon name="help" size={16} />Printer help</Link></div>
      <div className="stack lg">
        {problem && <PrinterProblem message={problem} onFixed={() => { const now = getDevicePrinter(); setSaved(now); if (now?.method) setMethod(now.method); if (kinds.includes('system')) { setKind('system'); listSystemPrinters().then(setPcPrinters).catch(() => {}); } }} />}
        <FailedJobs />
        {!problem && saved?.kind === 'system' && <KeepPrintingOn />}
        {saved && (
          <div className="card pad row between wrap">
            <div><b>🖨 {saved.name}</b><div className="small muted">{KIND_LABEL[saved.kind]}{saved.mac ? ` · MAC ${saved.mac.toUpperCase().replace(/:/g, '-')}` : ''} · {saved.width} mm paper · prints {[saved.bills && 'bills', saved.kots && 'KOTs'].filter(Boolean).join(' & ') || 'nothing'}</div></div>
            <div className="row">
              <button className="btn" disabled={busy} onClick={() => run(() => shown(printBillOn(saved, testTicket(saved), true)), 'Test slip printed')}>Test print</button>
              <button className="btn danger" onClick={() => { setDevicePrinter(null); setSaved(null); reportPrinter(''); toast('Printer removed from this device', 'info'); }}>Remove</button>
            </div>
          </div>
        )}

        <div className="card pad stack">
          <h2>{saved ? 'Change printer' : 'Connect a printer'}</h2>
          <div className="segmented" style={{ alignSelf: 'start' }}>
            {kinds.map((k) => <button key={k} className={kind === k ? 'on' : ''} onClick={() => { setKind(k); setFound(null); setPcPrinters(null); }}>{KIND_LABEL[k]}</button>)}
          </div>
          <div className="grid2">
            <label>Paper width
              <select value={width} onChange={(e) => option({ width: e.target.value as DevicePrinter['width'] })}>
                <option value="58">58 mm (2 inch, most portable printers)</option>
                <option value="80">80 mm (3 inch)</option>
              </select>
            </label>
            <div className="stack" style={{ gap: 4 }}>
              <label className="check"><input type="checkbox" checked={bills} onChange={(e) => option({ bills: e.target.checked })} />Print bills here</label>
              <label className="check"><input type="checkbox" checked={kots} onChange={(e) => option({ kots: e.target.checked })} />Print KOTs here</label>
            </div>
          </div>

          {kind === 'bluetooth' && canScanBluetooth() && (
            <>
              <div className="muted">Switch the printer on and keep it close. If the phone asks for a PIN, it is usually 0000 or 1234.</div>
              <button className="btn primary lg" disabled={busy} onClick={scan}><Icon name="bluetooth" size={18} />{busy && !found ? 'Looking nearby… about 12 seconds' : 'Find my printer'}</button>
            </>
          )}
          {kind === 'bluetooth' && !canScanBluetooth() && (
            <>
              <ol className="steps small">
                <li>Switch on the printer.</li>
                <li>Pair it in the phone's <b>Settings → Bluetooth</b> (PIN is usually 0000 or 1234).</li>
                <li>Come back here and tap <b>Find paired printers</b>.</li>
              </ol>
              <button className="btn primary" disabled={busy} onClick={search}><Icon name="printer" size={16} />Find paired printers</button>
            </>
          )}
          {kind === 'usb' && (
            <>
              <div className="small muted">Connect the printer with a USB cable (an OTG adapter on phones), switch it on, then search.</div>
              <button className="btn primary" disabled={busy} onClick={search}><Icon name="printer" size={16} />Find USB printers</button>
            </>
          )}
          {kind === 'system' && (
            <>
              <ol className="steps small">
                <li>Connect the printer to this PC with its USB cable and switch it on.</li>
                <li>Check it shows in Windows <b>Settings → Printers &amp; scanners</b> (on a Mac, <b>System Settings → Printers &amp; Scanners</b>). Install the driver from the printer's box or website if it doesn't.</li>
                <li>Come back here, tap <b>Find printers on this PC</b> and pick it. Changed the printer? Do this again.</li>
              </ol>
              {canPrintDirect() && (
                <label>How to print
                  <select value={method} onChange={(e) => option({ method: e.target.value as 'direct' | 'driver' })}>
                    <option value="direct">Direct to the receipt printer (recommended)</option>
                    <option value="driver">Through the Windows driver (A4 and other printers)</option>
                  </select>
                </label>
              )}
              <button className="btn primary" disabled={busy} onClick={search}><Icon name="printer" size={16} />Find printers on this PC</button>
              {pcPrinters && (pcPrinters.printers.length === 0
                ? <div className="empty">This PC's printer list is empty. See the message at the top of this screen.</div>
                : (
                  <div className="stack">
                    {pcPrinters.printers.map((p) => (
                      <button key={p.name} className="btn block" style={{ justifyContent: 'space-between' }} disabled={busy}
                        onClick={() => save({ kind: 'system', name: p.displayName, deviceName: p.name, method: canPrintDirect() ? (p.virtual ? 'driver' : method) : undefined })}>
                        <span>🖨 {p.displayName}{p.virtual ? ' (not a receipt printer)' : ''}</span><span className="small muted">Connect &amp; test</span>
                      </button>
                    ))}
                  </div>
                ))}
            </>
          )}
          {kind === 'network' && (
            <>
              <ol className="steps small">
                <li>Connect the printer to the <b>same router</b> as this device, with a LAN cable or its Wi-Fi. No driver is needed.</li>
                <li>{canMac ? <>Tap <b>Find printers on the network</b> and pick yours, or type its details from the self-test page (hold FEED while switching the printer on).</> : <>Print the self-test page (hold FEED while switching the printer on) and type its IP address here.</>}</li>
              </ol>
              <FindNetworkPrinters port={Number(port) || 9100} disabled={busy} action="Connect &amp; test"
                onPick={(p) => { setHost(p.host); setMac(p.mac); save({ kind: 'network', name: `Network printer ${p.host}`, host: p.host, port: p.port, mac: p.mac || undefined }); }} />
              <div className="grid2">
                <label>IP address{canMac ? ' (leave empty if you only have the MAC)' : ''}<input value={host} onChange={(e) => setHost(e.target.value.trim())} placeholder="192.168.1.50" inputMode="decimal" /></label>
                <label>Port<input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} inputMode="numeric" /></label>
              </div>
              {canMac && <label>MAC address<input value={mac} onChange={(e) => setMac(e.target.value.trim())} placeholder="00-1A-2B-3C-4D-5E" autoCapitalize="characters" /></label>}
              {canMac
                ? <div className="small muted">With the MAC address, YorMenu finds the printer again by itself when the router changes its IP.</div>
                : <div className="small muted">{window.yormenuDesktop ? 'To connect by MAC address or search the network, update the YorMenu desktop app (YorMenu menu → Check for updates).' : 'Android does not let apps look up MAC addresses. To use one, set the printer up in the desktop app on the counter PC. Otherwise reserve a fixed IP for the printer in the router.'}</div>}
              {host && !isLocalIp(host) && <div className="err">An IP address looks like 192.168.1.50.</div>}
              {mac && !cleanMac && <div className="err">A MAC address looks like 00-1A-2B-3C-4D-5E.</div>}
              <button className="btn primary" disabled={busy || (!host && !cleanMac) || (!!host && !isLocalIp(host)) || (!!mac && !cleanMac)}
                onClick={() => save({ kind: 'network', name: `Network printer ${host || cleanMac.toUpperCase().replace(/:/g, '-')}`, host, port: Number(port) || 9100, mac: cleanMac || undefined })}>{busy ? 'Connecting…' : 'Connect & test print'}</button>
              {can('settings.edit') && <div className="small muted">This printer is for this device only. To print KOTs and bills from every phone through the counter PC, set it in <Link to="/admin/settings">Settings → Network thermal printers</Link>{st?.hasKotPrinter || st?.hasBillPrinter ? ' (already set up)' : ''}.</div>}
            </>
          )}

          {found && (
            found.length === 0
              ? <div className="empty">{kind === 'bluetooth' ? canScanBluetooth() ? 'No printer found nearby. Switch it off and on, and try again. Still nothing? Pair it in the phone’s Bluetooth settings; it then shows here.' : 'No paired printers. Pair it in Bluetooth settings first.' : 'No USB printer found. Check the cable and that the printer is on.'}</div>
              : (
                <div className="stack">
                  {found.map((d) => (
                    <button key={d.address ?? `${d.vendorId}:${d.productId}`} className="btn block" style={{ justifyContent: 'space-between' }} disabled={busy}
                      onClick={() => (kind === 'bluetooth' ? pickBluetooth(d) : save({ kind: 'usb', name: d.name, vendorId: d.vendorId, productId: d.productId }))}>
                      <span>🖨 {d.name}</span><span className="small muted">{d.paired === false ? 'Pair & test' : 'Connect & test'}</span>
                    </button>
                  ))}
                </div>
              )
          )}
        </div>
        {supportedKinds().length === 1 && window.yormenuDesktop && (
          <div className="small muted">To pick a USB printer installed on this PC, update the YorMenu desktop app (YorMenu menu → Check for updates).</div>
        )}
        <div className="small muted">Works with ESC/POS thermal printers (almost all receipt printers). The printer is saved on this device only. Each phone or tablet can have its own.</div>
      </div>
    </div>
  );
}
