# ============================================================
#  RasiCross -- test_firmware.py  (sender.py + bridge.py unter CPython)
# ============================================================
#  Faehrt die echte Firmware gegen die Stubs aus mpstub.py: Sender-
#  Hauptschleife, Bridge-Empfang, Rueckkanal und die komplette Kette
#  Sensor -> frame -> ESP-NOW -> JSON-Zeile -> Dashboard-Felder.
#  Ohne das ist die Firmware nur lesbar, nicht pruefbar.
# ============================================================
import io
import json
import os
import sys
import types
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import mpstub  # noqa: E402
mpstub.install()
sys.path.insert(0, os.path.join(ROOT, 'esp_libs'))
import frame  # noqa: E402
import ota  # noqa: E402

KART = b'\xde\xad\x00\x00\x00\x01'


def _load(filename, drop):
    """Programm laden, ohne dass es losrennt: beide Dateien starten am
    Ende selbst (main() / Bridge().run()) -- genau die Zeile faellt weg."""
    with io.open(os.path.join(ROOT, filename), encoding='utf-8') as fh:
        src = fh.read()
    assert drop in src, filename + ': Startzeile ' + drop + ' nicht gefunden'
    mod = types.ModuleType(filename.replace('.py', '_mod'))
    mod.__dict__['sys'] = sys
    exec(compile(src.replace(drop, ''), filename, 'exec'), mod.__dict__)
    return mod


class _Capture:
    """bridge.py spricht ueber print() -- stdout einsammeln und als
    JSON-Zeilen zurueckgeben (das ist das Dashboard-Protokoll)."""

    def __enter__(self):
        self._real = sys.stdout
        self.lines = []
        outer = self

        class Sink(io.TextIOBase):
            def write(self, s):
                if s.strip():
                    outer.lines.append(s.strip())
                return len(s)
        sys.stdout = Sink()
        return self

    def __exit__(self, *a):
        sys.stdout = self._real
        return False

    def json(self):
        return [json.loads(x) for x in self.lines if x.startswith('{')]


class _FakeStdin:
    def __init__(self):
        self.lines = []

    def readline(self):
        return self.lines.pop(0) if self.lines else ""


def _bridge():
    """Bridge mit gefaktem USB-Rueckkanal. Wichtig: select.POLLIN gibt es
    unter Windows nicht -- ohne den Stub faellt bridge.py still auf
    return_channel=False zurueck und der Rueckkanal bliebe ungetestet."""
    import select as _sel
    stdin = _FakeStdin()

    class FakePoll:
        def register(self, *a, **k):
            pass

        def poll(self, t=0):
            return [(stdin, 1)] if stdin.lines else []

    _sel.poll = FakePoll
    _sel.POLLIN = 1
    with _Capture():
        mod = _load('bridge.py', 'Bridge().run()')
        mod.sys.stdin = stdin
        b = mod.Bridge()
    return mod, b, stdin


class SenderLaeuft(unittest.TestCase):
    def test_hauptschleife_sendet_gueltige_frames(self):
        utime = sys.modules['utime']
        clock = {'ms': 0}
        stop = {'n': 0}
        utime.ticks_ms = lambda: clock['ms']
        utime.ticks_us = lambda: clock['ms'] * 1000

        class Stop(Exception):
            pass

        def sleep_ms(ms):
            clock['ms'] += 10          # Modellzeit, damit die Sende-Kadenz greift
            stop['n'] += 1
            if stop['n'] > 300:
                raise Stop()
        utime.sleep_ms = sleep_ms

        with _Capture():
            mod = _load('sender.py', '\nmain()')
            # Bridge-Hello in die Inbox: der Sender lernt die MAC daraus.
            orig = mod.ESPNowLink.__init__
            seen = {}

            def patched(self, bridge_mac):
                orig(self, bridge_mac)
                seen['link'] = self
                self._esp.inbox.append(
                    (b'\xaa\xbb\xcc\x00\x00\x09',
                     json.dumps({"type": "bridge_hello"})))
            mod.ESPNowLink.__init__ = patched
            try:
                mod.main()
            except Stop:
                pass

        link = seen['link']
        frames = [m for _, m in link._esp.sent
                  if isinstance(m, (bytes, bytearray)) and len(m) == frame.SIZE]
        self.assertGreater(len(frames), 10, "Sender hat kaum Frames geschickt")
        for buf in frames:
            self.assertNotIn("_err", frame.unpack(buf))
        # Auto-Pairing: MAC kam aus dem bridge_hello, nicht aus der Config
        self.assertEqual(link._bridge_mac, b'\xaa\xbb\xcc\x00\x00\x09')


