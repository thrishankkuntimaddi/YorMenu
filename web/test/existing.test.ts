import { describe, it, expect } from 'vitest';
import { deleteField, doc, getDoc, updateDoc } from 'firebase/firestore';
import { PROJECT, setup, device } from './helpers.js';
import { subscriptionState } from '../src/core/subscription.js';
import { billText } from '../src/core/services/bills.js';
import { reportBundle, toCsvBundle } from '../src/core/services/exports.js';
import { parseSettings } from '../src/core/settings.js';
import { TENANT_COLLECTIONS, Tenant } from '../src/core/tenant.js';
import { dateAfter } from '../src/core/routes/platform.js';

/** Make AAA look like a restaurant created before this update, with its people already signed in. */
async function existing() {
  const s = await setup();
  const owner = await s.login('AAA', 'owner', 'owner123');
  const server = await s.login('AAA', 'server1', 'server123');
  const ref = doc(s.platform.db, `restaurants/${s.a.rid}`);
  const settings = JSON.parse((await getDoc(ref)).data()!.settings);
  delete settings.printBillId; delete settings.orderStyle;
  await updateDoc(ref, { device_limit: deleteField(), trial_grace: deleteField(), settings: JSON.stringify(settings) });
  for (const d of [owner, server]) await updateDoc(doc(s.platform.db, `members/${d.auth.currentUser!.uid}`), { sessions: deleteField(), session_times: deleteField() });
  return { s, owner, server };
}

