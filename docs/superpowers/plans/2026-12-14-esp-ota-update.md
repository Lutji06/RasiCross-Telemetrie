# ESP-Update aus der App (OTA) — Implementierungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sender (per ESP-NOW über die Bridge) und Bridge (per USB) bekommen neue ESP-Software auf Knopfdruck aus der App, mit automatischem Rückfall, sodass nach einer einmaligen Kabel-Installation nie mehr per Kabel geflasht werden muss.

**Architecture:** Die Geräteseite steht seit Phase 72 (in diesen Branch gemergt): `esp_libs/ota.py` (`OtaReceiver`, Zustandsdatei, `confirm`) und der Bootlader `esp_libs/main_stub.py` (Umschalten/Rückfall, auf dem Gerät `main.py`), getestet in `test/test_ota.py` und `test/test_ota_boot.py`. Dieser Plan ergänzt den Probe-Wächter und den Update-Modus, bindet beides in Sender und Bridge ein, baut die Pakete mit `mpy-cross` und liefert sie als `extraResources` mit. In der App treibt ein reiner Übertragungsautomat (`src/ota-transfer.js`) samt reinen Regeln (`src/ota-rules.js`) die Oberfläche (`src/ota-ui.js`).

**Tech Stack:** MicroPython 1.28 (ESP32), CPython-Tests mit `test/mpstub.py` + `unittest`, Electron 45 (CommonJS-Hauptprozess, ES-Module im Renderer), `node:test`, `mpy-cross==1.28.0.post2`, `mpremote` (nur Erstinstallation).

**Spec:** `docs/superpowers/specs/2026-11-10-esp-ota-update-design.md` (Annahmen §6 freigegeben). Vorarbeit: `docs/superpowers/plans/2026-11-10-72-esp-ota-empfang-bootlader.md` (umgesetzt).

## Global Constraints

- Jede Zeile App → Gerät inkl. `target_mac` ist **≤ 250 Byte** kompaktes JSON (`JSON.stringify`); die Bridge reicht die **rohe** Zeile weiter.
- Stückgröße: **120 Rohbytes** (Base64 = 160 Zeichen).
- Zeiten: Probe bestätigen nach **20 s** (`TRIAL_CONFIRM_MS = 20000`), Sender startet eine unbestätigte Probe nach **60 s** neu (`TRIAL_MAX_MS = 60000`), Update-Modus endet nach **30 s** ohne gültige `ota_*`-Nachricht (`RX_TIMEOUT_MS = 30000`, existiert schon).
- Paket-ID = erste **16** Hex-Zeichen von SHA-256 über die Dateiliste; „Update verfügbar“ heißt ID ≠ ID, kein Größer/Kleiner-Vergleich.
- MicroPython-Passung: Gerät meldet `mpy` als `"<major>.<minor>"` (z. B. `"1.28"`), das Manifest trägt `micropython` im selben Format; nur Gleichheit gilt als passend.
- `mpy-cross` gepinnt auf **`1.28.0.post2`**.
- Bestehende Gerätedateien/-API aus Phase 72 werden nicht umbenannt: `MANIFEST = "ota_manifest.json"`, `STATE_FILE = "ota_state"`, `NEW_DIR = "ota_new"`, `OLD_DIR = "ota_old"`, `root` Default `""`, `OtaReceiver(root="")`, `handle(msg, now_ms) -> dict | None`, `tick(now_ms) -> bool`, `active`, `reboot_requested`, `read_manifest(root) -> {"id","lbl","files"}`, `read_state(root) -> str`, `confirm(root) -> bool`.
- Dateien sind CRLF; Firmware-Kommentare ASCII (ae/oe/ue). UI-Texte mit echten Umlauten, exakt wie in diesem Plan.
- Keine neuen Laufzeit-Abhängigkeiten (npm/pip). CSS nur über Tokens (`npm run lint:css`).
- Verifikation: `python -m unittest discover -s test -p "test_*.py"`, `npm test`, `npm run lint`, `python -m py_compile sender.py bridge.py esp_libs/*.py`.
- Commits: conventional, deutsch, Trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

### Protokoll (aus Phase 72, verbindlich für Firmware und App)

Kart-Nachrichten tragen `target_mac` (App → Bridge); Kart-Antworten kommen über die Bridge mit `from_mac`, Bridge-Antworten ohne `from_mac` mit `"dev":"bridge"` (Kart: `"dev":"kart"`; `dev` wird in diesem Plan ergänzt).

