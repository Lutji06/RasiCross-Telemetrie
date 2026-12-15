import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CHUNK, b64, ERROR_TEXT, createTransfer } from '../src/ota-transfer.js';

const MAC = 'aa:bb:cc:dd:ee:ff';
const ID = '0123456789abcdef';

function makeFiles() {
  const mk = (n, seed) => Uint8Array.from({ length: n }, (_, k) => (k * 7 + seed) & 255);
  const files = { 'alpha.mpy': mk(300, 1), 'beta.mpy': mk(120, 2), 'gamma.py': mk(11, 3) };
  const manifest = {
    device: 'kart', id: ID, label: 'v2', micropython: '1.28', total: 0,
    files: Object.entries(files).map(([name, u8]) => ({
      name, size: u8.length, sha256: createHash('sha256').update(u8).digest('hex'),
    })),
  };
  manifest.total = manifest.files.reduce((a, f) => a + f.size, 0);
  return { files, manifest };
}

// Spiegel von esp_libs/ota.py (OtaReceiver) -- gleiche Ack-Semantik.
function fakeDevice({ dropEvery = 0, loseSessionAt = 0, rollback = false, free = 1e9, dev = 'kart', loseEndAck = false, stateOnData = false } = {}) {
  const d = {
    rid: '', n: 0, sz: 0, files: [], bufs: [], cur: 0, declared: 0, active: false,
    state: 'ok', installed: { id: 'oldoldoldoldold0', lbl: 'v1' }, pending: null,
    count: 0, dataSeen: 0, lost: false, log: [],
  };
  const nextI = () => (!d.files.length ? 0 : (d.cur >= d.files[d.files.length - 1][1] ? d.files.length : d.files.length - 1));
  const nextO = () => (!d.files.length || d.cur >= d.files[d.files.length - 1][1] ? 0 : d.cur);
  const ack = (s, e, i) => {
    const a = { type: 'ota_ack', s, i: i ?? nextI(), o: nextO() };
    if (e) a.e = e;
    return a;
  };
  const reset = () => { d.rid = ''; d.n = 0; d.sz = 0; d.files = []; d.bufs = []; d.cur = 0; d.declared = 0; };
  const info = () => ({ type: 'ota_info', dev, id: d.installed.id, lbl: d.installed.lbl, st: d.state, mpy: '1.28', free });
  function handle(m) {
    switch (m.type) {
      case 'ota_info': return info();
      case 'ota_begin': {
        if (d.state === 'ready' || d.state === 'trial') return ack('begin', 'state');
        if (m.id === d.rid && d.rid) { d.active = true; return ack('begin'); }
        reset(); d.active = false;
        if (free < m.sz + 16384) return ack('begin', 'space');
        d.rid = m.id; d.lbl = m.lbl; d.n = m.n; d.sz = m.sz; d.active = true;
        return ack('begin');
      }
      case 'ota_file': {
        if (!d.active) return ack('file', 'state');
        const last = d.files[d.files.length - 1];
        if (last && m.i === d.files.length - 1 && last[0] === m.name && last[1] === m.sz && last[2] === m.sha) return ack('file');
        if (m.i !== d.files.length || m.i >= d.n || (last && d.cur < last[1])) return ack('file', 'state');
        d.files.push([m.name, m.sz, m.sha]); d.bufs.push([]); d.declared += m.sz; d.cur = 0;
        return ack('file');
      }
      case 'ota_data': {
        if (!d.active || !d.files.length) return ack('data', 'state');
        d.dataSeen++;
        if (stateOnData) return ack('data', 'state');
        if (loseSessionAt && d.dataSeen === loseSessionAt && !d.lost) {
          d.lost = true; reset(); d.active = false; return ack('data', 'state');
        }
        if (m.i !== d.files.length - 1) return ack('data', 'state');
        if (m.o < d.cur) return ack('data');
        if (m.o > d.cur) return ack('data', 'gap');
        const chunk = Buffer.from(m.d, 'base64');
        d.bufs[m.i].push(chunk); d.cur += chunk.length;
        return ack('data');
      }
      case 'ota_end': {
        const last = d.files[d.files.length - 1];
        if (!d.active || d.files.length !== d.n || !last || d.cur < last[1]) return ack('end', 'state');
        for (let k = 0; k < d.files.length; k++) {
          const h = createHash('sha256').update(Buffer.concat(d.bufs[k])).digest('hex');
          if (h !== d.files[k][2]) { reset(); d.active = false; return ack('end', 'hash', k); }
        }
        d.received = Object.fromEntries(d.files.map((f, k) => [f[0], new Uint8Array(Buffer.concat(d.bufs[k]))]));
        d.state = 'ready'; d.active = false;
        if (loseEndAck) { d.reboot(); return null; }
        return ack('end');
      }
      case 'ota_abort': reset(); d.active = false; return ack('abort');
      default: return null;
    }
  }
  d.receive = (m) => {
    d.log.push(m);
    d.count++;
    let drop = null;
    if (dropEvery && d.count % dropEvery === 0) drop = (d.count / dropEvery) % 2 ? 'req' : 'reply';
    if (drop === 'req') return null;
    const r = handle(m);
    return drop === 'reply' ? null : r;
  };
  d.reboot = () => {
    if (d.state === 'ready') {
      if (rollback) d.state = 'rolledback';
      else { d.installed = { id: d.rid, lbl: d.lbl }; d.state = 'trial'; }
    }
    reset(); d.active = false;
  };
  d.confirm = () => { if (d.state === 'trial') d.state = 'ok'; };
  return d;
}

