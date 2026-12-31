const { test } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createNetPrinter, normaliseMac, parseNeighbours, localHosts, sendRaw, ConnectError } = require('../src/netprint.cjs');

const MAC = '00:1a:2b:3c:4d:5e';
const OTHER = 'aa:bb:cc:dd:ee:ff';

/** A pretend network: { ip: mac } for every printer that is on. */
function fake(on, opts = {}) {
  const sent = [];
  let sweeps = 0;
  const p = createNetPrinter({
    neighbours: async () => new Map(Object.entries(opts.arp ?? on)),
    localHosts: () => { sweeps++; return { networks: ['192.168.1'], hosts: Object.keys({ ...on, ...opts.arp }) }; },
    probe: async (h) => h in on,
    sendRaw: async (h, _p, data) => { if (opts.breaks) throw new Error('stopped'); if (!(h in on)) throw new ConnectError('no'); sent.push([h, String(data)]); },
  });
  return { p, sent, sweeps: () => sweeps };
}
const job = (host, mac) => ({ host, port: 9100, mac, data: Buffer.from('kot') });

test('MAC addresses in every style', () => {
  for (const s of ['00-1a-2b-3c-4d-5e', '00:1A:2B:3C:4D:5E', '0:1a:2b:3c:4d:5e', '001a2b3c4d5e', ' 00-1A-2B-3C-4D-5E ']) assert.equal(normaliseMac(s), MAC);
  for (const s of ['', null, '192.168.1.5', '00-1a-2b-3c-4d', '00-1a-2b-3c-4d-7g', 'ff-ff-ff-ff-ff-ff']) assert.equal(normaliseMac(s), '');
});

test('reads the address tables of Windows, macOS and Linux', () => {
  const win = '\r\nInterface: 192.168.1.5 --- 0xb\r\n  Internet Address      Physical Address      Type\r\n  192.168.1.1           aa-bb-cc-dd-ee-ff     dynamic   \r\n  192.168.1.50          00-1a-2b-3c-4d-5e     dynamic   \r\n  192.168.1.255         ff-ff-ff-ff-ff-ff     static    \r\n  224.0.0.22            01-00-5e-00-00-16     static    \r\n';
  assert.deepEqual([...parseNeighbours(win)], [['192.168.1.1', OTHER], ['192.168.1.50', MAC]]);
  assert.equal(parseNeighbours('? (192.168.1.50) at 0:1a:2b:3c:4d:5e on en0 ifscope [ethernet]\n? (192.168.1.9) at (incomplete) on en0').get('192.168.1.50'), MAC);
  assert.equal(parseNeighbours('192.168.1.50 dev eth0 lladdr 00:1a:2b:3c:4d:5e REACHABLE\n192.168.1.9 dev eth0 FAILED').size, 1);
});

test('looks only at this PC\'s own private networks', () => {
  const r = localHosts({ lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }], eth: [{ family: 'IPv4', internal: false, address: '192.168.1.5' }], wan: [{ family: 'IPv4', internal: false, address: '49.37.1.2' }] });
  assert.deepEqual(r.networks, ['192.168.1']);
  assert.equal(r.hosts.length, 253);
});

test('IP only: prints to that IP', async () => {
  const f = fake({ '192.168.1.50': MAC });
  assert.equal(await f.p.print(job('192.168.1.50', '')), '192.168.1.50');
});

test('the IP changed: finds the printer by MAC, and remembers it', async () => {
  const f = fake({ '192.168.1.77': MAC });
  assert.equal(await f.p.print(job('192.168.1.50', '00-1A-2B-3C-4D-5E')), '192.168.1.77');
  await f.p.print(job('192.168.1.50', MAC));
  assert.equal(f.sweeps(), 0);
  assert.equal(f.sent.length, 2);
});

test('MAC only, no IP known', async () => {
  const f = fake({ '192.168.1.77': MAC });
  assert.equal(await f.p.print(job('', MAC)), '192.168.1.77');
});

test('the old IP now belongs to another printer: never prints there', async () => {
  const f = fake({ '192.168.1.50': OTHER, '192.168.1.77': MAC });
  await f.p.print(job('192.168.1.50', MAC));
  assert.deepEqual(f.sent.map((x) => x[0]), ['192.168.1.77']);
});

test('printer off: says so and prints nothing', async () => {
  const f = fake({ '192.168.1.50': OTHER });
  await assert.rejects(f.p.print(job('192.168.1.50', MAC)), /was not found on this PC's network \(192\.168\.1\.x\)/);
  assert.equal(f.sent.length, 0);
});

test('on the network but not accepting print jobs', async () => {
  const f = fake({}, { arp: { '192.168.1.77': MAC } });
  await assert.rejects(f.p.print(job('', MAC)), /at 192\.168\.1\.77, but does not accept/);
});

test('a job that broke half way is not sent again', async () => {
  const f = fake({ '192.168.1.50': MAC }, { breaks: true });
  await assert.rejects(f.p.print(job('192.168.1.50', MAC)), /stopped/);
  assert.equal(f.sweeps(), 0);
});

test('real sockets: delivers every byte; a closed port is a ConnectError', async () => {
  const got = [];
  const server = net.createServer((s) => s.on('data', (d) => got.push(d)));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const data = Buffer.alloc(200_000, 7);
  await sendRaw('127.0.0.1', port, data);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(Buffer.concat(got).length, data.length);
  await new Promise((r) => server.close(r));
  await assert.rejects(sendRaw('127.0.0.1', port, data), ConnectError);
});
