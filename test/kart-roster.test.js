import test from 'node:test';
import assert from 'node:assert/strict';
import RasiKartRoster from '../src/kart-roster.js';
import KartRegistry from '../src/kart-registry.js';

const { isDemoMac, metaDefaults, ensureMeta, mergeDefaultBucket, legacyImportTarget, migrateLegacyMeta,
        rosterMacs, clampServiceH, calDefaults, ackTargetMac, PALETTE,
        equipDefaults, equipFor, needsEquipDialog,
        shouldAdoptBridgeKart } = RasiKartRoster;

test('isDemoMac: DE:MO:-Prefix erkannt, echte MACs nicht', () => {
  assert.equal(isDemoMac('DE:MO:RA:SI:00:01'), true);
  assert.equal(isDemoMac('AA:BB:CC:DD:EE:01'), false);
  assert.equal(isDemoMac(null), false);
});

test('metaDefaults: Name nach Index, Farbe aus Palette (Modulo)', () => {
  assert.deepEqual(metaDefaults(0), { name: 'Kart 1', color: PALETTE[0], lastSeenAt: null,
                                      equip: { rpm: true }, equipSet: false });
  assert.equal(metaDefaults(5).color, PALETTE[0]);   // 5 % 5 = 0
  assert.equal(metaDefaults(6).name, 'Kart 7');
});

test('equipDefaults: volle Ausstattung, frisches Objekt', () => {
  const a = equipDefaults(); const b = equipDefaults();
  assert.notEqual(a, b);
  assert.deepEqual(a, { rpm: true });
});

test('equipFor: Alt-Meta ohne equip-Feld gilt als voll ausgestattet', () => {
  assert.deepEqual(equipFor(undefined), { rpm: true });
  assert.deepEqual(equipFor({ name: 'Alt', color: '#fff', lastSeenAt: 1 }),
                   { rpm: true });
});

test('equipFor: fehlende oder unbrauchbare Flags fallen auf true zurueck', () => {
  assert.deepEqual(equipFor({ equip: { rpm: false } }), { rpm: false });
  assert.deepEqual(equipFor({ equip: {} }), { rpm: true });
  assert.deepEqual(equipFor({ equip: { rpm: 'ja' } }), { rpm: true });
  // Alt-Save mit entferntem display-Flag bleibt ladbar (Feld wird ignoriert)
  assert.deepEqual(equipFor({ equip: { rpm: false, display: true } }), { rpm: false });
});

test('needsEquipDialog: nur echte, unbestaetigte Karts', () => {
  assert.equal(needsEquipDialog({ equipSet: false }, 'AA:BB'), true);
  assert.equal(needsEquipDialog({ equipSet: true }, 'AA:BB'), false);
  assert.equal(needsEquipDialog({ equipSet: false }, 'DE:MO:RA:SI:00:01'), false);
  assert.equal(needsEquipDialog({ equipSet: false }, 'default'), false);
  assert.equal(needsEquipDialog(null, 'AA:BB'), false);
});

test('shouldAdoptBridgeKart: bekannt ODER frisch aktiv, sonst NVS-Altlast', () => {
  assert.equal(shouldAdoptBridgeKart({ known: true, age: 99999 }), true);
  assert.equal(shouldAdoptBridgeKart({ known: false, age: 1200 }), true);
  assert.equal(shouldAdoptBridgeKart({ known: false, age: 99999 }), false);
  assert.equal(shouldAdoptBridgeKart({ known: false, age: null }), false);
  assert.equal(shouldAdoptBridgeKart({ known: false, age: 60000 }), false);
  assert.equal(shouldAdoptBridgeKart(null), false);
});

test('ensureMeta: legt Default an, laesst Bestehendes unangetastet', () => {
  const map = {};
  const r1 = ensureMeta(map, 'AA:01', 0);
  assert.equal(r1.created, true);
  assert.equal(map['AA:01'].name, 'Kart 1');
  map['AA:01'].name = 'Blitz';
  const r2 = ensureMeta(map, 'AA:01', 3);
  assert.equal(r2.created, false);
  assert.equal(r2.entry.name, 'Blitz');
});

test('migrateLegacyMeta: uebernimmt Name/Farbe, ergaenzt lastSeenAt', () => {
  const map = {};
  const legacy = JSON.stringify({ 'AA:01': { name: 'Rot', color: '#e85a7a' } });
  assert.equal(migrateLegacyMeta(map, legacy), true);
  assert.deepEqual(map['AA:01'], { name: 'Rot', color: '#e85a7a', lastSeenAt: null });
});

