/*
 * Bill ID: the bill's date and its number, like 270102-152 (2 Jan 2027, bill 152). Bill numbers
 * never start again, so an ID belongs to one bill only, and it works for bills made before IDs
 * were printed. It is made from the bill, never stored.
 */
export const billCode = (b: { business_date: string; bill_no: number }) => `${b.business_date.slice(2).replace(/-/g, '')}-${b.bill_no}`;

/** What someone typed or scanned: a Bill ID, a bill number (with or without the shop's prefix), or something else. */
export function parseBillQuery(text: string, prefix = ''): { billNo?: number; date?: string } {
  let s = text.trim().replace(/^#/, '');
  const id = /^(\d{2})(\d{2})(\d{2})-(\d{1,9})$/.exec(s);
  if (id) return { billNo: Number(id[4]), date: `20${id[1]}-${id[2]}-${id[3]}` };
  if (prefix && s.toLowerCase().startsWith(prefix.toLowerCase())) s = s.slice(prefix.length);
  return /^\d{1,9}$/.test(s) ? { billNo: Number(s) } : {};
}
