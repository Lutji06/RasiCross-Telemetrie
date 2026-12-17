// ============================================================
//  RasiCross — ota-transfer.js  (Uebertragungsautomat, ESP-Update)
// ============================================================
//  Fuehrt ein Firmware-Paket per ota_*-Protokoll auf ein Geraet (Kart
//  ueber die Bridge oder die Bridge selbst). Reines Modul: Uhr, Senden
//  und Updates kommen von aussen. Die naechste Aktion bestimmt immer das
//  Ack des Geraets (i/o = naechste erwartete Datei/Offset).
// ============================================================

export const CHUNK = 120;

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function b64(u8) {
  let s = '';
  const n = u8.length;
  for (let k = 0; k < n; k += 3) {
    const a = u8[k];
    const b = k + 1 < n ? u8[k + 1] : 0;
    const c = k + 2 < n ? u8[k + 2] : 0;
    s += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
    s += k + 1 < n ? B64[((b & 15) << 2) | (c >> 6)] : '=';
    s += k + 2 < n ? B64[c & 63] : '=';
  }
  return s;
}

export const ERROR_TEXT = Object.freeze({
  timeout: 'Keine Antwort vom Gerät — Funk/USB prüfen und erneut „Aktualisieren“ drücken (setzt fort).',
  space: 'Zu wenig Speicher auf dem Gerät.',
  hash: 'Übertragung beschädigt — bitte erneut versuchen.',
  rolled_back: 'Neue Software ist nicht sauber gestartet — die alte Version läuft wieder.',
  reboot_timeout: 'Gerät meldet sich nach dem Neustart nicht — Strom und Funk prüfen.',
  aborted: 'Abgebrochen — die alte Software läuft weiter.',
});

function errorText(code) {
  return ERROR_TEXT[code] || `Gerät meldet Fehler: ${code}`;
}

export function createTransfer(opts) {
  const {
    manifest, files, mac = null, send, now,
    ackTimeoutMs = 800, maxRetries = 12, pollMs = 3000, rebootTimeoutMs = 120000,
    onUpdate = () => {},
  } = opts;
  const list = manifest.files;
  const total = manifest.total || list.reduce((a, f) => a + f.size, 0);

  const t = { phase: 'begin', progress: 0, result: null };
  let last = null;          // zuletzt gesendete Nachricht (fuer Wiederholung)
  let step = null;          // erwartetes Ack: { s, i, o }
  let sentAt = 0;
  let retries = 0;
  let acked = 0;            // bestaetigte Bytes
  let rebootAt = 0;
  let pollAt = 0;

  const finish = (phase, result) => {
    t.phase = phase;
    t.result = result;
    step = null;
    last = null;
    onUpdate(t);
  };
  const fail = (code) => finish('failed', { ok: false, code, text: errorText(code) });
  const emit = (m) => send(mac ? { ...m, target_mac: mac } : m);
  const transmit = (m, s, i = -1, o = -1) => {
    last = m;
    step = { s, i, o };
    sentAt = now();
    emit(m);
  };
  const setProgress = (i, o) => {
    let b = o;
    for (let k = 0; k < i && k < list.length; k++) b += list[k].size;
    acked = Math.min(b, total);
    t.progress = total ? acked / total : 0;
  };
  const setPhase = (p) => { t.phase = p; };

  const sendBegin = () => {
    setPhase('begin');
    transmit({ type: 'ota_begin', id: manifest.id, lbl: manifest.label, n: list.length, sz: total }, 'begin');
  };
  const sendFile = (i) => {
    setPhase('file');
    const f = list[i];
    transmit({ type: 'ota_file', i, name: f.name, sz: f.size, sha: f.sha256 }, 'file');
  };
  const sendData = (i, o) => {
    setPhase('data');
    const f = list[i];
    const u8 = files[f.name];
    const m = { type: 'ota_data', i, o, d: b64(u8.subarray(o, Math.min(o + CHUNK, u8.length))) };
    transmit(m, 'data', i, o);
  };
  const sendEnd = () => {
    setPhase('end');
    transmit({ type: 'ota_end' }, 'end');
  };
  const enterReboot = () => {
    setPhase('reboot');
    step = null;
    last = null;
    rebootAt = now();
    pollAt = rebootAt + pollMs;
  };

  // Aus dem Ack (i, o) die naechste Aktion ableiten. Nach begin/data heisst
  // o === 0 "Datei i ist noch nicht angekuendigt" (Wiederholung ist harmlos).
  const follow = (i, o) => {
    if (i >= list.length) { sendEnd(); return; }
    if (o > 0) sendData(i, o); else sendFile(i);
  };

  t.start = () => { retries = 0; sendBegin(); onUpdate(t); };

  const mine = (d) => (mac ? d.from_mac === mac && d.dev !== 'bridge'
    : !d.from_mac && d.dev !== 'kart');

  t.handle = (d) => {
    if (!d || (d.type !== 'ota_ack' && d.type !== 'ota_info') || !mine(d)) return false;
    if (t.result) return true;
    if (d.type === 'ota_info') {
      if (t.phase !== 'reboot') return true;
      if (d.st === 'rolledback') fail('rolled_back');
      else if (d.st === 'ok' && d.id === manifest.id) {
        t.progress = 1;
        finish('done', { ok: true });
      }
      return true;
    }
    if (!step || d.s !== step.s) return true;
    const e = d.e;
    if (e && e !== 'gap') {
      if (e === 'state' && step.s === 'end') {
        // Das end-Ack ging verloren und das Geraet ist schon neu gestartet:
        // ota_info entscheidet.
        retries = 0;
        enterReboot();
        onUpdate(t);
        return true;
      }
      if (e === 'state' && step.s !== 'begin') {
        // Sitzung verloren (Neustart/Timeout): neu beginnen; der Zaehler
        // laeuft weiter, damit eine Endlosschleife irgendwann scheitert.
        retries++;
        if (retries >= maxRetries) fail('state'); else sendBegin();
        onUpdate(t);
        return true;
      }
      fail(e);
      return true;
    }
    if (step.s === 'data' && !e && d.i === step.i && d.o === step.o) return true; // veraltet
    const before = acked;
    const stepBefore = step.s;
    if (step.s === 'end') {
      setProgress(list.length, 0);
      retries = 0;
      enterReboot();
      onUpdate(t);
      return true;
    }
    if (step.s === 'abort') return true;
    setProgress(d.i, d.o);
    if (acked > before) retries = 0;
    if (stepBefore === 'file' && d.i < list.length) sendData(d.i, d.o); else follow(d.i, d.o);
    onUpdate(t);
    return true;
  };

  t.tick = () => {
    if (t.result) return;
    const n = now();
    if (t.phase === 'reboot') {
      if (n - rebootAt >= rebootTimeoutMs) { fail('reboot_timeout'); return; }
      if (n >= pollAt) {
        pollAt = n + pollMs;
        emit({ type: 'ota_info' });
      }
      return;
    }
    if (!step || !last) return;
    if (n - sentAt >= ackTimeoutMs) {
      retries++;
      if (retries >= maxRetries) {
        // Nach gesendetem ota_end kann das Geraet schon neu gestartet sein.
        if (step.s === 'end') { retries = 0; enterReboot(); onUpdate(t); } else fail('timeout');
        return;
      }
      sentAt = n;
      emit(last);
    }
  };

  t.abort = () => {
    if (t.result) return;
    emit({ type: 'ota_abort' });
    finish('aborted', { ok: false, code: 'aborted', text: ERROR_TEXT.aborted });
  };

  return t;
}

export default { CHUNK, b64, ERROR_TEXT, createTransfer };