class SenderOta(unittest.TestCase):
    """Sender-Hauptschleife mit OTA: Modellzeit, Temp-Root, Stop nach Zeit."""
    BRIDGE = b'\xaa\xbb\xcc\x00\x00\x09'

    def setUp(self):
        import shutil
        import tempfile
        self.root = tempfile.mkdtemp(prefix="rasi-sender-ota-")
        self._root = ota.ROOT
        ota.ROOT = self.root
        self.addCleanup(shutil.rmtree, self.root, True)
        self.addCleanup(setattr, ota, 'ROOT', self._root)
        # Gelernte Heimat-Bridge aus anderen Tests darf das Pairing nicht stoeren.
        nvs = sys.modules['esp32'].NVS._store
        saved = dict(nvs)
        nvs.clear()
        self.addCleanup(lambda: (nvs.clear(), nvs.update(saved)))

    def run_sender(self, inbox=(), until_ms=5000, trial=False, fail=0):
        utime = sys.modules['utime']
        clock = {'ms': 0}
        if trial:
            ota.write_state(self.root, "trial")

        class Stop(Exception):
            pass

        def sleep_ms(ms):
            clock['ms'] += 10
            if clock['ms'] > until_ms:
                raise Stop()
        utime.ticks_ms = lambda: clock['ms']
        utime.ticks_us = lambda: clock['ms'] * 1000
        utime.sleep_ms = sleep_ms
        seen = {'times': []}

        with _Capture():
            mod = _load('sender.py', '\nmain()')
            orig = mod.ESPNowLink.__init__

            def patched(self, bridge_mac):
                orig(self, bridge_mac)
                seen['link'] = self
                self._esp.inbox.append(
                    (SenderOta.BRIDGE, json.dumps({"type": "bridge_hello"})))
                for host, msg in inbox:
                    self._esp.inbox.append((host, json.dumps(msg)))
                self._esp.fail_next = fail
                real = self._esp.send

                def send(mac, msg, sync=True):
                    seen['times'].append((clock['ms'], msg))
                    return real(mac, msg, sync)
                self._esp.send = send
            mod.ESPNowLink.__init__ = patched
            try:
                mod.main()
            except Stop:
                pass
            finally:
                mod.ESPNowLink.__init__ = orig   # Klasse ist geteilt: nicht stapeln
        return seen

    @staticmethod
    def jsons(seen, typ):
        out = []
        for t, m in seen['times']:
            if isinstance(m, str) and json.loads(m).get("type") == typ:
                out.append((t, json.loads(m)))
        return out

    @staticmethod
    def frames(seen):
        return [t for t, m in seen['times']
                if isinstance(m, (bytes, bytearray)) and len(m) == frame.SIZE]

    def test_meldet_version_nach_erstem_paket(self):
        seen = self.run_sender()
        infos = self.jsons(seen, "ota_info")
        self.assertEqual(len(infos), 1)
        self.assertEqual(infos[0][1]["dev"], "kart")

    def test_ota_begin_pausiert_telemetrie(self):
        begin = {"type": "ota_begin", "id": "0123456789abcdef", "lbl": "2.1.0",
                 "n": 1, "sz": 100}
        seen = self.run_sender([(self.BRIDGE, begin)], until_ms=60000)
        acks = self.jsons(seen, "ota_ack")
        self.assertEqual(len(acks), 1)
        self.assertEqual(acks[0][1]["s"], "begin")
        self.assertNotIn("e", acks[0][1])
        t0 = acks[0][0]
        times = self.frames(seen)
        self.assertEqual([t for t in times if t0 < t < t0 + 30000], [])
        self.assertTrue([t for t in times if t >= t0 + 30000])

    def test_ota_von_fremder_mac_wird_ignoriert(self):
        begin = {"type": "ota_begin", "id": "0123456789abcdef", "lbl": "2.1.0",
                 "n": 1, "sz": 100}
        seen = self.run_sender([(b'\x11\x22\x33\x44\x55\x66', begin)], until_ms=3000)
        self.assertEqual(self.jsons(seen, "ota_ack"), [])
        self.assertGreater(len(self.frames(seen)), 10)

    def test_probe_wird_bestaetigt(self):
        seen = self.run_sender(until_ms=25000, trial=True)
        self.assertEqual(ota.read_state(self.root), "")
        infos = self.jsons(seen, "ota_info")
        self.assertEqual(len(infos), 2)
        self.assertEqual(infos[0][1]["st"], "trial")
        self.assertEqual(infos[1][1]["st"], "ok")

    def _patch(self, obj, name, fn):
        orig = getattr(obj, name)
        setattr(obj, name, fn)
        self.addCleanup(setattr, obj, name, orig)

    @staticmethod
    def _boom(*a, **k):
        raise OSError("kaputt")

    def test_ota_fehler_beenden_die_hauptschleife_nicht(self):
        self._patch(ota.OtaReceiver, 'info', self._boom)
        self._patch(ota, 'confirm', self._boom)
        seen = self.run_sender(until_ms=25000, trial=True)
        self.assertGreater(len(self.frames(seen)), 100)
        self.assertEqual(self.jsons(seen, "ota_info"), [])

    def test_fehler_beim_ota_init_laesst_telemetrie_laufen(self):
        self._patch(ota.OtaReceiver, '__init__', self._boom)
        seen = self.run_sender(until_ms=3000)
        self.assertGreater(len(self.frames(seen)), 10)

    def test_reset_trotz_info_fehler(self):
        self._patch(ota.OtaReceiver, 'info', self._boom)
        with self.assertRaises(SystemExit):
            self.run_sender(until_ms=120000, trial=True, fail=10 ** 6)

    def test_probe_ohne_funk_startet_neu(self):
        with self.assertRaises(SystemExit) as cm:
            self.run_sender(until_ms=120000, trial=True, fail=10 ** 6)
        self.assertEqual(str(cm.exception), "machine.reset()")
        self.assertEqual(ota.read_state(self.root), "trial")


