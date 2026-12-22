// ============================================================
//  RasiCross — store.js  (State + Persistenz, Phase 44)
//  Herausgeloest aus rasicross.js (Phase 44).
//  state/Buckets sind die einzige Quelle der Wahrheit (Phase 43).
// ============================================================

import KartRegistry from './kart-registry.js';
import RasiKartRoster from './kart-roster.js';
import RasiLapEngine from './lap-engine.js';
import { setText, logTime, rcAlert } from './rasicross.js';

const SAVE_KEY = 'rasicross_v96_data';

// Ablage. In der Desktop-App eine Datei im Nutzerprofil (main.js,
// rasicross-data.json): localStorage ist auf wenige MB begrenzt und lief
// ueber eine Saison voll ("Speicher voll" -- danach wurde nichts mehr
// gesichert). Im Browser-Modus bleibt localStorage. Ein localStorage-Stand
// aus der Zeit vor der Datei wird beim ersten Start gelesen und bleibt
// danach unberuehrt liegen.
const _fileStore = (typeof window !== 'undefined' && window.rasiStore) ? window.rasiStore : null;
function _persist(json) {
  if (_fileStore) {
    if (!_fileStore.save(json)) throw new Error('Datei konnte nicht geschrieben werden');
  } else {
    localStorage.setItem(SAVE_KEY, json);
  }
}
function _readSaved() {
  if (_fileStore) {
    const raw = _fileStore.load();
    if (raw) return raw;
  }
  return localStorage.getItem(SAVE_KEY);
}
function _clearSaved() {
  if (_fileStore) _fileStore.clear();
  localStorage.removeItem(SAVE_KEY);
}
// Schluessel, die aus einer Datei (Speicherstand, Import) nie uebernommen
// werden: JSON.parse legt "__proto__" als eigene Eigenschaft an, und eine
// Zuweisung darueber haette den Prototyp ALLER Objekte veraendert.
const _UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function safeAssign(target, src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return target;
  for (const key of Object.keys(src)) {
    if (!_UNSAFE_KEYS.has(key)) target[key] = src[key];
  }
  return target;
}
// Gespeicherte Einstellungen ueber die Defaults legen. Verschachtelte
// Gruppen (tiles, drift, rollover) werden gemischt statt ersetzt -- sonst
// verliert ein alter Stand jeden spaeter hinzugekommenen Unterwert.
function mergeSettings(target, saved) {
  if (!saved || typeof saved !== 'object') return target;
  for (const key of Object.keys(saved)) {
    if (_UNSAFE_KEYS.has(key)) continue;
    const a = target[key], b = saved[key];
    const bothObj = a && b && typeof a === 'object' && typeof b === 'object'
      && !Array.isArray(a) && !Array.isArray(b);
    if (bothObj) safeAssign(a, b);
    else target[key] = b;
  }
  return target;
}

const state = {
  // Session
  sessionStart: Date.now(),
  hz: 0,
  _lastHz: 0,
  // Multi-Kart: per-Kart-Felder leben ausschliesslich in state.karts;
  // beide Lese- und Schreibpfade nutzen den Selektor activeKart() (Phase 43).
  karts: KartRegistry.create(),
  activeKartMac: null,
  // MAC des Karts, der gerade per Funk aktualisiert wird (ota-ui.js), sonst null.
  otaUpdatingMac: null,
  // Live-Tab-Ansicht: 'single' (aktiver Kart) oder 'overview' (alle Karts).
  // Nicht persistiert; seit dem Seitenkonzept (Phase 65) aus der von
  // setLivePage() in live-ui.js gewaehlten Seite abgeleitet.
  liveView: 'single',
  // Settings (global/shared)
  serial: { connected: false, port: null, baud: 115200, portName: '--', autoReconnect: true, reconnectTimer: null, reconnectAttempts: 0, lastPath: null, dropped: false, autoConnected: false },
  demo: { running: false, interval: null, raf: null, t: 0, angle: -Math.PI/2, lapsDone: 0 },
  settings: { maxSpeed: 80, maxRpm: 10000, rpmWarning: 9000, gScale: 3, minLapSeconds: 10, serialAutoConnect: true, serialLastPath: null, serialLastBaud: 115200, gView: '2d', kartModelYaw: 0, tiles: { enabled: true, urlTemplate: '', liveQuickToggle: true }, drift: { tol: 0.25, minSpeedKmh: 5, minLatG: 0.15 }, rollover: { angleDeg: 75 } },
  theme: 'dark',
  // Track / sectors-config / races (global/shared)
  track: { points: [], bounds: null, scanning: false, totalDistance: 0, maxDistFromStart: 0, closed: false },
  startGate: { enabled: false, lat: 0, lon: 0, heading: 0, width: 14 },
  savedTracks: [],
  activeTrackId: null,
  // Sectors — nur Konfiguration ist global; die Live-Sektorzeiten
  // (cur/sectorStart/lapSectors/lastLapSectors) liegen per Kart in sectorsLive.
  sectors: { boundaries: [null, null], manual: false, clickTarget: null },
  drivers: [],
  races: [],
  activeRaceId: null,
  selectedRaceId: null,
  pendingDriverChange: null,
  expandedRaceIds: {},
  // UI
  gateFlashUntil: 0,
};

