// ============================================================
//  RasiCross — telemetry.js  (Telemetrie-Pipeline, Phase 44)
//  Herausgeloest aus rasicross.js (Phase 44).
// ============================================================

import { checkSectorCrossings } from './track.js';
import { checkLapCrossing } from './laps-drivers.js';
import { activeRace, resetKartRaceState } from './races.js';
import KartRegistry from './kart-registry.js';
import RasiAttitude from './attitude.js';
import RasiDrift from './drift.js';
import RasiEngine from './engine.js';
import RasiKartStats from './kart-stats.js';
import RasiSmoothing from './smoothing.js';
import RasiKartBar from './kart-bar.js';
import RasiLapEngine from './lap-engine.js';
import { rcToast, rcAudio } from './rasicross.js';
import { routeConfigAck } from './kart-settings-window.js';
import { handleOtaMessage, noteBridgeStatus } from './ota-ui.js';
import { maybeShowEquipDialog } from './kart-equip.js';
import { flushPendingBridge } from './karts-page.js';
import { state, activeKart, kartFor, saveDataDebounced, kartMetaFor } from './store.js';
import RasiKartRoster from './kart-roster.js';
import RasiRxClock from './rx-clock.js';

// Eine Uhr fuer die Bridge (alle Karts teilen ihre Zeitbasis).
const _rxClock = RasiRxClock.create();

// Drift-Eingaenge aus einem (Roh-)Paket.
// Wendet die IMU-Kalibrierung an (gy: Null-Offset, swap, Einbaulage, invertGy;
// yaw: invertYaw; gz + Roll-Rate: Einbaulage, invertRollRate), damit der
// Vorzeichen-/Counter-Check konsistente Achsen vergleicht.
function driftInputs(d, cal) {
  d = d || {};
  cal = cal || {};
  let gx = (Number(d.gx) || 0) - (cal.gxZero || 0);
  let gy = (Number(d.gy) || 0) - (cal.gyZero || 0);
  // Nur gy (Querbeschleunigung) fliesst ins Ergebnis; bei vertauschten Achsen
  // liegt sie auf gx -> gy <- gx (kein voller Swap noetig, gx wird hier nicht mehr gelesen).
  if (cal.swapG) gy = gx;
  // Einbaulage NACH dem Achsentausch: die Drehung soll die Achse treffen, die
  // tatsaechlich quer liegt, nicht die, die im Sensor so heisst. Der Nullpunkt
  // steht davor, weil er im eingebauten Zustand gemessen wurde -- er gilt also
  // noch in Sensorkoordinaten.
  const m = RasiAttitude.mountFix(gy, Number(d.gz) || 0, Number(d.roll) || 0,
    cal.mountUpsideDown);
  gy = m.gy;
  let rollRate = m.rollRate;
  if (cal.invertGy) gy = -gy;
  if (cal.invertRollRate) rollRate = -rollRate;
  let yaw = Number(d.yaw) || 0;
  if (cal.invertYaw) yaw = -yaw;
  return { yawRate: yaw, latAccel: gy, speed: Math.max(0, Number(d.speed) || 0),
           gz: m.gz, rollRate: rollRate };
}

// Phase 39: "Max Karts"-Hinweis nur einmal pro unbekannter MAC und Session —
// ohne Drossel wuerde ein 5. Kart bei ~12 Hz den Toast permanent halten.
const _maxKartsToasted = new Set();

