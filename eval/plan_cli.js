#!/usr/bin/env node
/* Runs the panel's real planning code (core.js) outside Premiere.
 *
 *   node eval/plan_cli.js [path/to/core.js] < request.json > plan.json
 *
 * request: { levels: [dBFS per 20 ms], hz: 50, duration, fps, prefs: {...} }
 * The prefs are the panel's own (ms sliders), and they are converted exactly
 * the way silence.js converts them, so this is the path a click on
 * "Analisar" takes, minus the DOM.
 */
'use strict';
const path = require('path');
const corePath = path.resolve(process.argv[2] || path.join(__dirname, '..', 'cep', 'PremiumPremiere', 'js', 'core.js'));
const core = require(corePath);

// Copy of the slicing that lived in silence.js up to 2.0.0, used only when an
// older core.js (without buildSlices) is measured as the baseline.
function legacyBuildSlices(levels, hz) {
  const perSlice = Math.max(1, Math.round(hz / 10));
  const slices = [];
  for (let i = 0; i < levels.length; i += perSlice) {
    const chunk = levels.slice(i, i + perSlice);
    let sum = 0, peak = -120;
    for (let k = 0; k < chunk.length; k++) {
      const v = Math.max(-120, chunk[k]);
      sum += Math.pow(10, v / 20);
      if (v > peak) peak = v;
    }
    const rms = 20 * Math.log10(Math.max(1e-7, sum / chunk.length));
    slices.push({ start: i / hz, end: (i + chunk.length) / hz, rmsDb: rms, peakDb: peak,
      soundRatio: Math.min(1, Math.max(0, (peak - rms) / 30)) });
  }
  return slices;
}

let raw = '';
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  const req = JSON.parse(raw);
  const p = req.prefs;
  const hz = req.hz || 50;
  const legacy = typeof core.buildSlices !== 'function';
  const slices = legacy ? legacyBuildSlices(req.levels, hz) : core.buildSlices(req.levels, hz, 0.1);
  const opts = { thresholdDb: p.threshold, sens: p.mode === 'league' ? Math.max(1, p.sens - 2) : p.sens, mode: p.mode };
  if (legacy) opts.noiseDb = -63; // what silence.js passed in 2.0.0
  else opts.speechDb = core.speechLevel(req.levels);
  const recognition = core.classify(slices, opts);
  const plan = core.plan({
    duration: req.duration, fps: req.fps, minSilence: p.minSilence,
    padding: p.padding / 1000, mergeWithin: p.merge / 1000, minKeep: p.minKeep / 1000,
    includeGaps: false, gaps: [], recognition: recognition, mode: 'auto'
  });
  process.stdout.write(JSON.stringify({ legacy: legacy, ranges: plan.ranges, warnings: plan.warnings, stats: plan.stats }));
});