| type | Felder App → Gerät |
|---|---|
| `ota_info` | — |
| `ota_begin` | `id` (16 hex), `lbl`, `n` Dateianzahl, `sz` Gesamtbytes |
| `ota_file` | `i` (ab 0, aufsteigend), `name`, `sz`, `sha` (64 hex) |
| `ota_data` | `i`, `o` Offset, `d` Base64 |
| `ota_end` | — |
| `ota_abort` | — |

Antworten:
- `{"type":"ota_info","dev",…,"id","lbl","st","mpy":"1.28","free":int}`; `st` ∈ `ok`, `rx`, `ready`, `trial`, `rolledback`; bei `rx` zusätzlich `rid`, `i`, `o`.
- `{"type":"ota_ack","s":"begin"|"file"|"data"|"end"|"abort","i":int,"o":int}`. `i`/`o` = **nächste erwartete Datei/Offset**: Ist Datei `i` schon angekündigt, schickt die App Daten ab `o`. Ist `i` gleich der Anzahl angekündigter Dateien, kündigt sie Datei `i` an. Ist `i == n` und alles da, folgt `ota_end`.
- Fehler: zusätzlich `"e"` ∈ `state`, `name`, `size`, `space`, `gap`, `hash`, `io`. Bei `gap` geht es mit `i`/`o` weiter. Bei `state` auf `file`/`data` (Gerät hat die Sitzung verloren) sendet die App erneut `ota_begin` und folgt dann wieder `i`/`o`.
- `ota_begin` mit gleicher `id` wie die laufende Sitzung setzt fort; nach einem Geräteneustart beginnt die Übertragung von vorn (Ack `i:0,o:0`).

## Review Focus

1. **Alte Firmware auf einer Seite:** Bei alter Bridge ohne `ota` in `bridge_status` meldet die App „Erst die Bridge aktualisieren …“. Ein altes Kart antwortet nie, und die App zeigt „zu alt“, statt endlos zu warten. Getestet in Task 4 (`blockReason`/`deviceStatus`) und mit dem Automaten-Timeout.
2. **Kart startet mitten in der Übertragung neu:** Das Gerät antwortet auf `ota_data` mit `e:"state"`. Die App sendet `ota_begin` neu, bekommt `i:0,o:0` und überträgt von vorn, ohne kaputte Datei. Getestet in Task 4 („Geraet verliert Sitzung“).
3. **Zeilenlänge:** Die längste `ota_begin`/`ota_file`/`ota_data`-Zeile (Index 99, Offset 999999, Label 20 Zeichen, Name 28 Zeichen, MAC mit Doppelpunkten) bleibt ≤ 250 B. Getestet in Task 4.
4. **Update während der Bridge-Probe:** Die Bridge startet neu, und die App muss ihr eine USB-Zeile schicken, sonst bestätigt sie nie und rollt beim nächsten Einstecken zurück. Der Automat pollt deshalb im Neustart `ota_info`. Getestet in Task 2 (Bridge bestätigt nach USB-Zeile) und in Task 4 (Polling).
5. **Kart-Fenster wird während des Updates geschlossen oder Verbindung bricht ab:** Der Job läuft global weiter bzw. scheitert nach den Wiederholungen mit Klartext. Ein erneuter Klick setzt fort. Getestet in Task 4 (Timeout-Text) und manuell in Task 5.

---

### Task 1: Probe-Wächter, Update-Modus, Sender-Einbindung

**Files:**
- Modify: `esp_libs/ota.py` (ergänzen, nichts Bestehendes umbenennen), `sender.py` (Imports ~Z. 27–41, `main()`)
- Test: `test/test_ota.py` (neue Klassen), `test/test_firmware.py` (neue Klasse `SenderOta`)

