import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { T } from './i18n';
import { usePhoto } from './images';
import { Icon } from './icons';
import { rupees } from './format';
import { useSession } from './session';
import { Link } from 'react-router-dom';
import type { Category, MenuItem, OrderStyle } from './types';

/*
 * Picking items for an order, in the way this device likes best:
 *   list      names and prices in small buttons
 *   pictures  a food photo on every button, for touch screens
 *   codes     type an item number on a keypad, like a billing machine: 12 × 3
 * The restaurant's default is in Settings; each device can switch and remembers its choice.
 */
const KEY = 'yormenu.orderStyle';
const STYLES: [OrderStyle, string, string][] = [['list', 'list', 'List'], ['pictures', 'image', 'Pictures'], ['codes', 'keypad', 'Codes']];
function useOrderStyle(): [OrderStyle, (s: OrderStyle) => void] {
  const { me } = useSession();
  const [own, setOwn] = useState<OrderStyle | null>(() => { try { const v = localStorage.getItem(KEY); return STYLES.some(([k]) => k === v) ? v as OrderStyle : null; } catch { return null; } });
  return [own ?? me?.restaurant.settings.orderStyle ?? 'list', (s) => { setOwn(s); try { localStorage.setItem(KEY, s); } catch { /* private mode */ } }];
}

/** A dish without a photo is served on a steel plate, on the colour of something from the kitchen:
 *  banana leaf, turmeric, chilli, tamarind, curry leaf, beetroot. The same dish always gets the same one. */
const TINTS = ['#49704c', '#d39a33', '#a63d2f', '#735039', '#6c8246', '#84405a'];
export function FoodPhoto({ rid, item, className = '' }: { rid: number | undefined; item: Pick<MenuItem, 'id' | 'name' | 'image_v'>; className?: string }) {
  const { ref, src } = usePhoto(rid, item.id, item.image_v);
  const tint = TINTS[[...item.name].reduce((n, c) => n + c.charCodeAt(0), 0) % TINTS.length];
  return (
    <div ref={ref} className={`photo ${src ? '' : 'plated'} ${className}`} style={src ? undefined : { background: tint }}>
      {src ? <img src={src} alt="" draggable={false} /> : <span aria-hidden="true">{item.name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0]).join('').toUpperCase()}</span>}
    </div>
  );
}

export function PictureButton({ rid, item, qty, disabled, onClick }: { rid: number | undefined; item: MenuItem; qty: number; disabled?: boolean; onClick: () => void }) {
  return (
    <button className={`pic-btn ${qty ? 'has' : ''}`} disabled={disabled || !item.available} onClick={onClick}>
      <FoodPhoto rid={rid} item={item} />
      {qty > 0 && <span className="q">{qty}</span>}
      {!item.available && <span className="sold"><T>Sold out</T></span>}
      <span className="nm"><i className={`veg ${item.is_veg ? '' : 'non'}`} />{item.name}</span>
      <span className="pr">{rupees(item.price)}{item.is_special ? <span className="star"> ★</span> : null}</span>
    </button>
  );
}

export function MenuPicker({ items, categories, qtyOf, onAdd, disabled }: {
  items: MenuItem[]; categories: Category[]; qtyOf: (id: number) => number; onAdd: (m: MenuItem, qty?: number) => void; disabled?: boolean;
}) {
  const { me } = useSession();
  const [style, setStyle] = useOrderStyle();
  const [cat, setCat] = useState<number | 'all' | 'special'>('all');
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return items.filter((m) => (term ? m.name.toLowerCase().includes(term) || m.code.toLowerCase() === term
      : cat === 'all' || (cat === 'special' ? !!m.is_special : m.category_id === cat)));
  }, [items, cat, q]);
  const pick = (c: typeof cat) => { setCat(c); setQ(''); };
  return (
    <>
      <aside className="pos-cats">
        <button className={cat === 'all' && !q ? 'active' : ''} onClick={() => pick('all')}><T>All items</T></button>
        {items.some((m) => m.is_special) && <button className={cat === 'special' && !q ? 'active' : ''} onClick={() => pick('special')}>★ Today's specials</button>}
        {categories.filter((c) => c.active).map((c) => <button key={c.id} className={cat === c.id && !q ? 'active' : ''} onClick={() => pick(c.id)}>{c.name}</button>)}
      </aside>
      <section className={`pos-menu style-${style}`}>
        <div className="row pick-head">
          {style !== 'codes' && <input aria-label="Search item or code" placeholder="Search item or code…" value={q} onChange={(e) => setQ(e.target.value)} />}
          {style === 'codes' && <b className="grow"><T>Item codes</T></b>}
          <div className="segmented" role="group" aria-label="How to pick items">
            {STYLES.map(([k, icon, label]) => <button key={k} className={style === k ? 'on' : ''} aria-pressed={style === k} title={label} onClick={() => { setStyle(k); setQ(''); }}><Icon name={icon} size={18} /><span>{label}</span></button>)}
          </div>
        </div>
        {style === 'codes' ? <CodePad items={items} shown={shown} qtyOf={qtyOf} onAdd={onAdd} disabled={disabled} /> : (
          <div className={style === 'pictures' ? 'pic-items' : 'pos-items'}>
            {shown.map((m) => (style === 'pictures'
              ? <PictureButton key={m.id} rid={me?.restaurant.id} item={m} qty={qtyOf(m.id)} disabled={disabled} onClick={() => onAdd(m)} />
              : (
                <button key={m.id} className={`item-btn ${m.is_veg ? '' : 'non'}`} disabled={!m.available || disabled} onClick={() => onAdd(m)} title={m.available ? m.description || m.name : 'Not available'}>
                  {qtyOf(m.id) > 0 && <span className="q">{qtyOf(m.id)}</span>}
                  <span className="nm">{m.name}</span>
                  <span className="row between"><span className="pr">{rupees(m.price)}</span>{m.is_special ? <span className="star">★</span> : null}{!m.available && <span className="small err"><T>Sold out</T></span>}</span>
                </button>
              )))}
          </div>
        )}
        {style !== 'codes' && !shown.length && <div className="empty"><T>No items match.</T></div>}
      </section>
    </>
  );
}