class BridgeEmpfang(unittest.TestCase):
    def test_frame_wird_zur_dashboard_zeile(self):
        mod, b, _stdin = _bridge()
        b.esp.peers_table = {KART: [-63, 0]}   # RSSI wie MicroPython 1.21+
        tele = {"speed": 37.4, "rpm": 4210, "gx": 0.31, "gy": -0.22, "gz": 0.98,
                "yaw": -88.5, "roll": 12.3, "lat": 49.6012345, "lon": 6.1198765,
                "gps_fix": 1, "gps_health": "ok", "pulse_hz": 70.2,
                "send_ms": 80, "spd_src": "gps", "imu_cal": 0, "glitch": 3,
                "batt_warn": 0, "vbat": 12.34, "soc": 88, "mtemp": 31}
        mod.Config.COMPACT_LINES = False     # alte, ausgeschriebene Zeile
        with _Capture() as cap:
            b._handle_packet(KART, frame.pack(tele, 1234))
        pkt = next(m for m in cap.json() if m.get('source') == 'espnow_usb')

        # Alles, was das Dashboard aus einem Telemetrie-Paket liest
        for key in ('speed', 'rpm', 'gx', 'gy', 'gz', 'yaw', 'roll', 'lat',
                    'lon', 'gps_fix', 'pulse_hz', 'spd_src', 'glitch',
                    'batt_warn', 'vbat', 'soc', 'mtemp', 'seq', 'rssi',
                    'from_mac', 'lost'):
            self.assertIn(key, pkt, "Dashboard-Feld fehlt: " + key)
        for key in ('rpm', 'soc', 'mtemp', 'glitch', 'spd_src', 'gps_health'):
            self.assertEqual(pkt[key], tele[key], key)
        self.assertEqual(pkt['seq'], 1234)
        self.assertEqual(pkt['rssi'], -63)
        self.assertEqual(pkt['from_mac'], 'de:ad:00:00:00:01')
        self.assertAlmostEqual(pkt['lat'], tele['lat'], places=6)

    def test_kompakt_zeile_traegt_den_frame_unveraendert(self):
        """Standard: der Funk-Frame geht als Hex durch (src/frame.js entpackt
        ihn). Die ausgeschriebene Zeile war ~440 B lang -- bei 12,5 Hz
        fuellten zwei Karts 115200 Baud, drei liefen ueber."""
        mod, b, _stdin = _bridge()
        self.assertTrue(mod.Config.COMPACT_LINES)
        b.esp.peers_table = {KART: [-63, 0]}
        tele = {"speed": 37.4, "rpm": 4210, "lat": 49.6012345, "lon": 6.1198765,
                "gps_fix": 1, "gps_health": "ok", "spd_src": "gps",
                "vbat": 12.34, "soc": 88, "batt_warn": 0, "mtemp": 31}
        raw = frame.pack(tele, 1234)
        with _Capture() as cap:
            b._handle_packet(KART, raw)
        self.assertEqual(len(cap.lines), 1)
        self.assertLessEqual(len(cap.lines[0]), 150, "Kompakt-Zeile zu lang")
        pkt = json.loads(cap.lines[0])
        self.assertEqual(set(pkt), {'f', 'm', 'l', 'b', 'r'})
        self.assertEqual(bytes.fromhex(pkt['f']), raw)
        self.assertEqual(pkt['m'], 'dead00000001')
        self.assertEqual(pkt['r'], -63)
        self.assertEqual(pkt['l'], 0)
        # Die Statistik laeuft auch ohne entpacktes dict weiter.
        self.assertEqual(b.karts[KART].last_seq, 1234)
        self.assertEqual(b.karts[KART].last_rssi, -63)

    def test_kompakt_zeile_zaehlt_verlorene_pakete(self):
        _mod, b, _stdin = _bridge()
        with _Capture() as cap:
            b._handle_packet(KART, frame.pack({}, 10))
            b._handle_packet(KART, frame.pack({}, 14))     # 11..13 fehlen
        self.assertEqual(json.loads(cap.lines[-1])['l'], 3)
        self.assertNotIn('r', json.loads(cap.lines[-1]))   # kein RSSI bekannt

    def test_empfangszeit_kommt_aus_der_peers_table(self):
        """b ist der Moment des Funkempfangs, nicht der Verarbeitung --
        daraus rechnet die App die Rundenzeiten."""
        _mod, b, _stdin = _bridge()
        utime = sys.modules['utime']
        real = utime.ticks_ms
        utime.ticks_ms = lambda: 50000
        try:
            b.esp.peers_table = {KART: [-60, 49970]}        # 30 ms vorher empfangen
            with _Capture() as cap:
                b._handle_packet(KART, frame.pack({}, 1))
            self.assertEqual(json.loads(cap.lines[-1])['b'], 49970)
            b.esp.peers_table = {KART: [-60, 10]}           # unglaubwuerdig alt
            with _Capture() as cap:
                b._handle_packet(KART, frame.pack({}, 2))
            self.assertEqual(json.loads(cap.lines[-1])['b'], 50000)
        finally:
            utime.ticks_ms = real

    def test_abgewiesenes_kart_wird_nicht_kart_host(self):
        """Ueber MAX_KARTS hinaus: das abgewiesene Kart darf die Legacy-
        Felder nicht kapern. Vorher zeigte bridge_status.kart_mac auf ein
        Kart ohne Stats und _forward_to_kart schickte Steuerpakete ohne
        target_mac genau dorthin."""
        mod, b, _stdin = _bridge()
        with _Capture():
            for n in range(1, mod.Config.MAX_KARTS + 2):
                mac = bytes([0xde, 0xad, 0, 0, 0, n])
                b._handle_packet(mac, frame.pack({"speed": 1.0 * n}, n))
        ueberzaehlig = bytes([0xde, 0xad, 0, 0, 0, mod.Config.MAX_KARTS + 1])
        self.assertNotIn(ueberzaehlig, b.karts)
        self.assertNotEqual(b.kart_host, ueberzaehlig)
        self.assertIn(b.kart_host, b.karts)
        with _Capture() as cap:
            b._send_status()
        st = next(m for m in cap.json() if m.get('type') == 'bridge_status')
        self.assertIsNotNone(st['last_seq'], "kart_mac zeigt auf ein Kart ohne Stats")


