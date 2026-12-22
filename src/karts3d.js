// ============================================================
//  karts3d.js — 3D Kart G-Viewer (RasiCross)
//  ESM (Phase 42): three.js kommt als npm-Paket (Tree-Shaking im
//  Vite-Build), GLTFLoader aus three/addons. Pure Helfer + DOM/
//  WebGL-Wrapper als ein Default-Export (frueher window.RasiKart3D).
// ============================================================
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import RasiVehicles3D from './vehicles3d.js';

// ── Pure helpers (testable under node:test) ────────────────

// pitchFromG: atan2(gx, sqrt(gy^2 + gz^2)).
// Returns radians. Stillstand (0,0,0) -> 0 (JS atan2(0,0) === 0).
function pitchFromG(gx, gy, gz) {
  var x = Number(gx) || 0, y = Number(gy) || 0, z = Number(gz) || 0;
  return Math.atan2(x, Math.sqrt(y * y + z * z));
}

// rollFromG: atan2(gy, sqrt(gx^2 + gz^2)).
function rollFromG(gx, gy, gz) {
  var x = Number(gx) || 0, y = Number(gy) || 0, z = Number(gz) || 0;
  return Math.atan2(y, Math.sqrt(x * x + z * z));
}

// resolveRollRad: bevorzugt den fusionierten Rollwinkel (Grad) wenn endlich,
// sonst Fallback auf accel-basiertes rollFromG. Liefert Radiant. Hält update()
// abwaertskompatibel fuer Aufrufer ohne rollDeg.
function resolveRollRad(rollDeg, gx, gy, gz) {
  var d = Number(rollDeg);
  if (isFinite(d)) return d * Math.PI / 180;
  return rollFromG(gx, gy, gz);
}

// rolloverGlowAlpha: Opacity fuer das rote 3D-Umkipp-Boden-Gluehen. 0 wenn
// nicht over; sonst zeit-pulsierend in ~[0.25, 0.60]. Rein/testbar.
function rolloverGlowAlpha(over, tMs) {
  if (!over) return 0;
  var t = Number(tMs) || 0;
  return 0.25 + 0.35 * (0.5 + 0.5 * Math.sin(t / 180));
}

// yawIntegrate: prev + dps * dt/1000 * pi/180, wrapped into (-pi, pi].
// NaN/Inf in dps or dtMs -> returns prev unchanged (no propagation).
function yawIntegrate(prevRad, yawDegPerS, dtMs) {
  var p = Number(prevRad);
  if (!isFinite(p)) p = 0;
  var d = Number(yawDegPerS), t = Number(dtMs);
  if (!isFinite(d) || !isFinite(t)) return p;
  if (d === 0) return p;  // identity: skip wrap to avoid float drift
  var next = p + d * (t / 1000) * (Math.PI / 180);
  // Wrap into [-pi, pi] (both endpoints valid; pi stays pi, not folded to -pi).
  var twoPi = Math.PI * 2;
  // Standard modulo into [0, 2pi), then shift to (-pi, pi].
  next = ((next % twoPi) + twoPi) % twoPi; // now in [0, 2pi)
  if (next > Math.PI) next -= twoPi;        // shift: values above pi become negative
  return next;
}

// gViewReducer: clamp current to '2d'/'3d', then apply action.
// Unknown action -> identity (post-clamp).
function gViewReducer(current, action) {
  var cur = (current === '3d') ? '3d' : '2d';
  if (action === 'toggle') return cur === '2d' ? '3d' : '2d';
  if (action === 'set:2d') return '2d';
  if (action === 'set:3d') return '3d';
  return cur;
}

// computeAutoFitScale: returns the uniform scale factor that fits a
// bounding box of (sx,sy,sz) into a target diagonal. Degenerate inputs
// (NaN, zero, negative) -> 1 (no scaling).
function computeAutoFitScale(sx, sy, sz, targetDiagonal) {
  var x = Number(sx), y = Number(sy), z = Number(sz), t = Number(targetDiagonal);
  if (!isFinite(x) || !isFinite(y) || !isFinite(z) || !isFinite(t)) return 1;
  if (x <= 0 || y <= 0 || z <= 0 || t <= 0) return 1;
  var diag = Math.sqrt(x * x + y * y + z * z);
  if (diag <= 0) return 1;
  return t / diag;
}

