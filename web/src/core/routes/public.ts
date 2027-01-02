import { Router } from '../http.js';
import { z } from 'zod';
import { doc } from 'firebase/firestore';
import { one } from '../db.js';
import { notFound } from '../errors.js';
import type { AppDeps } from '../index.js';
import { parse, id } from '../validate.js';
import { publicMenu, createGuestRequest } from '../services/guest.js';

/** No login: what a guest sees after scanning the QR code on their table. */
export function publicRoutes({ db }: AppDeps) {
  const r = new Router();
  const token = z.string().regex(/^[A-Za-z0-9_-]{8,40}$/);
  r.get('/public/t/:token', async (req, res) => {
    res.json(await publicMenu(db, parse(token, req.params.token)));
  });
  /** A food photo. Guests see them too, so no login is needed. */
  r.get('/public/images/:rid/:id', async (req, res) => {
    const img = await one(doc(db, `restaurants/${parse(id, req.params.rid)}/menu_images/${parse(id, req.params.id)}`));
    if (!img) throw notFound('No photo');
    res.json({ v: img.v, data: img.data });
  });
  r.post('/public/t/:token/requests', async (req, res) => {
    const b = parse(z.object({
      kind: z.enum(['join', 'order', 'call_waiter', 'request_bill']),
      key: z.string().regex(/^[A-Za-z0-9]{24,48}$/).optional(),
      name: z.string().trim().max(60).optional(),
      phone: z.string().regex(/^\d{10}$/, 'Enter your 10-digit mobile number').optional(),
      items: z.array(z.object({ menuItemId: id, qty: z.number().int().min(1).max(50), note: z.string().max(120).optional() })).max(50).optional(),
      note: z.string().max(200).optional(),
    }), req.body);
    res.status(201).json(await createGuestRequest(db, parse(token, req.params.token), b));
  });
  return r;
}