/** "12" is item 12 once; "12*3" is item 12 three times. */
export function readCode(text: string): { code: string; qty: number } {
  const [code, qty] = text.trim().split(/\s*[*xX×]\s*(?=\d*$)/);
  return { code: code ?? '', qty: Math.min(999, Math.max(1, parseInt(qty || '1', 10) || 1)) };
}

/** Keypad billing, for people used to a billing machine. Also works with a keyboard or a barcode scanner. */
function CodePad({ items, shown, qtyOf, onAdd, disabled }: {
  items: MenuItem[]; shown: MenuItem[]; qtyOf: (id: number) => number; onAdd: (m: MenuItem, qty?: number) => void; disabled?: boolean;
}) {
  const { can } = useSession();
  const [text, setText] = useState('');
  const [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  const { code, qty } = readCode(text);
  const find = (c: string) => items.find((m) => m.code && m.code.toLowerCase() === c.toLowerCase());
  const hit = code ? find(code) : undefined;
  const list = code ? shown.filter((m) => m.code.toLowerCase().startsWith(code.toLowerCase())) : shown.filter((m) => m.code);
  const enter = () => {
    if (!code) return;
    setText('');
    if (!hit) { setLast({ ok: false, text: `No item has the code ${code}` }); return; }
    if (!hit.available) { setLast({ ok: false, text: `${hit.name} is sold out` }); return; }
    onAdd(hit, qty);
    setLast({ ok: true, text: `Added ${qty} × ${hit.name}` });
  };
  const press = (k: string) => {
    setLast(null);
    if (k === 'C') setText(''); else if (k === '⌫') setText((t) => t.slice(0, -1)); else if (k === '×') setText((t) => (t && !t.includes('*') ? `${t}*` : t)); else setText((t) => (t + k).slice(0, 24));
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); enter(); } };

  if (!items.some((m) => m.code)) {
    return <div className="empty"><p>Your items have no codes yet.</p>{can('menu.edit')
      ? <Link className="btn primary" to="/admin/menu?codes=1">Give every item a number</Link> : <p className="small">Ask the owner to add them under Menu.</p>}</div>;
  }
  return (
    <div className="codes">
      <div className="keypad">
        {/* inputMode none: the big keys below are the keyboard, so the phone's own doesn't cover them. */}
        <input ref={box} className="pad-in" inputMode="none" autoComplete="off" aria-label="Item code, then × and quantity" placeholder="12 × 3" value={text.replace('*', '×')}
          onChange={(e) => { setLast(null); setText(e.target.value.replace(/×/g, '*').slice(0, 24)); }} onKeyDown={onKey} disabled={disabled} />
        <div className={`pad-msg ${last ? (last.ok ? 'ok' : 'bad') : ''}`} role="status">
          {last ? last.text : hit ? `${qty} × ${hit.name} · ${rupees(hit.price * qty)}` : code ? '…' : 'Item code, × and how many'}
        </div>
        <div className="pad-keys">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '×', '0', '⌫'].map((k) => <button key={k} disabled={disabled} onClick={() => press(k)} aria-label={k === '⌫' ? 'Delete' : k === '×' ? 'Times' : k}>{k}</button>)}
          <button className="clear" disabled={disabled} onClick={() => press('C')}>C</button>
          <button className="enter" disabled={disabled || !code} onClick={enter}><T>Add</T></button>
        </div>
      </div>
      <div className="code-list">
        {list.map((m) => (
          <button key={m.id} disabled={!m.available || disabled} onClick={() => { onAdd(m, 1); setText(''); setLast({ ok: true, text: `Added 1 × ${m.name}` }); }}>
            <b>{m.code}</b><span className="grow">{m.name}</span>{qtyOf(m.id) > 0 && <span className="pill paid">{qtyOf(m.id)}</span>}<span className="small muted">{rupees(m.price)}</span>
          </button>
        ))}
        {!list.length && <div className="empty small">No code starts with {code}</div>}
      </div>
    </div>
  );
}
