// Finding and printing to thermal printers on the restaurant's own network.
//
// A printer on DHCP gets its IP address from the router, and the router may give it a new one
// after a restart. Its MAC address (printed on the self-test page) never changes. So a printer
// can be saved by MAC: before printing we look up which IP that MAC has right now.
//
// No Electron in here, so it can be tested with plain Node.
const net = require('node:net');
const os = require('node:os');
const { execFile } = require('node:child_process');

const exec = (file, args, timeout = 4000) => new Promise((resolve) => {
  execFile(file, args, { timeout, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout)));
});

/** Printers must be on the restaurant's own network; never let a print job reach the internet. */
function isLocalAddress(host) {
  if (!net.isIPv4(host)) return false;
  const [a, b] = host.split('.').map(Number);
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

/** "00-1A-2B-3C-4D-5E", "0:1a:2b:3c:4d:5e" or "001a2b3c4d5e" → "00:1a:2b:3c:4d:5e"; '' if it is not a MAC. */
function normaliseMac(value) {
  const s = String(value ?? '').trim().toLowerCase();
  let parts = s.split(/[-:]/);
  if (parts.length === 1 && /^[0-9a-f]{12}$/.test(s)) parts = s.match(/../g);
  if (parts.length !== 6 || !parts.every((p) => /^[0-9a-f]{1,2}$/.test(p))) return '';
  const mac = parts.map((p) => p.padStart(2, '0')).join(':');
  return mac === '00:00:00:00:00:00' || mac === 'ff:ff:ff:ff:ff:ff' ? '' : mac;
}

/** Reads `arp -a` (Windows, macOS) and `ip neigh` (Linux): Map of IP → MAC. */
function parseNeighbours(text) {
  const out = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const ip = line.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/)?.[0];
    const mac = normaliseMac(line.match(/(?:^|[\s])((?:[0-9a-f]{1,2}[-:]){5}[0-9a-f]{1,2})(?=\s|$)/i)?.[1]);
    if (ip && mac && isLocalAddress(ip)) out.set(ip, mac);
  }
  return out;
}

async function neighbours() {
  if (process.platform === 'linux') {
    const t = await exec('ip', ['neigh']);
    if (t) return parseNeighbours(t);
  }
  // macOS: -n skips slow name lookups.
  return parseNeighbours(await exec('arp', process.platform === 'win32' ? ['-a'] : ['-an']));
}

/** Every other address on this PC's networks. Large networks: only the 254 addresses around this PC. */
function localHosts(interfaces = os.networkInterfaces()) {
  const own = new Set(), prefixes = new Set();
  for (const list of Object.values(interfaces)) {
    for (const i of list ?? []) {
      if ((i.family !== 'IPv4' && i.family !== 4) || i.internal || !isLocalAddress(i.address) || i.address.startsWith('169.254.')) continue;
      own.add(i.address);
      prefixes.add(i.address.split('.').slice(0, 3).join('.'));
    }
  }
  const nets = [...prefixes].slice(0, 6);
  return { networks: nets, hosts: nets.flatMap((p) => Array.from({ length: 254 }, (_, n) => `${p}.${n + 1}`)).filter((h) => !own.has(h)) };
}

/** Does something answer on this port? */
function probe(host, port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host, port });
    const end = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => end(false));
    s.on('connect', () => end(true));
    s.on('error', () => end(false));
  });
}

async function pool(items, size, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

/** A connection that failed before any byte was sent, so trying another address cannot print twice. */
class ConnectError extends Error {}

function sendRaw(host, port, data, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    let done = false, connected = false;
    const finish = (err) => { if (done) return; done = true; sock.destroy(); if (err) reject(err); else resolve(); };
    const fail = (msg) => finish(connected ? new Error(msg) : new ConnectError(msg));
    sock.setTimeout(timeoutMs);
    sock.on('connect', () => { connected = true; sock.end(data, () => setTimeout(() => finish(), 200)); });
    sock.on('timeout', () => fail(connected
      ? `The printer at ${host} stopped answering while printing. Check its paper and cover, then print again if nothing came out.`
      : `No printer answered at ${host}:${port}. Check it is on and on the same Wi-Fi / LAN. Its IP address may have changed: use Find printers in YorMenu → Printer.`));
    sock.on('error', (e) => fail(
      e.code === 'ECONNREFUSED' ? `${host} answered but refused to print on port ${port}. The port is usually 9100, or that address now belongs to another device: use Find printers in YorMenu → Printer.`
        : ['EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN'].includes(e.code) ? `The printer at ${host} cannot be reached from this PC. Check both are on the same Wi-Fi / LAN. Its IP address may have changed: use Find printers in YorMenu → Printer.`
          : `Printer at ${host}: ${e.message}`));
  });
}

/** `deps` lets the tests replace the network. */
function createNetPrinter(deps = {}) {
  const d = { neighbours, localHosts, probe, sendRaw, ...deps };
  /** MAC → IP that worked last time. */
  const known = new Map();
  const sweeps = new Map();

  /** Knock on every address: what answers on the printer port, and (as a side effect) everyone's MAC. */
  async function sweep(port) {
    const { hosts, networks } = d.localHosts();
    const open = [];
    await pool(hosts, 64, async (h) => { if (await d.probe(h, port)) open.push(h); });
    const macs = await d.neighbours();
    const last = (ip) => Number(ip.split('.')[3]);
    return { networks, macs, printers: open.sort((a, b) => last(a) - last(b)).map((host) => ({ host, port, mac: macs.get(host) ?? '' })) };
  }
  /** Bill and KOT printers often fail together; share one search between them. */
  function search(port) {
    if (!sweeps.has(port)) sweeps.set(port, sweep(port).finally(() => sweeps.delete(port)));
    return sweeps.get(port);
  }

  async function findByMac(mac, port) {
    for (const [ip, m] of await d.neighbours()) if (m === mac && await d.probe(ip, port)) return ip;
    const r = await search(port);
    const hit = r.printers.find((p) => p.mac === mac);
    if (hit) return hit.host;
    const seen = [...r.macs].find(([, m]) => m === mac)?.[0];
    if (seen) throw new Error(`The printer ${mac} is on the network at ${seen}, but does not accept printing on port ${port}. Switch the printer off and on, and check the port on its self-test page.`);
    throw new Error(r.networks.length
      ? `The printer ${mac} was not found on this PC's network (${r.networks.map((n) => `${n}.x`).join(', ')}). Check it is on and its LAN cable goes to the same router as this PC. If its self-test page shows no IP address, the router has not given it one yet.`
      : 'This PC is not connected to a Wi-Fi / LAN network, so it cannot reach the printer.');
  }

  /** Prints and returns the IP address that was used. */
  async function print({ host, port, mac, data }) {
    const wanted = normaliseMac(mac);
    if (!wanted) { await d.sendRaw(host, port, data); return host; }
    const first = known.get(wanted) || host;
    if (first && isLocalAddress(first) && await d.probe(first, port, 2500)) {
      // The router may have given the old address to another printer: check who is there.
      const there = (await d.neighbours()).get(first);
      if (!there || there === wanted) {
        try { await d.sendRaw(first, port, data); known.set(wanted, first); return first; } catch (e) { if (!(e instanceof ConnectError)) throw e; }
      }
    }
    known.delete(wanted);
    const now = await findByMac(wanted, port);
    await d.sendRaw(now, port, data);
    known.set(wanted, now);
    return now;
  }

  return { print, search, findByMac };
}

module.exports = { createNetPrinter, normaliseMac, parseNeighbours, isLocalAddress, localHosts, ConnectError, sendRaw, probe };
