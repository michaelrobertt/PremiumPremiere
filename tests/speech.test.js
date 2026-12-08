'use strict';
// node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../cep/PremiumPremiere/js/core.js');

// 10 s of 20 ms levels: voice at -30 dBFS, a 3 s pause (3.0-6.0 s) in a room
// at `room` dBFS, and optionally a loud sound (a game event) inside the pause.
function levels(room, event) {
  const out = [];
  for (let i = 0; i < 500; i++) {
    const t = i / 50;
    let v = t >= 3 && t < 6 ? room : -30;
    if (event && t >= 4.2 && t < 4.8) v = -32;
    out.push(v);
  }
  return out;
}
const SPEECH = [[0, 3.0], [6.0, 10]];
function plan(lv, speech) {
  const slices = C.buildSlices(lv, 50, 0.1);
  let rec = C.classify(slices, { thresholdDb: -40, sens: 5, mode: 'general', speechDb: C.speechLevel(lv) });
  if (speech) rec = C.speechGuard(rec, speech, { speechDb: C.speechLevel(lv), floorDb: C.noiseFloor(lv) });
  return C.plan({ duration: 10, fps: 30, minSilence: 0.6, padding: 0.15, mergeWithin: 0.2, minKeep: 0.3, recognition: rec, gaps: [] });
}

test('a noisy room hides the pause from the level meter but not from the speech guard', () => {
  const lv = levels(-45); // 15 dB SNR: no safe threshold exists
  assert.equal(plan(lv).ranges.length, 0);
  const r = plan(lv, SPEECH).ranges;
  assert.equal(r.length, 1);
  assert.ok(r[0].start >= 3.0 + 0.15 - 1e-9 && r[0].end <= 6.0 - 0.15 + 1e-9, JSON.stringify(r));
});

test('nothing the speech model hears is ever cut', () => {
  const lv = levels(-45);
  const r = plan(lv, [[0, 3.0], [4.0, 4.5], [6.0, 10]]).ranges;
  for (const c of r) assert.ok(c.end <= 4.0 || c.start >= 4.5, JSON.stringify(r));
});

test('a loud non-speech sound inside the pause is kept (game event, music)', () => {
  const r = plan(levels(-55, true), SPEECH).ranges;
  for (const c of r) assert.ok(c.end <= 4.2 || c.start >= 4.8, JSON.stringify(r));
  assert.ok(r.length >= 1);
});

test('a slice barely touched by speech still counts as pause', () => {
  const slices = C.buildSlices(levels(-60), 50, 0.1);
  const rec = C.speechGuard(C.classify(slices, { thresholdDb: -40 }), [[0, 3.01]], { speechDb: -30, floorDb: -60 });
  const at = (t) => rec.find((x) => x.start <= t && x.end > t).label;
  assert.equal(at(3.05), 'silencio');
  assert.notEqual(at(2.95), 'silencio');
});
