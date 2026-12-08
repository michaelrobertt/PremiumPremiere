"""Ground-truth evaluation of the Silence Remover.

Two numbers decide whether a silence remover is right, and they are not
weighted against each other:

  clipped_ms   speech that a cut removed. Must be 0. One clipped syllable is a
               broken edit; no amount of removed pause makes up for it.
  recall       share of the removable pause time that was actually removed
               (a pause of length L can give at most L - 2 * padding).

Where the truth comes from
--------------------------
Synthetic mode (default) builds the audio so the truth is exact: separate
utterances spoken by ffmpeg's built-in flite voices, joined by pauses of known
length, then mixed with pink noise plus mains hum at a calibrated RMS floor.
The protected span of every utterance is its first to last audible sample
before the noise is added, so a cut that touches it is clipping by
construction. Independently, Google's WebRTC VAD (mode 2) is run on the
clean speech and every 10 ms frame it calls speech inside a cut is reported
as `vad_ms`. Frames of pure digital silence are skipped: the VAD's hangover
keeps calling them speech for ~80 ms after each utterance.

Real mode (`--audio clip.wav --speech-labels labels.txt`) scores your own
footage against an editor's hand-marked speech regions, exported from
Audacity (Tracks > Add New > Label Track, select each phrase, Ctrl+B;
File > Export > Export Labels). That is the judge that matters most.

The audio goes through the engine's real decoder (`build_timeline`) and level
meter (`levels_from_audio`), and the plan comes from the panel's real
`core.js` through `plan_cli.js`, so what is measured is what ships.

Usage
-----
  python -I eval/silence_eval.py                       # current core.js
  python -I eval/silence_eval.py --core old/core.js    # any other version
  python -I eval/silence_eval.py --audio a.wav --speech-labels a.txt
"""

from __future__ import annotations

import argparse
import json
import math
import os
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, os.environ.get('PP_ENGINE_DIR') or str(ROOT / 'engine'))
import pp_engine  # noqa: E402

RATE = pp_engine.TARGET_RATE
FPS = 30000 / 1001  # NTSC on purpose: frame snapping must hold at 29.97

def shipped_defaults() -> dict:
    """The panel's own default profile, read from silence.js (A3_PROFILE)."""
    import re

    src = (ROOT / 'cep' / 'PremiumPremiere' / 'js' / 'silence.js').read_text(encoding='utf-8')
    block = re.search(r'const A3_PROFILE = \{(.*?)\};', src, re.S).group(1)
    out = {k: float(v) for k, v in re.findall(r'(\w+):\s*(-?[\d.]+)', block)}
    out['mode'] = 'general'
    return out


DEFAULT_PREFS = shipped_defaults()


# One breath group each, no internal punctuation: a sentence break inside an
# utterance is a real pause, and would make the "protected span" truth wrong.
# `longest_internal_gap` in the output checks this on every run.
SENTENCES = [
    'the quick brown fox jumps over the lazy dog',
    'today we are going to look at three simple ideas',
    'first open the sequence and pick the audio track',
    'then press analyse and wait a few seconds',
    'she sells sea shells by the sea shore',
    'this part matters so listen carefully',
    'nothing here should ever be cut in the middle of a word',
    'let us move on to the next step',
    'soft sounds like fish and thin still count as speech',
    'thanks for watching and see you next time',
    'please call stella and ask her to bring these things',
    'we will be back right after this short break',
]
VOICES = ['slt', 'rms', 'awb']
PAUSES = [0.25, 0.45, 0.7, 1.0, 1.4, 2.0, 3.0]


# ------------------------------------------------------------- corpus -----

def flite(text: str, voice: str) -> np.ndarray:
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, 'u.wav')
        safe = text.replace("'", '').replace(':', '').replace('\\', '')
        cmd = ['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', f"flite=text='{safe}':voice={voice}",
               '-ar', str(RATE), '-ac', '1', '-c:a', 'pcm_s16le', '-y', out]
        subprocess.run(cmd, check=True)
        with wave.open(out) as w:
            data = np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').astype('float32') / 32768.0
    return data


