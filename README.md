<div align="center">

# 🏁 RasiCross-Telemetrie

### Live-Telemetrie für Kart- und Rasenmäher-Rennen

Ein ESP32 am Fahrzeug funkt Sensordaten kabellos in die Boxengasse, ein zweiter am USB-Port<br>
nimmt sie entgegen, und eine Desktop-App zeigt alles in Echtzeit — für **bis zu vier Fahrzeuge** gleichzeitig.

Geschwindigkeit · Drehzahl · GPS-Track · Beschleunigung · Rundenzeiten · Sektor-Splits

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Build](https://github.com/Lutji06/RasiCross-Telemetrie/actions/workflows/build.yml/badge.svg)](https://github.com/Lutji06/RasiCross-Telemetrie/actions/workflows/build.yml)
[![Tests](https://github.com/Lutji06/RasiCross-Telemetrie/actions/workflows/check.yml/badge.svg)](https://github.com/Lutji06/RasiCross-Telemetrie/actions/workflows/check.yml)
[![Release](https://img.shields.io/github/v/release/Lutji06/RasiCross-Telemetrie)](https://github.com/Lutji06/RasiCross-Telemetrie/releases)

<img src="docs/screenshot.png" alt="Live-Übersicht während eines Rennens mit drei Karts: Streckenkarte, Leaderboard und eine Karte je Kart" width="900">

</div>

---

## Wo willst du hin?

|  | Dein Ziel | Lies das |
| :---: | --- | --- |
| 🏎 | **Nur fahren** — du hast fertige Module bekommen | [Schnellstart](#schnellstart) |
| 🔧 | **Selbst bauen** — Hardware löten und flashen | [Hardware](#hardware) · [ESP32 flashen](#esp32-flashen) |
| 📊 | **Verstehen** — was die App alles kann | [Die App](#die-app) |
| 💻 | **Mitentwickeln** | [Entwicklung](#entwicklung) · [CONTRIBUTING.md](CONTRIBUTING.md) |
| 🚑 | **Etwas geht nicht** | [Fehlersuche](#fehlersuche) |

---

## Schnellstart

**Kein Hardware-Zugriff nötig:** Lade die App, starte sie und klicke auf den **Demo**-Knopf im Verbindungs-Tab. Drei simulierte Karts fahren ein Rennen — damit lässt sich alles außer der IMU-Einbaulage ausprobieren.

**Mit Hardware:**

1. Passende Datei von der [Releases-Seite](https://github.com/Lutji06/RasiCross-Telemetrie/releases/latest) laden:
   - **Windows:** `RasiCross-Telemetry-Setup.exe` (Installer) oder `…-Portable.exe`
   - **macOS Apple Silicon:** `RasiCross-Telemetry-arm64.zip` · **Intel:** `…-x64.zip`
2. Bridge-ESP per USB anstecken.
3. App starten → Tab **Verbindung** → COM-Port wählen → **USB verbinden**.
4. Kart-ESP einschalten. Sobald Pakete ankommen, erscheint das Kart in der Leiste. Weitere Karts melden sich genauso an — spätestens nach ~5 s, ohne Zutun.

> [!TIP]
> **Windows-SmartScreen** meldet beim ersten Start eine unbekannte App: „Weitere Informationen" → „Trotzdem ausführen". Danach nicht mehr.
>
> **macOS** meldet „Programm aus dem Internet": Rechtsklick auf die App → „Öffnen".
>
> **USB-Treiber:** Der Installer bringt ihn mit (einmalige Admin-Abfrage). Bei der portablen Variante liegt er in `drivers/`.

---

## Wie es zusammenhängt

```mermaid
flowchart LR
    S["Kart-Sender<br>ESP32<br>Hall · MPU-9250 · GPS"]
    B["Bridge<br>ESP32"]
    A["Desktop-App<br>Electron"]

    S -- "ESP-NOW · 2,4 GHz · Kanal 1<br>Binärframe · 12,5 Hz" --> B
    B -- "USB · JSON-Zeilen" --> A
    A -- "Steuerpakete" --> B
    B -. "Hello · Konfiguration" .-> S
```

Bis zu **vier Karts** funken gleichzeitig auf denselben Kanal; die Bridge unterscheidet sie an der MAC-Adresse und reicht sie mit `from_mac` an die App weiter.

| Teil | Datei | Rolle |
| --- | --- | --- |
| Kart-Sender | `sender.py` + `esp_libs/` | Sammelt Sensordaten mit 12,5 Hz, sendet per ESP-NOW |
| Bridge | `bridge.py` + `esp_libs/frame.py` | Empfängt von bis zu 4 Karts, gibt JSON-Zeilen auf USB |
| Oberfläche | `index.html`, `src/*.js` (43 ESM-Module) | Auswertung und Darstellung |
| Desktop-Hülle | `main.js`, `preload.js` | Electron-Fenster, serieller Port, Datei-Ablage |

Die Oberfläche wird mit **Vite** gebaut. Eine einzelne, direkt im Browser aufrufbare HTML-Datei gibt es nicht mehr — für den Browser-Betrieb siehe [Entwicklung](#entwicklung).

---

## Hardware

**Pro Knoten (Kart und Bridge):** ESP32-Devkit (z. B. ESP32-WROOM-32) mit MicroPython **1.29**, USB-Kabel.

**Zusätzlich am Kart:** Hall-Sensor (z. B. A3144) am Schwungrad (optional — Karts ohne Drehzahlsensor werden unterstützt), MPU-9250 (Beschleunigung + Gyro; ein MPU-6050 funktioniert genauso, nur die Temperaturkennlinie unterscheidet sich), GPS-Modul NEO-M8N. Die Firmware stellt es beim Start per UBX auf 5 Hz; andere NMEA-Module laufen mit ihrer Standardrate.

**Empfohlen:** Pufferakku am Kart gegen Spannungsspitzen, externe 2,4-GHz-Antennen für Reichweite.

Pinbelegung (Standard, im `Config`-Block änderbar):

| Funktion | GPIO | Bemerkung |
| --- | --- | --- |
| Hall-Sensor | 4 | Input mit internem Pull-Up, Falling-IRQ |
| GPS UART2 RX/TX | 17 / 16 | 9600 Baud, gekreuzt anschließen (GPS-TX → GPIO 17) |
| I²C SDA / SCL | 21 / 22 | MPU-9250 |
| Status-LED | 2 | onboard (Kart und Bridge) |

> [!WARNING]
> **Nicht** GPIO 34/35/36/39 für den Hall-Sensor verwenden. Diese Pins sind Input-only
> und haben **keine** internen Pull-Ups — der A3144 ist open-collector und braucht zwingend einen.

Vollständige Verkabelung mit Schaubild und Stromversorgung: **[docs/VERKABELUNG.md](docs/VERKABELUNG.md)**

---

## ESP32 flashen

> [!NOTE]
> Diesen Abschnitt brauchst du nur, wenn du die Module selbst aufbaust.

### 1. MicroPython

```bash
esptool.py --chip esp32 --port COM3 erase_flash
esptool.py --chip esp32 --port COM3 --baud 460800 write_flash -z 0x1000 esp32-XXXX.bin
```

Firmware: [micropython.org/download/ESP32_GENERIC](https://micropython.org/download/ESP32_GENERIC/) — **genau Version 1.29**. Die vorkompilierten Update-Pakete (`.mpy`) laufen nur auf der MicroPython-Version, für die sie gebaut sind; `scripts/esp_install.py` prüft die Version vor der Installation und bricht sonst ab.

### 2. Programm bauen und einmalig installieren — Pflicht

> [!CAUTION]
> **`sender.py` und `bridge.py` dürfen NICHT als `.py` nach `main.py` kopiert werden.**
>
> MicroPython übersetzt `main.py` beim Booten auf dem Chip. Bei Dateien dieser Größe wächst der Python-Heap dabei genau in die DRAM-Region, aus der der WiFi-Treiber seine Puffer nimmt — der ESP stirbt mit `OSError: WiFi Out of Memory` und hängt in einer Watchdog-Bootschleife. Vorkompilierter Bytecode braucht beim Laden einen Bruchteil des RAMs und umgeht das Problem.

Der Build kompiliert alles vor, das Installationsskript spielt es per `mpremote` auf (alle Befehle aus dem Projekt-Wurzelverzeichnis):

```bash
pip install mpy-cross==1.29.0.post2 mpremote
npm run build:fw
python scripts/esp_install.py bridge COM4
python scripts/esp_install.py sender COM3
```

Das ist pro ESP nur **einmal** nötig. Danach kommen alle Updates aus der App; ein Kabel braucht es nur noch für eine neue MicroPython-Grundfirmware. `frame.py` (Binärprotokoll) und alle Bibliotheken sind im Paket enthalten.

Details, die Rettung aus einer Crash-Schleife: **[esp_libs/README.md](esp_libs/README.md)**

### ESP-Software aktualisieren

Ab der Erstinstallation aktualisierst du die ESPs aus der App; das Update-Paket steckt in der App. Zuerst die Bridge (Verbindungsseite, Zeile der Bridge → „Aktualisieren“), denn eine alte Bridge kann Updates nicht weiterleiten; danach jedes Kart einzeln (Kart-Fenster → Abschnitt „Kart-Software“ → „Aktualisieren“). Im laufenden oder pausierten Rennen, bei Offline-Kart und im Demo-Modus ist der Knopf gesperrt; bei Akku-Warnstufe oder fahrendem Kart fragt die App vorher nach. Läuft die neue Version nach dem Neustart nicht sauber (20 s Funkverbindung bzw. USB-Zeile der Bridge), spielt der Bootlader beim nächsten Start automatisch die alte Version zurück. Abgebrochene Übertragungen setzen beim erneuten „Aktualisieren“ fort. Die Hardware-Checkliste steht in [docs/OTA-ABNAHME.md](docs/OTA-ABNAHME.md).

---

## Die App

Acht Tabs, links in der Seitenleiste:

| Tab | Inhalt |
| --- | --- |
| **Live** | Zum Blättern über die Chip-Leiste: Die **Übersicht** zeigt Streckenkarte, Leaderboard und eine Karte je Kart (Bild oben), danach folgt je Kart eine eigene Seite mit Speed, Drehzahl, Rundenzeit, Sektoren, G-Meter und Rundenliste. |
| **Detail** | Verlauf von Speed, Drehzahl und G-Kräften, Stints, letzte Runden und Diagnose — für das per Chip gewählte Kart. |
| **Rennen** | Rennen mit Zeit- oder Rundenziel anlegen, starten, pausieren, auswerten. |
| **Fahrer** | Fahrerverwaltung, Statistiken, Gesamtstrecke. |
| **Karts** | Eine Karte je Kart mit Live-Status und Lebensstatistik (km, Ø-Tempo, Top-Speed, Fahrzeit). |
| **Strecke** | Strecke einmessen, Sektoren setzen, Strecken speichern. |
| **Verbindung** | Verbinden, Demo-Modus, Ampel-Status je Kart; unter *Details* Port, Auto-Connect, RSSI-Verlauf und Paket-Log. |
| **Einstellungen** | Anzeige-Skalen, Drift- und Umkipp-Schwelle, 3D-Modell, Karten-Hintergrund, Daten & Backup. |

### Mehrere Karts

Bis zu **vier Karts** gleichzeitig. Solange ein Platz frei ist, ruft die Bridge alle 5 s per Broadcast nach neuen Karts — ein zweites oder getauschtes Kart erscheint also von selbst. Jedes Kart meldet sich mit eigener MAC an, bekommt Name und Farbe und wird in der Kart-Leiste geführt. Rundenzeiten, Sektoren, Stints, Motorstunden und Kalibrierung laufen pro Kart getrennt. Beim ersten Kontakt fragt die App, ob es ein RasiCross oder ein CrossKart ist und ob ein Drehzahlsensor verbaut ist.

Im Rennen bekommt jedes Kart eine **Live-Position**. Abstand zum Führenden und Intervall zum Vordermann misst die App als Streckenabstand in Metern; bei gleicher Rundenzahl entscheidet der Streckenfortschritt. Die schnellste Runde trägt ein ⚡FL-Badge, und ein Rundenrennen endet, sobald der Führende die Zielrunde erreicht. Ein Fahrerwechsel geht für alle Karts in einem Dialog.

Über das ⚙ auf einer Kart-Karte öffnet sich ein **eigenes Fenster** für dieses Kart — Name, Fahrzeug, Farbe, Kalibrierung, ESP-Konfiguration, Wartung und Ausstattung, praktisch auf einem zweiten Bildschirm in der Box.

> [!NOTE]
> Mit mehreren Karts gibt es in v2.0.0 noch bekannte Einschränkungen, unter anderem reicht die USB-Bandbreite der Bridge derzeit nur für zwei Karts, und die Umkipp-Warnung kommt verspätet. Die vollständige Liste steht in den [Release-Notes zu v2.0.0](https://github.com/Lutji06/RasiCross-Telemetrie/releases/tag/v2.0.0).

### Runden und Sektoren

Die Rundenerkennung läuft über einen GPS-Geofence — **keine Lichtschranke nötig**. Eine Runde ruhig fahren, das Dashboard erkennt Start/Ziel und legt Sektorgrenzen an. Sektor-Bestzeiten gelten je Rennen; neue Bestzeiten quittiert ein Ton.

### Fahrzeuglage

Aus Beschleunigung und Gierrate berechnet die App den Rollwinkel (Komplementärfilter). Bei einem **echten Überschlag** (Standard ab 75°) warnt sie akustisch und im Bild — normales Radheben in der Kurve löst bewusst nicht aus.

Die IMU muss nicht in Fahrtrichtung eingebaut sein: Im Kart-Fenster unter *Kalibrierung* lassen sich Nullpunkt, Achsentausch, einzelne Vorzeichen und die Einbaulage **kopfüber** einstellen.

### Daten sichern

Fahrer, Rennen mit allen Runden und Sektoren, Strecken und Karts speichert die App lokal. Unter *Einstellungen → Daten & Backup* lässt sich der Stand als Datei exportieren und wieder einlesen — Kalibrierung und Motorstunden derzeit nur für das gewählte Kart. Einen Mitschnitt jedes einzelnen Telemetriepakets samt Replay gibt es seit v2.0.0 nicht mehr.

### Karte, Charts, 3D

- **Streckenkarte** mit OpenStreetMap-Hintergrund. Beim Speichern einer Strecke lädt die App die Kacheln in den lokalen Cache — danach funktioniert die Karte **offline**, ideal für eine Boxengasse ohne Empfang. Vom OpenStreetMap-Server lädt sie dabei höchstens 300 Kacheln je Strecke (dessen Nutzungsbedingungen verbieten Massen-Downloads; eine Kartstrecke braucht weit weniger). Eigene Tile-URL möglich.
- **Ghost-Runde:** Die beste Runde läuft als blasse Linie mit Geisterpunkt live mit.
- **Live-Charts** im Detail-Tab: Speed + Drehzahl auf gemeinsamer Zeitachse, G-Kräfte in drei Spuren, Gierrate als Sparkline.
- **3D-Kart:** Umschalter am G-Meter zwischen 2D-Kreis und einem 3D-Modell in der Kart-Farbe, das sich live neigt. Daneben wählst du je Kart **RasiCross** (Renn-Rasentraktor) oder **CrossKart** (Rohrrahmen mit Käfig). Ein eigenes `.glb`/`.gltf`-Modell ersetzt beide. Ohne WebGL fällt die Ansicht still auf 2D zurück.
- **Batterie:** Bei konfiguriertem Monitoring Spannung, Ladestand und Warnton bei Unterspannung.

### Bedienung

Unten in der Seitenleiste: **◐** schaltet zwischen dunkel, hell und *outdoor* (hoher Kontrast bei Sonne), **🔊** schaltet die Töne, **⛶** öffnet die Pit-Wall im Vollbild. Theme und Töne werden gespeichert. Alle drei Themes sind auf lesbaren Kontrast geprüft. Die Oberfläche respektiert die Systemeinstellung „Bewegung reduzieren" — dann springen Übergänge sofort, statt zu federn.

---

## Erstes Rennen

1. Beide ESP32 mit Strom versorgen, Bridge per USB anstecken, verbinden.
2. Auf GPS-Fix warten — beim Kaltstart 30–90 s (die Kart-LED blinkt solange).
3. **Strecke einmessen:** Tab *Strecke* → „Track scannen" → eine ruhige Runde fahren → benennen und speichern.
4. **Rennen anlegen und starten** im Tab *Rennen*. Sektor-Splits, Rundenzeiten und Delta erscheinen automatisch.

---

## Konfiguration

Viele Werte lassen sich **live aus der App** ändern, ohne neu zu flashen; der Sender legt sie im NVS-Flash ab, sie überstehen also auch einen Watchdog-Reset. Die fest eingebauten Vorgaben stehen in der `Config`-Klasse — beim Sender in [`esp_libs/config_store.py`](esp_libs/config_store.py), bei der Bridge oben in `bridge.py`.

<details>
<summary><b>Sender-Parameter</b> — aufklappen</summary>

| Parameter | Bedeutung | Default |
| --- | --- | --- |
| `BRIDGE_MAC` | MAC der Bridge | wird automatisch gelernt |
| `ESPNOW_CHANNEL` | Funkkanal — bei Sender und Bridge gleich! | `1` |
| `PULSES_PER_REV` | Hall-Pulse je Umdrehung | `1` |
| `SEND_MS` | Sendeintervall | `80` (12,5 Hz) |
| `SEND_MS_DEGRADED` | bei schlechter Funkverbindung | `200` (5 Hz) |
| `WATCHDOG_MS` | Hardware-Watchdog (0 = aus) | `8000` |
| `GPS_TIMEOUT_MS` | so lange ohne NMEA-Daten → „lost" | `10000` |
| `WIFI_TX_POWER_DBM` | Sendeleistung | `20` (EU-Maximum) |
| `WHEEL_CIRC_M` | Radumfang in m (0 = nur GPS-Speed) | `0` |
| `GEAR_RATIO` | Wellenumdrehungen je Radumdrehung | `1.0` |
| `BATT_ADC_PIN` | ADC1-Pin fürs Batterie-Monitoring (`None` = aus; ohne verdrahteten Teiler sendet der Sender automatisch keine Akkuwerte) | `34` |
| `BATT_CELLS` | LiPo-Zellen in Serie | `1` |

</details>

Live änderbar: `send_ms`, `pulses_per_rev`, `wheel_circ_m`, `gear_ratio`, `batt_cells`, `batt_warn_v`, `batt_crit_v`, `batt_cal`, `rpm_ceiling`, `rpm_alpha`.

<details>
<summary><b>Bridge-Parameter</b> — aufklappen</summary>

| Parameter | Bedeutung | Default |
| --- | --- | --- |
| `ESPNOW_CHANNEL` | siehe oben | `1` |
| `HEARTBEAT_MS` | Status an die App alle … | `2000` |
| `HELLO_MS` | Hello-Takt: gerichtet an stumme Karts, dazu Pairing-Broadcast, solange ein Platz frei ist | `5000` |
| `HELLO_QUIET_MS` | gerichtetes Hello nur, wenn das Kart so lange schweigt | `5000` |
| `MAX_KARTS` | gleichzeitig verwaltete Karts | `4` |
| `COMPACT_LINES` | Funk-Frame als Hex an die App durchreichen (siehe Datenprotokoll) | `True` |
| `WATCHDOG_MS` | Hardware-Watchdog | `8000` |

</details>

### Status-LEDs

| | aus | blinkt | dauerhaft an |
| --- | --- | --- | --- |
| **Kart** | ESP-NOW sendet nicht | TX ok, GPS sucht | TX ok, GPS-Fix |
| **Bridge** | keine Pakete vom Kart | Pakete da, USB inaktiv | Pakete + USB verbunden |

---

## Datenprotokoll

Auf der Funkstrecke fahren die Pakete binär; zwischen Bridge und App sind es UTF-8-JSON-Zeilen (eine pro Paket).

Telemetrie reicht die Bridge kompakt durch — der 37-Byte-Funk-Frame als Hex, die App entpackt ihn (`src/frame.js`):

```json
{"f":"03d2049c0e…","m":"dead00000001","l":3,"b":49970,"r":-63}
```

`f` ist der Frame, `m` die Kart-MAC, `l` die Zahl verlorener Pakete, `b` der Zeitpunkt des Funkempfangs auf der Bridge-Uhr (ms; daraus rechnet die App die Zeitnahme), `r` der RSSI. Eine Zeile hat rund 140 Byte statt 440 — bei 115200 Baud passen so vier Karts durch die Leitung, ausgeschrieben waren es keine drei. Mit `COMPACT_LINES = False` in `bridge.py` schreibt die Bridge die Felder wieder aus (für eine App vor dieser Umstellung); die App liest beide Formen. Entpackt sieht ein Paket so aus:

**Telemetrie (Kart → Bridge → App)**

```json
{
  "speed": 42.3, "spd_src": "gps", "rpm": 4280,
  "gx": 0.12, "gy": -0.05, "gz": 0.98, "yaw": -12.4, "roll": 1.8,
  "mtemp": 29,
  "lat": 48.1234567, "lon": 11.7654321, "gps_fix": 1, "gps_health": "ok",
  "pulse_hz": 71.3, "send_ms": 80, "seq": 1234,
  "vbat": 12.42, "soc": 78, "batt_warn": 0
}
```

- `spd_src` ist `"gps"` oder `"wheel"` (Fallback bei GPS-Verlust, wenn `wheel_circ_m > 0`).
- `gx`/`gy`/`gz` sind Beschleunigungen in g, `yaw` die Gierrate und `roll` die Rollrate in °/s, `mtemp` die Chiptemperatur der IMU.
- `vbat`/`soc`/`batt_warn` nur bei aktivem Batterie-Monitoring; `batt_warn` ist `0` (ok), `1` (niedrig) oder `2` (kritisch).
- Die Bridge ergänzt `rssi`, `rx_count`, `lost`, `bridge_ms` und `from_mac` — über `from_mac` ordnet die App das Paket dem richtigen Kart zu.

**Bridge-Status** (alle 2 s) meldet `bridge` (`ready`/`alive`), `mac`, `channel`, `rx_count`, `lost`, `last_seq`, `kart_mac`, `rate_hz`, `usb_errors` und unter `karts` eine Liste aller bekannten Karts.

**Steuerpakete (App → Bridge → Kart)**

| `type` | Wirkung |
| --- | --- |
| `config` | Live-Parameter setzen (siehe oben) |
| `config_get` | aktuelle Sender-Konfiguration abfragen |
| `imu_calibrate` | Gx/Gy-Nullpunkt messen und reboot-fest im NVS ablegen |
| `request_status` | Bridge-Status sofort anfordern |
| `set_kart_mac` / `forget_kart_mac` | Kart fest zuordnen bzw. vergessen |
| `reset_karts` | Kart-Liste der Bridge leeren |

---

## Fehlersuche

| Symptom | Ursache / Maßnahme |
| --- | --- |
| **ESP startet alle paar Sekunden neu, `WiFi Out of Memory`** | `sender.py`/`bridge.py` wurde direkt als `main.py` kopiert. Mit `mpy-cross` vorkompilieren — siehe [ESP32 flashen](#esp32-flashen). Zum Retten: Reset drücken und in den ersten ~2 s mehrfach Strg-C im seriellen Terminal senden. |
| `RX-Count` bleibt 0 | Unterschiedlicher `ESPNOW_CHANNEL`? Antennen prüfen. |
| `lost` steigt schnell | Funkstörung, Reichweite überschritten, Antennenausrichtung. |
| Kart-LED blinkt nie | `LED_PIN` in der Config prüfen. |
| GPS-Blinken hört nie auf | Freie Sicht zum Himmel? GPS-Pins richtig (RX/TX gekreuzt)? |
| GPS-Warnung in der App, `gps_health: "lost"` | Das GPS-Modul liefert seit über 10 s keine Daten mehr (nach 3 s Stille gilt schon kein Fix mehr) — Stecker, RX/TX-Verkabelung und Versorgung prüfen. |
| Drehzahl bleibt 0 | Hall-Sensor verdrahtet? Magnetabstand? `PULSES_PER_REV`? Pull-Up am Pin? |
| Dauerhaft „umgekippt" trotz ebenem Stand | IMU kopfüber oder verdreht eingebaut — im Kart-Fenster unter *Kalibrierung* die Einbaulage setzen. |
| `bridge_error: invalid_json` | Korrupte Pakete, meist Funk- oder Spannungsproblem. |
| Sender startet alle 8 s neu | Watchdog — zum Debuggen `WATCHDOG_MS = 0`. |

Ausführlichere Logs schalten die `Config.DEBUG`-Schalter beider Skripte frei.

---

## Entwicklung

**Voraussetzung:** [Node.js](https://nodejs.org/) ≥ 18 LTS.

```bash
git clone https://github.com/Lutji06/RasiCross-Telemetrie.git
cd RasiCross-Telemetrie
npm install

npm start          # Vite bauen + Electron starten
npm run dev        # Vite-Dev-Server im Browser (Chromium — Web Serial)
npm run build:win  # Windows-Installer + portable
npm run build:mac  # macOS für arm64 und x64
```

Im Browser läuft die Verbindung über **Web Serial**, das gibt es nur in Chromium-basierten Browsern (Chrome, Edge, Brave). Karten-Cache und Datei-Ablage sind der Desktop-App vorbehalten.

Unter Windows nimmt dir [`BUILD_EXE.ps1`](BUILD_EXE.ps1) die Arbeit ab: prüft Node.js, lädt fehlende USB-Treiber, ruft den Build auf.

### Aufbau

Die Oberfläche besteht aus 43 ESM-Modulen unter `src/`. Die reine Logik ist konsequent von der DOM-Verdrahtung getrennt und liegt in abhängigkeitsfreien Modulen — `geo.js` (Runden- und Sektormathematik), `lap-engine.js` (Runden pro Kart), `attitude.js` (Rollwinkel, Überschlag), `live-view.js` (Seiten des Live-Tabs), `conn-health.js` (Verbindungsampel, Reconnect), `esp-payload.js` (Config-Downlink im 250-Byte-Budget), `spring.js` (Federn der Oberfläche), `smoothing.js`, `kart-stats.js`. Genau diese Module sind unit-getestet.

### Prüfen vor dem Commit

```bash
npm test                                             # Unit-Tests (node:test, 17 Dateien)
npm run lint                                         # ESLint
npm run lint:css                                     # CSS-Token-Gate
python -m unittest discover -s test -p "test_*.py"   # calc + frame + Modulstruktur
ruff check                                           # Python-Lint
npm run test:e2e                                     # Playwright gegen die echte Electron-App
```

Über 300 Unit-Tests (JavaScript und Python) laufen zusammen mit ESLint, Ruff und einem Playwright-Durchlauf bei jedem Push und Pull-Request — siehe [`check.yml`](.github/workflows/check.yml).

Zum Test gehört ein **visuelles Netz**: Playwright vergleicht Screenshots der echten App gegen eingefrorene Linux-Baselines. Es läuft nur in der CI, weil Schriftrendering je Plattform verschieden ist; lokal gibt `RASI_SCREENS=1` den Lauf frei und erzeugt eigene Windows-Baselines.

### Release

Die installierte App prüft beim Start die GitHub-Releases und aktualisiert sich selbst. Dafür muss ein Release **mit `latest.yml`** (Windows) und **`latest-mac.yml`** (macOS) veröffentlicht werden. Die Version in `package.json` folgt den Release-Tags; die internen `9.6`-Formatversionen der Daten bleiben davon unberührt.

```bash
npm version 2.0.1 --no-git-tag-version      # package.json + package-lock.json
git commit -am "chore(release): v2.0.1" && git push
git tag v2.0.1 && git push origin v2.0.1
```

Der Tag-Push startet [`build.yml`](.github/workflows/build.yml): Windows und macOS werden parallel gebaut und als Release veröffentlicht.

> [!IMPORTANT]
> Danach die Dateien am Release prüfen. Veröffentlicht der schnellere Job das Release, bevor der andere fertig ist, überspringt dessen electron-builder den Upload — dann fehlt meist `latest-mac.yml` samt Blockmaps, und Macs finden das Update nicht. Die Datei lässt sich aus den Zips am Release nachbauen und mit `gh release upload` nachreichen.

Nur für Windows geht es auch lokal: `$env:GH_TOKEN = "<Token mit repo-Scope>"`, dann `npx electron-builder --win --x64 --publish always`.

Portable EXE und Dev-Modus aktualisieren sich nicht selbst.

Kostenloses Windows-Code-Signing über SignPath: [docs/CODE_SIGNING.md](docs/CODE_SIGNING.md).

### Mitmachen

Pull-Requests sind willkommen — Vorgehen und Code-Stil stehen in **[CONTRIBUTING.md](CONTRIBUTING.md)**.

---

## Lizenz

[MIT](LICENSE) — Nutzung, Änderung und Weitergabe frei, ohne Gewährleistung.

Fremdbestandteile mit eigener Lizenz:

- `drivers/CP210xVCPInstaller_x64.exe` — Silicon Labs (proprietär, frei verteilbar)
- `esp_libs/mpu6050.py` — MIT
- `esp_libs/micropyGPS.py` — MIT (kompakter NMEA-Parser, API-kompatibel zu inmcm/micropyGPS)
- Kartendaten © [OpenStreetMap-Mitwirkende](https://www.openstreetmap.org/copyright); bei eigener Tile-URL gelten die Bedingungen des jeweiligen Anbieters.

---

<div align="center">

**[Releases](https://github.com/Lutji06/RasiCross-Telemetrie/releases)** · **[Verkabelung](docs/VERKABELUNG.md)** · **[Mitmachen](CONTRIBUTING.md)** · **[Issues](https://github.com/Lutji06/RasiCross-Telemetrie/issues)**

<sub>Gebaut für echte Rennen auf echtem Rasen. 🏁</sub>

</div>
