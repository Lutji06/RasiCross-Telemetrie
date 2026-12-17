'use strict';
// Smoke: Karts-Tab (Phase 46) — Demo-Karten, Rename->Chip-Leiste,
// Aktiv-Wahl per Karten-Klick, Offline-Persistenz nach Reload.
const { test, expect } = require('@playwright/test');
const { launchApp, closeApp } = require('./helpers');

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

test('Karts-Tab zeigt 3 Demo-Karten', async () => {
  await startDemo();
  await page.click('.nav-item[data-tab="karts"]');
  // Demo-Karten anhand des DEMO-Badges zaehlen -- das ist die praezisere
  // Assertion (der fruehere default-Platzhalter ist seit dem rosterMacs-
  // Filter ohnehin nie mehr sichtbar).
  await page.waitForFunction(() => document.querySelectorAll('#kartCardsList .kc-badge.demo').length === 3);
  expect(await page.locator('#kartCardsList .kc-badge.demo').count()).toBe(3);
  expect(errors).toEqual([]);
});

test('Karten-Klick wechselt das aktive Kart', async () => {
  await startDemo();
  await page.click('.nav-item[data-tab="karts"]');
  await page.waitForFunction(() => document.querySelectorAll('#kartCardsList .kc-badge.demo').length === 3);
  const secondMac = await page.evaluate(() => RasiTest.state.karts.macs()[1]);
  await page.click('#kartCardsList .kart-card[data-mac="' + secondMac + '"] .kc-mac');
  await page.waitForFunction((mac) => RasiTest.state.activeKartMac === mac, secondMac);
  expect(errors).toEqual([]);
});

test('Persistentes Kart erscheint offline nach Reload', async () => {
  await page.evaluate(() => {
    RasiTest.updateKartMeta('AA:BB:CC:DD:EE:01',
      { name: 'Scheunenkart', color: '#5ad17a', lastSeenAt: Date.now() - 3600000 });
    window.saveData();
  });
  await page.reload();
  await page.waitForFunction(() =>
    !!(window.RasiTest && window.RasiTest.state && window.RasiTest.state.karts));
  await page.click('.nav-item[data-tab="karts"]');
  await page.waitForFunction(() =>
    document.querySelectorAll('#kartCardsList .kart-card.offline').length >= 1);
  // Seit Task 4/48 ist die Karte reine Status-Anzeige -- der Name lebt im
  // Textinhalt eines <span class="kc-name">, nicht mehr im Wert eines <input>
  // (Rename laeuft jetzt ueber das Kart-Fenster, s. Fenster-Smoke-Tests).
  const val = await page.locator('#kartCardsList .kart-card.offline .kc-name').first().textContent();
  expect(val).toBe('Scheunenkart');
  expect(errors).toEqual([]);
});

test('Kart-Wechsel waehrend laufendem Rennen aendert keine Bucket-Daten', async () => {
  await startDemo();
  // startDemo() legt ein laufendes Demo-Race an (Auto-Arm-Flow, Phase 41/42).
  await page.waitForFunction(() => {
    const r = RasiTest.activeRace();
    return !!r && r.status === 'running';
  });
  // macA MUSS das aktive Kart sein (der Marker wird via activeKart() gesetzt).
  // macs()[0] waere der default-Platzhalter-Bucket: startDemo() erzeugt ihn
  // vor den DE:MO:*-Karts, die Registry listet in Anlage-Reihenfolge.
  const macA = await page.evaluate(() => RasiTest.state.karts.activeMac());
  const macB = await page.evaluate(
    (a) => RasiTest.state.karts.macs().find((m) => m !== a && m.indexOf('DE:MO:') === 0), macA);
  // Marker auf Kart A (aktiv) setzen, dann auf B wechseln.
  await page.evaluate(() => { RasiTest.activeKart().calibration.gxZero = 0.11; });
  await page.evaluate((mac) => {
    RasiTest.state.karts.setActive(mac);
    RasiTest.state.activeKartMac = mac;
  }, macB);
  // (a) B traegt den Marker NICHT, (b) A's Bucket traegt ihn unveraendert.
  const probe = await page.evaluate(([a, b]) => ({
    activeGx: RasiTest.activeKart().calibration.gxZero,
    aGx: RasiTest.state.karts.get(a).calibration.gxZero,
    bIsActive: RasiTest.state.karts.activeMac() === b,
  }), [macA, macB]);
  expect(probe.bIsActive).toBe(true);
  expect(probe.activeGx).not.toBe(0.11);
  expect(probe.aGx).toBe(0.11);
  // (c) Rueckwechsel: activeKart() liefert wieder A's Marker.
  await page.evaluate((mac) => {
    RasiTest.state.karts.setActive(mac);
    RasiTest.state.activeKartMac = mac;
  }, macA);
  expect(await page.evaluate(() => RasiTest.activeKart().calibration.gxZero)).toBe(0.11);
  expect(errors).toEqual([]);
});

