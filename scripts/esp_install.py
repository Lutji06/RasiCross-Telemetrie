# ============================================================
#  RasiCross -- esp_install.py  (Erstinstallation per USB)
# ============================================================
#  Spielt das gebaute Paket (build/esp-fw/<device>) einmalig per
#  mpremote auf einen ESP: alte .py-Module weg, .mpy-Dateien,
#  Bootlader als main.py und die Paket-Kennung (ota_manifest.json).
#  Danach gehen Updates ueber die App.
#
#  Ablauf (drei mpremote-Aufrufe):
#   1. main.py -> main_prev.py umbenennen + Reset: das Geraet startet
#      OHNE Programm, also auch ohne den 8-s-Watchdog, der sonst
#      mitten in der Installation zuschlaegt.
#   2. MicroPython-Version pruefen: die .mpy-Dateien laufen nur auf
#      genau der Version aus dem Manifest.
#   3. EINE verkettete Sitzung: Altdateien loeschen (nur "gibt es
#      nicht" ist harmlos), Paket kopieren, Bootlader, Reset.
#
#    npm run build:fw
#    python scripts/esp_install.py <sender|bridge> <PORT>
# ============================================================
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import build_esp_fw as fw  # noqa: E402

MANIFEST = "ota_manifest.json"

# Startet eine alte boot.py selbst Code (etwa "import sender"), liefe das
# Programm samt Watchdog vor main.py los -- der Bootlader kaeme nie dran
# und kein Update wuerde je eingespielt. Solche boot.py mitparken; die
# boot.py ab Werk (nur Kommentare) bleibt.
PARK_MAIN = """import os
try:
    os.rename('main.py', 'main_prev.py')
except OSError:
    pass
try:
    with open('boot.py') as _f:
        _code = [l for l in _f.read().split('\\n')
                 if l.strip() and not l.strip().startswith('#')]
except OSError:
    _code = []
if _code:
    os.rename('boot.py', 'boot_prev.py')
    print('boot.py startete eigenen Code -> als boot_prev.py geparkt')
"""

VERSION = "import sys; print('%d.%d' % sys.implementation.version[:2])"

# Laeuft auf dem Geraet. Nur ENOENT (2, "gibt es nicht") wird geschluckt --
# jeder andere Fehler bricht exec und damit die ganze Sitzung ab.
_REMOVE = """import os
def _rm(p):
    try:
        os.remove(p)
    except OSError as e:
        if e.args[0] != 2:
            raise
def _rmtree(p):
    try:
        names = os.listdir(p)
    except OSError as e:
        if e.args[0] != 2:
            raise
        return
    for n in names:
        q = p + '/' + n
        if os.stat(q)[0] & 0x4000:
            _rmtree(q)
        else:
            os.remove(q)
    os.rmdir(p)
for _n in %r:
    _rm(_n)
for _d in ('ota_new', 'ota_old'):
    _rmtree(_d)
"""


def removal_snippet(names):
    """exec-Code: Altdateien loeschen, damit nichts die neuen .mpy verdeckt.
    x.py hat beim Import Vorrang vor x.mpy (auch app.py vor app.mpy);
    ota_state/ota_new/ota_old wuerden sonst den Bootlader umschalten lassen."""
    victims = []
    for name in names:
        if name.endswith(".mpy"):
            victims.append(name[:-4] + ".py")
    victims.append("ota_state")
    return _REMOVE % (victims,)


def install_commands(device, port, fw_dir):
    """mpremote-Aufrufe in Reihenfolge: [Programm parken + Reset,
    Versionsabfrage, eine verkettete Installationssitzung].
    fw_dir = Paketordner des Geraets.

    Schreibt dabei ota_manifest.json (id/lbl/files) neben das Paket.
    """
    with open(os.path.join(fw_dir, "manifest.json"), encoding="utf-8") as f:
        man = json.load(f)
    names = [f["name"] for f in man["files"]]
    dev_man = os.path.join(fw_dir, MANIFEST)
    with open(dev_man, "w", newline="\n") as f:
        json.dump({"id": man["id"], "lbl": man["label"], "files": names},
                  f, separators=(",", ":"))
    base = [sys.executable, "-m", "mpremote", "connect", port]
    park = base + ["exec", PARK_MAIN, "+", "reset"]
    version = base + ["exec", VERSION]
    session = base + ["exec", removal_snippet(names)]
    for name in names:
        session += ["+", "fs", "cp", os.path.join(fw_dir, name), ":" + name]
    session += ["+", "fs", "cp", dev_man, ":" + MANIFEST]
    stub = os.path.join(os.path.dirname(fw_dir), "main_stub.py")
    session += ["+", "fs", "cp", stub, ":main.py"]
    session += ["+", "reset"]
    return [park, version, session]


def required_micropython(fw_dir):
    with open(os.path.join(fw_dir, "manifest.json"), encoding="utf-8") as f:
        return json.load(f)["micropython"]


def version_problem(output, want):
    """None, wenn die gemeldete Version passt, sonst die Fehlermeldung."""
    lines = [ln.strip() for ln in (output or "").splitlines() if ln.strip()]
    got = lines[-1] if lines else "?"
    if got == want:
        return None
    return ("Auf dem Geraet laeuft MicroPython %s, das Paket braucht genau %s.\n"
            "Erst die Grundfirmware MicroPython %s per Kabel flashen (siehe "
            "esp_libs/README.md), dann dieses Skript erneut starten.\n"
            "Das bisherige Programm liegt auf dem Geraet als main_prev.py."
            % (got, want, want))


def _show(cmd):
    print(" ".join(c if "\n" not in c else "<exec>" for c in cmd))


def main(argv):
    if len(argv) != 3 or argv[1] not in fw.DEVICES:
        sys.exit("Aufruf: python scripts/esp_install.py <sender|bridge> <PORT>")
    device, port = argv[1], argv[2]
    fw_dir = os.path.join(fw.OUT, device)
    if not os.path.isfile(os.path.join(fw_dir, "manifest.json")):
        sys.exit("Kein Paket in %s -- erst 'npm run build:fw' ausfuehren." % fw_dir)
    if subprocess.run([sys.executable, "-m", "mpremote", "version"],
                      capture_output=True).returncode != 0:
        sys.exit("mpremote fehlt fuer %s -- installieren mit:\n"
                 "  \"%s\" -m pip install mpremote" % (sys.executable, sys.executable))
    park, version, session = install_commands(device, port, fw_dir)
    _show(park)
    if subprocess.run(park).returncode != 0:
        sys.exit("Fehlgeschlagen: Programm auf %s konnte nicht angehalten werden "
                 "(Port richtig? Thonny geschlossen?)." % port)
    time.sleep(2)                       # Geraet startet nach dem Reset neu
    _show(version)
    res = subprocess.run(version, capture_output=True, text=True)
    if res.returncode != 0:
        sys.exit("Fehlgeschlagen: MicroPython-Version nicht lesbar.\n" + res.stdout + res.stderr)
    problem = version_problem(res.stdout, required_micropython(fw_dir))
    if problem:
        sys.exit(problem)
    _show(session)
    if subprocess.run(session).returncode != 0:
        sys.exit("Fehlgeschlagen: Installation auf %s abgebrochen -- Ausgabe oben "
                 "pruefen und das Skript erneut starten." % port)
    print("Fertig: %s auf %s installiert." % (device, port))


if __name__ == "__main__":
    main(sys.argv)
