// ============================================================
//  RasiCross -- races.js  (Rennen-Verwaltung, Phase 22)
//  ESM (Phase 42): explizite Imports statt gemeinsamem Global-Scope.
//  Nur Deklarationen auf Top-Level -- kein Code laeuft beim Laden.
// ============================================================
import { fmtMs, fmtClock } from './geo.js';
import KartRegistry from './kart-registry.js';
import RasiLapEngine from './lap-engine.js';
import { state, $, css, uid, esc, setText, rcAlert, rcConfirm, rcToast,
         saveData, saveDataDebounced, activeKart, kartMetaPeek } from './rasicross.js';
import { drawChart } from './live-ui.js';
import { loadSavedTrack, updateSectorPanel } from './track.js';

// ============================================================
// 16. RACES
// ============================================================
// Beim Start werden Karts Teilnehmer, deren letztes Paket juenger ist.
const RACE_JOIN_MAX_AGE_MS = 10000;
function activeRace() { return state.races.find(r => r.id === state.activeRaceId); }
function raceValidLaps(r) { return r ? RasiLapEngine.flatValidLaps(r) : []; }
// Teilnehmer-Slot des aktuell aktiven Karts (legt bei Bedarf an).
function activePart(r) {
  if (!r) return null;
  // Phase 39: reiner Lookup — Rendern darf keine Teilnehmer anlegen.
  const mac = state.activeKartMac || KartRegistry.DEFAULT_MAC;
  return RasiLapEngine.partOf(r, mac);
}
// Phase 71: "jetzt" fuer laufende Rundenzeiten -- steht in der Pause still.
function lapClockNow() { return RasiLapEngine.lapClockNow(activeRace(), Date.now()); }
function raceElapsedMs(r) {
  if (!r || !r.startedAt) return 0;
  const end = r.endedAt || (r.status === 'paused' ? r.pausedAt : Date.now());
  return Math.max(0, (end - r.startedAt) - (r.totalPausedMs || 0));
}

