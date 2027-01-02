import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useCatalog } from '../catalog';
import { useSession } from '../session';
import { Loading, Modal, useAction, VegMark } from '../ui';
import { rupees, toPaise } from '../format';
import { Icon } from '../icons';
import { shrinkPhoto } from '../images';
import { FoodPhoto } from '../MenuPicker';
import type { MenuItem, Category } from '../types';

export default function MenuAdmin() {
  const { catalog, reload } = useCatalog();
  const { can, me } = useSession();
  const [params, setParams] = useSearchParams();
  const [codes, setCodes] = useState(params.get('codes') === '1');
  useEffect(() => { if (params.has('codes')) setParams({}, { replace: true }); /* eslint-disable-next-line */ }, []);
  const full = can('menu.edit');
  const { run } = useAction();
  const [edit, setEdit] = useState<Partial<MenuItem> | null>(null);
  const [catEdit, setCatEdit] = useState<Partial<Category> | null>(null);
  const [q, setQ] = useState('');
  const [onlySpecials, setOnlySpecials] = useState(false);
  if (!catalog) return <Loading />;
  const specialCount = catalog.items.filter((m) => m.is_special).length;
  const patch = (id: number, body: object) => run(async () => { await api.patch(`/menu/items/${id}`, body); await reload(); });
  const term = q.trim().toLowerCase();
  return (
    <div className="page">
      <div className="page-head">
        <h1>Menu</h1>
        <input style={{ width: 200 }} placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className={`btn ${onlySpecials ? 'special-on' : ''}`} onClick={() => setOnlySpecials(!onlySpecials)} title="Show only today's specials">
          ★ Specials ({specialCount})
        </button>
        {full && me?.user.id !== 0 && <Link className="btn" to="/setup"><Icon name="wand" size={16} />Smart Setup</Link>}
        {full && catalog.items.length > 0 && <button className="btn" onClick={() => setCodes(true)}><Icon name="keypad" size={16} />Item codes</button>}
        {full && <button className="btn" onClick={() => setCatEdit({})}>+ Category</button>}
        {full && <button className="btn primary" onClick={() => setEdit({ category_id: catalog.categories[0]?.id, is_veg: 1, available: 1, send_to_kitchen: 1 })}>+ Item</button>}
      </div>
      {!full && <div className="card pad small muted" style={{ marginBottom: 12 }}>Tap “Available” to mark a dish sold out for today.</div>}
      {full && <div className="card pad small muted" style={{ marginBottom: 12 }}>
        <span>Tap the square next to a dish to add its photo.</span> Tap <b>☆ Special</b> on a dish to make it today's special (it turns orange). Servers find all specials under
        <b> ★ Today's specials</b> on the order screen, and guests see them at the top of the QR menu. Tap again to remove.
      </div>}
      {onlySpecials && !specialCount && <div className="card pad muted" style={{ marginBottom: 12 }}>No specials yet. Tap ☆ Special next to a dish to add one.</div>}
      {catalog.categories.filter((c) => c.active).map((c) => {
        const items = catalog.items.filter((m) => m.category_id === c.id && (!term || m.name.toLowerCase().includes(term)) && (!onlySpecials || m.is_special));
        if ((term || onlySpecials) && !items.length) return null;
        return (
          <div key={c.id} className="card" style={{ marginBottom: 12 }}>
            <div className="row between" style={{ padding: '10px 12px', borderBottom: '1px solid var(--line)' }}>
              <h2>{c.name} <span className="faint small">({items.length})</span></h2>
              {full && <button className="btn sm ghost" onClick={() => setCatEdit(c)}>Edit</button>}
            </div>
            <div className="table-wrap"><table className={`list menu-rows ${full ? 'full' : ''}`}>
              <tbody>{items.map((m) => (
                <tr key={m.id}>
                  {full && <td style={{ width: 60 }}><PhotoPick rid={me?.restaurant.id} item={m} onDone={reload} /></td>}
                  <td style={{ width: 24 }}><VegMark veg={m.is_veg} /></td>
                  <td><b>{m.name}</b>{m.code && <span className="faint small"> · {m.code}</span>}{m.is_special && !full ? <span className="pill" style={{ marginLeft: 6, color: '#b45309' }}>★ Special</span> : null}{!m.send_to_kitchen && <span className="pill" style={{ marginLeft: 6 }}>No KOT</span>}</td>
                  <td className="r">{rupees(m.price)}</td>
                  <td className="r"><label className="check" style={{ justifyContent: 'flex-end' }}><input type="checkbox" checked={!!m.available} onChange={(e) => patch(m.id, { available: e.target.checked })} />Available</label></td>
                  {full && <td className="r" style={{ width: 200, whiteSpace: 'nowrap' }}>
                    <button className={`btn sm ${m.is_special ? 'special-on' : 'ghost'}`} aria-pressed={!!m.is_special}
                      title={m.is_special ? "Today's special: tap to remove" : "Make this today's special"}
                      onClick={() => patch(m.id, { isSpecial: !m.is_special })}>{m.is_special ? '★ Special' : '☆ Special'}</button>{' '}
                    <button className="btn sm" onClick={() => setEdit(m)}>Edit</button>
                  </td>}
                </tr>
              ))}</tbody>
            </table></div>
            {!items.length && <div className="empty small">No items</div>}
          </div>
        );
      })}
      {edit && <ItemModal item={edit} categories={catalog.categories.filter((c) => c.active)} onClose={() => setEdit(null)} onSaved={async () => { await reload(); setEdit(null); }} />}
      {codes && <CodesModal onClose={() => setCodes(false)} onDone={async () => { await reload(); setCodes(false); }} />}
      {catEdit && <CategoryModal cat={catEdit} onClose={() => setCatEdit(null)} onSaved={async () => { await reload(); setCatEdit(null); }} />}
    </div>
  );
}

