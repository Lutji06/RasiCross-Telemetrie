import test from 'node:test';
import assert from 'node:assert/strict';
import { mpyCompatible, deviceStatus, blockReason, warnings } from '../src/ota-rules.js';

const MAN = { id: 'aaaaaaaaaaaaaaaa', label: 'v2', micropython: '1.28', files: [], total: 0 };
const OK = {
  demo: false, connected: true, raceStatus: 'idle', busy: false, isBridge: false,
  bridgeOta: true, online: true, info: { id: 'x', lbl: 'v1', st: 'ok', mpy: '1.28' }, manifest: MAN,
};

test('mpyCompatible vergleicht auf Gleichheit', () => {
  assert.equal(mpyCompatible('1.28', '1.28'), true);
  assert.equal(mpyCompatible('1.27', '1.28'), false);
});

test('blockReason: alles passt -> null', () => {
  assert.equal(blockReason(OK), null);
  assert.equal(blockReason({ ...OK, isBridge: true, bridgeOta: false, online: false }), null);
});

test('blockReason: Prioritaet je Zeile', () => {
  assert.equal(blockReason({ ...OK, demo: true, connected: false }), 'Im Demo-Modus nicht verfügbar');
  assert.equal(blockReason({ ...OK, connected: false, manifest: null }), 'Bridge nicht verbunden');
  assert.equal(blockReason({ ...OK, manifest: null, raceStatus: 'running' }), 'Diese App-Version enthält kein Firmware-Paket');
  assert.equal(blockReason({ ...OK, raceStatus: 'running', busy: true }), 'Während eines Rennens gesperrt');
  assert.equal(blockReason({ ...OK, raceStatus: 'paused' }), 'Während eines Rennens gesperrt');
  assert.equal(blockReason({ ...OK, busy: true, bridgeOta: false }), 'Es läuft bereits ein Update');
  assert.equal(blockReason({ ...OK, bridgeOta: false, online: false }), 'Erst die Bridge aktualisieren (einmalig per Kabel, siehe Anleitung)');
  assert.equal(blockReason({ ...OK, online: false, info: null }), 'Kart nicht verbunden');
  assert.equal(blockReason({ ...OK, info: null }), 'Software zu alt für Funk-Update — einmalig per Kabel installieren (siehe Anleitung)');
  assert.equal(blockReason({ ...OK, info: { ...OK.info, mpy: '1.27' } }), 'MicroPython auf dem Gerät passt nicht zum Paket — Grundfirmware per Kabel aktualisieren');
});

test('blockReason: Antwort auf ota_info steht noch aus', () => {
  assert.equal(blockReason({ ...OK, info: null, infoPending: true }), 'Software-Stand wird abgefragt …');
  assert.equal(blockReason({ ...OK, info: null, infoPending: false }), 'Software zu alt für Funk-Update — einmalig per Kabel installieren (siehe Anleitung)');
  // Prioritaet davor bleibt: offline/Bridge alt schlagen "wird abgefragt"
  assert.equal(blockReason({ ...OK, online: false, info: null, infoPending: true }), 'Kart nicht verbunden');
  assert.equal(blockReason({ ...OK, bridgeOta: false, info: null, infoPending: true }), 'Erst die Bridge aktualisieren (einmalig per Kabel, siehe Anleitung)');
  // vorhandene Info: pending spielt keine Rolle
  assert.equal(blockReason({ ...OK, infoPending: true }), null);
});

test('deviceStatus: pending nur ohne Info', () => {
  assert.deepEqual(deviceStatus(null, MAN, { pending: true }), { key: 'pending', text: 'Software-Stand wird abgefragt …' });
  assert.deepEqual(deviceStatus(null, MAN, { pending: false }), { key: 'unknown', text: 'Software-Stand unbekannt' });
  assert.equal(deviceStatus({ id: 'aaaaaaaaaaaaaaaa', lbl: 'v2', st: 'ok', mpy: '1.28' }, MAN, { pending: true }).key, 'current');
});

