"""Silence Remover vs. outside detectors, on real human speech.

`eval/silence_eval.py` proves the planner on synthetic voices with exact
truth. This script asks the next two questions:

  1. Does it hold on real human speech (breaths, trailing fricatives, pauses
     inside sentences), not just on flite voices?
  2. Is volume-based detection the right approach at all, or would a speech
     model do better? The answer has to come from somebody else's detector,
     so the same audio goes through:

       core        the panel's own core.js (this checkout), default and calibrated
       core-2.0.0  the core.js that shipped in 2.0.0 (git tag v2.0.0)
       auto-editor the open-source auto-editor CLI, default settings
       silero      Silero VAD, the copy faster-whisper already ships with
                   (engine dependency: nothing new to install for users)
       core+speech the panel with "IA de fala" on: core.js plus
                   core.speechGuard (Silero says where the voice is, the
                   level meter keeps anything loud: game sounds, music)

Truth for the real clips
------------------------
Each clip is a real LibriVox recording (LibriSpeech test clips that librosa
publishes on GitHub) whose own room noise sits 30-50 dB under the voice.
Speech truth is taken from that original: 10 ms frames more than 12 dB over
the clip's own noise floor (5th percentile), joined across gaps under 60 ms,
dropping lone bursts under 50 ms (lip smacks, clicks), and widened by 30 ms
each side. The clips are then joined with pauses of
known length and mixed with pink noise + hum at louder floors, so every
detector is judged on audio that is harder than the one the truth came from.
The truth rule is approximate (a soft final "s" can sit under +12 dB), so
WebRTC VAD on the original is reported too, as an independent second judge.

Your own footage is the judge that matters most; see eval/real/README.md for
turning a raw recording plus your hand-cut sequence XML into truth.

Usage
-----
  python -I eval/real/compare.py --data /path/with/clips --json out.json
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import silence_eval as se  # noqa: E402

RATE = se.RATE
FPS = se.FPS
ROOT = se.ROOT

CLIPS = ['5703-47212-0000', '3436-172162-0000', '198-209-0000']
CLIP_URL = 'https://raw.githubusercontent.com/librosa/data/main/audio/{}.hq.ogg'
GAPS = [0.8, 1.5, 2.5]


# ------------------------------------------------------------ corpus -----

def load(path: Path) -> np.ndarray:
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, 'a.wav')
        subprocess.run(['ffmpeg', '-v', 'error', '-i', str(path), '-ar', str(RATE), '-ac', '1',
                        '-c:a', 'pcm_s16le', '-y', out], check=True)
        with wave.open(out) as w:
            return np.frombuffer(w.readframes(w.getnframes()), '<i2').astype('float32') / 32768.0


def frames_db(x: np.ndarray, hop: int = 160) -> np.ndarray:
    n = x.size // hop
    fr = x[: n * hop].reshape(n, hop).astype('float64')
    return 10 * np.log10(np.mean(fr * fr, axis=1) + 1e-12)


def spans_from_mask(mask: np.ndarray, step: float) -> list[tuple[float, float]]:
    out, start = [], None
    for i, on in enumerate(list(mask) + [False]):
        if on and start is None:
            start = i
        elif not on and start is not None:
            out.append((start * step, i * step))
            start = None
    return out


def clean_up(spans, join: float, widen: float, end: float):
    out = []
    for s, e in spans:
        s, e = max(0.0, s - widen), min(end, e + widen)
        if out and s - out[-1][1] <= join:
            out[-1] = (out[-1][0], max(out[-1][1], e))
        else:
            out.append((s, e))
    return out


def speech_truth(x: np.ndarray, over_floor: float = 12.0):
    db = frames_db(x)
    floor = float(np.percentile(db, 5))
    spans = clean_up(spans_from_mask(db > floor + over_floor, 0.01), 0.06, 0.0, x.size / RATE)
    # A lone burst under 50 ms is a lip smack or a click, not a syllable
    # (stop consonants that short are always attached to a vowel).
    spans = [(s, e) for s, e in spans if e - s >= 0.05]
    return clean_up(spans, 0.0, 0.03, x.size / RATE), floor


def build_real(clips: list[np.ndarray], speech_db: float, noise_db: float, seed: int,
               sting: np.ndarray | None = None):
    """Real speech joined by known pauses, at a given voice level and noise floor.

    With `sting`, a 1.2 s piece of music (a game event, a stinger) plays in
    the middle of every pause of 2.5 s, 6 dB under the voice. Its span is
    returned apart: League mode must never cut it, general mode may.
    """
    rng = np.random.default_rng(seed)
    pieces, spans, stings, cursor = [], [], [], 0
    lead = np.zeros(int(1.2 * RATE), 'float32')
    pieces.append(lead)
    cursor = lead.size
    for k, c in enumerate(clips):
        truth, _ = speech_truth(c)
        a, b = int(truth[0][0] * RATE), int(truth[-1][1] * RATE)
        c = c[a:b]
        truth = [(s - a / RATE, e - a / RATE) for s, e in truth]
        mask = np.zeros(c.size, bool)
        for s, e in truth:
            mask[int(s * RATE): int(e * RATE)] = True
        active = c[mask]
        c = c * (10 ** (speech_db / 20) / max(1e-9, float(np.sqrt(np.mean(active ** 2)))))
        pieces.append(c.astype('float32'))
        spans += [(s + cursor / RATE, e + cursor / RATE) for s, e in truth]
        cursor += c.size
        gap = np.zeros(int(GAPS[(k + seed) % len(GAPS)] * RATE), 'float32')
        if sting is not None and gap.size >= int(2.5 * RATE):
            m = sting[: int(1.2 * RATE)]
            m = m * (10 ** ((speech_db - 6) / 20) / max(1e-9, float(np.sqrt(np.mean(m ** 2)))))
            a = (gap.size - m.size) // 2
            gap[a:a + m.size] = m
            stings.append(((cursor + a) / RATE, (cursor + a + m.size) / RATE))
        pieces.append(gap)
        cursor += gap.size
    clean = np.concatenate(pieces)
    t = np.arange(clean.size) / RATE
    hum = 0.35 * np.sin(2 * np.pi * 60 * t) + 0.12 * np.sin(2 * np.pi * 180 * t)
    noise = se.pink_noise(clean.size, rng) + hum.astype('float32')
    noise *= 10 ** (noise_db / 20) / max(1e-9, float(np.sqrt(np.mean(noise ** 2))))
    mix = np.clip(clean + noise, -1, 1).astype('float32')
    duration = mix.size / RATE
    pauses, cur = [], 0.0
    for s, e in sorted(spans + stings):
        if s > cur:
            pauses.append((cur, s))
        cur = max(cur, e)
    if duration > cur:
        pauses.append((cur, duration))
    return mix, clean, spans, pauses, stings


# --------------------------------------------------------- detectors -----

def snap(cuts, duration: float, minimum: float = 0.02):
    out = []
    for s, e in cuts:
        a = math.ceil(max(0.0, s) * FPS - 1e-6) / FPS
        b = math.floor(min(duration, e) * FPS + 1e-6) / FPS
        if b - a >= minimum:
            out.append({'start': a, 'end': b})
    return out


def pauses_to_cuts(speech, duration: float, prefs: dict):
    """Gaps between speech spans, as the planner would cut them."""
    pad = prefs['padding'] / 1000.0
    cuts, cur = [], 0.0
    for s, e in sorted(speech) + [(duration, duration)]:
        if s - cur >= prefs['minSilence']:
            lo = cur + (pad if cur > 0 else 0)
            hi = s - (pad if s < duration else 0)
            if hi > lo:
                cuts.append((lo, hi))
        cur = max(cur, e)
    return snap(cuts, duration)


def silero_speech(buf: np.ndarray):
    """The engine's own speech detector (what the panel gets from /levels)."""
    return [(a, b) for a, b in se.pp_engine.speech_spans(buf)]


