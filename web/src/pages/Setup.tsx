import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useCatalog } from '../catalog';
import { getDevicePrinter } from '../devicePrinter';
import { toPaise } from '../format';
import { Icon } from '../icons';
import { homeFor } from '../Layout';
import { parseCsv, parseMenuRows, parseMenuText, type DraftCategory } from '../core/menuText';
import { MENU_TEMPLATES } from '../core/menuTemplates';
import { newTempPassword } from '../passwords';
import { useSession } from '../session';
import { Loading, useAction, useLoad, VegMark } from '../ui';

type Step = 'menu' | 'tables' | 'printer' | 'staff';

/** Everything a new shop needs, in the order it is needed. Each step can be skipped and come back to. */
export default function Setup() {
  const { me, can } = useSession();
  const { catalog, reload } = useCatalog();
  const nav = useNavigate();
  const counter = me!.restaurant.settings.businessMode === 'counter';
  const { data: staff, reload: reloadStaff } = useLoad(async () => (can('staff.view') ? api.get<{ id: number }[]>('/staff') : []));
  const [step, setStep] = useState<Step>('menu');
  if (!catalog) return <Loading />;
  const steps: { key: Step; label: string; done: boolean }[] = [
    { key: 'menu', label: 'Menu', done: catalog.items.length > 0 },
    ...(!counter && can('tables.edit') ? [{ key: 'tables' as const, label: 'Tables', done: catalog.tables.length > 0 }] : []),
    { key: 'printer', label: 'Printer', done: !!getDevicePrinter() || !!me!.restaurant.settings.hasBillPrinter },
    ...(can('staff.edit') ? [{ key: 'staff' as const, label: 'Staff', done: (staff?.length ?? 0) > 1 }] : []),
  ];
  const i = steps.findIndex((s) => s.key === step);
  const next = () => (steps[i + 1] ? setStep(steps[i + 1].key) : nav(homeFor(me!.user.role, me!.restaurant.settings.businessMode)));
  return (
    <div className="page" style={{ maxWidth: 940 }}>
      <div className="page-head"><h1>Smart Setup</h1><button className="btn" onClick={next}>{steps[i + 1] ? `Next: ${steps[i + 1].label}` : 'Finish'}</button></div>
      <div className="setup-steps" role="tablist">
        {steps.map((s, n) => <button key={s.key} role="tab" aria-selected={s.key === step} className={s.key === step ? 'on' : ''} onClick={() => setStep(s.key)}>{s.done ? <span className="tick">✓</span> : <span className="faint">{n + 1}</span>}{s.label}</button>)}
      </div>
      {step === 'menu' && <MenuStep have={catalog.items.length} onDone={async () => { await reload(); }} onNext={next} />}
      {step === 'tables' && <TablesStep onDone={async () => { await reload(); }} onNext={next} />}
      {step === 'printer' && <PrinterStep onNext={next} />}
      {step === 'staff' && <StaffStep counter={counter} count={staff?.length ?? 1} onDone={reloadStaff} onNext={next} />}
    </div>
  );
}

type Row = { on: boolean; category: string; name: string; price: string; isVeg: boolean; sendToKitchen: boolean; code: string; description: string };
const toRows = (cats: DraftCategory[]): Row[] => cats.flatMap((c) => c.items.map((i) => ({
  on: true, category: c.name, name: i.name, price: i.price == null ? '' : String(i.price / 100), isVeg: i.isVeg, sendToKitchen: i.sendToKitchen, code: i.code ?? '', description: i.description ?? '',
})));

async function readSheet(file: File): Promise<string[][]> {
  if (/\.xls$/i.test(file.name)) throw new Error('This is an old Excel file (.xls). In Excel choose Save As → .xlsx or .csv, then pick that file.');
  if (!/\.xlsx$/i.test(file.name)) return parseCsv(await file.text());
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await file.arrayBuffer());
  const rows: string[][] = [];
  wb.worksheets[0]?.eachRow((r) => { const out: string[] = []; for (let c = 1; c <= Math.min(r.cellCount, 20); c++) out.push(r.getCell(c).text ?? ''); rows.push(out); });
  return rows;
}

