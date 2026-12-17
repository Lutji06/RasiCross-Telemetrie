# ESP32 MicroPython-Treiber

Diese Dateien gehören auf die ESP32-Module (nicht auf den PC).
Sie liefern die Schnittstellen für die Sensoren.

## Was du brauchst

Diese Quelldateien liegen in diesem Ordner bzw. im Projekt. Du kopierst sie **nicht von Hand**: `npm run build:fw` kompiliert sie zu einem Paket, `scripts/esp_install.py` spielt es auf den ESP (Abschnitt 3). Die Liste zeigt nur, was wohin gehört.

### Auf BEIDEN ESPs (Sender + Bridge)
- **`frame.py`** — Binär-Protokoll-Codec (Pflicht! Ohne sie startet die Bridge nicht und der Sender sendet keine Telemetrie)

### Nur auf dem Sender (Kart-ESP)
- **`mpu6050.py`** — MPU-6050 IMU (Beschleunigungssensor)
- **`micropyGPS.py`** — NMEA-Parser für das GPS-Modul
- **`calc.py`** — Batterie-/Wheel-Speed-Mathe (ohne sie: kein Akku-Monitoring, kein GPS-Ausfall-Fallback)
- **`config_store.py`** — Live-Config + log + NVS-Persistenz (Phase 45)
- **`radio.py`** — ESP-NOW-Link (Phase 45)
- **`imu_task.py`** — IMU-Task (MPU-6050, Phase 45)
- **`gps_task.py`** — GPS-Task (NMEA/UART, Phase 45)

## Installation

### 1. MicroPython Firmware aufspielen
Falls noch nicht vorhanden, lade die offizielle MicroPython-Firmware
für ESP32 herunter und flashe sie mit `esptool.py`:

```bash
# Firmware löschen
esptool.py --port COM3 erase_flash

# Firmware aufspielen (Pfad anpassen)
esptool.py --port COM3 --baud 460800 write_flash 0x1000 esp32-xxx.bin
```

Download: https://micropython.org/download/ESP32_GENERIC/

**Wichtig: genau MicroPython 1.28** — die Update-Pakete sind mit `mpy-cross` 1.28 gebaut und laufen nur auf dieser Grundfirmware. `scripts/esp_install.py` prüft die Version auf dem Gerät und bricht mit einem Hinweis ab, wenn sie nicht passt.

### 2. Programme bauen (`npm run build:fw`, kompiliert mit mpy-cross)

`sender.py` und `bridge.py` dürfen **nicht mehr als `.py` direkt aufs Gerät**.
Grund: MicroPython kompiliert `main.py` beim Boot auf dem Chip. Bei so
großen Dateien wächst der Python-Heap dabei in genau die DRAM-Region,
aus der der WiFi-Treiber seine Buffer braucht → der Sender crasht beim
Start mit `OSError: WiFi Out of Memory` und hängt in einer
Watchdog-Bootschleife. Vorkompiliertes Bytecode (`.mpy`) braucht beim
Laden nur einen Bruchteil des RAMs und umgeht das Problem komplett.

Das übernimmt jetzt der Build: `npm run build:fw` kompiliert alle Dateien
mit `mpy-cross` (genau Version 1.28, passend zur MicroPython-Grundfirmware)
und legt je Gerät ein Paket ab:

- `build/esp-fw/sender/` und `build/esp-fw/bridge/` (je `manifest.json` + `.mpy`-Dateien)
- `build/esp-fw/main_stub.py` (der Bootlader, wird als `main.py` installiert)

### 3. Einmalige Installation mit `esp_install.py`

Voraussetzung: Python mit `mpy-cross` (in genau dieser Version) und `mpremote`,
im Projekt-Wurzelverzeichnis ein `npm install`.

```bash
pip install mpy-cross==1.28.0.post2 mpremote
npm run build:fw
python scripts/esp_install.py bridge COM4
python scripts/esp_install.py sender COM3
```

