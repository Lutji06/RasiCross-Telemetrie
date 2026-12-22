import test from 'node:test';
import assert from 'node:assert/strict';
import RasiDemoDrive from '../src/demo-drive.js';
import RasiAttitude from '../src/attitude.js';
import RasiDrift from '../src/drift.js';

const TICK_S = 0.08;
const LAP_TICKS = 1038;

// Faehrt ein Demo-Kart durch dieselben Module wie telemetry.js.
function drive(pace, laps) {
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let angle = -Math.PI / 2, rollDeg = 0, over = { active: false }, smooth = RasiDrift.smoothInit();
  const seen = { over: 0, drift: {} };
  for (let i = 0; i < LAP_TICKS * laps; i++) {
    angle += (Math.PI * 2 / LAP_TICKS) * pace;
    const m = RasiDemoDrive.demoMotion(angle, i * TICK_S, pace, rollDeg, rand);
    const latAccel = RasiDrift.tiltCompLatG(m.gy, rollDeg);
    smooth = RasiDrift.smoothStep(smooth, RasiDrift.analyze({ yawRate: m.yaw, latAccel, speed: m.speed }));
    rollDeg = RasiAttitude.rollStep(rollDeg, 0, m.gy, m.gz, TICK_S, 0.98);
    over = RasiAttitude.rolloverStep(over, rollDeg, { angleDeg: 75 });
    if (over.active) seen.over++;
    seen.drift[smooth.status] = (seen.drift[smooth.status] || 0) + 1;
  }
  return seen;
}

test('Demo: kein Kart kippt um', () => {
  // Ohne gz haelt die App jede Querbeschleunigung fuer 90 Grad Schraeglage.
  for (const pace of [1.0, 0.985, 0.968]) assert.equal(drive(pace, 3).over, 0, `Pace ${pace}`);
});

test('Demo: die Drift-Anzeige zeigt ueberwiegend Grip, aber auch Drift und Schieben', () => {
  const { drift } = drive(1, 3);
  assert.ok(drift.grip > drift.oversteer && drift.grip > drift.understeer, JSON.stringify(drift));
  assert.ok(drift.oversteer > 0 && drift.understeer > 0, JSON.stringify(drift));
  assert.equal(drift.counter, undefined, 'ein Demo-Kart dreht sich');
});