def guarded_plan(levels, speech, duration: float, prefs: dict) -> list:
    """core.js + speechGuard, through plan_speech.js: the shipped path."""
    req = {'levels': levels, 'hz': se.pp_engine.WINDOW_HZ, 'duration': duration, 'fps': FPS,
           'prefs': prefs, 'speech': [list(r) for r in speech]}
    res = subprocess.run(['node', str(HERE / 'plan_speech.js')], input=json.dumps(req),
                         capture_output=True, text=True, check=True)
    return json.loads(res.stdout)['ranges']


def auto_editor(path: str, duration: float):
    exe = shutil.which('auto-editor')
    if not exe:
        return None
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, 'tl.json')
        subprocess.run([exe, path, '--export', 'v1', '-o', out, '--no-open'],
                       check=True, capture_output=True)
        tl = json.loads(Path(out).read_text())
    num, den = (int(v) for v in tl['timebase'].split('/'))
    tb = num / den
    cuts = [(a / tb, b / tb) for a, b, speed in tl['chunks'] if speed >= 99999]
    return snap(cuts, duration)


def detectors(path: str, mix: np.ndarray, duration: float, old_core: str | None):
    out = {}
    for mode in ('default', 'calibrated'):
        prefs, plan = se.measure(path, duration, None, mode)
        out[f'core/{mode}'] = (prefs, plan['ranges'])
    if old_core:
        prefs, plan = se.measure(path, duration, old_core, 'default')
        out['core-2.0.0/default'] = (prefs, plan['ranges'])
    prefs = dict(se.DEFAULT_PREFS)
    ae = auto_editor(path, duration)
    if ae is not None:
        out['auto-editor'] = (prefs, ae)
    buf, _ = se.pp_engine.build_timeline(
        [{'path': path, 'start': 0, 'end': duration, 'srcIn': 0, 'srcOut': duration}], duration)
    levels = se.pp_engine.levels_from_audio(buf)
    sil = silero_speech(buf)
    out['silero'] = (prefs, pauses_to_cuts(sil, duration, prefs))
    out['core+speech'] = (prefs, guarded_plan(levels, sil, duration, prefs))
    cal = dict(prefs)
    c = se.pp_engine.calibrate(levels, FPS, duration)
    cal.update({k: c[k] for k in ('threshold', 'minSilence', 'padding', 'merge', 'minKeep')})
    out['core+speech/calibrated'] = (cal, guarded_plan(levels, sil, duration, cal))
    return out


