'use strict';
// Smoke: 3D-Ansicht -- RasiCross gegen CrossKart tauschen (Live-Tab,
// Kart-Fenster, Erst-Verbindungs-Dialog) und Vorrang eines eigenen Modells.
// Geprueft wird das Modell, das der Viewer wirklich zeigt (RasiTest.kart3dModel),
// nicht nur die Stellung des Schalters.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { launchApp, closeApp } = require('./helpers');

const MAC = 'AA:BB:CC:DD:EE:07';
let app, page, errors, userData;

test.beforeEach(async () => {
  ({ app, page, errors, userData } = await launchApp());
});

test.afterEach(async () => {
  await closeApp(app, userData);
});

async function startDemo() {
  await page.click('.nav-item[data-tab="connection"]');
  await page.click('#demoChip');
  await page.waitForFunction(() => RasiTest.state.demo.running === true);
}

// Chip-Klick zeigt genau dieses Kart (Einzel-Ansicht statt Uebersicht).
async function showKart(mac) {
  await page.click('#kartBar .kart-chip-main[data-mac="' + mac + '"]');
  await page.waitForFunction((m) => RasiTest.state.karts.activeMac() === m
    && document.body.dataset.liveView === 'single', mac);
}

async function open3d() {
  await page.click('.nav-item[data-tab="live"]');
  await page.click('#gViewToggle [data-view="3d"]');
}

// Ein Paket eines echten Karts, wie es ueber die Bridge kommt.
async function packet() {
  await page.evaluate((mac) => RasiTest.processTelemetry(
    { from_mac: mac, seq: 1, speed: 0, rpm: 0, gx: 0, gy: 0, gz: 1 }), MAC);
}

const shows = (model) => page.waitForFunction((m) => RasiTest.kart3dModel() === m, model, { timeout: 10000 });
const pressed = (scope, vehicle) => scope.locator('[data-vehicle="' + vehicle + '"]');

test('RasiCross gegen CrossKart tauschen gilt nur fuer das gewaehlte Kart', async () => {
  await startDemo();
  const [a, b] = await page.evaluate(() => RasiTest.state.karts.macs().filter((m) => m.startsWith('DE:MO:')));
  await page.click('.nav-item[data-tab="live"]');
  await showKart(a);
  await open3d();
  await shows('rasicross');
  await pressed(page.locator('#gVehicleToggle'), 'crosskart').click();
  await shows('crosskart');
  await showKart(b);
  await shows('rasicross');
  await expect(pressed(page.locator('#gVehicleToggle'), 'rasicross')).toHaveAttribute('aria-pressed', 'true');
  await showKart(a);
  await shows('crosskart');
  await expect(pressed(page.locator('#gVehicleToggle'), 'crosskart')).toHaveAttribute('aria-pressed', 'true');
  // In der 2D-Ansicht gibt es kein Fahrzeug zu waehlen.
  await page.click('#gViewToggle [data-view="2d"]');
  await expect(page.locator('#gVehicleToggle')).toBeHidden();
  expect(errors).toEqual([]);
});

test('Fahrzeugwahl bleibt nach einem Neustart erhalten', async () => {
  await page.evaluate((mac) => RasiTest.updateKartMeta(mac,
    { name: 'Blitz', color: '#e85a7a', equipSet: true }), MAC);
  await packet();
  await open3d();
  await shows('rasicross');
  await pressed(page.locator('#gVehicleToggle'), 'crosskart').click();
  await shows('crosskart');
  await page.evaluate(() => window.saveData());
  await page.reload();
  await page.waitForFunction(() => !!(window.RasiTest && window.RasiTest.state && window.RasiTest.state.karts));
  await packet();
  await page.click('.nav-item[data-tab="live"]');
  await shows('crosskart');
  expect(errors).toEqual([]);
});

