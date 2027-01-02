import { initializeApp, deleteApp, type FirebaseApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, createUserWithEmailAndPassword, signOut, type Auth } from 'firebase/auth';
import { doc, getDoc, onSnapshot, runTransaction, type Unsubscribe } from 'firebase/firestore';
import { DB, Row, nowStr, one } from './db';
import { deviceLimit, deviceList, deviceName, liveSessions, sessionFields, thisDeviceId, type DeviceSession } from './devices';
import { HttpError, forbidden } from './errors';
import { Tenant } from './tenant';
import type { LiveMirror } from './mirror';
import { Permission, Role, effectivePerms, parseOverrides } from './permissions';
import type { Handler, Req } from './http';

export type StaffAuth = { kind: 'staff'; userId: number; rid: number; role: Role; name: string; tenant: Tenant; perms: ReadonlySet<Permission>; code: string };
export type PlatformAuth = { kind: 'platform'; adminId: string; name: string };

/**
 * Staff sign in with restaurant code + username. Firebase Auth needs an email, so each
 * login gets a private address like "server1.v1.demo@staff.yormenu.app" (never emailed).
 * The version number changes when an owner resets the password (a new login is made).
 */
export function staffEmail(code: string, username: string, version = 1) {
  return `${username.trim().toLowerCase()}.v${version}.${code.trim().toLowerCase()}@staff.yormenu.app`;
}
export const loginKey = (code: string, username: string) => `${code.trim().toUpperCase()}_${username.trim().toLowerCase()}`;

/**
 * Creates a Firebase login without signing the current person out, by using a
 * short-lived second Firebase app. Returns the new login's uid.
 */
export async function createLogin(main: FirebaseApp, email: string, password: string): Promise<string> {
  const helper = initializeApp(main.options, `create-${Date.now()}-${Math.random()}`);
  try {
    const auth = getAuth(helper);
    const emu = (getAuth(main) as Auth & { emulatorConfig?: { host: string; port: number } }).emulatorConfig;
    if (emu) connectAuthEmulator(auth, `http://${emu.host}:${emu.port}`, { disableWarnings: true });
    const cred = await createUserWithEmailAndPassword(auth, email, password).catch((e) => {
      if (e?.code === 'auth/email-already-in-use') throw new HttpError(409, 'That username is taken in this restaurant');
      if (e?.code === 'auth/weak-password') throw new HttpError(400, 'Use a longer password');
      throw e;
    });
    await signOut(auth);
    return cred.user.uid;
  } finally {
    await deleteApp(helper);
  }
}

type Cache = { uid: string; at: number; staff?: StaffAuth | null; platform?: PlatformAuth | null };

/** The signed-in person's member and restaurant documents, kept up to date by Firestore listeners. */
type Watch = { uid: string; rid: number; member?: Row | null; rest?: Row | null; ready: boolean; stops: Unsubscribe[] };

/** Resolves who is signed in on this device. Security rules check the same documents on every read and write. */
export class Sessions {
  private cache: Cache | null = null;
  private watch: Watch | null = null;
  /** When this device signed in, as its login token says. */
  private authTime = 0;
  /** A sign-in or sign-out still being written down; nobody asks "who is this?" in the middle of it. */
  private busy: Promise<unknown> = Promise.resolve();
  readonly deviceId = thisDeviceId();
  /** The app is told when this device was logged out from somewhere else. */
  onRevoked: (() => void) | null = null;
  constructor(private db: DB, private auth: Auth, private mirror: LiveMirror | null = null) {}

  private async readAuthTime(): Promise<number> {
    return Number((await this.auth.currentUser!.getIdTokenResult()).claims.auth_time);
  }
  private signedInHere(m: Row) { return !m.session_times || m.session_times.includes(this.authTime); }

  /**
   * Gives this device one of the login's places. When all are taken, `replace` names the device
   * to log out instead; without it the person is asked (409, with the list).
   * `alone`: log out every other device too (after a password change).
   */
  registerDevice(rest: Row, opts: { replace?: string; alone?: boolean } = {}): Promise<void> {
    const job = async () => {
      this.clear();
      const ref = doc(this.db, `members/${this.auth.currentUser!.uid}`);
      const mine: DeviceSession = { name: deviceName(), auth_time: await this.readAuthTime(), at: nowStr() };
      this.authTime = mine.auth_time;
      const limit = deviceLimit(rest);
      // A restaurant without a limit works as it always did.
      if (limit === null) return;
      await runTransaction(this.db, async (tx) => {
        const m = (await tx.get(ref)).data();
        let others = opts.alone ? [] : liveSessions(m).filter(([id]) => id !== this.deviceId && id !== opts.replace);
        // The owner lowered the limit since: room is made by logging out the oldest ones as well.
        if (opts.replace && others.length >= limit) others = others.slice(others.length - limit + 1);
        if (others.length >= limit) {
          throw new HttpError(409, `This login is already in use on ${others.length} device${others.length === 1 ? '' : 's'}, the most your restaurant allows.`,
            { code: 'device_limit', limit, devices: deviceList(sessionFields(others)) });
        }
        tx.update(ref, sessionFields([...others, [this.deviceId, mine]]));
      });
    };
    const p = this.busy.then(job);
    this.busy = p.catch(() => {});
    return p;
  }