# -------------------------------------------------------------- main -----

def old_core_path(tmp: str) -> str | None:
    try:
        src = subprocess.run(['git', '-C', str(ROOT), 'show', 'v2.0.0:cep/PremiumPremiere/js/core.js'],
                             check=True, capture_output=True, text=True).stdout
    except (subprocess.CalledProcessError, FileNotFoundError):
        return None
    p = os.path.join(tmp, 'core-2.0.0.js')
    Path(p).write_text(src, encoding='utf-8')
    return p


def fetch(data: Path) -> list[Path]:
    data.mkdir(parents=True, exist_ok=True)
    out = []
    for c in CLIPS:
        p = data / f'{c}.ogg'
        if not p.exists():
            subprocess.run(['curl', '-sfL', '-o', str(p), CLIP_URL.format(c)], check=True)
        out.append(p)
    return out


def summary(rows: list[dict]) -> str:
    sting = 'sting_cut_ms' in rows[0]
    lines = ['| speech dBFS | noise dBFS | detector | clipped ms (max) | VAD ms (max) | recall (mean) | cuts |'
             + (' music cut ms (max) |' if sting else ''),
             '|---|---|---|---|---|---|---|' + ('---|' if sting else '')]
    groups: dict = {}
    for r in rows:
        groups.setdefault((r['speech_db'], r['noise_db'], r['detector']), []).append(r)
    for (sp, nz, det), rs in groups.items():
        rec = [r['recall'] for r in rs if r['recall'] is not None]
        lines.append(f"| {sp} | {nz} | {det} | {max(r['clipped_ms'] for r in rs)} | "
                     f"{max(r['vad_ms'] for r in rs)} | {sum(rec) / len(rec):.2f} | "
                     f"{sum(r['cuts'] for r in rs) / len(rs):.0f} |"
                     + (f" {max(r['sting_cut_ms'] for r in rs)} |" if sting else ''))
    return '\n'.join(lines) + '\n'