function MenuStep({ have, onDone, onNext }: { have: number; onDone: () => Promise<void>; onNext: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [text, setText] = useState('');
  const [added, setAdded] = useState<{ added: number; skipped: number; updated: number } | null>(null);
  const [prices, setPrices] = useState(false);
  const { run, busy } = useAction();
  const preview = useMemo(() => parseMenuText(text), [text]);
  const use = (cats: DraftCategory[]) => { setAdded(null); setRows(toRows(cats)); };
  const pickFile = (f: File | undefined) => f && run(async () => {
    const cats = parseMenuRows(await readSheet(f));
    if (!cats.length) throw new Error('No items found in that file. It needs a column for the item name and one for the price.');
    use(cats);
  });

  if (rows) {
    const set = (n: number, p: Partial<Row>) => setRows(rows.map((r, j) => (j === n ? { ...r, ...p } : r)));
    const on = rows.filter((r) => r.on);
    const bad = on.filter((r) => !r.name.trim() || !(Number(r.price) >= 0) || r.price.trim() === '');
    const save = () => run(async () => {
      const cats = new Map<string, Row[]>();
      for (const r of on) cats.set(r.category, [...(cats.get(r.category) ?? []), r]);
      const out = await api.post('/menu/import', {
        updatePrices: prices,
        categories: [...cats].map(([name, items]) => ({ name, items: items.map((r) => ({ name: r.name.trim(), price: toPaise(r.price), isVeg: r.isVeg, sendToKitchen: r.sendToKitchen, code: r.code, description: r.description })) })),
      });
      setAdded(out); setRows(null); setText('');
      await onDone();
    });
    let last = '';
    return (
      <div className="card pad stack">
        <div className="row between wrap"><h2>Check names and prices</h2><span className="small muted">Untick what you don't sell. Nothing is saved until you press Add.</span></div>
        <div>
          {rows.map((r, n) => {
            const head = r.category !== last; last = r.category;
            const group = rows.filter((x) => x.category === r.category);
            return (
              <div key={n}>
                {head && <label className="check section-title" style={{ marginTop: n ? 20 : 4 }}><input type="checkbox" style={{ width: 20, minHeight: 20 }} checked={group.every((x) => x.on)} onChange={(e) => setRows(rows.map((x) => (x.category === r.category ? { ...x, on: e.target.checked } : x)))} />{r.category}</label>}
                <div className={`draft-row ${r.on ? '' : 'off'}`}>
                  <input type="checkbox" aria-label={`Add ${r.name}`} checked={r.on} onChange={(e) => set(n, { on: e.target.checked })} />
                  <input aria-label="Name" value={r.name} onChange={(e) => set(n, { name: e.target.value })} />
                  <input aria-label={`Price of ${r.name} in rupees`} inputMode="decimal" placeholder="₹" value={r.price} style={r.on && r.price.trim() === '' ? { borderColor: 'var(--danger)' } : undefined} onChange={(e) => set(n, { price: e.target.value.replace(/[^\d.]/g, '') })} />
                  <button className="veg-toggle" aria-label={r.isVeg ? 'Veg, tap for non-veg' : 'Non-veg, tap for veg'} onClick={() => set(n, { isVeg: !r.isVeg })}><VegMark veg={r.isVeg} /><span>{r.isVeg ? 'Veg' : 'Non-veg'}</span></button>
                </div>
              </div>
            );
          })}
        </div>
        {have > 0 && <label className="check"><input type="checkbox" checked={prices} onChange={(e) => setPrices(e.target.checked)} />Items I already have: change them to these prices</label>}
        {bad.length > 0 && <div className="err">{bad.length} item{bad.length === 1 ? ' has' : 's have'} no name or price. Fill them in or untick them.</div>}
        <div className="row wrap"><button className="btn" onClick={() => setRows(null)}>Back</button><button className="btn primary lg grow" disabled={busy || !on.length || !!bad.length} onClick={save}>{busy ? 'Adding…' : `Add ${on.length} items`}</button></div>
      </div>
    );
  }
  return (
    <div className="stack lg">
      {added && (
        <div className="card pad row between wrap">
          <span><b>{added.added} items added.</b> {added.updated ? `${added.updated} prices changed. ` : ''}{added.skipped ? `${added.skipped} were already on your menu. ` : ''}You can add more below, or <Link to="/admin/menu">add photos</Link>.</span>
          <button className="btn primary" onClick={onNext}>Next step</button>
        </div>
      )}
      <div className="card pad stack">
        <h2>Start from a ready-made menu</h2>
        <div className="small muted">Pick the closest one. You change the items and prices before they are added. You can add more than one.</div>
        <div className="pick-cards">{MENU_TEMPLATES.map((m) => <button key={m.id} onClick={() => use(m.categories)}><b>{m.name}</b><span className="small muted">{m.hint}</span></button>)}</div>
      </div>
      <div className="card pad stack">
        <h2>Or paste your own menu</h2>
        <div className="small muted">One item per line with its price. A line without a price becomes a heading. Have a printed menu? Take a photo, select its text in Google Lens or your Photos app, copy it and paste it here.</div>
        <textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Biryanis\nChicken Biryani 250\nVeg Biryani 120/200\n\nCool drinks\nWater bottle 20'} />
        <button className="btn primary" disabled={!preview.length} onClick={() => use(preview)}>{preview.length ? `Check ${preview.reduce((n, c) => n + c.items.length, 0)} items` : 'Check items'}</button>
      </div>
      <div className="card pad row between wrap">
        <div className="grow" style={{ minWidth: 220 }}><h2>Or upload an Excel / CSV file</h2><div className="small muted">With columns like Item, Price, Category and Veg, in any order.</div></div>
        <label className="btn" style={{ display: 'inline-flex' }}><Icon name="upload" size={16} />Choose file<input type="file" accept=".xlsx,.xls,.csv,.txt,.tsv" style={{ display: 'none' }} onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ''; }} /></label>
      </div>
      <div className="small muted">One by one instead? Open <Link to="/admin/menu">Menu</Link>.</div>
    </div>
  );
}

