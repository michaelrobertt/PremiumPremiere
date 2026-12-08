"""Independent SRT checker built from the published Netflix rules.

Written separately from the panel's caption builder (and in another
language) so the builder never grades itself. Rules and their sources:

  R1  <= 42 characters per line          pt-BR Timed Text Style Guide I.2
  R2  <= 2 lines                         pt-BR guide I.11; General Requirements
  R3  <= 17 characters per second        pt-BR guide I.14 (adult, interlingual)
  R4  >= 5/6 s per event                 General Requirements
  R5  <= 7 s per event                   General Requirements
  R6  >= 2 frames between events         Subtitle Timing Guidelines
  R7  gaps under 0.5 s closed to 2 frames  Subtitle Timing Guidelines (chaining)
  R8  well-formed, increasing timestamps (no ",1000", no overlap)
  R9  in/out times on whole frames of the sequence

Usage: python -I eval/lint_srt.py --fps 29.97 file.srt [more.srt ...]
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from fractions import Fraction
from pathlib import Path

TIME = re.compile(r'^(\d\d):([0-5]\d):([0-5]\d),(\d\d\d) --> (\d\d):([0-5]\d):([0-5]\d),(\d\d\d)$')
NTSC = {'23.976': Fraction(24000, 1001), '29.97': Fraction(30000, 1001), '59.94': Fraction(60000, 1001)}


def parse(text: str):
    events, errors = [], []
    for block in re.split(r'\n\s*\n', text.strip()):
        lines = block.split('\n')
        if len(lines) < 2:
            errors.append(('R8', f'bloco sem tempo: {block!r}'))
            continue
        m = TIME.match(lines[1].strip())
        if not m:
            errors.append(('R8', f'tempo malformado: {lines[1]!r}'))
            continue
        g = [int(x) for x in m.groups()]
        start = g[0] * 3600 + g[1] * 60 + g[2] + g[3] / 1000
        end = g[4] * 3600 + g[5] * 60 + g[6] + g[7] / 1000
        events.append((start, end, lines[2:]))
    return events, errors


def lint(text: str, fps: Fraction, max_chars=42, max_lines=2, max_cps=17.0):
    events, errors = parse(text)
    frame = float(1 / fps)
    tol = 0.0015  # SRT has millisecond resolution
    for i, (s, e, lines) in enumerate(events):
        dur = e - s
        chars = sum(len(l) for l in lines)
        if any(len(l) > max_chars for l in lines):
            errors.append(('R1', f'#{i + 1} linha com {max(len(l) for l in lines)} caracteres'))
        if len(lines) > max_lines:
            errors.append(('R2', f'#{i + 1} com {len(lines)} linhas'))
        if dur > 0 and chars / dur > max_cps + 1e-6:
            errors.append(('R3', f'#{i + 1} {chars / dur:.1f} CPS'))
        if dur < 5 / 6 - tol:
            errors.append(('R4', f'#{i + 1} dura {dur:.3f} s'))
        if dur > 7 + tol:
            errors.append(('R5', f'#{i + 1} dura {dur:.3f} s'))
        if dur <= 0:
            errors.append(('R8', f'#{i + 1} termina antes de começar'))
        for t in (s, e):
            if abs(t * float(fps) - round(t * float(fps))) * frame > tol:
                errors.append(('R9', f'#{i + 1} {t:.3f} s fora do quadro'))
                break
        if i + 1 < len(events):
            gap = events[i + 1][0] - e
            if gap < 0:
                errors.append(('R8', f'#{i + 1} sobrepõe o seguinte'))
            elif gap < 2 * frame - tol:
                errors.append(('R6', f'#{i + 1} intervalo de {gap * 1000:.0f} ms'))
            elif 2 * frame + tol < gap < 0.5 - tol:
                errors.append(('R7', f'#{i + 1} intervalo de {gap * 1000:.0f} ms deveria fechar em 2 quadros'))
    return events, errors


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('files', nargs='+')
    ap.add_argument('--fps', default='29.97')
    ap.add_argument('--json')
    ap.add_argument('--max-chars', type=int, default=42)
    args = ap.parse_args()
    fps = NTSC.get(args.fps) or Fraction(args.fps)
    totals: dict = {}
    n_events = 0
    report = {}
    for f in args.files:
        events, errors = lint(Path(f).read_text(encoding='utf-8'), fps, args.max_chars)
        n_events += len(events)
        report[Path(f).name] = errors
        for rule, _ in errors:
            totals[rule] = totals.get(rule, 0) + 1
    print(f'{len(args.files)} arquivos, {n_events} legendas')
    for rule in sorted(totals):
        print(f'  {rule}: {totals[rule]}')
    if not totals:
        print('  nenhuma violação')
    if args.json:
        Path(args.json).write_text(json.dumps({'events': n_events, 'totals': totals, 'files': report},
                                              ensure_ascii=False, indent=1), encoding='utf-8')
    return 1 if totals else 0


if __name__ == '__main__':
    sys.exit(main())