/** Every stored document of the restaurant, read past the security rules (only the emulator allows this). */
async function everything(rid: number) {
  const root = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT}/databases/(default)/documents/restaurants/${rid}`;
  const read = async (url: string) => { const r = await fetch(url, { headers: { Authorization: 'Bearer owner' } }); expect(r.status).toBe(200); return r.json() as Promise<any>; };
  const out: Record<string, any> = { restaurant: (await read(root)).fields };
  for (const c of TENANT_COLLECTIONS) {
    const page = await read(`${root}/${c}?pageSize=300`);
    expect(page.nextPageToken).toBeUndefined();
    for (const d of page.documents ?? []) out[`${c}/${d.name.split('/').pop()}`] = d.fields;
  }
  return out;
}

describe('a restaurant that already uses YorMenu', () => {
  it('nobody is logged out or limited by new logins, and nothing new is written on their logins', async () => {
    const { s, owner, server } = await existing();
    for (let i = 0; i < 4; i++) { const d = await s.login('AAA', 'server1', 'server123'); expect((await d.get('/api/floor')).status).toBe(200); }
    expect((await server.get('/api/floor')).status).toBe(200);
    expect((await owner.get('/api/floor')).status).toBe(200);
    expect((await getDoc(doc(s.platform.db, `members/${server.auth.currentUser!.uid}`))).data()).not.toHaveProperty('session_times');
    expect((await owner.get('/api/security')).body.deviceLimit).toBe(null);
  });

  it('staff can be added, edited and given new passwords as before', async () => {
    const { s, owner, server } = await existing();
    expect((await owner.patch(`/api/staff/${s.a.users.server1}`, { phone: '9000000000' })).status).toBe(200);
    expect((await server.get('/api/floor')).status).toBe(200);
    expect((await owner.post('/api/staff', { name: 'New', username: 'newone', role: 'server', password: 'newone123' })).status).toBe(201);
    expect((await owner.patch(`/api/staff/${s.a.users.server2}`, { password: 'changed123' })).status).toBe(200);
    for (const [u, p] of [['newone', 'newone123'], ['server2', 'changed123']]) {
      for (let i = 0; i < 2; i++) expect((await device().post('/auth/login', { restaurantCode: 'AAA', username: u, password: p })).status).toBe(200);
    }
  });

  it('table to paid bill works, and the printed bill has no new lines', async () => {
    const { s, owner, server } = await existing();
    const o = (await server.post('/api/orders', { type: 'dine_in', tableId: s.tableId(s.a.rid, 'Hut1') })).body;
    await server.post(`/api/orders/${o.id}/kot`, { items: [{ menuItemId: s.itemId(s.a.rid, 'Paneer 65'), qty: 1 }] });
    const b = (await owner.post(`/api/orders/${o.id}/bill`, { force: true })).body.bill;
    expect((await owner.post(`/api/bills/${b.id}/pay`, { payments: [{ method: 'cash', amount: b.grand_total }] })).status).toBe(200);
    expect(billText((await owner.get(`/api/bills/${b.id}/ticket`)).body)).not.toContain('Bill ID');
  });

  it('no stored data is lost or changed by using the update', async () => {
    const { s, owner } = await existing();
    await owner.post('/api/quick-bill', { items: [{ menuItemId: s.itemId(s.a.rid, 'Coke'), qty: 2 }], method: 'cash' });
    const before = await everything(s.a.rid);
    expect(Object.keys(before).some((k) => k.startsWith('bills/'))).toBe(true);
    // Open everything with the new version.
    for (const p of ['/me', '/me/devices', '/security', '/settings', '/catalog', '/staff', '/floor', '/bills', '/waiting-orders', '/kiosk/tables', '/reports/summary', '/reports/bills', '/reports/items']) {
      expect([p, (await owner.get(`/api${p}`)).status]).toEqual([p, 200]);
    }
    expect(await everything(s.a.rid)).toEqual(before);
    // Use the new setup tools: they add, and leave what was there alone.
    expect((await owner.post('/api/menu/import', { categories: [{ name: 'New', items: [{ name: 'Coke', price: 99900 }, { name: 'Brand new', price: 1000 }] }] })).body).toMatchObject({ added: 1, updated: 0, skipped: 1 });
    expect((await owner.post('/api/menu/auto-codes')).status).toBe(200);
    expect((await owner.put('/api/security', { deviceLimit: 3 })).status).toBe(200);
    const after = await everything(s.a.rid);
    for (const [k, v] of Object.entries(before)) {
      if (k === 'restaurant') expect(after[k]).toMatchObject(v);
      // A code may be filled in, but only where there was none.
      else expect([k, after[k]]).toEqual([k, k.startsWith('menu_items/') && !v.code?.stringValue ? { ...v, code: after[k].code } : v]);
    }
  });

  it('a stall plan does not open tables; the restaurant plan does, and nobody else is held back', async () => {
    const { s, owner } = await existing();
    const ref = doc(s.platform.db, `restaurants/${s.a.rid}`);
    const cur = (await owner.get('/api/settings')).body;
    const save = (businessMode: string) => owner.put('/api/settings', { name: cur.name, address: cur.address ?? '', phone: cur.phone ?? '', gstin: cur.gstin ?? '', settings: { ...cur.settings, businessMode } });
    const plans = async () => (await owner.get('/api/subscription')).body.plans.map((p: any) => p.id);
    expect(await plans()).toEqual(['month', 'year']);
    expect((await owner.post('/api/subscription/payments', { planId: 'stall-month', utr: '431245670001' })).status).toBe(400);
    // No plan at all, as today: free to change both ways.
    expect((await save('counter')).status).toBe(200);
    expect((await save('restaurant')).status).toBe(200);
    // A shop plan bought at the old prices is not held back either.
    await save('counter');
    await updateDoc(ref, { paid_until: dateAfter(20), plan_id: 'shop-month' });
    expect((await save('restaurant')).status).toBe(200);
    await save('counter');
    await updateDoc(ref, { plan_id: 'stall-month' });
    expect((await save('restaurant')).status).toBe(400);
    expect(await plans()).toEqual(['stall-month', 'stall-year', 'month', 'year']);
    await updateDoc(ref, { plan_id: 'month' });
    expect((await save('restaurant')).status).toBe(200);
  });

  it('one unreadable setting does not reset the others', () => {
    const p = parseSettings(JSON.stringify({ billFooter: 'Come again', billPrefix: 'RM', orderStyle: 'nonsense' }));
    expect(p).toMatchObject({ billFooter: 'Come again', billPrefix: 'RM', orderStyle: 'list' });
  });

  it('downloaded reports keep their columns in the same places', async () => {
    const { s, owner } = await existing();
    await owner.post('/api/quick-bill', { items: [{ menuItemId: s.itemId(s.a.rid, 'Coke'), qty: 1 }], method: 'cash' });
    const b = await reportBundle(new Tenant(owner.db, s.a.rid), '2000-01-01', '2099-01-01');
    expect(toCsvBundle(b).split('\n')[0].trim()).toMatch(/^\W*bill_no,date,type,table,subtotal,discount,service_charge,tax,round_off,total,status,payments,cashier,bill_id$/);
  });

  it('no dates means free for ever, and an older trial keeps its 5 extra days, in the app and in the rules', async () => {
    const { s, owner } = await existing();
    expect((await owner.get('/api/me')).body.subscription.status).toBe('free');
    const trial = { trial_ends: dateAfter(-3), paid_until: null };
    expect(subscriptionState(trial).status).toBe('grace');
    expect(subscriptionState({ ...trial, trial_grace: 0 }).status).toBe('expired');
    await updateDoc(doc(s.platform.db, `restaurants/${s.a.rid}`), trial);
    expect((await owner.post('/api/quick-bill', { items: [{ menuItemId: s.itemId(s.a.rid, 'Coke'), qty: 1 }], method: 'cash' })).status).toBe(201);
  });
});