class Rueckkanal(unittest.TestCase):
    """Dashboard -> Bridge -> Kart. Genau der Weg, der die Einstellungen
    an den ESP bringt."""

    CFG = {"type": "config", "target_mac": "de:ad:00:00:00:01", "send_ms": 100,
           "pulses_per_rev": 2, "wheel_circ_m": 1.2, "gear_ratio": 3.0,
           "batt_cells": 3, "batt_warn_v": 3.5, "batt_crit_v": 3.3,
           "batt_cal": 1.0, "rpm_ceiling": 16000, "rpm_alpha": 0.25}

    def test_config_erreicht_das_richtige_kart(self):
        _mod, b, stdin = _bridge()
        with _Capture():
            b._handle_packet(KART, frame.pack({"speed": 1.0}, 1))
        b.esp.sent.clear()
        raw = json.dumps(self.CFG, separators=(',', ':'))
        stdin.lines.append(raw + "\n")
        with _Capture():
            b._handle_usb()
        self.assertEqual([m for m, _ in b.esp.sent], [KART])
        # Die ROHE Zeile geht raus (ujson.dumps wuerde sie ueber 250 B blaehen)
        self.assertEqual(b.esp.sent[0][1], raw)
        self.assertLessEqual(len(raw), 250, "Config sprengt das ESP-NOW-Limit")

    def test_kart_uebernimmt_und_bestaetigt(self):
        import config_store

        class FakeRpm:
            ppr = 1

            def set_ppr(self, v):
                self.ppr = max(1, min(99, int(v)))

            def recalc_glitch_filter(self):
                pass

        r = FakeRpm()
        with _Capture():          # apply_config loggt die uebernommene Config
            config_store.apply_config(dict(self.CFG), r)
        self.assertEqual(config_store.Config.SEND_MS, 100)
        self.assertEqual(r.ppr, 2)
        self.assertEqual(config_store.Config.BATT_CELLS, 3)
        self.assertAlmostEqual(config_store.Config.GEAR_RATIO, 3.0)
        ack = config_store.config_ack(r)
        self.assertEqual(ack['type'], 'config_ack')
        # Kompakte Funk-Keys -- Gegenstueck ESP_CFG_FIELDS in esp-config.js
        for k in ('sm', 'ppr', 'wc', 'gear', 'bc', 'rcl', 'ra', 'bwv', 'bcv', 'bcal'):
            self.assertIn(k, ack)
        self.assertLessEqual(len(json.dumps(ack, separators=(',', ':'))), 250)


