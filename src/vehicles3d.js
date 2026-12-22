// ============================================================
//  vehicles3d.js — die Fahrzeugmodelle des 3D-Viewers
//
//  RasiCross (tiefergelegter Renn-Rasentraktor) und CrossKart
//  (Rohrrahmen mit Kaefig, Heckmotor), komplett aus Code gebaut:
//  keine Modelldateien, nichts nachzuladen.
//
//  Achsen wie bei hochgeladenen Modellen: vorne = +X, oben = +Y,
//  rechts = +Z. Masse in Metern, die Reifen stehen auf y = 0.
//
//  Ein Fahrzeug ist eine Gruppe mit EINEM Mesh je Werkstoff (Name =
//  Werkstoff): rund zehn Draw-Calls, egal aus wie vielen Teilen es
//  besteht. Reine Geometrie ohne DOM/WebGL, laeuft auch unter node:test.
// ============================================================
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

const DEFAULT_PAINT = '#3aa0e8';   // PALETTE[0] aus kart-roster.js

const MATERIALS = {
  paint:  { color: DEFAULT_PAINT, roughness: 0.5 },                      // Kart-Farbe
  trim:   { color: 0xf4f6f8, roughness: 0.55 },                         // Streifen, Startnummernfelder
  steel:  { color: 0x8f99a8, roughness: 0.45, metalness: 0.25 },        // Rahmen, Achsen, Lenker
  alloy:  { color: 0xd3d9e1, roughness: 0.32, metalness: 0.35 },        // Felgen, Auspuff, Motorgehaeuse
  black:  { color: 0x2b3039, roughness: 0.75 },                         // Sitz, Kunststoff, Motorblock
  rubber: { color: 0x1d2026, roughness: 0.95 },                         // Reifen
  accent: { color: 0xffc233, roughness: 0.5 },                          // Federn, Gurte
  lamp:   { color: 0xfff4d6, roughness: 0.3, emissive: 0xffe7a3, emissiveIntensity: 0.55 },
  tail:   { color: 0xff4438, roughness: 0.4, emissive: 0xff2418, emissiveIntensity: 0.6 },
};

// ── Geometrie-Werkzeug ─────────────────────────────────────
// Punkte sind [x, y, z]. Alles entsteht aus einer Funktion: skin() zieht
// eine Haut ueber eine Folge von Querschnitten.

const vec = (p) => new THREE.Vector3(p[0], p[1], p[2]);

// Dreiecke -> Geometrie. Entartete Dreiecke haben keine Normale und fliegen
// raus; das Vorzeichen des Volumens dreht den Koerper richtig herum.
function solid(triangles, creaseDeg) {
  const keep = [];
  let volume = 0;
  for (const [a, b, c] of triangles) {
    const A = vec(a), n = vec(b).sub(A).cross(vec(c).sub(A));
    if (n.lengthSq() < 1e-14) continue;
    volume += A.dot(n);
    keep.push([a, b, c]);
  }
  const pos = keep.flatMap(([a, b, c]) => (volume < 0 ? [a, c, b] : [a, b, c])).flat();
  const geo = new THREE.BufferGeometry();
  // toCreasedNormals fasst Ecken im Raster 0,01 zusammen. In Metern waere das
  // 1 cm und wuerde duenne Rohre verschmelzen, deshalb kurz in cm rechnen.
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos.map((v) => v * 100), 3));
  return toCreasedNormals(geo, creaseDeg * Math.PI / 180).scale(0.01, 0.01, 0.01);
}

// Deckel auf einen Ring. Nach Index sortiert behalten die Dreiecke den
// Umlaufsinn des Rings (gilt fuer jeden einfachen Linienzug).
function lid(ring) {
  const n = newell(ring).map(Math.abs);
  const drop = n.indexOf(Math.max(...n));
  const flat = ring.map((p) => new THREE.Vector2(...p.filter((_, k) => k !== drop)));
  return THREE.ShapeUtils.triangulateShape(flat, [])
    .map((t) => t.sort((a, b) => a - b).map((i) => ring[i]));
}

function newell(ring) {
  const n = [0, 0, 0];
  ring.forEach((p, i) => {
    const q = ring[(i + 1) % ring.length];
    for (let k = 0; k < 3; k++) n[k] += (p[(k + 1) % 3] - q[(k + 1) % 3]) * (p[(k + 2) % 3] + q[(k + 2) % 3]);
  });
  const len = Math.hypot(...n) || 1;
  return n.map((c) => c / len);
}

// Haut ueber Querschnitte: jeder Ring hat gleich viele Punkte und ist
// geschlossen. Mit loop schliesst sich auch die Folge der Ringe (Reifen).
function skin(rings, { crease = 35, loop = false } = {}) {
  const tri = [];
  const seq = loop ? rings.concat([rings[0]]) : rings;
  for (let i = 0; i + 1 < seq.length; i++) {
    const A = seq[i], B = seq[i + 1];
    for (let j = 0; j < A.length; j++) {
      const k = (j + 1) % A.length;
      tri.push([A[j], B[j], B[k]], [A[j], B[k], A[k]]);
    }
  }
  if (!loop) {
    tri.push(...lid(rings[0]), ...lid(rings[rings.length - 1]).map(([a, b, c]) => [a, c, b]));
  }
  return solid(tri, crease);
}