test('Kart-Fenster und Live-Ansicht zeigen dieselbe Fahrzeugwahl', async () => {
  await startDemo();
  const mac = await page.evaluate(() => RasiTest.state.karts.activeMac());
  await page.click('.nav-item[data-tab="live"]');
  await showKart(mac);
  await open3d();
  await page.click('.nav-item[data-tab="karts"]');
  const [win] = await Promise.all([
    app.waitForEvent('window'),
    page.click('#kartCardsList .kart-card[data-mac="' + mac + '"] [data-action="settings"]'),
  ]);
  const inWindow = win.locator('#kartVehicle');
  await expect(pressed(inWindow, 'rasicross')).toHaveAttribute('aria-pressed', 'true');
  await pressed(inWindow, 'crosskart').click();
  await expect(pressed(inWindow, 'crosskart')).toHaveAttribute('aria-pressed', 'true');
  await page.click('.nav-item[data-tab="live"]');
  await shows('crosskart');
  await pressed(page.locator('#gVehicleToggle'), 'rasicross').click();
  await expect(pressed(inWindow, 'rasicross')).toHaveAttribute('aria-pressed', 'true');
  expect(errors).toEqual([]);
});

// Der Dialog fragt nur bei Karts, die ueber die serielle Bridge funken.
async function firstContact() {
  await page.evaluate(() => { RasiTest.state.serial.connected = true; });
  await packet();
}

test('Erste Verbindung: der Dialog legt das Fahrzeug fest', async () => {
  await firstContact();
  await pressed(page.locator('#equipDlgVehicle'), 'crosskart').click();
  await page.click('#equipDlgSave');
  await open3d();
  await shows('crosskart');
  expect(errors).toEqual([]);
});

test('Erste Verbindung: eine Wahl von vorher ist im Dialog schon eingestellt', async () => {
  await open3d();
  await pressed(page.locator('#gVehicleToggle'), 'crosskart').click();
  await firstContact();
  await expect(pressed(page.locator('#equipDlgVehicle'), 'crosskart')).toHaveAttribute('aria-pressed', 'true');
  await page.click('#equipDlgSave');
  expect(await page.evaluate((mac) => RasiTest.updateKartMeta(mac, {}).vehicle, MAC)).toBe('crosskart');
  await shows('crosskart');
  expect(errors).toEqual([]);
});

test('Ein eigenes Modell ersetzt beide Fahrzeuge, bis es zurueckgesetzt wird', async () => {
  await open3d();
  await shows('rasicross');
  await pressed(page.locator('#gVehicleToggle'), 'crosskart').click();
  await shows('crosskart');
  const file = path.join(userData, 'dreieck.glb');
  fs.writeFileSync(file, triangleGlb());
  await page.setInputFiles('#kartModelFile', file);
  await shows('custom');
  await expect(pressed(page.locator('#gVehicleToggle'), 'rasicross')).toBeDisabled();
  // Zuruecksetzen fuehrt zum gewaehlten Fahrzeug, nicht pauschal zum RasiCross.
  await page.click('.nav-item[data-tab="settings"]');
  await page.click('.settings-nav-item[data-sgroup="model3d"]');
  await page.click('#kartModelResetBtn');
  await page.click('#rcAlertBtns .btn.danger');
  await page.click('.nav-item[data-tab="live"]');
  await shows('crosskart');
  await expect(pressed(page.locator('#gVehicleToggle'), 'rasicross')).toBeEnabled();
  expect(errors).toEqual([]);
});

// Kleinstes gueltiges GLB: ein Dreieck (Header, JSON-Chunk, BIN-Chunk).
function triangleGlb() {
  const bin = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  let json = JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }],
  });
  json = Buffer.from(json.padEnd(Math.ceil(json.length / 4) * 4));
  const head = (len, tag) => { const b = Buffer.alloc(8); b.writeUInt32LE(len, 0); b.write(tag, 4, 'latin1'); return b; };
  const file = Buffer.alloc(12);
  file.write('glTF', 0, 'latin1');
  file.writeUInt32LE(2, 4);
  file.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  return Buffer.concat([file, head(json.length, 'JSON'), json, head(bin.length, 'BIN\0'), bin]);
}
