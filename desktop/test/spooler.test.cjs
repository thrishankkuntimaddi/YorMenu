const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSpooler, adminCommand, TASK } = require('../src/spooler.cjs');

const decode = (args) => Buffer.from(args[args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
/** A pretend Windows. `running` and `queue` are read one value per question; the last one repeats. */
function windows({ running = [true], queue = ['0'], crash = '0|', task = '', raw = 'RESULT:0\r\n' } = {}) {
  const calls = [];
  const next = (a) => (a.length > 1 ? a.shift() : a[0]);
  const exec = async (file, args, _t, env) => {
    calls.push({ file, args, env, ps: args.includes('-EncodedCommand') ? decode(args) : '' });
    if (file === 'sc') return next(running) ? 'STATE : 4  RUNNING' : 'STATE : 1  STOPPED';
    if (file === 'schtasks') return task;
    if (/Get-PrintJob/.test(calls.at(-1).ps)) return next(queue);
    if (/Get-WinEvent/.test(calls.at(-1).ps)) return crash;
    if (/YmRaw/.test(calls.at(-1).ps)) return raw;
    return '';
  };
  return { calls, s: createSpooler({ exec, platform: 'win32', sleep: async () => {} }) };
}

test('start keeps the service on, and only "clear" deletes waiting documents', () => {
  const start = adminCommand('start');
  assert.match(start, /start= auto.*net start Spooler.*sc failure Spooler.*schtasks \/Create/);
  assert.doesNotMatch(start, /del |net stop/);
  assert.match(adminCommand('clear'), /net stop Spooler \/y & del .*spool\\PRINTERS\\\*\.\*" & net start Spooler/);
  assert.equal(adminCommand('release'), `schtasks /Delete /F /TN "${TASK}"`);
  // The command sits inside a single-quoted PowerShell text.
  for (const m of ['start', 'clear', 'release']) assert.ok(!adminCommand(m).includes("'"));
});

test('a slip that printed is fine', async () => {
  assert.equal(await windows().s.printProblem('80mm Series Printer'), '');
  assert.equal(await windows().s.printProblem(''), '');
});

test('"connected but nothing printed": the service crashes after taking the slip', async () => {
  assert.match(await windows({ running: [true, false] }).s.printProblem('80mm Series Printer'), /Print Spooler\) stopped, so nothing was printed/);
});

test('a slip stuck in the queue is reported; a slow one is not', async () => {
  assert.match(await windows({ queue: ['1'] }).s.printProblem('80mm Series Printer'), /still waiting in the Windows queue/);
  assert.equal(await windows({ queue: ['1', '1', '0'] }).s.printProblem('80mm Series Printer'), '');
});

test('the printer name never becomes part of a command', async () => {
  const w = windows();
  const evil = 'x"; Remove-Item C:\\ -Recurse; "';
  await w.s.printProblem(evil);
  const q = w.calls.find((c) => /Get-PrintJob/.test(c.ps));
  assert.equal(q.env.YM_PRINTER, evil);
  assert.ok(!q.ps.includes('Remove-Item'));
});

test('status names the file that crashed it', async () => {
  assert.deepEqual(await windows({ running: [false], crash: '6|OldPosDriver.dll\r\n', task: 'x' }).s.status(), { running: false, kept: true, crashes: 6, culprit: 'OldPosDriver.dll' });
  assert.deepEqual(await windows({ crash: '' }).s.status(), { running: true, kept: false, crashes: 0, culprit: '' });
});

test('Macs are left alone', async () => {
  const s = createSpooler({ exec: async () => { throw new Error('no'); }, platform: 'darwin' });
  assert.equal(await s.printProblem('x'), '');
  await assert.rejects(s.repair('start'), /only needed on Windows/);
});

test('direct printing: name and file stay out of the command; failures are explained', async () => {
  const w = windows();
  await w.s.printRaw('80mm "Series" Printer', 'C:\\t\\slip.bin');
  assert.deepEqual(w.calls[0].env, { YM_PRINTER: '80mm "Series" Printer', YM_FILE: 'C:\\t\\slip.bin' });
  assert.ok(!w.calls[0].ps.includes('80mm'));
  // Windows allows 32,767 characters on a command line.
  assert.ok(w.calls[0].args.join(' ').length < 20_000);
  await assert.rejects(windows({ raw: 'RESULT:1801' }).s.printRaw('x', 'f'), /error 1801/);
  await assert.rejects(windows({ raw: '', running: [false] }).s.printRaw('x', 'f'), /Print Spooler service is stopped/);
});