// Phase 65: Leerzustand ausserhalb der Registry. Vorher legte der
// Fallback per get() den default-Bucket an -- er erschien danach als
// tote Kachel, als zweiter Chip bei nur einem Kart und belegte einen
// der vier Plaetze. Lesen darf nichts anlegen; der Schreibpfad
// (kartFor) registriert weiterhin, damit Pakete ohne from_mac wie
// bisher auf DEFAULT_MAC landen koennen.
let _emptyKart = null;
function activeKart() {
  const k = state.karts.active() || state.karts.peek(KartRegistry.DEFAULT_MAC);
  if (k) return k;
  if (!_emptyKart) _emptyKart = KartRegistry.makeKartState();
  return _emptyKart;
}

function kartFor(mac) {
  const key = mac || KartRegistry.DEFAULT_MAC;
  const isNew = !state.karts.has(key);
  // Phase 65 Fix-Runde 1: existiert schon ein Leerzustand (Schreibzugriffe vor
  // dem ersten Paket), wird er unter der MAC uebernommen statt verworfen --
  // sonst legte get() gleich danach einen frischen Bucket an und die vorher
  // geschriebenen Felder gingen spurlos verloren.
  const k = (isNew && _emptyKart) ? state.karts.adopt(key, _emptyKart) : state.karts.get(key);
  if (isNew && _emptyKart && k === _emptyKart) _emptyKart = null;
  // 9.6-Migration aus dem Speicherstand: Ein Alt-Stand (ein Kart, vor
  // Multi-Kart) liegt unter dem "default"-Platzhalter in der Persist-Map.
  // Das erste echte Kart ohne eigene Daten erbt ihn (frueher lag der
  // Platzhalter dafuer in der Registry -- und belegte dort einen Platz).
  if (k && isNew && key !== KartRegistry.DEFAULT_MAC && !RasiKartRoster.isDemoMac(key)
      && !_persistedKarts.cal[key] && _persistedKarts.cal[KartRegistry.DEFAULT_MAC]) {
    const dm = KartRegistry.DEFAULT_MAC;
    for (const map of [_persistedKarts.cal, _persistedKarts.eng, _persistedKarts.stats, _persistedKarts.meta]) {
      if (map[dm] && !map[key]) map[key] = map[dm];
      delete map[dm];
    }
    saveDataDebounced();
  }
  // Phase 39: bekannten MAC nach "Karts zuruecksetzen" aus der Persist-Map
  // rehydrieren (Kalibrierung + Motorstunden).
  if (k && isNew && _persistedKarts.cal[key]) safeAssign(k.calibration, _persistedKarts.cal[key]);
  if (k && isNew && _persistedKarts.eng[key]) {
    const pe = _persistedKarts.eng[key];
    Object.assign(k.engine, {
      totalMs: Number(pe.totalMs) || 0,
      lastServiceMs: Number(pe.lastServiceMs) || 0,
      serviceIntervalH: pe.serviceIntervalH != null ? (Number(pe.serviceIntervalH) || 10) : 10,
    });
  }
  // Phase 48: Lebens-Statistik ebenfalls rehydrieren -- sonst nullt der naechste Save die persistierten km.
  if (k && isNew && _persistedKarts.stats[key]) {
    const ps = _persistedKarts.stats[key];
    Object.assign(k.stats, {
      odoM: Number(ps.odoM) || 0,
      moveMs: Number(ps.moveMs) || 0,
      topKmh: Number(ps.topKmh) || 0,
    });
  }
  // Phase 39: Demo-Karts (DE:MO:*) adoptieren den default-Bucket NICHT —
  // sonst wandern echte Kalibrierung/Motorstunden auf einen Wegwerf-Kart.
  if (k && isNew && key !== KartRegistry.DEFAULT_MAC && key.indexOf('DE:MO:') !== 0
      && state.karts.has(KartRegistry.DEFAULT_MAC)) {
    // 9.6-Migration: der erste reale Kart adoptiert den "default"-Bucket
    // (Kalibrierung + Motorlaufzeit) und loescht den Platzhalter danach.
    const dk = state.karts.get(KartRegistry.DEFAULT_MAC);
    if (dk && dk !== k) {
      Object.assign(k.calibration, dk.calibration);
      Object.assign(k.engine, { totalMs: dk.engine.totalMs, lastServiceMs: dk.engine.lastServiceMs, serviceIntervalH: dk.engine.serviceIntervalH });
      const wasDefaultActive = state.karts.activeMac() === KartRegistry.DEFAULT_MAC;
      state.karts.forget(KartRegistry.DEFAULT_MAC);
      if (wasDefaultActive) { state.karts.setActive(key); state.activeKartMac = key; }
    }
  }
  if (k && state.activeKartMac === null) state.activeKartMac = state.karts.activeMac();
  return k;   // null if over MAX_KARTS
}

