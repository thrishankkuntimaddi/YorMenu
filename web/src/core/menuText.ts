/*
 * Smart Setup: turns whatever an owner already has (text copied from WhatsApp, a photo's text, an
 * Excel sheet) into menu items. Nothing is saved from here; the owner checks the list first.
 */
export type DraftItem = { name: string; price: number | null; isVeg: boolean; sendToKitchen: boolean; code?: string; description?: string };
export type DraftCategory = { name: string; items: DraftItem[] };

const NON_VEG = /\b(non[- ]?veg|chicken|mutton|lamb|goat|fish|prawns?|shrimp|crab|eggs?|omelett?e|keema|kheema|beef|pork|bacon|ham|sausages?|seafood|natu kodi|kodi|royyala|chepala|gosht|murgh?|anda|apollo|pepperoni|lollipop|liver|boti|paya|haleem|pomfret|tuna|salmon)\b/i;
const VEG = /\b(eggless|veg(etable|etarian)?|paneer|mushroom|gobi|aloo)\b/i;
/** Things handed over as they are, so the kitchen needs no ticket for them. */
const READY = /\b(water bottle|mineral water|bottled water|coke|coca[- ]?cola|pepsi|sprite|thums? ?up|fanta|limca|maaza|7 ?up|cool ?drinks?|soft drinks?|red bull|cigarettes?|chips packet)\b/i;

export const guessVeg = (name: string, category = '') => {
  if (/\bnon[- ]?veg/i.test(name)) return false;
  if (NON_VEG.test(name)) return /\beggless\b/i.test(name);
  return VEG.test(name) || !NON_VEG.test(category);
};
export const guessKitchen = (name: string) => !READY.test(name);

const tidy = (s: string) => s.replace(/[._\-–—:=~*•·|\s]+$/g, '').replace(/^[\s\-–—*•·|]+/, '').replace(/\s+/g, ' ').trim();
/** "IDLI SAMBAR" is easier to read as "Idli Sambar" on small buttons. */
const nice = (s: string) => (s.length > 3 && s === s.toUpperCase() && /[A-Z]/.test(s) ? s.toLowerCase().replace(/(^|[\s(/&-])([a-z])/g, (_m, a: string, b: string) => a + b.toUpperCase()) : s);

const AMOUNT = String.raw`(?:rs\.?|inr|₹)?\s*(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/-|\/=|rs\.?|₹)?`;
const TWO = new RegExp(String.raw`^(.*?\D)\s*${AMOUNT}\s*[\/|]\s*${AMOUNT}\s*$`, 'i');
const ONE = new RegExp(String.raw`^(.*?[^\d.,])\s*${AMOUNT}\s*$`, 'i');
const num = (s: string) => Math.round(Number(s.replace(/,/g, '')) * 100);

const item = (name: string, price: number | null, category: string): DraftItem => ({ name: nice(name).slice(0, 80), price, isVeg: guessVeg(name, category), sendToKitchen: guessKitchen(name) });

/**
 * One item per line with its price at the end; a line without a price is a heading:
 *   Biryanis
 *   Chicken Biryani ..... 250
 *   Veg Biryani 120/200      (half / full)
 */
export function parseMenuText(text: string): DraftCategory[] {
  const out: DraftCategory[] = [];
  let cur: DraftCategory | null = null;
  const into = () => { if (!cur) { cur = { name: 'Menu', items: [] }; out.push(cur); } return cur; };
  for (const raw of text.split(/\r?\n/)) {
    // "1. Idli" and "1) Idli" are list numbers; "7 Up 40" and "2 Egg Dosa 60" are names.
    const line = raw.replace(/\t+/g, '  ').replace(/^\s*\d{1,3}[.)]\s+/, '').trim();
    if (!line || !/[A-Za-z\u0900-\u0D7F]/.test(line)) continue;
    const two = TWO.exec(line);
    if (two && tidy(two[1])) {
      const c = into();
      c.items.push(item(`${tidy(two[1])} (Half)`, num(two[2]), c.name), item(`${tidy(two[1])} (Full)`, num(two[3]), c.name));
      continue;
    }
    const one = ONE.exec(line);
    if (one && tidy(one[1]) && !/:\s*$/.test(line)) {
      const c = into();
      c.items.push(item(tidy(one[1]), num(one[2]), c.name));
      continue;
    }
    const name = nice(tidy(line)).slice(0, 40);
    const same = out.find((c) => c.name.toLowerCase() === name.toLowerCase());
    cur = same ?? { name, items: [] };
    if (!same) out.push(cur);
  }
  return out.filter((c) => c.items.length);
}

