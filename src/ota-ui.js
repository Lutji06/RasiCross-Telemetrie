// ============================================================
//  RasiCross — ota-ui.js  (ESP-Update: Oberflaeche und Nachrichtenfluss)
// ============================================================
//  Genau EIN globaler Job (Kart oder Bridge). Schliessen des Kart-Fensters
//  bricht nichts ab. Gesendet wird direkt per rasiSerial.writeLine und
//  NICHT ueber bridgeSend, das sonst die target_mac des aktiven Karts an
//  Bridge-Nachrichten haengt (die Transfer-Logik setzt target_mac selbst).
//  Nur Deklarationen auf Top-Level — kein Code laeuft beim Laden.
// ============================================================
import { state, rcToast, rcConfirm } from './rasicross.js';
import { activeRace } from './races.js';
import { createTransfer } from './ota-transfer.js';
import { deviceStatus, blockReason, warnings, shouldEndOnDisconnect } from './ota-rules.js';
import { ERROR_TEXT } from './ota-transfer.js';

const ONLINE_MS = 5000;     // wie conn-health OFFLINE_MS
const INFO_RETRY_MS = 5000; // Mindestabstand zweier ota_info-Anfragen je Ziel
const PENDING_MS = 15000;   // so lange gilt eine fehlende Antwort als "wird abgefragt"

const _infos = new Map();       // mac | 'bridge' -> ota_info
const _askedAt = new Map();     // mac | 'bridge' -> ms
const _pendingSince = new Map(); // mac | 'bridge' -> ms der ersten offenen Anfrage
const _stale = new Set();       // Info vorhanden, aber nach einem Update veraltet
const _manifests = { sender: null, bridge: null };
const _bound = new Set();       // Kart-Fenster-Rekords mit OTA-Zeile
let _bridgeOta = false;
let _job = null;                // { device, mac, label, t, timer }
let _starting = false;          // _start wartet auf Rueckfrage/Dateien
let _inited = false;

function _line(obj) {
  try {
    if (window.rasiSerial && window.rasiSerial.writeLine) {
      window.rasiSerial.writeLine(JSON.stringify(obj));
    }
  } catch (e) { console.warn('ota send:', e); }
}

function _askInfo(mac) {
  if (!(state.serial && state.serial.connected)) return;
  const key = mac || 'bridge';
  const n = Date.now();
  if (n - (_askedAt.get(key) || 0) < INFO_RETRY_MS) return;
  _askedAt.set(key, n);
  if (!_pendingSince.has(key)) {
    _pendingSince.set(key, n);
    setTimeout(_renderAll, PENDING_MS + 100);   // "wird abgefragt" laeuft ab
  }
  _line(mac ? { type: 'ota_info', target_mac: mac } : { type: 'ota_info' });
}

// Fehlt die Info (oder ist sie veraltet/im Umschalten) und ist das Geraet
// erreichbar: erneut fragen (Rate-Limit in _askInfo). Eine einzelne Anfrage
// kann unterwegs verloren gehen -- die Bridge reicht sie ohne Wiederholung weiter.
function _ensureInfo(mac, reachable) {
  const key = mac || 'bridge';
  if (!reachable) { _pendingSince.delete(key); return; }
  if (_job && _job.mac === (mac || null)) return;   // die Uebertragung fragt selbst
  const info = _infos.get(key);
  // trial/ready sind Durchgangszustaende (Probe wird nach 20 s bestaetigt).
  const transient = !!info && (info.st === 'trial' || info.st === 'ready');
  if (!info || transient || _stale.has(key)) _askInfo(mac);
}

function _infoPending(key) {
  const t0 = _pendingSince.get(key);
  return !_infos.has(key) && t0 !== undefined && Date.now() - t0 < PENDING_MS;
}

function _kartOnline(mac) {
  if (!mac || !state.karts.has(mac)) return false;
  const last = state.karts.get(mac).connection.lastPacketAt;
  return typeof last === 'number' && Date.now() - last <= ONLINE_MS;
}

