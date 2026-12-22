// ESM (Phase 42): explizite Imports statt gemeinsamem Global-Scope. Zyklen
// rasicross <-> UI-Module sind zulaessig -- alle Split-Scripts haben nur
// Deklarationen auf Top-Level, Aufrufe erfolgen erst nach init().
import { resizeCanvases } from './map-draw.js';
import { renderDrivers } from './laps-drivers.js';
import DomTargets from './dom-targets.js';
import KartRegistry from './kart-registry.js';
import { renderKartsTab } from './karts-page.js';
import RasiMotion from './motion.js';
import { state, saveDataDebounced } from './store.js';
import { processTelemetry } from './telemetry.js';

/* ============================================================
   RASICROSS TELEMETRY — Clean Implementation
   Sections:
     1. Constants & State
     2. Utilities
     3. Persistence               -> store.js (Phase 44)
     4. Custom Dialogs
     5. Tab navigation + Theme
     6. Settings                   -> settings-ui.js (Phase 44)
     7. Telemetry Pipeline        -> telemetry.js (Phase 44)
     8. Tacho/RPM/G-Meter          -> gauges.js (Phase 23)
     9. Track Map (drawing)        -> map-draw.js (Phase 22)
    10. Track Scan                 -> track.js (Phase 23)
    11. Track Persistence          -> track.js (Phase 23)
    12. Track Editor               -> track.js (Phase 23)
    13. Sectors                    -> track.js (Phase 23)
    14. Lap Detection              -> laps-drivers.js (Phase 23)
    15. Drivers                    -> laps-drivers.js (Phase 23)
    16. Races                      -> races.js (Phase 22)
    17. Live UI                    -> live-ui.js (Phase 23)
    18. Pit-Wall                   -> pit-wall.js (Phase 23)
    19. Serial / Demo              -> serial-demo.js (Phase 22)
    19b. Export/Import/Reset       -> data-backup.js (Phase 23; Recording/Replay entfallen, Phase 68)
    20. Init                       -> app-init.js + kart3d-ui.js + ui-glue.js (Phase 44)
   ============================================================ */

// ============================================================
// 1. CONSTANTS & STATE
// ============================================================
const $ = id => document.getElementById(id);
// CSS-Token lesen. Die Zeichenfunktionen fragen pro Frame dutzendfach
// dieselben Farben ab, und jedes getComputedStyle erzwingt einen
// Style-Abgleich -- deshalb kurz gepuffert. applyTheme() leert den Puffer
// sofort; die Sekunde Haltbarkeit faengt alles ab, was Tokens ohne
// Theme-Wechsel aendert.
const _cssCache = new Map();
let _cssCacheAt = 0;
const cssInvalidate = () => { _cssCache.clear(); };
const css = name => {
  const now = performance.now();
  if (now - _cssCacheAt > 1000) { _cssCache.clear(); _cssCacheAt = now; }
  let v = _cssCache.get(name);
  if (v === undefined) {
    v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    _cssCache.set(name, v);
  }
  return v;
};
const dpr = () => window.devicePixelRatio || 1;
// Layout-Groesse eines Elements, ohne pro Frame Layout zu erzwingen:
// offsetWidth im Zeichen-Loop kostet jedes Mal einen Layout-Abgleich, weil
// die KPI-Texte davor das DOM veraendern. Ein ResizeObserver haelt die
// Groesse aktuell; w === 0 heisst unsichtbar (anderer Tab) -> nicht zeichnen.
const _elSizes = new WeakMap();
let _elSizeObs = null;
function elSize(el) {
  let s = _elSizes.get(el);
  if (s && _elSizeObs) return s;
  if (!s) { s = { w: 0, h: 0 }; _elSizes.set(el, s); }
  s.w = el.offsetWidth; s.h = el.offsetHeight;
  if (!_elSizeObs && typeof ResizeObserver !== 'undefined') {
    _elSizeObs = new ResizeObserver(entries => {
      for (const e of entries) {
        const t = _elSizes.get(e.target);
        if (t) { t.w = e.target.offsetWidth; t.h = e.target.offsetHeight; }
      }
    });
  }
  if (_elSizeObs) _elSizeObs.observe(el);
  return s;
}
const uid = () => 'id_' + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