def active_span(x: np.ndarray, below_db: float = 40.0) -> tuple[int, int]:
    """First and last 10 ms frame within below_db of the utterance's loudest frame.

    flite pads every utterance with 100-260 ms of synthesis residue around
    -70 dBFS (about 50 dB under the speech). That is not speech, and counting
    it would charge the detector for "clipping" something nobody can hear
    under any real room noise. 40 dB under the loudest frame still keeps weak
    fricatives (f, th, s), which sit 20-35 dB under the vowels. `--truth-db`
    changes this so the result's sensitivity to the choice can be checked.
    """
    n = x.size // 160
    if n == 0:
        return (0, 0)
    fr = x[: n * 160].reshape(n, 160)
    e = 10 * np.log10(np.mean(fr * fr, axis=1) + 1e-12)
    idx = np.nonzero(e > e.max() - below_db)[0]
    return (int(idx[0]) * 160, (int(idx[-1]) + 1) * 160) if idx.size else (0, 0)


TRUTH_DB = 40.0


def pink_noise(n: int, rng: np.random.Generator) -> np.ndarray:
    spec = np.fft.rfft(rng.standard_normal(n))
    f = np.arange(spec.size, dtype='float64')
    f[0] = 1.0
    x = np.fft.irfft(spec / np.sqrt(f), n)
    return (x / np.sqrt(np.mean(x * x))).astype('float32')


def db_rms(x: np.ndarray) -> float:
    return 20 * math.log10(max(1e-9, float(np.sqrt(np.mean(np.square(x, dtype='float64'))))))


def longest_quiet_run(u: np.ndarray, below_db: float = 30.0) -> float:
    """Longest run (s) of 10 ms frames more than below_db under the utterance's level."""
    fr = u[: u.size // 160 * 160].reshape(-1, 160)
    e = 10 * np.log10(np.mean(fr * fr, axis=1) + 1e-12)
    ref = 10 * math.log10(float(np.mean(u[np.abs(u) > 1e-4] ** 2)) + 1e-12)
    run = best = 0
    for quiet in e < ref - below_db:
        run = run + 1 if quiet else 0
        best = max(best, run)
    return best * 0.01


def build_scenario(noise_db: float, speech_db: float, seed: int, hum_hz: float = 60.0):
    """Returns (mix, clean_speech, speech_spans_s, pauses_s, longest_internal_gap_s)."""
    rng = np.random.default_rng(seed)
    voice = VOICES[seed % len(VOICES)]
    order = rng.permutation(len(SENTENCES))
    pieces, spans, pauses = [], [], []
    inner = 0.0
    cursor = 0
    lead = int(1.2 * RATE)
    pieces.append(np.zeros(lead, 'float32'))
    pauses.append((0.0, lead / RATE))
    cursor = lead
    for k, i in enumerate(order):
        u = flite(SENTENCES[i], voice)
        a, b = active_span(u, TRUTH_DB)
        u = u[a:b]
        inner = max(inner, longest_quiet_run(u))
        active = u[np.abs(u) > 1e-4]
        u = u * (10 ** (speech_db / 20) / max(1e-9, float(np.sqrt(np.mean(active ** 2)))))
        pieces.append(u.astype('float32'))
        spans.append((cursor / RATE, (cursor + u.size) / RATE))
        cursor += u.size
        gap = int(PAUSES[(k + seed) % len(PAUSES)] * RATE)
        pieces.append(np.zeros(gap, 'float32'))
        pauses.append((cursor / RATE, (cursor + gap) / RATE))
        cursor += gap
    clean = np.concatenate(pieces)
    t = np.arange(clean.size) / RATE
    hum = 0.35 * np.sin(2 * np.pi * hum_hz * t) + 0.12 * np.sin(2 * np.pi * 3 * hum_hz * t)
    noise = pink_noise(clean.size, rng) + hum.astype('float32')
    noise *= 10 ** (noise_db / 20) / max(1e-9, float(np.sqrt(np.mean(noise ** 2))))
    mix = np.clip(clean + noise, -1, 1).astype('float32')
    return mix, clean, spans, pauses, inner


def write_wav(path: str, x: np.ndarray) -> None:
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype('<i2').tobytes())


# ------------------------------------------------------------ scoring -----

def overlap(a: list[tuple[float, float]], b: list[tuple[float, float]]) -> float:
    total = 0.0
    for s1, e1 in a:
        for s2, e2 in b:
            lo, hi = max(s1, s2), min(e1, e2)
            if hi > lo:
                total += hi - lo
    return total