// Linienzug mit gerundeten Ecken; cut = Abstand vom Eck, in dem die Rundung
// beginnt (eine Zahl oder je Ecke eine).
function fillet(points, cut, { closed = false, steps = 4 } = {}) {
  const n = points.length;
  return points.flatMap((p, i) => {
    if (!closed && (i === 0 || i === n - 1)) return [p];
    const c = Array.isArray(cut) ? cut[i] : cut;
    const toward = (q) => {
      const t = Math.min(c / Math.hypot(...q.map((v, k) => v - p[k])), 0.49);
      return p.map((v, k) => v + (q[k] - v) * t);
    };
    const a = toward(points[(i + n - 1) % n]), b = toward(points[(i + 1) % n]);
    return Array.from({ length: steps + 1 }, (_, s) => {
      const t = s / steps, u = 1 - t;
      return p.map((v, k) => u * u * a[k] + 2 * u * t * v + t * t * b[k]);
    });
  });
}

// Weiche Kurve (Catmull-Rom) durch Stuetzpunkte beliebiger Dimension.
function smooth(points, per = 3) {
  const last = points.length - 1, out = [];
  for (let i = 0; i < last; i++) {
    const a = points[Math.max(0, i - 1)], b = points[i], c = points[i + 1], d = points[Math.min(last, i + 2)];
    for (let s = 0; s < per; s++) {
      const t = s / per;
      out.push(b.map((_, k) => b[k] + 0.5 * t * (c[k] - a[k]
        + t * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + t * (3 * (b[k] - c[k]) + d[k] - a[k])))));
    }
  }
  return [...out, points[last]];
}

// Normalen einer Seitenansicht [[x, y], ...], links vom Weg.
const sideNormals = (line) => line.map((_, i) => {
  const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(a[1] - b[1]) / l, (b[0] - a[0]) / l];
});

// Runder Querschnitt entlang eines Wegs; radius als Zahl oder je Punkt. Der
// Rahmen wird parallel mitgefuehrt, damit sich das Rohr nicht verdreht.
// closed nur fuer ebene Schleifen (dort geht der Rahmen auf).
function sweep(path, radius, { sides = 8, closed = false } = {}) {
  const P = path.map(vec), n = P.length;
  const tangent = (i) => {
    const a = closed ? P[(i + n - 1) % n] : P[Math.max(0, i - 1)];
    const b = closed ? P[(i + 1) % n] : P[Math.min(n - 1, i + 1)];
    return b.clone().sub(a).normalize();
  };
  let t = tangent(0);
  const abs = [Math.abs(t.x), Math.abs(t.y), Math.abs(t.z)];
  const u = new THREE.Vector3().setComponent(abs.indexOf(Math.min(...abs)), 1).cross(t).normalize();
  const turn = new THREE.Quaternion();
  const rings = P.map((p, i) => {
    const next = tangent(i);
    u.applyQuaternion(turn.setFromUnitVectors(t, next));
    t = next;
    const w = t.clone().cross(u);
    const r = Array.isArray(radius) ? radius[i] : radius;
    return Array.from({ length: sides }, (_, j) => {
      const a = 2 * Math.PI * j / sides;
      return p.clone().addScaledVector(u, r * Math.cos(a)).addScaledVector(w, r * Math.sin(a)).toArray();
    });
  });
  return skin(rings, { crease: 360 / sides + 6, loop: closed });
}

// Gebogenes Rohr durch Eckpunkte.
const tube = (points, r, { bend = 0.06, sides = 8, closed = false } = {}) =>
  sweep(fillet(points, bend, { closed, steps: 4 }), r, { sides, closed });

const rod = (a, b, r, sides = 8) => sweep([a, b], r, { sides });

// Drehteil von a nach b: profile = [[Weg ab a, Radius], ...].
function turned(a, b, profile, sides = 12) {
  const A = vec(a), dir = vec(b).sub(A).normalize();
  return sweep(profile.map(([s]) => A.clone().addScaledVector(dir, s).toArray()), profile.map(([, r]) => r), { sides });
}

// Drehteil um die Z-Achse (Raeder): geschlossenes Profil [[Radius, z], ...].
function lathe(profile, segments, crease = 40) {
  const rings = profile.map(([r, z]) => Array.from({ length: segments }, (_, j) => {
    const a = 2 * Math.PI * j / segments;
    return [r * Math.cos(a), r * Math.sin(a), z];
  }));
  return skin(rings, { crease, loop: true });
}

function coil(a, b, R, r, turns) {
  const A = vec(a), axis = vec(b).sub(A), dir = axis.clone().normalize();
  const u = new THREE.Vector3(1, 0, 0).cross(dir).normalize(), w = dir.clone().cross(u);
  const n = turns * 10;
  const path = Array.from({ length: n + 1 }, (_, i) => {
    const f = 2 * Math.PI * i / 10;
    return A.clone().addScaledVector(axis, i / n)
      .addScaledVector(u, R * Math.cos(f)).addScaledVector(w, R * Math.sin(f)).toArray();
  });
  return sweep(path, r, { sides: 5 });
}