/** The dish's picture in the list: tap it to take or choose a photo. */
function PhotoPick({ rid, item, onDone }: { rid: number | undefined; item: MenuItem; onDone: () => Promise<unknown> }) {
  const { run, busy } = useAction();
  const pick = (f: File | undefined) => f && run(async () => { await api.put(`/menu/items/${item.id}/image`, { data: await shrinkPhoto(f) }); await onDone(); }, 'Photo saved');
  return (
    <label title={item.image_v ? 'Change photo' : 'Add photo'} style={{ cursor: 'pointer', position: 'relative', opacity: busy ? .5 : 1 }}>
      {item.image_v ? <FoodPhoto rid={rid} item={item} className="thumb" /> : <span className="photo thumb" style={{ color: 'var(--ink-3)', border: '1px dashed var(--line)' }}><Icon name="camera" size={20} /></span>}
      <input type="file" accept="image/*" aria-label={`Photo of ${item.name}`} disabled={busy} style={{ position: 'absolute', opacity: 0, width: 1, height: 1, minHeight: 0, padding: 0 }} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
  );
}

function CodesModal({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const { run, busy } = useAction();
  const go = () => run(async () => { await api.post('/menu/auto-codes'); await onDone(); }, 'Codes are ready');
  return (
    <Modal title="Item codes" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={go}>Number items without a code</button></>}>
      <div>Each item without a code gets a number in menu order: 1, 2, 3… Codes you already set stay as they are. On the billing screen choose <b>Codes</b>, type <b>12 × 3</b> and press Add.</div>
      <div className="small muted">You can change any code under Edit. Codes can also be letters or a barcode number.</div>
    </Modal>
  );
}