// kartModelYawReducer: clamp current to one of {0,90,180,270}, then apply
// action ('next' / 'prev' / 'set:0' / 'set:90' / 'set:180' / 'set:270').
// Invalid current -> 0. Unknown action -> identity (post-clamp).
function kartModelYawReducer(current, action) {
  var c = (current === 90 || current === 180 || current === 270) ? current : 0;
  if (action === 'next') return (c + 90) % 360;
  if (action === 'prev') return (c + 270) % 360;
  if (action === 'set:0')   return 0;
  if (action === 'set:90')  return 90;
  if (action === 'set:180') return 180;
  if (action === 'set:270') return 270;
  return c;
}

// driftArrowSpec: Darstellungs-Parameter fuer den 3D-Drift-Pfeil aus dem
// (geglaetteten) Driftzustand. Rein, wirft nie. Laenge ~ Abweichung vom Grip
// (|index-1|, geklemmt auf SEV_MAX). Sichtbar nur bei oversteer & counter;
// grip/understeer/'n/a'/fehlende Daten -> unsichtbar. Richtung = Vorzeichen der
// gemessenen Gierrate, Farbe je Status.
var DRIFT_3D_COLOR = {
  grip:       0x3ee08a,   // gruen  (wie _zoneColor green)
  oversteer:  0xffa336,   // amber  (wie _zoneColor orange)
  understeer: 0x7aa2f7,   // blau   (wie 2D-Badge --blue)
  counter:    0xff5470    // rot    (wie _zoneColor red)
};
function driftArrowSpec(status, index, yawRate, opts) {
  opts = opts || {};
  var maxLen = Number(opts.maxLen) || 1.6;
  var minLen = Number(opts.minLen) || 0.06;
  var sevMax = Number(opts.sevMax) || 1.0;
  var color = DRIFT_3D_COLOR[status];
  var idx = Number(index);
  // Pfeil zeigt nur Rotations-Ueberschuss / Spin; grip & understeer -> unsichtbar.
  if (color == null || index == null || !isFinite(idx) ||
      (status !== 'oversteer' && status !== 'counter')) {
    return { visible: false, length: 0, dirSign: 0, color: 0xffffff };
  }
  var severity = Math.max(0, Math.min(sevMax, Math.abs(idx - 1)));   // Abweichung vom Grip
  var length = severity / sevMax * maxLen;
  var dirSign = (Number(yawRate) || 0) >= 0 ? 1 : -1;
  return {
    visible: length > 0.05,
    length: Math.max(length, minLen),
    dirSign: dirSign,
    color: color
  };
}

// ── Fahrzeug-Lage ──────────────────────────────────────────
// Achsen im Viewer: vorne = -Z, rechts = +X, oben = +Y. Modelle -- die
// eingebauten wie hochgeladene -- schauen nach +X; MODEL_FRONT dreht sie
// nach vorne. Drei Ebenen:
//   yaw    Gierwinkel; hier haengen auch die Pfeile, die sich auf das
//          Kart beziehen
//   tilt   Nicken, Rollen und Bodenkontakt
//   model  Ausrichtung des Modells selbst
// Frueher steckte die Ausrichtung mit im Gierwinkel. Nick- und Rollachse
// drehten sich dadurch mit: das nach +X schauende Kart kippte beim
// Bremsen zur Seite, egal welche Ausrichtung eingestellt war.
var MODEL_FRONT = Math.PI / 2;

function createRig() {
  var rig = { yaw: new THREE.Group(), tilt: new THREE.Group(), model: new THREE.Group(), ground: [] };
  rig.yaw.add(rig.tilt);
  rig.tilt.add(rig.model);
  return rig;
}

function setRigModel(rig, object, headingDeg) {
  rig.model.clear();
  rig.model.add(object);
  rig.model.rotation.y = MODEL_FRONT + headingDeg * Math.PI / 180;
  rig.model.updateMatrixWorld(true);
  rig.ground = supportPoints(rig.model);
}

