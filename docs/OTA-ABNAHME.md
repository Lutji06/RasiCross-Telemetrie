# Hardware-Abnahme: ESP-Update aus der App

Checkliste für den ersten Test am echten Aufbau (Bridge am PC, mindestens
ein Kart, ideal zwei). Vorher: beide ESPs einmalig installiert
(`esp_libs/README.md`, Abschnitt 3) und `npm run build:fw` gelaufen. Zum
Testen eine zweite Paketversion bauen (z. B. kleine Änderung in `sender.py`,
dann `npm run build:fw` und die App neu starten). Eine serielle Konsole
(`mpremote connect COM3`) am Kart hilft für die Log-Zeilen.

Bedienung: Kart-Fenster → „Kart-Software“ → „Aktualisieren“; Bridge:
Verbindungsseite → Zeile der Bridge.

## Baseline vorab

- [ ] Auf dem frisch installierten Sender die Log-Zeile `Heap frei nach Boot: <n> Bytes` notieren (Reset, Konsole). Baseline: ________ Bytes

## Ablauf und Sperren

- [ ] **Erstinstallation auf einem laufenden Gerät (Watchdog aktiv):** `python scripts/esp_install.py sender <PORT>` auf ein Kart, auf dem die alte Software läuft. Erwartung: Skript läuft ohne Abbruch durch, App zeigt danach „Aktuell“.
- [ ] **Bridge zuerst:** Bridge-Update starten. Erwartung: Fortschritt, Neustart, danach meldet die Bridge die neue Version; Kart-Daten kommen wieder an. (Kart-Update vorher ist nicht möglich bei zu alter Bridge.)
- [ ] **Guter Funk:** Kart nah an der Bridge, „Aktualisieren“. Erwartung: Kart zeigt „wird aktualisiert“, Übertragung läuft durch, Neustart, nach etwa 20 s ist die neue Version bestätigt, Kart sendet wieder normal.
- [ ] **Schlechter Funk:** Kart weit weg oder abgeschirmt. Erwartung: Übertragung wird langsamer, verlorene Stücke werden nachgeholt, am Ende erfolgreich oder sauberer Abbruch; erneutes „Aktualisieren“ setzt fort.
- [ ] **Sperren:** Knopf gesperrt im laufenden und pausierten Rennen, bei Offline-Kart, im Demo-Modus, während ein anderes Update läuft. Bei Akku-Warnstufe oder fahrendem Kart kommt eine Rückfrage.

## Unterbrechungen

- [ ] **Stecker mitten im Update ziehen** (Kart-Strom weg während der Übertragung). Erwartung: Kart startet mit der alten Version, App zeigt Fehler/Abbruch; erneutes „Aktualisieren“ klappt. Da das Kart dabei neu gestartet ist, beginnt die Übertragung von vorn; bei einer bloßen Funk- oder USB-Unterbrechung ohne Geräteneustart würde sie dagegen an der alten Stelle fortgesetzt.
- [ ] **Stecker im Neustart ziehen** (nach der Übertragung, während umgeschaltet wird). Erwartung: Beim nächsten Einschalten wird das Umschalten zu Ende geführt; das Kart läuft danach mit der neuen oder (unbestätigt) wieder der alten Version, nie mit einem halben Stand.
- [ ] **Stecker ziehen ca. 20 s nach dem Update** (während der Bestätigung der neuen Version). Erwartung: Gerät startet mit der neuen ODER der alten Version, nie ohne Programm.
- [ ] **Kaputtes Paket:** absichtlich eine Version mit Fehler bauen (z. B. `raise Exception()` am Anfang von `sender.py`, dann `npm run build:fw`). Update starten. Erwartung: Neue Version bestätigt sich nicht, spätestens nach 60 s ohne Bestätigung startet das Kart neu und der Bootlader rollt automatisch auf die alte Version zurück; Kart sendet wieder, App zeigt die alte Version.
- [ ] **Bridge ohne Bestätigung:** kaputte Bridge-Version. Erwartung: Ohne USB-Zeile in der Probezeit Rückfall beim nächsten Start.

## Zwei Karts und Speicher

- [ ] **Zweites Kart ungestört:** Kart A wird aktualisiert, Kart B fährt/sendet. Erwartung: Kart B liefert weiter Daten ohne auffällige Lücken.
- [ ] **Heap nach Boot:** nach dem Update erneut `Heap frei nach Boot` lesen. Erwartung: nicht auffällig unter der Baseline oben (grobe Richtgröße: höchstens einige Prozent weniger).
- [ ] **Version in der App:** Kart-Fenster zeigt nach dem Update die neue Version, es gibt kein weiteres Update mehr.

## Ergebnis

Datum: ________  Getestet von: ________  Auffälligkeiten: ______________________
