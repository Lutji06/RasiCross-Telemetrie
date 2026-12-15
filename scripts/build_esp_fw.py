# ============================================================
#  RasiCross -- build_esp_fw.py
# ============================================================
#  Baut die OTA-Pakete fuer Kart-Sender und Bridge nach
#  build/esp-fw/<sender|bridge>/ : je .mpy-Datei (mpy-cross) plus
#  manifest.json. Die App liefert den Ordner mit aus (extraResources)
#  und schickt ihn per ota_* an die Geraete. Zusaetzlich liegt der
#  Bootlader als build/esp-fw/main_stub.py fuer die Erstinstallation
#  bereit (scripts/esp_install.py).
#
#    pip install mpy-cross==1.28.0.post2
#    python scripts/build_esp_fw.py
# ============================================================
import hashlib
import json
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "build", "esp-fw")
MICROPYTHON = "1.28"

_LIBS = ("frame", "calc", "config_store", "radio", "imu_task", "gps_task",
         "mpu6050", "micropyGPS", "ota")

# Paketname auf dem Geraet -> Quelle (relativ zum Projektstamm)
SENDER_SOURCES = {"app.mpy": "sender.py"}
for _n in _LIBS:
    SENDER_SOURCES[_n + ".mpy"] = "esp_libs/" + _n + ".py"

BRIDGE_SOURCES = {
    "app.mpy": "bridge.py",
    "frame.mpy": "esp_libs/frame.py",
    "ota.mpy": "esp_libs/ota.py",
}

DEVICES = {"sender": SENDER_SOURCES, "bridge": BRIDGE_SOURCES}


def package_id(files):
    """Erste 16 Hex von SHA-256 ueber 'name:size:sha256'-Zeilen (Listenreihenfolge)."""
    text = "".join("%s:%d:%s\n" % (f["name"], f["size"], f["sha256"]) for f in files)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def build_package(device, sources, out_dir, label, compile_fn):
    """Kompiliert alle Quellen nach out_dir und schreibt manifest.json."""
    if os.path.isdir(out_dir):
        shutil.rmtree(out_dir)
    os.makedirs(out_dir)
    files = []
    total = 0
    for name, src in sources.items():
        dst = os.path.join(out_dir, name)
        compile_fn(os.path.join(ROOT, src), dst)
        with open(dst, "rb") as f:
            data = f.read()
        files.append({"name": name, "size": len(data),
                      "sha256": hashlib.sha256(data).hexdigest()})
        total += len(data)
    manifest = {"device": device, "id": package_id(files), "label": label,
                "micropython": MICROPYTHON, "files": files, "total": total}
    with open(os.path.join(out_dir, "manifest.json"), "w", newline="\n") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    return manifest


def _mpy_cross_version():
    try:
        res = subprocess.run([sys.executable, "-m", "mpy_cross", "--version"],
                             capture_output=True, text=True)
    except OSError as e:
        return "", str(e)
    return (res.stdout + res.stderr).strip(), ""


def mpy_command(src, out):
    """mpy-cross-Aufruf. -s: nur der Dateiname kommt in die .mpy -- sonst
    steckt der absolute Pfad des Bau-Rechners (samt Benutzername) darin,
    die Paket-ID haengt vom Rechner ab und jedes Modul kostet RAM."""
    return [sys.executable, "-m", "mpy_cross", "-s", os.path.basename(src), "-o", out, src]


def mpy_compile(src, out):
    subprocess.run(mpy_command(src, out), check=True)


def main():
    ver, err = _mpy_cross_version()
    if "v" + MICROPYTHON not in ver:
        sys.exit("mpy-cross v%s fehlt oder passt nicht (gefunden: %r %s).\n"
                 "Installieren: pip install mpy-cross==1.28.0.post2"
                 % (MICROPYTHON, ver, err))
    with open(os.path.join(ROOT, "package.json"), encoding="utf-8") as f:
        label = json.load(f)["version"]
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    os.makedirs(OUT)
    for device, sources in DEVICES.items():
        man = build_package(device, sources, os.path.join(OUT, device), label, mpy_compile)
        print("%s: id %s, %d Dateien, %d Byte" % (device, man["id"], len(man["files"]), man["total"]))
    shutil.copyfile(os.path.join(ROOT, "esp_libs", "main_stub.py"),
                    os.path.join(OUT, "main_stub.py"))


if __name__ == "__main__":
    main()
