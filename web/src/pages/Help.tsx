import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { useSession } from '../session';
import { Loading, Modal, useAction, useLoad } from '../ui';
import { dateTimeOf } from '../format';
import { Icon } from '../icons';
import { useT } from '../i18n';
import { Link, useSearchParams } from 'react-router-dom';
import { TestNetworkPrinters } from '../printerUi';

type Section = 'support' | 'printer' | 'kot' | 'whatsapp' | 'apps' | 'roles';

export default function Help() {
  const { me, can } = useSession();
  const t = useT();
  // The section is in the address (/help?s=printer), so other screens can link straight to it.
  const [params, setParams] = useSearchParams();
  const sections: [Section, string][] = [
    ['support', 'Contact support'], ['printer', 'Printer not working'], ['kot', 'Set up a printer'], ['whatsapp', 'WhatsApp bills'], ['apps', 'Phones, APK & desktop'], ['roles', 'Who can do what'],
  ];
  const sec = sections.find(([k]) => k === params.get('s'))?.[0] ?? 'support';
  const setSec = (s: Section) => setParams({ s }, { replace: true });
  return (
    <div className="page" style={{ maxWidth: 1100 }}>
      <div className="page-head"><h1>{t('Help')}</h1></div>
      <div className="side-layout">
        <div className="side-nav">{sections.map(([k, l]) => <button key={k} className={sec === k ? 'on' : ''} onClick={() => setSec(k)}>{l}</button>)}</div>
        <div className="stack lg">
          {sec === 'support' && <Support canRaise={can('support.raise')} />}
          {sec === 'printer' && <PrinterTrouble />}
          {sec === 'kot' && <KotGuide canTest={can('settings.edit')} />}
          {sec === 'whatsapp' && <WhatsAppGuide code={me!.restaurant.settings.countryCode} />}
          {sec === 'apps' && <AppsGuide />}
          {sec === 'roles' && <RolesGuide />}
        </div>
      </div>
    </div>
  );
}

function Support({ canRaise }: { canRaise: boolean }) {
  const { me } = useSession();
  const s = me!.support;
  const wa = s.supportWhatsapp.replace(/\D/g, '');
  return (
    <>
      <div className="card pad stack">
        <h2>{s.companyName} support</h2>
        {s.supportName && <div><b>{s.supportName}</b></div>}
        <div className="muted">{s.supportHours}</div>
        {!s.supportPhone && !s.supportEmail && <div className="muted">Support contact isn't set yet. Ask your platform admin.</div>}
        <div className="row wrap">
          {s.supportPhone && <a className="btn primary lg" href={`tel:${s.supportPhone}`}><Icon name="phone" />Call {s.supportPhone}</a>}
          {wa && <a className="btn ok lg" target="_blank" rel="noreferrer" href={`https://wa.me/${wa.length === 10 ? '91' + wa : wa}?text=${encodeURIComponent(`Hi, this is ${me!.user.name} from ${me!.restaurant.name} (${me!.restaurant.code}).`)}`}><Icon name="whatsapp" />WhatsApp</a>}
          {s.supportEmail && <a className="btn lg" href={`mailto:${s.supportEmail}?subject=${encodeURIComponent(`${me!.restaurant.code}: `)}`}><Icon name="mail" />{s.supportEmail}</a>}
        </div>
        <div className="small faint">Your restaurant code is <b>{me!.restaurant.code}</b>. Tell support this code when you call.</div>
      </div>
      {canRaise ? <Tickets /> : <div className="muted">Ask your owner or manager to raise an issue with YorMenu for you.</div>}
    </>
  );
}

const CATEGORIES: [string, string][] = [
  ['printer', 'Printer / KOT'], ['whatsapp', 'WhatsApp bill'], ['billing', 'Bills & payments'], ['technical', 'App not working'],
  ['account', 'Login / staff accounts'], ['compliance', 'Licences'], ['feature', 'New feature request'], ['other', 'Other'],
];

function Tickets() {
  const { data, error, reload } = useLoad(() => api.get<any[]>('/support/tickets'));
  const [open, setOpen] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  if (!data) return <Loading error={error} />;
  return (
    <div className="card pad stack">
      <div className="row between"><h2>My issues</h2><button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />Report an issue</button></div>
      {data.length ? (
        <table className="list">
          <tbody>{data.map((k) => (
            <tr key={k.id} className="click" onClick={() => setOpen(k.id)}>
              <td><b>#{k.id} {k.subject}</b><div className="small faint">{CATEGORIES.find((c) => c[0] === k.category)?.[1]} · {k.messages} messages{k.last_by === 'platform' && ' · support replied'}</div></td>
              <td><span className={`state-pill ${k.priority}`}>{k.priority}</span></td>
              <td><span className={`state-pill ${k.status}`}>{k.status.replace('_', ' ')}</span></td>
              <td className="small r">{dateTimeOf(k.updated_at)}</td>
            </tr>
          ))}</tbody>
        </table>
      ) : <div className="faint">No issues raised. Problems with the printer, WhatsApp or the app? Report them here and support will reply.</div>}
      {creating && <NewTicket onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); reload(); setOpen(id); }} />}
      {open && <TicketThread id={open} onClose={() => { setOpen(null); reload(); }} />}
    </div>
  );
}