// Punkte, auf denen das Modell in irgendeiner Lage aufliegen kann: je
// Richtung der aeusserste Eckpunkt. So prueft poseRig pro Bild hoechstens
// SUPPORT_DIRS Punkte statt aller Ecken.
var SUPPORT_DIRS = 128;
function supportPoints(root) {
  var dirs = [], best = [], i;
  for (i = 0; i < SUPPORT_DIRS; i++) {          // gleichmaessig auf der Kugel (Fibonacci)
    var y = 1 - 2 * (i + 0.5) / SUPPORT_DIRS, r = Math.sqrt(1 - y * y), a = i * 2.399963;
    dirs.push([r * Math.cos(a), y, r * Math.sin(a)]);
    best.push({ d: -Infinity, p: null });
  }
  var toTilt = new THREE.Matrix4(), v = new THREE.Vector3();
  root.traverse(function (o) {
    var pos = o.isMesh && o.geometry && o.geometry.attributes.position;
    if (!pos) return;
    // root haengt direkt unter tilt: bis dorthin rechnen, nicht bis zur Welt.
    toTilt.copy(root.matrixWorld).invert().multiply(o.matrixWorld).premultiply(root.matrix);
    for (var k = 0; k < pos.count; k++) {
      v.fromBufferAttribute(pos, k).applyMatrix4(toTilt);
      for (var j = 0; j < SUPPORT_DIRS; j++) {
        var d = v.x * dirs[j][0] + v.y * dirs[j][1] + v.z * dirs[j][2];
        if (d > best[j].d) { best[j].d = d; best[j].p = [v.x, v.y, v.z]; }
      }
    }
  });
  return best.map(function (b) { return b.p; }).filter(Boolean);
}

// Setzt die Lage (Radiant) und hebt das Kart so an, dass sein tiefster Punkt
// auf dem Boden steht -- sonst versaenken Radheben und Umkippen das halbe
// Fahrzeug in der Bodenplatte. Positives Rollen = Neigung nach rechts, wie
// der Horizont im 2D-G-Meter.
function poseRig(rig, pitch, yaw, roll) {
  rig.yaw.rotation.y = yaw;
  rig.tilt.rotation.set(pitch, 0, -roll, 'YXZ');
  rig.tilt.updateMatrix();
  var e = rig.tilt.matrix.elements, low = Infinity;
  for (var i = 0; i < rig.ground.length; i++) {
    var p = rig.ground[i];
    low = Math.min(low, e[1] * p[0] + e[5] * p[1] + e[9] * p[2]);
  }
  rig.tilt.position.y = isFinite(low) ? -low : 0;
}

// ── DOM/WebGL wrapper (gated by typeof THREE) ──────────────
// All fields prefixed with `_` to mark module-internal state.
var _scene = null;
var _camera = null;
var _renderer = null;
var _canvas = null;
var _rig = null;            // Lage-Ebenen, siehe createRig
var _model = null;          // gezeigtes Modell (eingebaut oder hochgeladen)
var _shown = null;          // was _model ist: 'rasicross', 'crosskart', 'custom'
var _vehicle = { type: 'rasicross', color: undefined };   // Wunsch, siehe setVehicle
var _shownColor;
var _arrow = null;          // G-vector arrow on the floor
var _gzBar = null;          // Gz-glow vertical bar mesh
var _driftArrow = null;     // Drift yaw-rate arrow (Phase 18 -> 3D)
var _floor = null;          // floor plate (tinted red on rollover)
var _rolloverGlow = null;   // red floor ring, pulsing when `over`
var _gScale = 3;
var _pitch = 0;             // rad, EMA-smoothed
var _roll = 0;              // rad, EMA-smoothed
var _yaw = 0;               // rad, integrated
var _lastTickMs = 0;
var _rafId = 0;
var _running = false;
var _disposed = false;
var _failed = false;        // true after init failure (no THREE / no WebGL)
var _curW = 0;              // last-applied canvas size (logical CSS px) + DPR;
var _curH = 0;              // resize is keyed off these, never off the floored
var _curDpr = 1;            // backing-buffer size (see update()).
var _tmpArrowDir = null;    // reused each update() to avoid hot-path allocation

var _EMA_ALPHA = 0.2;
var FIT_DIAGONAL = 2.37;    // m, Raumdiagonale jedes gezeigten Modells
var FLOOR_RADIUS = 1.25;
var FLOOR_COLOR = 0x8a93a6;

