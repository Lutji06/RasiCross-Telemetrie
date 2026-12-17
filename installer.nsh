; ============================================================
;  RasiCross Telemetry – Custom NSIS Installer Script
;  Installiert den CP210x-USB-Treiber (Silicon Labs) automatisch.
;  Ein CH340-Treiber wird nicht mitgeliefert -- Boards mit CH340 brauchen
;  den Treiber vom Hersteller (Windows 10/11 bringt ihn meist schon mit).
; ============================================================

!macro customInstall
  DetailPrint "Installiere ESP32 USB-Treiber..."

  ; ── CP2102 / CP2104 Treiber (Silicon Labs) ───────────────
  IfFileExists "$INSTDIR\resources\drivers\CP210xVCPInstaller_x64.exe" cp_found cp_skip
  cp_found:
    DetailPrint "  › CP210x Treiber wird installiert..."
    ExecWait '"$INSTDIR\resources\drivers\CP210xVCPInstaller_x64.exe" /S' $0
    IntCmp $0 0 cp_ok cp_ok cp_fail
    cp_ok:
      DetailPrint "  ✓ CP210x Treiber installiert (Code: $0)"
      Goto cp_done
    cp_fail:
      DetailPrint "  ! CP210x Treiber: Fehlercode $0 (evtl. bereits vorhanden)"
  cp_skip:
  cp_done:

  DetailPrint "ESP32 USB-Treiber Schritt abgeschlossen."
!macroend

!macro customUnInstall
  ; Treiber beim Deinstallieren NICHT entfernen
  ; (könnten von anderen Geräten gebraucht werden)
!macroend
