#!/usr/bin/env python3
"""PremiumPremiere - motor local.

Roda 100% offline: decodifica audio das midias, mede niveis (dBFS), calibra
o perfil de silencio e transcreve com faster-whisper. Nenhum dado sai da
maquina; o servidor escuta apenas em 127.0.0.1 e exige token.
"""

from __future__ import annotations

import json
import math
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

VERSION = '2.1.0'
BASE_DIR = Path(__file__).resolve().parent
CACHE_DIR = BASE_DIR / 'cache'
CACHE_DIR.mkdir(parents=True, exist_ok=True)
TOKEN = os.environ.get('PP_TOKEN') or secrets.token_hex(16)

_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()


def log(msg: str) -> None:
    sys.stderr.write(f'[pp] {msg}\n')
    sys.stderr.flush()


def job_new(kind: str) -> str:
    jid = secrets.token_hex(8)
    with _jobs_lock:
        _jobs[jid] = {'id': jid, 'kind': kind, 'state': 'running', 'progress': 0.0,
                      'message': 'iniciando', 'result': None, 'error': None,
                      'started': time.time()}
    return jid


def job_update(jid: str, **kw) -> None:
    with _jobs_lock:
        if jid in _jobs:
            _jobs[jid].update(kw)


def job_get(jid: str):
    with _jobs_lock:
        return dict(_jobs[jid]) if jid in _jobs else None


# ---------------------------------------------------------------- deps ----

def deps_status() -> dict:
    out = {}
    for mod in ('numpy', 'av', 'faster_whisper', 'ctranslate2'):
        try:
            m = __import__(mod)
            out[mod] = getattr(m, '__version__', 'ok')
        except Exception as exc:  # noqa: BLE001
            out[mod] = f'missing: {exc.__class__.__name__}'
    return out


def prepare_cuda() -> None:
    """Adiciona as DLLs CUDA empacotadas no venv ao caminho de busca do processo."""
    try:
        import glob
        for d in glob.glob(os.path.join(sys.prefix, 'Lib', 'site-packages', 'nvidia', '*', 'bin')):
            if os.path.isdir(d):
                os.environ['PATH'] = d + os.pathsep + os.environ.get('PATH', '')
                if hasattr(os, 'add_dll_directory'):
                    try:
                        os.add_dll_directory(d)
                    except OSError:
                        pass
    except Exception:  # noqa: BLE001
        pass


def gpu_info() -> dict:
    try:
        import ctranslate2
        return {'cuda': int(ctranslate2.get_cuda_device_count()),
                'cpu_threads': int(os.cpu_count() or 4)}
    except Exception:  # noqa: BLE001
        return {'cuda': 0, 'cpu_threads': int(os.cpu_count() or 4)}


# -------------------------------------------------------------- audio -----

TARGET_RATE = 16000
WINDOW_HZ = 50  # janelas de 20 ms


def _decode_clip(path: str, src_in: float, duration: float, rate: int = TARGET_RATE):
    """Decodifica um trecho do arquivo para mono float em `rate`."""
    import av
    import numpy as np

    if duration <= 0:
        return np.zeros(0, dtype='float32')
    container = av.open(path)
    try:
        stream = next((s for s in container.streams if s.type == 'audio'), None)
        if stream is None:
            return np.zeros(0, dtype='float32')
        resampler = av.AudioResampler(format='flt', layout='mono', rate=rate)
        start_pts = int(src_in * 1_000_000)
        if stream.time_base is not None:
            start_pts = int(src_in / float(stream.time_base))
        container.seek(start_pts, stream=stream, backward=True, any_frame=False)
        want = int(round(duration * rate))
        chunks = []
        got = 0
        for frame in container.decode(stream):
            if frame.pts is not None and frame.time is not None and frame.time < src_in - 0.25:
                continue
            for rf in resampler.resample(frame):
                arr = rf.to_ndarray().reshape(-1).astype('float32')
                chunks.append(arr)
                got += arr.size
            if got >= want:
                break
        for rf in resampler.resample(None):
            arr = rf.to_ndarray().reshape(-1).astype('float32')
            chunks.append(arr)
        if not chunks:
            return np.zeros(0, dtype='float32')
        data = np.concatenate(chunks)
        return data[:want] if want > 0 else data
    finally:
        container.close()