function processTelemetry(d) {
  try {
    if (!d) return;
    if (d.type === 'bridge_status') {
      if (d.mac) activeKart().connection.bridgeMac = d.mac;
      if (d.kart_mac) activeKart().connection.kartMac = d.kart_mac;
      // Hintergrund-Karts schon vor ihrem ersten Telemetrie-Paket befuellen,
      // damit Chips RSSI/Hz/Lost anzeigen.
      state._kartHz = state._kartHz || {};
      if (Array.isArray(d.karts)) {
        for (const ks of d.karts) {
          if (!ks || !RasiKartRoster.isValidMac(ks.mac)) continue;
          // Phase 59: reine NVS-Altlasten der Bridge (nie seit Boot gefunkt)
          // erzeugen keine Geister-Eintraege. Das gilt auch fuer Karts aus dem
          // Roster: ein ausgeschaltetes Kart kaeme sonst bei jedem Connect
          // zurueck in die Registry und galte als online. Nur Karts, die
          // schon in dieser Sitzung funken, uebernehmen die Werte ohne Alter.
          const _known = state.karts.has(ks.mac);
          if (!RasiKartRoster.shouldAdoptBridgeKart({ known: _known, age: ks.age })) continue;
          const kk = kartFor(ks.mac);
          if (!kk) continue;
          if (ks.rssi != null) kk.connection.rssi = ks.rssi;
          if (ks.lost != null) kk.connection.lost = ks.lost;
          state._kartHz[ks.mac] = ks.rate_hz;
        }
      }
      // Phase 59: Bridge erreichbar — gequeue-te forget/reset-Kommandos zustellen.
      flushPendingBridge();
      noteBridgeStatus(d);
      RasiKartBar.render(state);
      return;
    }
    // OTA-Antworten sind nie Telemetrie (ota_info/ota_ack, auch mit from_mac).
    if (typeof d.type === 'string' && d.type.startsWith('ota_')) { handleOtaMessage(d); return; }
    if (d.type === 'config_ack') { routeConfigAck(d); return; }
    // Phase 59: Bridge-Meta-Zeilen ohne from_mac duerfen keinem Kart
    // (insb. nicht dem default-Bucket) zugebucht werden — sonst erscheint
    // eine Geisterkarte auf der Verbindungsseite.
    if (d.type === 'bridge_error' || d.type === 'bridge_info' || d.type === 'bridge_hello') return;
    // Ziel-Kart aufloesen (MAC = Identitaet). Schreibpfade laufen explizit
    // ueber k statt ueber die aktive-Kart-Proxy-Fassade, damit Hintergrund-
    // Karts ihren eigenen Zustand fuellen.
    // Eine unbrauchbare from_mac (Stoerung auf der Leitung, fremdes Geraet)
    // wird nicht zum Kart.
    if (d.from_mac != null && !RasiKartRoster.isValidMac(d.from_mac)) return;
    const _mac = d.from_mac || KartRegistry.DEFAULT_MAC;
    const k = kartFor(_mac);
    if (!k) {
      if (!_maxKartsToasted.has(_mac)) {
        _maxKartsToasted.add(_mac);
        rcToast('Max. ' + KartRegistry.MAX_KARTS + ' Karts — ' + _mac + ' ignoriert', 4000);
      }
      return;
    }
    // Phase 30: Nachzuegler — sendet ein Kart waehrend eines laufenden Rennens
    // erstmals und ist noch kein Teilnehmer, lege seinen Slot an (armiert bei
    // erster Linie, da k.lapStart noch null ist).
    {
      const _r = activeRace();
      if (_r && _r.status === 'running' && !(_r.participants && _r.participants[_mac])) {
        RasiLapEngine.getOrCreatePart(_r, _mac, _r.currentDriverId, null);
        // Bestrunde, Ghost-Linie und Sektor-Bests eines frueheren Rennens
        // gelten hier nicht (startRace setzt nur die Karts zurueck, die beim
        // Start funkten).
        resetKartRaceState(k);
      }
    }
    if (state.serial.connected) k.connection.source = 'serial';
    k.connection.packets++;
    k.connection.lastPacketAt = Date.now();
    // Zeitpunkt des Funkempfangs fuer die Zeitnahme: aus dem Stempel der
    // Bridge statt aus der Ankunft im Renderer (rx-clock.js). Demo und
    // Pakete ohne Stempel: jetzt.
    k.pktAt = (k.connection.source === 'serial' && typeof d.bridge_ms === 'number')
      ? RasiRxClock.stamp(_rxClock, d.bridge_ms, k.connection.lastPacketAt)
      : k.connection.lastPacketAt;
    kartMetaFor(_mac, Math.max(0, state.karts.macs().indexOf(_mac))).lastSeenAt = Date.now();
    // Phase 57: unbekannte echte Karts einmalig nach Ausstattung fragen.
    if (k.connection.source === 'serial') maybeShowEquipDialog(_mac);
    k.connection.kartMac = _mac;
    if (typeof d.rssi === 'number') k.connection.rssi = d.rssi;
    // Verlustzaehlung: eine Quelle. Die Bridge zaehlt ueber die ESP-NOW-
    // Sequenznummern und liefert `lost` kumulativ in jedem Paket mit ->
    // direkt uebernehmen. Eigene seq-Zaehlung nur als Fallback fuer
    // Quellen ohne lost-Feld (Demo, alte Aufnahmen).
    if (d.lost != null) {
      k.connection.lost = Number(d.lost) || 0;
    } else if (d.seq != null && k.connection.seq != null) {
      const delta = (d.seq - k.connection.seq + 65536) % 65536;
      if (delta > 1 && delta < 1000) k.connection.lost += delta - 1;
    }
    if (d.seq != null) k.connection.seq = d.seq;
    state.hz++;
    // Calibrated values
    const speed = Math.max(0, Number(d.speed) || 0);
    const rpm = Math.max(0, Number(d.rpm) || 0);
    // Phase 61: geglaetteter Verlauf fuer alle ANGEZEIGTEN Maximalwerte.
    // Rohwerte bleiben in k.raw/k.telemetry (Charts, Drift, Gauges) --
    // nur die Maxima duerfen nicht von einem einzelnen Stoerimpuls
    // dauerhaft gesetzt werden.
    k.display.speedLerp = RasiSmoothing.emaStep(k.display.speedLerp, speed);
    k.display.rpmLerp = RasiSmoothing.emaStep(k.display.rpmLerp, rpm);
    const speedSm = k.display.speedLerp == null ? speed : k.display.speedLerp;
    const rpmSm = k.display.rpmLerp == null ? rpm : k.display.rpmLerp;
    // Motorlaufzeit (Phase 27): nur echte Hardware-Pakete zaehlen --
    // die Demo wuerde den Wartungszaehler verfaelschen.
    if (k.connection.source === 'serial') {
      const _eng = RasiEngine.engineStep(k.engine, rpm, Date.now());
      k.engine.totalMs = _eng.totalMs;
      k.engine.lastAt = _eng.lastAt;
      k.engine._unsavedMs += _eng.addedMs;
      if (k.engine._unsavedMs >= 60000) {   // 1x pro Motor-Minute persistieren
        k.engine._unsavedMs = 0;
        saveDataDebounced();
      }
      if (!k.engine._warned
          && RasiEngine.serviceDue(k.engine.totalMs, k.engine.lastServiceMs, k.engine.serviceIntervalH)) {
        k.engine._warned = true;
        rcToast('Wartung fällig — '
          + RasiEngine.hoursText(RasiEngine.sinceServiceMs(k.engine.totalMs, k.engine.lastServiceMs))
          + ' seit letzter Wartung', 6000);
      }
    }
    // Lebens-Statistik (Phase 48): Odometer/Fahrzeit/Topspeed. Zaehlt jede
    // Live-Quelle (Serial + Demo-Session-Bucket).
    // Top-Speed der Lebens-Statistik ist ebenfalls ein angezeigtes Maximum
    // -> geglaettete Quelle (Phase 61). Der Odometer aendert sich dadurch
    // praktisch nicht, weil die EMA den Mittelwert erhaelt.
    const _st = RasiKartStats.statsStep(k.stats, speedSm, Date.now());
    k.stats.odoM = _st.odoM;
    k.stats.moveMs = _st.moveMs;
    k.stats.topKmh = _st.topKmh;
    k.stats.lastAt = _st.lastAt;
    k.stats._unsavedMs += _st.addedMs;
    if (k.stats._unsavedMs >= 60000) {   // 1x pro Fahr-Minute persistieren
      k.stats._unsavedMs = 0;
      saveDataDebounced();
    }
    let gx = (Number(d.gx) || 0) - k.calibration.gxZero;
    let gy = (Number(d.gy) || 0) - k.calibration.gyZero;
    const di = driftInputs(d, k.calibration);      // geteilte Drift-Normalisierung (inkl. invertYaw)
    const gz = di.gz;                              // Accel-Z (g), Einbaulage schon gedreht
    const yawv = di.yawRate;                        // vorzeichen-korrigierte Gierrate (deg/s)
    k.imu.yaw = yawv;
    if (d.mtemp != null) k.imu.mtemp = Number(d.mtemp) || 0;  // langsam: letzten Wert halten
    // Apply axis transformations
    if (k.calibration.swapG) { const tmp = gx; gx = gy; gy = tmp; }
    // Einbaulage wie in driftInputs nach dem Tausch. gx bleibt: es ist die
    // Laengsachse, um die kopfueber gedreht wird, und dreht sich nicht mit.
    gy = RasiAttitude.mountFix(gy, 0, 0, k.calibration.mountUpsideDown).gy;
    if (k.calibration.invertGx) gx = -gx;
    if (k.calibration.invertGy) gy = -gy;
    // Drift (Phase 20): gehaerteter + geglaetteter Gierraten-Index. di kommt
    // aus driftInputs (kalibrierte Achsen); smoothStep liefert
    // EMA-Index + entprellten/hysterese-stabilen Status.
    // Hangkompensation (Phase 24): Schwerkraftanteil sin(roll) aus der Quer-g
    // ziehen, damit Hangfahrt nicht als Unter-/Uebersteuern erscheint. Roll vom
    // vorherigen Sample (Update folgt unten) -- bei 12 Hz vernachlaessigbar.
    const dRaw = RasiDrift.analyze(
      { yawRate: di.yawRate, speed: di.speed,
        latAccel: RasiDrift.tiltCompLatG(di.latAccel, k.attitude.rollDeg) },
      state.settings.drift);
    // settings.drift liefert tol (-> Hysterese-Baender); smooth/hyst/counterHold
    // sind nicht in den Settings und fallen in smoothStep auf SMOOTH_DEFAULTS zurueck.
    k.driftSmooth = RasiDrift.smoothStep(k.driftSmooth, dRaw, state.settings.drift);
    k.drift = { status: k.driftSmooth.status, index: k.driftSmooth.idxEma };
    // Rollwinkel (Phase 19b): Roll-Rate (d.roll) + Accel-Schwerkraft-Referenz
    // -> Winkel (Komplementaerfilter), minus Null-Offset. di.latAccel = kalibrierte
    // Querbeschleunigung; gz = Accel-Z.
    const _attNow = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    // Zeitstempel PRO KART: ein gemeinsamer Stempel mass bei mehreren Karts
    // den Abstand zum Paket irgendeines Karts -- dt war viel zu klein und
    // der Gyro-Anteil der Fusion entsprechend zu schwach.
    const _attDt = k._attLastMs ? (_attNow - k._attLastMs) / 1000 : 0.08;
    k._attLastMs = _attNow;
    const _rollRaw = RasiAttitude.rollStep(
      k.attitude.rollDeg + k.calibration.rollZero,
      di.rollRate, di.latAccel, di.gz, _attDt, 0.98);
    k.attitude.rollDeg = _rollRaw - k.calibration.rollZero;
    k.attitude.overState = RasiAttitude.rolloverStep(
      k.attitude.overState, k.attitude.rollDeg, state.settings.rollover);
    k.attitude.over = k.attitude.overState.active;
    if (k.attitude.overState.onset) {
      rcToast('Mäher umgekippt', 4000);
      rcAudio.rollover();
    }
    const lat = Number(d.lat);
    const lon = Number(d.lon);
    const hasGps = !!(d.gps_fix ?? d.fix ?? (lat && lon));
    k.gps.fix = hasGps;
    if (lat && lon) k.gps.lastAt = Date.now();
    if (d.spd_src) k.spdSrc = d.spd_src;
    if (typeof d.gps_health === 'string') k.diag.gpsHealth = d.gps_health;
    if (d.send_ms != null) k.diag.sendMs = Number(d.send_ms) || null;
    if (d.imu_cal != null) k.diag.imuCal = Number(d.imu_cal) ? 1 : 0;
    // Batterie (A3): vbat/soc langsam -> nur bei Anwesenheit aktualisieren
    // (sonst letzten Wert behalten); batt_warn jedes Paket wenn aktiv.
    if (d.vbat != null) { k.batt.vbat = Number(d.vbat) || 0; k.batt.present = true; }
    if (d.soc != null)  { k.batt.soc = Number(d.soc) || 0;  k.batt.present = true; }
    if (d.batt_warn != null) {
      k.batt.present = true;
      const w = Number(d.batt_warn) || 0;
      if (w > k.batt._lastWarn) {           // nur Aufwaerts-Transition
        if (w === 2) { rcToast('Akku kritisch', 3500); rcAudio.battCrit(); }
        else if (w === 1) { rcToast('Akku schwach', 3000); rcAudio.battWarn(); }
      }
      k.batt._lastWarn = w;
      k.batt.warn = w;
    }
    // gz hier bewusst ungedreht: k.raw zeigt den Sensor, wie er misst.
    // Die Diagnose ("Raw-G") und der Kalibrier-Sampler im Kart-Fenster lesen
    // hier mit -- korrigierte Werte wuerden dort die Einbaulage verschleiern.
    k.raw = { speed, rpm, gx: Number(d.gx) || 0, gy: Number(d.gy) || 0, gz: Number(d.gz) || 0, yaw: yawv, lat: lat || 0, lon: lon || 0, glitch: d.glitch != null ? (Number(d.glitch) || 0) : null, pulseHz: Number(d.pulse_hz) || 0 };
    k.telemetry = { speed, rpm, gx, gy, gz, lat: lat || 0, lon: lon || 0 };
    // Update max (Phase 61: aus dem geglaetteten Verlauf, s.o.)
    k.max.speed = Math.max(k.max.speed, speedSm);
    k.max.rpm = Math.max(k.max.rpm, rpmSm);
    k.max.g = Math.max(k.max.g, Math.sqrt(gx*gx + gy*gy));
    // Per-lap max
    k.currentLapMax.speed = Math.max(k.currentLapMax.speed, speedSm);
    k.currentLapMax.rpm = Math.max(k.currentLapMax.rpm, rpmSm);
    k.heatmap.lapMaxSpeed = Math.max(k.heatmap.lapMaxSpeed, speedSm);
    // Charts (downsampled)
    if (k.charts.speed.length === 0 || (k.connection.packets % 2 === 0)) {
      k.charts.speed.push(speed);
      k.charts.rpm.push(rpm);
      k.charts.gx.push(gx);
      k.charts.gy.push(gy);
      k.charts.gz.push(gz);
      k.charts.yaw.push(yawv);
      k.charts.driftIndex.push(k.drift.index == null ? 0 : k.drift.index);
      const max = 600;
      while (k.charts.speed.length > max) k.charts.speed.shift();
      while (k.charts.rpm.length > max) k.charts.rpm.shift();
      while (k.charts.gx.length > max) k.charts.gx.shift();
      while (k.charts.gy.length > max) k.charts.gy.shift();
      while (k.charts.gz.length > max) k.charts.gz.shift();
      while (k.charts.yaw.length > max) k.charts.yaw.shift();
      while (k.charts.driftIndex.length > max) k.charts.driftIndex.shift();
    }
    // Track current lap trace
    // Phase 71: nicht in der Pause -- die Punkte gehoeren nicht zur Runde
    // und braechten nach dem Fortsetzen rueckwaerts laufende t-Werte.
    if (k.lapStart && lat && lon && activeRace()?.status !== 'paused') {
      k.currentLapTrace.push({ t: k.pktAt - k.lapStart, lat, lon, speed });
      if (k.currentLapTrace.length > 5000) k.currentLapTrace.shift();
    }
    // Phase 30: Lap-/Sektorerkennung laeuft PRO KART (k/mac explizit), nicht mehr
    // nur fuer den aktiven. Geometrie (startGate/boundaries) ist geteilt.
    const _r = activeRace();
    const _isPart = !!(_r && _r.status === 'running' && _r.participants && _r.participants[_mac]);
    if (_isPart && lat && lon && state.startGate.enabled) {
      // Erste Durchfahrt armiert (k.lapStart==null -> checkLapCrossing setzt sie
      // via triggerLap auf now, ohne Runde zu zaehlen). checkLapCrossing/-Sectors
      // pruefen k.lapStart selbst.
      checkLapCrossing(k, _mac, lat, lon);
      checkSectorCrossings(k, lat, lon);
      // Armierung: solange noch keine Runde laeuft, erste gueltige Linie startet
      // die Uhr. triggerLap handhabt das (k.lapStart null -> nur Start-Zweig).
    }
    // Vorgaenger-GPS-Punkt dieses Karts immer pflegen (Richtungscheck).
    // Phase 74: dazu die Zeitstempel fuer die Durchfahrts-Interpolation --
    // prevAt = erstes Auftreten dieser Position (GPS liefert seltener, als
    // gefunkt wird), prevSeenAt = letztes Paket mit ihr.
    if (lat && lon) {
      const _tNow = k.pktAt;
      if (lat !== k.autoLap.prevLat || lon !== k.autoLap.prevLon) {
        k.autoLap.prevLat = lat;
        k.autoLap.prevLon = lon;
        k.autoLap.prevAt = _tNow;
      }
      k.autoLap.prevSeenAt = _tNow;
    }
    // Renn-Speed-Trace pro Teilnehmer (downsampled).
    if (_isPart) {
      const part = _r.participants[_mac];
      part.speedTrace = part.speedTrace || [];
      if (k.connection.packets % 5 === 0) {
        part.speedTrace.push({ t: Date.now() - (_r.startedAt || Date.now()), speed, rpm });
        if (part.speedTrace.length > 4000) part.speedTrace.shift();
      }
    }
  } catch (e) { console.warn('processTelemetry:', e); }
}

export { processTelemetry };
