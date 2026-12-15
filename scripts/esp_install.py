# ============================================================
#  RasiCross -- esp_install.py  (Erstinstallation per USB)
# ============================================================
#  Spielt das gebaute Paket (build/esp-fw/<device>) einmalig per
#  mpremote auf einen ESP: alte .py-Module weg, .mpy-Dateien,
#  Bootlader als main.py und die Paket-Kennung (ota_manifest.json).
#  Danach gehen Updates ueber die App.
#
#    npm run build:fw
#    python scripts/esp_install.py <sender|bridge> <PORT>
# ============================================================
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import build_esp_fw as fw  # noqa: E402

MANIFEST = "ota_manifest.json"


def install_commands(device, port, fw_dir):
    """mpremote-Aufrufe in Reihenfolge. fw_dir = Paketordner des Geraets.

    Schreibt dabei ota_manifest.json (id/lbl/files) neben das Paket.
    """
    with open(os.path.join(fw_dir, "manifest.json"), encoding="utf-8") as f:
        man = json.load(f)
    names = [f["name"] for f in man["files"]]
    dev_man = os.path.join(fw_dir, MANIFEST)
    with open(dev_man, "w", newline="\n") as f:
        json.dump({"id": man["id"], "lbl": man["label"], "files": names},
                  f, separators=(",", ":"))
    base = ["mpremote", "connect", port]
    cmds = []
    # x.py hat beim Import Vorrang vor x.mpy -> alte Quelldateien weg (app.py nie)
    for name in names:
        if name.endswith(".mpy") and name != "app.mpy":
            cmds.append(base + ["fs", "rm", ":" + name[:-4] + ".py"])
    for name in names:
        cmds.append(base + ["fs", "cp", os.path.join(fw_dir, name), ":" + name])
    stub = os.path.join(os.path.dirname(fw_dir), "main_stub.py")
    cmds.append(base + ["fs", "cp", stub, ":main.py"])
    cmds.append(base + ["fs", "cp", dev_man, ":" + MANIFEST])
    cmds.append(base + ["reset"])
    return cmds


def main(argv):
    if len(argv) != 3 or argv[1] not in fw.DEVICES:
        sys.exit("Aufruf: python scripts/esp_install.py <sender|bridge> <PORT>")
    device, port = argv[1], argv[2]
    fw_dir = os.path.join(fw.OUT, device)
    if not os.path.isfile(os.path.join(fw_dir, "manifest.json")):
        sys.exit("Kein Paket in %s -- erst 'npm run build:fw' ausfuehren." % fw_dir)
    for cmd in install_commands(device, port, fw_dir):
        print(" ".join(cmd))
        res = subprocess.run(cmd)
        # rm einer nicht vorhandenen Altdatei ist kein Fehler
        if res.returncode != 0 and cmd[3:5] != ["fs", "rm"]:
            sys.exit("Fehlgeschlagen: " + " ".join(cmd))
    print("Fertig: %s auf %s installiert." % (device, port))


if __name__ == "__main__":
    main(sys.argv)
