'use strict';
/* Legendas IA — transcreve a faixa com IA local, monta blocos de legenda
   sincronizados e entrega ao Premiere como .srt. */

(function () {
  const $ = PP.$;
  const PREF_KEY = 'premiumpremiere.captions.v1';

  const DEFAULTS = {
    model: 'small',
    language: 'pt',
    league: true,
    maxChars: 42,
    maxDur: 6,
    highlight: true,
    track: null,
  };

  const state = {
    prefs: Object.assign({}, DEFAULTS),
    seq: null,
    words: [],
    cues: [],
    busy: false,
    segs: [],
  };

  /* ------------------------------------------------ preferências ---- */
  function savePrefs() {
    try { localStorage.setItem(PREF_KEY, JSON.stringify(state.prefs)); } catch (e) {}
  }
  function loadPrefs() {
    try {
      const raw = localStorage.getItem(PREF_KEY);
      if (raw) state.prefs = Object.assign({}, DEFAULTS, JSON.parse(raw));
    } catch (e) {}
  }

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
    $('#errText').textContent = msg;
    $('#errBanner').classList.remove('hidden');
    log(msg, 'err');
  }
  function progress(pct, text) {
    $('#progressWrap').classList.remove('hidden');
    $('#progressBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('#progressPct').textContent = Math.round(pct) + '%';
    if (text) $('#progressText').textContent = text;
  }

  function paintSlider(input) {
    const min = Number(input.min), max = Number(input.max);
    const pct = ((Number(input.value) - min) / (max - min)) * 100;
    input.style.setProperty('--fill', pct + '%');
  }

  /* ------------------------------------------------------- sequência */
  async function loadSequence() {
    try {
      await PP.ensureHost();
      const info = await PP.host('seqInfo');
      state.seq = info;
      $('#seqName').textContent = info.name;
      $('#seqMeta').textContent = PP.fmtDuration(info.duration) + ' · ' + info.fps + ' fps';
      const select = $('#audioTrack');
      select.innerHTML = '';
      info.audioTracks.forEach(function (t) {
        const opt = document.createElement('option');
        opt.value = String(t.index);
        opt.textContent = t.label + (t.clips ? '' : ' (vazia)');
        select.appendChild(opt);
      });
      const a3 = info.audioTracks.find(function (t) { return t.index === 2 && t.clips > 0; });
      const firstFull = info.audioTracks.find(function (t) { return t.clips > 0; });
      const chosen = state.prefs.track !== null ? state.prefs.track : (a3 ? a3.index : (firstFull ? firstFull.index : 0));
      select.value = String(chosen);
      state.prefs.track = Number(select.value);
      $('#errBanner').classList.add('hidden');
    } catch (e) {
      fail('Não consegui ler a sequência: ' + (e.message || e));
    }
  }

  /* -------------------------------------------------------- motor ---- */
  async function checkEngine() {
    try {
      await PP.startEngine();
      const h = await PP.engineHealth();
      const w = h.deps.faster_whisper || '';
      const missing = w.indexOf('missing') > -1;
      $('#installBanner').classList.toggle('hidden', !missing);
      if (!missing) log('IA local pronta' + (h.gpu.cuda > 0 ? ' (GPU CUDA)' : ' (CPU)') + '.', 'ok');
      else $('#installText').textContent = 'A IA local precisa ser baixada uma única vez (fica na sua máquina).';
      return !missing;
    } catch (e) {
      const msg = String(e.message || e);
      if (msg.indexOf('ENGINE_MISSING') > -1) {
        fail('Motor local não encontrado. Rode o instalador do PremiumPremiere.');
      } else {
        fail('Motor local: ' + msg);
      }
      return false;
    }
  }

  async function installDeps() {
    $('#installBtn').disabled = true;
    try {
      const res = await PP.engineFetch('/install-deps', {});
      const jid = res.job;
      await pollJob(jid, function (job) { progress(job.progress * 100, job.message); });
      log('IA local instalada.', 'ok');
      $('#installBanner').classList.add('hidden');
    } catch (e) {
      fail('Instalação: ' + (e.message || e));
    } finally {
      $('#installBtn').disabled = false;
      $('#progressWrap').classList.add('hidden');
    }
  }

  async function pollJob(jid, onUpdate) {
    for (;;) {
      const res = await PP.engineFetch('/job/' + jid);
      const job = res.job;
      if (onUpdate) onUpdate(job);
      if (job.state !== 'running') {
        if (job.state === 'error') throw new Error(job.error || 'A tarefa falhou.');
        return job;
      }
      await new Promise(function (r) { setTimeout(r, 700); });
    }
  }

  /* ----------------------------------------------------- transcrição - */
  async function transcribe() {
    if (state.busy) return;
    state.busy = true;
    $('#errBanner').classList.add('hidden');
    $('#transcribeBtn').disabled = true;
    try {
      if (!state.seq) await loadSequence();
      const ok = await checkEngine();
      if (!ok) throw new Error('Instale a IA local antes de transcrever.');
      const trackIndex = Number($('#audioTrack').value);
      progress(4, 'Lendo clipes da faixa…');
      const map = await PP.host('trackClips', { trackIndex: trackIndex });
      const clips = (map.clips || []).filter(function (c) { return !!c.path; }).map(function (c) {
        const span = Math.max(0, c.end - c.start);
        const speed = Number(c.speed) || 1;
        return { path: c.path, start: c.start, end: c.end, srcIn: c.inPoint, srcOut: c.inPoint + span * speed };
      });
      if (!clips.length) throw new Error('Esta faixa não tem mídia de áudio acessível.');
      progress(8, 'Enviando áudio ao motor local…');
      const res = await PP.engineFetch('/transcribe', {
        clips: clips,
        duration: state.seq.duration,
        model: state.prefs.model,
        language: state.prefs.language || null,
        vad: true,
      });
      const job = await pollJob(res.job, function (j) { progress(10 + j.progress * 85, j.message); });
      const result = job.result || {};
      state.segs = result.segments || [];
      state.words = [];
      state.segs.forEach(function (seg) {
        (seg.words || []).forEach(function (w) { state.words.push(w); });
      });
      if (!state.words.length) throw new Error('A IA não reconheceu fala nesta faixa.');
      progress(96, 'Montando blocos de legenda…');
      state.cues = await buildCues(state.words);
      progress(100, 'Pronto');
      setTimeout(function () { $('#progressWrap').classList.add('hidden'); }, 500);
      renderCues();
      log('Transcrição concluída: ' + state.words.length + ' palavras, ' + state.cues.length + ' blocos.', 'ok');
    } catch (e) {
      $('#progressWrap').classList.add('hidden');
      fail(e.message || String(e));
    } finally {
      state.busy = false;
      $('#transcribeBtn').disabled = false;
    }
  }

  /* --------------------------------------------------------- blocos -- */
  function cleanText(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  // Slang runs on the words, before blocking, so line breaks and reading
  // speed are measured on the text that will actually be shown. One request:
  // the glossary maps word by word and never inserts a newline.
  async function normalizeWords(words) {
    if (!state.prefs.league || !words.length) return words;
    try {
      const res = await PP.engineFetch('/slang', {
        text: words.map(function (w) { return cleanText(w.text); }).join('\n'),
        enabled: true,
      });
      const out = String(res.text || '').split('\n');
      if (out.length !== words.length) return words;
      return words.map(function (w, i) { return Object.assign({}, w, { text: out[i] }); });
    } catch (e) {
      return words;
    }
  }

  async function buildCues(words) {
    const tidy = await normalizeWords(words);
    const res = NappyCaptions.buildCues(tidy, {
      maxChars: Number(state.prefs.maxChars) || 42,
      maxDur: Math.min(7, Number(state.prefs.maxDur) || 6),
      fps: (state.seq && state.seq.fps) || 30,
    });
    if (res.issues.length) {
      log(res.issues.length + ' bloco(s) acima de 17 caracteres/s ou abaixo de 5/6 s: a fala é rápida ' +
        'demais para o tempo disponível. Revise ou condense esses blocos.', 'err');
    }
    return res.cues;
  }

  /* ----------------------------------------------------------- vista - */
  function renderCues() {
    $('#resultCard').classList.remove('hidden');
    $('#cuePill').textContent = state.cues.length + ' blocos';
    const list = $('#cueList');
    list.innerHTML = '';
    state.cues.slice(0, 40).forEach(function (cue) {
      const box = document.createElement('div');
      box.className = 'cue';
      const time = document.createElement('span');
      time.className = 'cueTime';
      time.textContent = PP.timecode(cue.start) + ' → ' + PP.timecode(cue.end);
      const text = document.createElement('div');
      text.className = 'cueText';
      text.textContent = cue.text;
      text.style.whiteSpace = 'pre-line';
      box.appendChild(time);
      box.appendChild(text);
      list.appendChild(box);
    });
  }

  /* -------------------------------------------------------- saída ---- */
  function toSrt() {
    return NappyCaptions.toSrt(state.cues);
  }

  function writeFile(path, contents) {
    const fs = PP.node('fs');
    if (!fs) throw new Error('Sem acesso a arquivos neste painel.');
    fs.writeFileSync(path, contents, 'utf8');
    return path;
  }

  function tempPath(name) {
    const os = PP.node('os');
    const path = PP.node('path');
    if (!os || !path) throw new Error('Sem acesso a arquivos neste painel.');
    const base = os.tmpdir();
    return path.join(base, name);
  }

  async function saveSrt() {
    try {
      if (!state.cues.length) throw new Error('Nada transcrito ainda.');
      const name = 'PremiumPremiere_' + (state.seq ? state.seq.name.replace(/[^\w\-]+/g, '_') : 'legendas') + '.srt';
      const target = tempPath(name);
      writeFile(target, toSrt());
      log('SRT salvo em ' + target, 'ok');
      $('#insertHintText').textContent = 'SRT salvo em: ' + target;
    } catch (e) {
      fail('Salvar SRT: ' + (e.message || e));
    }
  }

  async function insertInPremiere() {
    if (!state.cues.length) { fail('Nada transcrito ainda.'); return; }
    $('#insertBtn').disabled = true;
    try {
      $('#errBanner').classList.add('hidden');
      state.seq = await PP.host('seqInfo');
      const name = 'PremiumPremiere_' + (state.seq ? state.seq.name.replace(/[^\w\-]+/g, '_') : 'legendas') + '.srt';
      const target = tempPath(name);
      writeFile(target, toSrt());
      await PP.ensureHost();
      const info = await PP.host('captionInfo');
      log('Faixas de legenda na sequência: ' + Math.max(0, info.count));
      const res = await PP.host('insertSrt', { path: target, at: 0 });
      if (!res.created) throw new Error(res.reason || 'A API não criou a faixa de legendas.');
      log('Legendas inseridas na timeline a partir de ' + PP.timecode(0) + '.', 'ok');
      $('#insertHintText').textContent = 'Legendas aplicadas na sequência "' + (state.seq ? state.seq.name : '') + '".';
    } catch (e) {
      fail('Inserir no Premiere: ' + (e.message || e));
    } finally {
      $('#insertBtn').disabled = false;
    }
  }

  /* ---------------------------------------------------------- wiring - */
  function syncControls() {
    const p = state.prefs;
    $('#model').value = p.model;
    $('#language').value = p.language;
    $('#leagueMode').checked = !!p.league;
    $('#highlight').checked = !!p.highlight;
    $('#maxChars').value = p.maxChars;
    $('#maxCharsOut').textContent = p.maxChars;
    $('#maxDur').value = p.maxDur;
    $('#maxDurOut').textContent = String(p.maxDur).replace('.', ',') + ' s';
    paintSlider($('#maxChars'));
    paintSlider($('#maxDur'));
  }

  function wire() {
    $('#model').addEventListener('change', function (e) { state.prefs.model = e.target.value; savePrefs(); });
    $('#language').addEventListener('change', function (e) { state.prefs.language = e.target.value; savePrefs(); });
    $('#audioTrack').addEventListener('change', function (e) { state.prefs.track = Number(e.target.value); savePrefs(); });
    $('#leagueMode').addEventListener('change', function (e) { state.prefs.league = e.target.checked; savePrefs(); });
    $('#highlight').addEventListener('change', function (e) { state.prefs.highlight = e.target.checked; savePrefs(); });
    $('#maxChars').addEventListener('input', function (e) {
      state.prefs.maxChars = Number(e.target.value);
      $('#maxCharsOut').textContent = e.target.value;
      paintSlider(e.target);
      savePrefs();
    });
    $('#maxDur').addEventListener('input', function (e) {
      state.prefs.maxDur = Number(e.target.value);
      $('#maxDurOut').textContent = String(e.target.value).replace('.', ',') + ' s';
      paintSlider(e.target);
      savePrefs();
    });
    $('#transcribeBtn').addEventListener('click', transcribe);
    $('#installBtn').addEventListener('click', installDeps);
    $('#srtBtn').addEventListener('click', saveSrt);
    $('#insertBtn').addEventListener('click', insertInPremiere);
    $('#refreshBtn').addEventListener('click', loadSequence);
    $('#clearLog').addEventListener('click', function () { $('#logBox').innerHTML = ''; });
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
  checkEngine();
})();
