/** An easy to read first password for a staff member, like "kavo4827": no letters that look like numbers. */
export function newTempPassword(): string {
  const r = crypto.getRandomValues(new Uint32Array(8));
  const c = 'bdfghkmnprstvz', v = 'aeiu';
  return c[r[0] % c.length] + v[r[1] % v.length] + c[r[2] % c.length] + v[r[3] % v.length] + Array.from(r.slice(4), (x) => String(2 + (x % 8))).join('');
}