function NewTicket({ onClose, onDone }: { onClose: () => void; onDone: (id: number) => void }) {
  const [f, setF] = useState({ category: 'printer', priority: 'normal', subject: '', message: '' });
  const { run, busy } = useAction();
  return (
    <Modal title="Report an issue" onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || f.subject.length < 3 || f.message.length < 3}
        onClick={() => run(async () => { const r = await api.post('/support/tickets', f); onDone(r.id); }, 'Sent to YorMenu support')}>Send</button>
    </>}>
      <div className="grid2">
        <label>What is it about?<select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <label>How urgent?<select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>
          <option value="low">Low – when you can</option><option value="normal">Normal</option><option value="high">High – affecting service</option><option value="urgent">Urgent – can't take orders</option>
        </select></label>
      </div>
      <label>Short title<input value={f.subject} maxLength={120} onChange={(e) => setF({ ...f, subject: e.target.value })} placeholder="e.g. Kitchen printer not printing KOTs" /></label>
      <label>What happened?<textarea rows={5} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} placeholder="Which screen, what you tapped, what you saw…" /></label>
    </Modal>
  );
}

function TicketThread({ id, onClose }: { id: number; onClose: () => void }) {
  const { me } = useSession();
  const { data, error, reload } = useLoad(() => api.get<any>(`/support/tickets/${id}`), [id]);
  const [body, setBody] = useState('');
  const { run, busy } = useAction();
  return (
    <Modal wide title={data ? `#${data.id} ${data.subject}` : 'Issue'} onClose={onClose} footer={data && data.status !== 'closed' ? <>
      <button className="btn" onClick={() => run(async () => { await api.post(`/support/tickets/${id}/close`); onClose(); }, 'Closed')}>Mark solved & close</button>
      <button className="btn primary" disabled={busy || !body.trim()} onClick={() => run(async () => { await api.post(`/support/tickets/${id}/messages`, { body }); setBody(''); reload(); })}>Send</button>
    </> : undefined}>
      {!data ? <Loading error={error} /> : (
        <>
          <div className="row"><span className={`state-pill ${data.status}`}>{data.status.replace('_', ' ')}</span><span className={`state-pill ${data.priority}`}>{data.priority}</span></div>
          <div className="chat">{data.messages.map((m: any) => (
            <div key={m.id} className={`msg ${m.author_kind === 'staff' ? 'mine' : ''}`}><span className="who">{m.author_name} · {dateTimeOf(m.created_at)}</span>{m.body}</div>
          ))}</div>
          {data.status !== 'closed' && <textarea rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder={`Reply as ${me?.user.name}`} />}
        </>
      )}
    </Modal>
  );
}