// Rumpf entlang X. Schnitt: [x, yUnten, yOben, halbeBreiteUnten,
// halbeBreiteOben, RundungOben, RundungUnten].
function hull(sections, crease = 35) {
  return skin(sections.map(([x, y0, y1, w0, w1, r1, r0 = 0.01]) =>
    fillet([[w0, y0], [w1, y1], [-w1, y1], [-w0, y0]], [r0, r1, r1, r0], { closed: true, steps: 5 })
      .map(([z, y]) => [x, y, z])), { crease });
}

// Quader um den Ursprung (x, y, z); round rundet alle Kanten.
function block(sx, sy, sz, round = 0) {
  const ring = (x, inset) => fillet(
    [[1, -1], [1, 1], [-1, 1], [-1, -1]].map(([z, y]) => [z * (sz / 2 - inset), y * (sy / 2 - inset)]),
    Math.max(round - inset, 0), { closed: true, steps: round ? 3 : 1 }).map(([z, y]) => [x, y, z]);
  if (!round) return skin([ring(-sx / 2, 0), ring(sx / 2, 0)]);
  const edge = [0, 30, 60, 90].map((d) => d * Math.PI / 180)
    .map((a) => [sx / 2 - round * (1 - Math.sin(a)), round * (1 - Math.cos(a))]);
  return skin([...edge.map(([x, i]) => ring(x, i)).reverse(), ...edge.map(([x, i]) => ring(-x, i))], { crease: 50 });
}

// Ebenes Blech aus einem Umriss.
function sheet(outline, thickness, corner = 0.02) {
  const n = newell(outline), ring = fillet(outline, corner, { closed: true, steps: 3 });
  return skin([-0.5, 0.5].map((s) => ring.map((p) => p.map((c, k) => c + n[k] * s * thickness))));
}

// Geformtes Blech quer zur Fahrtrichtung: Seitenansicht line = [[x, y], ...]
// von vorne ueber oben nach hinten, Aussenkanten nach innen gerundet.
function pressed(line, halfWidth, thickness, edge) {
  const inward = sideNormals(line);
  const off = (d) => line.map(([x, y], i) => [x + inward[i][0] * d, y + inward[i][1] * d]);
  const ring = (z, d) => [...off(d), ...off(d + thickness).reverse()].map(([x, y]) => [x, y, z]);
  const lip = [0, 30, 60, 85].map((g) => g * Math.PI / 180)
    .map((a) => [halfWidth - edge * (1 - Math.sin(a)), edge * (1 - Math.cos(a))]);
  return skin([...lip.map(([z, d]) => ring(-z, d)).reverse(), ...lip.map(([z, d]) => ring(z, d))], { crease: 40 });
}

// Aufgesetzter Streifen entlang einer Seitenansicht (Weg von hinten nach
// vorne), 3 mm ueber der Flaeche.
function stripe(line, z0, z1) {
  const up = sideNormals(line);
  return skin(line.map(([x, y], i) => [[0.003, z0], [0.003, z1], [-0.008, z1], [-0.008, z0]]
    .map(([d, z]) => [x + up[i][0] * d, y + up[i][1] * d, z])));
}

// Schalensitz von der Knie- zur Oberkante. Schnitt: [x, y, halbe Breite,
// Hoehe der Seitenwangen].
function shell(sections, t = 0.025) {
  const rows = smooth(sections), down = sideNormals(rows);
  return skin(rows.map(([x, y, w, h], i) =>
    fillet([[-w, h], [-w, -t], [w, -t], [w, h], [w - t, h], [w - 2.4 * t, 0], [2.4 * t - w, 0], [t - w, h]],
      0.018, { closed: true, steps: 2 }).map(([z, d]) => [x - down[i][0] * d, y - down[i][1] * d, z])), { crease: 50 });
}

function at(geo, x, y, z, rx = 0, ry = 0, rz = 0) {
  return geo.applyMatrix4(new THREE.Matrix4()
    .makeRotationFromEuler(new THREE.Euler(rx, ry, rz)).setPosition(x, y, z));
}

// Spiegelbild fuer die linke Seite. Spiegeln kehrt den Umlaufsinn um, deshalb
// tauschen je Dreieck zwei Ecken den Platz.
function mirrored(geo) {
  const g = geo.clone();
  for (const name of ['position', 'normal']) {
    const a = g.attributes[name].array;
    for (let i = 0; i < a.length; i += 9) {
      for (let k = 0; k < 3; k++) [a[i + 3 + k], a[i + 6 + k]] = [a[i + 6 + k], a[i + 3 + k]];
      for (let k = 2; k < 9; k += 3) a[i + k] = -a[i + k];
    }
  }
  return g;
}

// Sammelt Teile je Werkstoff. pair() legt das linke Gegenstueck gleich mit an.
function createKit() {
  const parts = {};
  const add = (material, ...geos) => { (parts[material] = parts[material] || []).push(...geos); };
  const pair = (material, ...geos) => { add(material, ...geos, ...geos.map(mirrored)); };
  const finish = () => {
    const group = new THREE.Group();
    for (const [name, geos] of Object.entries(parts)) {
      const mesh = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshStandardMaterial(MATERIALS[name]));
      mesh.name = name;
      group.add(mesh);
    }
    return group;
  };
  return { add, pair, finish };
}

