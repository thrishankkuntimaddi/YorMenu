import { doc } from 'firebase/firestore';
import { z } from 'zod';
import { DB, Row, one } from './db';
import { HttpError } from './errors';

/*
 * YorMenu subscriptions. A new shop gets a free trial from the day its account is made; then it
 * pays a plan by UPI and a platform admin confirms the payment, which extends `paid_until`.
 * Restaurants created before subscriptions existed (no trial_ends / paid_until) never expire.
 * firebase/firestore.rules checks the same dates when an order or bill is created.
 */

/** Days a shop may keep billing after its plan ends. The new 7-day trial has none (`trial_grace: 0`); older trials keep theirs. Same number in firestore.rules. */
export const GRACE_DAYS = 5;
export const TRIAL_DAYS = 7;
/** Bumped when YorMenu's prices change, so settings saved for the old prices don't bring them back. */
export const BILLING_VERSION = 2;

export const planSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]{2,30}$/),
  name: z.string().trim().min(1).max(60),
  price: z.number().int().min(0).max(1_000_000), // rupees
  days: z.number().int().min(1).max(3660),
  for: z.enum(['counter', 'restaurant', 'all']).default('all'),
});
export type Plan = z.infer<typeof planSchema>;

export const billingSchema = z.object({
  v: z.number().int().default(BILLING_VERSION),
  upiId: z.string().trim().max(80).default(''),
  payeeName: z.string().trim().max(80).default('YorMenu'),
  trialDays: z.number().int().min(1).max(365).default(TRIAL_DAYS),
  plans: z.array(planSchema).max(12).default([
    { id: 'stall-month', name: 'Stall, monthly', price: 499, days: 30, for: 'counter' },
    { id: 'stall-year', name: 'Stall, yearly', price: 4999, days: 365, for: 'counter' },
    { id: 'month', name: 'Restaurant, monthly', price: 999, days: 30, for: 'restaurant' },
    { id: 'year', name: 'Restaurant, yearly', price: 9999, days: 365, for: 'restaurant' },
  ]),
});
/** Plans a shop may choose. A stall can also take a restaurant plan, to start using tables; not the other way round. */
export const plansFor = (plans: Plan[], mode: 'counter' | 'restaurant') => plans.filter((p) => p.for !== 'counter' || mode === 'counter');
/** What a long plan saves against paying the shortest plan of the same kind all that time; 0 when it saves nothing. */
export function planSaving(p: Pick<Plan, 'price' | 'days' | 'for'>, plans: Pick<Plan, 'price' | 'days' | 'for'>[]): number {
  const base = plans.filter((x) => x.for === p.for && x.days < p.days).sort((a, b) => a.days - b.days)[0];
  return base ? Math.max(0, Math.floor(p.days / base.days) * base.price - p.price) : 0;
}
export type Billing = z.infer<typeof billingSchema>;

export async function billingSettings(db: DB): Promise<Billing> {
  const saved = await one(doc(db, 'platform_settings/billing')).catch(() => undefined);
  // Saved before the current prices: keep where the money goes, use the new trial and plans.
  const old = saved && saved.v !== BILLING_VERSION;
  const r = billingSchema.safeParse(old ? { upiId: saved.upiId, payeeName: saved.payeeName } : saved ?? {});
  return r.success ? r.data : billingSchema.parse({});
}

export type SubState = { status: 'free' | 'trial' | 'active' | 'grace' | 'expired'; until: string | null; daysLeft: number | null; plan: string | null };

const today = () => new Date().toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);

export function subscriptionState(r: Row): SubState {
  const until: string | null = [r.paid_until, r.trial_ends].filter(Boolean).sort().pop() ?? null;
  if (!until) return { status: 'free', until: null, daysLeft: null, plan: r.plan_id ?? null };
  const left = daysBetween(today(), until);
  const status = left >= 0 ? (r.paid_until && r.paid_until >= today() ? 'active' : 'trial') : (r.paid_until || r.trial_grace !== 0) && left >= -GRACE_DAYS ? 'grace' : 'expired';
  return { status, until, daysLeft: left, plan: r.plan_id ?? null };
}

/** New orders and bills stop once the subscription (plus grace days) has run out. */
export function assertSubscribed(r: Row) {
  if (subscriptionState(r).status === 'expired') {
    throw new HttpError(402, r.paid_until
      ? 'Your YorMenu subscription has ended. Renew it under Subscription to keep billing.'
      : 'Your free trial has ended. Choose a plan under Subscription to keep billing. Your menu and bills are safe.');
  }
}