**Interfaces:**
- Consumes: Phase-72-API (siehe Global Constraints).
- Produces:
  - `OtaReceiver.__init__(self, root="", dev="kart")`; `info()` enthält zusätzlich `"dev": self.dev`
  - `TRIAL_CONFIRM_MS = 20000`, `TRIAL_MAX_MS = 60000`
  - `class TrialGuard(root="", now_ms=0, confirm_ms=TRIAL_CONFIRM_MS, reset_ms=TRIAL_MAX_MS)` mit `tick(now_ms, ok: bool) -> "confirmed" | "reset" | None`. Inaktiv (immer `None`), wenn beim Erzeugen `read_state(root) != "trial"`. `ok` ist klebrig (einmal `True` genügt). `"confirmed"` ruft `confirm(root)` auf. `reset_ms=None` heißt: nie `"reset"`.
  - `run_update_mode(link, wdt, rx, ticks_ms, sleep_ms, reset) -> "idle" | "abort"`: Schleife füttert `wdt` (falls nicht `None`), `pkt = link.recv()`. Bei `kind` mit `ota_` → `link.send_json(rx.handle(data, now))`. Bei `rx.reboot_requested` → `sleep_ms(150)`, `reset()`. Bei `ota_abort` → `"abort"`. `rx.tick(now)` liefert `True` → `"idle"`. Sonst `sleep_ms(1)`.
  - Sender: beantwortet `ota_*` von der eigenen Bridge, pausiert die Telemetrie im Update-Modus, sendet `ota_info` einmal nach dem ersten bestätigten Telemetriepaket und erneut bei `"confirmed"`, startet bei `"reset"` neu.

- [ ] **Step 1: Tests schreiben.** In `test/test_ota.py` (Muster der bestehenden Klassen, Temp-`root`):
  - `test_info_traegt_dev`: `OtaReceiver(root, dev="bridge").info()["dev"] == "bridge"`; Default `"kart"`.
  - `test_trial_guard`: `write_state(root, "trial")`; `g = TrialGuard(root, now_ms=0)`; `g.tick(19999, True) is None`; `g.tick(20000, False) == "confirmed"` (klebrig); danach `read_state(root) == ""`. Zweiter Guard bei Trial: `tick(60000, False) == "reset"`. Mit `reset_ms=None` nie `"reset"`. Ohne Trial immer `None`.
  - `test_update_modus`: Fake-Link (`inbox`-Liste, `sent`-Liste), Fake-Uhr (`sleep_ms` erhöht sie), Fake-WDT mit `feeds`. Ohne Pakete → `"idle"` nach ≥ 30000 ms und `feeds > 0`. Mit `ota_abort` in der Inbox → `"abort"`. Mit vollständigem 1-Datei-Paket in der Inbox (`begin`, `file`, `data`…, `end`) wird `reset` genau einmal aufgerufen, und jede Antwort steht in `sent`.
  - In `test/test_firmware.py`, Klasse `SenderOta` (Muster `SenderLaeuft.test_hauptschleife_sendet_gueltige_frames`: Modellzeit, `Stop` nach N Schleifen, Bridge-Hello in die Inbox; `ota`-Root per Monkeypatch auf ein Temp-Verzeichnis, z. B. Default-Argument über ein Modul-Attribut `ota.ROOT = ""`, das `OtaReceiver`/`TrialGuard` als Default nutzen):
    - `test_meldet_version_nach_erstem_paket`: In `link._esp.sent` steht genau ein JSON mit `type == "ota_info"` und `dev == "kart"`.
    - `test_ota_begin_pausiert_telemetrie`: Nach Hello folgt `ota_begin` von der Bridge-MAC. Danach kommen 30 s Modellzeit lang keine neuen Binär-Frames, später wieder welche. In `sent` steht ein `ota_ack` mit `s == "begin"` ohne `e`.
    - `test_ota_von_fremder_mac_wird_ignoriert`: kein `ota_ack`, Telemetrie läuft weiter.
    - `test_probe_wird_bestaetigt`: Trial vor dem Start. Nach > 20 s mit bestätigten Sends ist `read_state == ""`, und ein zweites `ota_info` wurde gesendet.
    - `test_probe_ohne_funk_startet_neu`: Trial, `fail_next` groß → `SystemExit("machine.reset()")` nach 60 s.

- [ ] **Step 2: Fehlschlag prüfen** → `python -m unittest discover -s test -p "test_ota.py" -v` und `… -p "test_firmware.py" -v`: neue Tests FAIL.

- [ ] **Step 3: Implementieren.** `ota.py` bekommt `ROOT = ""` als Default-Quelle für die neuen Klassen und `dev` im Receiver. In `sender.py` `ota` per `try/except ImportError` (`_HAS_OTA`) importieren; ohne Modul läuft alles wie bisher. Pakete mit `kind.startswith("ota_")` werden **vor** `handle_control` behandelt: `link.send_json(rx.handle(data, now))`. Bei `rx.active` nach der Antwort `ota.run_update_mode(link, wdt, rx, utime.ticks_ms, utime.sleep_ms, reset)` aufrufen und danach `last_send = utime.ticks_ms()` setzen. Den `TrialGuard` nach jedem Sendeversuch mit `tx_ok` ticken lassen.