// ── Raeder ─────────────────────────────────────────────────
// Ein Radpaar: rechts gebaut (Aussenseite = +Z), links gespiegelt. R ist der
// Radius samt Profil, die Nabe sitzt also auf y = R.
function wheels({ pair }, { x, z, R, W, rim, tread, face }) {
  const put = (geo) => geo.translate(x, R, z);
  const lugs = { chevron: 0.016, knobs: 0.015, ribs: 0 }[tread];
  const Rt = R - lugs;
  const half = [[Rt, 0.10], [Rt - 0.003, 0.26], [Rt - 0.012, 0.39], [Rt - 0.032, 0.47],
    [(Rt + rim) / 2 + 0.01, 0.50], [rim + 0.020, 0.45], [rim - 0.004, 0.38]];
  if (tread === 'ribs') half.splice(0, 2, [Rt, 0.085], [Rt - 0.010, 0.105], [Rt - 0.010, 0.155], [Rt - 0.001, 0.175], [Rt - 0.003, 0.29]);
  pair('rubber', put(lathe([...half, ...half.map(([r, w]) => [r, -w]).reverse()].map(([r, w]) => [r, w * W]), 30, 50)));

  // Stollenreihe: n gleiche Bloecke rundum, shift = Versatz in Teilungen.
  // Die aeusserste Ecke liegt genau auf R, sonst stuende das Rad im Boden.
  const studs = (n, sx, sz, off, skew, lean, shift) => {
    const stud = at(block(sx, lugs + 0.03, sz), 0, R, off * W, lean, skew, 0), p = stud.attributes.position;
    let far = 0;
    for (let i = 0; i < p.count; i++) far = Math.max(far, Math.hypot(p.getX(i), p.getY(i)));
    stud.translate(0, R - far, 0);
    for (let i = 0; i < n; i++) pair('rubber', put(stud.clone().rotateZ(Math.PI + 2 * Math.PI * (i + shift) / n)));
  };
  if (tread === 'chevron') {
    studs(15, 0.024, W * 0.54, 0.225, 0.62, 0.17, 0);
    studs(15, 0.024, W * 0.54, -0.225, -0.62, -0.17, 0.5);
  } else if (tread === 'knobs') {
    studs(17, 0.042, W * 0.24, 0, 0, 0, 0);
    studs(17, 0.040, W * 0.20, 0.33, 0, 0.32, 0.5);
    studs(17, 0.040, W * 0.20, -0.33, 0, -0.32, 0.5);
  }

  const ring = (list) => put(lathe(list.map(([r, w]) => [r * rim, w * W]), 30));
  const around = (n, make) => Array.from({ length: n }, (_, i) => put(make().rotateZ(2 * Math.PI * i / n + Math.PI / 2)));
  if (face === 'disc') {            // gelochte Stahlfelge
    pair('alloy', ring([[0, 0.24], [0.34, 0.24], [0.42, 0.13], [0.80, 0.19], [0.90, 0.40], [1.07, 0.47], [1.07, 0.42], [0.98, 0.36], [0.98, -0.40], [0, -0.40]]));
    pair('black', ...around(5, () => turned([rim * 0.61, 0, W * 0.10], [rim * 0.61, 0, W], [[0, rim * 0.13], [W * 0.075, rim * 0.13]], 10)));
    pair('steel', put(turned([0, 0, W * 0.2], [0, 0, W], [[0, rim * 0.24], [W * 0.10, rim * 0.24], [W * 0.14, rim * 0.16]], 12)));
  } else {                          // Speichenfelge, dunkler Grund
    pair('black', ring([[0, 0.02], [0.97, 0.02], [0.97, -0.40], [0, -0.40]]));
    pair('alloy', ring([[0.96, 0.0], [0.91, 0.38], [1.06, 0.46], [1.06, 0.41], [0.99, 0.0]]),
      ...around(6, () => at(block(rim * 0.74, rim * 0.20, W * 0.10), rim * 0.57, 0, W * 0.25, 0, -0.16)),
      put(turned([0, 0, 0], [0, 0, W], [[0, rim * 0.30], [W * 0.24, rim * 0.30], [W * 0.29, rim * 0.20]], 14)));
  }
}

// Lenkrad: Mitte, Richtung der Lenksaeule (zum Fahrer), Radius.
function steeringWheel({ add }, centre, axis, R) {
  const c = vec(centre), n = vec(axis).normalize();
  const u = new THREE.Vector3(0, 0, 1), w = n.clone().cross(u);
  const on = (a, r) => c.clone().addScaledVector(u, r * Math.cos(a)).addScaledVector(w, r * Math.sin(a)).toArray();
  add('black', sweep(Array.from({ length: 28 }, (_, i) => on(2 * Math.PI * i / 28, R)), 0.014, { sides: 7, closed: true }));
  add('alloy', ...[0, 1, 1.5].map((f) => rod(centre, on(Math.PI * f, R), 0.009, 6)));
  add('black', turned(c.clone().addScaledVector(n, -0.02).toArray(), c.clone().add(n).toArray(), [[0, 0.03], [0.03, 0.03], [0.036, 0.022]], 12));
}

// Startnummernfeld: weisse Scheibe mit dunklem Rand, n = Blickrichtung.
function roundel({ pair }, centre, n, r) {
  const c = vec(centre), d = vec(n).normalize();
  const from = c.clone().addScaledVector(d, -0.01).toArray(), to = c.clone().add(d).toArray();
  pair('black', turned(from, to, [[0, r * 1.12], [0.013, r * 1.12]], 26));
  pair('trim', turned(from, to, [[0, r], [0.016, r]], 26));
}