class BridgeOta(unittest.TestCase):
    """Bridge: ota_* mit target_mac roh ans Kart, ohne target_mac Eigen-Update."""
    MAC = "de:ad:00:00:00:01"

    def setUp(self):
        import shutil
        import tempfile
        self.root = tempfile.mkdtemp(prefix="rasi-bridge-ota-")
        self._root = ota.ROOT
        ota.ROOT = self.root
        self.addCleanup(shutil.rmtree, self.root, True)
        self.addCleanup(setattr, ota, 'ROOT', self._root)
        nvs = sys.modules['esp32'].NVS._store
        saved = dict(nvs)
        nvs.clear()
        self.addCleanup(lambda: (nvs.clear(), nvs.update(saved)))
        utime = sys.modules['utime']
        orig = (utime.ticks_ms, utime.sleep_ms)
        self.addCleanup(lambda: (setattr(utime, 'ticks_ms', orig[0]),
                                 setattr(utime, 'sleep_ms', orig[1])))
        utime.ticks_ms = lambda: 0

    def _boot(self):
        """Bridge neu starten und die Boot-Zeile zurueckgeben."""
        import select as _sel
        stdin = _FakeStdin()

        class FakePoll:
            def register(self, *a, **k):
                pass

            def poll(self, t=0):
                return [(stdin, 1)] if stdin.lines else []
        _sel.poll = FakePoll
        _sel.POLLIN = 1
        with _Capture() as cap:
            mod = _load('bridge.py', 'Bridge().run()')
            mod.sys.stdin = stdin
            b = mod.Bridge()
        boot = next(m for m in cap.json() if m.get('type') == 'bridge_status')
        return mod, b, stdin, boot

    def _usb(self, b, stdin, msg):
        raw = msg if isinstance(msg, str) else json.dumps(msg, separators=(',', ':'))
        stdin.lines.append(raw + "\n")
        with _Capture() as cap:
            b._handle_usb()
        return raw, cap

    def test_status_traegt_ota_und_pkg(self):
        _mod, b, stdin, boot = self._boot()
        self.assertEqual(boot['ota'], 1)
        self.assertEqual(boot['pkg'], "")
        with _Capture() as cap:
            b._send_status()
        st = next(m for m in cap.json() if m.get('type') == 'bridge_status')
        self.assertEqual((st['ota'], st['pkg']), (1, ""))
        with open(os.path.join(self.root, "ota_manifest.json"), "w") as f:
            json.dump({"id": "abcdef0123456789", "lbl": "x", "files": []}, f)
        _mod, b, stdin, boot = self._boot()
        self.assertEqual(boot['pkg'], "abcdef0123456789")
        _raw, cap = self._usb(b, stdin, {"type": "request_status"})
        st = next(m for m in cap.json() if m.get('type') == 'bridge_status')
        self.assertEqual((st['ota'], st['pkg']), (1, "abcdef0123456789"))

    def test_ota_mit_target_mac_geht_roh_ans_kart(self):
        mod, b, stdin, _boot = self._boot()
        with _Capture():
            b._handle_packet(KART, frame.pack({"speed": 1.0}, 1))
        b.esp.sent.clear()
        msg = {"type": "ota_data", "target_mac": self.MAC, "i": 0, "o": 0, "d": "AAAA"}
        raw, cap = self._usb(b, stdin, msg)
        self.assertEqual(b.esp.sent[-1], (KART, raw))
        self.assertEqual([m for m in cap.json() if m.get('type') == 'ota_ack'], [])

    def test_ota_ohne_target_mac_ist_eigen_update(self):
        _mod, b, stdin, _boot = self._boot()
        _raw, cap = self._usb(b, stdin, {"type": "ota_info"})
        info = next(m for m in cap.json() if m.get('type') == 'ota_info')
        self.assertEqual(info['dev'], "bridge")
        self.assertNotIn('from_mac', info)

    def test_eigen_update_komplett_startet_neu(self):
        import base64
        import hashlib
        _mod, b, stdin, _boot = self._boot()
        data = b"print('neu')\n"
        sha = hashlib.sha256(data).hexdigest()
        lines = [
            {"type": "ota_begin", "id": "0123456789abcdef", "lbl": "t", "n": 1,
             "sz": len(data)},
            {"type": "ota_file", "i": 0, "name": "neu.py", "sz": len(data), "sha": sha},
            {"type": "ota_data", "i": 0, "o": 0,
             "d": base64.b64encode(data).decode()},
        ]
        for m in lines:
            self._usb(b, stdin, m)
        with self.assertRaises(SystemExit) as cm:
            _raw, cap = self._usb(b, stdin, {"type": "ota_end"})
        self.assertEqual(str(cm.exception), "machine.reset()")
        self.assertEqual(ota.read_state(self.root), "ready")

    def test_eigen_update_letzte_zeile_ist_ack_end(self):
        import base64
        import hashlib
        _mod, b, stdin, _boot = self._boot()
        data = b"x = 1\n"
        sha = hashlib.sha256(data).hexdigest()
        for m in ({"type": "ota_begin", "id": "0123456789abcdef", "lbl": "t",
                   "n": 1, "sz": len(data)},
                  {"type": "ota_file", "i": 0, "name": "neu.py", "sz": len(data),
                   "sha": sha},
                  {"type": "ota_data", "i": 0, "o": 0,
                   "d": base64.b64encode(data).decode()}):
            self._usb(b, stdin, m)
        stdin.lines.append('{"type":"ota_end"}\n')
        with _Capture() as cap:
            with self.assertRaises(SystemExit):
                b._handle_usb()
        last = cap.json()[-1]
        self.assertEqual((last['type'], last['s']), ("ota_ack", "end"))
        self.assertNotIn('e', last)

    def test_ota_ack_vom_kart_kommt_mit_from_mac_durch(self):
        _mod, b, _stdin, _boot = self._boot()
        with _Capture():
            b._handle_packet(KART, frame.pack({"speed": 1.0}, 1))
        ack = json.dumps({"type": "ota_ack", "s": "begin", "i": 0, "o": 0})
        with _Capture() as cap:
            b._handle_packet(KART, ack)
        out = next(m for m in cap.json() if m.get('type') == 'ota_ack')
        self.assertEqual(out['from_mac'], self.MAC)

    def test_probe_bestaetigt_nach_usb_zeile(self):
        ota.write_state(self.root, "trial")
        _mod, b, stdin, _boot = self._boot()
        utime = sys.modules['utime']
        clock = {'ms': 0}

        class Stop(Exception):
            pass

        def sleep_ms(ms):
            clock['ms'] += 10
            if clock['ms'] > 25000:
                raise Stop()
        utime.ticks_ms = lambda: clock['ms']
        utime.sleep_ms = sleep_ms
        stdin.lines.append('{"type":"request_status"}\n')
        with _Capture() as cap:
            try:
                b.run()
            except Stop:
                pass
        self.assertEqual(ota.read_state(self.root), "")
        infos = [m for m in cap.json() if m.get('type') == 'ota_info']
        self.assertTrue(infos)
        self.assertEqual(infos[-1]['st'], "ok")

    def test_ota_fehler_beenden_die_schleife_nicht(self):
        _mod, b, stdin, _boot = self._boot()
        orig = ota.OtaReceiver.handle

        def boom(*a, **k):
            raise OSError("kaputt")
        ota.OtaReceiver.handle = boom
        self.addCleanup(setattr, ota.OtaReceiver, 'handle', orig)
        _raw, cap = self._usb(b, stdin, {"type": "ota_info"})
        err = next(m for m in cap.json() if m.get('type') == 'bridge_error')
        self.assertEqual(err['error'], "ota_failed")

    def test_dauerfehler_im_ota_tick_meldet_nur_einmal(self):
        _mod, b, _stdin, _boot = self._boot()
        orig = ota.OtaReceiver.tick

        def boom(*a, **k):
            raise OSError("kaputt")
        ota.OtaReceiver.tick = boom
        self.addCleanup(setattr, ota.OtaReceiver, 'tick', orig)
        with _Capture() as cap:
            for _ in range(50):
                b._ota_tick()
        errs = [m for m in cap.json() if m.get('type') == 'bridge_error']
        self.assertEqual(len(errs), 1)
        self.assertEqual(errs[0]['error'], "ota_failed")

    def test_zu_lange_ota_zeile_wird_abgelehnt(self):
        _mod, b, stdin, _boot = self._boot()
        msg = {"type": "ota_data", "target_mac": self.MAC, "i": 0, "o": 0,
               "d": "A" * 240}
        _raw, cap = self._usb(b, stdin, msg)
        err = next(m for m in cap.json() if m.get('type') == 'bridge_error')
        self.assertEqual(err['error'], "payload_too_long")