/** `id` opens that answer directly: /help?s=printer&q=driver */
const TROUBLE: { id?: string; q: string; a: ReactNode }[] = [
  { id: 'driver', q: 'Windows printing keeps stopping, or slips are “sent” but nothing prints', a: (
    <div className="stack">
      <div>Usually the printer's Windows <b>driver</b> is crashing Windows printing. The printer itself may be fine.</div>
      <h3 style={{ margin: 0 }}>Do this first (2 minutes)</h3>
      <ol className="steps">
        <li>On the counter PC, update the YorMenu desktop app: <b>YorMenu menu → Check for updates</b>. Install it and open YorMenu again.</li>
        <li>Open <Link to="/printer">Printer</Link>. In the red box tap <b>Delete stuck print jobs and start</b>, then <b>Yes</b>. This deletes every document waiting to print on this PC. (Only see <b>Start Windows printing</b>? Tap that.)</li>
        <li>Set <b>How to print</b> to <b>Direct to the receipt printer</b>.</li>
        <li>Tick <b>Print bills here</b> and <b>Print KOTs here</b>, if this printer should print them.</li>
        <li>Tap <b>Test print</b>. Then print one bill and one KOT.</li>
        <li>Check that <b>Keep Windows printing on</b> says <b>yes</b>. If not, tap <b>Turn on</b>.</li>
        <li>Wait 5 minutes and print again. If it prints, you are done.</li>
      </ol>
      <h3 style={{ margin: 0 }}>Still stopping? Replace the driver (10 minutes)</h3>
      <div className="small muted">Do this outside busy hours. You may need the PC's administrator password. If other billing software uses this printer, ask support first.</div>
      <ol className="steps">
        <li>Press <b>Windows key + R</b>, type <code>control printers</code>, press Enter. Right-click your receipt printer → <b>Printer properties</b> → <b>Ports</b>. Write down the ticked port, for example <b>USB001</b>.</li>
        <li>Close that window. Right-click the printer → <b>Remove device</b>. Also remove old receipt printers you no longer use.</li>
        <li>Press <b>Windows key + R</b>, type <code>printui /s /t2</code>, press Enter. Select the receipt printer's driver (often called “80mm” or “POS”), tap <b>Remove</b>, choose <b>Remove driver and driver package</b>. If Windows says it is in use, restart the PC and do this step again.</li>
        <li>Open Windows <b>Settings → Printers &amp; scanners → Add device → Add manually</b>. Choose <b>Add a local printer</b>, pick the port you wrote down, then <b>Generic → Generic / Text Only</b>.</li>
        <li>In YorMenu open <Link to="/printer">Printer</Link>, tap <b>Find printers on this PC</b> and pick the new printer. Keep <b>Direct to the receipt printer</b>. A test slip should print.</li>
      </ol>
      <div className="callout">Do not install the driver from the printer's CD or website again: it can bring the same problem back. If the printer has a <b>LAN port</b>, connecting it to the router and choosing <b>Wi-Fi / LAN</b> avoids Windows printing completely.</div>
    </div>) },
  { q: '“Windows printing is switched off” / Print Spooler is stopped', a: (
    <ol className="steps">
      <li>Your printer may be fine. Windows stopped its own print service, so no app on the PC can use a USB printer.</li>
      <li>Open <Link to="/printer">Printer</Link> on that PC and tap <b>Start Windows printing</b>, then <b>Yes</b>. From then on Windows switches printing back on by itself within a minute.</li>
      <li>By hand: <b>Windows key + R</b> → <b>services.msc</b> → <b>Print Spooler</b> → right-click → <b>Start</b>. In Properties set Startup type to <b>Automatic</b>.</li>
      <li>Does it stop <b>just after a print</b>? The printer's Windows driver is crashing it. In <Link to="/printer">Printer</Link> set <b>How to print</b> to <b>Direct to the receipt printer</b>.</li>
      <li>If it stops again and again, a damaged print job or an old printer driver is crashing it. Follow <Link to="/help?s=printer&q=driver">Windows printing keeps stopping</Link>.</li>
      <li>Best cure if the printer has a LAN port: connect it to the router and use <b>Wi-Fi / LAN</b>. That does not need Windows printing or a driver.</li>
    </ol>) },
  { q: 'The self-test page shows a MAC address but no IP address', a: (
    <ol className="steps">
      <li>“DHCP: Enable” with no IP means <b>the router has not given the printer an address yet</b>. The MAC alone cannot carry a print job: the printer must first be on the network.</li>
      <li>Connect the LAN cable from the printer to the <b>router</b> (not straight to the PC). A light should come on at the socket.</li>
      <li>Wait 30 seconds, then print the self-test page again, or tap <b>Find printers on the network</b> in <Link to="/printer">Printer → Wi-Fi / LAN</Link>.</li>
      <li>Now you can save it by MAC address. YorMenu looks up the IP by itself, also after it changes.</li>
      <li>Using only the USB cable? Then you need neither IP nor MAC: choose <b>USB (installed on this PC)</b>.</li>
    </ol>) },
  { q: 'It worked yesterday, today the network printer does not answer', a: (
    <ol className="steps">
      <li>Usually the router gave the printer a new IP address. Open <Link to="/printer">Printer</Link> and tap <b>Find printers on the network</b>.</li>
      <li>Save it with its <b>MAC address</b>, so this does not happen again.</li>
      <li>Check that the PC is on the main Wi-Fi, not “Guest”, and on the same router as the printer.</li>
    </ol>) },
  { q: 'I changed the printer', a: (
    <ol className="steps">
      <li><b>USB:</b> install the new printer's driver, check it shows in Windows → Printers &amp; scanners, then <Link to="/printer">Printer</Link> → <b>Find printers on this PC</b> and pick it.</li>
      <li><b>LAN / Wi-Fi:</b> the new printer has a new MAC and IP. Find it again in <Link to="/printer">Printer</Link>, and the owner updates it in Settings → Network thermal printers.</li>
    </ol>) },
  { q: 'A KOT or bill did not come out', a: (
    <ol className="steps">
      <li>Check paper (shiny side towards the print head), the cover, and the error light.</li>
      <li>Look at the 🖨 sign at the top of the counter PC. Red means a problem: tap it to see why.</li>
      <li>Open <Link to="/printer">Printer</Link>. Network KOTs and bills that failed are under <b>Not printed</b>: tap <b>Print again</b>.</li>
      <li>No 🖨 sign? The YorMenu <b>desktop app</b> must be open and logged in on the counter PC. A browser does not print KOTs by itself.</li>
    </ol>) },
  { q: 'It prints strange characters, half the width, or a blank slip', a: (
    <ul className="steps">
      <li>Half width or cut off: choose the right <b>paper width</b> (80 mm or 58 mm).</li>
      <li>Blank slip: turn the paper roll around.</li>
      <li>Strange characters: the printer is not in ESC/POS mode. Switch it with the maker's tool.</li>
    </ul>) },
];