function setup(devOpts, tOpts = {}, files = makeFiles()) {
  const dev = fakeDevice(devOpts);
  const clock = { t: 0 };
  const out = [];
  const phases = [];
  const mac = 'mac' in tOpts ? tOpts.mac : MAC;
  const t = createTransfer({
    manifest: files.manifest, files: files.files, mac,
    send: (o) => out.push(o), now: () => clock.t,
    onUpdate: (x) => { if (phases[phases.length - 1] !== x.phase) phases.push(x.phase); },
    ...tOpts,
  });
  const reply = (r) => {
    if (!r) return;
    const msg = mac ? { ...r, from_mac: mac } : { ...r };
    t.handle(msg);
  };
  // liefert alle ausstehenden Nachrichten ans Geraet; true, wenn etwas lief
  const pump = () => {
    let any = false;
    while (out.length) { any = true; reply(dev.receive(out.shift())); }
    return any;
  };
  const run = (maxSteps = 5000, until) => {
    for (let k = 0; k < maxSteps; k++) {
      if (until && until()) return;
      if (t.phase === 'done' || t.phase === 'failed' || t.phase === 'aborted') return;
      if (t.phase === 'reboot') return;
      if (!pump()) { clock.t += 801; t.tick(); }
    }
    throw new Error('hing: ' + t.phase);
  };
  return { dev, t, clock, out, phases, run, pump, reply, files };
}

function bytesEqual(a, b) {
  return a && b && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
}

test('b64 entspricht Buffer.base64', () => {
  for (const n of [0, 1, 2, 3, 120]) {
    const u8 = Uint8Array.from({ length: n }, (_, k) => (k * 37 + 5) & 255);
    assert.equal(b64(u8), Buffer.from(u8).toString('base64'));
  }
  assert.equal(CHUNK, 120);
});

test('vollstaendiges Update ohne Verlust', () => {
  const s = setup();
  s.t.start();
  s.run();
  assert.equal(s.t.phase, 'reboot');
  assert.equal(s.dev.state, 'ready');
  s.dev.reboot();
  s.reply({ type: 'ota_info', dev: 'kart', id: ID, lbl: 'v2', st: 'trial', mpy: '1.28', free: 1 });
  assert.equal(s.t.phase, 'reboot');
  s.dev.confirm();
  s.reply(s.dev.receive({ type: 'ota_info' }));
  assert.equal(s.t.phase, 'done');
  assert.deepEqual(s.t.result, { ok: true });
  assert.equal(s.t.progress, 1);
  assert.deepEqual([...new Set(s.phases)], ['begin', 'file', 'data', 'end', 'reboot', 'done']);
  for (const [name, u8] of Object.entries(s.files.files)) assert.ok(bytesEqual(s.dev.received[name], u8), name);
  assert.ok(s.dev.log.filter((m) => m.type !== 'ota_info').every((m) => m.target_mac === MAC));
});

