import { describe, it, expect } from 'vitest';
import { setup } from './helpers.js';
import { normaliseMac, printerProblem } from '../src/core/printers';
import { parseSettings } from '../src/core/settings';
import { systemPrinterProblem, type DevicePrinter } from '../src/devicePrinter';

const MAC = '00:1a:2b:3c:4d:5e';

describe('printer addresses', () => {
  it('accepts a MAC the way printers print it', () => {
    expect(normaliseMac('00-1a-2b-3c-4d-5e')).toBe(MAC);
    expect(normaliseMac('001A2B3C4D5E')).toBe(MAC);
    expect(normaliseMac('00-1a-2b-3c-4d')).toBe('');
    expect(printerProblem({ host: '', mac: '00-1A-2B-3C-4D-5E' })).toBe('');
    expect(printerProblem({ host: '192.168.1.500' })).toMatch(/not a printer IP/);
    expect(printerProblem({ host: '8.8.8.8' })).toMatch(/not a printer IP/);
  });
  it('settings saved before MAC support still load', () => {
    const s = parseSettings(JSON.stringify({ billFooter: 'Hi', kotPrinter: { host: '192.168.1.50', port: 9100 } }));
    expect(s.billFooter).toBe('Hi');
    expect(s.kotPrinter).toEqual({ host: '192.168.1.50', port: 9100, mac: '' });
  });
});

describe('a printer installed on the PC', () => {
  const saved = { kind: 'system', name: '80mm Series Printer', deviceName: '80mm Series Printer', width: '80', bills: true, kots: true } as DevicePrinter;
  const pc = (name: string) => ({ name, displayName: name, description: '', virtual: false });
  it('an empty list is Windows not answering, not a removed printer', () => {
    expect(systemPrinterProblem(saved, { printers: [], help: 'Windows printing is switched off' })).toBe('Windows printing is switched off');
    expect(systemPrinterProblem(saved, { printers: [pc('Other')], help: '' })).toMatch(/not in this PC's printer list/);
    expect(systemPrinterProblem(saved, { printers: [pc('80mm Series Printer')], help: '' })).toBe('');
  });
});

describe('network printer jobs', () => {
  it('MAC-only printer: KOT is queued, can fail, and is printed again on the corrected printer', async () => {
    const s = await setup();
    const owner = await s.login('AAA', 'owner', 'owner123');
    const server = await s.login('AAA', 'server1', 'server123');
    const station = await s.login('AAA', 'biller', 'biller123');
    const save = async (kotPrinter: object | null) => {
      const cur = (await owner.get('/api/settings')).body;
      return owner.put('/api/settings', { ...cur, settings: { ...cur.settings, gstType: 'custom', kotPrinter } });
    };
    expect((await save({ host: 'printer', port: 9100 })).status).toBe(400);
    expect((await save({ host: '', port: 9100, mac: '00-1A' })).status).toBe(400);
    expect((await save({ host: '', port: 9100, mac: '00-1A-2B-3C-4D-5E' })).status).toBe(200);
    expect((await owner.get('/api/settings')).body.settings.kotPrinter).toEqual({ host: '', port: 9100, mac: MAC });
    expect((await server.get('/api/me')).body.restaurant.settings.hasKotPrinter).toBe(true);

    const order = (await server.post('/api/orders', { type: 'dine_in', tableId: s.tableId(s.a.rid, 'Hut5') })).body;
    expect((await server.post(`/api/orders/${order.id}/kot`, { items: [{ menuItemId: s.itemId(s.a.rid, 'Butter Naan'), qty: 2 }] })).status).toBe(201);
    const jobs = (await station.get('/api/print-jobs')).body;
    expect(jobs).toHaveLength(1);
    const id = jobs[0].id;
    expect((await station.post(`/api/print-jobs/${id}/claim`)).body.job).toMatchObject({ host: '', mac: MAC, port: 9100 });
    expect((await station.post(`/api/print-jobs/${id}/retry`)).status).toBe(409); // still printing
    await station.post(`/api/print-jobs/${id}/done`, { ok: false, error: 'printer off' });
    expect((await owner.get(`/api/print-jobs/${id}/status`)).body).toEqual({ status: 'failed', error: 'printer off' });
    const failed = (await station.get('/api/print-jobs/failed')).body;
    expect(failed).toMatchObject([{ id, target: 'kot', error: 'printer off' }]);
    expect(failed[0].data).toBeUndefined();

    // The owner corrects the printer; the same KOT goes to the new one, complete.
    await save({ host: '192.168.1.60', port: 9100, mac: '' });
    expect((await station.post(`/api/print-jobs/${id}/retry`)).status).toBe(200);
    const again = (await station.post(`/api/print-jobs/${id}/claim`)).body.job;
    expect(again).toMatchObject({ host: '192.168.1.60', mac: '' });
    expect(atob(again.data)).toContain('Butter Naan');
    await station.post(`/api/print-jobs/${id}/done`, { ok: true });
    expect((await station.get('/api/print-jobs/failed')).body).toHaveLength(0);

    // A test print returns its id; the other restaurant cannot see it.
    const test = await owner.post('/api/printers/test', { target: 'kot' });
    expect((await owner.get(`/api/print-jobs/${test.body.id}/status`)).body.status).toBe('queued');
    const other = await s.login('BBB', 'owner', 'owner123');
    expect((await other.get(`/api/print-jobs/${test.body.id}/status`)).status).toBe(404);
    // Waiters are not a print station.
    expect((await server.get('/api/print-jobs/failed')).status).toBe(403);
  });
});