test('⚙-Button oeffnet Kart-Fenster; Rename im Fenster wirkt auf die Chip-Leiste', async () => {
  await startDemo();
  await page.click('.nav-item[data-tab="karts"]');
  await page.waitForFunction(() => document.querySelectorAll('#kartCardsList [data-action="settings"]').length >= 3);
  const [winPage] = await Promise.all([
    app.waitForEvent('window'),
    page.click('#kartCardsList .kart-card:nth-child(2) [data-action="settings"]'),
  ]);
  await winPage.waitForSelector('#kartName');
  await winPage.fill('#kartName', 'Turbo');
  await winPage.dispatchEvent('#kartName', 'input');
  await page.waitForFunction(() =>
    document.querySelector('#kartBar') && document.querySelector('#kartBar').textContent.includes('Turbo'));
  // Freie Farbe: Palette-Schnellwahl im Fenster setzt --kart der Karte.
  // #b07ae8 ist PALETTE[4] und bei 3 Demo-Karts nie ein Default.
  await winPage.click('#kartPaletteRow [data-color="#b07ae8"]');
  await page.waitForFunction(() => {
    const card = document.querySelector('#kartCardsList .kart-card:nth-child(2)');
    return card && (card.getAttribute('style') || '').includes('#b07ae8');
  });
  expect(errors).toEqual([]);
});

test('Demo sperrt das ESP-Update im Kart-Fenster und auf der Verbindungsseite', async () => {
  await startDemo();
  await page.waitForFunction(() => {
    const h = document.getElementById('bridgeOtaHint');
    return h && h.textContent.includes('Im Demo-Modus nicht verfügbar');
  });
  expect(await page.locator('#bridgeOtaBtn').isDisabled()).toBe(true);
  await page.click('.nav-item[data-tab="karts"]');
  await page.waitForFunction(() => document.querySelectorAll('#kartCardsList [data-action="settings"]').length >= 3);
  const [winPage] = await Promise.all([
    app.waitForEvent('window'),
    page.click('#kartCardsList .kart-card:nth-child(2) [data-action="settings"]'),
  ]);
  await winPage.waitForSelector('#otaHint');
  await expect(winPage.locator('#otaHint')).toContainText('Im Demo-Modus nicht verfügbar');
  await expect(winPage.locator('#otaBtn')).toBeDisabled();
  expect(errors).toEqual([]);
});