def project(args) -> int:
    """Your own footage: every detector against your hand-made truth."""
    spans = se.read_labels(args.labels)
    x = load(Path(args.audio))
    duration = x.size / RATE
    pauses, cur = [], 0.0
    for s, e in sorted(spans):
        if s > cur:
            pauses.append((cur, s))
        cur = max(cur, e)
    if duration > cur:
        pauses.append((cur, duration))
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'raw.wav')
        se.write_wav(path, x)
        vad = se.vad_frames(x, 3)
        for name, (prefs, ranges) in detectors(path, x, duration, old_core_path(tmp)).items():
            row = {'file': os.path.basename(args.audio), 'detector': name}
            row.update(se.score(ranges, spans, pauses, vad, prefs))
            rows.append(row)
    print(se.table(rows))
    if args.json:
        Path(args.json).write_text(json.dumps(rows, indent=1), encoding='utf-8')
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--data', default=str(HERE / '.data'), help='folder for the LibriVox clips')
    ap.add_argument('--noise', type=float, nargs='+', default=[-62, -55, -50, -45])
    ap.add_argument('--speech', type=float, nargs='+', default=[-20, -30])
    ap.add_argument('--seeds', type=int, default=2)
    ap.add_argument('--json')
    ap.add_argument('--audio', help='your raw recording (any format ffmpeg reads)')
    ap.add_argument('--labels', help='kept/speech stretches as Audacity labels (see xml_truth.py)')
    ap.add_argument('--sting', help='music file to play inside long pauses (game sounds, stingers)')
    ap.add_argument('--synthetic', action='store_true',
                    help="use silence_eval.py's flite voices instead (exact truth), as a cross-check")
    args = ap.parse_args()

    if args.audio:
        return project(args)
    clips = [load(p) for p in fetch(Path(args.data))]
    sting = load(Path(args.sting))[int(10 * RATE):] if args.sting else None
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        old = old_core_path(tmp)
        for speech_db in args.speech:
            for noise_db in args.noise:
                for seed in range(args.seeds):
                    if args.synthetic:
                        mix, clean, spans, pauses, _ = se.build_scenario(noise_db, speech_db, seed)
                        stings = []
                    else:
                        mix, clean, spans, pauses, stings = build_real(clips, speech_db, noise_db, seed, sting)
                    duration = mix.size / RATE
                    path = os.path.join(tmp, f'r{speech_db}_{noise_db}_{seed}.wav')
                    se.write_wav(path, mix)
                    vad = se.vad_frames(clean, 2 if args.synthetic else 3)
                    for name, (prefs, ranges) in detectors(path, mix, duration, old).items():
                        row = {'speech_db': speech_db, 'noise_db': noise_db, 'seed': seed, 'detector': name}
                        row.update(se.score(ranges, spans, pauses, vad, prefs))
                        if sting is not None:
                            cuts = [(r['start'], r['end']) for r in ranges]
                            row['sting_cut_ms'] = round(1000 * se.overlap(cuts, stings), 1)
                        rows.append(row)
                        print(json.dumps(row), file=sys.stderr)
    print(summary(rows))
    if args.json:
        Path(args.json).write_text(json.dumps(rows, indent=1), encoding='utf-8')
    return 0


if __name__ == '__main__':
    sys.exit(main())