let _saveTimer = null;
let _saveFailWarned = false;
// Phase 39: zuletzt geladene/gespeicherte per-Kart-Persistenz. saveData()
// merged Registry ueber diese Map, damit "Karts zuruecksetzen" (leere
// Registry) Kalibrierung + Motorstunden NICHT verliert. Nur "Kart
// vergessen" loescht Eintraege (rasiPersistForget). Demo-Karts (DE:MO:*)
// werden nie persistiert.
const _persistedKarts = { cal: {}, eng: {}, meta: {}, stats: {} };
// Demo-Karts (DE:MO:*) bekommen Session-Meta, nie Persistenz (Phase 46).
const _demoMeta = {};
function rasiPersistForget(mac) {
  delete _persistedKarts.cal[mac];
  delete _persistedKarts.eng[mac];
  delete _persistedKarts.stats[mac];
  delete _persistedKarts.meta[mac];
  delete _demoMeta[mac];
}
// Roster-Accessoren (Phase 46): einzige Meta-Quelle fuer Chips, Grid,
// Verbindungs-Detail und Karts-Seite. idx nur fuer die Default-Anlage.
function kartMetaFor(mac, idx) {
  // DE:MO:* und der default-Platzhalter-Bucket bleiben Session-only --
  // beide sind nie echte Karts und duerfen den Roster nicht verschmutzen.
  const sessionOnly = RasiKartRoster.isDemoMac(mac) || mac === KartRegistry.DEFAULT_MAC;
  const map = sessionOnly ? _demoMeta : _persistedKarts.meta;
  const r = RasiKartRoster.ensureMeta(map, mac, idx);
  if (r.created && map === _persistedKarts.meta) saveDataDebounced();
  return r.entry;
}
// Reiner Lookup fuer Zeichen- und Render-Pfade (Karte, Rennliste,
// Fahrerwechsel): legt NIE einen Eintrag an. kartMetaFor() wuerde fuer die
// MAC eines alten Rennens einen Roster-Eintrag erzeugen und speichern.
function kartMetaPeek(mac) {
  const sessionOnly = RasiKartRoster.isDemoMac(mac) || mac === KartRegistry.DEFAULT_MAC;
  const map = sessionOnly ? _demoMeta : _persistedKarts.meta;
  return Object.prototype.hasOwnProperty.call(map, mac) ? map[mac] : null;
}
function updateKartMeta(mac, patch) {
  const m = kartMetaFor(mac, Math.max(0, state.karts.macs().indexOf(mac)));
  Object.assign(m, patch);
  if (!RasiKartRoster.isDemoMac(mac)) saveDataDebounced();
  return m;
}
function kartRosterMacs() {
  return RasiKartRoster.rosterMacs(_persistedKarts.meta, state.karts.macs());
}
// Kalibrierung/Motor eines Karts — live-Bucket bevorzugt, sonst die
// persistierte Ablage (offline-Karts auf der Karts-Seite), sonst null.
function kartCalFor(mac) {
  if (state.karts.has(mac)) return state.karts.get(mac).calibration;
  return _persistedKarts.cal[mac] || null;
}
function kartEngineFor(mac) {
  if (state.karts.has(mac)) return state.karts.get(mac).engine;
  return _persistedKarts.eng[mac] || null;
}
function kartStatsFor(mac) {
  if (state.karts.has(mac)) return state.karts.get(mac).stats;
  return _persistedKarts.stats[mac] || null;
}
// Races fuer die Persistenz verschlanken: speedTrace auf max. 1000 Punkte
// downsamplen. Im RAM bleibt die volle Aufloesung erhalten — nur die
// localStorage-Kopie wird kleiner (5-MB-Quota ueber eine Saison).
const PERSIST_TRACE_MAX = 1000;
function _persistRace(r) {
  // Phase 30: speed traces live per-participant; downsample each for storage
  // (legacy/no-participants races keep the old top-level path).
  if (!r || !r.participants) {
    const t = r && r.speedTrace;
    if (!Array.isArray(t) || t.length <= PERSIST_TRACE_MAX) return r;
    const step = Math.ceil(t.length / PERSIST_TRACE_MAX);
    return Object.assign({}, r, { speedTrace: t.filter((_, i) => i % step === 0) });
  }
  let changed = false;
  const parts = {};
  for (const mac of Object.keys(r.participants)) {
    const p = r.participants[mac];
    const t = p && p.speedTrace;
    if (Array.isArray(t) && t.length > PERSIST_TRACE_MAX) {
      const step = Math.ceil(t.length / PERSIST_TRACE_MAX);
      parts[mac] = Object.assign({}, p, { speedTrace: t.filter((_, i) => i % step === 0) });
      changed = true;
    } else {
      parts[mac] = p;
    }
  }
  return changed ? Object.assign({}, r, { participants: parts }) : r;
}
// Registry-Stand der Sitzung in die Persist-Map uebernehmen. Die Map ist
// die Quelle fuer alle bekannten Karts -- auch fuer die, die gerade nicht
// funken (Karts-Seite, Einstellungsfenster, Rueckkehr nach "Karts
// zuruecksetzen"). Demo-Karts (DE:MO:*) werden nie persistiert.
function _syncRegistryToPersisted() {
  const cal = Object.assign({}, _persistedKarts.cal);
  const eng = Object.assign({}, _persistedKarts.eng);
  const stats = Object.assign({}, _persistedKarts.stats);
  for (const mac of state.karts.macs()) {
    if (RasiKartRoster.isDemoMac(mac)) continue;
    const kk = state.karts.get(mac);
    cal[mac] = kk.calibration;
    eng[mac] = { totalMs: kk.engine.totalMs, lastServiceMs: kk.engine.lastServiceMs, serviceIntervalH: kk.engine.serviceIntervalH };
    stats[mac] = { odoM: kk.stats.odoM, moveMs: kk.stats.moveMs, topKmh: kk.stats.topKmh };
  }
  _persistedKarts.cal = cal;
  _persistedKarts.eng = eng;
  _persistedKarts.stats = stats;
}
// Baut den Speicherstand. fullTraces=true (Export) laesst die Speed-Verlaeufe
// in voller Aufloesung; der gespeicherte Stand bekommt sie ausgeduennt.
// Legacy-Felder (calibration/engine) kommen fuer Downgrade-Gnade aus dem
// aktiven Kart.
function buildPayload(fullTraces) {
    const k = activeKart();
    _syncRegistryToPersisted();
    const _kartsCal = _persistedKarts.cal;
    const _kartsEngine = _persistedKarts.eng;
    const _kartsStats = _persistedKarts.stats;
    return {
      version: '9.6', savedAt: new Date().toISOString(),
      settings: state.settings, calibration: k.calibration, theme: state.theme,
      kartsCal: _kartsCal, kartsEngine: _kartsEngine,
      kartsStats: _kartsStats,
      kartsMeta: _persistedKarts.meta,
      drivers: state.drivers, races: fullTraces ? state.races : state.races.map(_persistRace), savedTracks: state.savedTracks,
      activeRaceId: state.activeRaceId, selectedRaceId: state.selectedRaceId,
      activeTrackId: state.activeTrackId,
      track: state.track, startGate: state.startGate, sectors: { boundaries: state.sectors.boundaries, manual: state.sectors.manual },
      engine: { totalMs: k.engine.totalMs, lastServiceMs: k.engine.lastServiceMs, serviceIntervalH: k.engine.serviceIntervalH }
    };
}
// Nach einem Import steht der neue Stand schon im localStorage; bis zum
// Neuladen darf ihn kein Speichern (Debounce, beforeunload, Quit) mit dem
// alten Zustand aus dem RAM ueberschreiben.
let _importPending = false;
// sync=true nur fuer beforeunload/Beenden: sonst schreibt die Desktop-App
// asynchron (eine synchrone Dateischreibung blockierte bei jeder Runde
// Renderer und seriellen Empfang). Die Reihenfolge haelt main.js.
function saveData(sync) {
  if (_importPending) return;
  try {
    const json = JSON.stringify(buildPayload(false));
    if (_fileStore && _fileStore.saveAsync && sync !== true) {
      _fileStore.saveAsync(json).then(
        ok => ok ? _saveOk() : _saveFailed(new Error('Datei konnte nicht geschrieben werden')),
        _saveFailed);
      return;
    }
    _persist(json);
    _saveOk();
  } catch (e) {
    _saveFailed(e);
  }
}
function _saveOk() {
  setText('storageState', 'Gespeichert ' + logTime());
  _saveFailWarned = false;          // wieder gesund -> naechster Fehler meldet sich erneut
}
function _saveFailed(e) {
  console.warn('saveData:', e);
  const quota = e && (e.name === 'QuotaExceededError' || e.code === 22);
  setText('storageState', quota ? 'Speicher voll' : 'Fehler');
  // Jeder Speicherfehler meldet sich einmal laut -- frueher nur der volle
  // localStorage. In der Desktop-App (Datei; Platte voll, Datei gesperrt)
  // stand nur klein "Fehler" in der Statuszeile, und danach wurde stumm
  // nichts mehr gesichert.
  if (!_saveFailWarned) {
    _saveFailWarned = true;
    rcAlert(quota
      ? 'Der lokale Speicher ist voll — Änderungen werden nicht mehr gespeichert! ' +
        'Bitte alte Rennen löschen (Renn-Tab) oder vorher über Einstellungen → ' +
        '"Alle Daten exportieren" sichern.'
      : 'Die Daten konnten nicht gespeichert werden (' + ((e && e.message) || e) + '). ' +
        'Änderungen gehen beim Beenden verloren. Bitte freien Speicherplatz prüfen ' +
        'und über Einstellungen → "Alle Daten exportieren" sichern.',
      quota ? 'Speicher voll' : 'Speichern fehlgeschlagen');
  }
}
// Vollstaendige Sicherung: derselbe Stand wie im localStorage (inkl.
// Kalibrierung, Motorstunden, Statistik, Namen/Farben je Kart).
function exportPayload() {
  const p = buildPayload(true);
  p.exportedAt = p.savedAt;
  return p;
}
// Sicherung einspielen. Felder, die der Datei fehlen (alte Exporte kannten
// keine Per-Kart-Daten), bleiben auf dem aktuellen Stand. Wirft bei
// unbrauchbarer Datei oder vollem Speicher; danach muss neu geladen werden.
function importPayload(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('Keine RasiCross-Sicherung.');
  const known = ['settings', 'drivers', 'races', 'savedTracks', 'kartsMeta', 'kartsCal', 'track'];
  if (!known.some(key => d[key] != null)) throw new Error('Keine RasiCross-Sicherung.');
  // Grobe Formpruefung: was die Datei mitbringt, muss den erwarteten Typ
  // haben -- sonst laedt loadData() nach dem Neustart nur die Haelfte und
  // das naechste Speichern ueberschreibt den Rest.
  const lists = ['drivers', 'races', 'savedTracks'];
  const maps = ['settings', 'kartsMeta', 'kartsCal', 'kartsEngine', 'kartsStats', 'track', 'startGate', 'sectors'];
  for (const key of lists) {
    if (d[key] != null && !Array.isArray(d[key])) throw new Error('Sicherung beschädigt: "' + key + '" ist keine Liste.');
  }
  for (const key of maps) {
    if (d[key] != null && (typeof d[key] !== 'object' || Array.isArray(d[key]))) {
      throw new Error('Sicherung beschädigt: "' + key + '" hat das falsche Format.');
    }
  }
  for (const key of lists) {
    if (Array.isArray(d[key]) && d[key].some(x => !x || typeof x !== 'object' || Array.isArray(x))) {
      throw new Error('Sicherung beschädigt: "' + key + '" enthält ungültige Einträge.');
    }
  }
  const merged = safeAssign(buildPayload(false), d);
  if (!d.savedAt) merged.savedAt = d.exportedAt || new Date().toISOString();
  // Alt-Export (ein Kart, ohne Per-Kart-Maps): Kalibrierung und Motorstunden
  // dem aktiven echten Kart zuordnen -- loadData() zieht kartsCal vor.
  // Funkt in dieser Sitzung noch keins (keine Bridge), geht es an das erste
  // gespeicherte Kart bzw. an den Platzhalter; sonst ignorierte loadData()
  // die Alt-Felder, weil kartsCal immer gesetzt ist.
  const mac = RasiKartRoster.legacyImportTarget(state.karts.activeMac(),
    { meta: merged.kartsMeta, cal: merged.kartsCal, eng: merged.kartsEngine }, KartRegistry.DEFAULT_MAC);
  if (!d.kartsCal && d.calibration) {
    merged.kartsCal = Object.assign({}, merged.kartsCal, { [mac]: d.calibration });
  }
  if (!d.kartsEngine && d.engine) {
    merged.kartsEngine = Object.assign({}, merged.kartsEngine, { [mac]: d.engine });
  }
  if (Array.isArray(merged.races)) merged.races = merged.races.map(_persistRace);
  clearTimeout(_saveTimer);
  _persist(JSON.stringify(merged));
  _importPending = true;
}
// "Alle Daten loeschen": Stand entfernen und Speichern sperren -- sonst
// schreibt der beforeunload-Handler beim Neuladen alles wieder zurueck.
function clearSavedData() {
  clearTimeout(_saveTimer);
  _clearSaved();
  _importPending = true;
}
function saveDataDebounced() { clearTimeout(_saveTimer); _saveTimer = setTimeout(saveData, 400); }
function loadData() {
  try {
    const raw = _readSaved();
    if (!raw) return;
    const d = JSON.parse(raw);
    if (d.settings) mergeSettings(state.settings, d.settings);
    if (d.theme) state.theme = d.theme;
    if (Array.isArray(d.drivers)) state.drivers = d.drivers;
    if (Array.isArray(d.races)) {
      state.races = d.races;
      // Phase 30: Alt-Rennen (ohne participants) in Teilnehmer-Modell migrieren
      // (idempotent, additiv — Top-Level laps/stints bleiben erhalten).
      state.races.forEach(r => RasiLapEngine.migrateRace(r, KartRegistry.DEFAULT_MAC));
      // Pause running races on reload
      // (Pausenbeginn = letzter Speicherzeitpunkt, siehe pauseOnReload)
      const _savedAt = d.savedAt ? Date.parse(d.savedAt) : NaN;
      state.races.forEach(r => RasiLapEngine.pauseOnReload(r, _savedAt, Date.now()));
    }
    if (Array.isArray(d.savedTracks)) state.savedTracks = d.savedTracks;
    if (d.activeRaceId) state.activeRaceId = d.activeRaceId;
    if (d.selectedRaceId) state.selectedRaceId = d.selectedRaceId;
    if (d.activeTrackId) state.activeTrackId = d.activeTrackId;
    if (d.track) safeAssign(state.track, d.track);
    if (d.startGate) safeAssign(state.startGate, d.startGate);
    if (d.sectors) {
      if (Array.isArray(d.sectors.boundaries)) state.sectors.boundaries = d.sectors.boundaries;
      if (typeof d.sectors.manual === 'boolean') state.sectors.manual = d.sectors.manual;
    }
    // Multi-Kart Migration (9.6 additiv): kartsCal/kartsEngine bevorzugen,
    // sonst altes Single-Objekt in den "default"-Bucket legen (vom ersten
    // realen Kart adoptiert, sobald er funkt — siehe kartFor()).
    const _cal = d.kartsCal || (d.calibration ? { [KartRegistry.DEFAULT_MAC]: d.calibration } : {});
    const _eng = d.kartsEngine || (d.engine ? { [KartRegistry.DEFAULT_MAC]: d.engine } : {});
    const _stats = (d.kartsStats && typeof d.kartsStats === 'object') ? d.kartsStats : {};
    const _meta = (d.kartsMeta && typeof d.kartsMeta === 'object') ? d.kartsMeta : {};
    // Steht neben dem "default"-Platzhalter schon ein echtes Kart im Save,
    // erbt dieses den Bucket sofort -- sonst waere die Adoption in kartFor()
    // nie mehr faellig (beide sind beim Laden bereits registriert) und der
    // Platzhalter stuende dauerhaft als zweiter Chip in der Leiste.
    if (RasiKartRoster.mergeDefaultBucket({ cal: _cal, eng: _eng, stats: _stats, meta: _meta },
                                          KartRegistry.DEFAULT_MAC)) {
      saveDataDebounced();
    }
    // Gespeicherte Karts landen NUR in der Persist-Map, nicht in der
    // Registry. Die Registry haelt die Karts dieser Sitzung: frueher belegte
    // jedes je gespeicherte Kart beim Start einen der vier Plaetze -- ein
    // fuenftes (z. B. ein getauschter ESP) wurde abgewiesen, Offline-Karts
    // wurden Rennteilnehmer und galten auf der Karts-Seite als online.
    // kartFor() holt Kalibrierung/Motor/Statistik beim ersten Paket zurueck;
    // bis dahin lesen kartCalFor & Co. aus der Persist-Map.
    // Karts der Registry, die schon vor dem Laden funkten, werden ebenfalls
    // nachgezogen (kommt in der Praxis nicht vor, haelt aber die Daten).
    const _clean = (src) => {
      const out = {};
      for (const mac of Object.keys(src)) {
        if (_UNSAFE_KEYS.has(mac) || !src[mac] || typeof src[mac] !== 'object') continue;
        out[mac] = src[mac];
      }
      return out;
    };
    const _calC = _clean(_cal), _engC = _clean(_eng), _statsC = _clean(_stats), _metaC = _clean(_meta);
    for (const mac of Object.keys(_engC)) {
      const e = _engC[mac];
      _engC[mac] = {
        totalMs: Number(e.totalMs) || 0,
        lastServiceMs: Number(e.lastServiceMs) || 0,
        serviceIntervalH: e.serviceIntervalH != null ? (Number(e.serviceIntervalH) || 10) : 10,
      };
    }
    // Namen/Farben landen in HTML-Attributen und Texten: nur Text und
    // echte Hex-Farben uebernehmen (eine praeparierte Sicherung koennte
    // sonst Markup einschleusen).
    for (const mac of Object.keys(_metaC)) {
      const m = _metaC[mac];
      if (typeof m.name !== 'string') m.name = String(m.name == null ? '' : m.name);
      if (!RasiKartRoster.isHexColor(m.color)) m.color = RasiKartRoster.PALETTE[0];
    }
    for (const mac of Object.keys(_statsC)) {
      const s = _statsC[mac];
      _statsC[mac] = { odoM: Number(s.odoM) || 0, moveMs: Number(s.moveMs) || 0, topKmh: Number(s.topKmh) || 0 };
    }
    Object.assign(_persistedKarts.cal, _calC);
    Object.assign(_persistedKarts.eng, _engC);
    Object.assign(_persistedKarts.stats, _statsC);
    Object.assign(_persistedKarts.meta, _metaC);
    for (const mac of state.karts.macs()) {
      const kk = state.karts.get(mac);
      if (_calC[mac]) safeAssign(kk.calibration, _calC[mac]);
      if (_engC[mac]) Object.assign(kk.engine, _engC[mac]);
      if (_statsC[mac]) Object.assign(kk.stats, _statsC[mac]);
    }
    state.activeKartMac = state.karts.activeMac();
  } catch (e) { console.warn('loadData:', e); }
}
// Phase 46: Alt-Key des Chip-Editors einmalig ins Roster uebernehmen.
function migrateLegacyKartMeta() {
  try {
    const legacy = localStorage.getItem('rasi.kartMeta.v1');
    if (RasiKartRoster.migrateLegacyMeta(_persistedKarts.meta, legacy)) {
      localStorage.removeItem('rasi.kartMeta.v1');
      saveDataDebounced();
    }
  } catch (e) { /* Migration darf den Start nie verhindern */ }
}
window.addEventListener('beforeunload', () => saveData(true));

export {
  SAVE_KEY, state, activeKart, kartFor, rasiPersistForget,
  kartMetaFor, kartMetaPeek, updateKartMeta, kartRosterMacs, kartCalFor, kartEngineFor, kartStatsFor,
  saveData, saveDataDebounced, loadData, migrateLegacyKartMeta,
  exportPayload, importPayload, clearSavedData,
};