def build_timeline(clips: list[dict], duration: float, rate: int = TARGET_RATE):
    """Reconstroi o audio da faixa na linha de tempo (mono, float32)."""
    import numpy as np

    total = int(round(max(duration, 0.001) * rate))
    buf = np.zeros(total, dtype='float32')
    missing = []
    for clip in clips:
        path = clip.get('path') or ''
        try:
            start = float(clip.get('start') or 0)
            end = float(clip.get('end') or 0)
            src_in = float(clip.get('srcIn') or 0)
        except (TypeError, ValueError):
            continue
        span = end - start
        if span <= 0.005 or not path:
            continue
        if not os.path.exists(path):
            missing.append(path)
            continue
        src_out = clip.get('srcOut')
        speed = 1.0
        try:
            if src_out is not None:
                src_span = float(src_out) - src_in
                if src_span > 0.01 and abs(src_span - span) > 0.02:
                    speed = src_span / span
        except (TypeError, ValueError):
            speed = 1.0
        try:
            audio = _decode_clip(path, src_in, span * speed, rate)
        except Exception as exc:  # noqa: BLE001
            log(f'falha ao decodificar {path}: {exc}')
            missing.append(path)
            continue
        if audio.size == 0:
            missing.append(path)
            continue
        if abs(speed - 1.0) > 0.02 and speed > 0:
            want = int(round(span * rate))
            idx = np.linspace(0, audio.size - 1, want).astype('int64') if audio.size > 1 else np.zeros(want, 'int64')
            audio = audio[idx]
        a = max(0, int(round(start * rate)))
        b = min(total, a + audio.size)
        if b > a:
            buf[a:b] = audio[: b - a]
    return buf, missing


def levels_from_audio(buf, rate: int = TARGET_RATE) -> list[float]:
    """dBFS RMS em janelas de 20 ms (50 Hz)."""
    import numpy as np

    win = int(rate / WINDOW_HZ)
    if win < 1:
        win = 1
    n = buf.size // win
    if n == 0:
        return []
    trimmed = buf[: n * win].reshape(n, win).astype('float32')
    rms = np.sqrt(np.mean(trimmed * trimmed, axis=1) + 1e-12)
    db = 20.0 * np.log10(np.maximum(rms, 1e-7))
    return [round(float(v), 2) for v in db]


# Silero VAD, a copia que o faster-whisper ja traz (mesmo pacote das
# legendas): nada novo para instalar. Opcoes medidas em eval/real/compare.py.
SPEECH_VAD = {'threshold': 0.5, 'min_speech_duration_ms': 120,
              'min_silence_duration_ms': 150, 'speech_pad_ms': 60}


def speech_spans(buf, rate: int = TARGET_RATE) -> list[list[float]]:
    """Trechos com fala segundo o Silero VAD, em segundos: [[ini, fim], ...]."""
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    if buf.size == 0:
        return []
    if rate != 16000:
        raise ValueError('Silero VAD espera 16 kHz')
    stamps = get_speech_timestamps(buf, VadOptions(**SPEECH_VAD))
    return [[round(t['start'] / rate, 3), round(t['end'] / rate, 3)] for t in stamps]


