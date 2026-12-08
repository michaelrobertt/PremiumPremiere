#!/usr/bin/env node
/* plan_cli.js plus the speech guard, the way silence.js runs it when
 * "IA de fala" is on:
 *
 *   node eval/real/plan_speech.js [core.js] < request.json > plan.json
 *
 * request: plan_cli.js's request plus `speech: [[start, end], ...]` (seconds),
 * as the engine's /levels returns it.
 */
'use strict';
const path = require('path');
const corePath = path.resolve(process.argv[2] || path.join(__dirname, '..', '..', 'cep', 'PremiumPremiere', 'js', 'core.js'));
const core = require(corePath);

let raw = '';
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  const req = JSON.parse(raw);
  const p = req.prefs;
  const hz = req.hz || 50;
  const slices = core.buildSlices(req.levels, hz, 0.1);
  const speechDb = core.speechLevel(req.levels);
  let recognition = core.classify(slices, {
    thresholdDb: p.threshold, speechDb: speechDb,
    sens: p.mode === 'league' ? Math.max(1, p.sens - 2) : p.sens, mode: p.mode
  });
  if (req.speech) {
    recognition = core.speechGuard(recognition, req.speech, { speechDb: speechDb, floorDb: core.noiseFloor(req.levels) });
  }
  const plan = core.plan({
    duration: req.duration, fps: req.fps, minSilence: p.minSilence,
    padding: p.padding / 1000, mergeWithin: p.merge / 1000, minKeep: p.minKeep / 1000,
    includeGaps: false, gaps: [], recognition: recognition, mode: 'auto'
  });
  process.stdout.write(JSON.stringify({ ranges: plan.ranges, warnings: plan.warnings, stats: plan.stats }));
});