// Zone color helper — mirrors the 2D G-meter's green/orange/red bands.
// Thresholds are absolute (1G / 2G), matching the 2D meter's behaviour;
// they intentionally do NOT scale with gScale.
function _zoneColor(magnitude) {
  if (magnitude < 1) return 0x3ee08a;          // --green
  if (magnitude < 2) return 0xffa336;          // --orange
  return 0xff5470;                              // --red
}

// Modell austauschen und das bisherige freigeben. Jedes Modell wird auf
// dieselbe Groesse gebracht (Raumdiagonale FIT_DIAGONAL), mittig gesetzt und
// auf den Boden gestellt, damit alle den Ausschnitt gleich fuellen.
function _showModel(object, headingDeg) {
  _disposeGroup(_model);
  _model = object;
  var bbox = new THREE.Box3().setFromObject(object);
  var size = bbox.getSize(new THREE.Vector3());
  var center = bbox.getCenter(new THREE.Vector3());
  var s = computeAutoFitScale(size.x, size.y, size.z, FIT_DIAGONAL);
  object.scale.setScalar(s);
  object.position.set(-center.x * s, -bbox.min.y * s, -center.z * s);
  object.traverse(function (o) { if (o.isMesh) o.castShadow = o.receiveShadow = true; });
  setRigModel(_rig, object, headingDeg);
}

// Fahrzeug des aktiven Karts (Typ und Farbe). Merkt nur den Wunsch: gebaut
// wird im naechsten sichtbaren Bild, damit weder der App-Start noch ein
// Kart-Wechsel in der 2D-Ansicht darauf wartet. Ein hochgeladenes Modell hat
// Vorrang, die Wahl gilt dann nach dem Zuruecksetzen.
function setVehicle(type, color) {
  _vehicle.type = type;
  _vehicle.color = color;
}

function _syncVehicle() {
  if (_shown === 'custom') return;
  if (_shown !== _vehicle.type) {
    _showModel(RasiVehicles3D.buildVehicle(_vehicle.type, _vehicle.color), 0);
    _shown = _vehicle.type;
  } else if (_shownColor !== _vehicle.color) {
    RasiVehicles3D.paintVehicle(_model, _vehicle.color);
  }
  _shownColor = _vehicle.color;
}

// 'rasicross', 'crosskart' oder 'custom' (hochgeladen); null = noch keins gebaut.
function shownModel() { return _shown; }