// Send a command line to the bridge, tagged with the active kart's MAC so the
// bridge routes the downlink to the selected kart (target_mac is routing-only;
// the kart firmware ignores the unknown key). Returns true if written.
// Electron verpackt IPC-Fehler als "Error invoking remote method 'x': Error: y".
// Fuer eine Statuszeile im Kart-Fenster zaehlt nur das y.
function _ipcReason(e) {
  const msg = (e && e.message) || String(e);
  return msg.replace(/^Error invoking remote method '[^']*':\s*/, '')
            .replace(/^Error:\s*/, '');
}

// onFail(grund) meldet, wenn das Schreiben ASYNCHRON scheitert -- optional,
// bestehende Aufrufer bleiben unveraendert.
function bridgeSend(obj, onFail) {
  if (!window.rasiSerial || !window.rasiSerial.writeLine) return false;
  if (!state.serial || !state.serial.connected) return false;
  const mac = state.activeKartMac;
  const payload = Object.assign({}, obj);
  if (mac && mac !== KartRegistry.DEFAULT_MAC && !payload.target_mac) payload.target_mac = mac;
  try {
    // writeLine ist ein IPC-Aufruf und liefert ein Promise. Ein Fehler beim
    // Schreiben (Port inzwischen zu, USB abgezogen) landet deshalb NICHT im
    // catch hier unten, sondern wurde zur unbehandelten Rejection. Folge:
    // das Kart-Fenster meldete 3 s spaeter "keine Bestaetigung -- Funk-
    // verbindung pruefen" und schickte auf Fehlersuche beim Funk, obwohl die
    // Zeile den PC nie verlassen hatte (Phase 67).
    const w = window.rasiSerial.writeLine(JSON.stringify(payload));
    if (w && typeof w.then === 'function') {
      w.then((ok) => { if (ok === false && onFail) onFail('Port nicht offen'); })
       .catch((e) => { if (onFail) onFail(_ipcReason(e)); });
    }
    return true;
  } catch (e) { return false; }
}

// ============================================================
// 2. UTILITIES
// ============================================================
// fmtMs / fmtClock / fmtDelta: geo.js
function setText(id, val) { const e = $(id); if (e) e.textContent = val; }

// Shared-ID fan-out — Live and Detail share several values (Speed, RPM, Lap, ...).
function setTextShared(key, value) {
  const ids = DomTargets.targetIdsFor(key);
  for (const id of ids) setText(id, value);
}
function setHtmlShared(key, html) {
  const ids = DomTargets.targetIdsFor(key);
  for (const id of ids) {
    const el = $(id);
    if (el) el.innerHTML = html;
  }
}

// traceDistanceM moved to geo.js

// gpsDist / headingFromPoints / crossingDirectionOk / lineEndpointsFromGate: geo.js
function logTime(ts = Date.now()) { return new Date(ts).toLocaleTimeString('de-DE'); }

export { SAVE_KEY, state, activeKart, kartFor, rasiPersistForget, kartMetaFor, kartMetaPeek, updateKartMeta, kartRosterMacs, kartCalFor, kartEngineFor, kartStatsFor, saveData, saveDataDebounced, loadData, migrateLegacyKartMeta, exportPayload, importPayload, clearSavedData } from './store.js';