// Telemetrie-Sender mit Antenne; p = Mitte der Unterseite.
function sender({ add }, [x, y, z]) {
  add('black', at(block(0.085, 0.036, 0.060, 0.006), x, y + 0.018, z), rod([x - 0.028, y + 0.03, z], [x - 0.028, y + 0.27, z], 0.0045, 6));
  add('accent', at(block(0.030, 0.004, 0.030), x + 0.015, y + 0.037, z));
}

// ── RasiCross ──────────────────────────────────────────────
// Rasentraktor in Rennausfuehrung: tief, ohne Maehwerk, Motorhaube mit
// Kuehlergrill vorne, Sitz auf dem Kotfluegelblech ueber der Hinterachse.
function rasicross(kit) {
  const { add, pair } = kit;

  wheels(kit, { x: -0.56, z: 0.405, R: 0.235, W: 0.21, rim: 0.112, tread: 'chevron', face: 'disc' });
  wheels(kit, { x: 0.64, z: 0.42, R: 0.175, W: 0.14, rim: 0.088, tread: 'ribs', face: 'disc' });

  // Fahrgestell
  pair('steel', at(block(1.72, 0.045, 0.03), 0.04, 0.215, 0.16));
  add('black', at(block(1.66, 0.014, 0.33), 0.02, 0.243, 0));
  add('steel', at(block(0.05, 0.045, 0.60), 0.64, 0.182, 0), rod([0.545, 0.165, -0.31], [0.545, 0.165, 0.31], 0.009, 6));
  pair('steel', rod([0.64, 0.12, 0.305], [0.64, 0.245, 0.305], 0.019), rod([0.64, 0.175, 0.30], [0.64, 0.175, 0.37], 0.016),
    rod([0.64, 0.155, 0.305], [0.545, 0.165, 0.305], 0.010, 6));
  add('black', at(block(0.24, 0.17, 0.36, 0.03), -0.56, 0.235, 0));
  pair('steel', rod([-0.56, 0.235, 0.12], [-0.56, 0.235, 0.33], 0.024));

  // Motor unter der Haube
  add('black', at(block(0.42, 0.20, 0.34, 0.02), 0.50, 0.335, 0));
  for (let i = 0; i < 5; i++) pair('alloy', at(block(0.17, 0.010, 0.075), 0.52, 0.275 + i * 0.022, 0.20));

  // Haube
  const hood = smooth([
    [0.055, 0.385, 0.700, 0.232, 0.205, 0.07],
    [0.085, 0.372, 0.722, 0.240, 0.214, 0.07],
    [0.250, 0.362, 0.722, 0.242, 0.214, 0.07],
    [0.450, 0.352, 0.705, 0.240, 0.210, 0.07],
    [0.640, 0.344, 0.672, 0.234, 0.202, 0.07],
    [0.780, 0.340, 0.632, 0.226, 0.190, 0.07],
    [0.860, 0.338, 0.594, 0.214, 0.176, 0.06],
    [0.900, 0.340, 0.560, 0.200, 0.162, 0.05],
    [0.912, 0.350, 0.540, 0.186, 0.150, 0.04],
  ].map((row) => [...row, 0.01]), 2);
  add('paint', hull(hood));
  pair('trim', stripe(hood.slice(2, -1).map(([x, , top]) => [x, top]), 0.028, 0.078));
  roundel(kit, [0.475, 0.518, 0.2295], [0, 0.09, 1], 0.090);
  for (let i = 0; i < 4; i++) pair('black', at(block(0.020, 0.125, 0.012), 0.155 + i * 0.048, 0.530, 0.2305, -0.085, 0, -0.30));

  // Front: Grill, Scheinwerfer, Rammbuegel
  add('black', at(block(0.02, 0.165, 0.29, 0.008), 0.910, 0.442, 0));
  for (let i = 0; i < 4; i++) add('alloy', at(block(0.012, 0.009, 0.25), 0.921, 0.378 + i * 0.022, 0));
  pair('alloy', turned([0.90, 0.488, 0.098], [2, 0.488, 0.098], [[0, 0.041], [0.030, 0.041], [0.030, 0.034]], 18));
  pair('lamp', turned([0.90, 0.488, 0.098], [2, 0.488, 0.098], [[0, 0.034], [0.030, 0.034], [0.037, 0.022]], 18));
  add('steel', tube([[0.985, 0.165, 0.23], [0.985, 0.305, 0.23], [0.985, 0.305, -0.23], [0.985, 0.165, -0.23]], 0.016, { closed: true, bend: 0.05 }));
  pair('steel', rod([0.86, 0.215, 0.16], [0.985, 0.215, 0.16], 0.014));

  // Armaturen und Lenkung
  add('black', hull([[-0.045, 0.30, 0.640, 0.150, 0.130, 0.04], [-0.020, 0.27, 0.690, 0.185, 0.165, 0.05], [0.070, 0.25, 0.712, 0.212, 0.190, 0.06]]));
  add('steel', rod([0.02, 0.655, 0], [-0.135, 0.805, 0], 0.017));
  steeringWheel(kit, [-0.140, 0.810, 0], [-0.155, 0.150, 0], 0.150);
  for (const z of [-0.055, 0.055]) {
    add('steel', turned([-0.03, 0.575, z], [-1, 0.575, z], [[0, 0.040], [0.024, 0.040]], 16));
    add('trim', turned([-0.03, 0.575, z], [-1, 0.575, z], [[0, 0.032], [0.027, 0.032]], 16));
  }

  // Trittbretter mit Seitenbuegel
  pair('black', at(block(0.62, 0.012, 0.29), 0.065, 0.178, 0.315));
  for (let i = 0; i < 6; i++) pair('steel', at(block(0.018, 0.010, 0.20), -0.14 + i * 0.082, 0.187, 0.325));
  pair('steel', tube([[-0.265, 0.215, 0.15], [-0.265, 0.195, 0.475], [0.395, 0.195, 0.475], [0.395, 0.215, 0.15]], 0.017, { bend: 0.07 }));

  // Heck: Kotfluegelblech, Rueckwand, Buegel, Licht
  const deck = fillet([[-0.238, 0.262], [-0.262, 0.520], [-0.60, 0.530], [-0.862, 0.522], [-0.930, 0.372]], [0, 0.10, 0.1, 0.09, 0], { steps: 5 });
  add('paint', pressed(deck, 0.530, 0.016, 0.030));
  pair('trim', stripe(deck.filter(([x]) => x < -0.65).reverse(), 0.028, 0.078));
  add('black', turned([-0.52, 0.51, -0.40], [-0.52, 1, -0.40], [[0, 0.040], [0.040, 0.040], [0.048, 0.030]], 16));
  sender(kit, [-0.76, 0.535, -0.40]);
  add('black', at(block(0.50, 0.225, 0.50, 0.02), -0.565, 0.385, 0));
  add('steel', tube([[-0.80, 0.235, 0.17], [-0.985, 0.265, 0.19], [-0.985, 0.265, -0.19], [-0.80, 0.235, -0.17]], 0.016, { bend: 0.06 }));
  pair('tail', at(block(0.016, 0.040, 0.100, 0.006), -0.917, 0.425, 0.410, 0, 0, -0.42));

  // Sitz
  add('black', at(block(0.26, 0.05, 0.24), -0.555, 0.548, 0));
  add('black', shell([[-0.325, 0.592, 0.150, 0.010], [-0.350, 0.600, 0.185, 0.020], [-0.450, 0.584, 0.208, 0.050], [-0.600, 0.574, 0.216, 0.080],
    [-0.690, 0.615, 0.216, 0.100], [-0.735, 0.715, 0.210, 0.085], [-0.768, 0.850, 0.192, 0.055], [-0.788, 0.930, 0.150, 0.025], [-0.794, 0.952, 0.095, 0.010]]));
  add('trim', at(block(0.010, 0.140, 0.200, 0.004), -0.786, 0.800, 0, 0, 0, 0.24));

  // Auspuff: rechts neben der Haube hochgezogen
  add('alloy', tube([[0.54, 0.320, 0.20], [0.72, 0.320, 0.285], [0.72, 0.840, 0.285], [0.665, 0.900, 0.285]], 0.019, { bend: 0.05, sides: 10 }),
    turned([0.72, 0.415, 0.285], [0.72, 2, 0.285], [[0, 0.022], [0.015, 0.036], [0.225, 0.036], [0.240, 0.022]], 14));
}