// Idempotent. Re-init disposes the previous scene first.
function init(canvasEl, opts) {
  opts = opts || {};
  _gScale = Number(opts.gScale) || 3;
  if (_renderer) { dispose(); }

  try {
    _renderer = new THREE.WebGLRenderer({ canvas: canvasEl, antialias: true, alpha: true });
  } catch (e) {
    _failed = true;
    return false;
  }
  _canvas = canvasEl;
  _curW = canvasEl.clientWidth || 200;
  _curH = canvasEl.clientHeight || 200;
  _curDpr = window.devicePixelRatio || 1;
  _renderer.setPixelRatio(_curDpr);
  _renderer.setSize(_curW, _curH, false);
  _renderer.setClearColor(0x000000, 0);
  _renderer.shadowMap.enabled = true;

  // Blick von rechts hinten: rechts am Kart ist auch rechts im Bild.
  _scene = new THREE.Scene();
  _camera = new THREE.PerspectiveCamera(30, _curW / _curH, 0.1, 50);
  _camera.position.set(3.27, 2.68, 3.27);
  _camera.lookAt(0, 0.3, 0);

  // Per-frame scratch objects, created here so THREE is guaranteed present.
  _tmpArrowDir = new THREE.Vector3();

  // Licht: Himmel/Boden, Hauptlicht von vorne oben mit Schatten und ein
  // Streiflicht von hinten, das dunkle Teile (Reifen, Sitz) vom Grund loest.
  _scene.add(new THREE.HemisphereLight(0xffffff, 0x5a6478, 1.7));
  var key = new THREE.DirectionalLight(0xffffff, 1.5);
  key.position.set(1.2, 4.5, 3.2);
  key.castShadow = true;
  key.shadow.mapSize.set(512, 512);
  key.shadow.radius = 3;
  key.shadow.normalBias = 0.02;
  Object.assign(key.shadow.camera, { left: -1.7, right: 1.7, top: 1.7, bottom: -1.7, near: 2, far: 9 });
  key.shadow.camera.updateProjectionMatrix();
  _scene.add(key);
  var rim = new THREE.DirectionalLight(0xcfe0ff, 1.6);
  rim.position.set(-3, 2.4, -3.5);
  _scene.add(rim);

  // Boden: Scheibe, die ganz in den runden Ausschnitt passt, darauf nur der
  // Schatten. Das durchscheinende Mittelgrau hebt sich auf hellem und auf
  // dunklem Grund ab.
  _floor = new THREE.Mesh(
    new THREE.CircleGeometry(FLOOR_RADIUS, 64),
    new THREE.MeshBasicMaterial({ color: FLOOR_COLOR, transparent: true, opacity: 0.18 })
  );
  _floor.rotation.x = -Math.PI / 2;
  _scene.add(_floor);
  var shade = new THREE.Mesh(new THREE.CircleGeometry(FLOOR_RADIUS, 64), new THREE.ShadowMaterial({ opacity: 0.45 }));
  shade.rotation.x = -Math.PI / 2;
  shade.position.y = 0.004;
  shade.receiveShadow = true;
  _scene.add(shade);

  // Rollover floor glow: roter Ring auf dem Boden, unsichtbar bis `over`.
  _rolloverGlow = new THREE.Mesh(
    new THREE.RingGeometry(0.9, FLOOR_RADIUS, 64),
    new THREE.MeshBasicMaterial({ color: 0xff5470, transparent: true, opacity: 0, side: THREE.DoubleSide })
  );
  _rolloverGlow.rotation.x = -Math.PI / 2;
  _rolloverGlow.position.y = 0.012;
  _rolloverGlow.visible = false;
  _scene.add(_rolloverGlow);

  // Kart: das Modell selbst baut erst das erste sichtbare Bild (_syncVehicle)
  _rig = createRig();
  _scene.add(_rig.yaw);

  // G-vector arrow (origin slightly above floor, default dir +X, length tiny)
  _arrow = new THREE.ArrowHelper(
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 0.01, 0),
    0.01,
    0x3ee08a,
    0.2, 0.12
  );
  _rig.yaw.add(_arrow);

  // Gz-glow vertical bar (right of the kart)
  _gzBar = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.05, 1.0, 16),
    new THREE.MeshBasicMaterial({ color: 0x3ee08a, transparent: true, opacity: 0.7 })
  );
  _gzBar.position.set(1.17, 0.5, 0);
  _gzBar.scale.y = 0.001;
  _scene.add(_gzBar);

  // Drift yaw-rate arrow (raised above the kart, turns with it like _arrow).
  _driftArrow = new THREE.ArrowHelper(
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 1.4, 0),
    0.01,
    0x3ee08a,
    0.2, 0.12
  );
  _driftArrow.visible = false;
  _rig.yaw.add(_driftArrow);

  _disposed = false;
  _lastTickMs = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  try {
    _renderer.render(_scene, _camera);  // one initial frame so the canvas isn't empty
  } catch (e) {
    _failed = true;
    dispose();                 // free the scene/renderer built above
    return false;
  }
  _failed = false;
  return true;
}