def _nmea(body):
    cs = 0
    for c in body:
        cs ^= ord(c)
    return ("$%s*%02X\r\n" % (body, cs)).encode()


class GpsAusfall(unittest.TestCase):
    """Kabel ab / GPS stromlos: Der Parser setzt den Fix nur zurueck, wenn
    ein Satz "kein Fix" meldet. Kommt gar nichts mehr, galt der letzte Fix
    ewig -- Position und Tempo eingefroren, Health "ok", keine Runden mehr
    und im Dashboard keine GPS-Warnung (Phase 70)."""

    def setUp(self):
        self._real_ticks = mpstub.utime.ticks_ms
        self.clock = [5000]
        mpstub.utime.ticks_ms = lambda: self.clock[0]

    def tearDown(self):
        mpstub.utime.ticks_ms = self._real_ticks

    def _gps_mit_fix(self):
        import gps_task
        with _Capture():
            g = gps_task.GPS(17, 16)
        g._uart.feed(_nmea("GNRMC,120000.00,A,4936.07407,N,00607.19259,E,24.3,90.0,260926,,,A"))
        g._uart.feed(_nmea("GNGGA,120000.00,4936.07407,N,00607.19259,E,1,09,0.9,300.0,M,47.0,M,,"))
        g.update()
        return g

    def test_frischer_fix_gilt(self):
        g = self._gps_mit_fix()
        self.assertTrue(g.fix)
        self.assertEqual(g.health, "ok")
        self.assertGreater(g.speed_kmh, 0)

    def test_verstummtes_gps_verliert_den_fix(self):
        g = self._gps_mit_fix()
        self.clock[0] += 60000            # eine Minute lang kein einziges Byte
        g.update()
        self.assertFalse(g.fix)
        self.assertEqual(g.health, "lost")
        self.assertEqual(g.speed_kmh, 0.0)
        self.assertEqual(g.lat, 0.0)


class _FrischerNvs(unittest.TestCase):
    """NVS-Stub ist klassenweit: ohne Leeren laedt eine Bridge die
    Kart-Liste, die ein frueherer Test gespeichert hat."""

    def setUp(self):
        self._saved = dict(mpstub.esp32.NVS._store)
        mpstub.esp32.NVS._store.clear()

    def tearDown(self):
        mpstub.esp32.NVS._store.clear()
        mpstub.esp32.NVS._store.update(self._saved)


class Pairing(_FrischerNvs):
    """Das Kart speichert die Bridge-MAC nicht und sendet ohne sie nie.
    Es lernt sie nur aus einem Broadcast-Hello -- das kam bisher nur,
    solange die Bridge GAR KEIN Kart kannte (Phase 70)."""

    BCAST = b'\xff' * 6

    def _hellos(self, b):
        b.esp.sent.clear()
        b.last_hello_ms = -10 ** 9        # Hello-Intervall sicher abgelaufen
        b._send_hello()
        return [m for m, _ in b.esp.sent]

    def test_broadcast_auch_wenn_schon_ein_kart_bekannt_ist(self):
        _mod, b, _stdin = _bridge()
        with _Capture():
            b._handle_packet(KART, frame.pack({"speed": 1.0}, 1))
        self.assertIn(self.BCAST, self._hellos(b))

    def test_kein_broadcast_wenn_alle_plaetze_belegt(self):
        mod, b, _stdin = _bridge()
        with _Capture():
            for n in range(1, mod.Config.MAX_KARTS + 1):
                b._handle_packet(bytes([0xde, 0xad, 0, 0, 0, n]), frame.pack({}, n))
        self.assertNotIn(self.BCAST, self._hellos(b))