def calibrate(levels: list[float], fps: float, duration: float) -> dict:
    """Deriva um perfil de silencio a partir dos niveis reais da faixa."""
    import numpy as np

    if not levels:
        return {'ok': False, 'error': 'sem audio para calibrar'}
    arr = np.array(levels, dtype='float32')
    # Silêncio digital (-120 dB) não descreve o ruído de fundo real: fica de fora.
    audible = arr[arr > -95.0]
    if audible.size < 20:
        audible = arr
    floor = float(np.percentile(audible, 12))
    loud = float(np.percentile(audible, 95))
    mid = float(np.percentile(audible, 50))
    # Limiar = piso de ruído + 6 dB, sem chegar a menos de 24 dB da fala.
    # Até a 2.0.0 era piso + 30% da distância até a fala: com fala baixa ou
    # sala ruidosa o limiar ficava a poucos dB das sílabas fracas e o corte
    # entrava na fala (medido em eval/silence_eval.py).
    threshold = min(floor + 6.0, loud - 24.0)
    threshold = min(max(round(threshold, 1), -60.0), -28.0)
    gate = np.array(levels) > threshold
    # duracoes de silencio consecutivo
    runs = []
    run_start = None
    for i, is_sound in enumerate(gate):
        if not is_sound and run_start is None:
            run_start = i
        elif is_sound and run_start is not None:
            runs.append((i - run_start) / WINDOW_HZ)
            run_start = None
    if run_start is not None:
        runs.append((len(gate) - run_start) / WINDOW_HZ)
    # Silêncios < 0,3 s são da própria articulação (oclusivas, respiração
    # curta: 150-250 ms na literatura de pausas), não pausas que se cortam.
    # Contá-los puxava o silêncio mínimo para 0,25 s e o padding para 60 ms.
    runs = sorted(r for r in runs if r >= 0.3)
    p40 = float(np.percentile(runs, 40)) if runs else 0.6
    p70 = float(np.percentile(runs, 70)) if runs else 0.9
    # Piso de 0,6 s (o mesmo do perfil padrão): com voz humana real, pausas de
    # 0,45-0,6 s dentro da frase eram cortadas e o corte entrava até 57 ms na
    # fala (eval/real, LibriVox). Com 0,6 s, o pior caso cai para 8 ms.
    min_silence = min(max(round(p40 * 0.75, 2), 0.6), 1.2)
    padding = int(min(max(round(min_silence * 160), 120), 260))
    noise_ok = (loud - floor) >= 25.0
    return {
        'ok': True,
        'name': 'Padrão Nappy — A3',
        'threshold': threshold,
        'minSilence': min_silence,
        'padding': padding,
        'merge': int(min(max(padding * 1.4, 120), 400)),
        'minKeep': int(min(max((p70 * 1000) * 1.3, 220), 700)),
        'noiseFloor': round(floor, 1),
        'speechLevel': round(loud, 1),
        'medianLevel': round(mid, 1),
        'silenceRatio': round(float((~gate).mean()) * 100, 1),
        'silenceRuns': len(runs),
        'medianPause': round(p40, 2),
        'confident': bool(noise_ok),
        'duration': round(duration, 2),
        'fps': fps,
    }


def write_wav(buf, rate: int = TARGET_RATE, path: str | None = None) -> str:
    import numpy as np

    fd, tmp = tempfile.mkstemp(suffix='.wav', dir=str(CACHE_DIR))
    os.close(fd)
    data = (np.clip(buf, -1.0, 1.0) * 32767.0).astype('<i2')
    with wave.open(tmp, 'wb') as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(data.tobytes())
    return tmp


SAFE_RATE = 48000