function _ctx(device, mac) {
  const isBridge = device === 'bridge';
  const race = activeRace();
  return {
    demo: !!state.demo.running,
    connected: !!(state.serial && state.serial.connected),
    raceStatus: race ? race.status : null,
    busy: !!_job,
    isBridge,
    bridgeOta: _bridgeOta,
    online: isBridge ? true : _kartOnline(mac),
    info: _infos.get(isBridge ? 'bridge' : mac) || null,
    infoPending: _infoPending(isBridge ? 'bridge' : mac),
    manifest: _manifests[device] || null,
  };
}

// Anzeige-Zustand einer Zeile: { state, hint, btn, busy }
function _view(device, mac) {
  const c = _ctx(device, mac);
  const mine = !!_job && _job.device === device && _job.mac === (mac || null);
  const st = deviceStatus(c.info, c.manifest, { pending: c.infoPending });
  const reason = blockReason(c);
  const upd = mine ? _job.t : null;
  return {
    state: st.text,
    hint: mine ? '' : (reason || ''),
    disabled: !!reason,
    btnText: st.key === 'current' ? 'Erneut aufspielen' : 'Aktualisieren',
    running: mine,
    reboot: !!upd && upd.phase === 'reboot',
    progress: upd ? upd.progress : 0,
    phaseText: upd ? (upd.phase === 'reboot' ? 'Neustart …' : 'Übertrage …') : '',
  };
}

function _apply(doc, p, v) {
  const g = (s) => doc.getElementById(p + s);
  const stEl = g('State'), btn = g('Btn'), prog = g('Prog'), cancel = g('Cancel'), hint = g('Hint');
  if (stEl) stEl.textContent = v.running ? v.phaseText : v.state;
  if (hint) hint.textContent = v.hint;
  if (btn) {
    btn.textContent = v.btnText;
    btn.disabled = v.disabled;
    btn.hidden = v.running;
  }
  if (prog) { prog.hidden = !v.running; prog.value = v.progress; }
  // Im Neustart-Abschnitt gibt es nichts mehr abzubrechen.
  if (cancel) cancel.hidden = !v.running || v.reboot;
}

function _renderAll() {
  renderBridgeOta();
  for (const r of Array.from(_bound)) {
    if (!r.win || r.win.closed) { _bound.delete(r); continue; }
    try { refreshOtaSection(r); } catch (e) { console.warn('ota refresh:', e); }
  }
}

async function _loadManifests() {
  const fw = window.rasiFirmware;
  if (!fw) return;
  for (const dev of ['sender', 'bridge']) {
    try { _manifests[dev] = (await fw.manifest(dev)) || null; } catch (e) { _manifests[dev] = null; }
  }
  _renderAll();
}

function _finish(forced) {
  const j = _job;
  if (!j) return;
  clearInterval(j.timer);
  _job = null;
  state.otaUpdatingMac = null;
  const res = forced || j.t.result || { ok: false, text: 'Abgebrochen' };
  rcToast(res.ok ? 'Software aktualisiert: ' + j.label : res.text, 6000);
  // Bekannte Info behalten, bis die frische ota_info da ist (sonst stuende
  // bei einer verlorenen Antwort "Software zu alt" da); bis dahin nachfragen.
  _stale.add(j.mac || 'bridge');
  _askedAt.delete(j.mac || 'bridge');
  _askInfo(j.mac);
  _renderAll();
}

async function _start(device, mac) {
  if (_starting || _job) return;          // Doppelklick: nur ein Start
  _starting = true;
  try { await _startJob(device, mac); } finally { _starting = false; }
}

async function _startJob(device, mac) {
  const c = _ctx(device, mac);
  const why = blockReason(c);
  if (why) { rcToast(why, 4000); return; }
  const ws = warnings(_warnInput(device, mac));
  if (ws.length) {
    const ok = await rcConfirm(ws.join('\n') + '\n\nTrotzdem aktualisieren?', 'Software-Update', 'Aktualisieren');
    if (!ok || _job) return;
  }
  let files;
  try { files = await window.rasiFirmware.files(device); } catch (e) { files = null; }
  if (_job) return;
  if (!files) { rcToast('Firmware-Paket konnte nicht gelesen werden', 4000); return; }
  const manifest = _manifests[device];
  const t = createTransfer({
    manifest, files, mac: device === 'bridge' ? null : mac,
    send: _line, now: () => Date.now(),
    onUpdate: () => { if (_job && _job.t === t && t.result) _finish(); else _renderAll(); },
  });
  _job = { device, mac: device === 'bridge' ? null : mac, label: manifest.label, t, timer: null };
  state.otaUpdatingMac = _job.mac;
  _job.timer = setInterval(() => {
    if (_job && _job.t === t && !t.result
        && shouldEndOnDisconnect(t.phase, !!(state.serial && state.serial.connected))) {
      _finish({ ok: false, code: 'timeout', text: ERROR_TEXT.timeout });
      return;
    }
    try { t.tick(); } catch (e) { console.warn('ota tick:', e); }
    if (_job && _job.t === t && t.result) _finish();
    else if (_job && t.phase === 'reboot') _renderAll();
  }, 100);
  t.start();
  _renderAll();
}

