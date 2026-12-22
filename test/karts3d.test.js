import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import K from '../src/karts3d.js';

const close = (a, b, eps) => Math.abs(a - b) <= (eps == null ? 1e-9 : eps);

test('exports the pure-helper api', () => {
  for (const n of ['pitchFromG', 'rollFromG', 'yawIntegrate', 'gViewReducer',
                   'computeAutoFitScale', 'kartModelYawReducer', 'driftArrowSpec',
                   'resolveRollRad', 'rolloverGlowAlpha']) {
    assert.equal(typeof K[n], 'function', `missing ${n}`);
  }
});

test('pitchFromG: stillstand (g=0,0,0) -> 0 rad', () => {
  assert.equal(K.pitchFromG(0, 0, 0), 0);
});

test('pitchFromG: pure forward G -> +pi/2; gravity-only -> 0; sign symmetric', () => {
  // gx=1, gy=0, gz=0  ->  atan2(1, sqrt(0+0)) = +pi/2
  assert.ok(close(K.pitchFromG(1, 0, 0), Math.PI / 2, 1e-9));
  // gravity-only at rest: gx=0, gy=0, gz=1  -> 0
  assert.equal(K.pitchFromG(0, 0, 1), 0);
  // -gx -> -pi/2
  assert.ok(close(K.pitchFromG(-1, 0, 0), -Math.PI / 2, 1e-9));
});

test('rollFromG: pure lateral G -> +pi/2; sign symmetric; gravity-only -> 0', () => {
  assert.ok(close(K.rollFromG(0, 1, 0), Math.PI / 2, 1e-9));
  assert.ok(close(K.rollFromG(0, -1, 0), -Math.PI / 2, 1e-9));
  assert.equal(K.rollFromG(0, 0, 1), 0);
});

test('resolveRollRad: fusionierter rollDeg wenn endlich, sonst rollFromG-Fallback', () => {
  // 30 deg -> pi/6 rad, ignoriert Accel
  assert.ok(close(K.resolveRollRad(30, 0, 1, 0), Math.PI / 6, 1e-9));
  // negative Grad
  assert.ok(close(K.resolveRollRad(-45, 0, 0, 1), -Math.PI / 4, 1e-9));
  // fehlend/NaN -> Fallback rollFromG(gx,gy,gz)
  assert.ok(close(K.resolveRollRad(undefined, 0, 1, 0), Math.PI / 2, 1e-9));
  assert.ok(close(K.resolveRollRad(NaN, 0, -1, 0), -Math.PI / 2, 1e-9));
  // Fallback im Stillstand -> 0
  assert.equal(K.resolveRollRad(null, 0, 0, 1), 0);
});

test('rolloverGlowAlpha: 0 wenn nicht over; pulst in [0.25,0.60] wenn over', () => {
  assert.equal(K.rolloverGlowAlpha(false, 1234), 0);
  for (const t of [0, 90, 180, 500, 1000, 4321]) {
    const a = K.rolloverGlowAlpha(true, t);
    assert.ok(a >= 0.25 - 1e-9 && a <= 0.60 + 1e-9, `alpha ${a} out of range @t=${t}`);
  }
  // nicht-endliches t -> als 0 behandelt -> 0.25 + 0.35*0.5 = 0.425
  assert.ok(close(K.rolloverGlowAlpha(true, NaN), 0.425, 1e-9));
});

test('yawIntegrate: dt-scaling + dps->rad; wraps into [-pi, pi]', () => {
  // 90 deg/s for 1000 ms -> +pi/2 rad
  assert.ok(close(K.yawIntegrate(0, 90, 1000), Math.PI / 2, 1e-9));
  // accumulating: pi/2 + (90 dps * 1000 ms) -> pi  (boundary)
  assert.ok(close(K.yawIntegrate(Math.PI / 2, 90, 1000), Math.PI, 1e-9));
  // wrap: large positive accumulation stays bounded
  const w = K.yawIntegrate(Math.PI - 0.01, 90 * 0.5, 1000); // adds pi/4
  assert.ok(w <= Math.PI && w >= -Math.PI, `wrap out of range: ${w}`);
  // zero rate -> identity
  assert.equal(K.yawIntegrate(0.3, 0, 50), 0.3);
  // NaN inputs -> caller's prev (no NaN propagation)
  assert.equal(K.yawIntegrate(0.5, NaN, 100), 0.5);
  assert.equal(K.yawIntegrate(0.5, 90, NaN), 0.5);
});

test('gViewReducer: toggle, set, invalid fallback -> 2d', () => {
  assert.equal(K.gViewReducer('2d', 'toggle'), '3d');
  assert.equal(K.gViewReducer('3d', 'toggle'), '2d');
  assert.equal(K.gViewReducer('2d', 'set:3d'), '3d');
  assert.equal(K.gViewReducer('3d', 'set:2d'), '2d');
  // garbage current -> clamp to '2d', then toggle -> '3d'
  assert.equal(K.gViewReducer('xxx', 'toggle'), '3d');
  // unknown action -> identity (after clamp)
  assert.equal(K.gViewReducer('3d', 'noop'), '3d');
  assert.equal(K.gViewReducer(undefined, 'noop'), '2d');
});