def vad_frames(clean: np.ndarray, mode: int = 2) -> list[tuple[float, float]]:
    """10 ms frames that WebRTC VAD calls speech, on the clean (noise-free) track."""
    import webrtcvad

    vad = webrtcvad.Vad(mode)
    pcm = (np.clip(clean, -1, 1) * 32767).astype('<i2').tobytes()
    step = int(RATE * 0.01) * 2
    out = []
    n = step // 2
    for i in range(0, len(pcm) - step + 1, step):
        # WebRTC VAD keeps saying "speech" for up to ~80 ms of pure digital
        # zeros after an utterance (its hangover). A frame with no signal at
        # all cannot be speech, so those frames are not held against a cut.
        frame = clean[i // 2: i // 2 + n]
        if float(np.mean(frame * frame)) < 1e-9:  # under -90 dBFS: nothing there
            continue
        if vad.is_speech(pcm[i:i + step], RATE):
            t = i / 2 / RATE
            out.append((t, t + 0.01))
    return out


def run_plan(core: str | None, levels, duration: float, prefs: dict) -> dict:
    req = {'levels': levels, 'hz': pp_engine.WINDOW_HZ, 'duration': duration, 'fps': FPS, 'prefs': prefs}
    args = ['node', str(ROOT / 'eval' / 'plan_cli.js')] + ([core] if core else [])
    res = subprocess.run(args, input=json.dumps(req), capture_output=True, text=True, check=True)
    return json.loads(res.stdout)


def frame_aligned(ranges) -> bool:
    for r in ranges:
        for t in (r['start'], r['end']):
            f = t * FPS
            if abs(f - round(f)) > 1e-6:
                return False
    return True


def score(ranges, spans, pauses, vad, prefs) -> dict:
    cuts = [(r['start'], r['end']) for r in ranges]
    pad = prefs['padding'] / 1000.0
    removable = 0.0
    for s, e in pauses:
        length = e - s
        edges = 1 if s == 0.0 else 2  # the lead-in pause has speech on one side only
        if length >= prefs['minSilence']:
            removable += max(0.0, length - edges * pad)
    removed_pause = overlap(cuts, pauses)
    return {
        'cuts': len(cuts),
        'clipped_ms': round(1000 * overlap(cuts, spans), 1),
        'vad_ms': round(1000 * overlap(cuts, vad), 1),
        'recall': round(removed_pause / removable, 3) if removable else None,
        'removed_s': round(sum(e - s for s, e in cuts), 2),
        'frame_aligned': frame_aligned(ranges),
    }


def measure(path: str, duration: float, core: str | None, prefs_mode: str) -> tuple[dict, list]:
    clips = [{'path': path, 'start': 0, 'end': duration, 'srcIn': 0, 'srcOut': duration}]
    buf, missing = pp_engine.build_timeline(clips, duration)
    assert not missing, missing
    levels = pp_engine.levels_from_audio(buf)
    prefs = dict(DEFAULT_PREFS)
    if prefs_mode == 'calibrated':
        cal = pp_engine.calibrate(levels, FPS, duration)
        prefs.update({k: cal[k] for k in ('threshold', 'minSilence', 'padding', 'merge', 'minKeep')})
    plan = run_plan(core, levels, duration, prefs)
    return prefs, plan


def synthetic(args) -> list[dict]:
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        for speech_db in args.speech:
            for noise_db in args.noise:
                for seed in range(args.seeds):
                    mix, clean, spans, pauses, inner = build_scenario(noise_db, speech_db, seed)
                    duration = mix.size / RATE
                    path = os.path.join(tmp, f's{speech_db}_n{noise_db}_{seed}.wav')
                    write_wav(path, mix)
                    vad = vad_frames(clean)
                    for prefs_mode in ('default', 'calibrated'):
                        prefs, plan = measure(path, duration, args.core, prefs_mode)
                        row = {'speech_db': speech_db, 'noise_db': noise_db, 'seed': seed,
                               'voice': VOICES[seed % len(VOICES)], 'prefs': prefs_mode,
                               'threshold': prefs['threshold'],
                               'inner_gap_s': round(inner, 2),
                               'measured_noise_db': round(db_rms(mix[: int(1.2 * RATE)]), 1)}
                        row.update(score(plan['ranges'], spans, pauses, vad, prefs))
                        rows.append(row)
                        print(json.dumps(row), file=sys.stderr)
    return rows


def read_labels(path: str) -> list[tuple[float, float]]:
    out = []
    for line in Path(path).read_text(encoding='utf-8').splitlines():
        parts = line.split('\t')
        if len(parts) >= 2 and parts[0].strip() and not line.startswith('\\'):
            out.append((float(parts[0].replace(',', '.')), float(parts[1].replace(',', '.'))))
    return out


def real(args) -> list[dict]:
    spans = read_labels(args.speech_labels)
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'real.wav')
        subprocess.run(['ffmpeg', '-v', 'error', '-i', args.audio, '-ar', str(RATE), '-ac', '1',
                        '-c:a', 'pcm_s16le', '-y', path], check=True)
        with wave.open(path) as w:
            duration = w.getnframes() / RATE
            clean = np.frombuffer(w.readframes(w.getnframes()), dtype='<i2').astype('float32') / 32768.0
    pauses, cursor = [], 0.0
    for s, e in sorted(spans):
        if s > cursor:
            pauses.append((cursor, s))
        cursor = max(cursor, e)
    if duration > cursor:
        pauses.append((cursor, duration))
    rows = []
    for prefs_mode in ('default', 'calibrated'):
        prefs, plan = measure(args.audio if args.audio.lower().endswith('.wav') else path, duration, args.core, prefs_mode)
        row = {'file': os.path.basename(args.audio), 'prefs': prefs_mode, 'threshold': prefs['threshold']}
        row.update(score(plan['ranges'], spans, pauses, vad_frames(clean, 3), prefs))
        rows.append(row)
    return rows