function PrinterTrouble() {
  const [params] = useSearchParams();
  return (
    <div className="card pad stack">
      <h2>Printer not working</h2>
      <div className="row wrap"><Link className="btn primary" to="/printer"><Icon name="printer" />Open Printer screen</Link></div>
      {TROUBLE.map((x) => <details key={x.q} className="trouble" open={!!x.id && x.id === params.get('q')}><summary><b>{x.q}</b></summary>{x.a}</details>)}
      <div className="callout">Still stuck? Tap <b>Contact support</b> on this page. Send a photo of the printer's self-test page: it shows the model, MAC and IP address.</div>
    </div>
  );
}

function KotGuide({ canTest }: { canTest: boolean }) {
  return (
    <>
      <div className="card pad stack">
        <h2>Option A · Wi-Fi / LAN thermal printer (best)</h2>
        <div className="muted">Every KOT prints in the kitchen by itself, even if no tablet is open. Works with most 80 mm / 58 mm ESC/POS printers (Epson TM-T82, TVS RP 3160, Everycom, Rugtek…) that have a LAN or Wi-Fi port.</div>
        <ol className="steps">
          <li>Connect the printer to your restaurant router with a LAN cable (or set up its Wi-Fi using the maker's tool).</li>
          <li>Switch the printer off, hold the FEED button, switch it on. It prints a self-test page with its <b>MAC address</b> (e.g. 00-1A-2B-3C-4D-5E) and usually its <b>IP address</b> (e.g. 192.168.1.87).</li>
          <li>Open <b>Settings → Network thermal printers</b>, and in the desktop app tap <b>Find printers on the network</b> and pick it, or type its MAC and/or IP address. Port <b>9100</b>, choose paper width, Save.</li>
          <li>Fill in the <b>MAC address</b>: if the router gives the printer a new IP, the counter PC finds it again by itself. Without the MAC, ask your Wi-Fi installer to reserve the IP in the router (“DHCP reservation”).</li>
          <li>Tap <b>Test kitchen printer</b>. A test slip should come out; if not, the reason is shown.</li>
          <li>Do the same for the bill printer at the counter if it's also a network printer.</li>
        </ol>
        {canTest && <TestNetworkPrinters />}
        <div className="callout">The counter PC running the YorMenu desktop app (logged in, showing 🖨 Print station) sends the KOTs to the printer, so the PC and the printer must be on the same router. If the PC is off, KOTs wait and print as soon as it is back. If the printer is off, they are listed under <Link to="/printer">Printer → Not printed</Link>, where you can print them again.</div>
      </div>
      <div className="card pad stack">
        <h2>Option B · USB printer on the counter PC or a kitchen tablet</h2>
        <ol className="steps">
          <li>Install the printer driver from the maker (Windows) and print a test page from Windows so you know it works.</li>
          <li>Set it as the <b>default printer</b>, with paper size 80 mm (or 58 mm) and no margins.</li>
          <li>In the YorMenu desktop app open <b>Printer</b> (or the YorMenu menu → Printer for this device), choose <b>USB (installed on this PC)</b>, tap <b>Find printers on this PC</b> and pick it. A test slip prints. If you ever change the printer, pick the new one here again.</li>
          <li>On that computer open the <b>Kitchen</b> screen and tick <b>Auto-print KOTs</b>. Keep that screen open.</li>
          <li>In the YorMenu desktop app printing goes straight to that printer without a pop-up. In Chrome, start it with <code>--kiosk-printing</code> for the same.</li>
        </ol>
      </div>
      <div className="card pad stack">
        <h2>Option C · Bluetooth printer with an Android tablet</h2>
        <ol className="steps">
          <li>Switch on the printer. In older versions of the app, also pair it in Android Bluetooth settings first.</li>
          <li>In the YorMenu Android app open <Link to="/printer">Printer</Link>, choose <b>Bluetooth</b>, tap <b>Find my printer</b> (or <b>Find paired printers</b>) and pick it. A test slip prints.</li>
          <li>Tick <b>Print KOTs here</b>, then open Kitchen and tick <b>Auto-print KOTs</b>.</li>
        </ol>
      </div>
    </>
  );
}

function WhatsAppGuide({ code }: { code: string }) {
  return (
    <>
      <div className="card pad stack">
        <h2>Send the bill on WhatsApp (free)</h2>
        <ol className="steps">
          <li>Install WhatsApp (or WhatsApp Business, recommended) on the billing phone / counter PC and log in with the restaurant's number.</li>
          <li>When taking a parcel, delivery or dine-in order, type the customer's 10-digit mobile number. (Country code +{code} is added automatically; change it in Settings.)</li>
          <li>After closing the table, open the bill and tap <b>WhatsApp</b>. If the number is missing, type it in.</li>
          <li>WhatsApp opens with the full bill already written. Tap <b>Send</b>.</li>
        </ol>
        <div className="callout">The message goes from your restaurant's own WhatsApp, so customers see your name. Nothing is sent without the cashier tapping Send.</div>
      </div>
      <div className="card pad stack">
        <h2>Daily report to the owner on WhatsApp</h2>
        <ol className="steps">
          <li>Reports → Automatic reports → enter the owner's WhatsApp number → Save.</li>
          <li>Reports → pick Today / Week / Month → <b>WhatsApp summary</b>. WhatsApp opens with the sales summary addressed to the owner.</li>
          <li>For fully automatic messages without tapping Send you need a paid WhatsApp Business API account (e.g. through Meta, Gupshup or Interakt). Raise a support issue when you want it.</li>
        </ol>
      </div>
    </>
  );
}

function AppsGuide() {
  const origin = window.location.origin;
  return (
    <>
      <div className="card pad stack">
        <h2>1 · Counter PC (desktop app)</h2>
        <ol className="steps">
          <li>Install <b>YorMenu Desktop</b> on the billing computer (Windows or Mac). It shows the same live data as the phones and prints the KOTs and bills. It needs the internet.</li>
          <li>Keep it running during business hours. Turn off sleep mode in the power settings.</li>
          <li>Log in with the restaurant code, and set the printer under <Link to="/printer">Printer</Link>.</li>
          <li>The owner can download an Excel backup in <b>Settings</b>. Do it every week and copy it to Google Drive or a pen drive.</li>
        </ol>
      </div>
      <div className="card pad stack">
        <h2>2 · Waiter / kitchen phones</h2>
        <ol className="steps">
          <li>Any internet works: restaurant Wi-Fi or mobile data. Only a phone that prints to a Wi-Fi printer itself must be on the same Wi-Fi.</li>
          <li><b>Android app:</b> download <code>YorMenu-Android.apk</code> from the YorMenu website, install and open it.</li>
          <li><b>Any phone without the APK:</b> open Chrome / Safari, go to <code>{origin}</code>, then menu → <b>Add to Home screen</b>. It then opens like an app.</li>
          <li>Log in with restaurant code, username and password from your manager.</li>
        </ol>
      </div>
      <div className="card pad stack">
        <h2>Privacy & safety</h2>
        <ul className="steps">
          <li>Everyone has their own login. Never share passwords; a manager can reset them in Staff.</li>
          <li>5 wrong passwords lock the login for 15 minutes.</li>
          <li>Disabling a staff member logs them out on every phone at once.</li>
          <li>The owner can set auto-logout for idle phones in Settings.</li>
          <li>Customer phone numbers can be hidden from any role in Permissions.</li>
          <li>Every cancel, void, discount, price change, permission change and report download is in Activity.</li>
          <li>YorMenu platform admins can never see your orders, bills or customers.</li>
        </ul>
      </div>
    </>
  );
}

function RolesGuide() {
  const rows: [string, string][] = [
    ['Platform admin (YorMenu)', 'Creates the restaurant, gives the owner login, verifies licences, answers support issues. Cannot see orders, bills or customers.'],
    ['Owner', 'Everything. Sets the permission matrix for trustee, manager and staff. Gets automatic reports.'],
    ['Trustee / co-founder', 'Like the owner, but cannot change the owner.'],
    ['Manager', 'Runs the floor: staff accounts, menu, tables, reports. Sets permissions for billing, servers, kitchen and cleaning (only things the manager can do too).'],
    ['Billing counter', 'Bills, payments, WhatsApp bills, guest requests, sees the kitchen.'],
    ['Server', 'Tables, orders, KOTs, serving, guest QR orders, cleaning requests.'],
    ['Kitchen', 'KOT screen, cooking/ready, mark dishes sold out.'],
    ['Cleaning crew', 'Cleaning list.'],
  ];
  return (
    <div className="card pad stack">
      <h2>Chain of control</h2>
      <table className="list"><tbody>{rows.map(([r, d]) => <tr key={r}><td style={{ width: 200 }}><b>{r}</b></td><td>{d}</td></tr>)}</tbody></table>
      <div className="small muted">The owner can change these in <b>Permissions</b>. Safety limits can't be switched off (for example, the cleaning crew can never void a bill).</div>
    </div>
  );
}
