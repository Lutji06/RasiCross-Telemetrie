// ============================================================
//  RasiCross — frame.js  (Binaer-Frame-Decoder, Gegenstueck zu
//  esp_libs/frame.py)
// ============================================================
//  Die Bridge reicht den 37-Byte-Funk-Frame als Hex durch, statt ihn
//  selbst in eine lange JSON-Zeile zu entpacken:
//    {"f":"<74 Hex>","m":"<MAC, 12 Hex>","l":<lost>,"b":<rx_ms>,"r":<rssi>}
//  Grund: die alte Zeile war ~440 Byte lang. Bei 12,5 Hz sind das
//  5,5 kB/s pro Kart -- zwei Karts fuellten 115200 Baud zu 96 %, drei
//  liefen ueber. Die kompakte Zeile hat ~140 Byte (4 Karts: ~60 %).
//  Pure, kein DOM: laeuft unter node:test. Wirft nie.
//  Layout MUSS zu frame.py passen: "<BHHHhhhhhiiHHHBbBBH" (Little-Endian).
// ============================================================

const FRAME_VER = 3;
const SIZE = 37;
const GPS_HEALTH = ['ok', 'searching', 'lost', 'disabled'];
const SPD_SRC = ['gps', 'wheel', 'none'];

// Rundet wie die JSON-Ausgabe der Bridge es bisher tat: ohne
// Binaer-Rauschen (0.31 statt 0.31000000000000005).
function _div(v, by, digits) { return Number((v / by).toFixed(digits)); }

function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

// Hex-Frame -> Telemetrie-Objekt mit denselben Schluesseln wie
// frame.unpack() in Python. null bei falscher Laenge/Version.
function unpackHex(hex) {
  const b = hexToBytes(hex);
  if (!b || b.length !== SIZE || b[0] !== FRAME_VER) return null;
  const v = new DataView(b.buffer);
  const flags1 = v.getUint8(33), flags2 = v.getUint8(34);
  const out = {
    seq: v.getUint16(1, true),
    speed: _div(v.getUint16(3, true), 100, 2),
    rpm: v.getUint16(5, true),
    gx: _div(v.getInt16(7, true), 1000, 3),
    gy: _div(v.getInt16(9, true), 1000, 3),
    gz: _div(v.getInt16(11, true), 1000, 3),
    yaw: _div(v.getInt16(13, true), 10, 1),
    roll: _div(v.getInt16(15, true), 10, 1),
    lat: _div(v.getInt32(17, true), 1e7, 7),
    lon: _div(v.getInt32(21, true), 1e7, 7),
    gps_fix: flags1 & 1,
    gps_health: GPS_HEALTH[(flags1 >> 1) & 3],
    pulse_hz: _div(v.getUint16(25, true), 10, 1),
    send_ms: v.getUint16(27, true),
    spd_src: SPD_SRC[Math.min((flags1 >> 3) & 3, 2)],
    imu_cal: (flags1 >> 5) & 1,
    glitch: v.getUint16(35, true),
  };
  if (flags2 & 1) {                    // batt_present
    out.batt_warn = (flags1 >> 6) & 3;
    out.vbat = _div(v.getUint16(29, true), 100, 2);
    out.soc = v.getUint8(31);
  }
  if (flags2 & 2) out.mtemp = v.getInt8(32);   // mtemp_valid
  return out;
}

// Kompakte Bridge-Zeile -> das Paket, das processTelemetry schon kennt
// (from_mac, rssi, lost, bridge_ms wie in der alten JSON-Zeile).
// null, wenn Frame oder MAC unbrauchbar sind.
function expandBridgeLine(d) {
  if (!d || typeof d.f !== 'string') return null;
  const out = unpackHex(d.f);
  if (!out) return null;
  if (typeof d.m !== 'string' || !/^[0-9a-fA-F]{12}$/.test(d.m)) return null;
  out.from_mac = d.m.toLowerCase().match(/../g).join(':');
  out.source = 'espnow_usb';
  if (typeof d.r === 'number') out.rssi = d.r;
  if (typeof d.l === 'number') out.lost = d.l;
  if (typeof d.b === 'number') out.bridge_ms = d.b;
  return out;
}

export default { FRAME_VER, SIZE, unpackHex, expandBridgeLine };