const HEAD = {
  name: /^(item|items|item name|name|dish|dish name|product|particulars|menu item)$/i, price: /^(price|rate|mrp|amount|cost|selling price|price \(?(rs|₹|inr)\.?\)?|rs)$/i,
  category: /^(category|categories|group|section|type of dish|menu category)$/i, veg: /^(veg|veg\/?non[- ]?veg|is veg|food type|type|veg or non[- ]?veg)$/i,
  code: /^(code|short ?code|item code|sku|item no)$/i, description: /^(description|details|about)$/i,
};
type Col = keyof typeof HEAD;

/** Rows of a spreadsheet. With headings (Item, Price, Category, Veg, Code) in any order, or without: name, price, category. */
export function parseMenuRows(rows: string[][]): DraftCategory[] {
  const clean = rows.map((r) => r.map((c) => String(c ?? '').trim())).filter((r) => r.some(Boolean));
  const at: Partial<Record<Col, number>> = {};
  const h = clean.findIndex((r) => r.some((c) => HEAD.name.test(c)) && r.some((c) => HEAD.price.test(c)));
  if (h >= 0) clean[h].forEach((c, i) => { for (const k of Object.keys(HEAD) as Col[]) if (at[k] === undefined && HEAD[k].test(c)) { at[k] = i; break; } });
  else {
    const first = clean.find((r) => r.filter(Boolean).length > 1);
    if (!first) return parseMenuText(clean.map((r) => r.join(' ')).join('\n'));
    at.price = first.findIndex((c, i) => i > 0 && /^\D{0,4}\d[\d,.]*\D{0,3}$/.test(c));
    at.name = 0;
    if (at.price > 1 && first[1] && !/^\d/.test(first[1])) { at.category = 0; at.name = 1; } else if (at.price === 1 && first[2]) at.category = 2;
  }
  const out = new Map<string, DraftCategory>();
  let heading = 'Menu';
  for (const r of clean.slice(h + 1)) {
    const cell = (k: Col) => (at[k] !== undefined && at[k]! >= 0 ? r[at[k]!] ?? '' : '');
    const name = tidy(cell('name') || (r.filter(Boolean).length === 1 ? r.find(Boolean)! : ''));
    const p = cell('price').replace(/[^\d.]/g, '').replace(/^\.+|\.+$/g, '');
    if (!name) continue;
    if (!p && r.filter(Boolean).length === 1) { heading = nice(name).slice(0, 40); continue; }
    const cat = nice(tidy(cell('category')) || heading).slice(0, 40);
    const c = out.get(cat.toLowerCase()) ?? { name: cat, items: [] };
    out.set(cat.toLowerCase(), c);
    const v = cell('veg').toLowerCase();
    c.items.push({
      ...item(name, p ? num(p) : null, cat), ...(v ? { isVeg: !/^(non|n$|no$|false|0|egg)/.test(v) } : {}),
      ...(cell('code') ? { code: cell('code').slice(0, 20) } : {}), ...(cell('description') ? { description: cell('description').slice(0, 300) } : {}),
    });
  }
  return [...out.values()].filter((c) => c.items.length);
}

/** CSV / TSV text, with quoted cells. */
export function parseCsv(text: string): string[][] {
  const sep = (text.split('\n')[0].match(/\t/g)?.length ?? 0) > 0 ? '\t' : (text.split('\n')[0].match(/;/g)?.length ?? 0) > (text.split('\n')[0].match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [[]];
  let cell = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) { if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === sep) { rows[rows.length - 1].push(cell); cell = ''; }
    else if (ch === '\n') { rows[rows.length - 1].push(cell); cell = ''; rows.push([]); }
    else cell += ch;
  }
  rows[rows.length - 1].push(cell);
  return rows;
}
