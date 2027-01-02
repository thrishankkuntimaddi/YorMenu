import { describe, it, expect } from 'vitest';
import { doc, getDoc, getDocs, collection, setDoc } from 'firebase/firestore';
import { setup, device } from './helpers.js';
import { billCode, parseBillQuery } from '../src/core/billId.js';

const denied = { code: 'permission-denied' };
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
type S = Awaited<ReturnType<typeof setup>>;
const quick = (d: Awaited<ReturnType<S['login']>>, s: S, name: string, qty = 1, more: object = {}) =>
  d.post('/api/quick-bill', { items: [{ menuItemId: s.itemId(s.a.rid, name), qty }], method: 'cash', ...more });

describe('bill ID', () => {
  it('reads what people type', () => {
    expect(billCode({ business_date: '2027-01-02', bill_no: 152 })).toBe('270102-152');
    expect(parseBillQuery('270102-152')).toEqual({ billNo: 152, date: '2027-01-02' });
    expect(parseBillQuery('#152')).toEqual({ billNo: 152 });
    expect(parseBillQuery('ad-152', 'AD-')).toEqual({ billNo: 152 });
    expect(parseBillQuery('Ravi')).toEqual({});
  });

  it('finds bills by ID, number, from–to, phone, name, amount and payment', async () => {
    const s = await setup();
    const c = await s.login('AAA', 'owner', 'owner123');
    const made: any[] = [];
    for (const [item, more] of [['Paneer 65', { customerName: 'Sita', customerPhone: '9000011111' }], ['Coke', { method: 'upi' }], ['Butter Naan', {}]] as const) {
      const r = await quick(c, s, item, 1, more);
      expect(r.status).toBe(201);
      made.push(r.body.bill);
    }
    const nos = async (qs: string) => { const r = await c.get(`/api/bills?${qs}`); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.map((b: any) => b.bill_no); };
    expect(made[0].bill_code).toMatch(/^\d{6}-1$/);
    expect(await nos(`q=${made[1].bill_code}`)).toEqual([2]);
    expect(await nos(`q=000101-2`)).toEqual([]);
    expect(await nos('q=3')).toEqual([3]);
    expect(await nos('q=9000011111')).toEqual([1]);
    expect(await nos('q=sita')).toEqual([1]);
    expect(await nos('noFrom=2&noTo=3')).toEqual([3, 2]);
    expect(await nos('noFrom=2')).toEqual([2]);
    expect(await nos('method=upi')).toEqual([2]);
    expect((await c.get('/api/bills?noFrom=3&noTo=1')).status).toBe(400);
    const rs = made[0].grand_total / 100;
    expect(await nos(`min=${rs}&max=${rs}`)).toEqual([1]);

    // The ID is on the bill itself, and on every row of the bill-wise report.
    expect((await c.get(`/api/bills/${made[0].id}/ticket`)).body.billId).toBe(made[0].bill_code);
    const rep = (await c.get('/api/reports/bills')).body;
    expect((rep.rows ?? rep).map((b: any) => b.bill_id)).toEqual(made.map((b) => b.bill_code));
    const x = await c.get('/api/reports/export?period=day&format=xlsx');
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await x.file!.blob.arrayBuffer());
    const sheet = wb.getWorksheet('Bill items')!;
    expect(sheet.rowCount).toBe(4);
    expect(sheet.getRow(2).getCell(1).value).toBe(made[0].bill_code);
    expect(sheet.getRow(2).getCell(4).value).toBe('Paneer 65');
  });
});

