'use strict';
/* PremiumPremiere — ponte compartilhada pelos painéis:
   · fala com o Premiere via ExtendScript (CSInterface)
   · fala com o motor local em Python (127.0.0.1 + token)
   · guarda preferências no localStorage do painel. */

const PP = (function () {
  /* O CEP expõe window.cep_node com { global, process, Buffer, require }.
     Módulos como fs/child_process só existem via require — este atalho resolve. */
  function nodeMod(name) {
    const n = window.cep_node;
    if (!n) return null;
    if (n[name]) return n[name];
    try { return n.require ? n.require(name) : null; } catch (e) { return null; }
  }

  const extRoot = (function () {
    try {
      const sysPath = nodeMod('path');
      const cs = window.__adobe_cep__;
      let p = cs && cs.getSystemPath ? cs.getSystemPath('extension') : '';
      return (p || '').replace(/[\\/]+$/, '');
    } catch (e) { return ''; }
  })();

  const isWin = navigator.platform.toLowerCase().indexOf('win') > -1;
  const sep = isWin ? '\\' : '/';

  function fromRoot(rel) { return extRoot ? extRoot + sep + rel.replace(/[\\/]+/g, sep) : rel; }

  /* --------------------------------------------------- host (JSX) ---- */
  function scriptLiteral(value) {
    // JSON.stringify quebra barras invertidas neste engine; montamos à mão.
    const s = String(value);
    let out = '"';
    for (let i = 0; i < s.length; i++) {
      const c = s.charAt(i);
      if (c === '\\') out += '\\\\';
      else if (c === '"') out += '\\"';
      else if (c === '\n') out += '\\n';
      else if (c === '\r') out += '\\r';
      else if (c === '\t') out += '\\t';
      else out += c;
    }
    return out + '"';
  }

  function evalScript(expr) {
    return new Promise(function (resolve, reject) {
      if (!window.__adobe_cep__) { reject(new Error('Fora do Premiere.')); return; }
      window.__adobe_cep__.evalScript(expr, function (res) {
        if (res === 'EvalScript error.' || res === '' || res === undefined) {
          reject(new Error('O host do Premiere não respondeu.'));
          return;
        }
        resolve(res);
      });
    });
  }

  async function host(fn, arg) {
    const payload = JSON.stringify(arg === undefined ? {} : arg);
    const expr = '$._nappy.' + fn + '(' + scriptLiteral(payload) + ')';
    const raw = await evalScript(expr);
    let data;
    try { data = JSON.parse(raw); } catch (e) { throw new Error('Resposta inválida do Premiere: ' + String(raw).slice(0, 160)); }
    if (!data || data.ok !== true) throw new Error((data && data.error) || 'Ação recusada pelo Premiere.');
    return data;
  }

  let hostReady = null;
  async function ensureHost() {
    if (hostReady) return hostReady;
    hostReady = (async function () {
      const ping = await evalScript('typeof $ !== "undefined" ? "$ok" : "no$"');
      if (ping !== '$ok') throw new Error('Sem acesso ao engine do Premiere.');
      const probe = await evalScript('typeof $._nappy');
      if (probe === 'undefined') {
        const path = scriptLiteral(fromRoot('jsx/host.jsx'));
        await evalScript('$.evalFile(' + path + ');');
      }
      const v = await evalScript('$._nappy.VERSION');
      return String(v).replace(/"/g, '');
    })();
    hostReady.catch(function () { hostReady = null; });
    return hostReady;
  }

  /* ------------------------------------------------ motor (Python) --- */
  const ENGINE = {
    proc: null,
    port: 0,
    token: '',
    starting: null,
    health: null,
  };

  // O motor pode viver junto do painel (instalação .ccx), na pasta de dados
  // do usuário ou na pasta de desenvolvimento. A primeira que existir vence.
  function engineRoots() {
    const fs = nodeMod('fs');
    const roots = [];
    roots.push(fromRoot('engine'));
    try {
      const sep2 = fromRoot('x')[0] === '/' ? '/' : '\\';
      const local = (window.cep_node && window.cep_node.process && window.cep_node.process.env.LOCALAPPDATA) || '';
      if (local) roots.push(local + sep2 + 'PremiumPremiere' + sep2 + 'engine');
    } catch (e) { /* sem env */ }
    if (isWin) roots.push('C:\\PremiumPremiere\\engine');
    if (fs) {
      for (let i = 0; i < roots.length; i++) {
        try { if (fs.existsSync(roots[i] + (isWin ? '\\pp_engine.py' : '/pp_engine.py'))) return roots[i]; } catch (e2) {}
      }
    }
    return roots[0];
  }

  function engineExe() {
    // pythonw evita janela de console; o venv fica ao lado do painel
    const root = engineRoots();
    return isWin ? root + '\\.venv\\Scripts\\pythonw.exe' : root + '/.venv/bin/python';
  }
  function engineScript() { return engineRoots() + (isWin ? '\\pp_engine.py' : '/pp_engine.py'); }

  function spawnEngine() {
    const cp = nodeMod('child_process');
    if (!cp) return null;
    const nodeFs = nodeMod('fs');
    if (!nodeFs.existsSync(engineExe())) return null;
    const proc = cp.spawn(engineExe(), [engineScript()], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return proc;
  }

  function startEngine() {
    if (ENGINE.starting) return ENGINE.starting;
    ENGINE.starting = new Promise(function (resolve, reject) {
      let proc;
      try { proc = spawnEngine(); } catch (e) { reject(e); return; }
      if (!proc) { reject(new Error('ENGINE_MISSING')); return; }
      ENGINE.proc = proc;
      let buf = '';
      const timer = setTimeout(function () {
        try { proc.kill(); } catch (e) {}
        reject(new Error('O motor local não iniciou a tempo.'));
      }, 20000);
      proc.stdout.on('data', function (chunk) {
        buf += chunk.toString('utf8');
        const nl = buf.indexOf('\n');
        if (nl === -1) return;
        const line = buf.slice(0, nl).trim();
        try {
          const hello = JSON.parse(line);
          if (hello && hello.ready) {
            clearTimeout(timer);
            ENGINE.port = hello.port;
            ENGINE.token = hello.token;
            resolve(hello);
          }
        } catch (e) { /* linha de log */ }
      });
      proc.stderr.on('data', function () { });
      proc.on('exit', function () { ENGINE.proc = null; ENGINE.port = 0; });
    });
    ENGINE.starting.catch(function () { ENGINE.starting = null; });
    return ENGINE.starting;
  }

  async function engineFetch(path, body) {
    if (!ENGINE.port) await startEngine();
    const url = 'http://127.0.0.1:' + ENGINE.port + path;
    const opts = {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-PP-Token': ENGINE.token, 'Content-Type': 'application/json' },
    };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const res = await fetch(url, opts);
    const json = await res.json();
    if (json && json.ok === false) throw new Error(json.error || 'Falha no motor local.');
    return json;
  }

  async function engineHealth() {
    const res = await fetch('http://127.0.0.1:' + ENGINE.port + '/health');
    return res.json();
  }

  /* ------------------------------------------------------- helpers --- */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function timecode(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = Math.floor(s % 60);
    const cs = Math.floor((s % 1) * 100);
    const p = function (n) { return (n < 10 ? '0' : '') + n; };
    return (h > 0 ? p(h) + ':' : '') + p(m) + ':' + p(sec) + '.' + p(cs);
  }

  function fmtDuration(seconds) {
    const s = Number(seconds) || 0;
    if (s < 60) return s.toFixed(1).replace('.', ',') + ' s';
    const m = Math.floor(s / 60);
    const r = Math.round(s % 60);
    return m + ' min ' + r + ' s';
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  const ICONS = {
    gear: 'M12 15.5A3.5 3.5 0 1 0 12 8.5a3.5 3.5 0 0 0 0 7Z',
  };

  return {
    extRoot: extRoot,
    fromRoot: fromRoot,
    node: nodeMod,
    engineRoots: engineRoots,
    engineExe: engineExe,
    host: host,
    ensureHost: ensureHost,
    evalScript: evalScript,
    startEngine: startEngine,
    engineFetch: engineFetch,
    engineHealth: engineHealth,
    engine: ENGINE,
    $: $, $$: $$,
    timecode: timecode,
    fmtDuration: fmtDuration,
    el: el,
  };
})();

window.PP = PP;
