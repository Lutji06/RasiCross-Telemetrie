const { contextBridge, ipcRenderer } = require("electron");

let lineCb = null;
let closeCb = null;
let errorCb = null;
let tileProgressCb = null;
let updateStatusCb = null;

ipcRenderer.on("serial:line",  (_, line) => { if (lineCb)  try { lineCb(line);  } catch(e) { console.error(e); } });
ipcRenderer.on("serial:close", ()        => { if (closeCb) try { closeCb();      } catch(e) { console.error(e); } });
ipcRenderer.on("serial:error", (_, msg)  => { if (errorCb) try { errorCb(msg);   } catch(e) { console.error(e); } });
ipcRenderer.on("rasi-tiles:progress", (_, p) => { if (tileProgressCb) try { tileProgressCb(p); } catch(e) { console.error(e); } });
ipcRenderer.on("rasi-update:status", (_, s) => { if (updateStatusCb) try { updateStatusCb(s); } catch(e) { console.error(e); } });

contextBridge.exposeInMainWorld("rasiSerial", {
  list: () => ipcRenderer.invoke("serial:list"),
  open: (path, baud) => ipcRenderer.invoke("serial:open", path, baud),
  close: () => ipcRenderer.invoke("serial:close"),
  writeLine: (line) => ipcRenderer.invoke("serial:write", line),
  onLine:  (cb) => { lineCb  = typeof cb === "function" ? cb : null; },
  onClose: (cb) => { closeCb = typeof cb === "function" ? cb : null; },
  onError: (cb) => { errorCb = typeof cb === "function" ? cb : null; },
});

contextBridge.exposeInMainWorld("rasiKart", {
  saveKartModel:  (uint8) => ipcRenderer.invoke("rasi-kart:save", uint8),
  loadKartModel:  ()      => ipcRenderer.invoke("rasi-kart:load"),
  clearKartModel: ()      => ipcRenderer.invoke("rasi-kart:clear"),
});

contextBridge.exposeInMainWorld("rasiFirmware", {
  manifest: (device) => ipcRenderer.invoke("rasi-fw:manifest", device),
  files:    (device) => ipcRenderer.invoke("rasi-fw:files", device),
});

contextBridge.exposeInMainWorld("rasiUpdate", {
  check:    () => ipcRenderer.invoke("rasi-update:check"),
  install:  () => ipcRenderer.invoke("rasi-update:install"),
  version:  () => ipcRenderer.invoke("rasi-update:version"),
  // Ersetzt den Callback (wie onLine/onProgress) statt Listener zu stapeln
  onStatus: (cb) => { updateStatusCb = typeof cb === "function" ? cb : null; },
});

// Datenspeicher als Datei im Nutzerprofil. save ist synchron: gespeichert
// wird auch im beforeunload und beim Beenden -- ein asynchroner Aufruf
// kaeme dort nicht mehr sicher an. Routine-Saves nehmen saveAsync.
contextBridge.exposeInMainWorld("rasiStore", {
  load:  ()     => ipcRenderer.sendSync("rasi-store:load"),
  save:  (json) => ipcRenderer.sendSync("rasi-store:save", String(json)),
  saveAsync: (json) => ipcRenderer.invoke("rasi-store:saveAsync", String(json)),
  clear: ()     => ipcRenderer.sendSync("rasi-store:clear"),
});

contextBridge.exposeInMainWorld("rasiPower", {
  // Display-Standby unterdruecken solange die Pit Wall offen ist
  keepAwake: (on) => ipcRenderer.invoke("rasi-power:keepAwake", !!on),
});

contextBridge.exposeInMainWorld("rasiTiles", {
  fetchTile:  (args) => ipcRenderer.invoke("rasi-tiles:fetch", args),
  cacheArea:  (args) => ipcRenderer.invoke("rasi-tiles:cacheArea", args),
  cancel:     ()     => ipcRenderer.invoke("rasi-tiles:cancel"),
  areaStats:  (args) => ipcRenderer.invoke("rasi-tiles:areaStats", args),
  clearAll:   ()     => ipcRenderer.invoke("rasi-tiles:clearAll"),
  // Ersetzt den Callback (wie onLine/onClose) statt Listener zu stapeln
  onProgress: (cb) => { tileProgressCb = typeof cb === "function" ? cb : null; },
});
