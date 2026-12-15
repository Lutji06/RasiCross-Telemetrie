# ============================================================
#  RasiCross -- test_build_fw.py  (scripts/build_esp_fw.py + esp_install.py)
# ============================================================
#  Der Bau laeuft mit einer Fake-compile_fn (kein mpy-cross noetig):
#  Manifest, Paket-ID, Dateinamen und die Befehlsliste der Erstinstallation.
# ============================================================
import hashlib
import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "scripts"))
sys.path.insert(0, os.path.join(ROOT, "esp_libs"))

import build_esp_fw as fw  # noqa: E402
import esp_install  # noqa: E402
import ota  # noqa: E402


def fake_compile(src, out):
    with open(src, "rb") as f:
        data = f.read()
    with open(out, "wb") as f:
        f.write(b"M\x06\x03" + data)


class TestBuildFw(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)

    def build(self, label="2.0.0", name="sender", sources=None, compile_fn=fake_compile):
        out = os.path.join(self.tmp, name)
        man = fw.build_package(name, sources or fw.SENDER_SOURCES, out, label, compile_fn)
        return out, man

    def test_manifest_und_dateien(self):
        out, man = self.build()
        names = [f["name"] for f in man["files"]]
        for n in fw.SENDER_SOURCES:
            self.assertIn(n, names)
        total = 0
        for f in man["files"]:
            with open(os.path.join(out, f["name"]), "rb") as fh:
                data = fh.read()
            self.assertEqual(f["size"], len(data))
            self.assertEqual(f["sha256"], hashlib.sha256(data).hexdigest())
            total += len(data)
        self.assertEqual(man["total"], total)
        self.assertEqual(man["micropython"], "1.28")
        self.assertEqual(len(man["id"]), 16)
        int(man["id"], 16)
        self.assertEqual(man["device"], "sender")
        self.assertEqual(man["label"], "2.0.0")
        with open(os.path.join(out, "manifest.json")) as fh:
            self.assertEqual(json.load(fh), man)

    def test_id_stabil_und_inhaltsabhaengig(self):
        _, a = self.build(name="a")
        _, b = self.build(name="b")
        self.assertEqual(a["id"], b["id"])
        _, c = self.build(name="c", label="9.9.9")
        self.assertEqual(a["id"], c["id"])

        def other(src, out):
            fake_compile(src, out)
            if src.endswith("calc.py"):
                with open(out, "ab") as f:
                    f.write(b"x")
        _, d = self.build(name="d", compile_fn=other)
        self.assertNotEqual(a["id"], d["id"])

    def test_package_id_format(self):
        files = [{"name": "a.mpy", "size": 1, "sha256": "ab"}]
        want = hashlib.sha256(b"a.mpy:1:ab\n").hexdigest()[:16]
        self.assertEqual(fw.package_id(files), want)

    def test_alle_namen_gueltig(self):
        for table in (fw.SENDER_SOURCES, fw.BRIDGE_SOURCES):
            for n in table:
                self.assertTrue(ota.valid_name(n), n)

    def test_quellen_existieren(self):
        for table in (fw.SENDER_SOURCES, fw.BRIDGE_SOURCES):
            for src in table.values():
                self.assertTrue(os.path.isfile(os.path.join(ROOT, src)), src)

    def test_bridge_paket(self):
        _, man = self.build(name="bridge", sources=fw.BRIDGE_SOURCES)
        self.assertEqual([f["name"] for f in man["files"]], list(fw.BRIDGE_SOURCES))

    def test_install_befehle(self):
        out, man = self.build()
        cmds = esp_install.install_commands("sender", "COM3", out)
        for c in cmds:
            self.assertEqual(c[:3], ["mpremote", "connect", "COM3"])
        tails = [c[3:] for c in cmds]
        for legacy in ("frame", "calc", "config_store", "radio", "imu_task",
                       "gps_task", "mpu6050", "micropyGPS", "ota"):
            self.assertIn(["fs", "rm", ":" + legacy + ".py"], tails)
        self.assertNotIn(["fs", "rm", ":app.py"], tails)
        for f in man["files"]:
            self.assertIn(["fs", "cp", os.path.join(out, f["name"]), ":" + f["name"]], tails)
        stub = [t for t in tails if t[:2] == ["fs", "cp"] and t[3] == ":main.py"]
        self.assertEqual(len(stub), 1)
        self.assertTrue(stub[0][2].endswith("main_stub.py"))
        mf = [t for t in tails if t[:2] == ["fs", "cp"] and t[3] == ":ota_manifest.json"]
        self.assertEqual(len(mf), 1)
        with open(mf[0][2]) as fh:
            dev = json.load(fh)
        self.assertEqual(dev, {"id": man["id"], "lbl": man["label"],
                               "files": [f["name"] for f in man["files"]]})
        self.assertEqual(tails[-1], ["reset"])


if __name__ == "__main__":
    unittest.main()