- [ ] **Step 4: Tests laufen lassen** → alle Python-Tests PASS; `py_compile`; `ruff check`.

- [ ] **Step 5: Commit** — `feat(ota): Probe-Waechter, Update-Modus und Sender-Anbindung`

### Task 2: Bridge — Weiterleiten, Eigen-Update, Status

**Files:**
- Modify: `bridge.py` (`_handle_usb` vor dem Forward-Block, Boot-`bridge_status`, `_send_status`, `run`)
- Test: `test/test_firmware.py` (neue Klasse `BridgeOta`, Helfer `_bridge()`)

**Interfaces:**
- Consumes: `OtaReceiver(root, dev="bridge")`, `TrialGuard`, `read_manifest`, `ota.ROOT` (Task 1).
- Produces: `bridge_status` (Boot und Heartbeat) mit `"ota": 1` und `"pkg": <read_manifest()["id"]>`; `ota_*`-USB-Zeilen **mit** `target_mac` gehen roh ans Kart (`_forward_to_kart(t, data, line)`), Zeilen **ohne** `target_mac` an die Bridge selbst (Antwort per `jprint`).

- [ ] **Step 1: Tests schreiben** (`BridgeOta`, `ota.ROOT` = Temp-Verzeichnis)
  - `test_status_traegt_ota_und_pkg`: Boot-Zeile und `request_status`-Antwort mit `ota == 1`, `pkg == ""`; mit `ota_manifest.json` `id "abcdef0123456789"` gilt `pkg == "abcdef0123456789"`.
  - `test_ota_mit_target_mac_geht_roh_ans_kart`: bekanntes Kart; `ota_data`-Zeile mit `target_mac` → `esp.sent[-1] == (KART, <rohe Zeile>)`, keine `ota_ack`-Zeile auf stdout.
  - `test_ota_ohne_target_mac_ist_eigen_update`: `{"type":"ota_info"}` → stdout-Zeile mit `type == "ota_info"`, `dev == "bridge"`, ohne `from_mac`.
  - `test_eigen_update_komplett_startet_neu`: vollständiges Paket über stdin → letzte JSON-Zeile `ota_ack` `s == "end"` ohne `e`, danach `SystemExit("machine.reset()")`.
  - `test_ota_ack_vom_kart_kommt_mit_from_mac_durch`: JSON `ota_ack` vom bekannten Kart → Dashboard-Zeile mit `from_mac`.
  - `test_probe_bestaetigt_nach_usb_zeile`: Trial. Eine USB-Zeile plus > 20 s Modellzeit in `run` (Stop-Muster) → `read_state == ""`, und eine `ota_info`-Zeile mit `st == "ok"` wurde ausgegeben.
  - `test_zu_lange_ota_zeile_wird_abgelehnt`: `ota_data` mit `target_mac` > 250 B → `bridge_error` `payload_too_long`.

- [ ] **Step 2: Fehlschlag prüfen** → `python -m unittest discover -s test -p "test_firmware.py" -v`

- [ ] **Step 3: Implementieren.** `ota` optional importieren. In `__init__` `self.ota = ota.OtaReceiver(dev="bridge")` und `self.trial = ota.TrialGuard(now_ms=utime.ticks_ms(), reset_ms=None)` anlegen. In `_handle_usb`: `isinstance(t, str) and t.startswith("ota_")` → mit `target_mac` weiterleiten. Sonst `r = self.ota.handle(data, utime.ticks_ms())`, dann `jprint(r)`, falls vorhanden, und bei `reboot_requested` `utime.sleep_ms(150)` und `machine.reset()`. Ohne Modul → `bridge_error` `ota_unavailable`. In `run`: `self.ota.tick(now)` und `self.trial.tick(now, self.last_usb_at is not None)`; bei `"confirmed"` → `jprint(self.ota.info())`.

- [ ] **Step 4: Tests laufen lassen** → PASS; `py_compile bridge.py`; `ruff check`.

- [ ] **Step 5: Commit** — `feat(ota): Bridge reicht Updates weiter und aktualisiert sich selbst`

### Task 3: Firmware-Paket bauen, ausliefern, Erstinstallation