function ItemModal({ item, categories, onClose, onSaved }: { item: Partial<MenuItem>; categories: Category[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    name: item.name ?? '', code: item.code ?? '', description: item.description ?? '', price: item.price != null ? String(item.price / 100) : '',
    categoryId: item.category_id ?? categories[0]?.id, isVeg: !!item.is_veg, available: item.available !== 0, isSpecial: !!item.is_special,
    sendToKitchen: item.send_to_kitchen !== 0,
  });
  const { me } = useSession();
  const [pic, setPic] = useState<string | null>(null);
  const [noPic, setNoPic] = useState(false);
  const { run, busy } = useAction();
  const save = () => run(async () => {
    const body = { ...f, price: toPaise(f.price), categoryId: Number(f.categoryId) };
    let id = item.id;
    if (id) await api.patch(`/menu/items/${id}`, body); else id = (await api.post<{ id: number }>('/menu/items', body)).id;
    if (pic) await api.put(`/menu/items/${id}/image`, { data: pic }); else if (noPic && item.image_v) await api.del(`/menu/items/${id}/image`);
    onSaved();
  }, 'Saved');
  const remove = () => confirm(`Remove ${item.name} from the menu?`) && run(async () => { await api.del(`/menu/items/${item.id}`); onSaved(); }, 'Removed');
  return (
    <Modal title={item.id ? 'Edit item' : 'New item'} onClose={onClose} footer={<>
      {item.id && <button className="btn danger" onClick={remove}>Remove</button>}
      <span className="grow" /><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || !f.name || f.price === ''} onClick={save}>Save</button>
    </>}>
      <label>Name<input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></label>
      <div className="row">
        <label className="grow">Price (₹)<input inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></label>
        <label style={{ width: 120 }}>Short code<input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} placeholder="e.g. PBM" /></label>
      </div>
      <label>Category<select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: Number(e.target.value) })}>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <div className="row">
        <div style={{ width: 112 }}>{pic ? <div className="photo" style={{ borderRadius: 8 }}><img src={pic} alt="" /></div> : <div style={{ borderRadius: 8, overflow: 'hidden' }}><FoodPhoto rid={me?.restaurant.id} item={{ id: item.id ?? 0, name: f.name || 'New', image_v: noPic ? null : item.image_v }} /></div>}</div>
        <div className="stack grow" style={{ gap: 6, justifyItems: 'start' }}>
          <label className="btn sm" style={{ display: 'inline-flex' }}><Icon name="camera" size={16} />{pic || (item.image_v && !noPic) ? 'Change photo' : 'Add photo'}
            <input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void run(async () => { setPic(await shrinkPhoto(file)); setNoPic(false); }); }} /></label>
          {(pic || (item.image_v && !noPic)) && <button className="btn sm ghost danger" onClick={() => { setPic(null); setNoPic(true); }}>Remove photo</button>}
          <span className="small muted">Shown on picture billing, the touch screen and the guest QR menu.</span>
        </div>
      </div>
      <label>Description (shown on QR menu)<textarea rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={f.isVeg} onChange={(e) => setF({ ...f, isVeg: e.target.checked })} />Vegetarian</label>
      <label className="check"><input type="checkbox" checked={f.sendToKitchen} onChange={(e) => setF({ ...f, sendToKitchen: e.target.checked })} />Send to kitchen (untick for water bottles, soft drinks)</label>
      <label className="check"><input type="checkbox" checked={f.isSpecial} onChange={(e) => setF({ ...f, isSpecial: e.target.checked })} />Today's special</label>
      <label className="check"><input type="checkbox" checked={f.available} onChange={(e) => setF({ ...f, available: e.target.checked })} />Available</label>
    </Modal>
  );
}

function CategoryModal({ cat, onClose, onSaved }: { cat: Partial<Category>; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(cat.name ?? '');
  const [sort, setSort] = useState(String(cat.sort ?? 0));
  const { run, busy } = useAction();
  const save = () => run(async () => {
    if (cat.id) await api.patch(`/menu/categories/${cat.id}`, { name, sort: Number(sort) }); else await api.post('/menu/categories', { name, sort: Number(sort) });
    onSaved();
  }, 'Saved');
  return (
    <Modal title={cat.id ? 'Edit category' : 'New category'} onClose={onClose} footer={<>
      {cat.id && <button className="btn danger" onClick={() => run(async () => { await api.del(`/menu/categories/${cat.id}`); onSaved(); }, 'Removed')}>Remove</button>}
      <span className="grow" /><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name} onClick={save}>Save</button>
    </>}>
      <label>Name<input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
      <label>Order (lower shows first)<input inputMode="numeric" value={sort} onChange={(e) => setSort(e.target.value)} /></label>
    </Modal>
  );
}