// ============================================================
// 4. CUSTOM DIALOGS
// ============================================================
// Phase 59: Dialoge im aufrufenden Fenster rendern — das statische
// #rcAlertOverlay existiert nur im Hauptfenster, und window.focus()
// darf ein Kindfenster (Kart-Einstellungen) unter Electron nicht
// zuverlaessig ueberdecken. Die App-Styles sind ins Kind-DOM geklont.
function _dialogIn(doc, title, msg, buttons) {
  return new Promise(resolve => {
    const ov = doc.createElement('div');
    ov.className = 'overlay show';
    const dlg = doc.createElement('div');
    // grow-in statt der Feder aus motion.js: dieses Overlay entsteht in
    // einem fremden document, dessen Bilder nicht aus unserer rAF-Schleife
    // kommen (Phase 62).
    dlg.className = 'dialog grow-in';
    const h = doc.createElement('h3'); h.textContent = title;
    const p = doc.createElement('p'); p.textContent = msg;
    const row = doc.createElement('div'); row.className = 'dialog-btns';
    for (const b of buttons) {
      const btn = doc.createElement('button');
      btn.className = b.cls; btn.textContent = b.label;
      btn.onclick = () => { ov.remove(); resolve(b.value); };
      row.appendChild(btn);
    }
    dlg.appendChild(h); dlg.appendChild(p); dlg.appendChild(row);
    ov.appendChild(dlg);
    doc.body.appendChild(ov);
    const last = row.lastChild;
    setTimeout(() => { try { last.focus(); } catch (e) {} }, 50);
  });
}
// Das Haupt-Overlay zeigt immer nur einen Dialog. Oeffnet ein zweiter,
// bevor der erste beantwortet ist, wird der erste wie "Abbrechen" beendet --
// vorher blieb sein Promise fuer immer offen und der wartende Aufrufer hing.
let _pendingDialog = null;
function _takeOverlay(resolve, cancelValue) {
  if (_pendingDialog) _pendingDialog.resolve(_pendingDialog.cancelValue);
  const entry = { resolve, cancelValue };
  _pendingDialog = entry;
  return (value) => {
    if (_pendingDialog === entry) _pendingDialog = null;
    $('rcAlertOverlay').classList.remove('show');
    resolve(value);
  };
}
function rcAlert(msg, title = 'Hinweis', doc = null) {
  if (doc && doc !== document) {
    return _dialogIn(doc, title, msg, [{ cls: 'btn primary', label: 'OK', value: undefined }]);
  }
  return new Promise(resolve => {
    const done = _takeOverlay(resolve, undefined);
    setText('rcAlertTitle', title);
    setText('rcAlertMsg', msg);
    const btns = $('rcAlertBtns');
    btns.innerHTML = '';
    const ok = document.createElement('button');
    ok.className = 'btn primary'; ok.textContent = 'OK';
    ok.onclick = () => done(undefined);
    btns.appendChild(ok);
    $('rcAlertOverlay').classList.add('show');
    setTimeout(() => ok.focus(), 50);
  });
}
function rcConfirm(msg, title = 'Bestätigung', confirmLabel = 'OK', danger = false, doc = null) {
  if (doc && doc !== document) {
    return _dialogIn(doc, title, msg, [
      { cls: 'btn ghost', label: 'Abbrechen', value: false },
      { cls: 'btn ' + (danger ? 'danger' : 'primary'), label: confirmLabel, value: true },
    ]);
  }
  return new Promise(resolve => {
    const done = _takeOverlay(resolve, false);
    setText('rcAlertTitle', title);
    setText('rcAlertMsg', msg);
    const btns = $('rcAlertBtns'); btns.innerHTML = '';
    const cancel = document.createElement('button');
    cancel.className = 'btn ghost'; cancel.textContent = 'Abbrechen';
    cancel.onclick = () => done(false);
    const ok = document.createElement('button');
    ok.className = 'btn ' + (danger ? 'danger' : 'primary'); ok.textContent = confirmLabel;
    ok.onclick = () => done(true);
    btns.appendChild(cancel); btns.appendChild(ok);
    $('rcAlertOverlay').classList.add('show');
    setTimeout(() => ok.focus(), 50);
  });
}
let _toastTimer = null;
function rcToast(msg, ms = 2000) {
  const el = $('rcToast'); if (!el) return;
  el.textContent = msg; el.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

// ============================================================
// DRUCK-FEEDBACK (Phase 62)
// ============================================================
// Apple: Feedback gehoert auf den Druck, nicht auf das Loslassen --
// sobald es am Loslassen haengt, faellt das Gefuehl von Direktheit ab.
// Ein delegierter Handler statt Bindungen pro Element: die Oberflaeche
// baut Karten, Chips und Zeilen zur Laufzeit nach.
const PRESS_SEL = '.btn,.nav-item,.kart-chip,.kart-card,.race-card,.ko-card';
let _lastPressEl = null;
// Das aktuell gedrueckte Element wird festgehalten: beim Loslassen zaehlt
// DIESE Referenz, nicht das Ereignisziel. Sonst bliebe ein Element
// gedrueckt stehen, sobald man wegzieht und woanders loslaesst.
let _pressedEl = null;
function lastPressEl() { return _lastPressEl; }
function pressDisabled(el) {
  // label.btn (index.html:953) hat keine disabled-Eigenschaft -- deshalb
  // zusaetzlich die ARIA- und Klassen-Variante pruefen.
  return !!(el.disabled || el.getAttribute('aria-disabled') === 'true'
    || el.classList.contains('disabled'));
}
function setupPressFeedback() {
  document.addEventListener('pointerdown', (e) => {
    const el = e.target && e.target.closest && e.target.closest(PRESS_SEL);
    if (!el || pressDisabled(el)) return;
    _lastPressEl = el;
    _pressedEl = el;
    el.classList.add('is-pressed');
    RasiMotion.animate(el, 'scale', 0.97, { response: 0.12 });
  }, { passive: true });
  const release = () => {
    const el = _pressedEl;
    if (!el) return;
    _pressedEl = null;
    el.classList.remove('is-pressed');
    // reset() im onDone: sonst bleibt ein Inline-transform stehen und der
    // Hover-Lift aus dem CSS waere ab dem ersten Klick ueberschrieben.
    RasiMotion.animate(el, 'scale', 1, {
      response: 0.25, onDone: (n) => RasiMotion.reset(n),
    });
  };
  document.addEventListener('pointerup', release, { passive: true });
  document.addEventListener('pointercancel', release, { passive: true });
  // Loslassen ausserhalb des Fensters erzeugt im Dokument gar kein Ereignis.
  window.addEventListener('blur', release);
}

// ============================================================
// 5. TAB NAVIGATION + THEME
// ============================================================
function setupTabs() {
  // Initial: aktiven Tab am body markieren (CSS nutzt body[data-tab=live] fuer no-scroll-Layout)
  const _active = document.querySelector('.nav-item[data-tab].active');
  if (_active) document.body.dataset.tab = _active.dataset.tab;
  document.body.dataset.liveView = state.liveView || 'single';
  document.querySelectorAll('.nav-item[data-tab]').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.nav-item[data-tab]').forEach(b => { b.classList.remove('active'); b.removeAttribute('aria-current'); });
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      btn.classList.add('active');
      btn.setAttribute('aria-current', 'page');
      const tab = btn.dataset.tab;
      const panel = $('tab-' + tab);
      if (panel) {
        panel.classList.add('active');
        // Aus 8px Versatz und leichter Transparenz hereinfedern. Wichtig:
        // set() vor animate(), damit der Startwert definiert ist -- sonst
        // federt der zweite Wechsel aus dem Endzustand des ersten.
        RasiMotion.set(panel, 'y', 8);
        RasiMotion.set(panel, 'opacity', 0);
        // Das y federt laenger als die Deckkraft -- deshalb haengt das
        // Aufraeumen daran und steht als letztes: ein reset() dazwischen
        // wuerde die noch laufende zweite Feder aus der Spur nehmen.
        RasiMotion.animate(panel, 'opacity', 1, { response: 0.25 });
        // Ohne das Aufraeumen bliebe translate3d dauerhaft auf dem Panel
        // stehen. Das ist keine Kosmetik: die Compositor-Ebene aendert die
        // Kantenglaettung der Schrift und liess die Screenshot-Suite
        // reihenweise um wenige Pixel scheitern (Phase 62).
        RasiMotion.animate(panel, 'y', 0, {
          response: 0.3, onDone: (n) => RasiMotion.reset(n),
        });
      }
      document.body.dataset.tab = tab;
      // Resize canvases when tab becomes visible
      setTimeout(resizeCanvases, 50);
      // Bei Driver-Tab: Stats neu berechnen (kann sich nach jedem Rennen aendern)
      if (tab === 'drivers') renderDrivers();
      if (tab === 'karts') renderKartsTab();
      // Task 7 – Settings-Suche beim Tab-Wechsel zuruecksetzen
      const _ss = document.getElementById('settingsSearch');
      if (_ss && _ss.value) { _ss.value = ''; _ss.dispatchEvent(new Event('input')); }
    };
  });
}
function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  cssInvalidate();
}
function toggleTheme() {
  // Cycle: dark -> light -> outdoor -> dark
  const order = ['dark', 'light', 'outdoor'];
  const idx = order.indexOf(state.theme);
  state.theme = order[(idx + 1) % order.length] || 'dark';
  applyTheme();
  saveDataDebounced();
}

