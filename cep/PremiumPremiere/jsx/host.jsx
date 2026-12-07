/* NappySilencio — Premiere host script (ExtendScript).
 *
 * Every public method answers with a JSON string:
 *   {"ok":true, ...data}  /  {"ok":false, "message":"..."}
 * The panel talks to it through CSInterface.evalScript("$._nappy.fn(<json>)").
 *
 * Editing model: silence detection runs in the panel and hands over ranges in
 * sequence time. Cuts use Premiere's own Extract command (sequence in/out plus
 * QE extract), which ripples every targeted and sync-locked track together, so
 * video, captions and zoom keyframes stay in sync. Targeting and sync-lock are
 * forced on for the run and restored afterwards. Sequence data is read through
 * the documented DOM; only the extract step uses the QE DOM.
 */

$._nappy = {

  _jsonStringify: function (v) {
    if (typeof JSON !== 'undefined' && typeof JSON.stringify === 'function') {
      return JSON.stringify(v);
    }
    var esc = function (s) {
      var out = '';
      for (var i = 0; i < s.length; i++) {
        var c = s.charAt(i);
        var code = s.charCodeAt(i);
        if (c === '"') { out += '\\"'; }
        else if (c === '\\') { out += '\\\\'; }
        else if (c === '\n') { out += '\\n'; }
        else if (c === '\r') { out += '\\r'; }
        else if (c === '\t') { out += '\\t'; }
        else if (code < 32) { out += '\\u' + ('0000' + code.toString(16)).slice(-4); }
        else { out += c; }
      }
      return out;
    };
    var walk = function (o) {
      if (o === null || typeof o === 'undefined') { return 'null'; }
      var t = typeof o;
      if (t === 'number') { return isFinite(o) ? String(o) : 'null'; }
      if (t === 'boolean') { return o ? 'true' : 'false'; }
      if (t === 'string') { return '"' + esc(o) + '"'; }
      if (t === 'function') { return 'null'; }
      if (o instanceof Array) {
        var parts = [];
        for (var i = 0; i < o.length; i++) { parts.push(walk(o[i])); }
        return '[' + parts.join(',') + ']';
      }
      var keys = [];
      for (var k in o) {
        if (Object.prototype.hasOwnProperty.call(o, k) && typeof o[k] !== 'function') { keys.push(walk(k) + ':' + walk(o[k])); }
      }
      return '{' + keys.join(',') + '}';
    };
    return walk(v === undefined ? null : v);
  },

  _jsonParse: function (text) {
    if (typeof JSON !== 'undefined' && typeof JSON.parse === 'function') {
      return JSON.parse(text);
    }
    var i = 0;
    var s = String(text);
    var ws = function () { while (i < s.length && ' \n\r\t'.indexOf(s.charAt(i)) > -1) { i++; } };
    var fail = function () { throw new Error('JSON inválido em ' + i); };
    var readString = function () {
      var out = '';
      i++;
      while (i < s.length) {
        var c = s.charAt(i);
        if (c === '"') { i++; return out; }
        if (c === '\\') {
          i++;
          var e = s.charAt(i);
          if (e === 'n') { out += '\n'; }
          else if (e === 'r') { out += '\r'; }
          else if (e === 't') { out += '\t'; }
          else if (e === 'b') { out += '\b'; }
          else if (e === 'f') { out += '\f'; }
          else if (e === 'u') { out += String.fromCharCode(parseInt(s.substr(i + 1, 4), 16)); i += 4; }
          else { out += e; }
          i++;
        } else { out += c; i++; }
      }
      fail();
    };
    var value = function () {
      ws();
      var c = s.charAt(i);
      if (c === '{') {
        i++;
        var obj = {};
        ws();
        if (s.charAt(i) === '}') { i++; return obj; }
        while (true) {
          ws();
          var key = s.charAt(i) === '"' ? readString() : (fail(), '');
          ws();
          if (s.charAt(i) !== ':') { fail(); }
          i++;
          obj[key] = value();
          ws();
          var d = s.charAt(i++);
          if (d === '}') { return obj; }
          if (d !== ',') { fail(); }
        }
      }
      if (c === '[') {
        i++;
        var arr = [];
        ws();
        if (s.charAt(i) === ']') { i++; return arr; }
        while (true) {
          arr.push(value());
          ws();
          var d2 = s.charAt(i++);
          if (d2 === ']') { return arr; }
          if (d2 !== ',') { fail(); }
        }
      }
      if (c === '"') { return readString(); }
      var start = i;
      while (i < s.length && ',}] \n\r\t'.indexOf(s.charAt(i)) === -1) { i++; }
      var tok = s.substring(start, i);
      if (tok === 'true') { return true; }
      if (tok === 'false') { return false; }
      if (tok === 'null') { return null; }
      var n = Number(tok);
      if (!isNaN(n)) { return n; }
      fail();
    };
    var res = value();
    ws();
    if (i !== s.length) { fail(); }
    return res;
  },

  VERSION: '2.0.1',
  TICKS_PER_SECOND: 254016000000,
  NO_POINT: -400000,
  MARKER_PREFIX: 'NappySilencio ',

  _ok: function (o) { o.ok = true; return this._jsonStringify(o); },

  _err: function (message, extra) {
    var o = extra || {};
    o.ok = false;
    o.message = String(message);
    // The panel reads `error`; ExtendScript keeps the error object readable.
    o.error = String(message);
    return this._jsonStringify(o);
  },

  _seq: function () {
    try {
      if (!app.project) { return null; }
      return app.project.activeSequence || null;
    } catch (e) { return null; }
  },

  _fps: function (seq) {
    try {
      var tb = Number(seq.timebase);
      if (tb > 0) { return this.TICKS_PER_SECOND / tb; }
    } catch (e) { /* fall through */ }
    try {
      var st = seq.getSettings();
      var d = st.videoFrameRate.seconds;
      if (d > 0) { return 1 / d; }
    } catch (e2) { /* fall through */ }
    return 25;
  },

  _trackEnd: function (track) {
    var max = 0;
    try {
      var clips = track.clips;
      for (var i = 0; i < clips.numItems; i++) {
        var e = clips[i].end.seconds;
        if (e > max) { max = e; }
      }
    } catch (e2) { /* ignore */ }
    return max;
  },

  _end: function (seq) {
    var max = 0;
    var groups = [seq.videoTracks, seq.audioTracks];
    for (var g = 0; g < groups.length; g++) {
      for (var i = 0; i < groups[g].numTracks; i++) {
        var e = this._trackEnd(groups[g][i]);
        if (e > max) { max = e; }
      }
    }
    return max;
  },

  _allTracks: function (seq) {
    var out = [];
    var i;
    for (i = 0; i < seq.videoTracks.numTracks; i++) {
      out.push({ kind: 'video', index: i, track: seq.videoTracks[i] });
    }
    for (i = 0; i < seq.audioTracks.numTracks; i++) {
      out.push({ kind: 'audio', index: i, track: seq.audioTracks[i] });
    }
    return out;
  },

  _label: function (kind, index) {
    return (kind === 'video' ? 'V' : 'A') + (index + 1);
  },

  _locked: function (track) {
    try { return !!track.isLocked(); } catch (e) { return false; }
  },

  _trackName: function (track) {
    try { if (track.name) { return String(track.name); } } catch (e) { /* ignore */ }
    return '';
  },

  _qe: function () {
    if (this._qeApi) { return this._qeApi; }
    try {
      if (typeof qe === 'undefined') { app.enableQE(); }
      if (typeof qe !== 'undefined') { this._qeApi = qe; return qe; }
    } catch (e) { /* unavailable */ }
    return null;
  },

  _qseq: function () {
    var q = this._qe();
    if (!q) { return null; }
    try { return q.project.getActiveSequence(); } catch (e) { return null; }
  },

  _qtrack: function (qseq, kind, index) {
    try {
      return kind === 'video'
        ? qseq.getVideoTrackAt(index)
        : qseq.getAudioTrackAt(index);
    } catch (e) { return null; }
  },

  _stamp: function () {
    var d = new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate()) + '-' +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  },

  _dirOf: function (filePath) {
    var s = String(filePath);
    var i = s.lastIndexOf('\\');
    if (i < 0) { i = s.lastIndexOf('/'); }
    return i > 0 ? s.substring(0, i) : s;
  },

  _safeName: function (name) {
    return String(name).replace(/[\\\/:*?"<>|]/g, '_').substring(0, 80);
  },

  // ------------------------------------------------------------ inspection

  seqInfo: function () {
    try {
      var seq = this._seq();
      if (!seq) {
        return this._err('Nenhuma sequência ativa. Abra uma sequência na timeline.');
      }
      var audio = [];
      var video = [];
      var tracks = [];
      var i;
      for (i = 0; i < seq.audioTracks.numTracks; i++) {
        var at = seq.audioTracks[i];
        var custom = this._trackName(at);
        var label = this._label('audio', i) + (custom ? ' · ' + custom : '');
        audio.push({
          index: i,
          name: this._label('audio', i),
          customName: custom,
          label: label,
          clips: at.clips.numItems,
          locked: this._locked(at)
        });
        tracks.push({ index: i, label: label, clips: at.clips.numItems, locked: this._locked(at) });
      }
      for (i = 0; i < seq.videoTracks.numTracks; i++) {
        var vt = seq.videoTracks[i];
        video.push({
          index: i,
          name: this._label('video', i),
          clips: vt.clips.numItems,
          locked: this._locked(vt)
        });
      }
      var projectPath = '';
      try { projectPath = String(app.project.path); } catch (e) { /* unsaved */ }
      return this._ok({
        name: String(seq.name),
        active: true,
        fps: this._fps(seq),
        duration: this._end(seq),
        tracks: tracks,
        audioTracks: audio,
        videoTracks: video,
        lockedTracks: this._checkLocked(seq),
        projectPath: projectPath,
        qe: !!this._qseq()
      });
    } catch (e2) {
      return this._err('Falha ao ler a sequência: ' + e2);
    }
  },

  // Premiere 26 dropped openInTimeline() from the scripting API, so the panel
  // cannot switch the timeline. Report that honestly instead of failing silently.
  // Pick the sequence the user should analyse: the active one when it has media,
  // otherwise the first sequence in the project that does.
  listSequences: function () {
    var out = [];
    var list = app.project.sequences;
    var activeName = '';
    var active = this._seq();
    if (active) { activeName = String(active.name); }
    for (var i = 0; i < list.numSequences; i++) {
      var s = list[i];
      var clips = 0;
      var tracks = 0;
      try {
        tracks = s.audioTracks.numTracks;
        for (var j = 0; j < tracks; j++) { clips += s.audioTracks[j].clips.numItems; }
      } catch (e) { /* unreadable sequence */ }
      out.push({
        index: i,
        name: String(s.name),
        audioTracks: tracks,
        clips: clips,
        active: String(s.name) === activeName
      });
    }
    return this._ok({ sequences: out, active: activeName, canSwitch: false });
  },

  // Clip map of one audio track, plus the empty gaps between clips.
  trackClips: function (json) {
    try {
      var p = this._jsonParse(json || '{}');
      var seq = this._seq();
      if (!seq) { return this._err('Nenhuma sequência ativa.'); }
      var index = Number(p.trackIndex);
      if (!isFinite(index) || index < 0 || index >= seq.audioTracks.numTracks) {
        return this._err('Faixa de áudio inválida.');
      }
      var track = seq.audioTracks[index];
      var clips = [];
      var i;
      for (i = 0; i < track.clips.numItems; i++) {
        var c = track.clips[i];
        var mediaPath = '';
        try {
          var pi = c.projectItem;
          if (pi) {
            var mp = pi.getMediaPath();
            if (mp) { mediaPath = String(mp); }
          }
        } catch (e) { /* generator / offline */ }
        var speed = 1;
        try {
          var s = Number(c.getSpeed());
          if (isFinite(s) && s > 0) { speed = s; }
        } catch (e2) { /* assume 1x */ }
        clips.push({
          name: String(c.name),
          path: mediaPath,
          start: c.start.seconds,
          end: c.end.seconds,
          inPoint: c.inPoint.seconds,
          speed: speed
        });
      }
      clips.sort(function (a, b) { return a.start - b.start; });

      // Only gaps *between* clips count as empty track space. Leading and
      // trailing room belongs to the sequence layout, not to a silent pause.
      var gaps = [];
      for (i = 1; i < clips.length; i++) {
        var prevEnd = clips[i - 1].end;
        if (clips[i].start - prevEnd > 0.04) {
          gaps.push({ start: prevEnd, end: clips[i].start });
        }
      }
      var end = this._end(seq);

      return this._ok({
        fps: this._fps(seq),
        duration: end,
        trackLocked: this._locked(track),
        clips: clips,
        gaps: gaps
      });
    } catch (e3) {
      return this._err('Falha ao ler a faixa: ' + e3);
    }
  },

  // Ranges of the clips of a kind ('audio'|'video'), optionally skipping one
  // audio track index, so the panel can tell real blank timeline from picture.
  _clipRanges: function (seq, kind, skipIndex) {
    var out = [];
    var list = kind === 'audio' ? seq.audioTracks : seq.videoTracks;
    for (var i = 0; i < list.numTracks; i++) {
      if (kind === 'audio' && i === skipIndex) { continue; }
      var clips = list[i].clips;
      for (var c = 0; c < clips.numItems; c++) {
        try { out.push({ start: clips[c].start.seconds, end: clips[c].end.seconds }); } catch (e) { /* ignore */ }
      }
    }
    return out;
  },

  // Safe mode: copy the analysed audio onto a brand new audio track right
  // below it, full length, muted, so anything cut can be dragged back.
  // Safe mode, part 1: remember the pristine audio before anything is cut.
  // ExtendScript keeps this engine alive, so the ProjectItem references stay
  // valid for the copy that happens after the cuts.
  safeSnapshot: function (json) {
    var seq = this._seq();
    if (!seq) { return this._err('Nenhuma sequência ativa.'); }
    var p;
    try { p = this._jsonParse(json || '{}'); } catch (e) { return this._err('Parâmetros inválidos: ' + e); }
    var index = Number(p.trackIndex);
    var track = isFinite(index) ? seq.audioTracks[index] : null;
    var i;
    if (!track || !track.clips.numItems) {
      track = null;
      for (i = 0; i < seq.audioTracks.numTracks; i++) {
        if (seq.audioTracks[i] && seq.audioTracks[i].clips.numItems) { track = seq.audioTracks[i]; index = i; break; }
      }
    }
    if (!track) { return this._ok({ prepared: false, reason: 'nenhuma faixa de áudio desta sequência tem mídia' }); }
    var clips = [];
    for (i = 0; i < track.clips.numItems; i++) {
      var c = track.clips[i];
      var item = null;
      try { item = c.projectItem; } catch (e2) { item = null; }
      if (!item) { continue; }
      clips.push({ item: item, start: c.start.seconds, inPoint: c.inPoint.seconds, end: c.end.seconds });
    }
    if (!clips.length) { return this._ok({ prepared: false, reason: 'a faixa escolhida não tem mídia para copiar' }); }
    this._safeCache = { trackIndex: index, clips: clips, counts: this._audioCounts(seq) };
    return this._ok({ prepared: true, trackIndex: index, clips: clips.length });
  },

  _audioCounts: function (seq) {
    var out = [];
    for (var i = 0; i < seq.audioTracks.numTracks; i++) {
      var t = seq.audioTracks[i];
      out.push(t ? t.clips.numItems : -1);
    }
    return out;
  },

  // Modo seguro, parte 2: monta o áudio dos trechos removidos num WAV só.
  // O Premiere importa WAV como áudio puro, então a faixa de segurança nunca
  // cria clipes de vídeo nem estica a sequência.
  safePieces: function (json) {
    var cache = this._safeCache;
    if (!cache || !cache.clips || !cache.clips.length) {
      return this._ok({ pieces: [], seconds: 0, reason: 'a cópia de segurança não foi preparada antes do corte' });
    }
    var p;
    try { p = this._jsonParse(json || '{}'); } catch (e) { return this._err('Parâmetros inválidos: ' + e); }

    var ranges = [];
    var src = p.ranges || [];
    for (var ri = 0; ri < src.length; ri++) {
      var raw = src[ri] || {};
      var rs = Number(raw.start !== undefined ? raw.start : raw[0]);
      var re = Number(raw.end !== undefined ? raw.end : raw[1]);
      if (isFinite(rs) && isFinite(re) && re - rs > 0.005) { ranges.push({ start: rs, end: re }); }
    }
    if (!ranges.length) { return this._ok({ pieces: [], seconds: 0 }); }
    ranges.sort(function (a, b) { return a.start - b.start; });

    var pieces = [];
    var total = 0;
    var missing = [];
    for (var r = 0; r < ranges.length; r++) {
      var range = ranges[r];
      for (var c = 0; c < cache.clips.length; c++) {
        var clip = cache.clips[c];
        var a = Math.max(range.start, clip.start);
        var b = Math.min(range.end, clip.end);
        if (b - a <= 0.005) { continue; }
        var path = this._mediaPath(clip.item);
        if (!path) { missing.push(String(clip.item && clip.item.name)); continue; }
        // o trecho pedido é da linha de tempo; a mídia começa em inPoint
        var srcIn = clip.inPoint + (a - clip.start);
        // 'in' é palavra reservada no ExtendScript antigo: chave entre aspas
        pieces.push({ 'path': path, 'in': srcIn, 'out': srcIn + (b - a) });
        total += b - a;
      }
    }
    return this._ok({ pieces: pieces, seconds: total, missing: missing.slice(0, 6) });
  },

  _mediaPath: function (item) {
    var path = '';
    try { path = String(item.getMediaPath() || ''); } catch (e) { return ''; }
    if (path.indexOf('file:///') === 0) {
      path = path.slice(8);
      try { path = decodeURI(path); } catch (e2) { /* caminho simples */ }
    }
    return path;
  },

  // Recebe o WAV com o áudio removido e o deposita numa faixa muda própria.
  placeSafeWav: function (json) {
    var seq = this._seq();
    if (!seq) { return this._err('Nenhuma sequência ativa.'); }
    var p;
    try { p = this._jsonParse(json || '{}'); } catch (e) { return this._err('Parâmetros inválidos: ' + e); }
    var path = String(p.path || '');
    if (!path) { return this._err('Sem arquivo de segurança para importar.'); }
    var file = new File(path);
    if (!file.exists) { return this._err('O áudio de segurança não foi gravado: ' + path); }

    var imported = false;
    try { imported = app.project.importFiles([path], true, app.project.rootItem, false); } catch (e3) { imported = false; }
    if (!imported) { return this._err('O Premiere não importou o áudio de segurança.'); }

    var base = path.split('\\').pop();
    var item = null;
    var root = app.project.rootItem;
    for (var i = 0; i < root.children.numItems; i++) {
      var ch = root.children[i];
      if (ch && String(ch.name) === base) { item = ch; }
    }
    if (!item) { return this._err('Não achei o áudio importado no projeto.'); }

    var SAFE_NAME = 'PremiumPremiere Backup';
    var target = null;
    var added = -1;
    var analysisIndex = (this._safeCache && this._safeCache.trackIndex >= 0) ? this._safeCache.trackIndex : -1;
    var k;
    for (k = 0; k < seq.audioTracks.numTracks; k++) {
      var existing = seq.audioTracks[k];
      var tname = '';
      try { tname = String(existing.name); } catch (e4) { tname = ''; }
      if (tname === SAFE_NAME) { target = existing; added = k; break; }
    }
    if (!target) {
      for (k = analysisIndex + 1; k < seq.audioTracks.numTracks; k++) {
        if (seq.audioTracks[k] && !seq.audioTracks[k].clips.numItems) { added = k; break; }
      }
      if (added < 0) {
        for (k = 0; k < seq.audioTracks.numTracks; k++) {
          if (k !== analysisIndex && seq.audioTracks[k] && !seq.audioTracks[k].clips.numItems) { added = k; break; }
        }
      }
      if (added < 0) {
        return this._ok({ created: false, reason: 'não há faixa de áudio livre para o modo seguro; o backup da sequência foi mantido' });
      }
      target = seq.audioTracks[added];
      try { target.name = SAFE_NAME; } catch (e5) { /* nome é cosmético */ }
    }

    var seconds = Number(p.seconds || 0);
    if (!seconds) {
      try { seconds = item.getOutPoint().seconds - item.getInPoint().seconds; } catch (e6) { seconds = 0; }
    }
    if (seconds <= 0) { return this._err('O áudio de segurança está vazio.'); }

    try { item.setInPoint(0, 4); } catch (e7) { item.setInPoint(0); }
    try { item.setOutPoint(seconds, 4); } catch (e8) { item.setOutPoint(seconds); }

    var cursor = 0;
    if (target.clips.numItems) {
      cursor = target.clips[target.clips.numItems - 1].end.seconds;
    }
    var ok = false;
    try { ok = target.overwriteClip(item, cursor); } catch (e9) { ok = false; }
    if (!ok) { return this._err('O Premiere não aceitou o áudio na faixa de segurança.'); }
    try { if (typeof target.setMute === 'function') { target.setMute(1); } } catch (e10) { /* usuário decide */ }

    this._safeCache = null;
    return this._ok({
      created: true,
      trackIndex: added,
      label: 'A' + (added + 1),
      seconds: Math.round(seconds * 10) / 10,
      path: path
    });
  },


  // "Open" means "make it the active sequence". openInTimeline() only paints a
  // panel and never activates anything in Premiere 26, so restoring the
  // original re-imports its XML - the import switches the active sequence.
  openSequence: function (json) {
    var p;
    try { p = this._jsonParse(json || '{}'); } catch (e) { return this._err('Parâmetros inválidos: ' + e); }
    if (p.path) {
      var res = this.importBackup(this._jsonStringify({ path: p.path }));
      return res;
    }
    var name = String(p.name || '');
    var list = app.project.sequences;
    for (var i = 0; i < list.numSequences; i++) {
      if (String(list[i].name) === name) {
        try { list[i].openInTimeline(); } catch (e2) { /* panel only */ }
        return this._ok({ opened: true, name: name, activated: false });
      }
    }
    return this._err('O backup ' + name + ' não está mais no projeto.');
  },

  // ---------------------------------------------------------------- backup

  // Export the active sequence to FCP XML, then import that XML back as a
  // duplicate sequence so the untouched edit sits right next to the original.
  backupSequence: function () {
    var seq = this._seq();
    if (!seq) { return this._err('Nenhuma sequência ativa.'); }
    var projectPath = '';
    try { projectPath = String(app.project.path); } catch (e) { /* ignore */ }
    if (!projectPath) {
      return this._err('Salve o projeto antes de usar o backup automático.');
    }
    var dir = this._dirOf(projectPath) + '\\NappySilencio Backups';
    var folder = new Folder(dir);
    if (!folder.exists) {
      if (!folder.create()) { return this._err('Não consegui criar a pasta de backups: ' + dir); }
    }
    var stamp = this._stamp();
    var base = this._safeName(seq.name);
    var xmlPath = dir + '\\' + base + ' ' + stamp + '.xml';
    try {
      seq.exportAsFinalCutProXML(xmlPath, true);
    } catch (e2) {
      return this._err('Não consegui exportar o backup da sequência: ' + e2);
    }
    var file = new File(xmlPath);
    if (!file.exists) {
      return this._err('O Premiere não gravou o arquivo de backup: ' + xmlPath);
    }

    var result = { path: xmlPath, imported: false, backupName: '', dir: dir };

    // Duplicate it inside the project (a real sequence copy, not just a file).
    try {
      var activeBefore = '';
      try { activeBefore = String(seq.sequenceID || ''); } catch (eb) { activeBefore = ''; }
      var existingIds = this._seqIds();
      app.project.importFiles([xmlPath], true, app.project.rootItem, false);
      // Import puts the copy at the end of the list without activating it, so
      // the newcomer is whatever the list gained.
      var found = this._pickNewSequence(existingIds, activeBefore);
      if (found) {
        var backupName = String(seq.name) + ' [backup ' + stamp + ']';
        try { found.name = backupName; } catch (e3) { /* older builds */ }
        result.imported = true;
        result.backupName = backupName;
      }
    } catch (e4) {
      result.importError = String(e4);
    }
    return this._ok(result);
  },

  // Sequences expose a stable sequenceID, which is far safer than comparing
  // names: an imported copy carries the very same name as the original.
  _seqIds: function () {
    var ids = {};
    var list = app.project.sequences;
    for (var i = 0; i < list.numSequences; i++) {
      var id = '';
      try { id = String(list[i].sequenceID || ''); } catch (e) { id = ''; }
      if (!id) { id = 'name:' + String(list[i].name) + ':' + i; }
      ids[id] = true;
    }
    return ids;
  },

  _seqCounts: function () {
    var counts = {};
    var list = app.project.sequences;
    for (var i = 0; i < list.numSequences; i++) {
      var n = String(list[i].name);
      counts[n] = (counts[n] || 0) + 1;
    }
    return counts;
  },

  _newSequence: function (beforeIds) {
    var list = app.project.sequences;
    var last = null;
    for (var i = 0; i < list.numSequences; i++) {
      var id = '';
      try { id = String(list[i].sequenceID || ''); } catch (e) { id = ''; }
      if (!id) { id = 'name:' + String(list[i].name) + ':' + i; }
      if (!beforeIds[id]) { last = list[i]; }
    }
    return last;
  },

  // Pick the sequence an import just added: last state wins, the active flag
  // only when the active sequence really changed.
  _pickNewSequence: function (beforeIds, activeBefore) {
    var list = app.project.sequences;
    var last = null;
    var i;
    for (i = 0; i < list.numSequences; i++) {
      var id = this._seqId(list[i], i);
      if (!beforeIds[id]) { last = list[i]; }
    }
    if (last) { return last; }
    var nowActive = '';
    try { nowActive = String(app.project.activeSequence.sequenceID || ''); } catch (e) { nowActive = ''; }
    if (nowActive && nowActive !== activeBefore) {
      for (i = 0; i < list.numSequences; i++) {
        if (this._seqId(list[i], i) === nowActive) { return list[i]; }
      }
    }
    return null;
  },

  _seqId: function (s, i) {
    var id = '';
    try { id = String(s.sequenceID || ''); } catch (e) { id = ''; }
    if (!id) { id = 'name:' + String(s.name) + ':' + i; }
    return id;
  },

  // A freshly imported copy is the ACTIVE sequence here, so the reliable read
  // is to compare what is active now against what was active before.
  _newActiveSequence: function (beforeActiveId) {
    var now = '';
    try { now = String(app.project.activeSequence.sequenceID || ''); } catch (e) { now = ''; }
    if (now && now !== beforeActiveId) {
      try { return app.project.activeSequence; } catch (e2) { /* fall through */ }
    }
    return null;
  },

  importBackup: function (json) {
    try {
      var p = this._jsonParse(json || '{}');
      var xmlPath = String(p.path || '');
      if (!xmlPath) { return this._err('Caminho de backup vazio.'); }
      var f = new File(xmlPath);
      if (!f.exists) { return this._err('Backup não encontrado: ' + xmlPath); }
      var activeBefore = '';
      try { activeBefore = String(app.project.activeSequence.sequenceID || ''); } catch (eb) { activeBefore = ''; }
      var beforeIds = this._seqIds();
      app.project.importFiles([xmlPath], true, app.project.rootItem, false);
      var found = this._pickNewSequence(beforeIds, activeBefore);
      return this._ok({
        imported: !!found,
        name: found ? String(found.name) : ''
      });
    } catch (e) {
      return this._err('Falha ao importar o backup: ' + e);
    }
  },

  listBackups: function () {
    var seq = this._seq();
    if (!seq) { return this._err('Nenhuma sequência ativa.'); }
    var projectPath = '';
    try { projectPath = String(app.project.path); } catch (e) { /* ignore */ }
    if (!projectPath) { return this._ok({ dir: '', files: [] }); }
    var dir = this._dirOf(projectPath) + '\\NappySilencio Backups';
    var folder = new Folder(dir);
    var files = [];
    if (folder.exists) {
      var entries = folder.getFiles('*.xml');
      for (var i = 0; i < entries.length; i++) {
        var f = entries[i];
        var full = String(f.fsName);
        var label = full.substring(full.lastIndexOf('\\') + 1);
        files.push({ path: full, name: label, modified: f.modified ? f.modified.getTime() : 0 });
      }
      files.sort(function (a, b) { return b.modified - a.modified; });
    }
    return this._ok({ dir: dir, files: files });
  },

  // --------------------------------------------------------------- markers

  markRanges: function (json) {
    try {
      var p = this._jsonParse(json || '{}');
      var seq = this._seq();
      if (!seq) { return this._err('Nenhuma sequência ativa.'); }
      this.clearMarks();
      var ranges = p.ranges || [];
      var made = 0;
      for (var i = 0; i < ranges.length; i++) {
        var a = Number(ranges[i][0]);
        var b = Number(ranges[i][1]);
        var m = seq.markers.createMarker(a);
        try {
          m.name = this.MARKER_PREFIX + (i + 1) + ' (' + (b - a).toFixed(2) + 's)';
          m.comments = 'NappySilencio: ' + a.toFixed(2) + 's - ' + b.toFixed(2) + 's';
        } catch (e) { /* older builds */ }
        made++;
      }
      return this._ok({ markers: made });
    } catch (e2) {
      return this._err('Falha ao criar marcadores: ' + e2);
    }
  },

  clearMarks: function () {
    try {
      var seq = this._seq();
      if (!seq) { return this._ok({ removed: 0 }); }
      var coll = seq.markers;
      var removed = 0;
      for (var i = coll.numMarkers - 1; i >= 0; i--) {
        var m = coll[i];
        var name = '';
        try { name = String(m.name); } catch (e) { continue; }
        if (name.indexOf(this.MARKER_PREFIX) !== 0) { continue; }
        var gone = false;
        try { coll.deleteMarker(m); gone = true; } catch (e2) {
          try { m.deleteMarker(); gone = true; } catch (e3) { /* older builds */ }
        }
        if (gone) { removed++; }
      }
      return this._ok({ removed: removed });
    } catch (e4) {
      return this._ok({ removed: 0, warning: String(e4) });
    }
  },

  // ------------------------------------------------------------------ cuts

  _checkLocked: function (seq) {
    var locked = [];
    var tracks = this._allTracks(seq);
    for (var i = 0; i < tracks.length; i++) {
      var count = 0;
      try { count = tracks[i].track.clips.numItems; } catch (e) { /* ignore */ }
      if (this._locked(tracks[i].track) && count > 0) {
        locked.push(this._label(tracks[i].kind, tracks[i].index));
      }
    }
    return locked;
  },

  // params: { ranges: [[a,b], ...] descending, scope: 'all'|'track', trackIndex }
  // Ranges must be applied right-to-left so times below a cut remain valid.
  applyCuts: function (json) {
    var seq = this._seq();
    if (!seq) { return this._err('Nenhuma sequência ativa.'); }

    var params;
    try { params = this._jsonParse(json || '{}'); } catch (e) {
      return this._err('Parâmetros inválidos: ' + e);
    }
    var ranges = params.ranges || [];
    if (!ranges.length) { return this._err('Nenhum trecho para cortar.'); }

    var scope = params.scope === 'track' ? 'track' : 'all';
    var trackIndex = Number(params.trackIndex || 0);

    var locked = this._checkLocked(seq);
    if (locked.length) {
      return this._err(
        'Faixas bloqueadas impedem um corte sincronizado: ' + locked.join(', ') +
        '. Desbloqueie essas faixas (cadeado ao lado do nome) e analise de novo.',
        { locked: locked }
      );
    }

    var qseq = this._qseq();
    if (!qseq) {
      return this._err('O motor de corte (QE DOM) não está disponível neste Premiere. ' +
        'Reinicie o Premiere e tente de novo.');
    }
    if (typeof qseq.extract !== 'function' &&
        typeof qseq.removeInToOut !== 'function') {
      return this._err('Este Premiere não expõe a extração de sequência usada pelo AutoCut.');
    }

    var fps = this._fps(seq);
    var tracks = this._allTracks(seq);
    var i;

    var savedIO = { inPoint: this.NO_POINT, outPoint: this.NO_POINT };
    try { savedIO.inPoint = Number(seq.getInPoint()); } catch (e2) { /* unset */ }
    try { savedIO.outPoint = Number(seq.getOutPoint()); } catch (e3) { /* unset */ }

    var targeting = [];
    var sync = [];
    var applied = 0;
    var failed = 0;
    var errors = [];
    var removed = 0;

    // Which tracks should take part: everything (sync preserved) or just the
    // analyzed audio track (deliberately independent).
    // The safe-mode copy must survive the cut untouched, otherwise it cannot
    // be used to drag a removed piece back.
    var excluded = {};
    if (params.excludeTracks && params.excludeTracks.length) {
      var ei;
      for (ei = 0; ei < params.excludeTracks.length; ei++) {
        excluded['audio:' + Number(params.excludeTracks[ei])] = true;
      }
    }
    var wanted = function (info) {
      if (excluded[info.kind + ':' + info.index]) { return false; }
      if (scope === 'all') { return true; }
      return info.kind === 'audio' && info.index === trackIndex;
    };

    try {
      for (i = 0; i < tracks.length; i++) {
        var info = tracks[i];
        var wasTargeted = false;
        try { wasTargeted = !!info.track.isTargeted(); } catch (e4) { /* assume off */ }
        targeting.push({ track: info.track, value: wasTargeted });

        var qTrack = this._qtrack(qseq, info.kind, info.index);
        var wasSync = true;
        if (qTrack && typeof qTrack.isSyncLocked === 'function') {
          try { wasSync = !!qTrack.isSyncLocked(); } catch (e5) { /* assume on */ }
        }
        sync.push({ qTrack: qTrack, value: wasSync, available: !!(qTrack && qTrack.setSyncLock) });

        var on = wanted(info);
        try { info.track.setTargeted(on, true); } catch (e6) { /* locked */ }
        if (qTrack && typeof qTrack.setSyncLock === 'function') {
          try { qTrack.setSyncLock(on); } catch (e7) { /* ignore */ }
        }
      }

      for (var r = 0; r < ranges.length; r++) {
        // aceita [inicio, fim] ou { start, end }
        var rng = ranges[r] || {};
        var a = Number(rng.start !== undefined ? rng.start : rng[0]);
        var b = Number(rng.end !== undefined ? rng.end : rng[1]);
        if (!isFinite(a) || !isFinite(b) || b <= a) {
          failed++;
          errors.push('Trecho ' + (r + 1) + ': limites inválidos.');
          continue;
        }

        var endBefore = scope === 'all' ? this._end(seq) : this._trackEnd(seq.audioTracks[trackIndex]);

        try {
          seq.setInPoint(a);
          seq.setOutPoint(b);
          var gotIn = Number(seq.getInPoint());
          var gotOut = Number(seq.getOutPoint());
          if (Math.abs(gotIn - a) > 0.5 || Math.abs(gotOut - b) > 0.5) {
            throw new Error('os marcadores de entrada/saída não foram aceitos');
          }
          if (typeof qseq.extract === 'function') {
            qseq.extract();
          } else {
            qseq.removeInToOut(true);
          }
        } catch (e8) {
          failed++;
          errors.push('Trecho ' + (r + 1) + ' (' + a.toFixed(2) + 's): ' + e8);
          continue;
        }

        var endAfter = scope === 'all' ? this._end(seq) : this._trackEnd(seq.audioTracks[trackIndex]);
        var shrank = endBefore - endAfter;
        if (shrank < (b - a) * 0.5 - 0.03) {
          failed++;
          errors.push('Trecho ' + (r + 1) + ' (' + a.toFixed(2) + 's): a timeline não encurtou ' +
            '(esperado ' + (b - a).toFixed(2) + 's, removido ' + shrank.toFixed(2) + 's).');
          continue;
        }
        applied++;
        removed += shrank;
      }
    } finally {
      for (i = 0; i < targeting.length; i++) {
        try { targeting[i].track.setTargeted(targeting[i].value, true); } catch (e9) { /* ignore */ }
      }
      for (i = 0; i < sync.length; i++) {
        if (!sync[i].available) { continue; }
        try { sync[i].qTrack.setSyncLock(sync[i].value); } catch (e10) { /* ignore */ }
      }
      try { seq.setInPoint(savedIO.inPoint); } catch (e11) { /* ignore */ }
      try { seq.setOutPoint(savedIO.outPoint); } catch (e12) { /* ignore */ }
    }

    return this._ok({
      applied: applied,
      failed: failed,
      errors: errors,
      removedSeconds: removed,
      remaining: ranges.length - applied - failed,
      scope: scope,
      fps: fps,
      endAfter: scope === 'all' ? this._end(seq) : this._trackEnd(seq.audioTracks[trackIndex])
    });
  },

  diagnostics: function () {
    var out = {
      version: this.VERSION,
      app: '',
      qe: false,
      qseq: false,
      extract: false,
      removeInToOut: false,
      sequence: null
    };
    try { out.app = String(app.version); } catch (e) { /* ignore */ }
    var q = this._qe();
    out.qe = !!q;
    var qs = this._qseq();
    out.qseq = !!qs;
    if (qs) {
      out.extract = typeof qs.extract === 'function';
      out.removeInToOut = typeof qs.removeInToOut === 'function';
    }
    var seq = this._seq();
    if (seq) {
      out.sequence = {
        name: String(seq.name),
        fps: this._fps(seq),
        duration: this._end(seq)
      };
    }
    return this._ok(out);
  }
};


// ---------------------------------------------------------------------------
// Legendas (módulo Legendas IA)
// ---------------------------------------------------------------------------

$._nappy = $._nappy || {};
$._nappy.VERSION = '2.0.0';

// Avalia uma expressão arbitrária no engine, para diagnóstico ao vivo.
$._nappy.probe = function (json) {
  var req = this._jsonParse(json || '{}');
  var expr = String(req.expr || '');
  var out;
  try {
    out = eval(expr);
  } catch (e) {
    return this._err('erro: ' + String(e));
  }
  var t = typeof out;
  if (t === 'function') {
    return this._ok({ type: 'function', arity: out.length, text: String(out).slice(0, 300) });
  }
  if (out !== null && t === 'object') {
    var keys = [];
    try {
      for (var k in out) {
        if (keys.length < 40) keys.push(k);
      }
    } catch (e2) { /* ignore */ }
    return this._ok({ type: 'object', keys: keys, text: String(out).slice(0, 200) });
  }
  return this._ok({ type: t, value: out === null ? 'null' : String(out) });
};

// Estado das faixas de legendas da sequência ativa.
$._nappy.captionInfo = function () {
  var seq = this._seq();
  if (!seq) return this._err('Nenhuma sequência ativa.');
  var info = { sequence: String(seq.name), hasApi: false, count: 0, tracks: [] };
  try {
    if (seq.captionTracks && typeof seq.captionTracks.numTracks === 'number') {
      info.hasApi = true;
      info.count = seq.captionTracks.numTracks;
      for (var i = 0; i < info.count; i++) {
        var t = seq.captionTracks[i];
        info.tracks.push({ index: i, name: String(t && t.name ? t.name : 'Legendas ' + (i + 1)) });
      }
    }
  } catch (e) {
    info.error = String(e);
  }
  return this._ok(info);
};

// Cria a faixa de legendas direto da API: basta o .srt já importado como
// item de projeto. É o caminho oficial (createCaptionTrack) e dispensa QE.
$._nappy.insertSrt = function (json) {
  var seq = this._seq();
  if (!seq) return this._err('Nenhuma sequência ativa.');
  var req = this._jsonParse(json || '{}');
  var path = String(req.path || '');
  if (!path) return this._err('Caminho do .srt não informado.');
  var at = Number(req.at || 0);
  if (!isFinite(at) || at < 0) at = 0;

  var file = new File(path);
  if (!file.exists) return this._err('O arquivo de legendas não existe: ' + path);
  var base = String(path).replace(/\\/g, '/').split('/').pop();

  var item = this._findProjectItem(base);
  if (!item) {
    var ok = false;
    try { ok = app.project.importFiles([path], true, app.project.rootItem, false); } catch (e0) { ok = false; }
    if (!ok) return this._err('O Premiere recusou o arquivo de legendas.');
    item = this._findProjectItem(base);
  }
  if (!item) return this._err('O .srt foi importado, mas não achei o item no projeto.');

  var created = false;
  var lastError = '';
  try {
    created = seq.createCaptionTrack(item, at);
  } catch (e1) {
    try {
      created = seq.createCaptionTrack(item, at, Sequence.CAPTION_FORMAT_SUBTITLE);
    } catch (e2) {
      lastError = String(e2);
      created = false;
    }
  }
  if (!created) return this._ok({ created: false, item: String(item.name), reason: lastError || 'a API não confirmou a criação da faixa' });

  var count = 0;
  try { count = seq.captionTracks ? seq.captionTracks.numTracks : -1; } catch (e3) { count = -1; }
  return this._ok({ created: true, item: String(item.name), at: at, count: count });
};

// Procura no projeto um item cujo arquivo de mídia termine com este nome.
$._nappy._findProjectItem = function (base) {
  var root = app.project.rootItem;
  for (var i = 0; i < root.children.numItems; i++) {
    var ch = root.children[i];
    if (!ch) continue;
    if (String(ch.name) === base) return ch;
    var media = '';
    try { media = String(ch.getMediaPath() || ''); } catch (e) { media = ''; }
    if (media) {
      media = media.replace(/\\/g, '/');
      if (media.lastIndexOf('/' + base) > -1) return ch;
    }
  }
  return null;
};


// Importa um arquivo .srt para o projeto e devolve o nome do item criado.
$._nappy.importSrt = function (json) {
  var req = this._jsonParse(json || '{}');
  var path = String(req.path || '');
  if (!path) return this._err('Caminho do .srt não informado.');
  var before = [];
  var i;
  var root = app.project.rootItem;
  for (i = 0; i < root.children.numItems; i++) before.push(String(root.children[i].name));
  var ok = app.project.importFiles([path], true, root, false);
  if (!ok) return this._err('O Premiere recusou o arquivo de legendas.');
  var created = null;
  for (i = 0; i < root.children.numItems; i++) {
    var name = String(root.children[i].name);
    if (before.join('\u0001').indexOf(name) === -1) {
      created = name;
      break;
    }
  }
  return this._ok({ imported: true, item: created, path: path });
};

'$._nappy ' + $._nappy.VERSION + ' carregado';