def render_safe_audio(pieces: list[dict], out_path: str) -> dict:
    """Junta num WAV os trechos removidos, sem vídeo.

    Cada peça traz o arquivo original e o trecho de origem (segundos). O
    resultado é um único WAV 16 bits que o Premiere importa como áudio puro,
    então a faixa de segurança nunca suja as faixas de vídeo.
    """
    import av
    import numpy as np

    chunks = []
    frames = 0
    missing = []
    for piece in pieces:
        path = str(piece.get('path') or '')
        try:
            src_in = float(piece.get('in') or 0)
            src_out = float(piece.get('out') or 0)
        except (TypeError, ValueError):
            continue
        span = src_out - src_in
        if span <= 0.005 or not path or not os.path.exists(path):
            if path:
                missing.append(path)
            continue
        want = int(round(span * SAFE_RATE))
        try:
            container = av.open(path)
        except Exception as exc:  # noqa: BLE001
            log(f'falha ao abrir {path}: {exc}')
            missing.append(path)
            continue
        try:
            stream = next((s for s in container.streams if s.type == 'audio'), None)
            if stream is None:
                missing.append(path)
                continue
            layout = 'mono' if (getattr(stream, 'channels', 2) or 2) < 2 else 'stereo'
            resampler = av.AudioResampler(format='flt', layout=layout, rate=SAFE_RATE)
            if stream.time_base is not None:
                start_pts = int(src_in / float(stream.time_base))
            else:
                start_pts = int(src_in * 1_000_000)
            try:
                container.seek(max(0, start_pts), stream=stream, backward=True, any_frame=False)
            except Exception:  # noqa: BLE001
                pass
            first_time = None
            collected = []
            got = 0
            for frame in container.decode(stream):
                t0 = frame.time
                if t0 is None:
                    continue
                if first_time is None:
                    first_time = t0
                if t0 >= src_out:
                    break
                if t0 + (frame.samples / float(frame.sample_rate or SAFE_RATE)) <= src_in:
                    continue
                for rf in resampler.resample(frame):
                    arr = rf.to_ndarray().astype('float32')
                    collected.append(arr)
                    got += arr.shape[-1]
                if got >= want + int(0.5 * SAFE_RATE):
                    break
            for rf in resampler.resample(None):
                arr = rf.to_ndarray().astype('float32')
                collected.append(arr)
            if not collected:
                missing.append(path)
                continue
            data = np.concatenate([c.reshape(1, -1) if c.ndim == 2 and c.shape[0] == 1 else c for c in collected], axis=-1)
            lead = 0 if first_time is None else int(round(max(0.0, src_in - first_time) * SAFE_RATE))
            piece_audio = data[:, lead:lead + want]
            if piece_audio.shape[-1] < want:
                pad = np.zeros((piece_audio.shape[0], want - piece_audio.shape[-1]), dtype='float32')
                piece_audio = np.concatenate([piece_audio, pad], axis=-1)
            chunks.append(piece_audio)
            frames += piece_audio.shape[-1]
        except Exception as exc:  # noqa: BLE001
            log(f'falha ao decodificar {path}: {exc}')
            missing.append(path)
            continue
        finally:
            container.close()

    channels = 2
    if chunks:
        channels = chunks[0].shape[0]
        for c in chunks:
            if c.shape[0] != channels:
                c = np.repeat(c[:1], channels, axis=0)
    buf = np.concatenate(chunks, axis=-1) if chunks else np.zeros((channels, 0), dtype='float32')
    os.makedirs(os.path.dirname(out_path) or '.', exist_ok=True)
    pcm = (np.clip(buf, -1.0, 1.0).T * 32767.0).astype('<i2')
    with wave.open(out_path, 'wb') as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(SAFE_RATE)
        wf.writeframes(pcm.tobytes())
    return {'path': out_path, 'seconds': round(frames / SAFE_RATE, 3),
            'channels': channels, 'rate': SAFE_RATE, 'missing': missing[:8]}


# --------------------------------------------------------------- slang ----

