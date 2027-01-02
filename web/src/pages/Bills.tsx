import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useLive } from '../live';
import { useSession } from '../session';
import { Loading, Modal, PromptModal, useAction, useLoad } from '../ui';
import { rupees, todayISO, dateTimeOf, ORDER_TYPE_LABEL } from '../format';
import { billHtml, printHtml } from '../print';
import { getDevicePrinter, printBillOn } from '../devicePrinter';
import { billImage, inAndroidApp, savePicture } from '../share';
import { printBill, WhatsAppModal } from './OrderScreen';
import { Icon } from '../icons';
import type { BillTicket } from '../types';

type BillRow = {
  id: number; bill_no: number; bill_code: string; bill_label: string; business_date: string; grand_total: number; status: 'unpaid' | 'paid' | 'void'; created_at: string;
  order_id: number; order_type: string; customer_name: string; customer_phone: string; table_label: string | null; cashier_name: string; methods: string | null;
};

const EXTRA = ['noFrom', 'noTo', 'status', 'method', 'min', 'max'] as const;
type Extra = Record<typeof EXTRA[number], string>;

/** Every bill of a list on paper, one after another. */
async function printAll(ids: number[]) {
  const tickets: BillTicket[] = [];
  for (const id of ids) tickets.push(await api.get<BillTicket>(`/bills/${id}/ticket`));
  const own = getDevicePrinter();
  if (own?.bills) { for (const t of tickets) await printBillOn(own, t); return; }
  if (inAndroidApp()) throw new Error('Connect a printer under Printer first. To keep the bills without printing, use Excel under Reports.');
  await printHtml(tickets.map(billHtml).join('<div style="break-after:page"></div>'));
}