class HeimatBridge(_FrischerNvs):
    """Zwei RasiCross-Systeme am selben Ort: Das Kart uebernahm jedes
    bridge_hello und wechselte damit alle paar Sekunden die Bridge. Jetzt
    merkt es sich seine Bridge und hoert auf eine fremde erst, wenn die
    eigene laenger schweigt."""

    A = b'\xaa\xbb\xcc\x00\x00\x0a'
    B = b'\xaa\xbb\xcc\x00\x00\x0b'
    HELLO = json.dumps({"type": "bridge_hello"})

    def setUp(self):
        super().setUp()
        self._real_ticks = mpstub.utime.ticks_ms
        self.clock = [1000]
        mpstub.utime.ticks_ms = lambda: self.clock[0]

    def tearDown(self):
        mpstub.utime.ticks_ms = self._real_ticks
        super().tearDown()

    def _link(self):
        import radio
        with _Capture():
            return radio.ESPNowLink(b"")

    def _hello(self, link, mac):
        link._esp.inbox.append((mac, self.HELLO))
        with _Capture():
            link.recv()

    def _send(self, link):
        with _Capture():
            return link.send({"speed": 1.0})

    def test_reine_entscheidung(self):
        import radio
        f = radio.hello_action
        self.assertEqual(f(self.A, b"", b"", 0, 10000), "adopt")          # erste Bridge
        self.assertEqual(f(self.A, self.A, self.A, 99999, 10000), "keep")  # dieselbe
        self.assertEqual(f(self.B, self.A, self.A, 500, 10000), "keep")    # fremd, eigene lebt
        self.assertEqual(f(self.B, self.A, self.A, 10000, 10000), "adopt") # fremd, eigene schweigt
        self.assertEqual(f(self.A, self.B, self.A, 0, 10000), "adopt")     # Heimat ruft zurueck
        self.assertEqual(f(None, self.A, self.A, 99999, 10000), "keep")

    def test_erste_bridge_wird_heimat_und_ueberlebt_neustart(self):
        link = self._link()
        self.assertFalse(self._send(link))            # ohne Bridge kein Senden
        self._hello(link, self.A)
        self.assertEqual(link._bridge_mac, self.A)
        self.assertTrue(self._send(link))
        # Neustart: die Heimat kommt aus dem NVS, das Kart sendet sofort.
        link2 = self._link()
        self.assertEqual(link2._bridge_mac, self.A)
        self.assertTrue(self._send(link2))

    def test_fremdes_hello_wird_ignoriert_solange_die_eigene_bestaetigt(self):
        link = self._link()
        self._hello(link, self.A)
        for _ in range(20):                           # 20 s Betrieb, B ruft dazwischen
            self.clock[0] += 1000
            self.assertTrue(self._send(link))
            self._hello(link, self.B)
            self.assertEqual(link._bridge_mac, self.A)

    def test_fremde_bridge_erst_nach_funkstille_und_heimat_holt_zurueck(self):
        link = self._link()
        self._hello(link, self.A)
        self._send(link)
        link._esp.fail_next = 10 ** 6                 # A bestaetigt nichts mehr
        self.clock[0] += 5000
        self._send(link)
        self._hello(link, self.B)
        self.assertEqual(link._bridge_mac, self.A, "zu frueh gewechselt")
        self.clock[0] += 6000                         # > BRIDGE_GRACE_MS ohne Ack
        self._send(link)
        self._hello(link, self.B)
        self.assertEqual(link._bridge_mac, self.B)
        link._esp.fail_next = 0
        self.assertTrue(self._send(link))
        # Die Heimat meldet sich wieder -> sofort zurueck, obwohl B bestaetigt.
        self._hello(link, self.A)
        self.assertEqual(link._bridge_mac, self.A)

    def test_getauschte_bridge_wird_nach_einer_weile_die_neue_heimat(self):
        import config_store
        link = self._link()
        self._hello(link, self.A)
        self._send(link)
        link._esp.fail_next = 10 ** 6
        self.clock[0] += config_store.Config.BRIDGE_GRACE_MS + 1
        self._send(link)
        self._hello(link, self.B)                     # A ist weg, B uebernimmt
        link._esp.fail_next = 0
        self._send(link)
        self.assertEqual(link._home, self.A)
        self.clock[0] += config_store.Config.BRIDGE_REHOME_MS + 1
        self._send(link)
        self.assertEqual(link._home, self.B)
        self.assertEqual(self._link()._bridge_mac, self.B)   # auch nach Neustart

    def test_heimat_noch_aus_beim_boot_kein_umzug(self):
        # Kart bootet, bevor die eigene Bridge A laeuft; eine fremde Bridge B
        # (zweites System an der Strecke) ruft. Das Kart darf an B senden,
        # aber B nicht als Heimat speichern -- A war seit Boot nie zu hoeren.
        import config_store
        link = self._link()
        self._hello(link, self.A)
        self._send(link)
        link = self._link()                           # Neustart, Heimat A aus NVS
        link._esp.fail_next = 10 ** 6                 # A ist noch aus
        self.clock[0] += config_store.Config.BRIDGE_GRACE_MS + 1
        self._send(link)
        self._hello(link, self.B)
        self.assertEqual(link._bridge_mac, self.B)
        link._esp.fail_next = 0
        for _ in range(3):
            self.clock[0] += config_store.Config.BRIDGE_REHOME_MS + 1
            self.assertTrue(self._send(link))
        self.assertEqual(link._home, self.A)
        # A kommt hoch und ruft -> zurueck nach Hause.
        self._hello(link, self.A)
        self.assertEqual(link._bridge_mac, self.A)


class FremdeAbsender(_FrischerNvs):
    """ESP-NOW ist unverschluesselt: fremde Geraete auf Kanal 1 duerfen
    weder Kart-Plaetze der Bridge belegen noch ein Kart umkonfigurieren."""

    OTHER_BRIDGE = b'\xaa\xbb\xcc\x00\x00\x0b'
    STRANGER = b'\x66\x66\x66\x66\x66\x66'

    def test_hello_einer_zweiten_bridge_wird_kein_kart(self):
        _mod, b, _stdin = _bridge()
        with _Capture() as cap:
            b._handle_packet(self.OTHER_BRIDGE, json.dumps({"type": "bridge_hello"}))
        self.assertEqual(list(b.karts), [])
        self.assertEqual(cap.json(), [])
        self.assertNotIn(self.OTHER_BRIDGE, b.esp.peers)
        # Nach einem Neustart steht sie auch nicht im NVS.
        _mod2, b2, _stdin2 = _bridge()
        self.assertEqual(list(b2.karts), [])

    def test_json_eines_bekannten_karts_kommt_durch(self):
        _mod, b, _stdin = _bridge()
        with _Capture():
            b._handle_packet(KART, frame.pack({"speed": 1.0}, 1))
        with _Capture() as cap:
            b._handle_packet(KART, json.dumps({"type": "config_ack", "sm": 80}))
        acks = [d for d in cap.json() if d.get("type") == "config_ack"]
        self.assertEqual(len(acks), 1)
        self.assertEqual(acks[0]["from_mac"], "de:ad:00:00:00:01")

    def test_ueberzaehliges_kart_fuellt_die_peer_tabelle_nicht(self):
        mod, b, _stdin = _bridge()
        with _Capture():
            for n in range(1, mod.Config.MAX_KARTS + 2):
                b._handle_packet(bytes([0xde, 0xad, 0, 0, 0, n]), frame.pack({}, n))
        extra = bytes([0xde, 0xad, 0, 0, 0, mod.Config.MAX_KARTS + 1])
        self.assertNotIn(extra, b.karts)
        self.assertNotIn(extra, b.esp.peers)

    def _link_mit_bridge(self):
        import radio
        with _Capture():
            link = radio.ESPNowLink(b"")
        link._esp.inbox.append((HeimatBridge.A, json.dumps({"type": "bridge_hello"})))
        with _Capture():
            link.recv()
        return link

    def test_kart_ignoriert_config_von_fremden(self):
        link = self._link_mit_bridge()
        link._esp.inbox.append((self.STRANGER, json.dumps({"type": "config", "send_ms": 5000})))
        with _Capture():
            self.assertIsNone(link.recv())

    def test_kart_nimmt_config_von_der_eigenen_bridge(self):
        link = self._link_mit_bridge()
        link._esp.inbox.append((HeimatBridge.A, json.dumps({"type": "config", "send_ms": 90})))
        with _Capture():
            kind, data = link.recv()
        self.assertEqual(kind, "config")
        self.assertEqual(data["send_ms"], 90)

    def test_ohne_bridge_keine_steuerpakete(self):
        import radio
        with _Capture():
            link = radio.ESPNowLink(b"")
        link._esp.inbox.append((self.STRANGER, json.dumps({"type": "imu_calibrate"})))
        with _Capture():
            self.assertIsNone(link.recv())


