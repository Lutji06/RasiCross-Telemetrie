import test from 'node:test';
import assert from 'node:assert/strict';
import E from '../src/lap-engine.js';

test('module exports all helpers', () => {
  for (const name of ['migrateRace','participantsOf','getOrCreatePart','partOf','flatLaps',
                      'flatValidLaps','flatStints','partValidLaps','bestFromLaps',
                      'commitLap','sectorBestUpdate',
                      'rankParticipants','fastestLapHolder',
                      'positionGains','applyDriverChange',
                      'lapClockNow','shiftKartClock']) {
    assert.equal(typeof E[name], 'function', `missing ${name}`);
  }
});

test('lapClockNow friert waehrend der Pause auf pausedAt ein', () => {
  assert.equal(E.lapClockNow({ status: 'running', pausedAt: null }, 5000), 5000);
  assert.equal(E.lapClockNow({ status: 'paused', pausedAt: 3000 }, 5000), 3000);
  assert.equal(E.lapClockNow({ status: 'paused', pausedAt: null }, 5000), 5000);
  assert.equal(E.lapClockNow(null, 5000), 5000);
});

test('shiftKartClock rueckt Runden- und Sektor-Uhr um die Pause vor', () => {
  const k = { lapStart: 1000, sectorsLive: { sectorStart: 1500 } };
  assert.equal(E.shiftKartClock(k, 4000), true);
  assert.equal(k.lapStart, 5000);
  assert.equal(k.sectorsLive.sectorStart, 5500);
});

test('shiftKartClock laesst unarmierte Karts und fehlende Sektor-Uhr in Ruhe', () => {
  const unarmed = { lapStart: null, sectorsLive: { sectorStart: null } };
  assert.equal(E.shiftKartClock(unarmed, 4000), false);
  assert.equal(unarmed.lapStart, null);
  const noSector = { lapStart: 1000, sectorsLive: { sectorStart: null } };
  assert.equal(E.shiftKartClock(noSector, 4000), true);
  assert.equal(noSector.lapStart, 5000);
  assert.equal(noSector.sectorsLive.sectorStart, null);
});

test('Pause zaehlt nicht zur Rundenzeit: Anzeige vor Pause == Anzeige nach Fortsetzen', () => {
  const r = { status: 'running', pausedAt: null };
  const k = { lapStart: 10000, sectorsLive: { sectorStart: 10000 } };
  r.status = 'paused'; r.pausedAt = 25000;                 // 15 s gefahren
  assert.equal(E.lapClockNow(r, 90000) - k.lapStart, 15000); // steht in der Pause
  E.shiftKartClock(k, 100000 - r.pausedAt);                // Fortsetzen bei t=100000
  r.status = 'running'; r.pausedAt = null;
  assert.equal(E.lapClockNow(r, 100000) - k.lapStart, 15000);
});

test('migrateRace wraps legacy laps/stints into participants[kartMac]', () => {
  const r = { kartMac: 'AA', startDriverId: 'd1', currentDriverId: 'd2',
    laps: [{ number: 1, timeMs: 30000, valid: true }],
    stints: [{ id: 's1', driverId: 'd1', startAt: 1, endAt: 2 }],
    speedTrace: [{ t: 0, speed: 10 }], startedAt: 111 };
  E.migrateRace(r, 'default');
  const p = r.participants.AA;
  assert.equal(p.mac, 'AA');
  assert.equal(p.currentDriverId, 'd2');
  assert.equal(p.laps.length, 1);
  assert.equal(p.stints.length, 1);
  assert.equal(p.speedTrace.length, 1);
  assert.equal(p.joinedAt, 111);
});

test('migrateRace falls back to defaultMac when no kartMac', () => {
  const r = { laps: [], stints: [] };
  E.migrateRace(r, 'default');
  assert.ok(r.participants.default);
});

test('migrateRace is idempotent (no double-wrap)', () => {
  const r = { kartMac: 'AA', laps: [{ number: 1, timeMs: 1, valid: true }], stints: [] };
  E.migrateRace(r, 'default');
  const first = r.participants.AA;
  E.migrateRace(r, 'default');
  assert.equal(r.participants.AA, first, 'participant object replaced on 2nd call');
  assert.equal(r.participants.AA.laps.length, 1);
});