// One frame. `imu` = { gx, gy, gz, yaw, dtMs? }. dtMs is computed from the
// internal clock if not supplied.
function update(imu) {
  if (_failed || !_renderer || _disposed) return;
  imu = imu || {};
  var now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  var dt = Number(imu.dtMs);
  if (!isFinite(dt) || dt <= 0) dt = now - _lastTickMs;
  if (dt > 250) dt = 250;  // clamp on long stalls
  _lastTickMs = now;
  // Unsichtbar (anderer Tab, Uebersicht) -> keinen WebGL-Frame rendern.
  if (_renderer.domElement && !_renderer.domElement.offsetWidth) return;

  _syncVehicle();

  var gx = Number(imu.gx) || 0;
  var gy = Number(imu.gy) || 0;
  var gz = Number(imu.gz) || 0;

  var targetPitch = pitchFromG(gx, gy, gz);
  var targetRoll  = resolveRollRad(imu.rollDeg, gx, gy, gz);
  _pitch += (targetPitch - _pitch) * _EMA_ALPHA;
  _roll  += (targetRoll  - _roll)  * _EMA_ALPHA;
  _yaw    = yawIntegrate(_yaw, Number(imu.yaw) || 0, dt);

  poseRig(_rig, _pitch, _yaw, _roll);

  // G-vector on the floor, in kart coordinates: longitudinal Gx -> -Z
  // (forward), lateral Gy -> +X (right).
  var lateralMag = Math.sqrt(gx * gx + gy * gy);
  var lenNorm = Math.min(1, lateralMag / _gScale) * 1.5;
  if (lenNorm < 0.02) {
    _arrow.visible = false;
  } else {
    _arrow.visible = true;
    _tmpArrowDir.set(gy, 0, -gx);
    if (_tmpArrowDir.lengthSq() > 0) _tmpArrowDir.normalize(); else _tmpArrowDir.set(1, 0, 0);
    _arrow.setDirection(_tmpArrowDir);
    _arrow.setLength(lenNorm, 0.2, 0.12);
    _arrow.setColor(_zoneColor(lateralMag));
  }

  // Gz-glow: signed bar.
  var gzMag = Math.abs(gz);
  var scaleY = Math.max(0.001, Math.min(1, gzMag / _gScale));
  _gzBar.scale.y = scaleY;
  _gzBar.position.y = (gz >= 0 ? 0.5 * scaleY : -0.5 * scaleY) + 0.001;
  _gzBar.material.color.setHex(_zoneColor(gzMag));
  _gzBar.material.opacity = 0.3 + 0.6 * scaleY;

  // Drift-Pfeil: gemessene Gierrate-Abweichung. imu.drift = {status,index}
  // aus RasiDrift.analyze; imu.yaw liefert das Vorzeichen (Drehrichtung).
  var dInfo = imu.drift || {};
  var dSpec = driftArrowSpec(dInfo.status, dInfo.index, imu.yaw);
  if (!dSpec.visible) {
    _driftArrow.visible = false;
  } else {
    _driftArrow.visible = true;
    _tmpArrowDir.set(dSpec.dirSign, 0, 0);
    _driftArrow.setDirection(_tmpArrowDir);
    _driftArrow.setLength(dSpec.length, 0.2, 0.12);
    _driftArrow.setColor(dSpec.color);
  }

  // Umkipp-Optik (Szenen-Ebene, schont Custom-Modelle): roter Boden-Glow-Ring
  // + Boden-Toenung, solange `over`.
  var over = !!imu.over;
  if (_rolloverGlow) {
    _rolloverGlow.visible = over;
    _rolloverGlow.material.opacity = rolloverGlowAlpha(over, now);
  }
  if (_floor) {
    _floor.material.color.setHex(over ? 0xff5470 : FLOOR_COLOR);
  }

  // Re-fit if the canvas client size or device pixel ratio changed (cheap
  // check, no listeners). Comparison is against our own last-applied logical
  // size — never the floored backing-buffer size — so a fractional
  // devicePixelRatio (Windows display scaling) cannot trigger a resize on
  // every frame.
  var w = _canvas.clientWidth | 0, h = _canvas.clientHeight | 0;
  var dpr = window.devicePixelRatio || 1;
  if (w && h && (w !== _curW || h !== _curH || dpr !== _curDpr)) {
    _curW = w; _curH = h; _curDpr = dpr;
    _camera.aspect = w / h;
    _camera.updateProjectionMatrix();
    _renderer.setPixelRatio(dpr);
    _renderer.setSize(w, h, false);
  }

  _renderer.render(_scene, _camera);
}

function _loop() {
  if (!_running || _failed) return;
  // The rAF loop is a no-op heartbeat; rendering is driven entirely by
  // consumer-side update() calls (one per telemetry frame). Keeping the
  // chain alive lets future logic hook here (e.g., autonomous pose drift)
  // without churning GPU cycles in the meantime.
  _rafId = (typeof requestAnimationFrame !== 'undefined')
    ? requestAnimationFrame(_loop) : 0;
}

function start() {
  if (_failed || !_renderer || _disposed || _running) return;
  _running = true;
  _lastTickMs = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  if (typeof requestAnimationFrame !== 'undefined') {
    _rafId = requestAnimationFrame(_loop);
  }
}

function stop() {
  _running = false;
  if (_rafId && typeof cancelAnimationFrame !== 'undefined') {
    cancelAnimationFrame(_rafId);
  }
  _rafId = 0;
}

function resetYaw() {
  _yaw = 0;
}