describe('food photos', () => {
  it('owner adds one, guests see it, a server cannot change it, and rubbish is refused', async () => {
    const s = await setup();
    const owner = await s.login('AAA', 'owner', 'owner123');
    const id = s.itemId(s.a.rid, 'Paneer 65');
    const up = await owner.put(`/api/menu/items/${id}/image`, { data: PNG });
    expect(up.status).toBe(200);
    expect((await owner.get('/api/catalog')).body.items.find((i: any) => i.id === id).image_v).toBe(up.body.v);
    const img = await s.anon.get(`/api/public/images/${s.a.rid}/${id}`);
    expect(img.body).toEqual({ v: up.body.v, data: PNG });
    const qr = (await owner.get('/api/tables/qr')).body[0];
    expect((await s.anon.get(`/api/public/t/${qr.qr_token}`)).body.items.find((i: any) => i.id === id).image_v).toBe(up.body.v);

    expect((await owner.put(`/api/menu/items/${id}/image`, { data: 'data:text/html;base64,PGI+' })).status).toBe(400);
    expect((await owner.put(`/api/menu/items/${id}/image`, { data: `data:image/png;base64,${'A'.repeat(130_000)}` })).status).toBe(400);
    const server = await s.login('AAA', 'server1', 'server123');
    expect((await server.put(`/api/menu/items/${id}/image`, { data: PNG })).status).toBe(403);
    const ref = (d: typeof server) => doc(d.db, `restaurants/${s.a.rid}/menu_images/${id}`);
    await expect(setDoc(ref(server), { id, v: 1, data: PNG })).rejects.toMatchObject(denied);
    await expect(setDoc(ref(owner), { id, v: 1, data: 'javascript:alert(1)' })).rejects.toMatchObject(denied);
    expect((await owner.del(`/api/menu/items/${id}/image`)).status).toBe(200);
    expect((await s.anon.get(`/api/public/images/${s.a.rid}/${id}`)).status).toBe(404);
  });
});

describe('smart setup', () => {
  it('adds a whole menu once, updates prices when asked, and numbers the items', async () => {
    const s = await setup();
    const owner = await s.login('AAA', 'owner', 'owner123');
    const before = (await owner.get('/api/catalog')).body.items.length;
    const menu = { categories: [
      { name: 'Tiffins', items: [{ name: 'Idli', price: 4000 }, { name: 'Dosa', price: 6000, code: '77' }] },
      { name: 'beverages', items: [{ name: 'coke', price: 4500, sendToKitchen: false }, { name: 'Tea', price: 1500 }] },
    ] };
    const r = await owner.post('/api/menu/import', menu);
    expect(r.body).toEqual({ categories: 1, added: 3, updated: 0, skipped: 1 });
    expect((await owner.post('/api/menu/import', menu)).body).toMatchObject({ added: 0, skipped: 4 });
    expect((await owner.post('/api/menu/import', { ...menu, updatePrices: true })).body).toMatchObject({ added: 0, updated: 1 });
    let items = (await owner.get('/api/catalog')).body.items;
    expect(items).toHaveLength(before + 3);
    expect(items.find((i: any) => i.name === 'Coke').price).toBe(4500);

    await owner.post('/api/menu/auto-codes');
    items = (await owner.get('/api/catalog')).body.items;
    expect(items.find((i: any) => i.name === 'Dosa').code).toBe('77');
    expect(new Set(items.map((i: any) => i.code)).size).toBe(items.length);
    const server = await s.login('AAA', 'server1', 'server123');
    expect((await server.post('/api/menu/import', menu)).status).toBe(403);
  });

  it('works for a menu bigger than one Firestore write', async () => {
    const s = await setup();
    const owner = await s.login('BBB', 'owner', 'owner123');
    const big = Array.from({ length: 3 }, (_, c) => ({ name: `Cat ${c}`, items: Array.from({ length: 200 }, (_x, i) => ({ name: `Dish ${c}-${i}`, price: 100 * (i + 1) })) }));
    expect((await owner.post('/api/menu/import', { categories: big })).body).toMatchObject({ categories: 3, added: 600 });
  });
});