**Files:**
- Create: `scripts/build_esp_fw.py`, `scripts/esp_install.py`
- Modify: `package.json` (Scripts + `build.extraResources`), `.gitignore` (`build/`), `.github/workflows/build.yml` (vor „Build“: `pip install mpy-cross==1.28.0.post2` und `python scripts/build_esp_fw.py`), `.github/workflows/check.yml` (Python-Job: `python -m unittest discover -s test -p "test_*.py"`), `main.js` (IPC), `preload.js` (`rasiFirmware`)
- Test: `test/test_build_fw.py`, `test/build-manifest.test.js`

**Interfaces:**
- Produces:
  - `build/esp-fw/<sender|bridge>/manifest.json` = `{"device","id","label","micropython":"1.28","files":[{"name","size","sha256"}],"total"}` plus die `.mpy`-Dateien; `build/esp-fw/main_stub.py` (Kopie des Bootladers für die Erstinstallation)
  - Python: `SENDER_SOURCES: dict[str,str]` (`app.mpy`←`sender.py`; `frame`, `calc`, `config_store`, `radio`, `imu_task`, `gps_task`, `mpu6050`, `micropyGPS`, `ota` je `<x>.mpy`←`esp_libs/<x>.py`), `BRIDGE_SOURCES` (`app.mpy`←`bridge.py`, `frame.mpy`, `ota.mpy`), `MICROPYTHON = "1.28"`, `build_package(device, sources, out_dir, label, compile_fn) -> dict`, `package_id(files: list[dict]) -> str` (SHA-256 über `name:size:sha256`-Zeilen in Listenreihenfolge, erste 16 Hex)
  - `esp_install.py`: `install_commands(device, port, fw_dir) -> list[list[str]]`; CLI `python scripts/esp_install.py <sender|bridge> <PORT>`
  - Preload: `window.rasiFirmware.manifest(device) -> Promise<object|null>`, `window.rasiFirmware.files(device) -> Promise<{[name]: Uint8Array}|null>`; IPC `rasi-fw:manifest`, `rasi-fw:files`; Ordner `app.isPackaged ? path.join(process.resourcesPath,'esp-fw') : path.join(__dirname,'build','esp-fw')`

- [ ] **Step 1: Tests schreiben.** `test/test_build_fw.py` mit einer Fake-`compile_fn`, die `b"M\x06\x03" + Quelle` schreibt:
  - `test_manifest_und_dateien`: Alle Namen aus `SENDER_SOURCES` sind vorhanden. `size`/`sha256` passen zu den Dateien, `total` ist die Summe, `micropython == "1.28"`, `id` hat 16 Hex-Zeichen.
  - `test_id_stabil_und_inhaltsabhaengig`: gleicher Inhalt ergibt gleiche `id`; ein Byte anders ergibt eine andere `id`; ein anderes Label ergibt dieselbe `id`.
  - `test_alle_namen_gueltig`: Jeder Name erfüllt `ota.valid_name`.
  - `test_quellen_existieren`: Jede Quelle beider Tabellen existiert.
  - `test_install_befehle`: `install_commands("sender", "COM3", d)` enthält ein `rm` jeder Legacy-`.py` (`frame.py`, `calc.py` …, nicht `app.py`, Fehler ignorierbar), ein `cp` jeder Paketdatei, `main_stub.py` → `:main.py`, `ota_manifest.json` mit `id`/`lbl`/`files` aus dem Manifest und am Ende `reset`.
  - `test/build-manifest.test.js`, neuer Test: `pkg.build.extraResources` enthält `{from:'build/esp-fw/', to:'esp-fw/'}`, und `scripts.build`, `build:win`, `build:mac`, `build-portable` beginnen mit `npm run build:fw && `.

- [ ] **Step 2: Fehlschlag prüfen** → `python -m unittest discover -s test -p "test_build_fw.py" -v`; `node --test test/build-manifest.test.js`

- [ ] **Step 3: Implementieren.** `main()` liest das Label aus `package.json`.`version`. `compile_fn` ruft `[sys.executable, "-m", "mpy_cross", "-o", out, src]` auf und bricht mit Klartext ab, wenn `python -m mpy_cross --version` nicht `v1.28` enthält. `out_dir` wird vorher geleert. `"build:fw": "python scripts/build_esp_fw.py"`. `main.js` prüft `device` gegen `['sender','bridge']` und liest nur gelistete Namen; fehlt das Paket, gibt `manifest` `null` zurück.

- [ ] **Step 4: Prüfen** → Tests PASS; `pip install mpy-cross==1.28.0.post2 && npm run build:fw` erzeugt beide Manifeste; `node --check main.js && node --check preload.js`; `npm run lint`.

