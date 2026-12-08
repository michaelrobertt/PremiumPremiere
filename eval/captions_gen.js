#!/usr/bin/env node
/* Builds SRT files from seeded, Whisper-shaped word streams with the
 * caption builder under test, for eval/lint_srt.py to judge.
 *
 *   node eval/captions_gen.js <out_dir> [new|old:<path to old captions.js>] [fps]
 *
 * The streams cover what Whisper actually hands back: pt-BR speech at 2-6
 * words per second, pauses from 0.1 to 3 s, sentence punctuation, plus the
 * messy cases (empty tokens, end before start, overlapping words, a word
 * longer than a line).
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const outDir = process.argv[2];
const which = process.argv[3] || 'new';
const fps = Number(process.argv[4]) || 30000 / 1001;
fs.mkdirSync(outDir, { recursive: true });

function rng(seed) {
  let s = seed >>> 0;
  return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const VOCAB = ('então hoje a gente vai falar de um assunto muito importante para quem edita vídeo ' +
  'no premiere o corte de silêncio economiza horas de trabalho mas precisa ser preciso ' +
  'ninguém quer perder o fim de uma palavra ou cortar a respiração no meio da frase ' +
  'jungle gank barão dragão torre penta tilt farm extraordinariamente inconstitucionalissimamente').split(' ');

function stream(seed) {
  const r = rng(seed);
  const rate = 2 + r() * 4; // words per second
  const words = [];
  let t = 0.3 + r();
  const n = 60 + Math.floor(r() * 120);
  for (let i = 0; i < n; i++) {
    let w = VOCAB[Math.floor(r() * VOCAB.length)];
    if (r() < 0.08) w += '.';
    else if (r() < 0.06) w += ',';
    const d = (0.4 + r() * 1.2) * (w.length / 6) / rate * 1.6;
    let s = t, e = t + Math.max(0.04, d);
    const q = r();
    if (q < 0.02) w = ' ';             // empty token
    else if (q < 0.04) e = s - 0.05;    // end before start
    else if (q < 0.06) s -= 0.08;       // overlaps previous word
    words.push({ start: s, end: e, text: ' ' + w });
    const p = r();
    t = Math.max(t, e) + (p < 0.7 ? 0.02 + r() * 0.12 : p < 0.9 ? 0.2 + r() * 0.6 : 0.9 + r() * 2.1);
  }
  return words;
}

function loadNew() {
  const core = require(path.join(__dirname, '..', 'cep', 'PremiumPremiere', 'js', 'captions-core.js'));
  return function (words) { return core.toSrt(core.buildCues(words, { fps: fps }).cues); };
}

// Lifts buildCues/srtTime/toSrt out of a 2.0.0-style captions.js and runs
// them with the panel's default prefs, slang off.
function loadOld(file) {
  const src = fs.readFileSync(file, 'utf8');
  const grab = (name, until) => src.slice(src.indexOf(name), src.indexOf(until));
  const code = [
    "const state = { prefs: { maxChars: 42, maxDur: 6, league: false }, cues: [] };",
    "function cleanText(text) { return String(text || '').replace(/\\s+/g, ' ').trim(); }",
    "async function normalizeWord(w) { return w; }",
    grab('async function buildCues(words) {', '  /* ----------------------------------------------------------- vista - */'),
    grab('function srtTime(sec) {', '  function writeFile(path, contents) {'),
    "this.run = async function (words) { state.cues = await buildCues(words); return toSrt(); };",
  ].join('\n');
  const ctx = {};
  vm.runInNewContext(code, ctx);
  return ctx.run;
}

(async function main() {
  const build = which === 'new' ? loadNew() : loadOld(which.replace(/^old:/, ''));
  for (let seed = 1; seed <= 40; seed++) {
    const srt = await build(stream(seed));
    fs.writeFileSync(path.join(outDir, 'stream-' + String(seed).padStart(2, '0') + '.srt'), srt);
  }
  // srtTime edge: 1.9996 s must not print ",1000".
  const edge = [{ start: 0.5, end: 1.9996, text: 'borda' }];
  fs.writeFileSync(path.join(outDir, 'edge-ms.srt'), await build(edge));
})();