def table(rows: list[dict]) -> str:
    keys = [k for k in rows[0] if k not in ('seed',)]
    head = '| ' + ' | '.join(keys) + ' |\n|' + '---|' * len(keys) + '\n'
    return head + '\n'.join('| ' + ' | '.join(str(r[k]) for k in keys) + ' |' for r in rows) + '\n'


def summary(rows: list[dict]) -> str:
    lines = ['| speech dBFS | noise dBFS | prefs | runs | clipped ms (max) | VAD ms (max) | recall (mean) | frame-aligned |',
             '|---|---|---|---|---|---|---|---|']
    groups: dict = {}
    for r in rows:
        groups.setdefault((r['speech_db'], r['noise_db'], r['prefs']), []).append(r)
    for (sp, nz, pm), rs in groups.items():
        rec = [r['recall'] for r in rs if r['recall'] is not None]
        lines.append(f"| {sp} | {nz} | {pm} | {len(rs)} | {max(r['clipped_ms'] for r in rs)} | "
                     f"{max(r['vad_ms'] for r in rs)} | {sum(rec) / len(rec):.2f} | "
                     f"{'yes' if all(r['frame_aligned'] for r in rs) else 'NO'} |")
    return '\n'.join(lines) + '\n'


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--core', help='core.js to measure (default: the one in this checkout)')
    ap.add_argument('--noise', type=float, nargs='+', default=[-70, -62, -55, -50, -45, -40])
    ap.add_argument('--speech', type=float, nargs='+', default=[-20, -30])
    ap.add_argument('--seeds', type=int, default=3)
    ap.add_argument('--truth-db', type=float, default=40.0,
                    help='synthetic truth: speech = frames within this many dB of the loudest one')
    ap.add_argument('--threshold', type=float, help='override the default profile threshold (experiments)')
    ap.add_argument('--audio')
    ap.add_argument('--speech-labels')
    ap.add_argument('--json', help='write every row here')
    ap.add_argument('--check', action='store_true',
                    help='exit 1 if any cut clips speech or is off-frame, or if recall < --min-recall where SNR >= 30 dB')
    ap.add_argument('--min-recall', type=float, default=0.8)
    args = ap.parse_args()

    global TRUTH_DB
    TRUTH_DB = args.truth_db
    if args.threshold is not None:
        DEFAULT_PREFS['threshold'] = args.threshold
    rows = real(args) if args.audio else synthetic(args)
    print(table(rows) if args.audio else summary(rows))
    if args.json:
        Path(args.json).write_text(json.dumps(rows, indent=1), encoding='utf-8')
    if args.check:
        bad = [r for r in rows if r['clipped_ms'] > 0 or not r['frame_aligned']]
        # Recall is only demanded where the pause is clearly audible as
        # silence: speech at least 30 dB over the room. Below that the tool is
        # expected to back off (cut less), never to cut into speech.
        weak = [r for r in rows if r.get('speech_db', 0) - r.get('noise_db', -99) >= 30
                and (r['recall'] or 0) < args.min_recall]
        for r in bad + weak:
            print('FAIL', json.dumps(r), file=sys.stderr)
        return 1 if bad or weak else 0
    return 0


if __name__ == '__main__':
    sys.exit(main())
