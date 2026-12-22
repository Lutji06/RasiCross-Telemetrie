const { app, BrowserWindow, ipcMain, powerSaveBlocker, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const fsp = fs.promises;
// Geteilte Tile-Mathe (Bbox -> Tile-Liste) — dieselbe wie im Renderer
const RasiTiles = require("./tiles.js");

let SerialPort, ReadlineParser;
try {
  ({ SerialPort } = require("serialport"));
  ({ ReadlineParser } = require("@serialport/parser-readline"));
} catch(e) {
  console.error("serialport not available:", e.message);
}

let autoUpdater = null;
try {
  ({ autoUpdater } = require("electron-updater"));
} catch(e) {
  console.error("electron-updater not available:", e.message);
}

// Test-Isolation (Phase 41): Die Playwright-Smoke-Suite setzt
// RASI_TEST_USERDATA auf ein Wegwerf-Verzeichnis, damit localStorage,
// Tile-Cache und Crash-Aufnahme echte Nutzerdaten nie beruehren.
// Muss vor app.whenReady() laufen.
if (process.env.RASI_TEST_USERDATA) {
  app.setPath("userData", process.env.RASI_TEST_USERDATA);
}

let currentPort = null;
let mainWindow = null;

ipcMain.handle("serial:list", async () => {
  if (!SerialPort) return [];
  try {
    const ports = await SerialPort.list();
    return ports.map(p => ({
      path: p.path,
      friendlyName: p.friendlyName || p.manufacturer || p.path,
      manufacturer: p.manufacturer || ""
    }));
  } catch(e) { return []; }
});

ipcMain.handle("serial:open", async (event, portPath, baud) => {
  if (!SerialPort) throw new Error("serialport Modul nicht verfuegbar");
  if (currentPort && currentPort.isOpen) {
    try { await new Promise(r => currentPort.close(r)); } catch(e) {}
  }
  return new Promise((resolve, reject) => {
    const port = new SerialPort({ path: portPath, baudRate: Number(baud) }, (err) => {
      if (err) { reject(new Error(err.message)); return; }
      currentPort = port;
      const parser = port.pipe(new ReadlineParser({ delimiter: "\n" }));
      parser.on("data", (line) => {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send("serial:line", line.trim());
      });
      port.on("close", () => {
        currentPort = null;
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send("serial:close");
      });
      port.on("error", (err) => {
        if (mainWindow && !mainWindow.isDestroyed())
          mainWindow.webContents.send("serial:error", err.message);
      });
      resolve(true);
    });
  });
});

ipcMain.handle("serial:close", async () => {
  if (!currentPort) return true;
  return new Promise((resolve) => {
    currentPort.close(() => { currentPort = null; resolve(true); });
  });
});

// Meldet zurueck, ob die Zeile den Port wirklich erreicht hat. Vorher gab
// der Handler immer undefined zurueck: ein geschlossener Port war vom
// Erfolgsfall nicht zu unterscheiden, und das Kart-Fenster meldete
// anschliessend "keine Bestaetigung -- Funkverbindung pruefen", obwohl die
// Zeile den PC nie verlassen hatte (Phase 67).
ipcMain.handle("serial:write", async (event, line) => {
  if (!currentPort || !currentPort.isOpen) return false;
  return await new Promise((resolve) => {
    try {
      currentPort.write(line + "\n", (err) => resolve(!err));
    } catch (e) {
      resolve(false);
    }
  });
});

// ──────────────────────────────────────────────────────────────
// ESP-Firmware-Pakete (OTA): build/esp-fw/<sender|bridge>/ mit manifest.json
// und den .mpy-Dateien. Gelesen wird nur, was im Manifest steht.
// ──────────────────────────────────────────────────────────────
const FW_DEVICES = ["sender", "bridge"];

function fwDir(device) {
  if (FW_DEVICES.indexOf(device) < 0) return null;
  var root = app.isPackaged
    ? path.join(process.resourcesPath, "esp-fw")
    : path.join(__dirname, "build", "esp-fw");
  return path.join(root, device);
}

async function fwManifest(device) {
  var dir = fwDir(device);
  if (!dir) return null;
  try {
    return JSON.parse(await fsp.readFile(path.join(dir, "manifest.json"), "utf8"));
  } catch (e) {
    return null;
  }
}

ipcMain.handle("rasi-fw:manifest", async (event, device) => fwManifest(device));

ipcMain.handle("rasi-fw:files", async (event, device) => {
  var man = await fwManifest(device);
  if (!man || !Array.isArray(man.files)) return null;
  try {
    var dir = fwDir(device);
    var out = {};
    for (var f of man.files) {
      var buf = await fsp.readFile(path.join(dir, path.basename(String(f.name))));
      out[f.name] = new Uint8Array(buf);
    }
    return out;
  } catch (e) {
    return null;
  }
});

// ──────────────────────────────────────────────────────────────
// 3D-Kart-Modell file I/O (Phase 12)
// ──────────────────────────────────────────────────────────────
function kartPaths() {
  var dir = path.join(app.getPath("userData"), "karts");
  return { dir: dir, file: path.join(dir, "active.glb"), tmp: path.join(dir, "active.glb.tmp") };
}

ipcMain.handle("rasi-kart:save", async (event, uint8) => {
  try {
    var p = kartPaths();
    await fsp.mkdir(p.dir, { recursive: true });
    await fsp.writeFile(p.tmp, Buffer.from(uint8.buffer || uint8));
    await fsp.rename(p.tmp, p.file);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

ipcMain.handle("rasi-kart:load", async () => {
  try {
    var p = kartPaths();
    if (!fs.existsSync(p.file)) return { ok: false, error: "not-found" };
    var buf = await fsp.readFile(p.file);
    return { ok: true, buffer: new Uint8Array(buf) };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

ipcMain.handle("rasi-kart:clear", async () => {
  try {
    var p = kartPaths();
    if (fs.existsSync(p.file)) await fsp.unlink(p.file);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

// ---------- Datenspeicher (Rennen, Strecken, Karts, Einstellungen) ----------
// Eine JSON-Datei im Nutzerprofil statt localStorage (dort war nach wenigen
// MB Schluss). Geschrieben wird ueber eine Temp-Datei + Umbenennen, damit ein
// Absturz mitten im Schreiben nie eine halbe Datei hinterlaesst. Beim ersten
// Speichern einer Sitzung wandert der Stand vom Start nach .bak.
function _storeFile() {
  return path.join(app.getPath("userData"), "rasicross-data.json");
}
function _readJsonFile(p) {
  try {
    const s = fs.readFileSync(p, "utf8");
    JSON.parse(s);                     // nur gueltiges JSON zaehlt
    return s;
  } catch (_) { return null; }
}
let _storeBackedUp = false;
let _storeValidAtLoad = null;          // null = noch nicht geladen
// Reihenfolge der Schreibvorgaenge: Jeder bekommt beim Eintreffen eine
// Nummer (IPC eines Fensters kommt in Aufrufreihenfolge an). Umbenannt wird
// nur, wenn kein juengerer Stand schon liegt -- sonst koennte ein langsamer
// asynchroner Save einen spaeteren (z. B. beim Beenden) ueberschreiben.
let _storeSeqIssued = 0;
let _storeSeqCommitted = 0;

ipcMain.on("rasi-store:load", (e) => {
  const f = _storeFile();
  const s = _readJsonFile(f);
  _storeValidAtLoad = !!s;
  e.returnValue = s || _readJsonFile(f + ".bak");
});

// Beim ersten Speichern der Sitzung den Stand vom Start nach .bak. Ob die
// Datei gueltig war, wissen wir vom Laden -- kein zweites JSON.parse.
function _storeBackupOnce(f) {
  if (_storeBackedUp) return;
  _storeBackedUp = true;
  const valid = _storeValidAtLoad === null ? !!_readJsonFile(f) : _storeValidAtLoad;
  if (valid) { try { fs.copyFileSync(f, f + ".bak"); } catch (_) {} }
}
function _storeCommit(f, tmp, seq) {
  if (seq <= _storeSeqCommitted) {               // juengerer Stand liegt schon
    try { fs.unlinkSync(tmp); } catch (_) {}
    return;
  }
  fs.renameSync(tmp, f);
  _storeSeqCommitted = seq;
}

// Synchron: nur fuer beforeunload, Beenden und Import -- dort kaeme ein
// asynchroner Aufruf nicht mehr sicher an.
ipcMain.on("rasi-store:save", (e, json) => {
  const seq = ++_storeSeqIssued;
  try {
    if (typeof json !== "string" || !json) throw new Error("leerer Stand");
    const f = _storeFile();
    _storeBackupOnce(f);
    fs.writeFileSync(f + ".tmp", json, "utf8");
    _storeCommit(f, f + ".tmp", seq);
    e.returnValue = true;
  } catch (err) {
    console.error("rasi-store:save:", err.message);
    e.returnValue = false;
  }
});

// Routine-Saves (Runden, Motorminuten, Einstellungen): blockieren weder
// Renderer noch die serielle Verarbeitung im Hauptprozess.
ipcMain.handle("rasi-store:saveAsync", async (_e, json) => {
  const seq = ++_storeSeqIssued;
  try {
    if (typeof json !== "string" || !json) throw new Error("leerer Stand");
    const f = _storeFile();
    _storeBackupOnce(f);
    const tmp = f + ".tmp" + seq;
    await fsp.writeFile(tmp, json, "utf8");
    _storeCommit(f, tmp, seq);
    return true;
  } catch (err) {
    console.error("rasi-store:saveAsync:", err.message);
    return false;
  }
});

ipcMain.on("rasi-store:clear", (e) => {
  // Laufende asynchrone Saves duerfen den geloeschten Stand nicht
  // zurueckschreiben.
  _storeSeqCommitted = ++_storeSeqIssued;
  const f = _storeFile();
  for (const suffix of ["", ".bak", ".tmp"]) {
    try { fs.unlinkSync(f + suffix); } catch (_) {}
  }
  e.returnValue = true;
});

// ---------- OSM tile cache (Phase 17) ----------
const TILE_FETCH_TIMEOUT_MS = 5000;
const TILE_RATE_LIMIT_MS = 500;
const TILE_429_PAUSE_MS = 30000;
// 429 sperrt den ganzen Kachel-Server, nicht nur die eine Kachel: bis
// hierhin geht keine Anfrage mehr an diesen Host (Renderer und Vorladen).
const _tilePausedUntil = new Map();
function _tilePauseLeft(host) {
  return Math.max(0, (_tilePausedUntil.get(host) || 0) - Date.now());
}

let _tileCancelFlag = false;
let _lastTileFetchAt = 0;

// Abstand zwischen zwei Downloads -- als Kette, damit er auch fuer
// gleichzeitig eintreffende Anfragen gilt. Ohne die Kette warteten alle
// parallelen Aufrufe dieselben 500 ms ab und feuerten dann gemeinsam.
let _tileGate = Promise.resolve();
function _tileRateSlot() {
  const slot = _tileGate.then(async function () {
    const wait = TILE_RATE_LIMIT_MS - (Date.now() - _lastTileFetchAt);
    if (wait > 0) await new Promise(function (r) { setTimeout(r, wait); });
    _lastTileFetchAt = Date.now();
  });
  _tileGate = slot;
  return slot;
}

function _tileDir(host, z, x) {
  return path.join(app.getPath("userData"), "tiles", RasiTiles.safeHostDir(host), String(z), String(x));
}
function _tilePath(host, z, x, y) {
  return path.join(_tileDir(host, z, x), String(y) + ".png");
}

function _userAgent() {
  // package.json version is best-effort; fallback constant if read fails
  let v = "0.0.0";
  try { v = require("./package.json").version || v; } catch (_) {}
  return "RasiCross-Telemetry/" + v + " (+https://github.com/Lutji06/RasiCross-Telemetrie)";
}

function _httpGet(url) {
  return new Promise(function (resolve) {
    let u;
    try { u = new URL(url); } catch (_) { return resolve({ ok: false, status: -4 }); }
    if (u.protocol !== "https:" && u.protocol !== "http:") return resolve({ ok: false, status: -4 });
    const lib = u.protocol === "https:" ? require("https") : require("http");
    // Die ganze URL uebergeben: frueher gingen nur hostname + path raus,
    // ein Port in der Vorlage ("server:8080") fiel dabei stumm weg.
    const req = lib.get(u, {
      headers: { "User-Agent": _userAgent(), "Accept": "image/png,image/*" },
      timeout: TILE_FETCH_TIMEOUT_MS,
    }, function (res) {
      if (res.statusCode === 429) {
        res.resume();
        return resolve({ ok: false, status: 429 });
      }
      if (res.statusCode !== 200) {
        res.resume();
        return resolve({ ok: false, status: res.statusCode });
      }
      const chunks = [];
      res.on("data", function (c) { chunks.push(c); });
      res.on("end", function () { resolve({ ok: true, buf: Buffer.concat(chunks) }); });
      res.on("error", function () { resolve({ ok: false, status: -1 }); });
    });
    req.on("timeout", function () { req.destroy(); resolve({ ok: false, status: -2 }); });
    req.on("error", function () { resolve({ ok: false, status: -3 }); });
  });
}

function _expandUrl(template, z, x, y) {
  return template.replace("{z}", z).replace("{x}", x).replace("{y}", y);
}

// Gemeinsamer Kern fuer rasi-tiles:fetch und rasi-tiles:cacheArea:
// Cache-Lookup, Rate-Limit-Gap, HTTP-GET, Best-Effort-Cache-Write.
// -> { ok:true, buf, fromCache } | { ok:false, status }
async function _fetchTileToCache(host, template, z, x, y) {
  const filePath = _tilePath(host, z, x, y);
  try {
    const buf = await fsp.readFile(filePath);
    return { ok: true, buf: buf, fromCache: true };
  } catch (_) { /* miss -> fetch */ }

  if (_tilePauseLeft(host) > 0) return { ok: false, status: 429 };
  await _tileRateSlot();
  // Waehrend des Wartens in der Schlange kann der Server gesperrt haben.
  if (_tilePauseLeft(host) > 0) return { ok: false, status: 429 };

  const res = await _httpGet(_expandUrl(template, z, x, y));
  if (!res.ok) {
    if (res.status === 429) _tilePausedUntil.set(host, Date.now() + TILE_429_PAUSE_MS);
    return { ok: false, status: res.status };
  }
  try {
    await fsp.mkdir(_tileDir(host, z, x), { recursive: true });
    await fsp.writeFile(filePath, res.buf);
  } catch (_) { /* disk error -> still return the data so render works */ }
  return { ok: true, buf: res.buf, fromCache: false };
}

// Tile-Liste fuer einen Zoom-Bereich — dieselbe Mathe wie der Renderer
// (RasiTiles.tilesForBbox, 1-Tile-Pad-Ring).
function _tilesForArea(bbox, zMin, zMax) {
  const out = [];
  for (let z = zMin; z <= zMax; z++) {
    const tiles = RasiTiles.tilesForBbox(bbox, z, 1);
    for (const t of tiles) out.push(t);
  }
  return out;
}

ipcMain.handle("rasi-tiles:fetch", async function (_e, args) {
  const host = String(args.host || "").trim();
  const z = args.z | 0, x = args.x | 0, y = args.y | 0;
  const template = String(args.urlTemplate || "");
  if (!host || !template) return { ok: false, error: "missing host or urlTemplate" };
  const r = await _fetchTileToCache(host, template, z, x, y);
  if (!r.ok) {
    if (r.status === 429) return { ok: false, retryAfterMs: _tilePauseLeft(host) || TILE_429_PAUSE_MS };
    return { ok: false, error: "http " + r.status };
  }
  return { ok: true, dataUrl: "data:image/png;base64," + r.buf.toString("base64"), fromCache: r.fromCache };
});

// Vorladen ganzer Gebiete: Die Tile Usage Policy des OSM-Servers verbietet
// Massen-Downloads. Eine Kartstrecke braucht bei Zoom 16-18 wenige Dutzend
// Kacheln -- darueber verweigert die App das Vorladen vom OSM-Server (andere
// Anbieter haben eigene Bedingungen; dort gilt die allgemeine Obergrenze).
const OSM_PREFETCH_MAX_TILES = 300;
const PREFETCH_MAX_TILES = 3000;
const PREFETCH_Z_MAX = 19;
function _isOsmHost(host) {
  const h = String(host || "").toLowerCase().split(":")[0];
  return h === "tile.openstreetmap.org" || h.endsWith(".tile.openstreetmap.org");
}

ipcMain.handle("rasi-tiles:cacheArea", async function (e, args) {
  _tileCancelFlag = false;
  const host = String(args.host || "");
  const template = String(args.urlTemplate || "");
  const zMin = Math.max(0, args.zMin | 0), zMax = Math.min(PREFETCH_Z_MAX, args.zMax | 0);
  const tilesToFetch = _tilesForArea(args.bbox || {}, zMin, zMax);
  let done = 0, errors = 0;
  const total = tilesToFetch.length;
  const limit = _isOsmHost(host) ? OSM_PREFETCH_MAX_TILES : PREFETCH_MAX_TILES;
  if (total > limit) {
    return { done: 0, total, errors: 0, cancelled: false, refused: true, limit };
  }
  for (const t of tilesToFetch) {
    if (_tileCancelFlag) break;
    let r = await _fetchTileToCache(host, template, t.z, t.x, t.y);
    if (!r.ok && r.status === 429) {
      // 429: bis zum Ende der Server-Sperre warten, dann genau ein Retry
      const pause = _tilePauseLeft(host) || TILE_429_PAUSE_MS;
      await new Promise(function (rr) { setTimeout(rr, pause); });
      r = await _fetchTileToCache(host, template, t.z, t.x, t.y);
    }
    if (r.ok) done++; else errors++;
    try { e.sender.send("rasi-tiles:progress", { done, total, errors }); } catch (_) {}
  }
  return { done, total, errors, cancelled: _tileCancelFlag };
});

ipcMain.handle("rasi-tiles:cancel", async function () {
  _tileCancelFlag = true;
  return { ok: true };
});

ipcMain.handle("rasi-tiles:areaStats", async function (_e, args) {
  const host = String(args.host || "");
  const tiles = _tilesForArea(args.bbox || {}, args.zMin | 0, args.zMax | 0);
  let cached = 0, missing = 0, bytes = 0;
  for (const t of tiles) {
    try {
      const st = await fsp.stat(_tilePath(host, t.z, t.x, t.y));
      cached++;
      bytes += st.size;
    } catch (_) {
      missing++;
    }
  }
  return { cached, missing, bytes, total: tiles.length };
});

ipcMain.handle("rasi-tiles:clearAll", async function () {
  const root = path.join(app.getPath("userData"), "tiles");
  let deleted = 0, bytes = 0;
  async function walk(dir) {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); }
    catch (_) { return; }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(p);
        try { await fs.promises.rmdir(p); } catch (_) {}
      } else {
        try {
          const st = await fs.promises.stat(p);
          bytes += st.size;
          await fs.promises.unlink(p);
          deleted++;
        } catch (_) {}
      }
    }
  }
  await walk(root);
  return { deleted, bytes };
});

// ──────────────────────────────────────────────────────────────
// Auto-Update (Phase 25): prueft beim Start GitHub-Releases, laedt im
// Hintergrund, installiert beim Beenden oder per Button (quitAndInstall).
// Guards: Dev-Modus (nicht gepackt) und Portable-EXE koennen sich nicht
// selbst updaten -- der manuelle Check meldet den Grund an den Renderer.
// ──────────────────────────────────────────────────────────────
function updateGuardReason() {
  if (!autoUpdater) return "unavailable";
  if (!app.isPackaged) return "dev";
  if (process.env.PORTABLE_EXECUTABLE_FILE) return "portable";
  // macOS installiert Updates nur fuer signierte Apps; der Mac-Build ist
  // unsigniert (package.json: mac.identity = null). Ohne diese Sperre
  // meldete die Update-Pruefung dort bei jedem Start einen Fehler.
  if (process.platform === "darwin") return "mac-unsigned";
  return null;
}

function sendUpdateStatus(s) {
  if (mainWindow && !mainWindow.isDestroyed())
    mainWindow.webContents.send("rasi-update:status", s);
}

function initAutoUpdate() {
  if (updateGuardReason()) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-available", (i) =>
    sendUpdateStatus({ state: "downloading", version: i && i.version }));
  autoUpdater.on("update-not-available", () =>
    sendUpdateStatus({ state: "uptodate", version: app.getVersion() }));
  autoUpdater.on("download-progress", (p) =>
    sendUpdateStatus({ state: "downloading", percent: Math.round(p.percent || 0) }));
  autoUpdater.on("update-downloaded", (i) =>
    sendUpdateStatus({ state: "ready", version: i && i.version }));
  autoUpdater.on("error", (e) =>
    sendUpdateStatus({ state: "error", message: String(e && e.message || e).slice(0, 200) }));
  setTimeout(() => { autoUpdater.checkForUpdates().catch(() => {}); }, 5000);
}

ipcMain.handle("rasi-update:check", async () => {
  const guard = updateGuardReason();
  if (guard) return { ok: false, reason: guard };
  try {
    await autoUpdater.checkForUpdates();
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: "error", message: String(e && e.message || e).slice(0, 200) };
  }
});

ipcMain.handle("rasi-update:install", async () => {
  if (updateGuardReason()) return { ok: false };
  // Installer wird VOR dem Quit gespawnt -- kompatibel mit dem
  // before-quit-Handler unten (saveData + app.exit).
  autoUpdater.quitAndInstall(false, true);
  return { ok: true };
});

ipcMain.handle("rasi-update:version", async () => ({
  version: app.getVersion(),
  guard: updateGuardReason(),
}));

// ============================================================
//  Display-Standby unterdruecken (Pit-Wall-Modus)
// ============================================================
let powerBlockerId = null;
ipcMain.handle("rasi-power:keepAwake", async (_e, on) => {
  if (on) {
    if (powerBlockerId == null || !powerSaveBlocker.isStarted(powerBlockerId)) {
      powerBlockerId = powerSaveBlocker.start("prevent_display_sleep");
    }
  } else if (powerBlockerId != null) {
    if (powerSaveBlocker.isStarted(powerBlockerId)) powerSaveBlocker.stop(powerBlockerId);
    powerBlockerId = null;
  }
  return powerBlockerId != null;
});

// Echte Links (z. B. die OSM-Lizenz in den Einstellungen) im Standard-
// Browser oeffnen statt stumm zu verwerfen -- aber nie in einem App-Fenster
// (dort haette die Seite die Preload-Bruecke). Nur http(s).
function _openExternal(url) {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || u.protocol === "http:") shell.openExternal(u.href);
  } catch (_) { /* unbrauchbare URL -> nichts tun */ }
  return { action: "deny" };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "RasiCross Telemetry",
    icon: path.join(__dirname, "icon.ico"),
    backgroundColor: "#08080a",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });
  mainWindow.setMenuBarVisibility(false);
  // Phase 48: Kart-Einstellungs-Fenster (window.open aus dem Renderer) --
  // echte BrowserWindows mit App-Optik, ohne Menueleiste.
  // Phase 59: width gilt hier VOR dem Features-String des Renderers und
  // muss den Viewport (abzueglich Rahmen + Scrollbar) ueber dem
  // 440-px-Stapel-Breakpoint halten -- 460 ergab ~427 und stapelte immer.
  // Nur das leere Fenster, das der Renderer selbst fuellt -- jede echte URL
  // wird abgelehnt.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => (url && url !== "about:blank") ? _openExternal(url) : ({
    action: "allow",
    overrideBrowserWindowOptions: {
      width: 520,
      height: 720,
      minWidth: 380,
      minHeight: 500,
      autoHideMenuBar: true,
      backgroundColor: "#08080a",
      icon: path.join(__dirname, "icon.ico"),
    },
  }));
  mainWindow.webContents.on("did-create-window", (win) => {
    win.setMenuBarVisibility(false);
  });
  // Das Hauptfenster bleibt auf der App-Seite (Neuladen ist erlaubt).
  mainWindow.webContents.on("will-navigate", (e, url) => {
    const cur = mainWindow.webContents.getURL();
    if (String(url).split("#")[0] !== String(cur).split("#")[0]) e.preventDefault();
  });
  // Phase 42: Dev laedt den Vite-Server (HMR), sonst den Vite-Build.
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, "dist", "index.html"));
  }
}

app.whenReady().then(() => {
  // Phase 68: Der Mitschnitt ist entfallen -- eine Sicherungsdatei aus der
  // Zeit davor einmalig wegraeumen. Kann weg, sobald kein Profil von vor
  // Phase 68 mehr im Umlauf ist.
  try { fs.unlinkSync(path.join(app.getPath("userData"), "crash-recording.ndjson")); } catch (e) {}
  createWindow();
  initAutoUpdate();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => { app.quit(); });

let isQuitting = false;
app.on("before-quit", async (event) => {
  if (isQuitting) return;
  isQuitting = true;
  event.preventDefault();
  try {
    // Renderer Zeit geben, saveData() durchlaufen zu lassen
    const saves = BrowserWindow.getAllWindows().map(w =>
      w.webContents
        .executeJavaScript('if(typeof saveData==="function") saveData();')
        .catch(() => {})
    );
    await Promise.all(saves);
    // Erst danach den seriellen Port sauber schliessen
    if (currentPort && currentPort.isOpen) {
      await new Promise(r => currentPort.close(() => r()));
    }
  } catch(e) { /* still proceed with quit */ }
  app.exit(0);
});
