import { z } from 'zod';
import { doc, setDoc, deleteDoc, writeBatch, query, where, orderBy, limit, getDocs, type WriteBatch } from 'firebase/firestore';
import { Router } from '../http.js';
import type { AppDeps } from '../index.js';
import { Row, by, newId, nowStr, one } from '../db.js';
import { badRequest, conflict, forbidden } from '../errors.js';
import { requirePerm, createLogin, staffEmail, loginKey } from '../session.js';
import { publishProfile } from '../services/guest.js';
import { ROLES, Role, canManageRole } from '../permissions.js';
import { newPassword, parse, id, paise } from '../validate.js';
import { billingSettings, subscriptionState } from '../subscription.js';
import { MAX_DEVICE_LIMIT, deviceLimit, deviceList, logoutDevice, sessionFields } from '../devices.js';
import { parseSettings, settingsSchema } from '../settings.js';
import { hasPrinter, normaliseMac, printerProblem } from '../printers.js';
import { Tenant } from '../tenant.js';

export const newQrToken = () => {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const bool = z.boolean();
/** Characters of a photo as stored (about 85 KB). The app shrinks photos to less than this; the security rules check it too. */
const IMAGE_MAX = 119_000;
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Indian GSTIN: state code, PAN, entity number, Z, check character. */
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function adminRoutes({ db, rt, app, sessions }: AppDeps) {
  const r = new Router();
  const ping = (rid: number, what: string) => { rt.emit(rid, `${what}:changed`); rt.emit(rid, 'floor:changed'); };
  const qrLink = (t: Tenant, token: string, tableId: number, label: string) => setDoc(doc(db, `qr_tokens/${token}`), { rid: t.rid, table_id: tableId, label });
  const qrUnlink = (token: string) => deleteDoc(doc(db, `qr_tokens/${token}`));

  /** Everything the POS screens need to draw tables and the menu. */
  r.get('/catalog', async (req, res) => {
    const t = req.staff!.tenant;
    const [sections, tables, categories, items, users] = await Promise.all([
      t.list('sections'), t.list('tables'), t.list('menu_categories'), t.list('menu_items', ['active', '==', 1]), t.list('users', ['active', '==', 1]),
    ]);
    res.json({
      sections: sections.sort(by('sort', 'id')),
      tables: tables.sort(by('sort', 'id')).map((x) => ({ id: x.id, section_id: x.section_id, label: x.label, seats: x.seats, active: x.active, sort: x.sort })),
      categories: categories.sort(by('sort', 'id')),
      items: items.sort(by('sort', 'id')),
      servers: users.filter((u) => ['server', 'manager', 'cashier', 'owner', 'trustee'].includes(u.role)).sort(by('name')).map((u) => ({ id: u.id, name: u.name })),
    });
  });

  // ---- Sections (clusters like Hut, AC, Garden) ----
  r.post('/sections', requirePerm('tables.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const b = parse(z.object({ name: z.string().trim().min(1).max(40), sort: z.number().int().default(0) }), req.body);
    if ((await t.list('sections')).some((s) => sameName(s.name, b.name))) throw conflict('A section with that name exists');
    const row = await t.insert('sections', { name: b.name, sort: b.sort });
    ping(t.rid, 'catalog');
    res.status(201).json(row);
  });
  r.patch('/sections/:id', requirePerm('tables.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const s = await t.must('sections', parse(id, req.params.id), 'Section');
    const b = parse(z.object({ name: z.string().trim().min(1).max(40).optional(), sort: z.number().int().optional() }), req.body);
    if (b.name && (await t.list('sections')).some((x) => x.id !== s.id && sameName(x.name, b.name!))) throw conflict('A section with that name exists');
    await t.update('sections', s.id, { name: b.name ?? s.name, sort: b.sort ?? s.sort });
    ping(t.rid, 'catalog');
    res.json(await t.find('sections', s.id));
  });
  r.delete('/sections/:id', requirePerm('tables.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const s = await t.must('sections', parse(id, req.params.id), 'Section');
    if ((await t.list('tables', ['section_id', '==', s.id])).length) throw conflict('Move or delete the tables in this section first');
    await t.remove('sections', s.id);
    ping(t.rid, 'catalog');
    res.json({ ok: true });
  });

  // ---- Tables ----
  r.post('/tables', requirePerm('tables.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const b = parse(z.object({
      sectionId: id,
      labels: z.array(z.string().trim().min(1).max(20)).min(1).max(200).optional(),
      prefix: z.string().trim().max(15).optional(),
      count: z.number().int().min(1).max(200).optional(),
      start: z.number().int().min(0).default(1),
      seats: z.number().int().min(1).max(50).default(4),
    }), req.body);
    await t.must('sections', b.sectionId, 'Section');
    const labels = b.labels ?? Array.from({ length: b.count ?? 1 }, (_, i) => `${b.prefix ?? ''}${b.start + i}`);
    const existing = await t.list('tables');
    if (labels.some((l) => existing.some((x) => sameName(x.label, l))) || new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) {
      throw conflict('One of those table names already exists');
    }
    const maxSort = Math.max(0, ...existing.map((x) => x.sort ?? 0));
    await t.tx(async (tx) => {
      labels.forEach((label, i) => {
        const token = newQrToken();
        const row = t.newDoc('tables', {
          section_id: b.sectionId, label, seats: b.seats, qr_token: token, needs_cleaning: 0, active: 1, sort: maxSort + i + 1, live_order_id: null,
        }, tx);
        tx.set(doc(db, `qr_tokens/${token}`), { rid: t.rid, table_id: row.id, label });
      });
    });
    await t.audit(req.staff!.userId, 'tables.add', 'section', b.sectionId, { labels });
    ping(t.rid, 'catalog');
    res.status(201).json({ added: labels.length });
  });
  r.patch('/tables/:id', requirePerm('tables.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const tb = await t.must('tables', parse(id, req.params.id), 'Table');
    const b = parse(z.object({
      label: z.string().trim().min(1).max(20).optional(), sectionId: id.optional(), seats: z.number().int().min(1).max(50).optional(),
      active: bool.optional(), sort: z.number().int().optional(), regenerateQr: bool.optional(),
    }), req.body);
    if (b.sectionId) await t.must('sections', b.sectionId, 'Section');
    if (b.label && (await t.list('tables')).some((x) => x.id !== tb.id && sameName(x.label, b.label!))) throw conflict('A table with that name exists');
    const token = b.regenerateQr ? newQrToken() : tb.qr_token;
    await t.update('tables', tb.id, {
      label: b.label ?? tb.label, section_id: b.sectionId ?? tb.section_id, seats: b.seats ?? tb.seats,
      active: b.active === undefined ? tb.active : +b.active, sort: b.sort ?? tb.sort, qr_token: token,
    });
    if (b.regenerateQr) await qrUnlink(tb.qr_token);
    if (b.regenerateQr || (b.label && b.label !== tb.label)) await qrLink(t, token, tb.id, b.label ?? tb.label);
    ping(t.rid, 'catalog');
    res.json(await t.find('tables', tb.id));
  });
  r.delete('/tables/:id', requirePerm('tables.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const tb = await t.must('tables', parse(id, req.params.id), 'Table');
    const used = (await t.list('orders', ['table_id', '==', tb.id]));
    if (used.length) {
      // Keep history intact: hide instead of delete.
      if (used.some((o) => ['open', 'dining_done', 'billed'].includes(o.status))) throw conflict('This table has a running order');
      await t.update('tables', tb.id, { active: 0 });
    } else {
      const [tasks, reqs] = await Promise.all([t.list('cleaning_tasks', ['table_id', '==', tb.id]), t.list('guest_requests', ['table_id', '==', tb.id])]);
      await Promise.all([...tasks.map((x) => t.remove('cleaning_tasks', x.id)), ...reqs.map((x) => t.remove('guest_requests', x.id))]);
      await t.remove('tables', tb.id);
      await qrUnlink(tb.qr_token);
    }
    await t.audit(req.staff!.userId, 'tables.remove', 'table', tb.id, { label: tb.label });
    ping(t.rid, 'catalog');
    res.json({ ok: true, archived: used.length > 0 });
  });
  r.get('/tables/qr', requirePerm('tables.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const [tables, sections] = await Promise.all([t.list('tables', ['active', '==', 1]), t.list('sections')]);
    const sec = new Map(sections.map((s) => [s.id, s]));
    res.json(tables
      .sort(by((x: Row) => sec.get(x.section_id)?.sort ?? 0, 'sort', 'id'))
      .map((x) => ({ id: x.id, label: x.label, qr_token: x.qr_token, section: sec.get(x.section_id)?.name ?? '' })));
  });

  // ---- Menu ----
  r.post('/menu/categories', requirePerm('menu.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const b = parse(z.object({ name: z.string().trim().min(1).max(40), sort: z.number().int().default(0) }), req.body);
    if ((await t.list('menu_categories')).some((c) => c.active && sameName(c.name, b.name))) throw conflict('That category exists');
    const row = await t.insert('menu_categories', { name: b.name, sort: b.sort, active: 1 });
    ping(t.rid, 'catalog');
    res.status(201).json(row);
  });
  r.patch('/menu/categories/:id', requirePerm('menu.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const c = await t.must('menu_categories', parse(id, req.params.id), 'Category');
    const b = parse(z.object({ name: z.string().trim().min(1).max(40).optional(), sort: z.number().int().optional(), active: bool.optional() }), req.body);
    if (b.name && (await t.list('menu_categories')).some((x) => x.id !== c.id && x.active && sameName(x.name, b.name!))) throw conflict('That category exists');
    await t.update('menu_categories', c.id, { name: b.name ?? c.name, sort: b.sort ?? c.sort, active: b.active === undefined ? c.active : +b.active });
    ping(t.rid, 'catalog');
    res.json(await t.find('menu_categories', c.id));
  });
  r.delete('/menu/categories/:id', requirePerm('menu.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const c = await t.must('menu_categories', parse(id, req.params.id), 'Category');
    if ((await t.list('menu_items', ['category_id', '==', c.id])).some((m) => m.active)) throw conflict('Move or delete the items in this category first');
    await t.update('menu_categories', c.id, { active: 0 });
    ping(t.rid, 'catalog');
    res.json({ ok: true });
  });

  /**
   * Food photos live next to the menu, not in it: every device keeps the whole menu in memory, but
   * fetches a photo only when it shows it (and then keeps it; `image_v` changes with the photo).
   */
  r.put('/menu/items/:id/image', requirePerm('menu.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const m = await t.must('menu_items', parse(id, req.params.id), 'Menu item');
    const b = parse(z.object({ data: z.string().max(IMAGE_MAX, 'That photo is too big').regex(/^data:image\/(jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/, 'Choose a photo (JPG or PNG)') }), req.body);
    const v = Date.now();
    await setDoc(t.ref('menu_images', m.id), { id: m.id, restaurant_id: t.rid, v, data: b.data });
    await t.update('menu_items', m.id, { image_v: v });
    ping(t.rid, 'catalog');
    res.json({ v });
  });
  r.delete('/menu/items/:id/image', requirePerm('menu.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const m = await t.must('menu_items', parse(id, req.params.id), 'Menu item');
    await t.update('menu_items', m.id, { image_v: null });
    await t.remove('menu_images', m.id);
    ping(t.rid, 'catalog');
    res.json({ ok: true });
  });

  /** Number the items 1, 2, 3… in menu order, for billing with item codes. Codes already set are kept unless `all`. */
  r.post('/menu/auto-codes', requirePerm('menu.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    // Only fills in what is missing: a code someone already uses is never changed.
    const order = new Map((await t.list('menu_categories')).filter((c) => c.active).sort(by('sort', 'id')).map((c, i) => [c.id, i]));
    const items = (await t.list('menu_items', ['active', '==', 1])).sort(by((m: Row) => order.get(m.category_id) ?? 999, 'sort', 'id'));
    const used = new Set(items.map((m) => String(m.code ?? '').toLowerCase()).filter(Boolean));
    const todo = items.filter((m) => !m.code);
    let n = 0;
    for (let i = 0; i < todo.length; i += 400) {
      const batch = writeBatch(db);
      for (const m of todo.slice(i, i + 400)) { do n++; while (used.has(String(n))); batch.update(t.ref('menu_items', m.id), { code: String(n) }); }
      await batch.commit();
    }
    await t.audit(req.staff!.userId, 'menu.codes', '', null, { items: todo.length });
    ping(t.rid, 'catalog');
    res.json({ updated: todo.length });
  });

  /** Smart Setup: many categories and items at once. Items that are already there (same name) are never doubled. */
  r.post('/menu/import', requirePerm('menu.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const b = parse(z.object({
      updatePrices: bool.default(false),
      categories: z.array(z.object({
        name: z.string().trim().min(1).max(40),
        items: z.array(z.object({
          name: z.string().trim().min(1).max(80), price: paise, isVeg: bool.default(true), code: z.string().trim().max(20).default(''),
          description: z.string().max(300).default(''), sendToKitchen: bool.default(true),
        })).max(400),
      })).min(1).max(60),
    }), req.body);
    const [cats, items] = await Promise.all([t.list('menu_categories'), t.list('menu_items', ['active', '==', 1])]);
    const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
    const catId = new Map(cats.filter((c) => c.active).map((c) => [key(c.name), c.id as number]));
    const byName = new Map(items.map((m) => [key(m.name), m]));
    let catSort = Math.max(-1, ...cats.map((c) => c.sort ?? 0)), itemSort = Math.max(-1, ...items.map((m) => m.sort ?? 0));
    const writes: ((w: WriteBatch) => void)[] = [];
    const out = { categories: 0, added: 0, updated: 0, skipped: 0 };
    for (const c of b.categories) {
      if (!c.items.length) continue;
      let cid = catId.get(key(c.name));
      if (!cid) {
        cid = newId();
        const row = { id: cid, restaurant_id: t.rid, name: c.name, sort: ++catSort, active: 1 };
        catId.set(key(c.name), cid);
        writes.push((w) => w.set(t.ref('menu_categories', row.id), row));
        out.categories++;
      }
      for (const i of c.items) {
        const have = byName.get(key(i.name));
        if (have) {
          if (b.updatePrices && have.price !== i.price && have.id) { writes.push((w) => w.update(t.ref('menu_items', have.id), { price: i.price })); out.updated++; } else out.skipped++;
          continue;
        }
        const row = {
          id: newId(), restaurant_id: t.rid, category_id: cid, name: i.name, code: i.code, description: i.description, price: i.price, is_veg: +i.isVeg,
          available: 1, is_special: 0, send_to_kitchen: +i.sendToKitchen, active: 1, sort: ++itemSort,
        };
        byName.set(key(i.name), row);
        writes.push((w) => w.set(t.ref('menu_items', row.id), row));
        out.added++;
      }
    }
    // Firestore takes at most 500 writes at a time. Running it again after a failure adds only what is missing.
    for (let i = 0; i < writes.length; i += 400) {
      const w = writeBatch(db);
      writes.slice(i, i + 400).forEach((f) => f(w));
      await w.commit();
    }
    await t.audit(req.staff!.userId, 'menu.import', '', null, out);
    ping(t.rid, 'catalog');
    res.status(201).json(out);
  });

  // No defaults here: a partial update must only touch the fields it sends.
  const itemFields = z.object({
    categoryId: id, name: z.string().trim().min(1).max(80), code: z.string().trim().max(20),
    description: z.string().max(300), price: paise, isVeg: bool, available: bool,
    isSpecial: bool, sendToKitchen: bool, sort: z.number().int(),
  });
  const itemSchema = itemFields.extend({
    code: itemFields.shape.code.default(''), description: itemFields.shape.description.default(''),
    isVeg: bool.default(true), available: bool.default(true), isSpecial: bool.default(false),
    sendToKitchen: bool.default(true), sort: z.number().int().default(0),
  });
  r.post('/menu/items', requirePerm('menu.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const b = parse(itemSchema, req.body);
    await t.must('menu_categories', b.categoryId, 'Category');
    const row = await t.insert('menu_items', {
      category_id: b.categoryId, name: b.name, code: b.code, description: b.description, price: b.price, is_veg: +b.isVeg,
      available: +b.available, is_special: +b.isSpecial, send_to_kitchen: +b.sendToKitchen, active: 1, sort: b.sort,
    });
    await t.audit(req.staff!.userId, 'menu.add', 'menu_item', row.id, { name: b.name, price: b.price });
    ping(t.rid, 'catalog');
    res.status(201).json(row);
  });
  r.patch('/menu/items/:id', async (req, res) => {
    const s = req.staff!;
    const t = s.tenant;
    const m = await t.must('menu_items', parse(id, req.params.id), 'Menu item');
    const b = parse(itemFields.partial(), req.body);
    const onlyAvailability = Object.keys(b).every((k) => k === 'available');
    if (!s.perms.has(onlyAvailability ? 'menu.availability' : 'menu.edit') && !s.perms.has('menu.edit')) throw forbidden();
    if (b.categoryId) await t.must('menu_categories', b.categoryId, 'Category');
    const v = (k: keyof typeof b, col: string) => (b[k] === undefined ? m[col] : typeof b[k] === 'boolean' ? +(b[k] as boolean) : b[k]);
    await t.update('menu_items', m.id, {
      category_id: v('categoryId', 'category_id'), name: v('name', 'name'), code: v('code', 'code'), description: v('description', 'description'),
      price: v('price', 'price'), is_veg: v('isVeg', 'is_veg'), available: v('available', 'available'), is_special: v('isSpecial', 'is_special'),
      send_to_kitchen: v('sendToKitchen', 'send_to_kitchen'), sort: v('sort', 'sort'),
    });
    if (b.price !== undefined && b.price !== m.price) await t.audit(s.userId, 'menu.price', 'menu_item', m.id, { name: m.name, from: m.price, to: b.price });
    ping(t.rid, 'catalog');
    res.json(await t.find('menu_items', m.id));
  });
  r.delete('/menu/items/:id', requirePerm('menu.edit'), async (req, res) => {
    const t = req.staff!.tenant;
    const m = await t.must('menu_items', parse(id, req.params.id), 'Menu item');
    await t.update('menu_items', m.id, { active: 0, image_v: null });
    if (m.image_v) await t.remove('menu_images', m.id);
    await t.audit(req.staff!.userId, 'menu.remove', 'menu_item', m.id, { name: m.name });
    ping(t.rid, 'catalog');
    res.json({ ok: true });
  });

  // ---- Staff ----
  const ROLE_ORDER: string[] = [...ROLES];
  r.get('/staff', requirePerm('staff.view'), async (req, res) => {
    const users = await req.staff!.tenant.list('users');
    res.json(users.sort(by((u: Row) => -u.active, (u: Row) => ROLE_ORDER.indexOf(u.role), 'name'))
      .map((u) => ({ id: u.id, username: u.username, name: u.name, role: u.role, phone: u.phone, email: u.email ?? '', active: u.active, created_at: u.created_at })));
  });
  r.post('/staff', requirePerm('staff.edit'), async (req, res) => {
    const s = req.staff!;
    const t = s.tenant;
    const b = parse(z.object({
      name: z.string().trim().min(1).max(60), username: z.string().trim().regex(/^[A-Za-z0-9._-]{3,40}$/, '3-40 letters, numbers, dots or dashes'),
      role: z.enum(ROLES), password: newPassword, phone: z.string().max(20).default(''), email: z.string().max(120).default(''),
    }), req.body);
    if (!canManageRole(s.role, b.role)) throw forbidden(`You can't create a ${b.role}`);
    const id = await addStaff(app, db, t.rid, s.code, b);
    await t.audit(s.userId, 'staff.add', 'user', id, { username: b.username, role: b.role });
    res.status(201).json({ id });
  });
  r.patch('/staff/:id', requirePerm('staff.edit'), async (req, res) => {
    const s = req.staff!;
    const t = s.tenant;
    const u = await t.must('users', parse(id, req.params.id), 'Staff member');
    const b = parse(z.object({
      name: z.string().trim().min(1).max(60).optional(), role: z.enum(ROLES).optional(), phone: z.string().max(20).optional(), email: z.string().max(120).optional(),
      active: bool.optional(), password: newPassword.optional(),
    }), req.body);
    if (!canManageRole(s.role, u.role as Role) || (b.role && !canManageRole(s.role, b.role))) throw forbidden();
    if (u.id === s.userId && (b.active === false || (b.role && b.role !== u.role))) throw badRequest("You can't disable yourself or change your own role");
    if (u.role === 'owner' && (b.active === false || (b.role && b.role !== 'owner'))) {
      const owners = (await t.list('users', ['role', '==', 'owner'])).filter((x) => x.active).length;
      if (owners <= 1) throw conflict('A restaurant needs at least one active owner');
    }
    await updateStaff(app, db, t.rid, s.code, u, b);
    await t.audit(s.userId, 'staff.update', 'user', u.id, { ...b, password: b.password ? '***' : undefined });
    res.json({ ok: true });
  });

  /** Where a staff member is signed in. Whoever may edit them may also log those devices out. */
  const managed = async (req: Parameters<Parameters<typeof r.get>[1]>[0]) => {
    const u = await req.staff!.tenant.must('users', parse(id, req.params.id), 'Staff member');
    if (!canManageRole(req.staff!.role, u.role as Role)) throw forbidden();
    return u;
  };
  r.get('/staff/:id/devices', requirePerm('staff.edit'), async (req, res) => {
    const u = await managed(req);
    const m = await one(doc(db, `members/${u.auth_uid}`));
    // No list yet: signed in before device limits existed.
    res.json({ tracked: !!m?.session_times, devices: deviceList(m, sessions.deviceId) });
  });
  r.post('/staff/:id/devices/logout', requirePerm('staff.edit'), async (req, res) => {
    const u = await managed(req);
    const b = parse(z.object({ deviceId: z.string().max(40).optional() }), req.body);
    if (u.id === req.staff!.userId) throw badRequest('Use My account for your own devices');
    await logoutDevice(db, u.auth_uid, b.deviceId);
    await req.staff!.tenant.audit(req.staff!.userId, 'device.logout', 'user', u.id, { all: !b.deviceId });
    res.json({ ok: true });
  });
  r.get('/security', requirePerm('settings.edit'), async (req, res) => {
    res.json({ deviceLimit: deviceLimit(await req.staff!.tenant.restaurant()), max: MAX_DEVICE_LIMIT, canEdit: req.staff!.role === 'owner' && !!req.staff!.userId });
  });
  r.put('/security', requirePerm('settings.edit'), async (req, res) => {
    const s = req.staff!;
    if (s.role !== 'owner' || !s.userId) throw forbidden('Only the owner can change how many devices a login may use');
    const b = parse(z.object({ deviceLimit: z.number().int().min(1).max(MAX_DEVICE_LIMIT) }), req.body);
    await s.tenant.updateRestaurant({ device_limit: b.deviceLimit });
    await s.tenant.audit(s.userId, 'security.deviceLimit', 'restaurant', s.rid, { deviceLimit: b.deviceLimit });
    res.json({ ok: true });
  });

  // ---- Settings ----
  r.get('/settings', requirePerm('settings.edit'), async (req, res) => {
    const rest = await req.staff!.tenant.restaurant();
    res.json({ name: rest.name, address: rest.address, phone: rest.phone, gstin: rest.gstin, settings: parseSettings(rest.settings) });
  });
  r.put('/settings', requirePerm('settings.edit'), async (req, res) => {
    const s = req.staff!;
    const b = parse(z.object({
      name: z.string().trim().min(2).max(100), address: z.string().max(300), phone: z.string().max(30),
      gstin: z.string().trim().max(20).transform((v) => v.toUpperCase())
        .refine((v) => v === '' || GSTIN_RE.test(v), 'GSTIN should be 15 characters, like 37ABCDE1234F1Z5'),
      settings: settingsSchema,
    }), req.body);
    if (['regular5', 'regular18', 'composition'].includes(b.settings.gstType) && !b.gstin) throw badRequest('Enter the GSTIN: it must be printed on GST bills');
    // A running Stall plan covers billing without tables. Restaurants on any other plan, on trial or without one are not affected.
    const now = await s.tenant.restaurant();
    if (b.settings.businessMode === 'restaurant' && parseSettings(now.settings).businessMode === 'counter' && subscriptionState(now).status === 'active'
      && (await billingSettings(db)).plans.find((p) => p.id === now.plan_id)?.for === 'counter') {
      throw badRequest('Tables and the kitchen screen need the Restaurant plan. Choose it under Subscription; the days you already paid for are kept.');
    }
    for (const k of ['kotPrinter', 'billPrinter'] as const) {
      const p = b.settings[k];
      if (!p) continue;
      const clean = { host: p.host.trim(), mac: p.mac.trim() };
      const problem = printerProblem(clean);
      if (problem) throw badRequest(`${k === 'kotPrinter' ? 'Kitchen' : 'Bill'} printer: ${problem}`);
      b.settings[k] = hasPrinter({ ...p, ...clean }) ? { host: clean.host, port: p.port, mac: normaliseMac(clean.mac) } : null;
    }
    await s.tenant.updateRestaurant({ name: b.name, address: b.address, phone: b.phone, gstin: b.gstin, settings: JSON.stringify(b.settings) });
    await publishProfile(db, s.rid, await s.tenant.restaurant());
    await s.tenant.audit(s.userId, 'settings.update', 'restaurant', s.rid);
    rt.emit(s.rid, 'settings:changed');
    res.json({ ok: true });
  });

  r.get('/audit', requirePerm('audit.view'), async (req, res) => {
    const t = req.staff!.tenant;
    const before = req.query.before ? parse(id, req.query.before) : Number.MAX_SAFE_INTEGER;
    const snap = await getDocs(query(t.col('audit_log'), where('id', '<', before), orderBy('id', 'desc'), limit(100)));
    const rows: Row[] = snap.docs.map((d) => ({ ...d.data(), d: safeJson(d.data().details) }));
    // Names instead of numbers: which table / parcel / bill / person each line is about.
    const orderIds = new Set<number>();
    const billIds = new Set<number>();
    for (const a of rows) {
      if (a.entity === 'order' && a.entity_id) orderIds.add(a.entity_id);
      if (typeof a.d.orderId === 'number') orderIds.add(a.d.orderId);
      if (a.entity === 'bill' && a.entity_id) billIds.add(a.entity_id);
    }
    const byIds = async (c: 'orders' | 'bills', ids: Set<number>) => {
      const list = [...ids];
      const chunks = [];
      for (let i = 0; i < list.length; i += 30) chunks.push(list.slice(i, i + 30));
      // Someone allowed to see the log but not bills still gets the log, just without those names.
      const found = (await Promise.all(chunks.map((ch) => t.list(c, ['id', 'in', ch]).catch(() => [] as Row[])))).flat();
      return new Map(found.map((x) => [x.id, x]));
    };
    const [tables, ordersById, billsById, users] = await Promise.all([t.list('tables'), byIds('orders', orderIds), byIds('bills', billIds), t.userMap()]);
    const tableLabel = new Map(tables.map((x) => [x.id, x.label]));
    const placeOf = (o: Row | undefined) => {
      if (!o) return null;
      if (o.order_type === 'dine_in') return `Table ${tableLabel.get(o.table_id) ?? o.table_label ?? '?'}`;
      return `${o.order_type === 'takeaway' ? 'Parcel' : 'Delivery'} #${o.order_no ?? o.id}`;
    };
    res.json(rows.map(({ d, ...a }) => {
      let where: string | null = null;
      if (a.entity === 'order') where = placeOf(ordersById.get(a.entity_id));
      else if (typeof d.orderId === 'number') where = placeOf(ordersById.get(d.orderId));
      else if (a.entity === 'bill') {
        const b = billsById.get(a.entity_id);
        where = b ? (b.table_label ? `Table ${b.table_label}` : b.order_type === 'takeaway' ? 'Parcel' : b.order_type === 'delivery' ? 'Delivery' : null) : null;
      }
      if (!where && a.action === 'order.create' && d.tableId) where = `Table ${tableLabel.get(d.tableId) ?? '?'}`;
      const person = a.entity === 'user' && a.entity_id ? users.get(a.entity_id)?.name ?? null : null;
      return { ...a, user_name: users.get(a.user_id)?.name ?? null, where, person };
    }));
  });

  return r;
}