LOL_GLOSSARY = {
    'gg': 'GG', 'gj': 'GJ', 'ff': 'FF', 'afk': 'AFK', 'dc': 'DC', 'brb': 'BRB',
    'nerf': 'nerf', 'buff': 'buff', 'gap': 'gap', 'bait': 'bait', 'baitar': 'baitar',
    'inting': 'inting', 'intar': 'intar', 'tilt': 'tilt', 'tiltado': 'tiltado',
    'smurf': 'smurf', 'smurfando': 'smurfando', 'ks': 'KS', 'kda': 'KDA',
    'cs': 'CS', 'farm': 'farm', 'farmar': 'farmar', 'push': 'push', 'pushear': 'pushear',
    'roam': 'roam', 'roaming': 'roaming', 'gank': 'gank', 'gankar': 'gankar',
    'jungle': 'jungle', 'jungler': 'jungler', 'jg': 'JG', 'mid': 'mid', 'top': 'top',
    'adc': 'ADC', 'sup': 'sup', 'suporte': 'suporte', 'solo': 'solo', 'duo': 'duo',
    'penta': 'penta', 'quadra': 'quadra', 'triple': 'triple', 'kill': 'kill',
    'ace': 'ace', 'baron': 'Barão', 'nash': 'Nashor', 'nashor': 'Nashor',
    'dragao': 'dragão', 'dragão': 'dragão', 'drake': 'dragão', 'heraldo': 'Arauto',
    'torre': 'torre', 'inibi': 'inibidor', 'inibidor': 'inibidor', 'nexo': 'Nexo',
    'ward': 'ward', 'wardar': 'wardar', 'visao': 'visão', 'visão': 'visão',
    'flash': 'Flash', 'ult': 'ult', 'ulti': 'ulti', 'cd': 'CD', 'mana': 'mana',
    'tp': 'TP', 'recall': 'recall', 'back': 'back', 'base': 'base',
    'noob': 'noob', 'feeder': 'feeder', 'feedando': 'feedando', 'throw': 'throw',
    'clutch': 'clutch', 'outplay': 'outplay', 'outplayado': 'outplayado',
    'carry': 'carry', 'carregar': 'carregar', 'engage': 'engage', 'peel': 'peel',
    'split': 'split', 'splitpush': 'split push', 'counter': 'counter',
    'build': 'build', 'item': 'item', 'runa': 'runa', 'rune': 'runa',
    'spell': 'spell', 'smite': 'smite', 'ignite': 'ignite', 'heal': 'heal',
    'stun': 'stun', 'slow': 'slow', 'burst': 'burst', 'poke': 'poke',
    'squishy': 'squishy', 'tank': 'tank', 'bruiser': 'bruiser', 'assassin': 'assassino',
    'support': 'suporte', 'midlane': 'mid lane', 'toplane': 'top lane',
    'botlane': 'bot lane', 'bot': 'bot', 'lane': 'lane', 'laning': 'laning',
    'phase': 'fase', 'lategame': 'late game', 'earlygame': 'early game',
    'midgame': 'mid game', 'powerspike': 'power spike', 'scaling': 'scaling',
    'aram': 'ARAM', 'urf': 'URF', 'tft': 'TFT', 'ranked': 'ranqueada',
    'ranked': 'ranqueada', 'elojob': 'elojob', 'elo': 'elo', 'lp': 'LP',
    'promo': 'promo', 'clash': 'Clash', 'flex': 'flex', 'soloq': 'soloq',
    'tryhard': 'tryhard', 'x9': 'X9', 'report': 'report', 'mute': 'mute',
    'pings': 'pings', 'ping': 'ping', 'mia': 'mia', 'miss': 'miss',
    'rota': 'rota', 'rotação': 'rotação', 'objetivo': 'objetivo',
    'soul': 'alma', 'alma': 'alma', 'stack': 'stack', 'stackar': 'stackar',
    'combo': 'combo', 'kite': 'kite', 'kitar': 'kitar', 'dive': 'dive',
    'turret': 'torre', 'inhib': 'inibidor', 'siege': 'siege', 'macro': 'macro',
    'micro': 'micro', 'snowball': 'snowball', 'comeback': 'comeback',
}


def normalize_slang(text: str, enabled: bool) -> str:
    if not enabled or not text:
        return text
    import re

    def repl(match):
        word = match.group(0)
        key = word.lower()
        if key in LOL_GLOSSARY:
            return LOL_GLOSSARY[key]
        return word

    return re.sub(r"[A-Za-zÀ-ÿ0-9']+", repl, text)


# ----------------------------------------------------------- transcribe ---

MODEL_ALIASES = {
    'tiny': 'Systran/faster-whisper-tiny',
    'base': 'Systran/faster-whisper-base',
    'small': 'Systran/faster-whisper-small',
    'medium': 'Systran/faster-whisper-medium',
    'large-v3': 'Systran/faster-whisper-large-v3',
}