// ============================================================
//  Audio-Cues: Web Audio API, keine externen Dateien
// ============================================================
const rcAudio = (() => {
  let ctx = null;
  let enabled = (() => {
    try { return localStorage.getItem('rc_audio') !== '0'; } catch(e) { return true; }
  })();
  function getCtx() {
    if (!ctx) {
      try { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch(e) { return null; }
    }
    if (ctx && ctx.state === 'suspended') ctx.resume().catch(()=>{});
    return ctx;
  }
  function beep(freq, durMs, vol) {
    if (!enabled) return;
    const c = getCtx(); if (!c) return;
    try {
      const osc = c.createOscillator();
      const g   = c.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      g.gain.value = vol == null ? 0.18 : vol;
      osc.connect(g).connect(c.destination);
      const t = c.currentTime;
      g.gain.setValueAtTime(g.gain.value, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + durMs / 1000);
      osc.start(t);
      osc.stop(t + durMs / 1000);
    } catch(e) {}
  }
  return {
    sectorBest: () => beep(880, 120, 0.15),
    lapBest:    () => { beep(1320, 120, 0.18); setTimeout(() => beep(1760, 180, 0.18), 140); },
    warning:    () => beep(220, 400, 0.22),
    battWarn:   () => beep(300, 350, 0.2),
    battCrit:   () => { beep(200, 300, 0.25); setTimeout(() => beep(200, 300, 0.25), 320); },
    rollover:   () => { beep(160, 300, 0.3); setTimeout(() => beep(120, 450, 0.3), 300); },
    setEnabled: (v) => { enabled = !!v; try { localStorage.setItem('rc_audio', v ? '1' : '0'); } catch(e){} },
    isEnabled:  () => enabled,
  };
})();

function formatBytes(b) {
  if (!b || b < 1024) return (b | 0) + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / (1024 * 1024)).toFixed(1) + ' MB';
}

