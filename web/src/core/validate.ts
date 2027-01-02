import { z } from 'zod';
import { badRequest } from './errors.js';

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data === undefined && schema instanceof z.ZodObject ? {} : data);
  if (!r.success) {
    const first = r.error.issues[0];
    throw badRequest(`${first.path.join('.') || 'input'}: ${first.message}`, r.error.issues);
  }
  return r.data;
}

export const id = z.coerce.number().int().positive();
export const paise = z.number().int().min(0).max(100_000_000);
export const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** New passwords: long enough, with a letter and a number. Old ones keep working until they are changed. */
export const passwordRule = 'Password: at least 8 characters, with a letter and a number';
export const strongPassword = (p: string) => p.length >= 8 && /[A-Za-z]/.test(p) && /\d/.test(p);
export const newPassword = z.string().max(100).refine(strongPassword, passwordRule);