test('getOrCreatePart creates then returns same slot', () => {
  const r = { participants: {} };
  const p1 = E.getOrCreatePart(r, 'BB', 'drv', 500);
  assert.equal(p1.mac, 'BB');
  assert.equal(p1.currentDriverId, 'drv');
  assert.equal(p1.joinedAt, 500);
  const p2 = E.getOrCreatePart(r, 'BB', 'other', 999);
  assert.equal(p2, p1, 'should reuse existing slot');
  assert.equal(p2.currentDriverId, 'drv', 'must not overwrite driver');
});

test('commitLap appends per-participant lap with kartMac + per-kart number', () => {
  const part = { mac: 'AA', laps: [], bestLapMs: null, bestLapNum: null, currentDriverId: 'd1' };
  const res = E.commitLap(part, { now: 40000, lapStart: 10000, minLapMs: 10000,
    driverId: 'd1', kartMac: 'AA', maxSpeed: 55, maxRpm: 8000, distanceM: 400,
    sectors: [10000, 10000, 10000] });
  assert.equal(part.laps.length, 1);
  assert.equal(res.lap.number, 1);
  assert.equal(res.lap.timeMs, 30000);
  assert.equal(res.lap.kartMac, 'AA');
  assert.equal(res.lap.valid, true);
  assert.equal(res.isBest, true);
  assert.equal(part.bestLapMs, 30000);
  assert.equal(part.bestLapNum, 1);
});

test('commitLap second slower lap is not best; number increments', () => {
  const part = { mac: 'AA', laps: [], bestLapMs: null, bestLapNum: null };
  E.commitLap(part, { now: 30000, lapStart: 0, minLapMs: 10000, kartMac: 'AA',
    sectors: [] });
  const res = E.commitLap(part, { now: 70000, lapStart: 30000, minLapMs: 10000,
    kartMac: 'AA', sectors: [] });
  assert.equal(res.lap.number, 2);
  assert.equal(res.isBest, false);
  assert.equal(part.bestLapNum, 1);
});

test('partValidLaps / flatValidLaps count only valid', () => {
  const r = { participants: {
    AA: { mac: 'AA', laps: [{ valid: true }, { valid: false }] },
    BB: { mac: 'BB', laps: [{ valid: true }] },
  } };
  assert.equal(E.partValidLaps(r.participants.AA).length, 1);
  assert.equal(E.flatLaps(r).length, 3);
  assert.equal(E.flatValidLaps(r).length, 2);
});

test('bestFromLaps returns fastest valid lap + number', () => {
  const b = E.bestFromLaps([{ number: 1, timeMs: 30000, valid: true },
                            { number: 2, timeMs: 25000, valid: true },
                            { number: 3, timeMs: 20000, valid: false }]);
  assert.equal(b.ms, 25000);
  assert.equal(b.num, 2);
});

test('sectorBestUpdate returns true and stores on improvement only', () => {
  const sb = [null, null, null];
  assert.equal(E.sectorBestUpdate(sb, 0, 12000), true);
  assert.equal(sb[0], 12000);
  assert.equal(E.sectorBestUpdate(sb, 0, 13000), false);
  assert.equal(sb[0], 12000);
  assert.equal(E.sectorBestUpdate(sb, 0, 11000), true);
  assert.equal(sb[0], 11000);
});

test('flatStints merges all participant stints', () => {
  const r = { participants: {
    AA: { stints: [{ id: 'a' }] }, BB: { stints: [{ id: 'b' }, { id: 'c' }] } } };
  assert.equal(E.flatStints(r).length, 3);
});

test('commitLap marks a lap shorter than minLapMs invalid', () => {
  const part = { mac: 'AA', laps: [], bestLapMs: null, bestLapNum: null };
  const res = E.commitLap(part, { now: 5000, lapStart: 0, minLapMs: 10000,
    kartMac: 'AA', sectors: [] });
  assert.equal(res.lap.valid, false);
  // Eine ungueltige Runde wird nie Bestzeit -- auch nicht als erste Runde.
  assert.equal(res.isBest, false);
  assert.equal(part.bestLapMs, null);
});

