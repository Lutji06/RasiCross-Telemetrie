import test from 'node:test';
import assert from 'node:assert/strict';
import F from '../src/frame.js';

// Hex-Fixtures stammen aus esp_libs/frame.py (frame.pack) -- der Decoder
// hier muss dieselben Werte liefern wie frame.unpack in Python.
const FULL = '03d2049c0e7210360124ffd4038bfc7b00398c901d532e5afcbe025000d20458fba9030300';
const BARE = '03ffff64000000000000000000000000000000000000000000000000000000000016000000';

test('unpackHex: volles Paket entspricht frame.unpack (Python)', () => {
  assert.deepEqual(F.unpackHex(FULL), {
    seq: 1234, speed: 37.4, rpm: 4210, gx: 0.31, gy: -0.22, gz: 0.98,
    yaw: -88.5, roll: 12.3, lat: 49.6012345, lon: -6.1198765,
    gps_fix: 1, gps_health: 'ok', pulse_hz: 70.2, send_ms: 80,
    spd_src: 'wheel', imu_cal: 1, glitch: 3,
    batt_warn: 2, vbat: 12.34, soc: 88, mtemp: -5,
  });
});

test('unpackHex: ohne Akku/Temperatur fehlen die Felder (wie in Python)', () => {
  const d = F.unpackHex(BARE);
  assert.equal(d.seq, 65535);
  assert.equal(d.speed, 1);
  assert.equal(d.gps_health, 'disabled');
  assert.equal(d.spd_src, 'none');
  for (const k of ['batt_warn', 'vbat', 'soc', 'mtemp']) assert.ok(!(k in d), k);
});

test('unpackHex: falsche Laenge, Version oder Zeichen -> null', () => {
  assert.equal(F.unpackHex(FULL.slice(2)), null);
  assert.equal(F.unpackHex('04' + FULL.slice(2)), null);
  assert.equal(F.unpackHex('zz' + FULL.slice(2)), null);
  assert.equal(F.unpackHex(null), null);
  assert.equal(F.unpackHex(''), null);
});

test('expandBridgeLine: ergibt das Paket der alten JSON-Zeile', () => {
  const d = F.expandBridgeLine({ f: FULL, m: 'DEAD00000001', l: 7, b: 123456, r: -63 });
  assert.equal(d.from_mac, 'de:ad:00:00:00:01');
  assert.equal(d.rssi, -63);
  assert.equal(d.lost, 7);
  assert.equal(d.bridge_ms, 123456);
  assert.equal(d.rpm, 4210);
});

test('expandBridgeLine: ohne RSSI bleibt das Feld weg; kaputte MAC -> null', () => {
  const d = F.expandBridgeLine({ f: BARE, m: 'dead00000001', l: 0, b: 1 });
  assert.ok(!('rssi' in d));
  assert.equal(F.expandBridgeLine({ f: BARE, m: 'dead' }), null);
  assert.equal(F.expandBridgeLine({ f: BARE, m: '<img src=x>x' }), null);
  assert.equal(F.expandBridgeLine({ f: 'kaputt', m: 'dead00000001' }), null);
  assert.equal(F.expandBridgeLine(null), null);
});