test('jedes 3. Paket geht verloren', () => {
  const s = setup({ dropEvery: 3 });
  s.t.start();
  s.run();
  assert.equal(s.t.phase, 'reboot');
  s.dev.reboot(); s.dev.confirm();
  for (let k = 0; k < 5 && s.t.phase !== 'done'; k++) s.reply(s.dev.receive({ type: 'ota_info' }));
  assert.equal(s.t.phase, 'done');
  for (const [name, u8] of Object.entries(s.files.files)) assert.ok(bytesEqual(s.dev.received[name], u8), name);
});

test('Geraet verliert Sitzung mitten drin', () => {
  const s = setup({ loseSessionAt: 3 });
  s.t.start();
  s.run();
  assert.equal(s.t.phase, 'reboot');
  assert.ok(s.dev.log.filter((m) => m.type === 'ota_begin').length >= 2);
  s.dev.reboot(); s.dev.confirm();
  s.reply(s.dev.receive({ type: 'ota_info' }));
  assert.equal(s.t.phase, 'done');
  for (const [name, u8] of Object.entries(s.files.files)) assert.ok(bytesEqual(s.dev.received[name], u8), name);
});

test('keine Antwort', () => {
  const s = setup();
  s.t.start();
  s.out.length = 0;
  for (let k = 0; k < 30 && s.t.phase !== 'failed'; k++) { s.clock.t += 801; s.t.tick(); s.out.length = 0; }
  assert.equal(s.t.phase, 'failed');
  assert.equal(s.t.result.ok, false);
  assert.equal(s.t.result.code, 'timeout');
  assert.equal(s.t.result.text, ERROR_TEXT.timeout);
});

test('Geraetefehler', () => {
  const files = makeFiles();
  files.manifest.files[1].sha256 = '0'.repeat(64);
  const a = setup({}, {}, files);
  a.t.start(); a.run();
  assert.equal(a.t.phase, 'failed');
  assert.equal(a.t.result.code, 'hash');
  assert.equal(a.t.result.text, ERROR_TEXT.hash);

  const b = setup({ free: 100 });
  b.t.start(); b.run();
  assert.equal(b.t.phase, 'failed');
  assert.equal(b.t.result.code, 'space');
  assert.equal(b.t.result.text, 'Zu wenig Speicher auf dem Gerät.');
});

test('Rueckfall nach Neustart', () => {
  const s = setup({ rollback: true });
  s.t.start(); s.run();
  s.dev.reboot();
  s.reply(s.dev.receive({ type: 'ota_info' }));
  assert.equal(s.t.phase, 'failed');
  assert.equal(s.t.result.code, 'rolled_back');

  const w = setup();
  w.t.start(); w.run();
  w.reply({ type: 'ota_info', dev: 'kart', id: 'x', lbl: '', st: 'ready', mpy: '1.28', free: 1 });
  w.reply({ type: 'ota_info', dev: 'kart', id: ID, lbl: '', st: 'trial', mpy: '1.28', free: 1 });
  assert.equal(w.t.phase, 'reboot');
  w.clock.t += 120000;
  w.t.tick();
  assert.equal(w.t.phase, 'failed');
  assert.equal(w.t.result.code, 'reboot_timeout');
  assert.equal(w.t.result.text, ERROR_TEXT.reboot_timeout);
});

test('reboot pollt ota_info', () => {
  for (const mac of [MAC, null]) {
    const s = setup({ dev: mac ? 'kart' : 'bridge' }, { mac });
    s.t.start(); s.run();
    assert.equal(s.t.phase, 'reboot');
    s.out.length = 0;
    s.clock.t += 3000; s.t.tick();
    assert.equal(s.out.length, 1);
    assert.equal(s.out[0].type, 'ota_info');
    if (mac) assert.equal(s.out[0].target_mac, MAC);
    else assert.equal('target_mac' in s.out[0], false);
    s.clock.t += 1000; s.t.tick();
    assert.equal(s.out.length, 1);
    s.clock.t += 2000; s.t.tick();
    assert.equal(s.out.length, 2);
  }
});

test('abort', () => {
  const s = setup();
  s.t.start();
  s.out.length = 0;
  s.t.abort();
  assert.equal(s.out[0].type, 'ota_abort');
  assert.equal(s.t.phase, 'aborted');
  assert.equal(s.t.result.code, 'aborted');
  assert.equal(s.t.result.text, ERROR_TEXT.aborted);
});

