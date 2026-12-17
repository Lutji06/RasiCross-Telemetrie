// ============================================================
//  RasiCross — rx-clock.js  (Empfangszeit eines Pakets schaetzen)
// ============================================================
//  Die Zeitnahme nahm als Zeitpunkt eines Pakets den Moment, in dem es
//  im Renderer ankam. Zwischen Funkempfang an der Bridge und diesem
//  Moment liegen USB-Puffer, IPC und eine evtl. gerade zeichnende
//  Oberflaeche -- mal 5 ms, mal 80 ms. Dieses Zittern landete in jeder
//  Runden- und Sektorzeit.
//
//  Die Bridge stempelt jedes Paket mit ihrer eigenen Uhr (bridge_ms).
//  Hier wird der Versatz zwischen Bridge-Uhr und PC-Uhr geschaetzt:
//  das Paket mit der KLEINSTEN Verzoegerung bestimmt ihn (Minimum-
//  Filter). Daraus folgt fuer jedes Paket: Empfang = bridge_ms + Versatz.
//  Ein kleines "Leck" laesst den Versatz langsam steigen, damit er einer
//  driftenden Bridge-Uhr folgt (Quarz: einige zehn ppm).
//
//  Pure, kein DOM, wirft nie. Ergebnis ist nie spaeter als `now`.
// ============================================================

const LEAK_PER_MS = 1e-4;      // 0,1 ms pro Sekunde = 100 ppm Drift-Reserve
const MAX_LAG_MS = 1500;       // mehr Rueckstand ist unglaubwuerdig -> neu einmessen
const GAP_RESET_MS = 10000;    // so lange kein Paket -> neu einmessen
const BACKSTEP_MS = 1000;      // Bridge-Uhr springt zurueck (Neustart, Ueberlauf)

function create() { return { off: null, lastB: 0, lastNow: 0 }; }

function reset(c) { if (c) { c.off = null; c.lastB = 0; c.lastNow = 0; } }

// c: Zustand aus create(); bridgeMs: Stempel der Bridge; now: PC-Zeit (ms).
// -> geschaetzte PC-Zeit des Funkempfangs (ms), ganzzahlig, <= now.
function stamp(c, bridgeMs, now) {
  if (!c || typeof bridgeMs !== 'number' || !isFinite(bridgeMs)
      || typeof now !== 'number' || !isFinite(now)) return now;
  const sample = now - bridgeMs;
  if (c.off == null || bridgeMs < c.lastB - BACKSTEP_MS || now - c.lastNow > GAP_RESET_MS
      || now < c.lastNow) {
    c.off = sample;                       // (neu) einmessen
  } else {
    c.off += LEAK_PER_MS * (now - c.lastNow);
    if (sample < c.off) c.off = sample;   // schnellstes Paket bestimmt den Versatz
  }
  c.lastB = bridgeMs;
  c.lastNow = now;
  let t = bridgeMs + c.off;
  if (now - t > MAX_LAG_MS) { c.off = sample; t = now; }
  return Math.round(Math.min(t, now));
}

export default { create, reset, stamp, MAX_LAG_MS };
