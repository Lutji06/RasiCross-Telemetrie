# ============================================================
#  RasiCross — radio.py  (ESP-NOW Link, Phase 45)
#  Herausgeloest aus sender.py (Phase 45).
#  Funk-Protokoll unveraendert: Binaer-Frame via frame.py,
#  JSON-Steuerpakete, 250-B-Budget.
# ============================================================

import network
import espnow
import ujson
import ubinascii
import utime

try:
    import frame
    _HAS_FRAME = True
except ImportError:
    _HAS_FRAME = False

from config_store import Config, log

# NVS: die gelernte Bridge ueberlebt den Neustart (Kart sendet sofort los,
# statt auf das naechste Hello zu warten).
try:
    import esp32
    _HAS_NVS = True
except ImportError:
    _HAS_NVS = False


def hello_action(host, cur, home, ack_age_ms, grace_ms):
    """Was tun mit einem bridge_hello von `host`? -> "adopt" | "keep".
    cur = aktuelle Bridge, home = gemerkte Heimat-Bridge, ack_age_ms = Zeit
    seit dem letzten von der aktuellen Bridge bestaetigten Paket.
      - noch keine Bridge            -> uebernehmen
      - Hello der Heimat             -> immer zurueckwechseln
      - Hello einer fremden Bridge   -> nur wenn die aktuelle schweigt
    Reine Funktion (unter CPython getestet)."""
    if not host or host == cur:
        return "keep"
    if not cur:
        return "adopt"
    if home and host == home:
        return "adopt"
    return "adopt" if ack_age_ms >= grace_ms else "keep"


