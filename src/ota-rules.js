// ============================================================
//  RasiCross — ota-rules.js  (Sperrregeln fuer das ESP-Update)
// ============================================================
//  Reines Modul -- kein DOM, keine Seiteneffekte. Entscheidet, ob ein
//  Update gestartet werden darf, und formuliert Status und Warnungen.
// ============================================================

export function mpyCompatible(dev, pkg) {
  return typeof dev === 'string' && dev !== '' && dev === pkg;
}

export const PENDING_TEXT = 'Software-Stand wird abgefragt …';
export const STARTING_TEXT = 'Neue Version startet …';

// opts.pending: ota_info ist angefragt, die Antwort steht noch aus.
export function deviceStatus(info, manifest, opts) {
  if (!info) {
    if (opts && opts.pending) return { key: 'pending', text: PENDING_TEXT };
    return { key: 'unknown', text: 'Software-Stand unbekannt' };
  }
  if (info.st === 'trial' || info.st === 'ready') return { key: 'trial', text: STARTING_TEXT };
  if (info.st === 'rolledback') {
    return { key: 'rolledback', text: `Letztes Update zurückgerollt — läuft auf ${info.lbl || '?'}` };
  }
  if (manifest && !mpyCompatible(info.mpy, manifest.micropython)) {
    return { key: 'mpy', text: 'MicroPython auf dem Gerät passt nicht zum Paket — Grundfirmware per Kabel aktualisieren' };
  }
  if (manifest && info.id !== manifest.id) {
    return { key: 'update', text: `Update verfügbar: ${info.lbl || '?'} → ${manifest.label}` };
  }
  return { key: 'current', text: `Aktuell (${info.lbl})` };
}

export function blockReason(c) {
  if (c.demo) return 'Im Demo-Modus nicht verfügbar';
  if (!c.connected) return 'Bridge nicht verbunden';
  if (!c.manifest) return 'Diese App-Version enthält kein Firmware-Paket';
  if (c.raceStatus === 'running' || c.raceStatus === 'paused') return 'Während eines Rennens gesperrt';
  if (c.busy) return 'Es läuft bereits ein Update';
  if (!c.isBridge && !c.bridgeOta) return 'Erst die Bridge aktualisieren (einmalig per Kabel, siehe Anleitung)';
  if (!c.isBridge && !c.online) return 'Kart nicht verbunden';
  if (!c.info) {
    // Erst nach dem Abfrage-Fenster gilt eine fehlende Antwort als alte Software.
    if (c.infoPending) return PENDING_TEXT;
    return 'Software zu alt für Funk-Update — einmalig per Kabel installieren (siehe Anleitung)';
  }
  // Gerät schaltet gerade um bzw. läuft auf Probe: es würde mit e:state antworten.
  if (c.info.st === 'trial' || c.info.st === 'ready') return STARTING_TEXT;
  if (!mpyCompatible(c.info.mpy, c.manifest.micropython)) {
    return 'MicroPython auf dem Gerät passt nicht zum Paket — Grundfirmware per Kabel aktualisieren';
  }
  return null;
}

// Trennt der Nutzer die Bridge mitten in der Uebertragung, endet der Job
// sofort; im Neustart-Abschnitt nicht (die Bridge kann neu enumerieren).
export function shouldEndOnDisconnect(phase, connected) {
  return !connected && phase !== 'reboot';
}

export function warnings({ battWarn, speed }) {
  const w = [];
  if (battWarn >= 1) w.push('Akku auf Warnstufe — bricht die Spannung ein, bleibt die alte Software erhalten.');
  if (speed > 0) w.push('Das Kart fährt gerade.');
  return w;
}

export default { mpyCompatible, deviceStatus, blockReason, warnings, shouldEndOnDisconnect };
