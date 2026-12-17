// ============================================================
//  RasiCross  --  tile-renderer.js
// ============================================================
//  Renderer-side OSM-Tile-Cache. Haelt geladene PNGs als
//  HTMLImageElement in einer Map, damit drawTrackOn synchron
//  blitten kann. Misses werden asynchron via window.rasiTiles
//  (IPC -> Electron Main) gefetcht; sobald das letzte Bild
//  resolved, wird drawTrack() einmalig nachgetriggert.
// ============================================================
import RasiTiles from '../tiles.js';

  const DEFAULT_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const Z_MIN = 16, Z_MAX = 18;
  const PADDING_PX = 32;

  let _api = null;                      // window.rasiTiles or null in browser-mode
  let _getSettings = function () {       // injected by init()
    return { enabled: false, urlTemplate: '', liveQuickToggle: true };
  };
  let _redraw = function () {};          // injected by init() — e.g. () => drawTrack()
  let _cache = new Map();                // key "host|z|x|y" -> HTMLImageElement
  let _inflight = new Set();             // keys currently being fetched
  let _enabled = false;                  // false in browser-mode
  // Fehlgeschlagene Kacheln: key -> fruehester naechster Versuch (ms). Ohne
  // das fragte jeder Frame jede fehlende Kachel neu an -- offline an der
  // Strecke Dauerlast, und eine 429-Sperre des Servers wurde ignoriert.
  let _failedUntil = new Map();
  const RETRY_MS = 30000;

  // Wirksame Vorlage aus den Einstellungen -- EINE Stelle fuer Karte,
  // Strecken-Cache (track.js) und Quellenangabe. Leer oder ohne
  // {z}/{x}/{y} -> OSM-Standard.
  function resolveTemplate(tiles) {
    const t = ((tiles && tiles.urlTemplate) || '').trim();
    if (!t) return DEFAULT_URL;
    if (t.indexOf('{z}') < 0 || t.indexOf('{x}') < 0 || t.indexOf('{y}') < 0) {
      return DEFAULT_URL;  // invalid template -> silently fall back
    }
    return t;
  }
  function _resolveTemplate() { return resolveTemplate(_getSettings()); }

  // host inkl. Port ("server:8080") -- Schluessel fuer Cache und Speicher.
  function hostOf(template) {
    try { return new URL(template).host || 'unknown'; }
    catch (_) { return 'unknown'; }
  }
  const _host = hostOf;

  // Quellenangabe je Anbieter (Nutzungsbedingungen verlangen sie sichtbar
  // auf der Karte). Frueher stand immer "OpenStreetMap", auch bei Esri.
  function attributionFor(template) {
    const h = hostOf(template).toLowerCase();
    if (h.endsWith('cartocdn.com')) return '© OpenStreetMap-Mitwirkende © CARTO';
    if (h.endsWith('opentopomap.org')) return '© OpenStreetMap-Mitwirkende, SRTM | © OpenTopoMap (CC-BY-SA)';
    if (h.endsWith('arcgisonline.com')) return 'Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics';
    if (h.endsWith('openstreetmap.org')) return '© OpenStreetMap-Mitwirkende';
    return 'Karte: ' + h;
  }
  function currentAttribution() { return attributionFor(_resolveTemplate()); }

  function _key(host, z, x, y) { return host + '|' + z + '|' + x + '|' + y; }

  function init(opts) {
    _api = (typeof window !== 'undefined' && window.rasiTiles) ? window.rasiTiles : null;
    _enabled = !!_api;
    if (opts && typeof opts.getSettings === 'function') _getSettings = opts.getSettings;
    if (opts && typeof opts.redraw === 'function') _redraw = opts.redraw;
  }

  function clearMemory() {
    _cache.clear();
    _inflight.clear();
    _failedUntil.clear();
  }

  // Wartezeiten verwerfen (z.B. nachdem der Cache einer Strecke geladen wurde).
  function retryFailed() { _failedUntil.clear(); }

  // Synchronous: schedules async fetches for missing tiles covering the bbox at
  // the chosen zoom. Caller will get repaint via _redraw() once images arrive.
  function ensureBbox(bounds, canvasW, canvasH) {
    if (!_enabled || !_getSettings().enabled || !bounds) return;
    if (!RasiTiles) return;
    const template = _resolveTemplate();
    const host = _host(template);
    // Derselbe Rand wie in paintTilesOn (Canvas-Pixel = CSS-Pixel * dpr).
    // Mit ungleichem Rand waehlten Laden und Zeichnen bei skalierten
    // Displays verschiedene Zoomstufen -- die Karte blieb dann leer.
    const padPx = PADDING_PX * (window.devicePixelRatio || 1);
    const z = RasiTiles.pickZoom(bounds, canvasW, canvasH, padPx, Z_MIN, Z_MAX);
    const now = Date.now();
    const tiles = RasiTiles.tilesForBbox(bounds, z, 1);
    let pending = 0;
    for (const t of tiles) {
      const k = _key(host, t.z, t.x, t.y);
      if (_cache.has(k) || _inflight.has(k)) continue;
      const until = _failedUntil.get(k);
      if (until != null) {
        if (now < until) continue;
        _failedUntil.delete(k);
      }
      _inflight.add(k);
      pending++;
      _api.fetchTile({ host, z: t.z, x: t.x, y: t.y, urlTemplate: template }).then(function (r) {
        _inflight.delete(k);
        if (!r || !r.ok || !r.dataUrl) {
          _failedUntil.set(k, Date.now() + ((r && r.retryAfterMs) || RETRY_MS));
          return;
        }
        const img = new Image();
        img.onload = function () {
          _cache.set(k, img);
          _redraw();
        };
        img.onerror = function () { /* silently drop */ };
        img.src = r.dataUrl;
      }).catch(function () { _inflight.delete(k); _failedUntil.set(k, Date.now() + RETRY_MS); });
    }
    return { host, z, tilesNeeded: tiles.length, fetchesStarted: pending };
  }

  // Synchronous blit. Returns the chosen zoom (or null if disabled / nothing painted).
  function paintTilesOn(ctx, canvas, bounds) {
    if (!_enabled || !_getSettings().enabled || !bounds) return null;
    if (!RasiTiles) return null;
    const template = _resolveTemplate();
    const host = _host(template);
    const w = canvas.width, h = canvas.height;
    const dpr = (window.devicePixelRatio || 1);
    const padPx = PADDING_PX * dpr;
    const z = RasiTiles.pickZoom(bounds, w, h, padPx, Z_MIN, Z_MAX);
    const tr = RasiTiles.bboxToCanvasTransform(bounds, z, w, h, padPx);
    const tiles = RasiTiles.tilesForBbox(bounds, z, 1);
    let painted = 0;
    for (const t of tiles) {
      const k = _key(host, t.z, t.x, t.y);
      const img = _cache.get(k);
      if (!img) continue;
      const tileWorldX = t.x * RasiTiles.TILE_SIZE;
      const tileWorldY = t.y * RasiTiles.TILE_SIZE;
      const dx = tr.ox + (tileWorldX - tr.gxBase) * tr.sc;
      const dy = tr.oy + (tileWorldY - tr.gyBase) * tr.sc;
      const ds = RasiTiles.TILE_SIZE * tr.sc;
      ctx.drawImage(img, dx, dy, ds, ds);
      painted++;
    }
    return painted > 0 ? z : null;
  }

  // ESM-Export (Phase 42): Default-Objekt = bisheriges window.RasiTileRenderer
  export default { init, ensureBbox, paintTilesOn, clearMemory, retryFailed,
                   resolveTemplate, hostOf, attributionFor, currentAttribution,
                   _DEFAULT_URL: DEFAULT_URL };