def run_transcription(jid: str, clips, duration, model, language, vad) -> None:
    try:
        job_update(jid, message='decodificando áudio', progress=0.05)
        buf, missing = build_timeline(clips, duration)
        if buf.size == 0:
            job_update(jid, state='error', error='nenhum áudio decodificado')
            return
        wav = None
        job_update(jid, message='carregando modelo de IA', progress=0.12)
        from faster_whisper import WhisperModel

        prepare_cuda()
        gpu = gpu_info()
        device = 'cuda' if gpu['cuda'] > 0 else 'cpu'
        compute = 'float16' if device == 'cuda' else 'int8'
        name = MODEL_ALIASES.get(model, model)
        m = WhisperModel(name, device=device, compute_type=compute, download_root=str(CACHE_DIR / 'models'))
        job_update(jid, message='transcrevendo', progress=0.2)
        # passa float32 cru: dispensa decodificador externo e evita conflito de versões
        segments, info = m.transcribe(
            buf.astype('float32'),
            language=language or None,
            vad_filter=bool(vad),
            beam_size=5,
            word_timestamps=True,
            condition_on_previous_text=False,
        )
        out = []
        total = max(duration, 0.1)
        for seg in segments:
            words = []
            for w in (seg.words or []):
                token = getattr(w, 'word', None)
                if token is None:
                    token = getattr(w, 'text', '')
                prob = getattr(w, 'probability', 0.0) or 0.0
                words.append({'start': round(w.start, 3), 'end': round(w.end, 3),
                              'text': str(token).strip(), 'prob': round(float(prob), 3)})
            out.append({'start': round(seg.start, 3), 'end': round(seg.end, 3),
                        'text': seg.text.strip(), 'words': words})
            job_update(jid, progress=min(0.95, 0.2 + 0.75 * (seg.end / total)),
                       message=f'transcrevendo {int(100 * seg.end / total)}%')
        if wav:
            try:
                os.remove(wav)
            except OSError:
                pass
        job_update(jid, state='done', progress=1.0, message='concluído',
                   result={'segments': out, 'language': getattr(info, 'language', language),
                           'duration': round(float(getattr(info, 'duration', duration) or duration), 2),
                           'device': device, 'model': name, 'missing': missing[:5]})
    except Exception as exc:  # noqa: BLE001
        log(traceback.format_exc())
        job_update(jid, state='error', error=f'{exc.__class__.__name__}: {exc}')


def _pip_command(pkgs: list[str]) -> list[str] | None:
    """Monta o comando de instalação com o que existir na máquina.

    O venv do uv não traz pip, então preferimos o próprio uv; se ele não
    estiver no PATH, ligamos o pip pelo ensurepip antes de tentar de novo.
    """
    uv = shutil.which('uv')
    if uv:
        return [uv, 'pip', 'install', '--python', sys.executable, *pkgs]
    try:
        subprocess.run([sys.executable, '-m', 'ensurepip', '--upgrade'],
                       capture_output=True, text=True, timeout=600)
    except Exception:  # noqa: BLE001
        pass
    probe = subprocess.run([sys.executable, '-c', 'import pip; print(pip.__version__)'],
                           capture_output=True, text=True, timeout=120)
    if probe.returncode != 0:
        return None
    return [sys.executable, '-m', 'pip', 'install', '--upgrade', *pkgs]


def run_install_deps(jid: str) -> None:
    pkgs = ['faster-whisper>=1.1', 'numpy', 'av']
    try:
        job_update(jid, message='instalando bibliotecas locais', progress=0.1)
        cmd = _pip_command(pkgs)
        if not cmd:
            job_update(jid, state='error', progress=0.0, message='sem instalador',
                       error='Não achei uv nem pip nesta máquina. Rode o instalador por PowerShell.')
            return
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=3600)
        ok = proc.returncode == 0
        job_update(jid, state='done' if ok else 'error', progress=1.0,
                   message='concluído' if ok else 'falhou',
                   result={'output': (proc.stdout or '')[-1500:]},
                   error=None if ok else (proc.stderr or '')[-1500:])
    except Exception as exc:  # noqa: BLE001
        job_update(jid, state='error', error=str(exc))