// ── CrossKart ──────────────────────────────────────────────
// Einsitzer mit Rohrrahmen und Kaefig, Doppelquerlenker mit Federbeinen,
// Motor hinter dem Fahrer, Antrieb hinten.
function crosskart(kit) {
  const { add, pair } = kit;
  const FA = 0.92, RA = -0.80;      // Vorder-, Hinterachse

  wheels(kit, { x: FA, z: 0.62, R: 0.255, W: 0.18, rim: 0.135, tread: 'knobs', face: 'spokes' });
  wheels(kit, { x: RA, z: 0.60, R: 0.265, W: 0.25, rim: 0.135, tread: 'knobs', face: 'spokes' });

  // Rahmen
  const r = 0.019;
  const post = [-0.34, 0.62, 0.37], roofR = [-0.37, 1.215, 0.25], roofF = [0.10, 1.175, 0.245], dash = [0.52, 0.53, 0.29];
  pair('steel',
    tube([[1.10, 0.20, 0.13], [0.66, 0.155, 0.19], [0.40, 0.145, 0.325], [-0.34, 0.145, 0.335], [-0.64, 0.16, 0.22], [-1.08, 0.21, 0.20]], r),
    tube([[1.10, 0.36, 0.13], [0.70, 0.46, 0.215], dash], r),
    tube([dash, roofF, roofR], r, { bend: 0.09 }),
    tube([dash, [0.10, 0.445, 0.40], post], r, { bend: 0.12 }),
    rod([0.40, 0.145, 0.325], dash, r),
    rod([0.12, 0.145, 0.33], [0.10, 0.45, 0.392], r),
    tube([[-0.39, 1.19, 0.24], [-1.08, 0.50, 0.21], [-1.08, 0.21, 0.20]], r, { bend: 0.08 }),
    rod(post, [-1.08, 0.48, 0.21], r),
    rod([-0.72, 0.55, 0.29], [-0.72, 0.86, 0.225], r));
  add('steel',
    tube([[-0.34, 0.145, 0.335], post, roofR, [-0.37, 1.215, -0.25], [-0.34, 0.62, -0.37], [-0.34, 0.145, -0.335]], 0.021, { bend: 0.10 }),
    rod([0.10, 1.175, -0.245], roofF, r), rod([0.52, 0.53, -0.29], dash, r),
    rod([-0.345, 0.62, -0.365], [-0.37, 1.17, 0.235], r),
    rod([-1.08, 0.50, -0.21], [-1.08, 0.50, 0.21], r), rod([-1.08, 0.21, -0.20], [-1.08, 0.21, 0.20], r),
    tube([[1.08, 0.20, 0.13], [1.38, 0.215, 0.17], [1.38, 0.215, -0.17], [1.08, 0.20, -0.13]], 0.017),
    tube([[1.08, 0.36, 0.13], [1.38, 0.335, 0.15], [1.38, 0.335, -0.15], [1.08, 0.36, -0.13]], 0.017));
  add('black', sheet([[1.08, 0.18, 0.12], [0.40, 0.135, 0.32], [-0.34, 0.135, 0.33], [-0.34, 0.135, -0.33], [0.40, 0.135, -0.32], [1.08, 0.18, -0.12]], 0.008));

  // Verkleidung
  const nose = smooth([
    [1.325, 0.240, 0.315, 0.060, 0.045, 0.030, 0.02],
    [1.300, 0.215, 0.350, 0.115, 0.090, 0.045, 0.03],
    [1.200, 0.190, 0.402, 0.155, 0.130, 0.060, 0.03],
    [1.000, 0.175, 0.465, 0.190, 0.165, 0.070, 0.03],
    [0.780, 0.165, 0.535, 0.225, 0.205, 0.080, 0.03],
    [0.580, 0.165, 0.605, 0.275, 0.250, 0.085, 0.03],
    [0.500, 0.200, 0.628, 0.285, 0.258, 0.085, 0.03],
  ].reverse(), 2);
  add('paint', hull(nose));
  pair('trim', stripe(nose.slice(0, -2).map(([x, , top]) => [x, top]), 0.022, 0.066));
  add('black', hull([[0.440, 0.44, 0.605, 0.245, 0.225, 0.07], [0.505, 0.40, 0.620, 0.262, 0.240, 0.08]]));
  // Seitenblech zwischen unterem Rahmenrohr und Tuerrohr
  const sill = smooth([[0.425, 0.160, 0.338], [0.10, 0.160, 0.362], [-0.325, 0.160, 0.350]], 5);
  const belt = smooth([[0.535, 0.500, 0.312], [0.10, 0.425, 0.414], [-0.325, 0.585, 0.386]], 5);
  pair('paint', skin(sill.map((a, i) => [a, belt[i], belt[i], a].map(([x, y, z], k) => [x, y, k < 2 ? z : z - 0.010]))));
  roundel(kit, [-0.13, 0.330, 0.3855], [-0.05, -0.12, 1], 0.090);
  const roof = smooth([
    [-0.490, 1.257, 1.265, 0.185, 0.182, 0.003], [-0.470, 1.254, 1.267, 0.238, 0.233, 0.005], [-0.410, 1.248, 1.264, 0.268, 0.262, 0.007],
    [-0.250, 1.234, 1.252, 0.274, 0.267, 0.008], [-0.050, 1.216, 1.234, 0.272, 0.265, 0.008], [0.110, 1.192, 1.208, 0.262, 0.256, 0.007],
    [0.180, 1.176, 1.189, 0.232, 0.227, 0.005], [0.205, 1.170, 1.179, 0.180, 0.177, 0.003],
  ].map((row) => [...row, 0.003]), 2);
  add('paint', hull(roof));
  pair('trim', stripe(roof.slice(1, -1).map(([x, , top]) => [x, top]), 0.026, 0.082));

  // Cockpit
  add('black', shell([[0.160, 0.252, 0.150, 0.020], [0.020, 0.214, 0.185, 0.070], [-0.120, 0.202, 0.195, 0.110], [-0.198, 0.250, 0.200, 0.130],
    [-0.236, 0.400, 0.205, 0.130], [-0.268, 0.600, 0.212, 0.115], [-0.294, 0.750, 0.165, 0.080], [-0.314, 0.880, 0.135, 0.060], [-0.322, 0.930, 0.085, 0.020]]));
  pair('accent', skin([[-0.120, 0.212], [-0.186, 0.258], [-0.222, 0.405], [-0.254, 0.600], [-0.281, 0.765]]
    .map(([x, y]) => [[x + 0.012, y + 0.006, 0.045], [x + 0.012, y + 0.006, 0.090], [x, y, 0.090], [x, y, 0.045]])));
  add('steel', rod([0.47, 0.53, 0], [0.245, 0.605, 0], 0.014));
  steeringWheel(kit, [0.235, 0.608, 0], [-0.225, 0.075, 0], 0.128);

  // Radaufhaengung
  const arms = (hub, inner, rr) => inner.map((p) => rod(p, hub, rr, 6));
  pair('steel',
    ...arms([FA, 0.185, 0.525], [[1.06, 0.195, 0.14], [0.76, 0.165, 0.18]], 0.013),
    ...arms([FA, 0.330, 0.515], [[1.03, 0.365, 0.15], [0.79, 0.420, 0.20]], 0.012),
    rod([0.80, 0.265, 0.16], [0.83, 0.260, 0.53], 0.009, 6),
    ...arms([RA, 0.190, 0.470], [[-0.50, 0.165, 0.27], [-1.04, 0.205, 0.20]], 0.015),
    ...arms([RA, 0.350, 0.460], [[-0.58, 0.420, 0.30], [-1.04, 0.430, 0.215]], 0.013),
    rod([RA, 0.265, 0.10], [RA, 0.265, 0.52], 0.020));
  pair('black', at(block(0.06, 0.20, 0.045, 0.01), FA, 0.257, 0.530), at(block(0.07, 0.21, 0.045, 0.01), RA, 0.270, 0.478));
  for (const [low, top] of [[[FA, 0.205, 0.440], [0.87, 0.490, 0.195]], [[RA, 0.215, 0.405], [-0.72, 0.700, 0.258]]]) {
    pair('alloy', rod(low, top, 0.014));
    const lerp = (f) => low.map((v, k) => v + (top[k] - v) * f);
    pair('black', turned(lerp(0.52), top, [[0, 0.022], [0.14, 0.022]], 10));
    pair('accent', coil(lerp(0.20), lerp(0.88), 0.036, 0.0075, 6));
  }

  // Motor, Luftfilter, Auspuff
  add('alloy', at(block(0.34, 0.22, 0.34, 0.03), -0.66, 0.315, 0));
  add('black', at(block(0.19, 0.26, 0.31, 0.015), -0.575, 0.520, 0, 0, 0, 0.30));
  for (let i = 0; i < 5; i++) add('alloy', at(block(0.205, 0.010, 0.325), -0.553 - i * 0.0105, 0.450 + i * 0.034, 0, 0, 0, 0.30));
  add('paint', at(block(0.17, 0.05, 0.27, 0.015), -0.622, 0.668, 0, 0, 0, 0.30));
  pair('alloy', turned([RA, 0.265, 0.02], [RA, 0.265, 1], [[0, 0.055], [0.10, 0.055], [0.125, 0.030]], 14));
  add('steel', turned([RA, 0.265, -0.150], [RA, 0.265, 0], [[0, 0.095], [0.010, 0.095]], 22));
  add('black', at(block(0.13, 0.13, 0.26, 0.045), -0.475, 0.800, 0, 0, 0, 0.30));
  pair('alloy', tube([[-0.50, 0.74, 0.07], [-0.545, 0.62, 0.07], [-0.60, 0.56, 0.07]], 0.026, { bend: 0.04 }));
  sender(kit, [-0.90, 0.560, -0.215]);
  pair('alloy', tube([[-0.70, 0.545, 0.055], [-0.83, 0.520, 0.055], [-0.86, 0.400, 0.055], [-0.95, 0.375, 0.12]], 0.016, { bend: 0.04 }));
  add('alloy', tube([[-0.93, 0.378, 0.10], [-1.00, 0.370, 0.27], [-1.06, 0.390, 0.30]], 0.021, { bend: 0.05 }),
    turned([-1.03, 0.378, 0.298], [-1.35, 0.470, 0.298], [[0, 0.024], [0.025, 0.055], [0.255, 0.055], [0.275, 0.030], [0.310, 0.030]], 16));
  add('tail', at(block(0.022, 0.034, 0.200, 0.006), -0.474, 1.238, 0));
}

