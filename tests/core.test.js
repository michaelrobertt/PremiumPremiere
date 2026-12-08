'use strict';
// node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../cep/PremiumPremiere/js/core.js');

// 10 s of 20 ms levels: speech (-22 dBFS) except a 3 s pause at `floor`.
function levels(floor, speech) {
  const out = [];
  for (let i = 0; i < 500; i++) out.push(i >= 150 && i < 300 ? floor : (speech || -22));
  return out;
}
function planFor(lv, threshold, fps) {
  const slices = C.buildSlices(lv, 50, 0.1);
  const rec = C.classify(slices, { thresholdDb: threshold, sens: 5, mode: 'general', speechDb: C.speechLevel(lv) });
  return C.plan({ duration: 10, fps: fps || 30, minSilence: 0.6, padding: 0.15, mergeWithin: 0.2, minKeep: 0.3, recognition: rec, gaps: [] });
}

test('the threshold decides what is silence (2.0.0 ignored it above -63 dBFS)', () => {
  for (const floor of [-70, -62, -55, -48]) {
    const p = planFor(levels(floor), -40);
    assert.equal(p.ranges.length, 1, 'floor ' + floor);
    assert.ok(p.ranges[0].start >= 3.15 - 1e-9 && p.ranges[0].end <= 5.85 + 1e-9);
  }
  assert.equal(planFor(levels(-38), -40).ranges.length, 0, 'a floor above the threshold is not silence');
});

test('a threshold too close to quiet speech is pulled down', () => {
  assert.equal(C.safeThreshold(-40, -30), -30 - C.SPEECH_MARGIN_DB);
  assert.equal(C.safeThreshold(-40, -10), -40);
  assert.equal(C.safeThreshold(-40, NaN), -40);
});

test('a burst inside the pause breaks the run (peak margin)', () => {
  const lv = levels(-60);
  lv[225] = -30; // one 20 ms click in the middle of the pause
  const p = planFor(lv, -40);
  assert.equal(p.ranges.length, 2);
  for (const r of p.ranges) assert.ok(r.end <= 4.5 || r.start >= 4.52);
});

test('slices use the power mean, not the amplitude mean', () => {
  const s = C.buildSlices([-20, -80, -80, -80, -80], 50, 0.1)[0];
  // power mean of one -20 dB window in five: -20 - 10*log10(5) = -26.99
  assert.ok(Math.abs(s.rmsDb - -26.99) < 0.05, String(s.rmsDb));
  assert.equal(s.peakDb, -20);
});

test('cut edges land on whole frames at 29.97 and 23.976', () => {
  for (const fps of [30000 / 1001, 24000 / 1001, 25]) {
    for (const r of planFor(levels(-60), -40, fps).ranges) {
      for (const t of [r.start, r.end]) assert.ok(Math.abs(t * fps - Math.round(t * fps)) < 1e-6, fps + ' ' + t);
    }
  }
});

test('a plan never removes the whole sequence', () => {
  const p = planFor(new Array(500).fill(-80), -40);
  assert.equal(p.ranges.length, 0);
});