test('commitLap: gueltige Runde nach einer ungueltigen wird Bestzeit', () => {
  const part = { mac: 'AA', laps: [], bestLapMs: null, bestLapNum: null };
  E.commitLap(part, { now: 5000, lapStart: 0, minLapMs: 10000, kartMac: 'AA' });
  const res = E.commitLap(part, { now: 50000, lapStart: 5000, minLapMs: 10000, kartMac: 'AA' });
  assert.equal(res.isBest, true);
  assert.equal(part.bestLapMs, 45000);
  assert.equal(part.bestLapNum, 2);
});

test('rankParticipants orders by valid laps desc with positions', () => {
  const r = { participants: {
    AA: { mac: 'AA', laps: [{ valid: true }, { valid: true }] },
    BB: { mac: 'BB', laps: [{ valid: true }, { valid: true }, { valid: true }] },
  } };
  const ranked = E.rankParticipants(r, { AA: 100, BB: 50 });
  assert.equal(ranked[0].mac, 'BB');
  assert.equal(ranked[0].pos, 1);
  assert.equal(ranked[0].laps, 3);
  assert.equal(ranked[1].mac, 'AA');
  assert.equal(ranked[1].pos, 2);
  assert.equal(ranked[1].lapGap, 1);
});

test('rankParticipants tiebreak: more track progress leads on equal laps', () => {
  const r = { participants: {
    AA: { mac: 'AA', laps: [{ valid: true }, { valid: true }] },
    BB: { mac: 'BB', laps: [{ valid: true }, { valid: true }] },
  } };
  const ranked = E.rankParticipants(r, { AA: 100, BB: 300 });
  assert.equal(ranked[0].mac, 'BB');
  assert.equal(ranked[0].distGapM, 0);
  assert.equal(ranked[1].mac, 'AA');
  assert.equal(ranked[1].lapGap, 0);
  assert.equal(ranked[1].distGapM, 200);   // 300 - 100
});

test('rankParticipants karts without progress sort last, stable order', () => {
  const r = { participants: {
    AA: { mac: 'AA', laps: [] },
    BB: { mac: 'BB', laps: [{ valid: true }] },
    CC: { mac: 'CC', laps: [] },
  } };
  const ranked = E.rankParticipants(r, { BB: 100 });
  assert.equal(ranked[0].mac, 'BB');
  assert.equal(ranked[1].mac, 'AA');
  assert.equal(ranked[2].mac, 'CC');
});

test('rankParticipants kart with progress beats one without (equal laps)', () => {
  const r = { participants: {
    AA: { mac: 'AA', laps: [] },
    BB: { mac: 'BB', laps: [] },
  } };
  const ranked = E.rankParticipants(r, { AA: 0 });
  assert.equal(ranked[0].mac, 'AA');
  assert.equal(ranked[1].mac, 'BB');
});

test('rankParticipants lapped kart shows lap gap, not distance gap', () => {
  const r = { participants: {
    AA: { mac: 'AA', laps: [{ valid: true }, { valid: true }, { valid: true }] },
    BB: { mac: 'BB', laps: [{ valid: true }] },
  } };
  const ranked = E.rankParticipants(r, { AA: 100, BB: 500 });
  assert.equal(ranked[0].mac, 'AA');
  assert.equal(ranked[1].lapGap, 2);
  assert.equal(ranked[1].distGapM, 0);
});

test('rankParticipants empty participants returns []', () => {
  assert.deepEqual(E.rankParticipants({ participants: {} }, {}), []);
});

test('rankParticipants adds interval (meters) to the car directly ahead', () => {
  const r = { participants: {
    AA: { mac: 'AA', laps: [{ valid: true }] },
    BB: { mac: 'BB', laps: [{ valid: true }] },
    CC: { mac: 'CC', laps: [{ valid: true }] },
  } };
  const ranked = E.rankParticipants(r, { AA: 1500, BB: 1300, CC: 1000 });
  assert.equal(ranked[0].mac, 'AA');
  assert.equal(ranked[0].distIntM, 0);
  assert.equal(ranked[0].intervalLapGap, 0);
  assert.equal(ranked[1].mac, 'BB');
  assert.equal(ranked[1].distGapM, 200);   // 1500 - 1300 to leader
  assert.equal(ranked[1].distIntM, 200);   // to ahead (== leader for P2)
  assert.equal(ranked[2].mac, 'CC');
  assert.equal(ranked[2].distGapM, 500);   // 1500 - 1000 to leader
  assert.equal(ranked[2].distIntM, 300);   // 1300 - 1000 to ahead BB
});