// ── API ────────────────────────────────────────────────────
const MODELS = { rasicross, crosskart };

// Kart-Farbe -> #rrggbb. Der Roster laesst #rgb bis #rrggbbaa zu, three.js
// versteht nur 3 und 6 Stellen und warnt sonst bei jedem Aufruf.
function paintHex(color) {
  let hex = typeof color === 'string' && /^#[0-9a-f]{3,8}$/i.test(color) ? color.slice(1) : '';
  if (hex.length === 3 || hex.length === 4) hex = hex.slice(0, 3).replace(/./g, '$&$&');
  return hex.length === 6 || hex.length === 8 ? '#' + hex.slice(0, 6) : DEFAULT_PAINT;
}

// Lackiert in der Kart-Farbe. Streifen und Startnummernfelder sind weiss,
// auf hellem Lack (Kontrast unter 2) dunkel.
function paintVehicle(vehicle, color) {
  const colorOf = (name) => vehicle.children.find((m) => m.name === name).material.color;
  const { r, g, b } = colorOf('paint').set(paintHex(color));      // linear
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  colorOf('trim').set(1.05 / (luminance + 0.05) < 2 ? MATERIALS.black.color : MATERIALS.trim.color);
}

// Neues Fahrzeug mit eigenen Geometrien und Materialien; der Aufrufer gibt
// sie frei. Unbekannter Typ -> RasiCross.
function buildVehicle(type, color) {
  const kit = createKit();
  (Object.hasOwn(MODELS, type) ? MODELS[type] : rasicross)(kit);
  const vehicle = kit.finish();
  paintVehicle(vehicle, color);
  return vehicle;
}

export default { buildVehicle, paintVehicle };
