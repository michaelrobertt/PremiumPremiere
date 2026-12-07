'use strict';
/* Central: mostra estado do Premiere e do motor, e guia o usuário até o módulo. */

(function () {
  const $ = PP.$;

  function setDot(state, label) {
    const dot = $('#hostDot');
    dot.className = 'dot ' + state;
    $('#hostLabel').textContent = label;
  }

  async function loadSequence() {
    try {
      await PP.ensureHost();
      const info = await PP.host('seqInfo');
      setDot('live', 'Premiere conectado');
      $('#seqPill').textContent = info.fps + ' fps';
      const box = $('#seqBox');
      box.innerHTML = '';
      const name = PP.el('div', '', info.name);
      name.style.cssText = 'color:var(--text);font-size:13px;font-weight:600;margin-bottom:2px';
      box.appendChild(name);
      const meta = PP.el('div', '', PP.fmtDuration(info.duration) + ' · ' + info.audioTracks.length + ' faixas de áudio · ' + info.videoTracks.length + ' de vídeo');
      box.appendChild(meta);
      if (info.lockedTracks && info.lockedTracks.length) {
        const warn = PP.el('div', 'banner warn');
        warn.style.marginTop = '8px';
        warn.innerHTML = '<svg><use href="#i-shield"/></svg><div>Há faixas bloqueadas: ' + info.lockedTracks.join(', ') + '. Desbloqueie antes de cortar.</div>';
        box.appendChild(warn);
      }
    } catch (e) {
      setDot('off', 'Sem conexão');
      $('#seqBox').textContent = e.message || String(e);
    }
  }

  async function loadEngine() {
    const banner = $('#engineBanner');
    try {
      await PP.startEngine();
      const h = await PP.engineHealth();
      banner.classList.add('hidden');
      $('#depVersion').textContent = h.version;
      $('#depAv').textContent = h.deps.av && h.deps.av.indexOf('missing') === -1 ? h.deps.av : 'ausente';
      const w = h.deps.faster_whisper;
      $('#depWhisper').textContent = w && w.indexOf('missing') === -1 ? w : 'não instalado';
      $('#depGpu').textContent = h.gpu.cuda > 0 ? 'CUDA ativa' : 'CPU';
      $('#gpuLabel').textContent = h.gpu.cuda > 0 ? 'GPU pronta' : 'CPU';
      $('#gpuPill').querySelector('.dot') || null;
      const dot = PP.el('span', 'dot live');
      $('#gpuPill').insertBefore(dot, $('#gpuPill').firstChild);
    } catch (e) {
      const missing = String(e.message || e).indexOf('ENGINE_MISSING') > -1;
      banner.classList.remove('hidden');
      $('#engineText').textContent = missing
        ? 'Motor local não encontrado. Rode o instalador do PremiumPremiere para preparar o ambiente de IA.'
        : 'O motor local não iniciou: ' + (e.message || e);
      $('#gpuLabel').textContent = 'Motor offline';
      $('#depVersion').textContent = '—';
    }
  }

  function openModule(name) {
    const cs = new CSInterface();
    const id = 'com.nappy.premiumpremiere.' + name;
    try {
      cs.requestOpenExtension(id);
    } catch (e) {
      window.__adobe_cep__.requestOpenExtension(id);
    }
  }

  function wire() {
    PP.$$('[data-open]').forEach(function (btn) {
      btn.addEventListener('click', function () { openModule(btn.getAttribute('data-open')); });
    });
    PP.$$('[data-close]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        document.getElementById(btn.getAttribute('data-close')).classList.remove('open');
      });
    });
    $('#helpBtn').addEventListener('click', function () { $('#helpModal').classList.add('open'); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') PP.$$('.modalBack.open').forEach(function (m) { m.classList.remove('open'); });
    });
  }

  wire();
  loadSequence();
  loadEngine();
})();
