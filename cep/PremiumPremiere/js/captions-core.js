/* Legendas IA — regras de blocagem e tempo, sem DOM.
 *
 * Turns word timings from Whisper into subtitle events that meet the
 * published delivery rules, so the panel can be checked from Node and by an
 * independent linter (eval/lint_srt.py). The numbers come from the primary
 * sources, not from memory:
 *
 *   Netflix Brazilian Portuguese Timed Text Style Guide
 *     42 characters per line, 2 lines max, up to 17 characters per second
 *     (adult), break after punctuation and before conjunctions/prepositions,
 *     prefer a bottom-heavy pyramid.
 *   Netflix Timed Text Style Guide: General Requirements
 *     minimum 5/6 s, maximum 7 s per event.
 *   Netflix Timed Text Style Guide: Subtitle Timing Guidelines
 *     at least 2 frames between events; gaps under half a second are closed
 *     to 2 frames ("chaining") by extending the previous out-time; the
 *     out-time should ideally run about half a second past the audio.
 *
 * What it does NOT do: rewrite or condense text. When speech is faster than
 * 17 CPS and there is no room to extend, the event is kept and reported in
 * `issues`, because condensing is an editorial decision.
 */
(function (root) {
  'use strict';

  var DEFAULTS = {
    maxChars: 42,
    maxLines: 2,
    minDur: 5 / 6,
    maxDur: 7,
    maxCps: 17,
    fps: 30,
    gapFrames: 2,
    chainGap: 0.5,
    lagOut: 0.5,
    pauseBreak: 0.9
  };

  // Words a line should not end on: articles, prepositions, contractions and
  // conjunctions (pt-BR), plus the English ones Whisper produces for mixed
  // speech. Netflix: break *before* conjunctions and prepositions, never
  // separate an article from its noun.
  var WEAK_END = {};
  ('a o as os um uma uns umas de do da dos das em no na nos nas num numa ' +
    'por pelo pela pelos pelas para pra pro com sem sob sobre entre até ' +
    'e ou mas nem que se porque como quando onde meu minha seu sua teu tua ' +
    'the a an of to in on at for and or but with my your his her its our their')
    .split(' ').forEach(function (w) { WEAK_END[w] = true; });

  function opt(o) {
    var out = {};
    for (var k in DEFAULTS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULTS, k)) {
        var v = o && o[k] !== undefined && o[k] !== null ? Number(o[k]) : NaN;
        out[k] = isFinite(v) && v > 0 ? v : DEFAULTS[k];
      }
    }
    return out;
  }

  function clean(text) { return String(text || '').replace(/\s+/g, ' ').trim(); }

  // Characters as a reader sees them: line breaks are not characters.
  function charCount(text) { return String(text).replace(/\n/g, '').length; }

  // Best place to split `text` into two lines, or the text itself when it
  // already fits one. Scores every space: both lines must fit; then prefer
  // a break after punctuation, never after a weak word, and a bottom-heavy
  // shape (second line no shorter than the first), then balance.
  function breakLines(text, maxChars) {
    var t = clean(text);
    if (t.length <= maxChars) { return t; }
    var best = null;
    for (var i = 1; i < t.length - 1; i++) {
      if (t.charAt(i) !== ' ') { continue; }
      var a = t.slice(0, i);
      var b = t.slice(i + 1);
      var over = Math.max(0, a.length - maxChars) + Math.max(0, b.length - maxChars);
      var last = a.split(' ').pop().toLowerCase().replace(/[^\wà-ú]/g, '');
      var score = over * 1000;
      if (/[,.;:!?…]$/.test(a)) { score -= 40; }
      if (WEAK_END[last]) { score += 60; }
      if (a.length > b.length) { score += 10; }
      score += Math.abs(a.length - b.length);
      if (!best || score < best.score) { best = { score: score, text: a + '\n' + b }; }
    }
    return best ? best.text : t;
  }

  function fits(text, o) {
    var lines = breakLines(text, o.maxChars).split('\n');
    if (lines.length > o.maxLines) { return false; }
    for (var i = 0; i < lines.length; i++) { if (lines[i].length > o.maxChars) { return false; } }
    return true;
  }

  // Whisper word timings are not always tidy: empty tokens, end before
  // start, words that overlap the previous one. Make them monotonic first.
  function tidyWords(words) {
    var out = [];
    var t = 0;
    for (var i = 0; i < (words || []).length; i++) {
      var w = words[i] || {};
      var text = clean(w.text !== undefined ? w.text : w.t);
      if (!text) { continue; }
      var s = Number(w.start !== undefined ? w.start : w.s);
      var e = Number(w.end !== undefined ? w.end : w.e);
      if (!isFinite(s)) { s = t; }
      if (!isFinite(e) || e < s) { e = s; }
      s = Math.max(s, t);
      e = Math.max(e, s);
      out.push({ s: s, e: e, t: text });
      t = e;
    }
    return out;
  }

  function group(words, o) {
    var cues = [];
    var cur = [];
    var flush = function () {
      if (cur.length) {
        cues.push({ start: cur[0].s, end: cur[cur.length - 1].e, text: cur.map(function (w) { return w.t; }).join(' '), words: cur });
      }
      cur = [];
    };
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (cur.length) {
        var joined = cur.map(function (x) { return x.t; }).join(' ') + ' ' + w.t;
        var gap = w.s - cur[cur.length - 1].e;
        if (w.e - cur[0].s > o.maxDur || gap > o.pauseBreak || !fits(joined, o)) { flush(); }
      }
      cur.push(w);
      var text = cur.map(function (x) { return x.t; }).join(' ');
      // A sentence that already fills most of a line closes the event.
      if (/[.!?…]$/.test(w.t) && text.length > o.maxChars * 0.6) { flush(); }
    }
    flush();
    return cues;
  }

  function snap(t, fps) { return Math.round(t * fps) / fps; }

  function buildCues(words, options) {
    var o = opt(options);
    var frame = 1 / o.fps;
    var minGap = o.gapFrames * frame;
    var cues = group(tidyWords(words), o);
    var i;

    // 1. Frames, and the earliest legal out-time for each event.
    for (i = 0; i < cues.length; i++) {
      var c = cues[i];
      c.text = breakLines(c.text, o.maxChars);
      c.start = snap(c.start, o.fps);
      c.audioEnd = snap(c.end, o.fps);
      var need = Math.max(o.minDur, charCount(c.text) / o.maxCps);
      c.need = need;
      // Lag-out of ~0.5 s past the audio, never shorter than min duration
      // or than the time 17 CPS needs, never longer than 7 s.
      var want = Math.max(c.audioEnd + o.lagOut, c.start + need);
      c.maxEnd = Math.floor((c.start + o.maxDur) * o.fps + 1e-6) / o.fps;
      c.end = Math.min(c.maxEnd, Math.ceil(want * o.fps - 1e-6) / o.fps);
    }

    // 2. Neighbours: keep 2 frames, chain gaps under half a second, and give
    // back lag-out (not audio) when the next event needs the room.
    for (i = 0; i < cues.length - 1; i++) {
      var a = cues[i];
      var b = cues[i + 1];
      if (b.start < a.audioEnd + minGap) {
        // Overlapping speech: the next event starts after this one's audio.
        b.start = Math.ceil((a.audioEnd + minGap) * o.fps - 1e-6) / o.fps;
        b.maxEnd = Math.floor((b.start + o.maxDur) * o.fps + 1e-6) / o.fps;
        b.end = Math.min(b.maxEnd, Math.max(b.end, Math.ceil((b.start + b.need) * o.fps - 1e-6) / o.fps));
      }
      var limit = b.start - minGap;
      if (a.end > limit) { a.end = limit; }
      if (b.start - a.end < o.chainGap - 1e-6) {
        if (limit <= a.maxEnd + 1e-6) {
          a.end = limit; // chain: close the gap to 2 frames
        } else {
          // 7 s forbids chaining: open the gap to half a second instead,
          // as long as the event keeps its minimum duration.
          var open = Math.floor((b.start - o.chainGap) * o.fps + 1e-6) / o.fps;
          if (open - a.start >= o.minDur - 1e-6) { a.end = Math.min(a.end, open); }
        }
      }
    }

    // 3. What still breaks the rules after all the room was used.
    var issues = [];
    var out = [];
    for (i = 0; i < cues.length; i++) {
      var q = cues[i];
      var dur = q.end - q.start;
      var cps = charCount(q.text) / Math.max(dur, 1e-6);
      if (dur < o.minDur - 1e-6) { issues.push({ index: i, rule: 'minDur', value: dur }); }
      if (cps > o.maxCps + 1e-6) { issues.push({ index: i, rule: 'maxCps', value: cps }); }
      out.push({ start: q.start, end: q.end, text: q.text, words: q.words });
    }
    return { cues: out, issues: issues };
  }

  // SRT time from seconds, rounding once to whole milliseconds so 1.9996 s
  // reads 00:00:02,000 and never 00:00:01,1000.
  function srtTime(sec) {
    var ms = Math.max(0, Math.round((Number(sec) || 0) * 1000));
    var p = function (n, w) { n = String(n); while (n.length < w) { n = '0' + n; } return n; };
    return p(Math.floor(ms / 3600000), 2) + ':' + p(Math.floor(ms / 60000) % 60, 2) + ':' +
      p(Math.floor(ms / 1000) % 60, 2) + ',' + p(ms % 1000, 3);
  }

  function toSrt(cues) {
    return cues.map(function (c, i) {
      return (i + 1) + '\n' + srtTime(c.start) + ' --> ' + srtTime(c.end) + '\n' + c.text + '\n';
    }).join('\n');
  }

  var api = {
    DEFAULTS: DEFAULTS,
    buildCues: buildCues,
    breakLines: breakLines,
    tidyWords: tidyWords,
    charCount: charCount,
    srtTime: srtTime,
    toSrt: toSrt
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  if (root) { root.NappyCaptions = api; }
}(typeof window !== 'undefined' ? window : null));