function createRace() {
  const name = $('newRaceName').value.trim() || 'Rennen ' + (state.races.length + 1);
  const trackId = $('newRaceTrack').value;
  const driverId = $('newRaceDriver').value;
  const lengthType = $('newRaceLengthType').value;
  const duration = Math.max(1, Number($('newRaceDuration').value) || 30);
  const targetLaps = Math.max(1, Number($('newRaceLaps').value) || 20);
  if (!driverId) return rcAlert('Bitte einen Fahrer wählen.');
  const race = {
    id: uid(), name, trackId, lengthType,
    durationMs: duration * 60000,
    targetLaps,
    startDriverId: driverId, currentDriverId: driverId,
    // Multi-Kart: Rennen gehoert dem aktuell ausgewaehlten Kart.
    kartMac: state.activeKartMac || KartRegistry.DEFAULT_MAC,
    status: 'created', createdAt: Date.now(),
    startedAt: null, endedAt: null, pausedAt: null, totalPausedMs: 0,
    // Phase 30: Teilnehmer je kartMac (laps/stints/speedTrace/best pro Kart).
    // Top-Level laps/stints/speedTrace bleiben leer (Migrations-/Downgrade-Gnade).
    participants: {}, laps: [], stints: [], speedTrace: []
  };
  state.races.unshift(race);
  // Nicht mehr automatisch aktivieren — User muss explizit "Aktivieren" klicken
  state.selectedRaceId = race.id;
  $('newRaceName').value = '';
  renderRaces();
  updateRaceControls();
  saveData();
  $('newRaceModal').classList.remove('show');
  rcToast(`Rennen "${name}" erstellt — jetzt aktivieren um zu starten`);
}
function startRace() {
  try {
    const r = activeRace();
    if (!r) return rcAlert('Bitte ein Rennen aktivieren.');
    if (r.status === 'running') return;
    if (r.status === 'finished' || r.status === 'finished_auto') return rcAlert('Rennen ist beendet.');
    const k = activeKart();
    const now = Date.now();
    if (r.status === 'paused') {
      // Fortsetzen: Pausendauer ermitteln, Rennuhr korrigieren.
      const pausedMs = now - (r.pausedAt || now);
      r.totalPausedMs = (r.totalPausedMs || 0) + pausedMs;
      r.pausedAt = null;
      r.status = 'running';
      // Phase 71: Lauf- und Sektor-Uhr ALLER Karts um die Pause vorruecken
      // (vorher nur das ausgewaehlte -> bei den anderen zaehlte die Pause
      // zur Runde). Stale GPS-Punkt je Kart verwerfen, sonst ist eine
      // Geister-Durchfahrt moeglich.
      const activeHadLap = typeof k.lapStart === 'number';
      state.karts.macs().forEach(mac => {
        const kk = state.karts.get(mac);
        if (!kk) return;
        RasiLapEngine.shiftKartClock(kk, pausedMs);
        kk.autoLap.prevLat = null;
        kk.autoLap.prevLon = null;
      });
      if (activeHadLap) {
        // Live-Renndaten noch im Speicher; activeKart() kann die Fassade
        // ausserhalb der Registry sein -> dann hier nachziehen.
        if (!state.karts.macs().some(mac => state.karts.get(mac) === k)) {
          RasiLapEngine.shiftKartClock(k, pausedMs);
        }
      } else {
        // Nach App-Neustart (oder Pause vor der ersten Linie) laeuft keine
        // Runde. Phase 74: NICHT hier starten -- die Uhr begaenne irgendwo
        // auf der Strecke, und die Teilrunde bis zur Linie zaehlte als volle
        // Runde (ab minLapSeconds sogar als Bestzeit). Das Kart armiert wie
        // beim Start an seiner naechsten Linien-Durchfahrt.
        k.lapStart = null;
        k.currentLapMax = { speed: 0, rpm: 0 };
        k.currentLapTrace = [];
        k.heatmap.lapMaxSpeed = 0;
        k.sectorsLive.cur = 0;
        k.sectorsLive.sectorStart = null;
        k.sectorsLive.lapSectors = [null, null, null];
        k.sectorsLive.lastLapSectors = null;
      }
      // Stale GPS-Punkt verwerfen, sonst Geister-Durchfahrt moeglich.
      k.autoLap.prevLat = null;
      k.autoLap.prevLon = null;
    } else {
      // Frischer Start: kompletter Reset. Phase 30: alle aktuell verbundenen
      // Karts werden Teilnehmer; jeder startet UNarmiert (lapStart=null) und
      // armiert bei seiner ersten Linien-Durchfahrt (rolling start).
      r.status = 'running';
      r.startedAt = now;
      r.endedAt = null;
      r.totalPausedMs = 0;
      r.participants = {};
      r.laps = [];
      r.speedTrace = [];
      // Nur Karts, die gerade funken -- ein Kart, das vor einer halben
      // Stunde zuletzt gesendet hat, stand sonst mit 0 Runden im
      // Leaderboard. Wer spaeter kommt, wird als Nachzuegler aufgenommen
      // (telemetry.js).
      const _macs = state.karts.macs().filter(mac => {
        const kk = state.karts.get(mac);
        if (!kk) return false;
        if (kk.connection.source === 'demo') return true;   // Demo legt ihre Karts vor dem ersten Paket an
        return !!kk.connection.lastPacketAt && (now - kk.connection.lastPacketAt) < RACE_JOIN_MAX_AGE_MS;
      });
      const _list = _macs.length ? _macs : [state.activeKartMac || KartRegistry.DEFAULT_MAC];
      _list.forEach(mac => {
        const p = RasiLapEngine.getOrCreatePart(r, mac, r.currentDriverId, null);
        p.startDriverId = r.currentDriverId;
        p.currentDriverId = r.currentDriverId;
        p.stints = [{ id: uid(), driverId: r.currentDriverId, startAt: now, endAt: null }];
        p.laps = [];
        p.speedTrace = [];
        p.bestLapMs = null; p.bestLapNum = null; p.joinedAt = null;
        resetKartRaceState(state.karts.get(mac));
      });
    }
    renderRaces();
    updateRaceControls();
    updateSectorPanel();
    saveDataDebounced();
  } catch (e) { console.warn('startRace:', e); }
}
// Live-Zustand eines Karts fuer ein neues Rennen: Rundenuhr, Bestrunde,
// Ghost-Linie, Sektor-Bests, Heatmap. Beim Start fuer alle Teilnehmer,
// fuer Nachzuegler beim Beitritt (telemetry.js) -- sonst traegt ein Kart,
// das beim Start still war, Bestwerte des Vorrennens mit.
function resetKartRaceState(k) {
  if (!k) return;
  k.lapStart = null;                 // UNarmiert -> erste Linie armiert
  k.currentLapMax = { speed: 0, rpm: 0 };
  k.currentLapTrace = [];
  k.bestLapMs = null; k.bestLapNum = null; k.bestLapTrace = null;
  k.heatmap.lapMaxSpeed = 0;
  k.sectorsBest = [null, null, null];
  k.sectorsLive.cur = 0;
  k.sectorsLive.sectorStart = null;
  k.sectorsLive.lapSectors = [null, null, null];
  k.sectorsLive.lastLapSectors = null;
  k.autoLap.prevLat = null;
  k.autoLap.prevLon = null;
}
function endRace(auto = false) {
  try {
    const r = activeRace();
    if (!r) return;
    if (r.status !== 'running' && r.status !== 'paused') return;
    const now = Date.now();
    if (r.status === 'paused' && r.pausedAt) {
      r.totalPausedMs = (r.totalPausedMs || 0) + (now - r.pausedAt);
      r.pausedAt = null;
    }
    r.status = auto ? 'finished_auto' : 'finished';
    r.endedAt = now;
    // Phase 30: offene Stints ALLER Teilnehmer schließen + Live-State je Kart reset.
    RasiLapEngine.participantsOf(r).forEach(p => {
      const open = p.stints && p.stints.length ? p.stints[p.stints.length - 1] : null;
      if (open && !open.endAt) open.endAt = now;
      const k = state.karts.has(p.mac) ? state.karts.get(p.mac) : null;
      if (k) {
        k.lapStart = null;
        k.currentLapMax = { speed: 0, rpm: 0 };
        k.sectorsLive.cur = 0;
        k.sectorsLive.sectorStart = null;
        k.sectorsLive.lapSectors = [null, null, null];
      }
    });
    document.body.classList.add('flash');
    setTimeout(() => document.body.classList.remove('flash'), 2000);
    renderRaces();
    updateRaceControls();
    updateSectorPanel();
    saveData();
    rcToast(auto ? 'Rennen automatisch beendet' : 'Rennen beendet');
  } catch (e) {
    console.warn('endRace:', e);
    rcAlert('Fehler beim Beenden:\n' + (e?.message || e));
  }
}
// Phase 70: "Ende" sitzt neben "Wechsel", und ein beendetes Rennen laesst
// sich nicht fortsetzen -- die Knoepfe fragen deshalb nach. Programmatische
// Enden (Runden-/Zeitziel, stopDemo) rufen endRace() weiter direkt auf.
async function confirmEndRace() {
  const r = activeRace();
  if (!r || (r.status !== 'running' && r.status !== 'paused')) return;
  if (!await rcConfirm(`Rennen „${r.name}“ jetzt beenden?\n\nEin beendetes Rennen lässt sich nicht fortsetzen.`,
    'Rennen beenden', 'Beenden', true)) return;
  endRace(false);
}
function pauseRace() {
  const r = activeRace();
  if (!r || r.status !== 'running') return;
  r.status = 'paused';
  r.pausedAt = Date.now();
  renderRaces();
  updateRaceControls();
  saveDataDebounced();
}
function toggleRaceRun() {
  // Start-Button-Toggle: laeuft -> pausieren, sonst -> starten/fortsetzen
  const r = activeRace();
  if (r && r.status === 'running') pauseRace();
  else startRace();
}
// Phase 35: <option>-Liste aller Fahrer; selectedId markiert den aktuellen.
function driverOptionsHtml(selectedId) {
  if (!state.drivers.length) return '<option value="">Keine Fahrer</option>';
  return state.drivers.map(d =>
    `<option value="${esc(d.id)}"${d.id === selectedId ? ' selected' : ''}>${esc(d.name)}${d.number ? ' #' + esc(d.number) : ''}</option>`
  ).join('');
}
function openDriverChange() {
  const r = activeRace();
  if (!r || r.status !== 'running') return;
  // Phase 35: eine Zeile je Teilnehmer-Kart (Farbe/Name + Fahrer-Dropdown,
  // vorbelegt mit dem aktuellen Fahrer).
  const list = $('driverModalList');
  if (list) {
    list.innerHTML = RasiLapEngine.participantsOf(r).map(p => {
      const meta = kartMetaPeek(p.mac);
      const color = (meta && meta.color) || '#3aa0e8';
      const name = (meta && meta.name) || 'Kart';
      return `<div class="dc-row">
        <span class="dc-dot" style="background:${esc(color)}"></span>
        <span class="dc-name">${esc(name)}</span>
        <select class="dc-sel" data-mac="${esc(p.mac)}">${driverOptionsHtml(p.currentDriverId)}</select>
      </div>`;
    }).join('');
  }
  $('driverModal').classList.add('show');
}
function confirmDriverChange() {
  const r = activeRace();
  if (!r) return;
  const now = Date.now();
  // Phase 35: nur Teilnehmer mit abweichender Auswahl bekommen einen neuen Stint.
  let changed = 0;
  const list = $('driverModalList');
  const sels = list ? list.querySelectorAll('.dc-sel') : [];
  sels.forEach(sel => {
    const mac = sel.getAttribute('data-mac');
    const p = r.participants && r.participants[mac];
    if (!p) return;
    const newId = sel.value;
    if (!newId || newId === p.currentDriverId) return;
    const stint = RasiLapEngine.applyDriverChange(p, newId, now);
    stint.id = uid();
    changed++;
  });
  $('driverModal').classList.remove('show');
  if (changed) {
    renderRaces();
    saveDataDebounced();
    rcToast(changed === 1 ? 'Fahrer gewechselt' : changed + ' Fahrer gewechselt');
  } else {
    rcToast('Keine Änderung');
  }
}
function closeDriverModal() { $('driverModal').classList.remove('show'); }