# ---------------------------------------------------------------- http ----

class Handler(BaseHTTPRequestHandler):
    server_version = 'PremiumPremiere/2.0'

    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _auth(self) -> bool:
        if self.headers.get('X-PP-Token') == TOKEN:
            return True
        self._json({'ok': False, 'error': 'token inválido'}, 401)
        return False

    def _body(self) -> dict:
        try:
            size = int(self.headers.get('Content-Length') or 0)
        except ValueError:
            size = 0
        raw = self.rfile.read(size) if size else b'{}'
        try:
            return json.loads(raw.decode('utf-8') or '{}')
        except json.JSONDecodeError:
            return {}

    def do_GET(self):
        path = urlparse(self.path).path
        if path == '/health':
            self._json({'ok': True, 'version': VERSION, 'token_required': True,
                        'deps': deps_status(), 'gpu': gpu_info(),
                        'models_dir': str(CACHE_DIR / 'models')})
            return
        if not self._auth():
            return
        if path.startswith('/job/'):
            jid = path.split('/', 2)[2]
            job = job_get(jid)
            self._json({'ok': bool(job), 'job': job} if job else {'ok': False, 'error': 'job não encontrado'})
            return
        self._json({'ok': False, 'error': 'rota desconhecida'}, 404)

    def do_POST(self):
        path = urlparse(self.path).path
        if not self._auth():
            return
        data = self._body()
        try:
            if path == '/levels':
                clips = data.get('clips') or []
                duration = float(data.get('duration') or 0)
                buf, missing = build_timeline(clips, duration)
                levels = levels_from_audio(buf)
                out = {'ok': True, 'hz': WINDOW_HZ, 'levels': levels,
                       'duration': round(duration, 3), 'missing': missing[:8]}
                if data.get('speech'):
                    try:
                        out['speech'] = speech_spans(buf)
                    except Exception as exc:  # noqa: BLE001
                        log(f'IA de fala indisponivel: {exc}')
                        out['speechError'] = str(exc)
                self._json(out)
                return
            if path == '/calibrate':
                levels = data.get('levels') or []
                prof = calibrate(levels, float(data.get('fps') or 30), float(data.get('duration') or 0))
                self._json(prof)
                return
            if path == '/transcribe':
                jid = job_new('transcribe')
                threading.Thread(target=run_transcription, args=(
                    jid, data.get('clips') or [], float(data.get('duration') or 0),
                    data.get('model') or 'small', data.get('language') or 'pt',
                    data.get('vad', True)), daemon=True).start()
                self._json({'ok': True, 'job': jid})
                return
            if path == '/safeclip':
                out = str(data.get('out') or '').strip()
                if not out:
                    out = str(CACHE_DIR / f'safe-{secrets.token_hex(4)}.wav')
                info = render_safe_audio(data.get('pieces') or [], out)
                info['ok'] = True
                self._json(info)
                return
            if path == '/slang':
                self._json({'ok': True, 'text': normalize_slang(data.get('text') or '',
                                                                 bool(data.get('enabled', True)))})
                return
            if path == '/install-deps':
                jid = job_new('install')
                threading.Thread(target=run_install_deps, args=(jid,), daemon=True).start()
                self._json({'ok': True, 'job': jid})
                return
            if path == '/shutdown':
                self._json({'ok': True})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
            self._json({'ok': False, 'error': 'rota desconhecida'}, 404)
        except Exception as exc:  # noqa: BLE001
            log(traceback.format_exc())
            self._json({'ok': False, 'error': f'{exc.__class__.__name__}: {exc}'}, 500)


def main() -> None:
    prepare_cuda()
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    port = server.server_address[1]
    sys.stdout.write(json.dumps({'ready': True, 'port': port, 'token': TOKEN,
                                 'version': VERSION, 'pid': os.getpid()}) + '\n')
    sys.stdout.flush()
    log(f'escutando em 127.0.0.1:{port}')
    try:
        server.serve_forever(poll_interval=0.3)
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