class KalibrierDauer(_FrischerNvs):
    """duration_ms kommt per Funk -- Unsinn darf weder werfen noch ticks_add
    ueberlaufen lassen (vorher: ValueError aus main() -> Watchdog-Neustart)."""

    def _imu(self):
        import imu_task
        imu = imu_task.IMU.__new__(imu_task.IMU)
        imu._ok = True
        return imu_task, imu

    def test_unsinn_wird_abgelehnt(self):
        _m, imu = self._imu()
        self.assertFalse(imu.start_calibration("abc"))
        self.assertFalse(imu.start_calibration(None))

    def test_grenzen(self):
        m, imu = self._imu()
        utime = sys.modules['utime']
        now = utime.ticks_ms()
        self.assertTrue(imu.start_calibration(10 ** 12))
        self.assertLessEqual(utime.ticks_diff(imu._cal_until, now), m.CAL_MAX_MS + 50)
        self.assertTrue(imu.start_calibration(-5))
        self.assertGreaterEqual(utime.ticks_diff(imu._cal_until, now), m.CAL_MIN_MS - 50)

    def test_kaputtes_steuerpaket_beendet_die_hauptschleife_nicht(self):
        utime = sys.modules['utime']
        clock = {'ms': 0}
        stop = {'n': 0}
        real = (utime.ticks_ms, utime.ticks_us, utime.sleep_ms)
        utime.ticks_ms = lambda: clock['ms']
        utime.ticks_us = lambda: clock['ms'] * 1000

        class Stop(Exception):
            pass

        def sleep_ms(ms):
            clock['ms'] += 10
            stop['n'] += 1
            if stop['n'] > 200:
                raise Stop()
        utime.sleep_ms = sleep_ms
        bridge = HeimatBridge.A
        try:
            with _Capture():
                mod = _load('sender.py', '\nmain()')
                calls = {'n': 0}

                def boom(*a, **k):
                    calls['n'] += 1
                    raise RuntimeError("kaputtes Paket")
                mod.handle_control = boom
                orig = mod.ESPNowLink.__init__
                seen = {}

                def patched(self, bridge_mac):
                    orig(self, bridge_mac)
                    seen['link'] = self
                    self._esp.inbox.append((bridge, json.dumps({"type": "bridge_hello"})))
                    self._esp.inbox.append((bridge, json.dumps(
                        {"type": "imu_calibrate", "duration_ms": "abc"})))
                mod.ESPNowLink.__init__ = patched
                try:
                    mod.main()
                except Stop:
                    pass
                finally:
                    mod.ESPNowLink.__init__ = orig   # Klasse ist modulweit geteilt
        finally:
            utime.ticks_ms, utime.ticks_us, utime.sleep_ms = real
        self.assertGreaterEqual(calls['n'], 1)
        frames = [m for _, m in seen['link']._esp.sent
                  if isinstance(m, (bytes, bytearray)) and len(m) == frame.SIZE]
        self.assertGreater(len(frames), 5, "Sender ist nach dem Paket stehen geblieben")


class PeerStoreAltlast(_FrischerNvs):
    """Nach "Karts zuruecksetzen" holte die Migration beim naechsten Boot
    die MAC aus dem alten Einzel-Schluessel kart_mac zurueck (Phase 70)."""

    OLD = b'\x11\x22\x33\x44\x55\x66'

    def test_migration_uebernimmt_alten_schluessel(self):
        mpstub.esp32.NVS._store[("rasicross", "kart_mac")] = self.OLD
        _mod, b, _stdin = _bridge()
        self.assertEqual(list(b.karts), [self.OLD])

    def test_reset_karts_bleibt_nach_neustart_leer(self):
        mpstub.esp32.NVS._store[("rasicross", "kart_mac")] = self.OLD
        _mod, b, stdin = _bridge()
        stdin.lines.append('{"type":"reset_karts"}\n')
        with _Capture():
            b._handle_usb()
        _mod2, b2, _stdin2 = _bridge()
        self.assertEqual(list(b2.karts), [])


if __name__ == '__main__':
    unittest.main()