test('Fenster-Toggle wirkt nur auf sein Kart; Karte ist reine Status-Anzeige', async () => {
  await startDemo();
  await page.click('.nav-item[data-tab="karts"]');
  await page.waitForFunction(() => document.querySelectorAll('#kartCardsList [data-action="settings"]').length >= 3);
  const { active, other } = await page.evaluate(() => {
    const a = RasiTest.state.karts.activeMac();
    const demo = RasiTest.state.karts.macs().filter((m) => m.indexOf('DE:MO:') === 0);
    return { active: a, other: demo.find((m) => m !== a) };
  });
  const [winPage] = await Promise.all([
    app.waitForEvent('window'),
    page.click(`#kartCardsList .kart-card[data-mac="${other}"] [data-action="settings"]`),
  ]);
  // Checkbox liegt per CSS auf display:none (.toggle input), daher 'attached'
  // statt des Playwright-Default 'visible' abwarten.
  await winPage.waitForSelector('#setInvertGx', { state: 'attached' });
  // Checkbox sitzt unsichtbar im Toggle-Label -- Change-Event direkt ausloesen.
  await winPage.evaluate(() => {
    const el = document.getElementById('setInvertGx');
    el.checked = true;
    el.dispatchEvent(new Event('change'));
  });
  const probe = await page.evaluate(([a, o]) => ({
    otherInv: RasiTest.state.karts.get(o).calibration.invertGx,
    activeInv: RasiTest.state.karts.get(a).calibration.invertGx,
    nameInputs: document.querySelectorAll('#kartCardsList .kc-name-input').length,
    swatches: document.querySelectorAll('#kartCardsList .kc-sw').length,
    actionBtns: document.querySelectorAll('#kartCardsList [data-action]:not([data-action="settings"])').length,
  }), [active, other]);
  expect(probe.otherInv).toBe(true);
  expect(probe.activeInv).toBe(false);
  expect(probe.nameInputs).toBe(0);
  expect(probe.swatches).toBe(0);
  expect(probe.actionBtns).toBe(0);
  expect(errors).toEqual([]);
});

test('Stats-Zeile auf der Karte; Dropdown-Abschnitt existiert nicht mehr', async () => {
  await startDemo();
  // Demo-Karts fahren -> Odometer waechst binnen Sekunden.
  await page.waitForFunction(() => {
    const macs = RasiTest.state.karts.macs().filter((m) => m.indexOf('DE:MO:') === 0);
    return macs.length && RasiTest.state.karts.get(macs[0]).stats.odoM > 0;
  });
  await page.click('.nav-item[data-tab="karts"]');
  await page.waitForFunction(() =>
    document.querySelector('#kartCardsList') && document.querySelector('#kartCardsList').textContent.includes('Gefahren'));
  const probe = await page.evaluate(() => ({
    hasSection: !!document.getElementById('kartSettingsSection'),
    hasSelect: !!document.getElementById('kartSettingsSelect'),
    hasTop: document.querySelector('#kartCardsList').textContent.includes('Top '),
    navSensorik: !!document.querySelector('#tab-settings .settings-nav-item[data-sgroup="sensorik"]'),
    navFahrdynamik: !!document.querySelector('#tab-settings .settings-nav-item[data-sgroup="fahrdynamik"]'),
  }));
  expect(probe.hasSection).toBe(false);
  expect(probe.hasSelect).toBe(false);
  expect(probe.hasTop).toBe(true);
  expect(probe.navSensorik).toBe(false);
  expect(probe.navFahrdynamik).toBe(true);
  expect(errors).toEqual([]);
});

