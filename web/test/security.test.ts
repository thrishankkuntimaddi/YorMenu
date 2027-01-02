import { describe, it, expect } from 'vitest';
import { deleteField, doc, getDoc, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { createUserWithEmailAndPassword } from 'firebase/auth';
import { setup, device, type Device } from './helpers.js';
import { dateAfter } from '../src/core/routes/platform.js';

const denied = { code: 'permission-denied' };
/** Login tokens carry whole seconds, so devices signing in within one second look the same. */
const nextSecond = () => new Promise((r) => setTimeout(r, 1100));
const signIn = async (password = 'server123', replaceDevice?: string) => {
  const d = device();
  const r = await d.post('/auth/login', { restaurantCode: 'AAA', username: 'server1', password, replaceDevice });
  await nextSecond();
  return { d, r };
};

describe('device limit', () => {
  it('stops a login at the limit, and logs a device out the moment its place is taken', async () => {
    const s = await setup();
    const owner = await s.login('AAA', 'owner', 'owner123');
    expect((await owner.put('/api/security', { deviceLimit: 2 })).status).toBe(200);
    const one = await signIn();
    const two = await signIn();
    expect([one.r.status, two.r.status]).toEqual([200, 200]);

    const three = await signIn();
    expect(three.r.status).toBe(409);
    expect(three.r.body.details ?? three.r.body).toMatchObject({ code: 'device_limit', limit: 2 });
    const list = (three.r.body.details ?? three.r.body).devices;
    expect(list).toHaveLength(2);
    expect((await three.d.get('/api/me')).status).toBe(401);
    expect((await one.d.get('/api/floor')).status).toBe(200);

    // "Use it here instead": the first device is out at once, in the app and in the rules.
    const here = await signIn('server123', list[0].id);
    expect(here.r.status).toBe(200);
    expect((await here.d.get('/api/floor')).status).toBe(200);
    expect((await two.d.get('/api/floor')).status).toBe(200);
    await expect(getDoc(doc(one.d.db, `restaurants/${s.a.rid}/users/${s.a.users.server1}`))).rejects.toMatchObject(denied);
    expect((await one.d.get('/api/me')).status).toBe(401);
  });

  it('owner sees and logs out staff devices; the same device never takes two places', async () => {
    const s = await setup();
    const owner = await s.login('AAA', 'owner', 'owner123');
    const { d } = await signIn();
    await d.post('/auth/login', { restaurantCode: 'AAA', username: 'server1', password: 'server123' });
    const seen = (await owner.get(`/api/staff/${s.a.users.server1}/devices`)).body;
    expect(seen.devices).toHaveLength(1);
    expect((await owner.post(`/api/staff/${s.a.users.server1}/devices/logout`, { deviceId: seen.devices[0].id })).status).toBe(200);
    expect((await d.get('/api/floor')).status).not.toBe(200);
    // A manager may not look at or touch the owner's devices, nor change the limit.
    const manager = await s.login('AAA', 'manager', 'manager123');
    const ownerId = (await owner.get('/api/me')).body.user.id;
    expect((await manager.get(`/api/staff/${ownerId}/devices`)).status).toBe(403);
    expect((await manager.put('/api/security', { deviceLimit: 9 })).status).toBe(403);
    await expect(updateDoc(doc(manager.db, `restaurants/${s.a.rid}`), { device_limit: 9 })).rejects.toMatchObject(denied);
  });

  it('logging out frees the place, and a new password logs out every other device', async () => {
    const s = await setup();
    const owner = await s.login('AAA', 'owner', 'owner123');
    await owner.put('/api/security', { deviceLimit: 1 });
    const one = await signIn();
    await one.d.post('/auth/logout');
    const two = await signIn();
    expect(two.r.status).toBe(200);
    await owner.put('/api/security', { deviceLimit: 2 });
    const three = await signIn();
    expect(three.r.status).toBe(200);
    expect((await three.d.post('/api/auth/change-password', { current: 'server123', next: 'weakpass' })).status).toBe(400);
    expect((await three.d.post('/api/auth/change-password', { current: 'server123', next: 'better123' })).status).toBe(200);
    expect((await three.d.get('/api/floor')).status).toBe(200);
    expect((await two.d.get('/api/floor')).status).not.toBe(200);
  });

  it('a changed app cannot add places for itself', async () => {
    const s = await setup();
    const { d } = await signIn();
    const uid = d.auth.currentUser!.uid;
    const ref = doc(d.db, `members/${uid}`);
    await expect(updateDoc(ref, { session_times: [1, 2, 3] })).rejects.toMatchObject(denied);
    await expect(updateDoc(ref, { session_times: deleteField() })).rejects.toMatchObject(denied);
    await expect(updateDoc(ref, { role: 'owner' })).rejects.toMatchObject(denied);
    void s;
  });

  it('when an owner first sets a limit, people are counted from their next sign-in', async () => {
    const s = await setup();
    const { d } = await signIn();
    const uid = d.auth.currentUser!.uid;
    await updateDoc(doc(s.platform.db, `members/${uid}`), { sessions: deleteField(), session_times: deleteField() });
    expect((await d.get('/api/floor')).status).toBe(200);
    const two = await signIn();
    expect(two.r.status).toBe(200);
    expect((await two.d.get('/api/me/devices')).body).toHaveLength(1);
  });
});

describe('restaurants cannot touch each other', () => {
  it('a login name or table QR code of another restaurant cannot be taken over', async () => {
    const s = await setup();
    const evil = await s.login('BBB', 'owner', 'owner123');
    const evilId = (await evil.get('/api/me')).body.user.id;
    await expect(setDoc(doc(evil.db, 'logins/AAA_owner'), { email: 'x@x.app', rid: s.b.rid, user_id: evilId })).rejects.toMatchObject(denied);
    await expect(setDoc(doc(evil.db, 'logins/AAA_newname'), { email: 'x@x.app', rid: s.b.rid, user_id: evilId })).rejects.toMatchObject(denied);
    const a = await s.login('AAA', 'owner', 'owner123');
    const qr = (await a.get('/api/tables/qr')).body[0];
    await expect(setDoc(doc(evil.db, `qr_tokens/${qr.qr_token}`), { rid: s.b.rid, table_id: 1, label: 'x' })).rejects.toMatchObject(denied);
  });

  it('a manager cannot repoint the owner\'s login', async () => {
    const s = await setup();
    const owner = await s.login('AAA', 'owner', 'owner123');
    const id = (await owner.get('/api/me')).body.user.id;
    const manager = await s.login('AAA', 'manager', 'manager123');
    await expect(setDoc(doc(manager.db, 'logins/AAA_owner'), { email: 'x@x.app', rid: s.a.rid, user_id: id })).rejects.toMatchObject(denied);
  });
});

describe('sign-up by someone who changed the app', () => {
  const shop = (d: Device, uid: string, patch: Record<string, unknown> = {}, mobile = '9000000001') => {
    const rid = Date.now() * 1000 + Math.floor(Math.random() * 1000);
    const b = writeBatch(d.db);
    b.set(doc(d.db, `signups/${uid}`), { uid, status: 'active', rid, code: 'ZZZ99', mobile });
    b.set(doc(d.db, `trial_phones/${mobile}`), { uid, rid });
    b.set(doc(d.db, 'restaurant_codes/ZZZ99'), { rid });
    b.set(doc(d.db, `restaurants/${rid}`), {
      id: rid, code: 'ZZZ99', name: 'X', phone: mobile, active: 1, plan_id: 'trial', paid_until: null, trial_ends: dateAfter(7), bill_seq: 0, device_limit: 3, signup_uid: uid, ...patch,
    });
    b.set(doc(d.db, `members/${uid}`), { rid, user_id: 1, role: 'owner', active: 1, session_times: [] });
    return b.commit();
  };
  it('gets exactly one shop, one trial, and no longer than allowed', async () => {
    await setup();
    const d = device();
    const uid = (await createUserWithEmailAndPassword(d.auth, 'x@signup.yormenu.app', 'abcd1234')).user.uid;
    await expect(shop(d, uid, { trial_ends: dateAfter(60) })).rejects.toMatchObject(denied);
    await expect(shop(d, uid, { paid_until: '2099-01-01' })).rejects.toMatchObject(denied);
    await expect(shop(d, uid, { trial_ends: null })).rejects.toMatchObject(denied);
    await expect(shop(d, uid, { device_limit: 99 })).rejects.toMatchObject(denied);
    await shop(d, uid);
    await expect(shop(d, uid, {}, '9000000002')).rejects.toMatchObject(denied);
  });
});