test('rankParticipants interval shows lap gap when car ahead is on another lap', () => {
  const r = { participants: {
    AA: { mac: 'AA', laps: [{ valid: true }, { valid: true }, { valid: true }] },
    BB: { mac: 'BB', laps: [{ valid: true }, { valid: true }] },
    CC: { mac: 'CC', laps: [{ valid: true }] },
  } };
  const ranked = E.rankParticipants(r, { AA: 100, BB: 200, CC: 300 });
  assert.equal(ranked[1].mac, 'BB');
  assert.equal(ranked[1].intervalLapGap, 1);
  assert.equal(ranked[1].distIntM, 0);
  assert.equal(ranked[2].mac, 'CC');
  assert.equal(ranked[2].intervalLapGap, 1);
  assert.equal(ranked[2].lapGap, 2);
});

test('fastestLapHolder returns participant with smallest bestLapMs', () => {
  const r = { participants: {
    AA: { mac: 'AA', bestLapMs: 30000, bestLapNum: 2 },
    BB: { mac: 'BB', bestLapMs: 28000, bestLapNum: 3 },
    CC: { mac: 'CC', bestLapMs: null, bestLapNum: null },
  } };
  const h = E.fastestLapHolder(r);
  assert.equal(h.mac, 'BB');
  assert.equal(h.ms, 28000);
  assert.equal(h.num, 3);
});

test('fastestLapHolder returns null when no participant has a best lap', () => {
  const r = { participants: {
    AA: { mac: 'AA', bestLapMs: null },
    BB: { mac: 'BB', bestLapMs: null },
  } };
  assert.equal(E.fastestLapHolder(r), null);
});

test('fastestLapHolder tie resolves to first participant', () => {
  const r = { participants: {
    AA: { mac: 'AA', bestLapMs: 25000, bestLapNum: 1 },
    BB: { mac: 'BB', bestLapMs: 25000, bestLapNum: 2 },
  } };
  assert.equal(E.fastestLapHolder(r).mac, 'AA');
});

test('positionGains returns macs that moved up', () => {
  const prev = { AA: 1, BB: 2, CC: 3 };
  const ranked = [{ mac: 'CC', pos: 1 }, { mac: 'AA', pos: 2 }, { mac: 'BB', pos: 3 }];
  assert.deepEqual(E.positionGains(prev, ranked), ['CC']);
});

test('positionGains ignores unchanged positions, detects a swap winner only', () => {
  const prev = { AA: 1, BB: 2 };
  assert.deepEqual(E.positionGains(prev, [{ mac: 'AA', pos: 1 }, { mac: 'BB', pos: 2 }]), []);
  // BB up 2->1, AA down 1->2 (drop ignored)
  assert.deepEqual(E.positionGains(prev, [{ mac: 'BB', pos: 1 }, { mac: 'AA', pos: 2 }]), ['BB']);
});

test('positionGains ignores new entrants without a previous position', () => {
  const prev = { AA: 1 };
  // BB has no prev -> ignored; AA dropped -> ignored
  assert.deepEqual(E.positionGains(prev, [{ mac: 'BB', pos: 1 }, { mac: 'AA', pos: 2 }]), []);
});

test('positionGains detects multiple simultaneous gainers', () => {
  const prev = { AA: 1, BB: 2, CC: 3, DD: 4 };
  const ranked = [{ mac: 'CC', pos: 1 }, { mac: 'DD', pos: 2 },
                  { mac: 'AA', pos: 3 }, { mac: 'BB', pos: 4 }];
  assert.deepEqual(E.positionGains(prev, ranked), ['CC', 'DD']);
});

test('positionGains with empty prev (first ranking) yields no gains', () => {
  assert.deepEqual(E.positionGains({}, [{ mac: 'AA', pos: 1 }, { mac: 'BB', pos: 2 }]), []);
});