test('computeAutoFitScale: normal case scales bbox diagonal to target', () => {
  // bbox 2x2x2 -> diagonal sqrt(12) ≈ 3.4641; target = 4 -> scale ≈ 1.1547
  const s = K.computeAutoFitScale(2, 2, 2, 4);
  assert.ok(close(s, 4 / Math.sqrt(12), 1e-9), `expected ~${4 / Math.sqrt(12)}, got ${s}`);
  // 1x1x1 diagonal sqrt(3); target = sqrt(3) -> scale = 1
  assert.ok(close(K.computeAutoFitScale(1, 1, 1, Math.sqrt(3)), 1, 1e-9));
  // Primitive default target = sqrt(2² + 0.4² + 1.2²) = sqrt(5.6) ≈ 2.37
  const target = Math.sqrt(4 + 0.16 + 1.44);
  // bbox 1x1x1 -> scale = target / sqrt(3)
  assert.ok(close(K.computeAutoFitScale(1, 1, 1, target), target / Math.sqrt(3), 1e-9));
});

test('computeAutoFitScale: degenerate (zero) and NaN inputs -> 1', () => {
  assert.equal(K.computeAutoFitScale(0, 0, 0, 4), 1);
  assert.equal(K.computeAutoFitScale(NaN, 2, 2, 4), 1);
  assert.equal(K.computeAutoFitScale(2, 2, 2, NaN), 1);
  assert.equal(K.computeAutoFitScale(-1, 2, 2, 4), 1);  // negative -> degenerate
  assert.equal(K.computeAutoFitScale(2, 2, 2, 0), 1);    // zero target -> degenerate
});

test('kartModelYawReducer: next / prev with wrap', () => {
  assert.equal(K.kartModelYawReducer(0,   'next'), 90);
  assert.equal(K.kartModelYawReducer(90,  'next'), 180);
  assert.equal(K.kartModelYawReducer(180, 'next'), 270);
  assert.equal(K.kartModelYawReducer(270, 'next'), 0);   // wrap
  assert.equal(K.kartModelYawReducer(0,   'prev'), 270); // wrap
  assert.equal(K.kartModelYawReducer(90,  'prev'), 0);
  assert.equal(K.kartModelYawReducer(180, 'prev'), 90);
  assert.equal(K.kartModelYawReducer(270, 'prev'), 180);
});

test('kartModelYawReducer: set:N actions, clamp invalid current, unknown action -> identity', () => {
  assert.equal(K.kartModelYawReducer(0,   'set:90'),  90);
  assert.equal(K.kartModelYawReducer(0,   'set:180'), 180);
  assert.equal(K.kartModelYawReducer(0,   'set:270'), 270);
  assert.equal(K.kartModelYawReducer(180, 'set:0'),   0);
  // invalid current clamps to 0 before action
  assert.equal(K.kartModelYawReducer(45,  'next'),    90);
  assert.equal(K.kartModelYawReducer(45,  'set:180'), 180);
  // unknown action returns clamped current
  assert.equal(K.kartModelYawReducer(90,  'noop'),    90);
  assert.equal(K.kartModelYawReducer('xx', 'noop'),   0);
  assert.equal(K.kartModelYawReducer(undefined, 'next'), 90);
});

test('driftArrowSpec: n/a / fehlend / null / NaN -> unsichtbar', () => {
  assert.equal(K.driftArrowSpec('n/a', 1, 5).visible, false);
  assert.equal(K.driftArrowSpec(undefined, 1, 5).visible, false);
  assert.equal(K.driftArrowSpec('grip', null, 5).visible, false);
  assert.equal(K.driftArrowSpec('grip', NaN, 5).visible, false);
});

test('driftArrowSpec: grip & understeer -> unsichtbar (kein Rotations-Ueberschuss)', () => {
  assert.equal(K.driftArrowSpec('grip', 1, 5).visible, false);
  assert.equal(K.driftArrowSpec('grip', 1.05, 5).visible, false);
  assert.equal(K.driftArrowSpec('understeer', 0.5, 5).visible, false);
});

test('driftArrowSpec: oversteer sichtbar, Laenge ~ |index-1|, amber', () => {
  const small = K.driftArrowSpec('oversteer', 1.3, 5);
  const big   = K.driftArrowSpec('oversteer', 1.8, 5);
  assert.equal(small.visible, true);
  assert.equal(small.color, 0xffa336);
  assert.ok(big.length > small.length, `${big.length} !> ${small.length}`);
});

test('driftArrowSpec: severity auf SEV_MAX (index 2) geclamped', () => {
  const at2   = K.driftArrowSpec('oversteer', 2, 5).length;   // |2-1| = 1 = SEV_MAX
  const above = K.driftArrowSpec('oversteer', 10, 5).length;  // auf SEV_MAX geklemmt
  assert.equal(at2, above);
});

test('driftArrowSpec: dirSign folgt dem Vorzeichen der Gierrate', () => {
  assert.equal(K.driftArrowSpec('counter', 1.5, -5).dirSign, -1);
  assert.equal(K.driftArrowSpec('counter', 1.5, 5).dirSign, 1);
  assert.equal(K.driftArrowSpec('counter', 1.5, 5).color, 0xff5470);
});