function dispose() {
  stop();
  _disposed = true;
  try {
    if (_renderer && _renderer.dispose) _renderer.dispose();
    if (_scene) {
      _scene.traverse(function (obj) {
        if (obj.geometry && obj.geometry.dispose) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) {
            obj.material.forEach(function (m) { m.dispose && m.dispose(); });
          } else if (obj.material.dispose) {
            obj.material.dispose();
          }
        }
      });
    }
  } catch (e) { /* ignore */ }
  _scene = _camera = _renderer = _canvas = null;
  _rig = _model = _arrow = _gzBar = _driftArrow = null;
  _shown = null;
  _floor = _rolloverGlow = null;
  _tmpArrowDir = null;
}

function isFailed() { return _failed; }

// ── Custom-model API (Phase 12) ────────────────────────────
//
// loadCustomModel(arrayBuffer, headingDeg) -> Promise<{ok, error?}>
// Parses a glTF/GLB binary, wraps any non-MeshStandardMaterial meshes with a
// default standard material so they render under our lighting, then replaces
// the current model (_showModel fits it into the view).
function loadCustomModel(arrayBuffer, headingDeg) {
  return new Promise(function (resolve) {
    if (_failed || _disposed || !_scene) {
      return resolve({ ok: false, error: 'not-initialised' });
    }
    var loader = new GLTFLoader();
    try {
      loader.parse(arrayBuffer, '', function (gltf) {
        try {
          var scene = gltf && gltf.scene ? gltf.scene : null;
          if (!scene) return resolve({ ok: false, error: 'parse-failed' });

          // Material fallback: any Mesh without a proper colored material
          // gets wrapped with a default MeshStandardMaterial so it remains
          // visible under our lights.
          scene.traverse(function (obj) {
            if (obj.isMesh && (!obj.material || !obj.material.color)) {
              if (obj.material && obj.material.dispose) obj.material.dispose();
              obj.material = new THREE.MeshStandardMaterial({ color: 0x4cc2ff, roughness: 0.6 });
            }
          });

          _showModel(scene, kartModelYawReducer(headingDeg, 'set:' + headingDeg));
          _shown = 'custom';
          resolve({ ok: true });
        } catch (e) {
          resolve({ ok: false, error: 'apply-failed' });
        }
      }, function (_err) {
        resolve({ ok: false, error: 'parse-failed' });
      });
    } catch (e) {
      resolve({ ok: false, error: 'parse-failed' });
    }
  });
}

// Zurueck zum eingebauten Fahrzeug des aktiven Karts (im naechsten Bild).
function resetToVehicle() {
  if (_shown === 'custom') _shown = null;
}

// Ausrichtung eines hochgeladenen Modells; die eingebauten schauen immer
// nach vorne.
function setHeadingOffset(headingDeg) {
  if (_shown === 'custom') setRigModel(_rig, _model, kartModelYawReducer(headingDeg, 'set:' + headingDeg));
}

// Dispose helper: walk a group and free geometry/material GPU resources.
function _disposeGroup(group) {
  if (!group || !group.traverse) return;
  try {
    group.traverse(function (obj) {
      if (obj.geometry && obj.geometry.dispose) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) {
          obj.material.forEach(function (m) { m.dispose && m.dispose(); });
        } else if (obj.material.dispose) {
          obj.material.dispose();
        }
      }
    });
  } catch (e) { /* ignore */ }
}

// ── ESM-Export (Phase 42): Default-Objekt = bisheriges window.RasiKart3D ──
export default {
  pitchFromG: pitchFromG,
  rollFromG: rollFromG,
  resolveRollRad: resolveRollRad,
  rolloverGlowAlpha: rolloverGlowAlpha,
  yawIntegrate: yawIntegrate,
  gViewReducer: gViewReducer,
  computeAutoFitScale: computeAutoFitScale,
  kartModelYawReducer: kartModelYawReducer,
  driftArrowSpec: driftArrowSpec,
  createRig: createRig,
  setRigModel: setRigModel,
  poseRig: poseRig,
  init: init,
  update: update,
  start: start,
  stop: stop,
  resetYaw: resetYaw,
  dispose: dispose,
  isFailed: isFailed,
  setVehicle: setVehicle,
  shownModel: shownModel,
  loadCustomModel: loadCustomModel,
  resetToVehicle: resetToVehicle,
  setHeadingOffset: setHeadingOffset
};