type StaffInput = { name: string; username: string; role: string; password: string; phone?: string; email?: string };

/**
 * A staff member is three linked records:
 *   restaurants/{rid}/users/{id}   profile shown in the app
 *   members/{authUid}              what security rules check (restaurant, role, active)
 *   logins/{CODE}_{username}       turns code + username into the Firebase login
 */
/** `existing`: a login the person already made (self sign-up), instead of creating a new one. */
export async function addStaff(app: AppDeps['app'], db: AppDeps['db'], rid: number, code: string, b: StaffInput, uidOverride?: number,
  existing?: { uid: string; email: string }) {
  if (await one(doc(db, `logins/${loginKey(code, b.username)}`))) throw conflict('That username is taken in this restaurant');
  const email = existing?.email ?? staffEmail(code, b.username, 1);
  const authUid = existing?.uid ?? await createLogin(app, email, b.password);
  const id = uidOverride ?? Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const batch = writeBatch(db);
  const rest = await one(doc(db, `restaurants/${rid}`));
  writeStaff(batch, db, rid, code, b, { id, authUid, email, devices: rest && deviceLimit(rest) !== null ? sessionFields([]) : undefined });
  await batch.commit();
  return id;
}

/** A person's three records: the staff entry, what their login may do, and how their username finds it. */
export function writeStaff(batch: WriteBatch, db: AppDeps['db'], rid: number, code: string, b: Omit<StaffInput, 'password'>,
  { id, authUid, email, devices }: { id: number; authUid: string; email: string; devices?: ReturnType<typeof sessionFields> }) {
  batch.set(doc(db, `restaurants/${rid}/users/${id}`), {
    id, restaurant_id: rid, username: b.username, username_lc: b.username.toLowerCase(), name: b.name, role: b.role, phone: b.phone ?? '',
    email: b.email ?? '', active: 1, auth_uid: authUid, login_version: 1, lang: '', last_login_at: null, created_at: nowStr(),
  });
  batch.set(doc(db, `members/${authUid}`), { rid, user_id: id, role: b.role, name: b.name, active: 1, ...devices });
  batch.set(doc(db, `logins/${loginKey(code, b.username)}`), { email, rid, user_id: id });
}