describe('customer touch screen', () => {
  const open = async (s: S) => {
    const owner = await s.login('AAA', 'owner', 'owner123');
    expect((await owner.post('/api/staff', { name: 'Front screen', username: 'screen1', role: 'kiosk', password: 'screen123' })).status).toBe(201);
    return { owner, kiosk: await s.login('AAA', 'screen1', 'screen123') };
  };

  it('orders go to the kitchen and are billed at the counter', async () => {
    const s = await setup();
    const { owner, kiosk } = await open(s);
    const tables = (await kiosk.get('/api/kiosk/tables')).body;
    const t = tables.find((x: any) => x.label === 'Hut2');
    const eat = await kiosk.post('/api/kiosk/orders', { type: 'dine_in', tableId: t.id, items: [{ menuItemId: s.itemId(s.a.rid, 'Paneer 65'), qty: 2 }] });
    expect(eat.status, JSON.stringify(eat.body)).toBe(201);
    expect(eat.body).toMatchObject({ where: 'Table Hut2', total: expect.any(Number), kot: { items: [{ name: 'Paneer 65', qty: 2 }] } });
    expect((await kiosk.get('/api/kiosk/tables')).body.some((x: any) => x.id === t.id)).toBe(false);
    const away = await kiosk.post('/api/kiosk/orders', { type: 'takeaway', customerName: 'Sita', items: [{ menuItemId: s.itemId(s.a.rid, 'Coke'), qty: 1 }] });
    expect(away.body.token).toBeGreaterThan(0);
    expect((await owner.get('/api/kitchen')).status).toBe(200);

    const waiting = (await owner.get('/api/waiting-orders')).body;
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ id: away.body.orderId, kiosk: true, customer_name: 'Sita' });
    const paid = await owner.post(`/api/waiting-orders/${away.body.orderId}/bill`, { method: 'upi' });
    expect(paid.body.bill).toMatchObject({ status: 'paid' });
    expect((await owner.get('/api/waiting-orders')).body).toHaveLength(0);
  });

  it('a sold-out dish leaves no empty order behind', async () => {
    const s = await setup();
    const { owner, kiosk } = await open(s);
    const id = s.itemId(s.a.rid, 'Coke');
    await owner.patch(`/api/menu/items/${id}`, { available: false });
    const t = (await kiosk.get('/api/kiosk/tables')).body[0];
    expect((await kiosk.post('/api/kiosk/orders', { type: 'dine_in', tableId: t.id, items: [{ menuItemId: id, qty: 1 }] })).status).toBe(409);
    expect((await kiosk.get('/api/kiosk/tables')).body.some((x: any) => x.id === t.id)).toBe(true);
  });

  it('can do nothing else, even with a changed app', async () => {
    const s = await setup();
    const { owner, kiosk } = await open(s);
    await quick(owner, s, 'Coke');
    for (const url of ['/api/bills', '/api/reports/summary', '/api/staff', '/api/floor', '/api/settings']) expect((await kiosk.get(url)).status, url).toBe(403);
    expect((await quick(kiosk, s, 'Coke')).status).toBe(403);
    await expect(getDocs(collection(kiosk.db, `restaurants/${s.a.rid}/bills`))).rejects.toMatchObject(denied);
    await expect(getDocs(collection(kiosk.db, `restaurants/${s.a.rid}/orders`))).rejects.toMatchObject(denied);
    await expect(getDoc(doc(kiosk.db, `restaurants/${s.a.rid}/guest_requests/1`))).rejects.toMatchObject(denied);
    await expect(setDoc(doc(kiosk.db, `restaurants/${s.a.rid}/bills/9`), { id: 9 })).rejects.toMatchObject(denied);
    expect((await kiosk.post('/api/auth/unlock', { password: 'wrong' })).status).toBe(400);
    expect((await kiosk.post('/api/auth/unlock', { password: 'screen123' })).status).toBe(200);
    expect((await kiosk.get('/api/kiosk/tables')).status).toBe(200);
    expect((await device().get('/api/kiosk/tables')).status).toBe(401);
  });
});
