import { describe, it, expect } from 'vitest';
import { guessVeg, parseCsv, parseMenuRows, parseMenuText } from '../src/core/menuText.js';
import { MENU_TEMPLATES } from '../src/core/menuTemplates.js';

const flat = (c: ReturnType<typeof parseMenuText>) => c.map((x) => [x.name, x.items.map((i) => [i.name, i.price])]);

describe('reading a pasted menu', () => {
  it('headings, dots, rupee signs, list numbers, half/full', () => {
    expect(flat(parseMenuText(`BIRYANIS:
1. Chicken Biryani ........ ₹250/-
2) Veg Biryani - 120/200
Egg Biryani Rs. 1,170.50

Cool Drinks
7 Up 40
Chicken 65   220
---
`))).toEqual([
      ['Biryanis', [['Chicken Biryani', 25000], ['Veg Biryani (Half)', 12000], ['Veg Biryani (Full)', 20000], ['Egg Biryani', 117050]]],
      ['Cool Drinks', [['7 Up', 4000], ['Chicken 65', 22000]]],
    ]);
  });
  it('items before any heading, and Telugu or Hindi names', () => {
    expect(flat(parseMenuText('ఇడ్లీ 30\nवड़ा ₹35'))).toEqual([['Menu', [['ఇడ్లీ', 3000], ['वड़ा', 3500]]]]);
    expect(parseMenuText('hello there')).toEqual([]);
  });
  it('tells veg from non-veg', () => {
    for (const n of ['Paneer 65', 'Veg Biryani', 'Eggless Cake', 'Idli', 'Eggplant Curry', 'Hampi Special']) expect(guessVeg(n), n).toBe(true);
    for (const n of ['Chicken 65', 'Egg Dosa', 'Mutton Curry', 'Non Veg Thali', 'Apollo Fish']) expect(guessVeg(n), n).toBe(false);
  });
  it('spreadsheets with headings in any order, or none', () => {
    const a = parseMenuRows(parseCsv('Category,Rate,Item,Veg/Non-Veg,Code\nStarters,"1,190",Paneer 65,Veg,P6\nStarters,220,"Chicken, dry",Non-Veg,\n'));
    expect(a).toHaveLength(1);
    expect(a[0].items[0]).toMatchObject({ name: 'Paneer 65', price: 119000, isVeg: true, code: 'P6' });
    expect(a[0].items[1]).toMatchObject({ name: 'Chicken, dry', price: 22000, isVeg: false });
    expect(flat(parseMenuRows([['Idli', '30'], ['Vada', '35']]))).toEqual([['Menu', [['Idli', 3000], ['Vada', 3500]]]]);
    expect(flat(parseMenuRows([['Tiffins', 'Idli', '30'], ['Tea', 'Chai', '12']]))).toEqual([['Tiffins', [['Idli', 3000]]], ['Tea', [['Chai', 1200]]]]);
    expect(flat(parseMenuRows([['Item', 'Price'], ['Tiffins', ''], ['Idli', '30']]))).toEqual([['Tiffins', [['Idli', 3000]]]]);
  });
  it('the ready-made menus are complete and have no doubles', () => {
    for (const t of MENU_TEMPLATES) {
      const names = t.categories.flatMap((c) => c.items.map((i) => i.name.toLowerCase()));
      expect(new Set(names).size, t.id).toBe(names.length);
      for (const i of t.categories.flatMap((c) => c.items)) expect(i.price, `${t.id} ${i.name}`).toBeGreaterThan(0);
    }
  });
});
