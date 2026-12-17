import test from 'node:test';
import assert from 'node:assert/strict';
import C from '../src/rx-clock.js';

// Modell: Bridge-Uhr = PC-Uhr - 1_000_000; jedes Paket kommt mit einer
// Verzoegerung `lag` im Renderer an.
const OFF = 1000000;
function feed(c, sentAtPc, lag) { return C.stamp(c, sentAtPc - OFF, sentAtPc + lag); }

test('stamp: erstes Paket -> Ankunftszeit (noch kein Bezug)', () => {
  const c = C.create();
  assert.equal(feed(c, 5000000, 40), 5000040);
});

test('stamp: Zittern der Ankunft verschwindet, sobald ein schnelles Paket kam', () => {
  const c = C.create();
  feed(c, 5000000, 5);                      // schnellstes Paket misst den Versatz ein
  const lags = [60, 12, 85, 5, 33, 70];
  lags.forEach((lag, i) => {
    const sent = 5000080 * 1 + (i + 1) * 80;
    const t = feed(c, sent, lag);
    assert.ok(Math.abs(t - (sent + 5)) <= 1, `Paket ${i}: ${t - sent} ms statt 5`);
  });
});

test('stamp: nie spaeter als die Ankunftszeit', () => {
  const c = C.create();
  feed(c, 5000000, 50);
  for (let i = 1; i < 50; i++) {
    const sent = 5000000 + i * 80, lag = (i * 37) % 90;
    assert.ok(feed(c, sent, lag) <= sent + lag);
  }
});

test('stamp: Bridge-Neustart (Uhr springt zurueck) misst neu ein', () => {
  const c = C.create();
  feed(c, 5000000, 5);
  // Bridge startet neu: ihre Uhr beginnt bei 100, PC-Zeit laeuft weiter.
  const now = 5003000;
  assert.equal(C.stamp(c, 100, now), now);
  assert.equal(C.stamp(c, 180, now + 80), now + 80);
});

test('stamp: lange Funkstille oder unglaubwuerdiger Rueckstand -> Ankunftszeit', () => {
  const c = C.create();
  feed(c, 5000000, 5);
  assert.equal(feed(c, 5020000, 30), 5020030);          // 20 s Pause
  const c2 = C.create();
  feed(c2, 5000000, 5);
  assert.equal(feed(c2, 5000080, 4000), 5004080);       // 4 s Rueckstand
});

test('stamp: langsame Bridge-Uhr (Drift) wird nachgefuehrt', () => {
  const c = C.create();
  // Bridge-Uhr verliert 50 ppm: nach t ms PC-Zeit zeigt sie t*(1-50e-6).
  let worst = 0;
  for (let i = 0; i <= 45000; i++) {                      // 1 h bei 12,5 Hz
    const pc = 5000000 + i * 80;
    const bridge = (pc - 5000000) * (1 - 50e-6);
    const t = C.stamp(c, bridge, pc + 5);
    worst = Math.max(worst, Math.abs(t - (pc + 5)));
  }
  assert.ok(worst <= 2, 'Fehler durch Drift: ' + worst + ' ms');
});

test('stamp: unbrauchbare Eingaben -> now, wirft nie', () => {
  const c = C.create();
  assert.equal(C.stamp(c, undefined, 123), 123);
  assert.equal(C.stamp(c, NaN, 123), 123);
  assert.equal(C.stamp(null, 5, 123), 123);
});