function _warnInput(device, mac) {
  if (device === 'bridge' || !mac || !state.karts.has(mac)) return { battWarn: 0, speed: 0 };
  const k = state.karts.get(mac);
  return {
    battWarn: (k.batt && k.batt.warn) || 0,
    speed: (k.telemetry && k.telemetry.speed) || 0,
  };
}

function _cancel() { if (_job) _job.t.abort(); }

// ---------- oeffentliche API ----------

export function initOta() {
  if (_inited) return;
  _inited = true;
  const btn = document.getElementById('bridgeOtaBtn');
  if (btn) btn.onclick = () => { _start('bridge', null); };
  const cancel = document.getElementById('bridgeOtaCancel');
  if (cancel) cancel.onclick = _cancel;
  _loadManifests();
  renderBridgeOta();
}

export function handleOtaMessage(d) {
  if (d && d.type === 'ota_info') {
    const key = (d.dev === 'bridge' || !d.from_mac) ? 'bridge' : d.from_mac;
    _infos.set(key, d);
    _stale.delete(key);
    _pendingSince.delete(key);
  }
  if (_job) _job.t.handle(d);
  _renderAll();
  return true;
}

export function noteBridgeStatus(d) {
  const has = d && d.ota === 1;
  const first = has && !_bridgeOta;
  _bridgeOta = !!has;
  if (has && (first || !_infos.has('bridge'))) _askInfo(null);
  if (first) _renderAll();
}

export function isKartUpdating(mac) {
  return !!mac && state.otaUpdatingMac === mac;
}

export function otaSectionMarkup() {
  return '<section class="settings-group active" id="kartOtaPanel" style="margin-top:14px">'
    + '<header class="settings-group-head">'
    +   '<div><h2 class="settings-group-title">Kart-Software</h2><p class="settings-group-sub">Update des Sender-ESP per Funk</p></div>'
    + '</header>'
    + '<p id="otaState" class="settings-block-note"></p>'
    + '<progress id="otaProg" max="1" value="0" hidden></progress>'
    + '<div class="row" style="margin:6px 0 4px">'
    +   '<button class="btn primary" id="otaBtn" style="flex:1">Aktualisieren</button>'
    +   '<button class="btn ghost" id="otaCancel" style="flex:1" hidden>Abbrechen</button>'
    + '</div>'
    + '<p id="otaHint" style="font-family:var(--mono);font-size:11px;color:var(--mut);margin-top:6px;min-height:14px"></p>'
    + '</section>';
}

export function bindOtaSection(r) {
  _bound.add(r);
  const btn = r.doc.getElementById('otaBtn');
  if (btn) btn.onclick = () => { _start('sender', r.mac); };
  const cancel = r.doc.getElementById('otaCancel');
  if (cancel) cancel.onclick = _cancel;
  _ensureInfo(r.mac, _kartOnline(r.mac));
}

export function refreshOtaSection(r) {
  _ensureInfo(r.mac, !!(state.serial && state.serial.connected) && _kartOnline(r.mac));
  _apply(r.doc, 'ota', _view('sender', r.mac));
}

export function renderBridgeOta() {
  if (typeof document === 'undefined') return;
  _ensureInfo(null, !!(state.serial && state.serial.connected) && _bridgeOta);
  _apply(document, 'bridgeOta', _view('bridge', null));
}

export default { initOta, handleOtaMessage, noteBridgeStatus, isKartUpdating,
  otaSectionMarkup, bindOtaSection, refreshOtaSection, renderBridgeOta };
