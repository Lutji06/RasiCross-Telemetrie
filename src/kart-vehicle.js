// ============================================================
//  RasiCross — kart-vehicle.js  (Fahrzeugwahl RasiCross/CrossKart)
// ============================================================
//  Ein Segment-Schalter an drei Orten: 3D-Ansicht im Live-Tab,
//  Kart-Einstellungsfenster und Erst-Verbindungs-Dialog. Der Typ lebt im
//  Roster-Meta ({vehicle}, gelesen ueber vehicleFor); der 3D-Viewer holt
//  ihn pro Bild, nach einer Aenderung ist kein Push-Refresh noetig.
//  Nur Deklarationen auf Top-Level — kein Code laeuft beim Laden.
// ============================================================
import RasiKartRoster from './kart-roster.js';

// Fuellt ein leeres .g-view-toggle (auch in einem Kind-Fenster).
function mountVehicleToggle(wrap, onPick) {
  wrap.innerHTML = RasiKartRoster.VEHICLES.map((v) =>
    '<button type="button" data-vehicle="' + v.id + '">' + v.label + '</button>').join('');
  wrap.querySelectorAll('button').forEach((btn) => {
    btn.onclick = () => onPick(btn.dataset.vehicle);
  });
}

// Stellt den Schalter. Darf pro Bild laufen: ohne Aenderung kein DOM-Zugriff.
function showVehicle(wrap, vehicle) {
  if (wrap.dataset.shown === vehicle) return;
  wrap.dataset.shown = vehicle;
  wrap.querySelectorAll('button').forEach((btn) => {
    const on = btn.dataset.vehicle === vehicle;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
}

export { mountVehicleToggle, showVehicle };