test('applyDriverChange closes open stint and opens a new one', () => {
  const part = { currentDriverId: 'd1',
    stints: [{ id: 's1', driverId: 'd1', startAt: 100, endAt: null }] };
  const st = E.applyDriverChange(part, 'd2', 500);
  assert.equal(part.stints[0].endAt, 500);
  assert.equal(part.currentDriverId, 'd2');
  assert.equal(part.stints.length, 2);
  assert.equal(st.driverId, 'd2');
  assert.equal(st.startAt, 500);
  assert.equal(st.endAt, null);
  assert.equal(part.stints[1], st);
});

test('applyDriverChange on empty stints just opens a stint', () => {
  const part = { currentDriverId: null, stints: [] };
  const st = E.applyDriverChange(part, 'd1', 200);
  assert.equal(part.stints.length, 1);
  assert.equal(part.currentDriverId, 'd1');
  assert.equal(st.driverId, 'd1');
});

test('applyDriverChange does not re-close an already closed last stint', () => {
  const part = { currentDriverId: 'd1',
    stints: [{ id: 's1', driverId: 'd1', startAt: 100, endAt: 300 }] };
  E.applyDriverChange(part, 'd2', 500);
  assert.equal(part.stints[0].endAt, 300);
  assert.equal(part.stints.length, 2);
});

test('applyDriverChange creates a stint without an id (caller assigns)', () => {
  const part = { currentDriverId: 'd1', stints: [] };
  const st = E.applyDriverChange(part, 'd2', 10);
  assert.equal(st.id, undefined);
});

test('partOf returns existing participant without creating', () => {
  const r = { participants: { AA: { mac: 'AA', laps: [] } } };
  assert.equal(E.partOf(r, 'AA'), r.participants.AA);
  assert.equal(E.partOf(r, 'BB'), null, 'must not create BB');
  assert.equal(Object.keys(r.participants).length, 1, 'no new slot');
});

test('partOf tolerates missing race/participants', () => {
  assert.equal(E.partOf(null, 'AA'), null);
  assert.equal(E.partOf({}, 'AA'), null);
  assert.equal(E.partOf({ participants: {} }, null), null);
});

// Phase 70: Live-Tab und Pit Wall lasen r.currentDriverId -- das setzt nur
// createRace. Ein Fahrerwechsel aendert den Teilnehmer, nicht das Rennen.
test('currentDriverId follows a driver change of the kart', () => {
  const r = { currentDriverId: 'd1',
    participants: { AA: { mac: 'AA', currentDriverId: 'd1', stints: [] } } };
  E.applyDriverChange(r.participants.AA, 'd2', 500);
  assert.equal(E.currentDriverId(r, 'AA'), 'd2');
});

test('currentDriverId falls back to the race driver without participant', () => {
  const r = { currentDriverId: 'd1', participants: {} };
  assert.equal(E.currentDriverId(r, 'AA'), 'd1');
  assert.equal(E.currentDriverId(r, 'AA'), 'd1', 'lookup must not create AA');
  assert.equal(Object.keys(r.participants).length, 0);
});

test('currentDriverId tolerates a missing race', () => {
  assert.equal(E.currentDriverId(null, 'AA'), null);
});

test('pauseOnReload: laufendes Rennen pausiert zum letzten Speicherzeitpunkt', () => {
  const r = { status: 'running', startedAt: 1000, pausedAt: null };
  assert.equal(E.pauseOnReload(r, 61000, 400000), true);
  assert.equal(r.status, 'paused');
  assert.equal(r.pausedAt, 61000);          // nicht 400000: die Zeit, in der die App zu war, zaehlt nicht
});

test('pauseOnReload: ohne/mit unbrauchbarem Speicherzeitpunkt -> jetzt', () => {
  for (const bad of [null, undefined, NaN, 500 /* vor Rennstart */, 999999 /* Zukunft */]) {
    const r = { status: 'running', startedAt: 1000, pausedAt: null };
    E.pauseOnReload(r, bad, 400000);
    assert.equal(r.pausedAt, 400000, String(bad));
  }
});

test('pauseOnReload: laesst nicht laufende Rennen in Ruhe', () => {
  for (const status of ['created', 'paused', 'finished', 'finished_auto']) {
    const r = { status, startedAt: 1000, pausedAt: 7 };
    assert.equal(E.pauseOnReload(r, 61000, 400000), false);
    assert.equal(r.status, status);
    assert.equal(r.pausedAt, 7);
  }
});
