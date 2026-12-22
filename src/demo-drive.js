// ============================================================
//  demo-drive.js — Fahrdynamik der Demo-Karts (rein, testbar)
// ============================================================
import RasiDrift from './drift.js';

// Messwerte eines Demo-Karts an der Stelle `angle` (Radiant) der Runde.
// t = Demo-Zeit in s, rollDeg = Rollwinkel, den die App dem Kart gerade
// zuschreibt, rand = Zufall in [0, 1).
function demoMotion(angle, t, pace, rollDeg, rand) {
  const curvature = Math.abs(Math.cos(angle * 2));
  const speed = Math.max(0, (72 - 40 * curvature + 6 * Math.sin(t * 0.3 + angle) + rand() * 4) * pace);
  const rpm = Math.max(800, 4500 + 4200 * Math.abs(Math.sin(t * 0.45 + angle)) - 3000 * curvature + 300 * Math.sin(t * 2.1));
  const gx = 0.6 * Math.sin(t * 1.9 + angle) + 0.08 * (rand() - 0.5);
  const gy = (2.1 - 1.2 * curvature) * Math.sin(angle * 2 + 0.2) + 0.15 * (rand() - 0.5);
  // Erdbeschleunigung: ohne sie las die App jede Kurve als 90 Grad
  // Schraeglage, und die Demo-Karts lagen die halbe Runde umgekippt.
  const gz = 1 + 0.04 * (rand() - 0.5);
  // Gierrate passend zu Kurve und Tempo, mal etwas mehr, mal weniger: so
  // wechselt die Drift-Anzeige zwischen Grip, Drift und Schieben.
  const lat = RasiDrift.tiltCompLatG(gy, rollDeg);
  const yaw = Math.sign(lat) * RasiDrift.expectedYawRate(lat, speed) * (1 + 0.3 * Math.sin(angle * 5));
  return { speed, rpm, gx, gy, gz, yaw };
}

export default { demoMotion };
