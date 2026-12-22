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
        self.assertEqual(man["micropython"], "1.29")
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

    def test_mpy_compile_ohne_absoluten_pfad(self):
        src = os.path.join(ROOT, "esp_libs", "ota.py")
        cmd = fw.mpy_command(src, "out.mpy")
        self.assertIn("-s", cmd)
        self.assertEqual(cmd[cmd.index("-s") + 1], "ota.py")
        self.assertEqual(cmd[-1], src)
        self.assertEqual(cmd[cmd.index("-o") + 1], "out.mpy")

    def test_install_befehle(self):
        out, man = self.build()
        cmds = esp_install.install_commands("sender", "COM3", out)
        # mpremote ueber den laufenden Python-Interpreter: das Skript
        # "mpremote" liegt unter Windows oft nicht im PATH.
        base = [sys.executable, "-m", "mpremote", "connect", "COM3"]
        for c in cmds:
            self.assertEqual(c[:len(base)], base)
        self.assertEqual(len(cmds), 3)
        park, version, session = (c[len(base):] for c in cmds)
        # 1. Programm parken + Reset: Neustart OHNE App und Watchdog
        self.assertEqual(park[0], "exec")
        self.assertIn("os.rename('main.py', 'main_prev.py')", park[1])
        self.assertEqual(park[2:], ["+", "reset"])
        compile(park[1], "park", "exec")
        # 2. MicroPython-Version abfragen
        self.assertEqual(version[0], "exec")
        self.assertIn("sys.implementation.version[:2]", version[1])
        self.assertEqual(len(version), 2)
        # 3. EINE verkettete Sitzung: Loeschen (nur ENOENT harmlos), Kopieren, Reset
        steps = []
        cur = []
        for tok in session:
            if tok == "+":
                steps.append(cur)
                cur = []
            else:
                cur.append(tok)
        steps.append(cur)
        self.assertEqual(steps[0][0], "exec")
        snippet = steps[0][1]
        compile(snippet, "remove", "exec")
        self.assertIn("!= 2", snippet)                 # nur ENOENT wird geschluckt
        self.assertNotIn("pass", snippet)               # kein pauschales Schlucken
        for legacy in ("app", "frame", "calc", "config_store", "radio", "imu_task",
                       "gps_task", "mpu6050", "micropyGPS", "ota"):
            self.assertIn("'%s.py'" % legacy, snippet)
        for victim in ("'ota_state'", "'ota_new'", "'ota_old'"):
            self.assertIn(victim, snippet)
        self.assertFalse(any(s[:2] == ["fs", "rm"] for s in steps))
        cps = steps[1:-1]
        self.assertTrue(all(s[:2] == ["fs", "cp"] for s in cps), cps)
        for f in man["files"]:
            self.assertIn(["fs", "cp", os.path.join(out, f["name"]), ":" + f["name"]], cps)
        stub = [s for s in cps if s[3] == ":main.py"]
        self.assertEqual(len(stub), 1)
        self.assertTrue(stub[0][2].endswith("main_stub.py"))
        mf = [s for s in cps if s[3] == ":ota_manifest.json"]
        self.assertEqual(len(mf), 1)
        with open(mf[0][2]) as fh:
            dev = json.load(fh)
        self.assertEqual(dev, {"id": man["id"], "lbl": man["label"],
                               "files": [f["name"] for f in man["files"]]})
        self.assertEqual(steps[-1], ["reset"])

    def test_loeschcode_auf_dateisystem(self):
        # Der exec-Code laeuft auch unter CPython: loescht Altdateien und
        # ota_new/ota_old rekursiv, Fehlendes ist kein Fehler.
        dev = os.path.join(self.tmp, "dev")
        os.makedirs(os.path.join(dev, "ota_old", "sub"))
        os.makedirs(os.path.join(dev, "ota_new"))
        for rel in ("app.py", "frame.py", "ota_state", "keep.txt",
                    "ota_old/a.mpy", "ota_old/sub/b", "ota_new/c.mpy"):
            with open(os.path.join(dev, rel), "w") as fh:
                fh.write("x")
        snippet = esp_install.removal_snippet(["app.mpy", "frame.mpy", "calc.mpy"])
        cwd = os.getcwd()
        os.chdir(dev)
        try:
            exec(compile(snippet, "remove", "exec"), {})
        finally:
            os.chdir(cwd)
        self.assertEqual(sorted(os.listdir(dev)), ["keep.txt"])

    def _park_in(self, files):
        dev = os.path.join(self.tmp, "park")
        os.makedirs(dev)
        for rel, text in files.items():
            with open(os.path.join(dev, rel), "w") as fh:
                fh.write(text)
        cwd = os.getcwd()
        os.chdir(dev)
        try:
            exec(compile(esp_install.PARK_MAIN, "park", "exec"), {})
        finally:
            os.chdir(cwd)
        return sorted(os.listdir(dev))

    def test_parken_laesst_standard_boot_py(self):
        # boot.py ab Werk: nur Kommentare -> bleibt, main.py wird geparkt.
        std = "# This file is executed on every boot\n#import webrepl\n#webrepl.start()\n\n"
        self.assertEqual(self._park_in({"main.py": "import app", "boot.py": std}),
                         ["boot.py", "main_prev.py"])

    def test_parken_entschaerft_boot_py_mit_programmstart(self):
        # Startet boot.py selbst Code (z. B. "import sender"), kaeme der
        # Bootlader in main.py nie dran -> boot.py wird mitgeparkt.
        self.assertEqual(self._park_in({"main.py": "import app",
                                        "boot.py": "# start\nimport sender\n"}),
                         ["boot_prev.py", "main_prev.py"])

    def test_parken_ohne_dateien(self):
        self.assertEqual(self._park_in({}), [])

    def test_versionspruefung(self):
        self.assertIsNone(esp_install.version_problem("1.28\r\n", "1.28"))
        msg = esp_install.version_problem("1.27\n", "1.28")
        self.assertIn("1.27", msg)
        self.assertIn("1.28", msg)
        self.assertIn("main_prev.py", msg)
        self.assertIsNotNone(esp_install.version_problem("", "1.28"))


if __name__ == "__main__":
    unittest.main()