function selectRace(id) {
  state.selectedRaceId = id;
  renderRaces();
}
async function setActiveRace(id) {
  // Blockieren wenn aktuell ein Rennen läuft oder pausiert ist
  const cur = activeRace();
  if (cur && (cur.status === 'running' || cur.status === 'paused')) {
    if (cur.id === id) return;   // schon aktiv, kein Wechsel
    await rcAlert(
      `Das aktuelle Rennen "${cur.name}" läuft noch (Status: ${cur.status === 'running' ? 'läuft' : 'pausiert'}).\n\nBeende es zuerst, bevor du ein anderes Rennen aktivierst.`,
      'Rennen läuft'
    );
    return;
  }
  state.activeRaceId = id;
  state.selectedRaceId = id;
  const r = activeRace();
  // Per-Kart-Zeiger: das aktive Rennen gehoert dem aktuell ausgewaehlten Kart.
  activeKart().activeRaceId = id;
  if (r && r.trackId) loadSavedTrack(r.trackId);
  renderRaces();
  updateRaceControls();
  saveDataDebounced();
}


function toggleRaceExpand(id) {
  if (!state.expandedRaceIds) state.expandedRaceIds = {};
  state.expandedRaceIds[id] = !state.expandedRaceIds[id];
  renderRaces();
  // Wenn jetzt expanded, Chart zeichnen
  if (state.expandedRaceIds[id]) {
    setTimeout(() => drawRaceHistoryChart(id), 50);
  }
}
async function deleteRace(id) {
  const r = state.races.find(x => x.id === id);
  if (!r) return;
  if (!await rcConfirm(`Rennen "${r.name}" wirklich löschen?`, 'Löschen', 'Löschen', true)) return;
  state.races = state.races.filter(x => x.id !== id);
  if (state.activeRaceId === id) state.activeRaceId = null;
  if (state.selectedRaceId === id) state.selectedRaceId = state.races[0]?.id || null;
  if (state.expandedRaceIds) delete state.expandedRaceIds[id];
  renderRaces();
  updateRaceControls();
  saveData();
  rcToast('Rennen gelöscht');
}
function drawRaceHistoryChart(raceId) {
  const r = state.races.find(x => x.id === raceId);
  if (!r) return;
  const canvas = document.querySelector(`canvas[data-race-chart="${CSS.escape(String(raceId))}"]`);
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  // Phase 30: speed trace is per-participant; combine across karts for the
  // race-history chart (single-kart = that kart's trace; multi-kart = concatenated).
  const _trace = RasiLapEngine.participantsOf(r).reduce((a, pp) => a.concat(pp.speedTrace || []), []);
  const speeds = _trace.map(p => p.speed);
  const rpms = _trace.map(p => p.rpm);
  const max = Math.max(state.settings.maxSpeed, ...speeds, 10);
  drawChart(ctx, canvas,
    [
      { data: speeds, color: css('--pr'), label: 'Speed', fill: true },
      { data: rpms.map(v => v / state.settings.maxRpm * max), raw: rpms, color: css('--red'), label: 'RPM', dash: true }
    ],
    0, max,
    { unit: 'km/h', right: 'rpm', maxRight: state.settings.maxRpm }
  );
}