  /** For a login that is just being created on this device: its first place. */
  async firstDevice() {
    this.clear();
    this.authTime = await this.readAuthTime();
    return sessionFields([[this.deviceId, { name: deviceName(), auth_time: this.authTime, at: nowStr() }]]);
  }

  /** Free this device's place and sign out. Works without internet too (the place is then freed by the next sign-in here). */
  leave(): Promise<void> {
    const u = this.auth.currentUser;
    const job = async () => {
      this.clear();
      if (!u || this.auth.currentUser?.uid !== u.uid) return;
      const ref = doc(this.db, `members/${u.uid}`);
      const free = runTransaction(this.db, async (tx) => {
        const m = (await tx.get(ref)).data();
        if (m?.session_times) tx.update(ref, sessionFields(liveSessions(m).filter(([id]) => id !== this.deviceId)));
      }).catch(() => {});
      await Promise.race([free, new Promise((r) => setTimeout(r, 2500))]);
      await signOut(this.auth);
    };
    const p = this.busy.then(job);
    this.busy = p.catch(() => {});
    return p;
  }
  /** Wait for a sign-out that is still finishing, so it can't end the next sign-in. */
  settled() { return this.busy; }

  clear() {
    this.cache = null;
    this.watch?.stops.forEach((s) => s());
    this.watch = null;
  }

  private build(m: Row | null | undefined, rest: Row | null | undefined): StaffAuth | null {
    if (!m || !m.active || !rest || !rest.active || !this.signedInHere(m)) return null;
    return {
      kind: 'staff', userId: m.user_id, rid: m.rid, role: m.role, name: m.name, code: rest.code,
      tenant: new Tenant(this.db, m.rid, this.mirror), perms: effectivePerms(m.role, parseOverrides(rest.permissions)),
    };
  }

  /**
   * Keep the two documents live, so later actions start straight away instead of first
   * asking the server "who is this?" on every tap. A disabled login, a suspended
   * restaurant or a changed permission arrives through the listener within moments, and
   * the security rules refuse anything that is no longer allowed in the meantime.
   */
  private startWatch(uid: string, rid: number) {
    const w: Watch = { uid, rid, ready: false, stops: [] };
    const fresh = { member: false, rest: false };
    const check = () => { w.ready = fresh.member && fresh.rest; };
    const lost = () => { w.ready = false; if (this.watch === w) this.clear(); };
    w.stops.push(onSnapshot(doc(this.db, `members/${uid}`), (snap) => {
      w.member = snap.exists() ? snap.data() : null;
      fresh.member = !snap.metadata.fromCache;
      // A login always belongs to one restaurant; if that ever changes, start over.
      if (w.member && w.member.rid !== rid) return lost();
      if (w.member && fresh.member && this.watch === w && !this.signedInHere(w.member)) { this.clear(); this.onRevoked?.(); return; }
      check();
    }, lost));
    w.stops.push(onSnapshot(doc(this.db, `restaurants/${rid}`), (snap) => {
      w.rest = snap.exists() ? snap.data() : null;
      fresh.rest = !snap.metadata.fromCache;
      check();
    }, lost));
    this.watch = w;
  }

  async staff(): Promise<StaffAuth | null> {
    await this.busy;
    const u = this.auth.currentUser;
    if (!u) return null;
    const w = this.watch;
    if (w && w.uid === u.uid && w.ready) return this.build(w.member, w.rest);
    if (w && w.uid !== u.uid) this.clear();

    this.authTime = await this.readAuthTime();
    const m = await one(doc(this.db, `members/${u.uid}`));
    const rest = m && m.active ? await one(doc(this.db, `restaurants/${m.rid}`)) : undefined;
    const staff = this.build(m, rest);
    this.cache = { uid: u.uid, at: Date.now(), staff };
    if (staff && !this.watch && typeof window !== 'undefined') this.startWatch(u.uid, staff.rid);
    return staff;
  }

  async platform(): Promise<PlatformAuth | null> {
    const u = this.auth.currentUser;
    if (!u) return null;
    if (this.cache?.uid === u.uid && this.cache.platform !== undefined && Date.now() - this.cache.at < 30_000) return this.cache.platform;
    const snap = await getDoc(doc(this.db, `platform_admins/${u.uid}`)).catch(() => null);
    const a = snap?.exists() ? snap.data() : null;
    const platform = a && a.active ? { kind: 'platform' as const, adminId: u.uid, name: a.name } : null;
    this.cache = { uid: u.uid, at: Date.now(), platform };
    return platform;
  }

  /** Middleware: a signed-in, active staff member of an active restaurant. */
  staffAuth(): Handler {
    return async (req: Req, _res, next) => {
      const s = await this.staff();
      if (!s) return next(new HttpError(401, 'Please log in again'));
      req.staff = s;
      next();
    };
  }
  platformAuth(): Handler {
    return async (req: Req, _res, next) => {
      const p = await this.platform();
      if (!p) return next(new HttpError(401, 'Please log in again'));
      req.platform = p;
      next();
    };
  }
}

export function requirePerm(perm: Permission): Handler {
  return (req, _res, next) => {
    if (!req.staff || !req.staff.perms.has(perm)) return next(forbidden());
    next();
  };
}