test('blockReason: Geraet startet neue Version -> gesperrt', () => {
  assert.equal(blockReason({ ...OK, info: { ...OK.info, st: 'trial' } }), 'Neue Version startet …');
  assert.equal(blockReason({ ...OK, info: { ...OK.info, st: 'ready' } }), 'Neue Version startet …');
  assert.equal(blockReason({ ...OK, info: { ...OK.info, st: 'rolledback' } }), null);
  assert.equal(blockReason({ ...OK, info: { ...OK.info, st: 'rx' } }), null);
});

test('deviceStatus liefert je key den Text', () => {
  assert.deepEqual(deviceStatus(null, MAN), { key: 'unknown', text: 'Software-Stand unbekannt' });
  assert.deepEqual(deviceStatus({ id: 'aaaaaaaaaaaaaaaa', lbl: 'v2', st: 'ok', mpy: '1.28' }, MAN), { key: 'current', text: 'Aktuell (v2)' });
  assert.deepEqual(deviceStatus({ id: 'bbbbbbbbbbbbbbbb', lbl: 'v1', st: 'ok', mpy: '1.28' }, MAN), { key: 'update', text: 'Update verfügbar: v1 → v2' });
  assert.equal(deviceStatus({ id: '', lbl: '', st: 'ok', mpy: '1.28' }, MAN).text, 'Update verfügbar: ? → v2');
  assert.deepEqual(deviceStatus({ id: 'b', lbl: 'v1', st: 'trial', mpy: '1.28' }, MAN), { key: 'trial', text: 'Neue Version startet …' });
  assert.equal(deviceStatus({ id: 'b', lbl: 'v1', st: 'ready', mpy: '1.28' }, MAN).key, 'trial');
  assert.deepEqual(deviceStatus({ id: 'b', lbl: 'v1', st: 'rolledback', mpy: '1.28' }, MAN), { key: 'rolledback', text: 'Letztes Update zurückgerollt — läuft auf v1' });
  assert.equal(deviceStatus({ id: 'b', lbl: '', st: 'rolledback', mpy: '1.28' }, MAN).text, 'Letztes Update zurückgerollt — läuft auf ?');
  assert.deepEqual(deviceStatus({ id: 'b', lbl: 'v1', st: 'ok', mpy: '1.27' }, MAN), { key: 'mpy', text: 'MicroPython auf dem Gerät passt nicht zum Paket — Grundfirmware per Kabel aktualisieren' });
});

test('deviceStatus: rolledback hat Vorrang vor mpy', () => {
  const r = deviceStatus({ id: 'b', lbl: 'v1', st: 'rolledback', mpy: '1.27' }, MAN);
  assert.equal(r.key, 'rolledback');
  assert.equal(deviceStatus({ id: 'b', lbl: 'v1', st: 'trial', mpy: '1.27' }, MAN).key, 'trial');
});

test('warnings', () => {
  assert.deepEqual(warnings({ battWarn: 0, speed: 0 }), []);
  assert.deepEqual(warnings({ battWarn: 1, speed: 0 }), ['Akku auf Warnstufe — bricht die Spannung ein, bleibt die alte Software erhalten.']);
  assert.deepEqual(warnings({ battWarn: 0, speed: 3 }), ['Das Kart fährt gerade.']);
  assert.equal(warnings({ battWarn: 2, speed: 3 }).length, 2);
});

test('shouldEndOnDisconnect: nur ausserhalb des Neustarts', async () => {
  const { shouldEndOnDisconnect } = await import('../src/ota-rules.js');
  assert.equal(shouldEndOnDisconnect('data', false), true);
  assert.equal(shouldEndOnDisconnect('begin', false), true);
  assert.equal(shouldEndOnDisconnect('reboot', false), false);
  assert.equal(shouldEndOnDisconnect('data', true), false);
});