- [ ] **Step 5: Commit** — `build(ota): ESP-Pakete bauen, mit der App ausliefern, Erstinstallation per Skript`

### Task 4: Übertragungsautomat und Regeln (rein, `node:test`)

**Files:**
- Create: `src/ota-transfer.js`, `src/ota-rules.js`
- Test: `test/ota-transfer.test.js`, `test/ota-rules.test.js`

**Interfaces:**
- Consumes: Manifest-Format (Task 3), Protokoll oben.
- Produces:
  - `ota-transfer.js`: `export const CHUNK = 120`; `export function b64(u8)`; `export const ERROR_TEXT`; `export function createTransfer(opts)` mit `opts = { manifest, files, mac /* null = Bridge */, send(obj), now(), ackTimeoutMs = 800, maxRetries = 12, pollMs = 3000, rebootTimeoutMs = 120000, onUpdate(t) }` → `{ start(), handle(d) -> boolean, tick(), abort(), phase, progress /* 0..1 */, result }`; `phase` ∈ `'begin'|'file'|'data'|'end'|'reboot'|'done'|'failed'|'aborted'`; `result` = `null | {ok:true} | {ok:false, code, text}`
  - `ota-rules.js`: `mpyCompatible(dev: string, pkg: string) -> boolean` (Gleichheit); `deviceStatus(info, manifest) -> {key, text}`; `blockReason(c) -> string|null` mit `c = { demo, connected, raceStatus, busy, isBridge, bridgeOta, online, info, manifest }`; `warnings({battWarn, speed}) -> string[]`

- [ ] **Step 1: Tests schreiben.** `ota-transfer.test.js` enthält ein simuliertes JS-Gerät `fakeDevice({ dropEvery, loseSessionAt, rollback })`, das das Protokoll oben befolgt (Acks mit nächster erwarteter `i`/`o`, `gap`, `state` nach Sitzungsverlust); Uhr und `tick` werden manuell gesteuert.
  - `vollstaendiges Update ohne Verlust`: Phasen laufen `begin→…→reboot`. Nach `ota_info {id, st:'ok'}` gilt `done`, `result.ok`, `progress === 1`, und die Dateien sind byte-gleich.
  - `jedes 3. Paket geht verloren`: endet `done`, Dateien byte-gleich.
  - `Geraet verliert Sitzung mitten drin`: Das Gerät antwortet ab einem Zeitpunkt auf `ota_data` mit `e:'state'`. Der Automat sendet `ota_begin` neu und endet `done` mit korrekten Dateien.
  - `keine Antwort`: Nach `maxRetries` Timeouts gilt `failed`, `code 'timeout'`, `text === ERROR_TEXT.timeout`.
  - `Geraetefehler`: `e:'hash'` auf `end` ergibt `code 'hash'`; `e:'space'` auf `begin` ergibt `code 'space'`.
  - `Rueckfall nach Neustart`: `ota_info {st:'rolledback'}` in `reboot` ergibt `code 'rolled_back'`; 120 s ohne passendes `ota_info` ergeben `code 'reboot_timeout'`; `st:'trial'`/`'ready'` heißt weiter warten.
  - `reboot pollt ota_info`: Alle 3000 ms wird `{type:'ota_info'}` gesendet, mit `target_mac` beim Kart, ohne bei der Bridge.
  - `abort`: Sendet `ota_abort`, danach `phase 'aborted'`, `code 'aborted'`.
  - `Zeilen bleiben unter 250 Byte`: `ota_begin`/`ota_file`/`ota_data` mit `i 99`, `o 999999`, Label 20 Zeichen, Name 28 Zeichen und `target_mac 'de:ad:be:ef:00:01'` ergeben `JSON.stringify(msg).length <= 250`.
  - `Nachrichten anderer Geraete`: Beim Kart-Update gibt `handle` für fremde `from_mac` oder `dev:'bridge'` `false` zurück.
  - `b64` entspricht `Buffer.from(u8).toString('base64')` für 0, 1, 2, 3 und 120 Bytes.
  - `ota-rules.test.js`: `mpyCompatible('1.28','1.28') === true`, `('1.27','1.28') === false`. `blockReason` liefert in der Priorität unten je Zeile einen Test plus `null`, wenn alles passt. `deviceStatus` liefert je `key` den Text. `warnings([0,0]) → []`, sonst die Texte.

- [ ] **Step 2: Fehlschlag prüfen** → `node --test test/ota-transfer.test.js test/ota-rules.test.js`