class ESPNowLink:
    """Wickelt ESP-NOW Senden und Empfangen ab.
       send(data)  -> True wenn das Paket erfolgreich an die Bridge ging
       recv()      -> (kind, data) Tupel oder None wenn nichts wartet
       mac         -> eigene MAC als String (zum Loggen)
       tx_fail_run -> Anzahl aufeinanderfolgender Sende-Fehler"""

    def __init__(self, bridge_mac):
        # WiFi muss aktiv sein bevor ESP-NOW initialisiert werden kann
        self._sta = network.WLAN(network.STA_IF)
        self._sta.active(True)
        try:
            self._sta.disconnect()
        except Exception:
            pass

        # Modem-Powersave AUS: Seit IDF 5.x (MicroPython >= 1.28) legt das
        # STA-Interface das Funkmodul ohne AP-Verbindung schlafen und
        # verpasst dann eingehende ESP-NOW-Pakete -- Senden geht weiter,
        # aber der Rueckkanal (config/imu_calibrate) stirbt nach kurzer
        # Zeit. PM_NONE haelt den Empfaenger dauerhaft wach.
        try:
            self._sta.config(pm=self._sta.PM_NONE)
            log("init", "WiFi-Powersave aus (PM_NONE)")
        except Exception as e:
            log("init", "WARNUNG: PM_NONE nicht setzbar:", e)

        # Reiner Long-Range-Modus: WIFI_PROTOCOL_LR (8) ohne 11b/g/n.
        # Maximale Reichweite, ~250 kbit/s, immun gegen normalen WLAN-Verkehr.
        try:
            self._sta.config(protocol=8)
            log("init", "Long-Range-Modus aktiv (LR-only)")
        except Exception as e:
            log("init", "WARNUNG: LR-Mode nicht setzbar:", e)

        try:
            self._sta.config(channel=Config.ESPNOW_CHANNEL)
        except Exception:
            pass

        # Maximale Sendeleistung (20 dBm = 100 mW, gesetzliches EU-Maximum)
        try:
            self._sta.config(txpower=Config.WIFI_TX_POWER_DBM)
            log("init", "TX-Power:", Config.WIFI_TX_POWER_DBM, "dBm")
        except Exception:
            pass

        self._esp = espnow.ESPNow()
        self._esp.active(True)

        # ESP-NOW PHY-Rate auf Long-Range stellen — 250 kbit/s,
        # Sensitivitaet ~-129 dBm = maximale Reichweite.
        try:
            self._esp.config(rate=41)  # WIFI_PHY_RATE_LORA_250K (0x29)
        except Exception:
            pass

        # Heimat-Bridge: fest eingetragene MAC (Config) vor der gelernten (NVS).
        self._nvs = None
        if _HAS_NVS:
            try:
                self._nvs = esp32.NVS("rasicross")
            except Exception:
                self._nvs = None
        self._home = bridge_mac or self._load_home()
        bridge_mac = self._home
        self._bridge_mac = bridge_mac
        self._last_ack_ms = utime.ticks_ms()   # letztes bestaetigtes Paket
        self._away_since = None                # seit wann an fremder Bridge
        # Hat die Heimat seit dem Booten geantwortet oder gerufen? Nur dann
        # ist ihr Schweigen ein Zeichen fuer eine getauschte Bridge. Sonst ist
        # sie womoeglich nur noch nicht eingeschaltet -- und das Kart wuerde
        # sich dauerhaft an ein fremdes System an derselben Strecke binden.
        self._home_heard = False
        self._mac_str = ubinascii.hexlify(self._sta.config("mac"), ":").decode()

        # Bridge als Peer registrieren — falls schon bekannt
        if bridge_mac:
            try:
                self._esp.add_peer(bridge_mac)
                log("init", "Bridge-Peer registriert:",
                    ubinascii.hexlify(bridge_mac, ":").decode())
            except Exception as e:
                # Schon registriert oder ungültig — nicht kritisch
                log("init", "add_peer Hinweis:", e)

        self._seq = 0
        self.tx_fail_run = 0

    @property
    def mac(self):
        return self._mac_str

    def _load_home(self):
        if not self._nvs:
            return b""
        try:
            buf = bytearray(6)
            if self._nvs.get_blob("bridge_mac", buf) == 6:
                return bytes(buf)
        except Exception:
            pass
        return b""

    def _save_home(self, mac):
        self._home = mac
        if not self._nvs:
            return
        try:
            self._nvs.set_blob("bridge_mac", mac)
            self._nvs.commit()
            log("config", "Heimat-Bridge gespeichert:",
                ubinascii.hexlify(mac, ":").decode())
        except Exception as e:
            log("config", "NVS save fehler:", e)

    def _on_ack(self):
        """Die aktuelle Bridge hat ein Paket bestaetigt."""
        now = utime.ticks_ms()
        self._last_ack_ms = now
        if self._bridge_mac == self._home:
            self._away_since = None
            self._home_heard = True
        elif not self._home_heard:
            # Heimat seit Boot nie gehoert: an der fremden Bridge senden,
            # aber nicht umziehen (siehe __init__).
            self._away_since = None
        elif self._away_since is None:
            self._away_since = now
        elif utime.ticks_diff(now, self._away_since) >= Config.BRIDGE_REHOME_MS:
            # Lange nur noch an der neuen Bridge, die alte war nach dem Boot
            # da und meldet sich nicht mehr -> Bridge wurde getauscht.
            self._save_home(self._bridge_mac)
            self._away_since = None

    def send(self, data):
        """Schickt data als JSON an die Bridge. Mit Retry."""
        if not self._bridge_mac:
            return False
        # Sequenznummer kommt in den Binaer-Frame (Bridge misst Verlust)
        seq = self._seq
        self._seq = (self._seq + 1) & 0xFFFF
        if not _HAS_FRAME:
            log("link", "FATAL: frame.py fehlt auf dem Kart -- bitte flashen")
            self.tx_fail_run += 1
            return False
        payload = frame.pack(data, seq)

        for attempt in range(Config.SEND_RETRY + 1):
            try:
                ok = self._esp.send(self._bridge_mac, payload, True)
                if ok:
                    self.tx_fail_run = 0
                    self._on_ack()
                    return True
            except Exception as e:
                if attempt == 0:
                    log("link", "send fehler:", e)
            utime.sleep_ms(5)

        self.tx_fail_run += 1
        return False

    def send_json(self, obj):
        """Kleines JSON-Steuerpaket an die Bridge (kein Binaer-Frame).
        Die Bridge reicht JSON vom Kart unveraendert ans Dashboard durch."""
        if not self._bridge_mac:
            return False
        try:
            return bool(self._esp.send(self._bridge_mac, ujson.dumps(obj), True))
        except Exception:
            return False

    def recv(self):
        """Liest ein eingehendes Paket. Gibt (kind, data) zurueck oder None."""
        try:
            host, msg = self._esp.recv(0)
        except Exception:
            return None
        if not msg:
            return None
        try:
            data = ujson.loads(msg)
        except Exception:
            return None
        if not isinstance(data, dict):
            return None      # Nicht-Objekt-JSON (Zahl/Liste/String) -> ignorieren
        kind = data.get("type", "unknown")
        host = bytes(host) if host else b""
        # Steuerpakete (config, imu_calibrate, config_get, ...) nur von der
        # eigenen Bridge. Das trennt Systeme an derselben Strecke und
        # verwirft Fremdgeraete auf Kanal 1. Gegen einen gezielten Angriff
        # hilft es NICHT: die Absender-MAC ist bei ESP-NOW unverschluesselt
        # und laesst sich faelschen (die Bridge-MAC steht in jedem
        # bridge_hello). Echten Schutz gaebe nur eine Signatur/Verschluesselung.
        if kind != "bridge_hello" and (not self._bridge_mac or host != self._bridge_mac):
            log("recv", "Paket von fremdem Absender verworfen:", kind)
            return None
        log("recv", "Paket:", kind)
        # Wenn die Bridge sich meldet und wir noch keine MAC kannten -> lernen
        if kind == "bridge_hello" and host:
            if self._home and host == self._home:
                self._home_heard = True
            age = utime.ticks_diff(utime.ticks_ms(), self._last_ack_ms)
            if hello_action(host, self._bridge_mac, self._home, age,
                            Config.BRIDGE_GRACE_MS) == "adopt":
                self._bridge_mac = host
                self._away_since = None
                self.tx_fail_run = 0
                try:
                    self._esp.add_peer(host)
                except Exception:
                    pass                   # Peer war schon registriert
                log("config", "Bridge-MAC gelernt:",
                    ubinascii.hexlify(host, ":").decode())
                if not self._home:
                    self._save_home(host)  # erste Bridge = Heimat
        return (kind, data)