test('Zeilen bleiben unter 250 Byte', () => {
  const mac = 'de:ad:be:ef:00:01';
  const name = 'abcdefghijklmnopqrstuvwxyz.m'; // 28 Zeichen
  assert.equal(name.length, 28);
  const u8 = new Uint8Array(CHUNK).fill(255);
  const files = {};
  const list = [];
  for (let k = 0; k < 100; k++) { list.push({ name: k === 99 ? name : 'f' + k + '.py', size: 5, sha256: 'f'.repeat(64) }); }
  files[name] = u8;
  const manifest = { id: 'f'.repeat(16), label: 'L'.repeat(20), micropython: '1.28', total: 1e6, files: list };
  const out = [];
  const big = new Uint8Array(1000000);
  const f2 = { [name]: big };
  for (const l of list) if (l.name !== name) f2[l.name] = new Uint8Array(5);
  list[99].size = 1000000;
  const t = createTransfer({ manifest, files: f2, mac, send: (o) => out.push(o), now: () => 0 });
  t.start();
  t.handle({ type: 'ota_ack', s: 'begin', i: 99, o: 0, from_mac: mac });
  t.handle({ type: 'ota_ack', s: 'file', i: 99, o: 999000, from_mac: mac });
  const kinds = out.map((m) => m.type);
  assert.deepEqual(kinds, ['ota_begin', 'ota_file', 'ota_data']);
  assert.equal(out[2].i, 99);
  assert.equal(out[2].o, 999000);
  for (const m of out) assert.ok(JSON.stringify(m).length <= 250, JSON.stringify(m).length + ' ' + m.type);
  // Datenzeile mit o 999999 (eine Stelle laenger) ebenfalls
  t.handle({ type: 'ota_ack', s: 'data', i: 99, o: 999879, from_mac: mac });
  assert.ok(JSON.stringify(out[3]).length <= 250);
});

test('Nachrichten anderer Geraete', () => {
  const s = setup();
  s.t.start();
  assert.equal(s.t.handle({ type: 'ota_ack', s: 'begin', i: 0, o: 0, from_mac: '11:22:33:44:55:66' }), false);
  assert.equal(s.t.handle({ type: 'ota_info', dev: 'bridge', id: 'x', st: 'ok' }), false);
  assert.equal(s.t.handle({ type: 'ota_ack', s: 'begin', i: 0, o: 0, from_mac: MAC }), true);
  const b = setup({}, { mac: null });
  b.t.start();
  assert.equal(b.t.handle({ type: 'ota_ack', s: 'begin', i: 0, o: 0, from_mac: MAC }), false);
  assert.equal(b.t.handle({ type: 'ota_ack', s: 'begin', i: 0, o: 0 }), true);
});

test('veraltetes data-Ack wird ignoriert', () => {
  const s = setup();
  const one = () => s.reply(s.dev.receive(s.out.shift()));
  s.t.start();
  one();                        // begin -> file in out
  one();                        // file -> data in out
  assert.equal(s.out[0].type, 'ota_data');
  one();                        // data -> naechstes data in out
  assert.equal(s.out.length, 1);
  const n = s.out.length;
  s.t.handle({ type: 'ota_ack', s: 'data', i: s.out[0].i, o: s.out[0].o, from_mac: MAC });
  assert.equal(s.out.length, n);
});

test('end-Ack geht verloren', () => {
  const s = setup({ loseEndAck: true });
  s.t.start();
  s.run();
  assert.equal(s.dev.state, 'trial');
  assert.equal(s.t.phase, 'reboot');
  s.dev.confirm();
  s.reply(s.dev.receive({ type: 'ota_info' }));
  assert.equal(s.t.phase, 'done');
  assert.deepEqual(s.t.result, { ok: true });
});

test('dauerhaftes state auf data endet failed', () => {
  const s = setup({ stateOnData: true });
  s.t.start();
  let msgs = 0;
  for (let k = 0; k < 2000 && s.t.phase !== 'failed'; k++) {
    while (s.out.length) { msgs++; s.reply(s.dev.receive(s.out.shift())); }
    s.clock.t += 801; s.t.tick();
  }
  assert.equal(s.t.phase, 'failed');
  assert.ok(['state', 'timeout'].includes(s.t.result.code));
  assert.ok(msgs < 200, String(msgs));
});
