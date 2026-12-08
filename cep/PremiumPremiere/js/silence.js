'use strict';
/* Silence Remover — analisa o áudio real da faixa com o motor local,
   classifica com NappyCore e aplica ripple delete sincronizado. */

(function () {
  const $ = PP.$;
  const PREF_KEY = 'premiumpremiere.silence.v1';

  const A3_PROFILE = {
    name: 'Padrão Nappy — A3',
    threshold: -40,
    minSilence: 0.6,
    padding: 150,
    merge: 200,
    minKeep: 300,
    sens: 5,
  };

  const DEFAULTS = Object.assign({}, A3_PROFILE, {
    includeGaps: true,
    speechAI: true,
    backup: true,
    safe: true,
    mode: 'general',
    track: null,
  });

  const state = {
    prefs: Object.assign({}, DEFAULTS),
    seq: null,
    levels: null,
    speech: null,
    hz: 50,
    slices: [],
    ranges: [],
    stats: null,
    analysis: null,
    busy: false,
    job: null,
  };

  /* ------------------------------------------------ preferências ---- */
  function savePrefs() {
    try { localStorage.setItem(PREF_KEY, JSON.stringify(state.prefs)); } catch (e) { /* sem storage */ }
  }
  function loadPrefs() {
    try {
      const raw = localStorage.getItem(PREF_KEY);
      if (raw) state.prefs = Object.assign({}, DEFAULTS, JSON.parse(raw));
    } catch (e) { /* usa padrão */ }
  }

  /* ------------------------------------------------------- registro -- */
  function log(msg, kind) {
    const box = $('#logBox');
    const line = document.createElement('div');
    const stamp = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    line.textContent = '[' + stamp + '] ' + msg;
    if (kind === 'err') line.style.color = 'var(--danger)';
    else if (kind === 'ok') line.style.color = 'var(--success)';
    box.appendChild(line);
    box.scrollTop = box.scrollHeight;
  }

  function fail(msg) {
    const b = $('#errBanner');
    $('#errText').textContent = msg;
    b.classList.remove('hidden');
    log(msg, 'err');
  }
  function clearError() { $('#errBanner').classList.add('hidden'); }

  function progress(pct, text) {
    $('#progressWrap').classList.remove('hidden');
    $('#progressBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('#progressPct').textContent = Math.round(pct) + '%';
    if (text) $('#progressText').textContent = text;
  }
  function progressDone() {
    setTimeout(function () { $('#progressWrap').classList.add('hidden'); }, 600);
  }

  /* --------------------------------------------------------- controles */
  function paintSlider(input) {
    const min = Number(input.min), max = Number(input.max);
    const pct = ((Number(input.value) - min) / (max - min)) * 100;
    input.style.setProperty('--fill', pct + '%');
  }

  function fmtMs(v) { return String(Math.round(v)) + ' ms'; }
  function fmtSec(v) { return String(Number(v).toFixed(2)).replace('.', ',') + ' s'; }

  function bindRange(id, key, format, scale) {
    const input = $('#' + id);
    const out = $('#' + id + 'Out');
    const factor = scale || 1;
    const sync = function () {
      const value = Number(input.value);
      state.prefs[key] = value * factor;
      out.textContent = format(value);
      paintSlider(input);
      savePrefs();
    };
    input.addEventListener('input', sync);
    input._sync = sync;
  }

  function syncControls() {
    const p = state.prefs;
    $('#threshold').value = p.threshold; $('#thresholdOut').textContent = '−' + Math.abs(p.threshold) + ' dB';
    $('#minSilence').value = p.minSilence; $('#minSilenceOut').textContent = fmtSec(p.minSilence);
    $('#padding').value = p.padding; $('#paddingOut').textContent = fmtMs(p.padding);
    $('#merge').value = p.merge; $('#mergeOut').textContent = fmtMs(p.merge);
    $('#minKeep').value = p.minKeep; $('#minKeepOut').textContent = fmtMs(p.minKeep);
    $('#sens').value = p.sens; $('#sensOut').textContent = p.sens;
    $('#includeGaps').checked = !!p.includeGaps;
    $('#speechAI').checked = p.speechAI !== false;
    $('#backupOn').checked = !!p.backup;
    $('#safeMode').checked = !!p.safe;
    setMode(p.mode);
    ['threshold', 'minSilence', 'padding', 'merge', 'minKeep', 'sens'].forEach(function (id) {
      if ($('#' + id)._sync) $('#' + id)._sync();
    });
    if ('#threshold') $('#thresholdOut').textContent = '−' + Math.abs(p.threshold) + ' dB';
  }

  function setMode(mode) {
    state.prefs.mode = mode;
    const general = mode !== 'league';
    $('#modeGeneral').setAttribute('aria-pressed', String(general));
    $('#modeLeague').setAttribute('aria-pressed', String(!general));
    $('#modeHint').innerHTML = general
      ? '<svg><use href="#i-shield"/></svg><div>Só o silêncio real é cortado: qualquer som acima do limiar interrompe o corte.</div>'
      : '<svg><use href="#i-spark"/></svg><div>Modo conservador: pausas com ação de jogo (abate, torre, objetivo) ficam protegidas, mesmo sem fala.</div>';
    savePrefs();
  }

  /* ---------------------------------------------------------- sequência */
  async function loadSequence() {
    try {
      await PP.ensureHost();
      const info = await PP.host('seqInfo');
      state.seq = info;
      $('#seqName').textContent = info.name;
      $('#seqMeta').textContent = PP.fmtDuration(info.duration) + ' · ' + info.fps + ' fps · ' + info.audioTracks.length + ' faixas de áudio';
      fillTracks(info.audioTracks);
      clearError();
      log('Sequência "' + info.name + '" pronta para análise.', 'ok');
    } catch (e) {
      fail('Não consegui ler a sequência: ' + (e.message || e));
      $('#seqName').textContent = 'Sem sequência ativa';
      $('#seqMeta').textContent = 'Abra uma sequência na timeline do Premiere.';
    }
  }

  function fillTracks(tracks) {
    const select = $('#audioTrack');
    const previous = state.prefs.track;
    select.innerHTML = '';
    tracks.forEach(function (t) {
      const opt = document.createElement('option');
      opt.value = String(t.index);
      opt.textContent = t.label + (t.clips ? '' : ' (vazia)');
      select.appendChild(opt);
    });
    let chosen = previous;
    if (chosen === null || chosen === undefined) {
      const a3 = tracks.find(function (t) { return t.index === 2 && t.clips > 0; });
      const firstFull = tracks.find(function (t) { return t.clips > 0; });
      chosen = a3 ? a3.index : (firstFull ? firstFull.index : 0);
    }
    select.value = String(chosen);
    state.prefs.track = Number(select.value);
    const current = tracks.find(function (t) { return t.index === Number(select.value); });
    $('#trackPill').textContent = current ? current.name : 'A' + (Number(select.value) + 1);
    select.addEventListener('change', function () {
      state.prefs.track = Number(select.value);
      savePrefs();
      const t = tracks.find(function (x) { return x.index === state.prefs.track; });
      $('#trackPill').textContent = t ? t.name : '—';
      state.levels = null;
      $('#results').classList.add('hidden');
    });
  }

  /* ------------------------------------------------------- análise ---- */
  function buildSlices(levels, hz) {
    return NappyCore.buildSlices(levels, hz, 0.1); // 100 ms por fatia
  }

  async function fetchLevels(trackIndex) {
    const info = state.seq;
    const map = await PP.host('trackClips', { trackIndex: trackIndex });
    const clips = (map.clips || []).filter(function (c) { return !!c.path; }).map(function (c) {
      const span = Math.max(0, c.end - c.start);
      const speed = Number(c.speed) || 1;
      return {
        path: c.path,
        start: c.start,
        end: c.end,
        srcIn: c.inPoint,
        srcOut: c.inPoint + span * speed,
      };
    });
    state.gaps = map.gaps || [];
    if (!clips.length) throw new Error('Esta faixa não tem clipes de áudio com mídia acessível.');
    progress(18, 'Decodificando ' + clips.length + ' clipe(s)…');
    const wantSpeech = state.prefs.speechAI !== false;
    const res = await PP.engineFetch('/levels', { clips: clips, duration: info.duration, speech: wantSpeech });
    if (res.missing && res.missing.length) log('Sem acesso a ' + res.missing.length + ' mídia(s); seguindo com o resto.', 'err');
    state.speech = Array.isArray(res.speech) ? res.speech : null;
    if (wantSpeech && !state.speech) log('IA de fala indisponível (' + (res.speechError || 'motor antigo') + '); usando só o nível.', 'err');
    return res.levels || [];
  }

  function classifyAndPlan(levels) {
    const p = state.prefs;
    const slices = buildSlices(levels, state.hz);
    state.slices = slices;
    const speechDb = NappyCore.speechLevel(levels);
    const used = NappyCore.safeThreshold(p.threshold, speechDb);
    if (used < p.threshold) {
      log('Fala baixa (' + speechDb.toFixed(1) + ' dBFS): limiar usado ' + used.toFixed(1) +
        ' dB em vez de ' + p.threshold + ' dB, para não cortar fim de palavra.');
    }
    let recognition = NappyCore.classify(slices, {
      thresholdDb: p.threshold,
      speechDb: speechDb,
      sens: p.mode === 'league' ? Math.max(1, p.sens - 2) : p.sens,
      mode: p.mode,
    });
    if (state.speech && p.speechAI !== false) {
      // A IA de fala decide onde há voz; o nível só segura sons altos (jogo, música).
      recognition = NappyCore.speechGuard(recognition, state.speech, {
        speechDb: speechDb,
        floorDb: NappyCore.noiseFloor(levels),
      });
    }
    const plan = NappyCore.plan({
      duration: state.seq.duration,
      fps: state.seq.fps,
      minSilence: p.minSilence,
      // sliders falam em ms; o planejador trabalha em segundos
      padding: p.padding / 1000,
      mergeWithin: p.merge / 1000,
      minKeep: p.minKeep / 1000,
      includeGaps: p.includeGaps,
      gaps: state.gaps || [],
      recognition: recognition,
      mode: 'auto',
    });
    return plan;
  }

  async function analyze() {
    if (state.busy) return;
    state.busy = true;
    clearError();
    $('#analyzeBtn').disabled = true;
    $('#analyzeBtn').innerHTML = '<svg><use href="#i-cpu"/></svg>Analisando…';
    try {
      if (!state.seq) await loadSequence();
      const trackIndex = Number($('#audioTrack').value);
      progress(6, 'Lendo a faixa ' + (trackIndex + 1) + '…');
      const levels = await fetchLevels(trackIndex);
      if (!levels.length) throw new Error('O motor não conseguiu medir áudio nesta faixa.');
      state.levels = levels;
      progress(72, 'Detectando silêncios reais…');
      const plan = classifyAndPlan(levels);
      state.analysis = { levels: levels, trackIndex: trackIndex };
      state.ranges = plan.ranges || [];
      state.stats = plan.stats;
      progress(100, 'Pronto');
      progressDone();
      renderResults(plan);
      log('Análise concluída: ' + state.ranges.length + ' trecho(s), ' + PP.fmtDuration(plan.stats.removed) + ' removíveis.', 'ok');
    } catch (e) {
      $('#progressWrap').classList.add('hidden');
      fail(e.message || String(e));
    } finally {
      state.busy = false;
      $('#analyzeBtn').disabled = false;
      $('#analyzeBtn').innerHTML = '<svg><use href="#i-wave"/></svg>Analisar áudio da faixa';
    }
  }

  function renderResults(plan) {
    $('#results').classList.remove('hidden');
    const stats = plan.stats || { count: 0, removed: 0, percent: 0 };
    $('#statCuts').textContent = stats.count;
    $('#statRemoved').textContent = PP.fmtDuration(stats.removed);
    $('#statPercent').textContent = (stats.percent || 0).toFixed(1).replace('.', ',') + '%';
    $('#resultPill').textContent = stats.count ? stats.count + ' corte(s)' : 'nada a cortar';
    $('#applyBtn').disabled = !stats.count;

    const viz = $('#viz');
    viz.innerHTML = '';
    const slices = state.slices;
    const bucket = Math.max(1, Math.ceil(slices.length / 90));
    const inCut = function (t) {
      for (let i = 0; i < state.ranges.length; i++) {
        if (t >= state.ranges[i].start && t <= state.ranges[i].end) return true;
      }
      return false;
    };
    for (let i = 0; i < slices.length; i += bucket) {
      const s = slices[i];
      const bar = document.createElement('i');
      const h = Math.max(4, Math.min(100, ((Math.max(-90, s.rmsDb) + 90) / 80) * 100));
      bar.style.height = h + '%';
      if (inCut(s.start)) bar.className = 'cut';
      bar.title = PP.timecode(s.start) + ' · ' + s.rmsDb.toFixed(1) + ' dB';
      viz.appendChild(bar);
    }

    const list = $('#rangeList');
    list.innerHTML = '';
    state.ranges.slice(0, 60).forEach(function (r) {
      const row = PP.el('div', 'row');
      row.innerHTML = '<code>' + PP.timecode(r.start) + '</code><span style="color:var(--text-3)">→</span><code>' + PP.timecode(r.end) + '</code><span class="muted">' + (r.end - r.start).toFixed(2).replace('.', ',') + ' s</span>';
      list.appendChild(row);
    });
    if (!state.ranges.length) {
      const empty = PP.el('div', 'row');
      empty.textContent = 'Nenhum silêncio que valha corte com estes parâmetros.';
      empty.style.color = 'var(--text-3)';
      list.appendChild(empty);
    }

    const flags = $('#flagList');
    const warnings = (plan.warnings || []).concat((plan.flags || []));
    if (warnings.length) {
      flags.classList.remove('hidden');
      flags.innerHTML = '<svg><use href="#i-shield"/></svg><div>' + warnings.slice(0, 4).join('<br>') + '</div>';
    } else {
      flags.classList.add('hidden');
    }
  }

  /* --------------------------------------------------------- aplicar -- */
  async function applyCuts() {
    if (!state.ranges.length) return;
    if (state.busy) return;
    state.busy = true;
    $('#applyBtn').disabled = true;
    try {
      const p = state.prefs;
      if (p.backup) {
        progress(12, 'Criando backup da sequência…');
        try {
          const b = await PP.host('backupSequence');
          if (b && b.dir) state.backupDir = b.dir;
          log('Backup criado: ' + (b.backupName || b.path || 'sequência duplicada'), 'ok');
        } catch (e) { log('Backup não pôde ser criado: ' + (e.message || e), 'err'); }
      }
      if (p.safe) {
        progress(26, 'Preparando a cópia de segurança do áudio…');
        try {
          // A cópia é feita DEPOIS do corte: guardada antes, o ripple a destruiria.
          const snap = await PP.host('safeSnapshot', { trackIndex: Number($('#audioTrack').value) });
          state.safePrepared = !!(snap && snap.prepared);
          if (!state.safePrepared) log('Modo seguro: ' + (snap && snap.reason ? snap.reason : 'sem áudio para copiar'), 'err');
        } catch (e) { log('Modo seguro indisponível: ' + (e.message || e), 'err'); }
      }
      progress(46, 'Aplicando ' + state.ranges.length + ' corte(s)…');
      // o host corta de trás para frente para os tempos seguirem válidos
      const rangesDesc = state.ranges.slice().sort(function (a, b) { return b.start - a.start; });
      const payload = {
        ranges: rangesDesc.map(function (r) { return { start: r.start, end: r.end }; }),
        trackIndex: Number($('#audioTrack').value),
        scope: 'all',
        excludeTracks: state.safeTrack !== undefined ? [state.safeTrack] : [],
      };
      const res = await PP.host('applyCuts', payload);
      if (p.safe && state.safePrepared) {
        try {
          // os trechos removidos (tempos originais) viram um WAV só, que o
          // Premiere importa como áudio puro: nada aparece nas faixas de vídeo
          const pieces = await PP.host('safePieces', { ranges: state.ranges.slice() });
          if (!pieces || !pieces.pieces || !pieces.pieces.length) {
            log('Modo seguro: ' + ((pieces && pieces.reason) || 'nada para guardar') + '.', 'err');
          } else {
            const out = state.backupDir
              ? state.backupDir + '\\' + String((state.seq && state.seq.name) || 'Sequência')
                  .replace(/[\\/:*?"<>|]/g, '-') + ' audio ' +
                  new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '.wav'
              : undefined;
            const wav = await PP.engineFetch('/safeclip', { pieces: pieces.pieces, out: out });
            const s = await PP.host('placeSafeWav', { path: wav.path, seconds: wav.seconds });
            if (s && s.created) {
              state.safeTrack = s.trackIndex;
              log('Modo seguro: ' + s.label + ' guardou ' + String(s.seconds).replace('.', ',') +
                ' s de áudio removido em faixa muda.', 'ok');
            } else {
              log('Modo seguro: ' + ((s && s.reason) || 'a faixa não foi criada') + '.', 'err');
            }
          }
        } catch (e) { log('Modo seguro não concluiu: ' + (e.message || e), 'err'); }
      }
      progress(100, 'Concluído');
      progressDone();
      $('#undoRow').classList.remove('hidden');
      $('#undoText').textContent = res.applied + ' corte(s) aplicado(s) · ' + PP.fmtDuration(res.removedSeconds || 0) + ' removidos';
      log('Aplicado: ' + res.applied + ' corte(s).', 'ok');
      if (res.failed) {
        log(res.failed + ' corte(s) falharam.', 'err');
        (res.errors || []).slice(0, 3).forEach(function (msg) { log('- ' + msg, 'err'); });
      }
      state.ranges = [];
      $('#results').classList.add('hidden');
      await loadSequence();
    } catch (e) {
      $('#progressWrap').classList.add('hidden');
      fail(e.message || String(e));
    } finally {
      state.busy = false;
      $('#applyBtn').disabled = false;
    }
  }

  /* ------------------------------------------------------- calibração */
  async function calibrate() {
    if (state.busy) return;
    state.busy = true;
    clearError();
    const btn = $('#calibrateBtn');
    btn.disabled = true;
    try {
      if (!state.seq) await loadSequence();
      const tracks = state.seq.audioTracks || [];
      let target = tracks.find(function (t) { return t.index === 2 && t.clips > 0; }) ||
                   tracks.find(function (t) { return t.clips > 0; }) || tracks[0];
      if (!target) throw new Error('A sequência não tem faixa de áudio com mídia.');
      progress(10, 'Medindo a faixa ' + target.name + '…');
      const levels = await fetchLevels(target.index);
      progress(60, 'Calculando o perfil ideal…');
      const prof = await PP.engineFetch('/calibrate', {
        levels: levels,
        fps: state.seq.fps,
        duration: state.seq.duration,
      });
      if (!prof.ok) throw new Error(prof.error || 'Calibração falhou.');
      Object.assign(state.prefs, {
        threshold: prof.threshold,
        minSilence: prof.minSilence,
        padding: prof.padding,
        merge: prof.merge,
        minKeep: prof.minKeep,
      });
      savePrefs();
      syncControls();
      $('#calibTag').textContent = 'Calibrado';
      $('#calibName').textContent = prof.name;
      $('#calibSub').textContent = 'Faixa ' + target.name + ' · ' + prof.silenceRuns + ' pausas medidas';
      renderCalibMetrics(prof);
      progress(100, 'Perfil aplicado');
      progressDone();
      log('Perfil calibrado: limiar ' + prof.threshold + ' dB, silêncio mínimo ' + prof.minSilence + ' s.', 'ok');
      state.levels = levels;
      state.analysis = { levels: levels, trackIndex: target.index };
    } catch (e) {
      $('#progressWrap').classList.add('hidden');
      fail('Calibração: ' + (e.message || e));
    } finally {
      state.busy = false;
      btn.disabled = false;
    }
  }

  function renderCalibMetrics(prof) {
    const box = $('#calibMetrics');
    box.classList.remove('hidden');
    const rows = [
      ['Ruído de fundo', prof.noiseFloor + ' dB'],
      ['Nível de fala', prof.speechLevel + ' dB'],
      ['Silêncio na faixa', prof.silenceRatio + '%'],
      ['Pausa mediana', String(prof.medianPause).replace('.', ',') + ' s'],
    ];
    box.innerHTML = rows.map(function (r) {
      return '<div class="calibMetric"><span>' + r[0] + '</span><b>' + r[1] + '</b></div>';
    }).join('');
  }

  /* ----------------------------------------------------------- wiring */
  function wire() {
    bindRange('threshold', 'threshold', function (v) { return '−' + Math.abs(v) + ' dB'; });
    bindRange('minSilence', 'minSilence', function (v) { return fmtSec(v); });
    bindRange('padding', 'padding', function (v) { return fmtMs(v); });
    bindRange('merge', 'merge', function (v) { return fmtMs(v); });
    bindRange('minKeep', 'minKeep', function (v) { return fmtMs(v); });
    bindRange('sens', 'sens', function (v) { return String(v); });

    $('#includeGaps').addEventListener('change', function (e) { state.prefs.includeGaps = e.target.checked; savePrefs(); });
    $('#speechAI').addEventListener('change', function (e) { state.prefs.speechAI = e.target.checked; savePrefs(); });
    $('#backupOn').addEventListener('change', function (e) { state.prefs.backup = e.target.checked; savePrefs(); });
    $('#safeMode').addEventListener('change', function (e) { state.prefs.safe = e.target.checked; savePrefs(); });

    $('#modeGeneral').addEventListener('click', function () { setMode('general'); });
    $('#modeLeague').addEventListener('click', function () { setMode('league'); });
    $('#analyzeBtn').addEventListener('click', analyze);
    $('#applyBtn').addEventListener('click', applyCuts);
    $('#calibrateBtn').addEventListener('click', calibrate);
    $('#refreshBtn').addEventListener('click', loadSequence);
    $('#clearLog').addEventListener('click', function () { $('#logBox').innerHTML = ''; });
    $('#resetBtn').addEventListener('click', function () {
      state.prefs = Object.assign({}, DEFAULTS, { track: state.prefs.track });
      savePrefs();
      syncControls();
      $('#calibTag').textContent = 'Padrão';
      $('#calibSub').textContent = 'Baseado no áudio real da faixa A3';
      $('#calibMetrics').classList.add('hidden');
      log('Parâmetros restaurados para o padrão Nappy.', 'ok');
    });
    $('#settingsBtn').addEventListener('click', function () { $('#helpModal').classList.add('open'); });
    $('#helpBtn').addEventListener('click', function () { $('#helpModal').classList.add('open'); });
    PP.$$('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { document.getElementById(b.getAttribute('data-close')).classList.remove('open'); });
    });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') PP.$$('.modalBack.open').forEach(function (m) { m.classList.remove('open'); });
    });
  }

  loadPrefs();
  wire();
  syncControls();
  loadSequence();
})();