type Group = { section: string; prefix: string; count: string; seats: string };
const PLANS: { name: string; hint: string; groups: Group[] }[] = [
  { name: 'Small place', hint: '8 tables in one hall', groups: [{ section: 'Hall', prefix: 'T', count: '8', seats: '4' }] },
  { name: 'Restaurant', hint: 'Hall and AC, 20 tables', groups: [{ section: 'Hall', prefix: 'T', count: '12', seats: '4' }, { section: 'AC', prefix: 'AC', count: '8', seats: '4' }] },
  { name: 'Dhaba', hint: 'Open area, huts, family', groups: [{ section: 'Open', prefix: 'O', count: '10', seats: '4' }, { section: 'Huts', prefix: 'H', count: '6', seats: '6' }, { section: 'Family', prefix: 'F', count: '4', seats: '6' }] },
  { name: 'Big hotel', hint: 'Two floors, AC, garden', groups: [{ section: 'Ground floor', prefix: 'G', count: '20', seats: '4' }, { section: 'First floor', prefix: 'FF', count: '20', seats: '4' }, { section: 'AC hall', prefix: 'AC', count: '12', seats: '4' }, { section: 'Garden', prefix: 'GD', count: '10', seats: '4' }] },
];

function TablesStep({ onDone, onNext }: { onDone: () => Promise<void>; onNext: () => void }) {
  const { catalog } = useCatalog();
  const [groups, setGroups] = useState<Group[]>([{ section: '', prefix: '', count: '8', seats: '4' }]);
  const [done, setDone] = useState(0);
  const { run, busy } = useAction();
  const set = (i: number, p: Partial<Group>) => setGroups(groups.map((g, j) => (j === i ? { ...g, ...p } : g)));
  const ok = groups.every((g) => g.section.trim() && Number(g.count) > 0 && Number(g.count) <= 200 && Number(g.seats) > 0);
  const total = groups.reduce((n, g) => n + (Number(g.count) || 0), 0);
  const save = () => run(async () => {
    const sections = new Map(catalog!.sections.map((s) => [s.name.toLowerCase(), s.id]));
    const taken = new Set(catalog!.tables.map((t) => t.label.toLowerCase()));
    let sort = catalog!.sections.length;
    let made = 0;
    try {
      for (const g of groups) {
        const name = g.section.trim();
        const id = sections.get(name.toLowerCase()) ?? (await api.post<{ id: number }>('/sections', { name, sort: sort++ })).id;
        sections.set(name.toLowerCase(), id);
        // Go on from the tables that are there already: T1–T8 exist, so the next is T9.
        const labels: string[] = [];
        for (let n = 1; labels.length < Number(g.count); n++) { const l = `${g.prefix.trim()}${n}`; if (!taken.has(l.toLowerCase())) { labels.push(l); taken.add(l.toLowerCase()); } }
        await api.post('/tables', { sectionId: id, labels, seats: Number(g.seats) });
        made += labels.length;
      }
    } finally { await onDone(); setDone(made); }
  });
  return (
    <div className="stack lg">
      {(done > 0 || !!catalog?.tables.length) && <div className="card pad row between wrap"><span>{done > 0 ? <b>{done} tables added. </b> : null}You have {catalog?.tables.filter((t) => t.active).length} tables. Print their QR codes under <Link to="/admin/tables">Floor plan</Link>.</span><button className="btn primary" onClick={onNext}>Next step</button></div>}
      <div className="card pad stack">
        <h2>Lay out your tables</h2>
        <div className="small muted">Pick the closest plan, then change the names and numbers.</div>
        <div className="pick-cards">{PLANS.map((p) => <button key={p.name} onClick={() => { setDone(0); setGroups(p.groups); }}><b>{p.name}</b><span className="small muted">{p.hint}</span></button>)}</div>
        {groups.map((g, i) => (
          <div key={i} className="group-row">
            <label>Area<input value={g.section} placeholder="Hall, AC, Garden…" onChange={(e) => set(i, { section: e.target.value })} /></label>
            <label>Table names start with<input value={g.prefix} placeholder="T" onChange={(e) => set(i, { prefix: e.target.value })} /></label>
            <label>Tables<input inputMode="numeric" value={g.count} onChange={(e) => set(i, { count: e.target.value.replace(/\D/g, '') })} /></label>
            <label>Seats<input inputMode="numeric" value={g.seats} onChange={(e) => set(i, { seats: e.target.value.replace(/\D/g, '') })} /></label>
            {groups.length > 1 ? <button className="btn ghost danger" aria-label={`Remove ${g.section || 'this area'}`} onClick={() => setGroups(groups.filter((_, j) => j !== i))}>✕</button> : <span />}
          </div>
        ))}
        <div className="row wrap"><button className="btn" onClick={() => setGroups([...groups, { section: '', prefix: '', count: '6', seats: '4' }])}>+ Another area</button>
          <button className="btn primary lg grow" disabled={busy || !ok} onClick={save}>{busy ? 'Adding…' : `Add ${total} tables`}</button></div>
      </div>
    </div>
  );
}

