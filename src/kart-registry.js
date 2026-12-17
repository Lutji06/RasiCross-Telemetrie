// ============================================================
//  RasiCross — kart-registry.js  (pure MAC→kartState registry)
// ============================================================
//  Dependency-free UMD: runs under node:test (CI) and in the
//  browser as window.KartRegistry. No DOM, no globals. Holds the
//  per-kart runtime+persisted state; rasicross.js wires the active
//  kart into the render path via proxy getters.
// ============================================================

  var MAX_KARTS = 4;
  var DEFAULT_MAC = 'default';

  function makeKartState() {
    return {
      connection: { source: 'offline', packets: 0, lost: 0, rssi: null,
                    bridgeMac: '--', kartMac: '--',
                    lastPacketAt: null, seq: null, errors: 0, degraded: false },
      telemetry: { speed: 0, rpm: 0, gx: 0, gy: 0, lat: 0, lon: 0 },
      raw: { speed: 0, rpm: 0, gx: 0, gy: 0, lat: 0, lon: 0 },
      // speedLerp/rpmLerp: null = noch kein Messwert (erster Wert seedet die
      // EMA, Phase 61). gx/gyLerp starten bei 0 -- gauges.js lerpt sie direkt.
      display: { speedLerp: null, rpmLerp: null, gxLerp: 0, gyLerp: 0 },
      gps: { fix: false, lastAt: null },
      // Sender-Diagnose aus dem Frame (null = noch nicht gemeldet):
      // gpsHealth 'ok'|'searching'|'lost'|'disabled', sendMs = Sende-
      // Intervall, imuCal 1 = Sender kalibriert gerade selbst.
      diag: { gpsHealth: null, sendMs: null, imuCal: null },
      spdSrc: 'gps',
      batt: { present: false, vbat: 0, soc: 0, warn: 0, _lastWarn: 0 },
      max: { speed: 0, rpm: 0, g: 0 },
      charts: { speed: [], rpm: [], gx: [], gy: [], gz: [], yaw: [], driftIndex: [] },
      imu: { yaw: 0, mtemp: null },
      drift: { status: 'n/a', index: null },
      attitude: { rollDeg: 0, over: false, overState: { active: false } },
      driftSmooth: { idxEma: null, status: 'n/a', counterRun: 0 },
      heatmap: { on: false, lapMaxSpeed: 0 },
      lapStart: null,
      currentLapMax: { speed: 0, rpm: 0 },
      currentLapTrace: [],
      bestLapTrace: null, bestLapMs: null, bestLapNum: null, liveDelta: null,
      autoLap: { prevLat: null, prevLon: null, lastTriggerAt: 0 },
      sectorsLive: { cur: 0, sectorStart: null, lapSectors: [null, null, null], lastLapSectors: null },
      // Sektor-Bestzeiten pro Kart (Phase 30). Strecken-Geometrie/Grenzen
      // bleiben global in state.sectors.boundaries; nur die Bests sind je Kart.
      sectorsBest: [null, null, null],
      calibration: { gxZero: 0, gyZero: 0, swapG: false, invertGx: false,
                     invertGy: false, invertYaw: false, invertRollRate: false, rollZero: 0,
                     mountUpsideDown: false },
      engine: { totalMs: 0, lastServiceMs: 0, serviceIntervalH: 10, lastAt: null,
                _unsavedMs: 0, _warned: false },
      stats: { odoM: 0, moveMs: 0, topKmh: 0, lastAt: null, _unsavedMs: 0 },
      activeRaceId: null,
      name: null, color: null,
      _attLastMs: 0,
      pktAt: null,       // geschaetzter Funkempfang des letzten Pakets (ms)
    };
  }

  function create() {
    var karts = {};
    var orderList = [];
    var activeMac = null;

    function has(mac) { return Object.prototype.hasOwnProperty.call(karts, mac); }

    // Phase 65: Lesezugriff, der nichts anlegt. get() registriert jede
    // unbekannte MAC -- ein einziger Lesezugriff von activeKart() erzeugte
    // so den default-Bucket, der danach als tote Kachel in der Liste stand
    // und einen der vier Plaetze belegte.
    function peek(mac) { return has(mac) ? karts[mac] : null; }

    function get(mac) {
      if (has(mac)) return karts[mac];
      if (orderList.length >= MAX_KARTS) return null;
      var k = makeKartState();
      karts[mac] = k;
      orderList.push(mac);
      if (activeMac === null) activeMac = mac;
      return k;
    }

    // Phase 65 Fix-Runde 1: uebernimmt ein bereits existierendes Kart-Objekt
    // (den store.js-Leerzustand) unter einer MAC, statt wie get() ein neues
    // anzulegen -- sonst gingen vor dem ersten Paket geschriebene Felder
    // verloren, weil das erste echte Paket per get()
    // einen frischen Bucket erzeugte. Gleiche Platzpruefung wie get(); ein
    // bereits registriertes mac wird NICHT ueberschrieben.
    function adopt(mac, kart) {
      if (has(mac)) return karts[mac];
      if (orderList.length >= MAX_KARTS) return null;
      karts[mac] = kart;
      orderList.push(mac);
      if (activeMac === null) activeMac = mac;
      return kart;
    }

    function setActive(mac) {
      if (!has(mac)) return false;
      activeMac = mac;
      return true;
    }

    function active() { return activeMac === null ? null : karts[activeMac]; }

    function forget(mac) {
      if (!has(mac)) return false;
      delete karts[mac];
      orderList = orderList.filter(function (m) { return m !== mac; });
      if (activeMac === mac) activeMac = orderList.length ? orderList[0] : null;
      return true;
    }

    function reset() { karts = {}; orderList = []; activeMac = null; }

    return {
      get: get,
      peek: peek,
      adopt: adopt,
      has: has,
      setActive: setActive,
      activeMac: function () { return activeMac; },
      active: active,
      forget: forget,
      reset: reset,
      macs: function () { return orderList.slice(); },
    };
  }

  // ESM-Export (Phase 42): Default-Objekt = bisheriges window.KartRegistry
  export default {
    MAX_KARTS: MAX_KARTS,
    DEFAULT_MAC: DEFAULT_MAC,
    makeKartState: makeKartState,
    create: create,
  };