// -- Fahrzeug-Lage --
// Modelle schauen nach +X (rechts = +Z). Messpunkte am Modell, danach wird
// in Weltkoordinaten geprueft: vorne = -Z, rechts = +X, oben = +Y.
const deg = (d) => d * Math.PI / 180;

function rigWith(object, headingDeg) {
  const rig = K.createRig();
  K.setRigModel(rig, object, headingDeg || 0);
  return rig;
}

// Flaches Kreuz: Spitze vorne/hinten/rechts/links, liegt auf dem Boden.
function cross() {
  const g = new THREE.Group();
  const at = {};
  for (const [name, x, z] of [['front', 1, 0], ['rear', -1, 0], ['right', 0, 1], ['left', 0, -1]]) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.01, 0.01));
    m.position.set(x, 0.005, z);
    g.add(m);
    at[name] = m;
  }
  return { g, at };
}

function worldPos(rig, obj) {
  rig.yaw.updateMatrixWorld(true);
  return obj.getWorldPosition(new THREE.Vector3());
}

test('Lage: Beschleunigen hebt die Nase, rechts und links bleiben gleich hoch', () => {
  const { g, at } = cross();
  const rig = rigWith(g);
  K.poseRig(rig, K.pitchFromG(0.5, 0, 1), 0, 0);
  assert.ok(worldPos(rig, at.front).y > worldPos(rig, at.rear).y + 0.5);
  assert.ok(close(worldPos(rig, at.right).y, worldPos(rig, at.left).y, 1e-6));
});

test('Lage: positiver Rollwinkel senkt die rechte Seite (wie der 2D-Horizont)', () => {
  const { g, at } = cross();
  const rig = rigWith(g);
  K.poseRig(rig, 0, 0, deg(30));
  assert.ok(worldPos(rig, at.right).y < worldPos(rig, at.left).y - 0.5);
  assert.ok(close(worldPos(rig, at.front).y, worldPos(rig, at.rear).y, 1e-6));
});

test('Lage: die Front zeigt in Ruhe nach -Z und dreht bei positiver Gierrate nach links', () => {
  const { g, at } = cross();
  const rig = rigWith(g);
  K.poseRig(rig, 0, 0, 0);
  assert.ok(close(worldPos(rig, at.front).z, -1, 1e-6));
  K.poseRig(rig, 0, deg(90), 0);
  assert.ok(close(worldPos(rig, at.front).x, -1, 1e-6));   // rechts ist +X
});

test('Lage: auch nach einer halben Drehung hebt Beschleunigen die Nase', () => {
  const { g, at } = cross();
  const rig = rigWith(g);
  K.poseRig(rig, deg(20), deg(180), 0);
  assert.ok(worldPos(rig, at.front).y > worldPos(rig, at.rear).y + 0.5);
});

test('Ausrichtung: ein quer hochgeladenes Modell nickt nach der Korrektur laengs', () => {
  // Front des Modells liegt auf +Z statt +X; 90 Grad drehen sie nach vorne.
  const { g, at } = cross();
  const rig = rigWith(g, 90);
  K.poseRig(rig, deg(20), 0, 0);
  assert.ok(close(worldPos(rig, at.right).z, -Math.cos(deg(20)), 0.01));   // 'right' = +Z, ist jetzt vorne
  assert.ok(worldPos(rig, at.right).y > worldPos(rig, at.left).y + 0.5);
});

test('G-Pfeil: vorwaerts im Kart-Rahmen bleibt vorwaerts, wenn das Kart gedreht steht', () => {
  const { g, at } = cross();
  const rig = rigWith(g);
  const tip = new THREE.Object3D();
  tip.position.set(0, 0, -1);
  rig.yaw.add(tip);                       // so haengen G- und Drift-Pfeil
  K.poseRig(rig, 0, deg(130), 0);
  const a = worldPos(rig, tip), b = worldPos(rig, at.front);
  assert.ok(close(a.x, b.x, 0.01) && close(a.z, b.z, 0.01), `Pfeil ${a.x},${a.z} vs Front ${b.x},${b.z}`);
});

function lowestY(rig) {
  rig.yaw.updateMatrixWorld(true);
  let min = Infinity;
  const v = new THREE.Vector3();
  rig.model.traverse((o) => {
    if (!o.isMesh) return;
    const p = o.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) min = Math.min(min, v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).y);
  });
  return min;
}

test('Bodenkontakt: gekippt taucht das Kart nicht ein und schwebt nicht', () => {
  const box = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 1.2));
  box.position.y = 0.5;
  const rig = rigWith(box);
  for (const [pitch, roll] of [[0, 0], [25, 0], [-25, 0], [0, 40], [10, -60], [0, 90], [0, 180]]) {
    K.poseRig(rig, deg(pitch), deg(77), deg(roll));
    assert.ok(Math.abs(lowestY(rig)) < 1e-6, `Nick ${pitch} Roll ${roll}: tiefster Punkt ${lowestY(rig)}`);
  }
});