- [ ] **Step 3: Implementieren.** Nur `ota_ack` mit dem `s` des ausstehenden Schritts zählt. Bei `s:'data'` muss außerdem `(i,o)` sich gegenüber dem gesendeten Stück bewegt haben oder ein `e` tragen; ein veraltetes Ack wird ignoriert. Die nächste Aktion bestimmt immer das Ack (Regeln im Protokoll). Jeder Fortschritt setzt den Retry-Zähler zurück. `progress` = bestätigte Bytes / `manifest.total`. Texte exakt so:
  - `ERROR_TEXT`: `timeout` „Keine Antwort vom Gerät — Funk/USB prüfen und erneut „Aktualisieren“ drücken (setzt fort).“ · `space` „Zu wenig Speicher auf dem Gerät.“ · `hash` „Übertragung beschädigt — bitte erneut versuchen.“ · `rolled_back` „Neue Software ist nicht sauber gestartet — die alte Version läuft wieder.“ · `reboot_timeout` „Gerät meldet sich nach dem Neustart nicht — Strom und Funk prüfen.“ · `aborted` „Abgebrochen — die alte Software läuft weiter.“ · sonst „Gerät meldet Fehler: <code>“
  - `blockReason` (Priorität): `demo` „Im Demo-Modus nicht verfügbar“ · `!connected` „Bridge nicht verbunden“ · `!manifest` „Diese App-Version enthält kein Firmware-Paket“ · `raceStatus` `running`/`paused` „Während eines Rennens gesperrt“ · `busy` „Es läuft bereits ein Update“ · Kart und `!bridgeOta` „Erst die Bridge aktualisieren (einmalig per Kabel, siehe Anleitung)“ · Kart und `!online` „Kart nicht verbunden“ · `!info` „Software zu alt für Funk-Update — einmalig per Kabel installieren (siehe Anleitung)“ · `!mpyCompatible` „MicroPython auf dem Gerät passt nicht zum Paket — Grundfirmware per Kabel aktualisieren“
  - `deviceStatus`: `unknown` „Software-Stand unbekannt“ · `current` „Aktuell (<lbl>)“ · `update` „Update verfügbar: <info.lbl||'?'> → <manifest.label>“ · `trial` (auch `ready`) „Neue Version startet …“ · `rolledback` „Letztes Update zurückgerollt — läuft auf <info.lbl||'?'>“ · `mpy` wie oben
  - `warnings`: `battWarn >= 1` → „Akku auf Warnstufe — bricht die Spannung ein, bleibt die alte Software erhalten.“ · `speed > 0` → „Das Kart fährt gerade.“

- [ ] **Step 4: Tests laufen lassen** → PASS; `npm test`; `npm run lint`.

- [ ] **Step 5: Commit** — `feat(ota): Uebertragungsautomat und Sperrregeln`

### Task 5: Oberfläche — Kart-Fenster, Verbindungsseite, Nachrichtenfluss

**Files:**
- Create: `src/ota-ui.js`
- Modify: `src/telemetry.js` (`bridge_status`-Zweig und vor `config_ack`), `src/kart-settings-window.js` (`_markup` nach `kartEspPanel`, `_bindHandlers`, `_refreshWin`), `src/conn-ui.js` (`render`, `classifyKart`-Aufruf), `src/conn-health.js` (`classifyKart` um `updating`), `index.html` (unter `connBridgeMac`), `src/app-init.js` (`initOta()`), `src/styles/components.css`
- Test: `test/conn-health.test.js`, `e2e/karts.spec.js`

**Interfaces:**
- Consumes: Task 4 (`createTransfer`, `blockReason`, `deviceStatus`, `warnings`), Task 3 (`window.rasiFirmware`), `state`, `rcToast`, `rcConfirm` aus `rasicross.js`, `activeRace` aus `races.js`.
- Produces (`ota-ui.js`): `initOta()`, `handleOtaMessage(d) -> boolean`, `noteBridgeStatus(d)`, `isKartUpdating(mac) -> boolean`, `otaSectionMarkup() -> string`, `bindOtaSection(r)`, `refreshOtaSection(r)`, `renderBridgeOta()`. IDs im Kart-Fenster: `otaState`, `otaBtn`, `otaProg`, `otaCancel`, `otaHint`; auf der Verbindungsseite: `bridgeOtaState`, `bridgeOtaBtn`, `bridgeOtaProg`, `bridgeOtaCancel`, `bridgeOtaHint`.

