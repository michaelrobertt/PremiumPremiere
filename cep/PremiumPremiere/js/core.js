/* NappySilencio — planning core.
 *
 * Pure functions shared by the panel: parse ffmpeg silencedetect output and
 * turn raw silences into frame-snapped cut ranges. No DOM access here, so the
 * logic can be exercised from Node.
 */
(function (root) {
  'use strict';

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  // ffmpeg prints:
  //   [silencedetect @ ...] silence_start: 12.345
  //   [silencedetect @ ...] silence_end: 15.678 | silence_duration: 3.333
  // A file that ends in silence has no matching silence_end.
  function parseSilences(stderr, duration) {
    var text = String(stderr || '');
    var starts = [];
    var ends = [];
    var re = /silence_(start|end):\s*(-?[\d.]+)/g;
    var m;
    while ((m = re.exec(text)) !== null) {
      if (m[1] === 'start') { starts.push(Number(m[2])); }
      else { ends.push(Number(m[2])); }
    }
    var out = [];
    for (var i = 0; i < starts.length; i++) {
      var a = starts[i];
      var b = i < ends.length ? ends[i] : duration;
      if (isFinite(a) && isFinite(b) && b > a) {
        out.push({ start: a, end: b });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- catalogs
  //
  // Sound signatures the panel can recognise. Each class says how loud its
  // slices are (peaks or floors, three calibration levels) and how much of a
  // one-second slice it usually fills (sustain, in percent). Sustained level
  // is the signature: a fight is a wall of sound at levels a voice almost
  // never reaches, so it can be protected as a whole even when it is
  // momentarily quiet.
  var CATALOGS = {
    general: {
      label: 'Narração (voz)',
      sound: 'Voz',
      groups: [
        { scope: 'sound', sustain: 6, sources: ['voice'] },
        { scope: 'noise', sustain: 10, sources: ['music', 'ambience', 'noise'] }
      ],
      classes: [
        { id: 'voice', label: 'voz / fala', protection: 0, monotone: false, peaks: [-21, -33, -70] },
        { id: 'music', label: 'música', protection: 0, monotone: true, floors: [-24, -32, -40], drop: [-8, -13, -18] },
        { id: 'ambience', label: 'ambiente', protection: 0, monotone: true, floors: [-30, -42, -50], drop: [13, 9, 5] },
        { id: 'noise', label: 'chiado', protection: 0, monotone: 'widen', floors: [-30, -42, -50], drop: [-2, -4, -6] }
      ]
    },
    league: {
      label: 'League of Legends',
      sound: 'Som do jogo',
      // Only the noise floor is a signature here: any slice that carries sound
      // (voice, fight, announcer) protects its whole stretch, so nothing that
      // is not already flat becomes a cut.
      groups: [
        // Anything the recogniser knows keeps a stretch alive; a floor slice
        // never swallows a sound one, so fights and calls survive it.
        { scope: 'noise', sustain: 10, loose: true, sources: ['voice', 'music', 'ambience', 'noise'] }
      ],
      classes: [
        { id: 'voice', label: 'voz do streamer', protection: 0, strict: true, monotone: false, peaks: [-21, -33, -70] },
        { id: 'music', label: 'música', protection: 0, monotone: true, floors: [-22, -30, -38], drop: [-10, -15, -20] },
        { id: 'ambience', label: 'ambiente do mapa', protection: 0, monotone: true, floors: [-30, -42, -50], drop: [10, 7, 4] },
        { id: 'noise', label: 'chiado', protection: 0, monotone: 'widen', floors: [-30, -42, -50], drop: [-2, -4, -6] }
      ]
    }
  };

  // A slice carries sound when its level reaches the group bands, or when
  // enough of it is at that level (sustain): clicks and breaths do not count.
  function hasSound(slice, group) {
    return (slice.rmsDb > group.bands[0]) || (slice.soundRatio * 100 >= group.sustain);
  }

  function catalog(id) { return CATALOGS[id] || CATALOGS.general; }

  function thresholdOf(db) {
    var v = Number(db);
    return isFinite(v) ? v : -40;
  }

  // The panel threshold anchors the low band of every group; the upper bands
  // leave room for loud speech and for fighting music.
  var GROUP_BANDS = { sound: [-12, 20], noise: [-10, 14] };

  function prepareGroups(groups, thresholdDb) {
    var bounds = GROUP_BANDS.noise;
    var out = [];
    for (var i = 0; i < groups.length; i++) {
      bounds = GROUP_BANDS[groups[i].scope] || GROUP_BANDS.sound;
      out.push({
        scope: groups[i].scope,
        sustain: groups[i].sustain,
        sources: groups[i].sources,
        thresholdDb: thresholdDb,
        bands: [thresholdDb + bounds[0], thresholdDb + bounds[1]]
      });
    }
    return out;
  }

  // Confidence multiplier per profile level: the strongest profile has to be
  // even more convincing before it holds a slice back.
  var STRENGTH = [0.95, 1, 1.12, 1.25];

  // Best matching sound class for one slice, or null when nothing fits.
  // `loose` lets a class claim a slice from its top band down, which is how
  // group 2 catches the levels that fit no class exactly (a quiet voice nearing
  // the noise floor, the music bed under it).
  function classifySlice(db, ctx, group, loose) {
    var best = null;
    var classes = ctx.classes;
    for (var i = 0; i < classes.length; i++) {
      // A class with no protection is only used for classification, never for
      // a stretch, so the recogniser keeps working on sounds it cannot cut.
      var c = classes[i];
      if (group && group.sources.indexOf(c.id) < 0) { continue; }
      var proto;
      var strength = 1;
      if (c.peaks) {
        proto = {
          id: c.id, label: c.label, protection: c.protection, monotone: c.monotone,
          strict: c.strict === true,
          bands: c.peaks, level: levelOf(db, c.peaks), direction: 'up', drop: 8
        };
      } else {
        var typical = c.floors[1] + c.drop[1] * ctx.busy;
        var deltas = [c.drop[0] * ctx.busy, c.drop[1] * ctx.busy, c.drop[2] * ctx.busy];
        strength = db > typical ? 1 : 1.3;
        proto = {
          id: c.id, label: c.label, protection: c.protection, monotone: c.monotone,
          bands: c.floors, level: levelOf(db, c.floors),
          direction: c.monotone === 'widen' ? 'widen' : 'down',
          drop: Math.max(3, deltas[1])
        };
      }
      var fit = fitOf(proto, db, strength, loose);
      if (!fit) { continue; }
      if (!best || fit.score * strength > best.score * best.strength) {
        best = {
          id: proto.id, label: proto.label, level: proto.level, score: fit.score,
          strength: strength, leverage: fit.leverage, bands: proto.bands, drop: proto.drop,
          strict: proto.strict === true,
          direction: proto.direction, protection: proto.protection,
          monotone: proto.monotone
        };
      }
    }
    return best;
  }

  function levelOf(db, bands) {
    if (db >= bands[0]) { return 0; }
    if (db >= bands[1]) { return 1; }
    if (db >= bands[2]) { return 2; }
    return 3;
  }

  // How far below its band top a slice may sit and still belong to the class.
  function fitOf(proto, db, strength, loose) {
    var level = proto.level;
    var bands = proto.bands;
    if (level >= 3) {
      if (!loose || db < bands[0] - Math.max(4, Math.abs(bands[0] - bands[1]))) { return null; }
      return { score: 0.4 * strength, leverage: Math.max(4, Math.abs(bands[0] - bands[1])) };
    }
    var span;
    var slack;
    var score;
    if (level === 2) {
      if (db < bands[2]) { return null; }
      span = Math.max(6, Math.abs(bands[1] - bands[2]));
      score = 0.55 + ((db - bands[2]) / span) * 0.3;
    } else if (level === 1) {
      span = Math.max(3, Math.abs(bands[0] - bands[1]));
      slack = span * 0.5;
      if (db < bands[1] - slack) { return null; }
      score = 0.85 + ((db - (bands[1] - slack)) / slack) * 0.1;
    } else {
      span = Math.max(4, Math.abs(bands[0] - bands[1]));
      score = Math.min(1.1, 0.95 + ((db - bands[0]) / span) * 0.15);
    }
    var leverage = proto.direction === 'widen' ? span * 2 : span;
    return { score: score * strength, leverage: leverage };
  }

  // --------------------------------------------------------------- slicing
  //
  // The engine hands back one RMS level (dBFS) per 20 ms window (`hz` = 50).
  // A slice groups `sliceSeconds` of those windows (100 ms by default):
  //   rmsDb      true RMS of the slice: mean of the windows' *power*, not of
  //              their amplitudes (averaging amplitudes under-reads bursts);
  //   peakDb     loudest 20 ms window inside the slice, so a click, breath
  //              or plosive that the average hides still shows up;
  //   soundRatio crest of the slice (peak over RMS, 0..1 over 30 dB).
  function buildSlices(levels, hz, sliceSeconds) {
    var rate = Number(hz) > 0 ? Number(hz) : 50;
    var per = Math.max(1, Math.round(rate * (Number(sliceSeconds) > 0 ? Number(sliceSeconds) : 0.1)));
    var lv = levels || [];
    var out = [];
    for (var i = 0; i < lv.length; i += per) {
      var n = Math.min(per, lv.length - i);
      var power = 0;
      var peak = -120;
      for (var k = 0; k < n; k++) {
        var v = Math.max(-120, Number(lv[i + k]));
        if (!isFinite(v)) { v = -120; }
        power += Math.pow(10, v / 10);
        if (v > peak) { peak = v; }
      }
      var rms = 10 * Math.log10(Math.max(1e-12, power / n));
      out.push({
        start: i / rate,
        end: (i + n) / rate,
        rmsDb: Number(rms.toFixed(2)),
        peakDb: Number(peak.toFixed(2)),
        soundRatio: clamp((peak - rms) / 30, 0, 1)
      });
    }
    return out;
  }

  // How far above the threshold the loudest 20 ms window of a slice may sit
  // before that slice counts as sound. Sensitivity 1 lets 9 dB bursts through
  // (lenient), 10 lets nothing above the threshold through (strict).
  function peakMargin(sens) {
    var s = Number(sens);
    if (!isFinite(s)) { s = 5; }
    return 10 - clamp(s, 1, 10);
  }

  // The one rule that decides what may be cut. A slice is silence only when
  // its RMS is at or under the threshold AND no 20 ms window in it pokes more
  // than `peakMargin` above it. Everything else is sound and breaks a run.
  function isSilent(slice, thresholdDb, sens, noiseDb) {
    var floor = Number(noiseDb);
    if (isFinite(floor) && slice.rmsDb <= floor && slice.peakDb <= floor + peakMargin(sens)) { return true; }
    var thr = thresholdOf(thresholdDb);
    return slice.rmsDb <= thr && slice.peakDb <= thr + peakMargin(sens);
  }

  // Loudness of the speech on the track: 95th percentile of the 20 ms
  // levels, ignoring digital silence. Same statistic as the engine's
  // calibration (`speechLevel`), so both agree on where speech sits.
  function speechLevel(levels) {
    var a = [];
    for (var i = 0; i < (levels || []).length; i++) {
      var v = Number(levels[i]);
      if (isFinite(v) && v > -95) { a.push(v); }
    }
    if (!a.length) { return NaN; }
    a.sort(function (x, y) { return x - y; });
    return a[Math.min(a.length - 1, Math.floor(0.95 * (a.length - 1)))];
  }

  // No threshold may sit closer than this to the speech level. Weak
  // consonants and word endings live 20-30 dB under the loud vowels, so a
  // fixed -40 dBFS clipped quiet speakers (speech near -30 dBFS) in the
  // ground-truth harness; 24 dB was the smallest margin with zero clipping.
  var SPEECH_MARGIN_DB = 24;

  function safeThreshold(thresholdDb, speechDb) {
    var thr = thresholdOf(thresholdDb);
    var sp = Number(speechDb);
    return isFinite(sp) ? Math.min(thr, sp - SPEECH_MARGIN_DB) : thr;
  }

  // Noise floor of the track: 10th percentile of the 20 ms levels, ignoring
  // digital silence.
  function noiseFloor(levels) {
    var a = [];
    for (var i = 0; i < (levels || []).length; i++) {
      var v = Number(levels[i]);
      if (isFinite(v) && v > -95) { a.push(v); }
    }
    if (!a.length) { return NaN; }
    a.sort(function (x, y) { return x - y; });
    return a[Math.floor(0.10 * (a.length - 1))];
  }

  // ---------------------------------------------------------- speech guard
  //
  // A level meter cannot tell a quiet word from a noisy room: once the room
  // sits within ~20 dB of the voice, any safe threshold is above the room and
  // below the weakest syllables at once, which is impossible, so the planner
  // backs off and cuts nothing. A speech model can (Silero VAD, run by the
  // engine; it ships inside faster-whisper, which the captions already use).
  //
  // With `speech` spans [[start, end], ...] the rule becomes:
  //   * a slice that overlaps speech is never silence;
  //   * a slice outside speech is silence unless something loud happens in
  //     it (its loudest 20 ms window within `belowDb` of the voice and
  //     `overFloorDb` over the room): game sounds, music stings, laughs.
  // Measured in eval/real/compare.py on real voices: zero clipped speech, no
  // music cut, and pauses still found at 10-15 dB SNR, where the level
  // meter alone finds none.
  var GUARD = { belowDb: 18, overFloorDb: 8 };

  function speechGuard(recognition, speech, opts) {
    var o = opts || {};
    var sp = (speech || []).map(function (r) {
      return { start: Number(r.start !== undefined ? r.start : r[0]), end: Number(r.end !== undefined ? r.end : r[1]) };
    }).filter(function (r) { return isFinite(r.start) && isFinite(r.end) && r.end > r.start; })
      .sort(function (a, b) { return a.start - b.start; });
    var voice = Number(o.speechDb);
    var floor = Number(o.floorDb);
    var below = isFinite(Number(o.belowDb)) ? Number(o.belowDb) : GUARD.belowDb;
    var over = isFinite(Number(o.overFloorDb)) ? Number(o.overFloorDb) : GUARD.overFloorDb;
    var loud = Math.max(isFinite(voice) ? voice - below : -Infinity, isFinite(floor) ? floor + over : -Infinity);
    if (!isFinite(loud)) { loud = -30; }
    var out = [];
    var j = 0;
    for (var i = 0; i < (recognition || []).length; i++) {
      var r = recognition[i];
      while (j < sp.length && sp[j].end <= r.start) { j++; }
      // Talking when speech fills at least half the slice. The model's spans
      // already carry 60 ms of padding and the planner keeps `padding` more
      // on each side of a cut, so the edge slice is still protected; counting
      // a 1 ms touch would throw away up to a slice of pause on each side.
      var heard = 0;
      for (var k = j; k < sp.length && sp[k].start < r.end; k++) {
        heard += Math.min(r.end, sp[k].end) - Math.max(r.start, sp[k].start);
      }
      var talking = heard >= 0.5 * (r.end - r.start);
      var label;
      if (talking) {
        label = r.label === 'silencio' ? 'voz / fala' : r.label;
      } else if (Number(r.peakDb) > loud) {
        label = r.label === 'silencio' ? 'som' : r.label;
      } else {
        label = 'silencio';
      }
      out.push({ start: r.start, end: r.end, label: label, rmsDb: r.rmsDb, peakDb: r.peakDb });
    }
    return out;
  }

  function classify(slices, opts) {
    var o = opts || {};
    var noiseDb = Number(o.noiseDb);
    if (!isFinite(noiseDb)) { noiseDb = -90; }
    var cat = catalog(o.mode);
    var groups = prepareGroups(cat.groups, thresholdOf(o.thresholdDb));
    var ctx = { classes: cat.classes, busy: (Number(o.sens) || 5) / 10 };
    var out = [];
    var thr = safeThreshold(o.thresholdDb, o.speechDb);
    for (var s = 0; s < (slices || []).length; s++) {
      var slice = slices[s];
      var label = 'silencio';
      // Up to 2.0.0 this test was `slice.rmsDb > noiseDb` with noiseDb fixed
      // at -63 dBFS, so the threshold never decided anything and any track
      // whose room noise sat above -63 dBFS produced no cuts at all.
      if (!isSilent(slice, thr, o.sens, noiseDb)) {
        label = 'som';
        for (var g = 0; g < groups.length; g++) {
          if (!hasSound(slice, groups[g])) { continue; }
          var d = classifySlice(slice.rmsDb, ctx, groups[g]) ||
            (groups[g].loose ? classifySlice(slice.rmsDb, ctx, groups[g], true) : null);
          if (d) { label = d.label; break; }
        }
      }
      out.push({ start: slice.start, end: slice.end, label: label, rmsDb: slice.rmsDb, peakDb: slice.peakDb });
    }
    return out;
  }

  function mergeIntervals(list, gapTolerance) {
    var tol = gapTolerance || 0.001;
    var sorted = (list || [])
      .filter(function (r) { return r && isFinite(r.start) && isFinite(r.end) && r.end > r.start; })
      .map(function (r) { return { start: Number(r.start), end: Number(r.end) }; })
      .sort(function (a, b) { return a.start - b.start; });

    var out = [];
    for (var i = 0; i < sorted.length; i++) {
      var last = out[out.length - 1];
      if (last && sorted[i].start <= last.end + tol) {
        if (sorted[i].end > last.end) { last.end = sorted[i].end; }
      } else {
        out.push({ start: sorted[i].start, end: sorted[i].end });
      }
    }
    return out;
  }
  // ------------------------------------------------------------ the cut
  function surviving(recognition, opts) {
    var o = opts || {};
    var rec = recognition || [];
    var minSound = Math.max(0.3, Number(o.minSound) || 1);
    var longestRun = Math.max(3, Math.round(Number(o.longestRun) || 10));
    var keep = [];
    var run = [];
    var runSound = 0;
    var i;
    var flush = function () {
      for (var k = 0; k < run.length; k++) { keep.push(run[k]); }
      run = [];
      runSound = 0;
    };
    for (i = 0; i < rec.length; i++) {
      run.push(i);
      if (rec[i].label !== 'silencio') { runSound += 1; }
      // The stretch already holds enough sound, or it is silence too long to
      // be a pause: close it either way.
      if (runSound >= minSound || run.length - runSound >= longestRun) { flush(); }
    }
    flush();
    var out = [];
    for (i = 0; i < keep.length; i++) {
      var a = keep[i];
      while (i + 1 < keep.length && keep[i + 1] === keep[i] + 1) { i++; }
      out.push({ start: rec[a].start, end: rec[keep[i]].end });
    }
    return out;
  }

  // Turn everything the analysis heard into the final list of cuts.
  //
  // Only silence is ever removed, and each cut keeps `padding` seconds of
  // silence on both sides so no word gets clipped:
  //   * runs of silence inside the analysed track (between sentences);
  //   * empty gaps of the track, when `includeGaps` is on.
  // In `auto` mode a gap made of a trimmed clip (`isGapContent`) is left alone
  // when it sits between two sounds: the picture is there, so it may be
  // something the viewer must see.
  function plan(opts) {
    var o = opts || {};
    var fps = Number(o.fps) > 0 ? Number(o.fps) : 25;
    var frame = 1 / fps;
    var duration = Math.max(0, Number(o.duration) || 0);
    var pad = Math.max(0, Number(o.padding) || 0);
    var minSilence = Math.max(0.1, Number(o.minSilence) || 0.5);
    var mergeWithin = Math.max(0, Number(o.mergeWithin) || 0);
    var minKeep = Math.max(0, Number(o.minKeep) || 0);
    var includeGaps = o.includeGaps !== false;
    var manual = o.mode === 'manual';
    var warnings = [];
    var rec = o.recognition || [];
    var i;
    if (!rec.length) {
      warnings.push('Nada analisado ainda.');
      return { ranges: [], warnings: warnings, stats: { count: 0, removed: 0, duration: duration, remaining: duration, percent: 0 } };
    }

    // 1. Runs of silence without a single frame of sound, long enough to be
    // a real pause. Anything the recogniser heard, even briefly, ends a run.
    var candidates = [];
    var runStart = null;
    for (i = 0; i <= rec.length; i++) {
      var quiet = i < rec.length && rec[i].label === 'silencio';
      if (quiet) {
        if (runStart === null) { runStart = i; }
        continue;
      }
      if (runStart !== null) {
        var from = rec[runStart].start;
        var to = rec[i - 1].end;
        if (to - from >= minSilence) { candidates.push({ start: from, end: to }); }
        runStart = null;
      }
    }

    // 2. Empty gaps of the analysed track.
    if (includeGaps) {
      var gaps = o.gaps || [];
      for (i = 0; i < gaps.length; i++) {
        var gap = gaps[i];
        var gs = Number(gap.start);
        var ge = Number(gap.end);
        if (!isFinite(gs) || !isFinite(ge) || ge - gs < minSilence) { continue; }
        if (!manual) {
          var trusted = gap.isGapContent === true;
          if (!trusted) { continue; }
          // A gap that hides a sound on this very track is never blank.
          var covered = false;
          for (var r = 0; r < rec.length; r++) {
            if (rec[r].start >= gs && rec[r].start < ge && rec[r].label !== 'silencio') { covered = true; break; }
          }
          if (covered) { continue; }
          var between = false;
          for (var k = 0; k < rec.length; k++) {
            if (rec[k].label === 'silencio') { continue; }
            if (rec[k].end <= gs) { continue; }
            if (rec[k].start >= ge) { between = true; break; }
          }
          if (between) { continue; }
        }
        candidates.push({ start: gs, end: ge });
      }
    }
    candidates = mergeIntervals(candidates, 0.001);

    // 3. A gap is cut whole or not at all, so it never leaves a sliver of
    // picture behind (the padding only trims runs of silence).
    var trimmed = [];
    for (i = 0; i < candidates.length; i++) {
      var isGap = false;
      for (var g2 = 0; g2 < (o.gaps || []).length; g2++) {
        if (Math.abs(Number(o.gaps[g2].start) - candidates[i].start) < 0.05 &&
            Math.abs(Number(o.gaps[g2].end) - candidates[i].end) < 0.05) { isGap = true; break; }
      }
      var s = isGap ? candidates[i].start : candidates[i].start + pad;
      var e = isGap ? candidates[i].end : candidates[i].end - pad;
      if (e - s > 0.02) { trimmed.push({ start: s, end: e }); }
    }

    // 4. Rhythm: cuts closer than `mergeWithin` become one, and kept fragments
    // shorter than `minKeep` join their neighbours.
    var merged = [];
    for (i = 0; i < trimmed.length; i++) {
      var last = merged[merged.length - 1];
      if (last && trimmed[i].start - last.end <= mergeWithin) {
        last.end = Math.max(last.end, trimmed[i].end);
      } else {
        merged.push({ start: trimmed[i].start, end: trimmed[i].end });
      }
    }
    var changed = true;
    while (changed && merged.length > 1) {
      changed = false;
      for (i = 0; i < merged.length - 1; i++) {
        var keptLen = merged[i + 1].start - merged[i].end;
        if (keptLen > 0 && keptLen < minKeep) {
          merged[i].end = merged[i + 1].end;
          merged.splice(i + 1, 1);
          changed = true;
          break;
        }
      }
    }

    // 5. Snap inward to whole frames and clamp to the sequence.
    var out = [];
    var removed = 0;
    for (i = 0; i < merged.length; i++) {
      var a = clamp(merged[i].start, 0, duration);
      var b = clamp(merged[i].end, 0, duration);
      a = Math.ceil(a * fps - 1e-6) / fps;
      b = Math.floor(b * fps + 1e-6) / fps;
      if (b - a < Math.max(frame * 0.5, 0.02)) { continue; }
      out.push({ start: a, end: b });
      removed += b - a;
    }

    // Safety nets: never empty the sequence, and warn when it looks heavy.
    if (out.length === 1 && out[0].start <= frame * 0.5 && out[0].end >= duration - frame * 0.5 && duration > 0) {
      warnings.push('O plano cobriria a sequência inteira; nenhum corte foi gerado.');
      out = [];
      removed = 0;
    }
    if (duration > 0 && removed > duration * 0.85) {
      warnings.push('O plano removeria mais de 85% da sequência. Baixe a sensibilidade ou suba o limiar (dB).');
    }
    if (!out.length) {
      warnings.push('Nenhum silêncio com esses critérios. Diminua o tempo mínimo ou suba o limiar (dB).');
    }
    if (out.length > 400) {
      warnings.push('Muitos cortes (' + out.length + '). O processamento pode demorar alguns minutos.');
    }

    return {
      ranges: out,
      warnings: warnings,
      stats: {
        count: out.length,
        removed: removed,
        duration: duration,
        remaining: Math.max(0, duration - removed),
        percent: duration > 0 ? (removed / duration) * 100 : 0
      }
    };
  }
  // Sensitivity moves the threshold: -4 dB at 1, -40 at 5, +4.5 dB at 10.
  function effectiveThreshold(thresholdDb, sens) {
    var db = thresholdOf(thresholdDb);
    var s = Number(sens);
    if (!isFinite(s)) { s = 5; }
    return clamp(db + (clamp(s, 1, 10) - 5) * 0.9, -60, -12);
  }

  function timecode(seconds, fps) {
    var f = Number(fps) > 0 ? Math.round(Number(fps)) : 25;
    var total = Math.max(0, Math.round(Number(seconds) * f));
    var frames = total % f;
    var secs = Math.floor(total / f);
    var pad2 = function (n, w) {
      var s = String(Math.floor(Math.abs(n)));
      while (s.length < w) { s = '0' + s; }
      return s;
    };
    return pad2(Math.floor(secs / 3600), 2) + ':' + pad2(Math.floor(secs / 60) % 60, 2) +
      ':' + pad2(secs % 60, 2) + ':' + pad2(frames, 2);
  }

  function duration(seconds) {
    var s = Math.max(0, Number(seconds) || 0);
    if (s < 60) { return s.toFixed(2) + ' s'; }
    var m = Math.floor(s / 60);
    return m + ' min ' + (s - m * 60).toFixed(0) + ' s';
  }

  var api = {
    parseSilences: parseSilences,
    buildSlices: buildSlices,
    speechLevel: speechLevel,
    noiseFloor: noiseFloor,
    speechGuard: speechGuard,
    GUARD: GUARD,
    safeThreshold: safeThreshold,
    SPEECH_MARGIN_DB: SPEECH_MARGIN_DB,
    isSilent: isSilent,
    peakMargin: peakMargin,
    catalogs: CATALOGS,
    catalog: catalog,
    classify: classify,
    classifySlice: classifySlice,
    surviving: surviving,
    plan: plan,
    effectiveThreshold: effectiveThreshold,
    mergeIntervals: mergeIntervals,
    hasSound: hasSound,
    timecode: timecode,
    duration: duration
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) { root.NappyCore = api; }
}(typeof window !== 'undefined' ? window : null));