Das Skript arbeitet per `mpremote`: Zuerst benennt es das laufende
`main.py` in `main_prev.py` um und startet den ESP neu — so läuft während der
Installation kein Programm und kein Watchdog. Eine `boot.py`, die selbst Code
startet, wird ebenso als `boot_prev.py` geparkt (sonst käme der Bootlader in
`main.py` nie zum Zug); die `boot.py` ab Werk enthält nur Kommentare und bleibt. Dann prüft es, ob auf dem Gerät
MicroPython 1.28 läuft, und bricht sonst ab. In einer einzigen Sitzung löscht
es alte `.py`-Dateien (eine `x.py` hätte beim Import Vorrang vor `x.mpy`, auch
`app.py`) sowie Reste früherer Updates (`ota_state`, `ota_new/`, `ota_old/`),
kopiert die Paketdateien und `ota_manifest.json` (die Paket-Kennung),
installiert den Bootlader `main_stub.py` als `main.py` und startet den ESP
neu. Jeder Fehler außer „Datei gibt es nicht“ bricht mit Meldung ab. Gibt es
das Paket noch nicht, bricht es mit dem Hinweis auf `npm run build:fw` ab.
Pro Kart-ESP den Aufruf mit dem jeweiligen COM-Port wiederholen.

Danach kommen alle Updates aus der App; ein Kabel braucht es nur noch für
eine neue MicroPython-Grundfirmware.

**Wenn der ESP in einer Crash-Schleife hängt** (Watchdog resettet alle
paar Sekunden, mpremote meldet `could not enter raw repl`): Reset-Taste
drücken und in den ersten ~2 s in einem seriellen Terminal mehrfach
Strg-C senden — das unterbricht `main.py`, bevor der Watchdog scharf
wird. Danach funktioniert mpremote wieder.

### 4. Thonny (GUI) — nur für lose Experimente

Nicht für ein Gerät im Einsatz. Ein Gerät, das per Thonny bespielt wurde,
lässt sich nicht aus der App aktualisieren. Dafür gilt:

- **Keine `.py`-Bibliotheken** aufs Gerät: Eine `x.py` hat beim Import Vorrang vor `x.mpy`, spätere Updates hätten keine Wirkung.
- **Kein `sender.py`/`bridge.py` als `.py`**: sonst die WiFi-OOM-Bootschleife (siehe Abschnitt 2).
- **Kein `main.py` ohne Stub und Manifest**: Ohne `main_stub.py` als `main.py` und `ota_manifest.json` klappt das Funk-Update nicht.

Für den Einsatz immer `python scripts/esp_install.py <sender|bridge> <PORT>` (Abschnitt 3).

## Update-Ablage auf dem Gerät (Phase 72)

Vorbereitung für das Update aus der App. `ota.py` nimmt ein Paket
stückweise entgegen und prüft es; `main.py` (aus `main_stub.py`) ist ab
jetzt der **Bootlader**, der umschaltet und bei Fehlschlag zurückrollt.
`main.py` wird nie per Update ersetzt.

| Pfad auf dem ESP | Inhalt |
|---|---|
| `ota_state` | Zustandswort (siehe unten); fehlt im Normalbetrieb |
| `ota_manifest.json` | installiertes Paket: ID, Etikett, Dateiliste |
| `ota_new/` | eingehende Dateien des neuen Pakets |
| `ota_old/` | verdrängte Dateien der vorigen Version, bis die neue bestätigt ist |

| Zustand | Bedeutung |
|---|---|
| `ready` | Paket vollständig und geprüft, wartet auf den Neustart |
| `swap` | Bootlader tauscht gerade die Dateien |
| `trial` | neue Version läuft auf Probe; bestätigt sie sich nicht, kommt beim nächsten Boot die alte zurück |
| `rollback`, `rollback2` | Rückfall läuft (Phase 1: Neues löschen, Phase 2: Altes zurückspielen) |
| `rolledback` | Rückfall abgeschlossen, alte Version läuft |

Jeder Schritt ist wiederholbar: Ein Stromausfall mitten im Umschalten
oder Rückfall wird beim nächsten Boot zu Ende geführt.

Funk und App nutzen `ota.py` für das Update aus der App; die
Abnahme am Gerät steht in [docs/OTA-ABNAHME.md](../docs/OTA-ABNAHME.md).

## PC-Treiber (Windows)

Auf dem PC selbst brauchst du den USB-zu-Seriell-Treiber:

- **CP210x** (Silicon Labs) — die meisten ESP32-Boards. Liegt im `drivers/`-Ordner des Projekts.
- **CH340** — manche günstige Boards. Download bei wch.cn falls nötig.

Nach Installation taucht der ESP32 als COM-Port im Geräte-Manager auf.
Im Dashboard → Verbindung → COM-Port wählen und verbinden.

## Lizenzen

- `mpu6050.py` — MIT, eigene minimale Implementierung der InvenSense-Spec
- `micropyGPS.py` — MIT, kompakter NMEA-Parser kompatibel zur inmcm/micropyGPS-API