test('Alt-Save: default-Platzhalter wird geerbt statt als zweites Kart gelistet', async () => {
  // Regression Phase 65: Save mit "default"-Bucket UND echtem Kart. Der
  // Platzhalter stand als zweiter Chip in der Leiste, meist unter demselben
  // Namen wie das echte Kart. Seit dem Review-Fix erbt das echte Kart die
  // Werte schon beim Laden in der Persist-Map.
  // Der Save entsteht ueber den echten Persistenz-Pfad (saveData), nicht per
  // localStorage.setItem: ein laufender Debounce wuerde den ueberschreiben.
  await page.evaluate(() => {
    const dk = RasiTest.state.karts.get('default');   // Alt-Bucket vor 9.6
    dk.calibration.gxZero = 0.42;
    dk.engine.totalMs = 1000;
    // Das echte Kart ist offline bekannt (nur Roster-Meta, kein Bucket) --
    // genau die Lage, in der der Platzhalter seine Werte noch weitergibt.
    RasiTest.updateKartMeta('AA:BB:CC:DD:EE:07', { lastSeenAt: Date.now() });
    window.saveData();
  });
  await page.reload();
  await page.waitForFunction(() =>
    !!(window.RasiTest && window.RasiTest.state && window.RasiTest.state.karts));
  // Gespeicherte Karts belegen nach dem Laden keinen Registry-Platz mehr
  // (die Registry haelt nur Karts, die in dieser Sitzung funken). Gelistet
  // wird nur das echte Kart, nicht der Platzhalter.
  expect(await page.evaluate(() => RasiTest.state.karts.macs())).toEqual([]);
  expect(await page.evaluate(() => RasiTest.kartRosterMacs())).toEqual(['AA:BB:CC:DD:EE:07']);
  // Der Erbe hat Kalibrierung und Motorstunden des Platzhalters uebernommen.
  const erbe = await page.evaluate(() => ({
    gxZero: RasiTest.kartCalFor('AA:BB:CC:DD:EE:07').gxZero,
    totalMs: RasiTest.kartEngineFor('AA:BB:CC:DD:EE:07').totalMs,
  }));
  expect(erbe).toEqual({ gxZero: 0.42, totalMs: 1000 });
  expect(errors).toEqual([]);
});

test('Neustart: vier gespeicherte Karts blockieren kein fuenftes', async () => {
  // Review-Fix: loadData() legte fuer jedes je gespeicherte Kart einen
  // Registry-Platz an. Mit vier bekannten Karts wurde ein fuenftes (z. B. ein
  // getauschter ESP) nach jedem Neustart abgewiesen ("Max. 4 Karts").
  const alt = ['AA:00:00:00:00:01', 'AA:00:00:00:00:02', 'AA:00:00:00:00:03', 'AA:00:00:00:00:04'];
  await page.evaluate((macs) => {
    macs.forEach((m) => RasiTest.processTelemetry({ from_mac: m, speed: 1, seq: 1 }));
    window.saveData();
  }, alt);
  expect(await page.evaluate(() => RasiTest.state.karts.macs().length)).toBe(4);
  await page.reload();
  await page.waitForFunction(() =>
    !!(window.RasiTest && window.RasiTest.state && window.RasiTest.state.karts));
  const neu = 'BB:00:00:00:00:05';
  const r = await page.evaluate((m) => {
    RasiTest.processTelemetry({ from_mac: m, speed: 1, seq: 1 });
    return { macs: RasiTest.state.karts.macs(), roster: RasiTest.kartRosterMacs() };
  }, neu);
  expect(r.macs).toEqual([neu]);
  // Die alten Karts bleiben bekannt (Karts-Seite, Kalibrierung) -- nur offline.
  for (const m of alt) expect(r.roster).toContain(m);
  expect(errors).toEqual([]);
});

test('Detail-Tab: Chip waehlt das Kart, Kopfzeile nennt es', async () => {
  // Phase 66: Der Detail-Tab zeigte stumm das aktive Kart -- ohne Wahl und
  // ohne Hinweis, welches. Jetzt traegt er dieselbe Chip-Leiste wie Live,
  // aber ohne Uebersichts-Chip: er zeigt immer genau ein Kart.
  await startDemo();
  await page.click('.nav-item[data-tab="detail"]');
  const zweiter = await page.evaluate(
    () => RasiTest.state.karts.macs().filter((m) => m.indexOf('DE:MO:') === 0)[1]);
  expect(await page.locator('#kartBarDetail .kart-overview-btn').count()).toBe(0);
  expect(await page.locator('#kartBar .kart-overview-btn').count()).toBe(1);
  await page.click('#kartBarDetail .kart-chip-main[data-mac="' + zweiter + '"]');
  await page.waitForFunction((mac) => RasiTest.state.activeKartMac === mac, zweiter);
  const name = await page.evaluate((mac) => RasiTest.updateKartMeta(mac, {}).name, zweiter);
  expect(await page.locator('#detailKartName').textContent()).toContain(name);
  expect(errors).toEqual([]);
});