- [ ] **Step 1: Tests schreiben**
  - `test/conn-health.test.js`: `classifyKart({now: 10000, lastPacketAt: 0, updating: true})` ergibt `{level: 'warn', hints: ['Software-Update läuft — das Kart sendet danach wieder.']}`.
  - `e2e/karts.spec.js`: Demo starten, Kart-Fenster öffnen → `#otaHint` enthält „Im Demo-Modus nicht verfügbar“, `#otaBtn` ist `disabled`.

- [ ] **Step 2: Fehlschlag prüfen** → `node --test test/conn-health.test.js`; `npx playwright test e2e/karts.spec.js` (nach `npx vite build`)

- [ ] **Step 3: Implementieren.**
  - `telemetry.js` ruft im `bridge_status`-Zweig `noteBridgeStatus(d)` auf. Vor `config_ack` steht `if (typeof d.type === 'string' && d.type.startsWith('ota_')) { handleOtaMessage(d); return; }`, damit OTA-Antworten nie als Telemetrie zählen.
  - `ota-ui.js` hält genau **einen** globalen Job; Schließen des Fensters bricht nichts ab. Gesendet wird direkt per `window.rasiSerial.writeLine(JSON.stringify(obj))` und **nicht** über `bridgeSend`, das sonst die `target_mac` des aktiven Karts an Bridge-Nachrichten hängt. Solange ein Job läuft, tickt ein `setInterval(…, 100)`.
  - Klick: zuerst `blockReason`. Gibt es `warnings`, folgt `rcConfirm` mit den Texten plus „Trotzdem aktualisieren?“. Dann `rasiFirmware.files(device)` und `createTransfer`. Ende: `rcToast(result.ok ? 'Software aktualisiert: ' + label : result.text, 6000)`.
  - `ota_info` je Kart (`from_mac`) und Bridge (`dev:'bridge'`) merken, `bridge_status.ota === 1` merken. Fehlt die Info, beim Öffnen des Kart-Fensters und beim ersten `bridge_status` mit `ota` je ein `ota_info` anfragen.
  - Button: „Aktualisieren“, bei `current` „Erneut aufspielen“. Während des Jobs ist er versteckt, und `otaCancel` „Abbrechen“ ist sichtbar. `otaProg` ist `<progress max="1">`.
  - `conn-ui.js` übergibt `updating: isKartUpdating(mac)` und ruft `renderBridgeOta()` auf; `index.html` bekommt die statische Bridge-Zeile.

- [ ] **Step 4: Prüfen** → `npm test`, `npm run lint`, `npm run lint:css`, `npm run test:e2e` grün.

- [ ] **Step 5: Commit** — `feat(ota): Update-Zeile im Kart-Fenster und auf der Verbindungsseite`

### Task 6: Anleitung und Hardware-Abnahme

**Files:**
- Modify: `esp_libs/README.md` (Installationsabschnitte 2–3), `README.md` (Abschnitt „ESP-Software aktualisieren“), `docs/superpowers/specs/2026-11-10-esp-ota-update-design.md` (Status → „umgesetzt“)
- Create: `docs/OTA-ABNAHME.md`

- [ ] **Step 1:** `esp_libs/README.md`: Einmalige Installation = `pip install mpy-cross==1.28.0.post2 mpremote`, `npm run build:fw`, `python scripts/esp_install.py bridge COM4`, `python scripts/esp_install.py sender COM3`; dazu der Satz „Danach kommen alle Updates aus der App; ein Kabel braucht es nur noch für eine neue MicroPython-Grundfirmware.“ Den Crash-Schleifen-Hinweis behalten.
- [ ] **Step 2:** `README.md`: 4 Sätze Ablauf (erst Bridge, dann Karts einzeln; Kart-Fenster → „Kart-Software“; im Rennen gesperrt; automatischer Rückfall).
- [ ] **Step 3:** `docs/OTA-ABNAHME.md`: Checkliste aus Spec §7 (guter/schlechter Funk, Stecker ziehen mitten im Update und im Neustart, kaputtes Paket → Rückfall, Bridge-Update, zweites Kart sendet ungestört, Heap nach Boot gegen Baseline `Heap frei nach Boot`), je Punkt Erwartung + Kästchen.
- [ ] **Step 4:** Alle genannten Befehle existieren; `npm test` und `python -m unittest discover -s test -p "test_*.py"` sind grün.
- [ ] **Step 5: Commit** — `docs(ota): einmalige Installation, Update-Ablauf, Hardware-Abnahme`