function PrinterStep({ onNext }: { onNext: () => void }) {
  const p = getDevicePrinter();
  return (
    <div className="card pad stack">
      <h2>{p ? `Connected: ${p.name}` : 'Connect a receipt printer'}</h2>
      <div className="muted">{p ? 'Bills print on it from this device.' : 'A small Bluetooth printer and this phone are enough. Without a printer you can still send every bill on WhatsApp.'}</div>
      <div className="row wrap"><Link className="btn primary" to="/printer"><Icon name="printer" size={16} />{p ? 'Change or test printer' : 'Connect printer'}</Link><button className="btn" onClick={onNext}>{p ? 'Next step' : 'Later'}</button></div>
    </div>
  );
}

function StaffStep({ counter, count, onDone, onNext }: { counter: boolean; count: number; onDone: () => Promise<void>; onNext: () => void }) {
  const { me } = useSession();
  const roles = counter ? [['cashier', 'Billing']] : [['cashier', 'Billing counter'], ['server', 'Server / waiter'], ['chef', 'Kitchen'], ['manager', 'Manager']];
  const [f, setF] = useState({ name: '', role: roles[0][0], password: newTempPassword() });
  const [made, setMade] = useState<{ name: string; username: string; password: string }[]>([]);
  const { run, busy } = useAction();
  const add = () => run(async () => {
    const base = f.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || f.role;
    // "ravi" may be taken: try ravi2, ravi3…
    for (let n = 1; ; n++) {
      const username = n === 1 ? base : `${base}${n}`;
      try {
        await api.post('/staff', { name: f.name.trim(), username, role: f.role, password: f.password });
        setMade([...made, { name: f.name.trim(), username, password: f.password }]);
        break;
      } catch (e: any) { if (e?.status !== 409 || n >= 9) throw e; }
    }
    setF({ ...f, name: '', password: newTempPassword() });
    await onDone();
  });
  return (
    <div className="card pad stack">
      <h2>Give each person their own login</h2>
      <div className="small muted">Everyone sees only the screens for their work, and you can see who did what. Working alone? Skip this.</div>
      <div className="grid2">
        <label>Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
        <label>Work<select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{roles.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      </div>
      <button className="btn primary" disabled={busy || !f.name.trim()} onClick={add}>{busy ? 'Adding…' : 'Add person'}</button>
      {made.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <b>Write these down now. The passwords are not shown again.</b>
          <div className="small">Shop code for everyone: <b>{me!.restaurant.code}</b></div>
          {made.map((m) => <div key={m.username} className="card pad small"><b>{m.name}</b> · username <b>{m.username}</b> · password <b style={{ fontFamily: 'var(--mono)' }}>{m.password}</b></div>)}
        </div>
      )}
      <div className="row between"><span className="small muted">{count} login{count === 1 ? '' : 's'} so far</span><button className="btn" onClick={onNext}>{made.length || count > 1 ? 'Finish' : 'Skip'}</button></div>
    </div>
  );
}