// Kleiner Kart-Badge (Name/Farbe) fuer eine Rennzeile — nur wenn das Rennen
// einem benannten Kart zugeordnet ist (Multi-Kart). Default-Bucket = kein Badge.
function kartBadge(r) {
  // Phase 30: ein Badge je Teilnehmer-Kart (Default-Bucket ohne Badge).
  const parts = RasiLapEngine.participantsOf(r)
    .filter(p => p.mac && p.mac !== KartRegistry.DEFAULT_MAC);
  if (!parts.length) return '';
  return parts.map(p => {
    const meta = kartMetaPeek(p.mac);
    const color = (meta && meta.color) || '#3aa0e8';
    const name = (meta && meta.name) || 'Kart';
    return ` <span class="kart-badge"><i style="background:${esc(color)}"></i>${esc(name)}</span>`;
  }).join('');
}

function renderRaces() {
  const list = $('raceList');
  setText('raceListCount', state.races.length);
  const _ar = activeRace();
  setText('raceHeroActive', _ar ? _ar.name : '--');
  setText('raceHeroStatus', _ar
    ? ({ created: 'Bereit', running: 'Läuft', paused: 'Pausiert', finished: 'Beendet', finished_auto: 'Auto-Ende' }[_ar.status] || _ar.status)
    : 'Bereit');
  if (!state.races.length) {
    list.innerHTML = '<div class="muted">Noch keine Rennen — oben mit „Neues Rennen“ anlegen.</div>';
    return;
  }
  list.innerHTML = state.races.map(r => {
    const isActive = r.id === state.activeRaceId;
    const isSelected = r.id === state.selectedRaceId;
    const isExpanded = state.expandedRaceIds && state.expandedRaceIds[r.id];
    const cur = activeRace();
    const anotherRunning = cur && cur.id !== r.id && (cur.status === 'running' || cur.status === 'paused');
    const validLaps = raceValidLaps(r);
    const best = validLaps.length ? Math.min(...validLaps.map(l => l.timeMs)) : null;
    const avgLap = validLaps.length ? validLaps.reduce((s,l)=>s+l.timeMs,0)/validLaps.length : null;
    const totalSpeed = validLaps.length ? Math.max(...validLaps.map(l => l.maxSpeed||0)) : 0;
    const totalRpm = validLaps.length ? Math.max(...validLaps.map(l => l.maxRpm||0)) : 0;
    const elapsedMs = raceElapsedMs(r);
    const startDriver = state.drivers.find(d => d.id === r.startDriverId);
    return `
      <div class="race-card ${isSelected ? 'selected' : ''} ${isExpanded ? 'expanded' : ''}" data-action="selectRace" data-id="${esc(r.id)}">
        <div class="race-card-top">
          <h3>${esc(r.name)}${kartBadge(r)}</h3>
          <span class="race-status ${esc(r.status)}">${({ created: 'Erstellt', running: 'Läuft', paused: 'Pausiert', finished: 'Beendet', finished_auto: 'Auto-End' }[r.status] || r.status)}</span>
        </div>
        <div class="race-meta">
          <div>Format: <b>${r.lengthType === 'time' ? Math.round(r.durationMs/60000) + ' min' : r.lengthType === 'laps' ? r.targetLaps + ' Runden' : 'Frei'}</b></div>
          <div>Runden: <b>${validLaps.length}</b></div>
          <div>Beste: <b>${best ? fmtMs(best) : '--'}</b></div>
          <div>Erstellt: <b>${new Date(r.createdAt).toLocaleDateString('de-DE')}</b></div>
        </div>
        <div class="race-card-actions">
          ${!isActive ? `<button class="btn primary" data-action="setActiveRace" data-id="${esc(r.id)}" ${anotherRunning ? 'disabled title="Anderes Rennen läuft noch"' : ''}>Aktivieren</button>` : ''}
          ${(r.status === 'running' || r.status === 'paused') && isActive ? `<button class="btn danger" data-action="endRace">Beenden</button>` : ''}
          <button class="btn ghost expand-btn" data-action="toggleRaceExpand" data-id="${esc(r.id)}">
            ${isExpanded ? 'Weniger' : 'Details'}
          </button>
          <button class="btn ghost" data-action="deleteRace" data-id="${esc(r.id)}" title="Rennen löschen" aria-label="Rennen löschen"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
        </div>
        ${isExpanded ? renderRaceDetails(r, validLaps, best, avgLap, totalSpeed, totalRpm, elapsedMs, startDriver) : ''}
      </div>
    `;
  }).join('');
}