test('migrateLegacyMeta: nur wenn Ziel leer (idempotent)', () => {
  const map = { 'BB:02': { name: 'Neu', color: '#3aa0e8', lastSeenAt: 5 } };
  const legacy = JSON.stringify({ 'AA:01': { name: 'Alt', color: '#fff' } });
  assert.equal(migrateLegacyMeta(map, legacy), false);
  assert.equal(map['AA:01'], undefined);
});

test('migrateLegacyMeta: korruptes JSON / null wirft nicht', () => {
  assert.equal(migrateLegacyMeta({}, '{kaputt'), false);
  assert.equal(migrateLegacyMeta({}, null), false);
  assert.equal(migrateLegacyMeta({}, JSON.stringify({ 'AA:01': 'quatsch' })), false);
});

test('migrateLegacyMeta: Nicht-Hex-Farbe faellt auf Palette zurueck', () => {
  const map = {};
  const legacy = JSON.stringify({ 'AA:01': { name: 'Rot', color: 'red;background:url(x)' } });
  assert.equal(migrateLegacyMeta(map, legacy), true);
  assert.equal(map['AA:01'].color, PALETTE[0]);
});

test('rosterMacs: Registry zuerst (Reihenfolge erhalten), offline nach lastSeenAt', () => {
  const meta = {
    'OF:ALT': { name: 'a', color: '#fff', lastSeenAt: 100 },
    'ON:01':  { name: 'b', color: '#fff', lastSeenAt: 999 },
    'OF:NEU': { name: 'c', color: '#fff', lastSeenAt: 200 },
  };
  assert.deepEqual(rosterMacs(meta, ['ON:01', 'DE:MO:RA:SI:00:01']),
    ['ON:01', 'DE:MO:RA:SI:00:01', 'OF:NEU', 'OF:ALT']);
  assert.deepEqual(rosterMacs({}, []), []);
});

test('rosterMacs: default-Platzhalter-Bucket wird nie angezeigt', () => {
  const meta = { 'default': { name: 'x', color: '#fff', lastSeenAt: 9 },
                 'AA:01': { name: 'a', color: '#fff', lastSeenAt: 1 } };
  assert.deepEqual(rosterMacs(meta, ['default', 'ON:01']), ['ON:01', 'AA:01']);
});

test('clampServiceH: 0..500, NaN -> 0', () => {
  assert.equal(clampServiceH(10.5), 10.5);
  assert.equal(clampServiceH(-3), 0);
  assert.equal(clampServiceH(9999), 500);
  assert.equal(clampServiceH('abc'), 0);
});

test('calDefaults: frisches Objekt mit Registry-Defaults', () => {
  const a = calDefaults(); const b = calDefaults();
  assert.notEqual(a, b);
  assert.deepEqual(a, { gxZero: 0, gyZero: 0, swapG: false, invertGx: false,
                        invertGy: false, invertYaw: false, invertRollRate: false,
                        rollZero: 0, mountUpsideDown: false });
});

// kart-roster.calDefaults ist bewusst zu kart-registry.makeKartState()
// dupliziert (die Registry bleibt dependency-frei). Der Kommentar dort
// verlangt, beide zu pflegen -- hier steht der Test, der es einfordert.
test('calDefaults: deckt sich Feld fuer Feld mit der Registry', () => {
  assert.deepEqual(calDefaults(), KartRegistry.makeKartState().calibration);
});

test('ackTargetMac: from_mac gewinnt, wenn ein Fenster offen ist', () => {
  assert.equal(ackTargetMac('BB:02', 'AA:01', ['AA:01', 'BB:02']), 'BB:02');
});

test('ackTargetMac: ohne from_mac (alte Firmware) -> letztes Anfrage-Ziel', () => {
  assert.equal(ackTargetMac(null, 'AA:01', ['AA:01', 'BB:02']), 'AA:01');
});

test('ackTargetMac: kein passendes offenes Fenster -> null', () => {
  assert.equal(ackTargetMac('CC:03', 'AA:01', ['BB:02']), null);
  assert.equal(ackTargetMac(null, null, ['AA:01']), null);
  assert.equal(ackTargetMac('AA:01', null, null), null);
});

