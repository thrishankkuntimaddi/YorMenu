import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useCatalog } from '../catalog';
import { useSession } from '../session';
import { Loading, Modal, useAction, useLoad, useToast, VegMark } from '../ui';
import { rupees } from '../format';
import { Icon } from '../icons';
import { MenuPicker } from '../MenuPicker';
import { useLive } from '../live';
import { getDevicePrinter } from '../devicePrinter';
import { printBill, WhatsAppModal } from './OrderScreen';
import type { MenuItem, Order } from '../types';

type Waiting = { id: number; order_no: number; where: string; customer_name: string; status: string; kiosk: boolean; items: { name: string; qty: number }[]; amount: number };
type Method = 'cash' | 'upi' | 'card' | null;
const METHODS: [Method, string][] = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], [null, 'Pay later']];

/**
 * Small shops, food stalls and part-time sellers: tap what the customer had, press Bill,
 * and the receipt prints on the printer connected to this phone or tablet.
 */
export default function QuickBill() {
  const { catalog } = useCatalog();
  const { can } = useSession();
  const toast = useToast();
  const [cart, setCart] = useState<Record<number, number>>({});
  const [tab, setTab] = useState<'menu' | 'order'>('menu');
  const [method, setMethod] = useState<Method>('cash');
  const [phone, setPhone] = useState('');
  const [done, setDone] = useState<Order | null>(null);
  const [wa, setWa] = useState(false);
  const { run, busy } = useAction();
  // Orders from the touch screen (and unpaid parcels) come here to be paid.
  const { data: waitingData, reload: reloadWaiting } = useLoad(() => api.get<Waiting[]>('/waiting-orders'));
  useLive(['order:changed', 'bills:changed', 'reconnect'], reloadWaiting);
  const waiting = waitingData ?? [];
  const [showWaiting, setShowWaiting] = useState(false);
  useEffect(() => { if (!waiting.length) setShowWaiting(false); }, [waiting.length]);
  const settle = (id: number, m: Method) => run(async () => {
    const o = await api.post<Order>(`/waiting-orders/${id}/bill`, { method: m });
    setShowWaiting(false); setDone(o); void reloadWaiting();
    if (o.bill) printBill(o.bill.id).catch((e) => toast(`Bill saved, but printing failed: ${e?.message ?? e}`, 'err'));
  });

  if (!catalog) return <Loading />;

  const lines = Object.entries(cart).map(([id, qty]) => ({ item: catalog.items.find((m) => m.id === Number(id))!, qty })).filter((l) => l.item);
  const count = lines.reduce((s, l) => s + l.qty, 0);
  const total = lines.reduce((s, l) => s + l.item.price * l.qty, 0);
  const add = (m: MenuItem, d = 1) => setCart((c) => { const n = { ...c }; const v = (n[m.id] ?? 0) + d; if (v <= 0) delete n[m.id]; else n[m.id] = v; return n; });
  const printer = getDevicePrinter();

  const bill = () => run(async () => {
    const o = await api.post<Order>('/quick-bill', {
      items: lines.map((l) => ({ menuItemId: l.item.id, qty: l.qty })), method: can('bill.pay') ? method : null,
      customerPhone: phone || undefined,
    });
    setCart({}); setPhone(''); setTab('menu'); setDone(o);
    if (o.bill) printBill(o.bill.id).catch((e) => toast(`Bill saved, but printing failed: ${e?.message ?? e}`, 'err'));
  });

  if (!catalog.items.length) {
    return (
      <div className="page"><div className="empty">
        <p>Your menu is empty. Smart Setup adds it in a few minutes.</p>
        {can('menu.edit') && <Link className="btn primary" to="/setup"><Icon name="wand" size={16} />Open Smart Setup</Link>}
      </div></div>
    );
  }

  return (
    <div className="pos" data-tab={tab}>
      <MenuPicker items={catalog.items} categories={catalog.categories} qtyOf={(id) => cart[id] ?? 0} onAdd={(m, n) => add(m, n)} />

      <aside className="pos-cart">
        <div className="cart-head">
          <div className="row between">
            <h2>New bill</h2>
            {waiting.length > 0 && <button className="btn sm special-on" onClick={() => setShowWaiting(true)}>{waiting.length} waiting to pay</button>}
            <Link to="/printer" className="small">{printer ? `🖨 ${printer.name}` : 'Connect printer'}</Link>
          </div>
        </div>
        <div className="cart-body">
          {!lines.length && <div className="empty">Tap items to add them to the bill.</div>}
          {lines.map((l) => (
            <div key={l.item.id} className="cart-line">
              <div className="nm row"><VegMark veg={l.item.is_veg} />{l.item.name}</div>
              <div className="stack" style={{ justifyItems: 'end', gap: 4 }}>
                <div className="qty"><button onClick={() => add(l.item, -1)}>−</button><span>{l.qty}</span><button onClick={() => add(l.item, 1)}>+</button></div>
                <div className="small">{rupees(l.item.price * l.qty)}</div>
              </div>
            </div>
          ))}
        </div>
        <div className="cart-foot">
          <label>Customer mobile (optional, for WhatsApp bill)
            <input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+]/g, ''))} placeholder="10-digit mobile" />
          </label>
          {can('bill.pay') && (
            <div className="segmented" style={{ width: '100%' }}>
              {METHODS.map(([k, l]) => <button key={l} style={{ flex: 1 }} className={method === k ? 'on' : ''} onClick={() => setMethod(k)}>{l}</button>)}
            </div>
          )}
          <div className="totals"><div className="row grand"><span>Items {count}</span><span>{rupees(total)}</span></div><div className="small muted">Taxes are added on the bill as set in Settings.</div></div>
          <div className="row">
            <button className="btn" disabled={!lines.length} onClick={() => setCart({})}>Clear</button>
            <button className="btn primary lg grow" disabled={busy || !lines.length} onClick={bill}><Icon name="printer" size={18} />Bill &amp; print</button>
          </div>
        </div>
      </aside>

      <div className="mobile-tabs no-print">
        <button className={`btn ${tab === 'menu' ? 'primary' : ''}`} onClick={() => setTab('menu')}>Items</button>
        <button className={`btn ${tab === 'order' ? 'primary' : ''}`} onClick={() => setTab('order')}>Bill · {count} · {rupees(total)}</button>
      </div>

      {showWaiting && (
        <Modal title="Waiting to pay" onClose={() => setShowWaiting(false)}>
          {waiting.map((o) => (
            <div key={o.id} className="card pad stack" style={{ gap: 8 }}>
              <div className="row between"><b style={{ fontSize: 18 }}>#{o.order_no} {o.customer_name}</b><b>{rupees(o.amount)}</b></div>
              <div className="small muted">{o.items.map((i) => `${i.qty} × ${i.name}`).join(', ')}{o.kiosk ? ' · from the touch screen' : ''}</div>
              <div className="row wrap">{METHODS.filter(([m]) => m).map(([m, l]) => <button key={l} className="btn grow" disabled={busy || !can('bill.pay')} onClick={() => settle(o.id, m)}>{l}</button>)}</div>
            </div>
          ))}
        </Modal>
      )}
      {done?.bill && !wa && (
        <Modal title={`Bill ${done.bill.bill_label}`} onClose={() => setDone(null)} footer={<button className="btn primary" onClick={() => setDone(null)}>Next customer</button>}>
          <div className="code-big" style={{ letterSpacing: 0 }}>{rupees(done.bill.grand_total)}</div>
          <div className="center small muted">Bill ID {done.bill.bill_code}</div>
          <div className="center muted">{done.bill.status === 'paid' ? `Paid by ${done.bill.payments?.[0]?.method?.toUpperCase() ?? ''}` : 'Not paid yet: settle it later under Bills.'}</div>
          <div className="row">
            <button className="btn grow" onClick={() => run(() => printBill(done.bill!.id))}><Icon name="printer" size={16} />Print again</button>
            {can('bill.whatsapp') && <button className="btn ok grow" onClick={() => setWa(true)}><Icon name="whatsapp" size={16} />WhatsApp</button>}
          </div>
        </Modal>
      )}
      {done?.bill && wa && <WhatsAppModal billId={done.bill.id} phone={done.customer_phone} onClose={() => { setWa(false); setDone(null); }} />}
    </div>
  );
}