export default function Bills() {
  const [params, setParams] = useSearchParams();
  const [from, setFrom] = useState(params.get('from') ?? todayISO());
  const [to, setTo] = useState(params.get('to') ?? todayISO());
  const [q, setQ] = useState(params.get('q') ?? '');
  const [x, setX] = useState<Extra>(() => Object.fromEntries(EXTRA.map((k) => [k, params.get(k) ?? ''])) as Extra);
  const [more, setMore] = useState(() => EXTRA.some((k) => params.get(k)));
  const [open, setOpen] = useState<BillRow | null>(null);
  const { run, busy } = useAction();
  const set = (p: Partial<Extra>) => setX({ ...x, ...p });
  // A bill number or a search word looks through all days; otherwise the two dates apply.
  const anyDay = !!(params.get('q') || params.get('noFrom') || params.get('noTo'));
  const query = new URLSearchParams([
    ...(anyDay ? [] : [['from', params.get('from') ?? todayISO()], ['to', params.get('to') ?? todayISO()]]),
    ...['q', ...EXTRA].filter((k) => params.get(k)).map((k) => [k, params.get(k)!]),
  ]).toString();
  const find = () => {
    const extra = Object.fromEntries(EXTRA.filter((k) => more && x[k].trim()).map((k) => [k, x[k].trim()]));
    setParams(q.trim() ? { q: q.trim(), ...extra } : extra.noFrom || extra.noTo ? extra : { from, to, ...extra });
  };
  const clear = () => { setQ(''); setX(Object.fromEntries(EXTRA.map((k) => [k, ''])) as Extra); setFrom(todayISO()); setTo(todayISO()); setParams({}); };
  const { data, error, reload } = useLoad(() => api.get<BillRow[]>(`/bills?${query}`), [query]);
  useLive(['bills:changed', 'reconnect'], reload);

  const totals = (data ?? []).reduce((m, b) => { m[b.status] = (m[b.status] ?? 0) + b.grand_total; return m; }, {} as Record<string, number>);
  return (
    <div className="page">
      <div className="page-head">
        <h1>Bills</h1>
        <form className="row wrap" onSubmit={(e) => { e.preventDefault(); find(); }}>
          <input style={{ width: 210 }} aria-label="Find a bill" placeholder="Bill ID, no., phone or name" value={q} onChange={(e) => setQ(e.target.value)} />
          <input type="date" style={{ width: 150 }} value={from} onChange={(e) => { setFrom(e.target.value); setQ(''); }} />
          <input type="date" style={{ width: 150 }} value={to} onChange={(e) => { setTo(e.target.value); setQ(''); }} />
          <button className="btn"><Icon name="search" size={16} />Find</button>
          <button type="button" className="btn ghost" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Fewer filters' : 'More filters'}</button>
          {params.size > 0 && <button type="button" className="btn ghost" onClick={clear}>Back to today</button>}
        </form>
      </div>
      {more && (
        <form className="card pad row wrap" style={{ marginBottom: 12, alignItems: 'flex-end' }} onSubmit={(e) => { e.preventDefault(); find(); }}>
          <label style={{ width: 120 }}>From bill no.<input inputMode="numeric" value={x.noFrom} onChange={(e) => set({ noFrom: e.target.value.replace(/\D/g, '') })} /></label>
          <label style={{ width: 120 }}>To bill no.<input inputMode="numeric" value={x.noTo} onChange={(e) => set({ noTo: e.target.value.replace(/\D/g, '') })} /></label>
          <label style={{ width: 130 }}>Status<select value={x.status} onChange={(e) => set({ status: e.target.value })}><option value="">All</option><option value="paid">Paid</option><option value="unpaid">Unpaid</option><option value="void">Void</option></select></label>
          <label style={{ width: 130 }}>Payment<select value={x.method} onChange={(e) => set({ method: e.target.value })}><option value="">All</option><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="other">Other</option></select></label>
          <label style={{ width: 110 }}>Amount from ₹<input inputMode="decimal" value={x.min} onChange={(e) => set({ min: e.target.value.replace(/[^\d.]/g, '') })} /></label>
          <label style={{ width: 110 }}>Amount to ₹<input inputMode="decimal" value={x.max} onChange={(e) => set({ max: e.target.value.replace(/[^\d.]/g, '') })} /></label>
          <button className="btn primary">Show bills</button>
          {data && data.length > 1 && <button type="button" className="btn" disabled={busy || data.length > 100} title={data.length > 100 ? 'Up to 100 bills at a time' : undefined} onClick={() => confirm(`Print ${data.length} bills?`) && run(() => printAll([...data].reverse().map((b) => b.id)))}><Icon name="printer" size={16} />Print these {data.length}</button>}
        </form>
      )}
      {data && (
        <div className="stats" style={{ marginBottom: 12 }}>
          <div className="card stat"><div className="k">Paid</div><div className="v">{rupees(totals.paid)}</div></div>
          <div className="card stat"><div className="k">Unpaid (bill printed)</div><div className="v">{rupees(totals.unpaid)}</div></div>
          <div className="card stat"><div className="k">Bills</div><div className="v">{data.length}</div></div>
        </div>
      )}
      {!data ? <Loading error={error} /> : (
        <div className="card table-wrap">
          <table className="list phone-rows">
            <thead><tr><th>Bill no. / ID</th><th>Time</th><th>Where</th><th>Customer</th><th>Payment</th><th>Status</th><th className="r">Amount</th></tr></thead>
            <tbody>
              {data.map((b) => (
                <tr key={b.id} className="click" onClick={() => setOpen(b)}>
                  <td><b>{b.bill_no}</b><div className="small faint" style={{ whiteSpace: 'nowrap' }}>{b.bill_code}</div></td>
                  <td className="small">{dateTimeOf(b.created_at)}</td>
                  <td>{b.order_type === 'dine_in' ? b.table_label : ORDER_TYPE_LABEL[b.order_type]}</td>
                  <td className="small">{b.customer_name} {b.customer_phone}</td>
                  <td className="small">{b.methods?.toUpperCase() ?? '—'}</td>
                  <td><span className={`pill ${b.status}`}>{b.status}</span></td>
                  <td className="r"><b>{rupees(b.grand_total)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data.length && <div className="empty">No bills for this search.</div>}
        </div>
      )}
      {open && <BillDetail bill={open} onClose={() => setOpen(null)} onChanged={reload} />}
    </div>
  );
}

export function BillDetail({ bill, onClose, onChanged }: { bill: BillRow; onClose: () => void; onChanged: () => void }) {
  const nav = useNavigate();
  const { can } = useSession();
  const { data } = useLoad(() => api.get<BillTicket>(`/bills/${bill.id}/ticket`), [bill.id]);
  const { run, busy } = useAction();
  const [sub, setSub] = useState<null | 'wa' | 'void'>(null);
  return (
    <Modal title={`Bill ${data?.billNo ?? bill.bill_no}`} onClose={onClose} footer={<>
      {can('bill.void') && bill.status !== 'void' && <button className="btn danger" onClick={() => setSub('void')}>Void bill</button>}
      <button className="btn" onClick={() => nav(`/order/${bill.order_id}`)}>Open order</button>
      <button className="btn" disabled={!data || busy} onClick={() => run(async () => savePicture(await billImage(data!), `Bill-${bill.bill_code}.png`))}><Icon name="download" size={16} />Save</button>
      <button className="btn" onClick={() => setSub('wa')}><Icon name="whatsapp" size={16} />WhatsApp</button>
      <button className="btn primary" onClick={() => run(() => printBill(bill.id))}><Icon name="printer" size={16} />Print</button>
    </>}>
      <div className="center">Bill ID <b style={{ fontFamily: 'var(--mono)', userSelect: 'all' }}>{bill.bill_code}</b></div>
      {!data ? 'Loading…' : (
        <div style={{ background: '#fff', color: '#000', border: '1px solid var(--line)', borderRadius: 8, padding: 12, fontFamily: "'Courier New', monospace", fontSize: 12, maxWidth: 340, margin: '0 auto', width: '100%' }}
          dangerouslySetInnerHTML={{ __html: `<style>.c{text-align:center}.r{text-align:right}.b{font-weight:700}.big{font-size:16px;font-weight:700}hr{border:0;border-top:1px dashed #000;margin:4px 0}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:1px 0}th.r,td.r{text-align:right}.row{display:flex;justify-content:space-between;gap:8px}h1{font-size:15px;text-align:center;margin:0}</style>${billHtml(data)}` }} />
      )}
      {sub === 'wa' && <WhatsAppModal billId={bill.id} phone={bill.customer_phone} onClose={() => setSub(null)} />}
      {sub === 'void' && <PromptModal title="Void this bill?" label="Reason (kept in the activity log)" danger confirmText="Void bill" onClose={() => setSub(null)}
        onSubmit={(reason) => run(async () => { await api.post(`/bills/${bill.id}/void`, { reason }); setSub(null); onChanged(); onClose(); }, 'Bill voided')} />}
    </Modal>
  );
}
