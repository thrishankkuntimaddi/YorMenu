import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useCatalog } from '../catalog';
import { getDevicePrinter, printKotOn } from '../devicePrinter';
import { rupees } from '../format';
import { Icon } from '../icons';
import { useT } from '../i18n';
import { kioskLocked, setKioskLocked } from '../kioskLock';
import { homeFor, useBrandColor } from '../Layout';
import { FoodPhoto, PictureButton } from '../MenuPicker';
import { kotHtml, printHtml } from '../print';
import { useSession } from '../session';
import { Loading, Modal, useAction, useToast } from '../ui';
import type { KotTicket, MenuItem } from '../types';

type Step = 'start' | 'menu' | 'review' | 'table' | 'done';
type Placed = { token: number; where: string; total: number; items: number; kot: KotTicket; autoPrinted: boolean };
type FreeTable = { id: number; label: string; seats: number; section: string };
/** Someone walked away: clear their order for the next customer. */
const IDLE_MS = 90_000;
const DONE_MS = 15_000;

/**
 * Customers order here themselves, from pictures. The order goes to the kitchen with a number
 * and is paid at the counter. The screen can only be left with the staff password.
 */
export default function Kiosk() {
  const { me, logout, can } = useSession();
  const { catalog } = useCatalog();
  const nav = useNavigate();
  const t = useT();
  const toast = useToast();
  const role = me!.user.role;
  const counter = me!.restaurant.settings.businessMode === 'counter';
  const home = homeFor(role, me!.restaurant.settings.businessMode);
  const [locked, setLocked] = useState(() => role === 'kiosk' || kioskLocked());
  const [step, setStep] = useState<Step>('start');
  const [type, setType] = useState<'dine_in' | 'takeaway'>('takeaway');
  const [cart, setCart] = useState<Record<number, number>>({});
  const [cat, setCat] = useState<number | 'special' | null>(null);
  const [veg, setVeg] = useState(false);
  const [name, setName] = useState('');
  const [tables, setTables] = useState<FreeTable[] | null>(null);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const [exit, setExit] = useState(false);
  const [pw, setPw] = useState('');
  const { run, busy } = useAction();
  const list = useRef<HTMLDivElement>(null);
  useBrandColor(me?.restaurant.settings.brandColor);

  const reset = () => { setStep('start'); setCart({}); setName(''); setPlaced(null); setCat(null); setVeg(false); setExit(false); setPw(''); };
  useEffect(() => {
    if (step === 'start' && !exit) return;
    let timer: ReturnType<typeof setTimeout>;
    const again = () => { clearTimeout(timer); timer = setTimeout(reset, step === 'done' ? DONE_MS : IDLE_MS); };
    again();
    window.addEventListener('pointerdown', again);
    return () => { clearTimeout(timer); window.removeEventListener('pointerdown', again); };
  }, [step, exit]);
  // The phone's back button must not open the staff screens.
  useEffect(() => {
    const w = window as Window & { yormenuBack?: () => string; yormenuBaseBack?: () => string };
    w.yormenuBack = () => 'handled';
    return () => { w.yormenuBack = w.yormenuBaseBack; };
  }, []);
  useEffect(() => { list.current?.scrollTo({ top: 0 }); }, [cat]);

  if (!catalog) return <Loading />;
  if (!locked) {
    return (
      <div className="login-wrap"><div className="card login">
        <h1>Customer touch screen</h1>
        <p style={{ margin: 0 }}>Customers pick food from pictures on this screen. Each order gets a number, goes to the kitchen and is paid at the counter.</p>
        <p className="small muted" style={{ margin: 0 }}>After you start, the staff screens are hidden on this device until someone enters your password. {can('staff.edit') && <>For a screen that always stays there, add a <b>Customer touch screen</b> login under Staff and use that here: it can do nothing except place orders.</>}</p>
        <button className="btn primary lg" onClick={() => { setKioskLocked(true); setLocked(true); document.documentElement.requestFullscreen?.().catch(() => {}); }}><Icon name="touch" />Start on this device</button>
        <button className="btn" onClick={() => nav(home)}>Back</button>
      </div></div>
    );
  }

  const cats = catalog.categories.filter((c) => c.active && catalog.items.some((m) => m.category_id === c.id));
  const specials = catalog.items.some((m) => m.is_special);
  const now = cat ?? (specials ? 'special' : cats[0]?.id ?? null);
  const shown = catalog.items.filter((m) => (now === 'special' ? !!m.is_special : m.category_id === now) && (!veg || m.is_veg));
  const add = (m: MenuItem, d = 1) => setCart((c) => { const n = { ...c }; const v = Math.min(50, (n[m.id] ?? 0) + d); if (v <= 0) delete n[m.id]; else n[m.id] = v; return n; });
  const lines = Object.entries(cart).map(([id, qty]) => ({ item: catalog.items.find((m) => m.id === Number(id))!, qty })).filter((l) => l.item);
  const count = lines.reduce((s, l) => s + l.qty, 0);
  const total = lines.reduce((s, l) => s + l.qty * l.item.price, 0);

  const place = (tableId?: number) => run(async () => {
    try {
      const o = await api.post<Placed>('/kiosk/orders', { type, tableId, customerName: name.trim() || undefined, items: lines.map((l) => ({ menuItemId: l.item.id, qty: l.qty })) });
      setPlaced(o); setCart({}); setStep('done');
      // The network printer already has it; otherwise use the printer connected to this screen.
      const own = getDevicePrinter();
      if (o.kot.items.length && own?.kots) printKotOn(own, o.kot).catch(() => toast('Order saved. Please tell the staff: the kitchen slip did not print.', 'err'));
      else if (o.kot.items.length && !o.autoPrinted && window.yormenuDesktop?.print) printHtml(kotHtml(o.kot)).catch(() => {});
    } catch (e: any) {
      // Someone else took the table a moment ago: show the ones still free.
      if (tableId && e?.status === 409) void loadTables();
      throw e;
    }
  });
  const loadTables = async () => setTables(await api.get<FreeTable[]>('/kiosk/tables'));
  const confirm = () => {
    if (type === 'dine_in') { setTables(null); setStep('table'); void run(loadTables); } else void place();
  };
  const unlock = () => run(async () => {
    await api.post('/auth/unlock', { password: pw });
    setKioskLocked(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    if (role === 'kiosk') logout(); else nav(home, { replace: true });
  });

  return (
    <div className="kiosk">
      <header className="kiosk-head">
        <h1 className="grow">{me!.restaurant.name}</h1>
        {(step === 'menu' || step === 'review' || step === 'table') && <button className="btn" onClick={reset}>{t('Start again')}</button>}
        {step === 'start' && <button className="btn ghost kiosk-exit" style={{ color: 'inherit' }} onClick={() => setExit(true)} aria-label="Staff: leave this screen"><Icon name="lock" size={20} /></button>}
      </header>

      {step === 'start' && (
        <main className="kiosk-start kiosk-welcome">
          <h1>{counter ? 'Order here' : 'Where will you eat?'}</h1>
          <div className="kiosk-choice">
            {counter ? <button onClick={() => { setType('takeaway'); setStep('menu'); }}>See the menu<small>Order here, pay at the counter</small></button> : <>
              <button onClick={() => { setType('dine_in'); setStep('menu'); }}>Eat here<small>Pick a free table at the end</small></button>
              <button onClick={() => { setType('takeaway'); setStep('menu'); }}>Take away<small>We call your number</small></button>
            </>}
          </div>
          {/* The restaurant's own dishes, laid out along the edge of the table. */}
          <div className="kiosk-table" aria-hidden="true">
            {[...catalog.items].filter((m) => m.available).sort((a, b) => Number(!!b.image_v) - Number(!!a.image_v) || Number(b.is_special) - Number(a.is_special)).slice(0, 7).map((m) => <FoodPhoto key={m.id} rid={me!.restaurant.id} item={m} className="dish" />)}
          </div>
        </main>
      )}

      {step === 'menu' && (
        <main className="kiosk-body">
          <nav className="kiosk-cats" aria-label="Menu">
            {specials && <button className={now === 'special' ? 'on' : ''} onClick={() => setCat('special')}>★ Specials</button>}
            {cats.map((c) => <button key={c.id} className={now === c.id ? 'on' : ''} onClick={() => setCat(c.id)}>{c.name}</button>)}
          </nav>
          <div className="kiosk-items" ref={list}>
            <div className="pic-items">{shown.map((m) => <PictureButton key={m.id} rid={me!.restaurant.id} item={m} qty={cart[m.id] ?? 0} onClick={() => add(m)} />)}</div>
            {!shown.length && <div className="empty">Nothing here{veg ? ' that is veg' : ''}.</div>}
          </div>
        </main>
      )}

      {step === 'review' && (
        <main className="kiosk-list">
          <h1>Your order</h1>
          {lines.map((l) => (
            <div key={l.item.id} className="kiosk-line">
              <FoodPhoto rid={me!.restaurant.id} item={l.item} className="thumb" />
              <span>{l.item.name}</span>
              <div className="qty"><button aria-label="One less" onClick={() => add(l.item, -1)}>−</button><span>{l.qty}</span><button aria-label="One more" onClick={() => add(l.item)}>+</button></div>
              <span className="amt" style={{ textAlign: 'right' }}>{rupees(l.item.price * l.qty)}</span>
            </div>
          ))}
          {!lines.length && <div className="empty">Nothing in your order.</div>}
          {type === 'takeaway' && <label style={{ marginTop: 14, fontSize: 15 }}>Your name (optional, so we can call you)<input style={{ minHeight: 56, fontSize: 19 }} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoComplete="off" /></label>}
        </main>
      )}

      {step === 'table' && (
        <main className="kiosk-list" style={{ maxWidth: 980 }}>
          <h1>Which table are you at?</h1>
          {!tables ? <Loading /> : !tables.length ? <div className="empty">No free table right now. Please ask our staff, or choose take away.<br /><button className="btn lg" style={{ marginTop: 16 }} onClick={() => { setType('takeaway'); setStep('review'); }}>Take away instead</button></div> : (
            [...new Set(tables.map((x) => x.section))].map((s) => (
              <div key={s}>
                <div className="section-title">{s}</div>
                <div className="tiles" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))' }}>
                  {tables.filter((x) => x.section === s).map((x) => <button key={x.id} className="tile st-free" disabled={busy} onClick={() => place(x.id)}><span className="lbl">{x.label}</span><span className="meta">{x.seats} seats</span></button>)}
                </div>
              </div>
            ))
          )}
        </main>
      )}

      {step === 'done' && placed && (
        <main className="kiosk-start" onClick={reset}>
          <div>
            <h1>{type === 'dine_in' ? `${placed.where}: we're on it` : 'Thank you! Your number is'}</h1>
            {type === 'takeaway' && <div className="kiosk-token">{placed.token}</div>}
          </div>
          <p style={{ fontSize: 20, margin: 0 }}>{placed.items} item{placed.items === 1 ? '' : 's'} · {rupees(placed.total)}<br />{type === 'dine_in' ? 'Your food comes to your table. Pay when you finish.' : 'Please pay at the counter.'}</p>
          <button className="btn lg primary" onClick={reset}>New order</button>
        </main>
      )}

      {step === 'menu' && (
        <footer className="kiosk-foot">
          <label className="check" style={{ fontSize: 16 }}><input type="checkbox" style={{ width: 24, minHeight: 24 }} checked={veg} onChange={(e) => setVeg(e.target.checked)} />Veg only</label>
          <span className="grow" />
          <button className="btn primary lg" disabled={!count} onClick={() => setStep('review')}>{count ? `See my order · ${count} · ${rupees(total)}` : 'Tap the food you want'}</button>
        </footer>
      )}
      {step === 'review' && (
        <footer className="kiosk-foot">
          <button className="btn lg" onClick={() => setStep('menu')}>Add more</button>
          <span className="grow" />
          <button className="btn primary lg" disabled={!count || busy} onClick={confirm}>{busy ? 'Sending…' : type === 'dine_in' ? `Pick my table · ${rupees(total)}` : `Place order · ${rupees(total)}`}</button>
        </footer>
      )}
      {step === 'table' && <footer className="kiosk-foot"><button className="btn lg" onClick={() => setStep('review')}>Back</button></footer>}

      {exit && (
        <Modal title="Staff only" onClose={() => { setExit(false); setPw(''); }} footer={<><button className="btn" onClick={() => { setExit(false); setPw(''); }}>Cancel</button><button className="btn primary" disabled={busy || !pw} onClick={unlock}>Leave touch screen</button></>}>
          <form onSubmit={(e) => { e.preventDefault(); if (pw) void unlock(); }}><label>Password of {me!.user.name}<input type="password" autoFocus autoComplete="new-password" /* or the browser fills in the saved one for any customer */ name="unlock" value={pw} onChange={(e) => setPw(e.target.value)} /></label></form>
        </Modal>
      )}
    </div>
  );
}
