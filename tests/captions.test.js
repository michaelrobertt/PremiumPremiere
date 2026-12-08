'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('../cep/PremiumPremiere/js/captions-core.js');

test('srtTime rounds once (2.0.0 printed 00:00:01,1000 for 1.9996 s)', () => {
  assert.equal(K.srtTime(1.9996), '00:00:02,000');
  assert.equal(K.srtTime(3599.9999), '01:00:00,000');
  assert.equal(K.srtTime(0), '00:00:00,000');
});

test('line breaks fit 42 characters and never strand a weak word', () => {
  const t = K.breakLines('ninguém quer perder o fim de uma palavra no meio da frase', 42);
  const lines = t.split('\n');
  assert.equal(lines.length, 2);
  for (const l of lines) assert.ok(l.length <= 42, l);
  const last = lines[0].split(' ').pop();
  assert.ok(!['o', 'de', 'uma', 'no', 'da', 'a', 'e', 'que'].includes(last), 'line ends on "' + last + '"');
  assert.ok(lines[0].length <= lines[1].length, 'bottom-heavy');
});

test('messy Whisper timings are made monotonic', () => {
  const w = K.tidyWords([
    { start: 1, end: 1.2, text: ' oi' }, { start: 1.1, end: 1.0, text: 'tudo' },
    { start: 1.3, end: 1.5, text: '  ' }, { start: 1.4, end: 1.6, text: 'bem' }
  ]);
  assert.deepEqual(w.map((x) => x.t), ['oi', 'tudo', 'bem']);
  for (let i = 1; i < w.length; i++) assert.ok(w[i].s >= w[i - 1].e && w[i].e >= w[i].s);
});

test('timing rules: 5/6 s minimum, 7 s maximum, 2-frame gaps, chaining', () => {
  const fps = 30000 / 1001;
  const words = [
    { start: 0.0, end: 0.2, text: 'oi.' },
    { start: 0.45, end: 0.7, text: 'tudo' },
    { start: 0.75, end: 1.0, text: 'bem?' },
    { start: 3.0, end: 3.3, text: 'sim' }
  ];
  const { cues } = K.buildCues(words, { fps: fps });
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i];
    assert.ok(c.end - c.start >= 5 / 6 - 1e-6, 'min ' + (c.end - c.start));
    assert.ok(c.end - c.start <= 7 + 1e-6);
    if (i + 1 < cues.length) {
      const gap = cues[i + 1].start - c.end;
      assert.ok(gap >= 2 / fps - 1e-6, 'gap ' + gap);
      assert.ok(Math.abs(gap - 2 / fps) < 1e-6 || gap >= 0.5 - 1e-6, 'unchained gap ' + gap);
    }
  }
});
