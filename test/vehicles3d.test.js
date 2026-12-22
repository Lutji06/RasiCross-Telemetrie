import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import RasiVehicles3D from '../src/vehicles3d.js';
import RasiKart3D from '../src/karts3d.js';
import RasiKartRoster from '../src/kart-roster.js';

const { buildVehicle, paintVehicle } = RasiVehicles3D;
const TYPES = RasiKartRoster.VEHICLES.map((v) => v.id);

const box = (obj) => new THREE.Box3().setFromObject(obj, true);
const part = (vehicle, name) => vehicle.children.find((m) => m.name === name);

function eachVertex(obj, fn) {
  obj.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  obj.traverse((o) => {
    if (!o.isMesh) return;
    const p = o.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) fn(v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld), o, i);
  });
}

test('RasiCross und CrossKart sind zwei verschiedene Modelle', () => {
  // Faengt einen Roster-Typ ohne eigenes Modell: der faellt sonst still auf
  // den RasiCross zurueck und der Umschalter taete scheinbar nichts.
  const sizes = TYPES.map((t) => box(buildVehicle(t)).getSize(new THREE.Vector3()));
  assert.equal(sizes.length, 2);
  assert.ok(sizes[0].distanceTo(sizes[1]) > 0.2, 'beide Modelle sind gleich gross');
});

test('unbekannter Typ zeigt den RasiCross statt einer leeren Szene', () => {
  const a = box(buildVehicle('gibtsnicht')).getSize(new THREE.Vector3());
  const b = box(buildVehicle('rasicross')).getSize(new THREE.Vector3());
  assert.ok(a.distanceTo(b) < 1e-9);
});

for (const type of TYPES) {
  test(`${type}: steht auf seinen Reifen, nichts haengt tiefer`, () => {
    const vehicle = buildVehicle(type);
    const tyres = box(part(vehicle, 'rubber')).min.y;
    assert.ok(Math.abs(tyres) < 0.005, `Reifen enden bei y=${tyres}`);
    assert.ok(box(vehicle).min.y > tyres - 0.001);
  });

  test(`${type}: Reifen links und rechts gleich weit aussen`, () => {
    const b = box(part(buildVehicle(type), 'rubber'));
    assert.ok(Math.abs(b.min.z + b.max.z) < 1e-6, `links ${b.min.z}, rechts ${b.max.z}`);
  });

  test(`${type}: faehrt vorwaerts nach +X (Ruecklicht hinten)`, () => {
    const vehicle = buildVehicle(type);
    const all = box(vehicle);
    const tail = box(part(vehicle, 'tail')).getCenter(new THREE.Vector3());
    assert.ok(tail.x < all.getCenter(new THREE.Vector3()).x, `Ruecklicht bei x=${tail.x}`);
  });

  test(`${type}: Ecken und Normalen sind endlich, Normalen normiert`, () => {
    // Entartete Dreiecke ergeben NaN-Normalen: die Flaeche wird schwarz.
    eachVertex(buildVehicle(type), (v, mesh, i) => {
      assert.ok(isFinite(v.x) && isFinite(v.y) && isFinite(v.z), `${mesh.name} Ecke ${i}`);
      const n = mesh.geometry.attributes.normal;
      const len = Math.hypot(n.getX(i), n.getY(i), n.getZ(i));
      assert.ok(Math.abs(len - 1) < 1e-3, `${mesh.name} Normale ${i}: Laenge ${len}`);
    });
  });

  test(`${type}: bleibt leicht genug fuer den Boxen-Laptop`, () => {
    const vehicle = buildVehicle(type);
    let triangles = 0;
    for (const m of vehicle.children) triangles += m.geometry.attributes.position.count / 3;
    assert.ok(triangles < 40000, `${triangles} Dreiecke`);
    assert.ok(vehicle.children.length <= 10, `${vehicle.children.length} Draw-Calls`);
  });

  test(`${type}: umgekippt liegt es auf dem Boden`, () => {
    const vehicle = buildVehicle(type);
    const rig = RasiKart3D.createRig();
    RasiKart3D.setRigModel(rig, vehicle, 0);
    for (const [pitch, roll] of [[0, 0], [20, 0], [0, 35], [-15, -50], [0, 90], [0, 180]]) {
      RasiKart3D.poseRig(rig, pitch * Math.PI / 180, 1, roll * Math.PI / 180);
      rig.yaw.updateMatrixWorld(true);
      let low = Infinity;
      eachVertex(rig.yaw, (v) => { low = Math.min(low, v.y); });
      assert.ok(Math.abs(low) < 0.015, `Nick ${pitch} Roll ${roll}: tiefster Punkt ${low}`);
    }
  });

  test(`${type}: Lack traegt die Kart-Farbe, der Rest nicht`, () => {
    const vehicle = buildVehicle(type, '#ff0000');
    assert.equal(part(vehicle, 'paint').material.color.getHexString(), 'ff0000');
    const tyre = part(vehicle, 'rubber').material.color.getHexString();
    paintVehicle(vehicle, '#5ad17a');
    assert.equal(part(vehicle, 'paint').material.color.getHexString(), '5ad17a');
    assert.equal(part(vehicle, 'rubber').material.color.getHexString(), tyre);
  });
}

test('Lack: Kurzform und Alpha aus alten Speicherstaenden, sonst Standardfarbe', () => {
  // isHexColor (kart-roster) laesst #rgb bis #rrggbbaa durch; three.js kennt
  // nur 3 und 6 Stellen und warnt sonst bei jedem Bild in der Konsole.
  const hex = (c) => part(buildVehicle('rasicross', c), 'paint').material.color.getHexString();
  assert.equal(hex('#0f8'), '00ff88');
  assert.equal(hex('#0f8c'), '00ff88');
  assert.equal(hex('#11223380'), '112233');
  assert.equal(hex(undefined), '3aa0e8');
  assert.equal(hex('rot'), '3aa0e8');
});

test('Lack: zwei Fahrzeuge faerben sich nicht gegenseitig um', () => {
  const a = buildVehicle('rasicross', '#ff0000');
  const b = buildVehicle('rasicross', '#00ff00');
  assert.equal(part(a, 'paint').material.color.getHexString(), 'ff0000');
  assert.equal(part(b, 'paint').material.color.getHexString(), '00ff00');
});

test('Streifen bleiben auf jedem Lack sichtbar', () => {
  // Weisse Streifen auf einem weissen oder gelben Kart waeren unsichtbar.
  const contrast = (paint) => {
    const v = buildVehicle('crosskart', paint);
    const lum = (name) => {
      const { r, g, b } = part(v, name).material.color;       // linear
      return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    };
    const a = lum('paint'), b = lum('trim');
    return Math.max(a, b) / Math.min(a, b);
  };
  for (const paint of [...RasiKartRoster.PALETTE, '#ffffff', '#ffe600', '#c8ff3d', '#000000']) {
    assert.ok(contrast(paint) > 1.9, `${paint}: Kontrast ${contrast(paint).toFixed(2)}`);
  }
});

test('Streifen: Umlackieren stellt den Kontrast in beide Richtungen nach', () => {
  const v = buildVehicle('rasicross', '#ffffff');
  const dark = part(v, 'trim').material.color.getHexString();
  paintVehicle(v, '#c0392b');
  assert.notEqual(part(v, 'trim').material.color.getHexString(), dark);
});