/** Name/role/active changes, and owner password resets (a fresh login replaces the old one). */
export async function updateStaff(app: AppDeps['app'], db: AppDeps['db'], rid: number, code: string, u: Row,
  b: { name?: string; role?: string; phone?: string; email?: string; active?: boolean; password?: string }) {
  const name = b.name ?? u.name;
  const role = b.role ?? u.role;
  const active = b.active === undefined ? u.active : +b.active;
  let authUid = u.auth_uid;
  let version = u.login_version ?? 1;
  const batch = writeBatch(db);
  if (b.password) {
    version += 1;
    const email = staffEmail(code, u.username, version);
    authUid = await createLogin(app, email, b.password);
    batch.update(doc(db, `members/${u.auth_uid}`), { active: 0 });
    batch.set(doc(db, `logins/${loginKey(code, u.username)}`), { email, rid, user_id: u.id });
  }
  const member = { rid, user_id: u.id, role, name, active };
  // A new password means a new login, signed in nowhere yet. Otherwise keep the devices it is signed in on.
  const listed = b.password ? !!(await one(doc(db, `members/${u.auth_uid}`)))?.session_times : false;
  if (b.password) batch.set(doc(db, `members/${authUid}`), { ...member, ...(listed ? sessionFields([]) : {}) });
  else batch.update(doc(db, `members/${authUid}`), member);
  batch.update(doc(db, `restaurants/${rid}/users/${u.id}`), {
    name, role, phone: b.phone ?? u.phone, email: b.email ?? u.email ?? '', active, auth_uid: authUid, login_version: version,
  });
  await batch.commit();
}

function safeJson(s: unknown): Row {
  try { const v = typeof s === 'string' ? JSON.parse(s) : s; return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