function renderRaceDetails(r, validLaps, best, avgLap, maxSpeed, maxRpm, elapsedMs, startDriver) {
  // Phase 30: Stints aller Teilnehmer (mit Kart-Praefix bei >1 Kart).
  const _multi = RasiLapEngine.participantsOf(r).length > 1;
  const stintsHtml = RasiLapEngine.participantsOf(r).map(p => {
    const meta = kartMetaPeek(p.mac);
    const kname = (meta && meta.name) || (p.mac === KartRegistry.DEFAULT_MAC ? '' : p.mac);
    return (p.stints || []).map((st, i) => {
      const d = state.drivers.find(x => x.id === st.driverId);
      const dur = (st.endAt || Date.now()) - st.startAt;
      const tag = _multi && kname ? `${esc(kname)} · ` : '';
      return `<div class="stint-row">
        <span class="stint-num">#${i+1}</span>
        <span class="stint-name">${tag}${esc(d?.name || '--')}</span>
        <span class="stint-dur">${fmtClock(dur)}</span>
      </div>`;
    }).join('');
  }).join('');

  // Phase 30: Runden pro Teilnehmer-Kart gruppiert. Bei einem Teilnehmer wie bisher.
  const _parts = RasiLapEngine.participantsOf(r);
  const lapsHtml = RasiLapEngine.flatLaps(r).length
    ? _parts.map(p => {
        if (!p.laps.length) return '';
        const meta = kartMetaPeek(p.mac);
        const color = (meta && meta.color) || '#3aa0e8';
        const kname = (meta && meta.name) || (p.mac === KartRegistry.DEFAULT_MAC ? 'Kart' : p.mac);
        const pv = RasiLapEngine.partValidLaps(p);
        const pBest = pv.length ? Math.min(...pv.map(l => l.timeMs)) : null;
        const head = _parts.length > 1
          ? `<tr class="kart-group"><td colspan="5" style="color:${esc(color)};font-weight:700">${esc(kname)} — ${pv.length} Runden</td></tr>`
          : '';
        const rows = p.laps.map(l => {
          const d = state.drivers.find(x => x.id === l.driverId);
          const isBest = pBest && l.timeMs === pBest;
          return `<tr class="${!l.valid ? 'invalid' : (isBest ? 'best' : '')}">
            <td>${l.number}</td>
            <td>${fmtMs(l.timeMs)}</td>
            <td>${esc(d?.name || '--')}</td>
            <td>${(l.maxSpeed||0).toFixed(1)}</td>
            <td>${Math.round(l.maxRpm||0)}</td>
          </tr>`;
        }).join('');
        return head + rows;
      }).join('')
    : '<tr><td colspan="5" class="muted">Keine Runden</td></tr>';

  return `<div class="race-details">
    <div class="race-detail-stats">
      <div class="stat"><div class="t">Dauer</div><div class="n">${fmtClock(elapsedMs)}</div></div>
      <div class="stat"><div class="t">Bestzeit</div><div class="n" style="color:var(--green)">${best ? fmtMs(best) : '--'}</div></div>
      <div class="stat"><div class="t">Durchschnitt</div><div class="n">${avgLap ? fmtMs(avgLap) : '--'}</div></div>
      <div class="stat"><div class="t">Max km/h</div><div class="n">${maxSpeed.toFixed(1)}</div></div>
      <div class="stat"><div class="t">Max RPM</div><div class="n">${Math.round(maxRpm).toLocaleString('de-DE')}</div></div>
      <div class="stat"><div class="t">Stints</div><div class="n">${RasiLapEngine.participantsOf(r).reduce((n, p) => n + (p.stints ? p.stints.length : 0), 0)}</div></div>
    </div>
    ${stintsHtml ? `<div class="race-detail-section">
      <h4>Stints</h4>
      <div class="stints-list">${stintsHtml}</div>
    </div>` : ''}
    <div class="race-detail-section">
      <h4>Runden (${RasiLapEngine.flatLaps(r).length})</h4>
      <div class="tbl-wrap" style="max-height:240px">
        <table>
          <thead><tr><th>#</th><th>Zeit</th><th>Fahrer</th><th>Max km/h</th><th>Max RPM</th></tr></thead>
          <tbody>${lapsHtml}</tbody>
        </table>
      </div>
    </div>
    <div class="race-detail-section">
      <h4>Speed-Verlauf</h4>
      <div style="position:relative;aspect-ratio:3;background:var(--soft);border:1px solid var(--bor);border-radius:var(--radius-md)">
        <canvas data-race-chart="${esc(r.id)}" style="width:100%;height:100%;display:block"></canvas>
      </div>
    </div>
  </div>`;
}
function renderTrackOptions() {
  const sel = $('newRaceTrack');
  if (!sel) return;
  if (!state.savedTracks.length) {
    sel.innerHTML = '<option value="">Keine Strecken gespeichert</option>';
    return;
  }
  sel.innerHTML = '<option value="">Keine</option>' +
    state.savedTracks.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
}