// (Sektion 8 "Tacho/RPM/G-Meter" -> gauges.js, Phase 23)

// (Sektion 9 "Track Map Drawing" -> map-draw.js, Phase 22)

// (Sektionen 10-13 "Track Scan/Persistence/Editor/Sectors" -> track.js, Phase 23)

// (Sektionen 14-15 "Lap Detection/Driver Stats/Drivers" -> laps-drivers.js, Phase 23)

// (Sektion 16 "Races" -> races.js, Phase 22)

// (Live Charts + Sektion 17 "Live UI" -> live-ui.js, Phase 23)

// (Sektion 18 "Pit-Wall" + Connection-Tab + Pit-Call -> pit-wall.js, Phase 23)

// (Sektion 19 "Serial / Demo" -> serial-demo.js, Phase 22)

// (Export/Import/Reset -> data-backup.js; Sektion 19b "Recording/Replay" entfallen, Phase 68)

// (Sektion 20 "Init" -> app-init.js; G-View/Kart-Model-Glue -> kart3d-ui.js;
//  DOMContentLoaded-IIFE/Sidebar-Spiegel -> ui-glue.js; alles Phase 44)

// ESM-Export (Phase 42): Kern-API fuer die src/-Module (bisherige
// appCoreGlobals aus eslint.config.js + Phase-42-Accessoren).
export {
  $, css, dpr, elSize, uid, esc, setText,
  rcAlert, rcConfirm, rcToast, rcAudio,
  formatBytes,
  setTextShared, setHtmlShared, logTime,
  processTelemetry,
  bridgeSend, applyTheme, setupTabs, toggleTheme,
  lastPressEl, setupPressFeedback,
};
export { kart3dIsReady, kart3dTickDt, syncKart3dVehicle } from './kart3d-ui.js';
