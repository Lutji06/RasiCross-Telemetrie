// ============================================================
//  RasiCross -- data-backup.js  (Export/Import/Reset aller Daten)
//  Bis Phase 67 hiess die Datei recording.js und trug zusaetzlich
//  Mitschnitt und Replay; beides ist in Phase 68 entfallen. Geblieben
//  ist die Datensicherung als JSON -- nach dem Rueckbau der einzige
//  Weg, Rennen aus der App zu holen. Nur Deklarationen auf Top-Level.
// ============================================================
import { rcAlert, rcConfirm, rcToast,
         exportPayload, importPayload, clearSavedData } from './rasicross.js';

// Die Sicherung ist derselbe Stand, den die App speichert (store.js) --
// frueher eine eigene, kuerzere Feldliste: Kalibrierung, Motorstunden,
// Statistik sowie Namen/Farben der Karts fehlten darin, und der Import
// uebernahm Strecke, Start/Ziel und Sektoren nicht.
function exportAll() {
  const blob = new Blob([JSON.stringify(exportPayload(), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `rasicross_v96_${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  rcToast('Export erstellt');
}
function importAll(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const d = JSON.parse(reader.result);
      if (!await rcConfirm('Aktuelle Daten überschreiben?', 'Importieren', 'Importieren', true)) return;
      // Schreibt den Stand und sperrt weiteres Speichern bis zum Neuladen;
      // loadData() uebernimmt danach Migration und Pausieren laufender Rennen.
      importPayload(d);
      location.reload();
    } catch (e) {
      const quota = e && (e.name === 'QuotaExceededError' || e.code === 22);
      rcAlert('Import fehlgeschlagen:\n' + (quota
        ? 'Die Sicherung ist zu groß für den lokalen Speicher.'
        : (e && e.message ? e.message : e)));
    }
  };
  reader.readAsText(file);
}
async function resetAll() {
  if (!await rcConfirm('Alle Daten unwiderruflich löschen?', 'Zurücksetzen', 'Löschen', true)) return;
  clearSavedData();
  location.reload();
}

export { exportAll, importAll, resetAll };