function updateRaceControls() {
  const r = activeRace();
  const running = r && r.status === 'running';
  const paused = r && r.status === 'paused';
  const startBtn = $('startRaceBtn');
  const changeBtn = $('changeDriverBtn');
  const endBtn = $('endRaceBtn');
  if (startBtn) {
    // Start-Button ist ein Toggle: Start -> Pause -> Fortsetzen
    if (running) {
      startBtn.disabled = false;
      startBtn.textContent = 'Pause';
    } else if (paused) {
      startBtn.disabled = false;
      startBtn.textContent = 'Fortsetzen';
    } else {
      startBtn.disabled = !(r && r.status === 'created');
      startBtn.textContent = 'Start';
    }
  }
  if (changeBtn) changeBtn.disabled = !running;
  if (endBtn) endBtn.disabled = !(running || paused);
  // Phase 73: Sind alle drei Knoepfe gesperrt, sagen warum -- und den Weg
  // zur Rennen-Seite anbieten, statt den Nutzer raten zu lassen.
  const hint = $('raceCtlHint');
  if (hint) {
    const done = r && (r.status === 'finished' || r.status === 'finished_auto');
    const show = !r || done;
    hint.hidden = !show;
    if (show) {
      setText('raceCtlHintText', done ? 'Rennen beendet' : 'Kein Rennen aktiv');
      const b = $('raceCtlHintBtn');
      if (b && !b.onclick) {
        b.onclick = () => {
          const nav = document.querySelector('.nav-item[data-tab="races"]');
          if (nav) nav.click();
        };
      }
    }
  }
}

// ESM-Export (Phase 42): bisherige Interface-Globals von races.js
export {
  resetKartRaceState,
  activeRace, raceValidLaps, raceElapsedMs, lapClockNow,
  createRace, startRace, endRace, confirmEndRace, pauseRace, toggleRaceRun,
  openDriverChange, confirmDriverChange, closeDriverModal,
  selectRace, setActiveRace, toggleRaceExpand, deleteRace,
  drawRaceHistoryChart, renderRaces, renderTrackOptions,
  updateRaceControls, activePart,
};