test('ensureMeta: vergebener Default-Name -> naechste freie Nummer', () => {
  const map = {};
  ensureMeta(map, 'AA:01', 0);
  // Zweites Kart mit demselben Wunsch-Index (z. B. indexOf() === -1, weil
  // es gerade nicht funkt) darf nicht wieder "Kart 1" heissen.
  ensureMeta(map, 'BB:02', 0);
  assert.equal(map['AA:01'].name, 'Kart 1');
  assert.equal(map['BB:02'].name, 'Kart 2');
  assert.notEqual(map['BB:02'].color, map['AA:01'].color);
});

test('ensureMeta: eigener Name blockiert die Nummer nicht', () => {
  const map = { 'AA:01': { name: 'Blitz', color: PALETTE[0], lastSeenAt: null } };
  ensureMeta(map, 'BB:02', 0);
  assert.equal(map['BB:02'].name, 'Kart 1');
});

test('mergeDefaultBucket: erstes echtes Kart erbt, Platzhalter verschwindet', () => {
  const cal = { default: { gxZero: 7 } };
  const eng = { default: { totalMs: 5 }, 'AA:01': { totalMs: 99 } };
  const meta = { default: { name: 'Kart 1' }, 'AA:01': { name: 'Kart 1' } };
  assert.equal(mergeDefaultBucket({ cal, eng, meta }, 'default'), true);
  assert.deepEqual(cal, { 'AA:01': { gxZero: 7 } });   // Luecke gefuellt
  assert.deepEqual(eng, { 'AA:01': { totalMs: 99 } }); // Eigenes bleibt
  assert.deepEqual(meta, { 'AA:01': { name: 'Kart 1' } });
});

test('mergeDefaultBucket: ohne echtes Kart bleibt alles stehen', () => {
  const cal = { default: { gxZero: 7 } };
  const meta = { default: { name: 'Kart 1' }, 'DE:MO:RA:SI:00:01': { name: 'Demo' } };
  assert.equal(mergeDefaultBucket({ cal, meta }, 'default'), false);
  assert.deepEqual(cal, { default: { gxZero: 7 } });
});

test('mergeDefaultBucket: ohne Platzhalter passiert nichts', () => {
  const cal = { 'AA:01': { gxZero: 1 } };
  assert.equal(mergeDefaultBucket({ cal }, 'default'), false);
  assert.deepEqual(cal, { 'AA:01': { gxZero: 1 } });
});

test('ensureMeta: der default-Platzhalter blockiert "Kart 1" nicht', () => {
  const map = { default: { name: 'Kart 1', color: PALETTE[0], lastSeenAt: null } };
  ensureMeta(map, 'AA:01', 0);
  assert.equal(map['AA:01'].name, 'Kart 1');
});

test('isValidMac: Bridge- und Demo-Form ja, alles andere nein', () => {
  assert.equal(RasiKartRoster.isValidMac('aa:bb:cc:dd:ee:ff'), true);
  assert.equal(RasiKartRoster.isValidMac('DE:MO:RA:SI:00:01'), true);
  for (const bad of ['default', '__proto__', 'aa:bb:cc:dd:ee', 'aa:bb:cc:dd:ee:ff:00',
                     '"><img src=x>', '', null, undefined, 42, 'aa-bb-cc-dd-ee-ff']) {
    assert.equal(RasiKartRoster.isValidMac(bad), false, String(bad));
  }
});

test('legacyImportTarget: aktives echtes Kart gewinnt', () => {
  assert.equal(legacyImportTarget('AA:01', { cal: { 'BB:02': {} } }, 'default'), 'AA:01');
});

test('legacyImportTarget: ohne aktives Kart das erste gespeicherte echte', () => {
  const maps = { meta: { 'DE:MO:RA:SI:00:01': {}, 'BB:02': {} }, cal: { default: {}, 'CC:03': {} } };
  assert.equal(legacyImportTarget(null, maps, 'default'), 'BB:02');
  assert.equal(legacyImportTarget('DE:MO:RA:SI:00:01', maps, 'default'), 'BB:02');
  assert.equal(legacyImportTarget('default', maps, 'default'), 'BB:02');
});

test('legacyImportTarget: ohne echtes Kart der Platzhalter', () => {
  assert.equal(legacyImportTarget(null, { cal: { default: {} }, meta: { 'DE:MO:RA:SI:00:01': {} } }, 'default'), 'default');
  assert.equal(legacyImportTarget(null, null, 'default'), 'default');
});
