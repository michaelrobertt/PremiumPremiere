"""Turn your own hand edit into ground truth for the Silence Remover.

You already made the answer key every time you cut a video by hand: the parts
of the raw recording you kept are the parts a silence remover must never
touch, and the parts you threw away are what it should find.

In Premiere: select the finished (hand-cut) sequence, File > Export > Final
Cut Pro XML. Then:

  python -I eval/real/xml_truth.py final.xml --out kept.txt

writes the kept stretches of the most-used source file as an Audacity label
file (start<TAB>end<TAB>label, seconds of the *source* recording) and prints
that file's path. Score every detector against it:

  python -I eval/real/compare.py --audio raw.wav --labels kept.txt

Things you cut that were speech (a bad take, a cough you also dislike) count
as pauses here, so recall under 1 is expected; the number that must be zero
is clipped_ms: speech you kept that a detector would have cut.
"""

from __future__ import annotations

import argparse
import sys
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path
from urllib.parse import unquote, urlparse


def rate_of(node) -> float:
    rate = node.find('rate')
    if rate is None:
        return 0.0
    tb = float(rate.findtext('timebase') or 0)
    ntsc = (rate.findtext('ntsc') or 'FALSE').strip().upper() == 'TRUE'
    return tb * 1000 / 1001 if ntsc else tb


def file_path(url: str) -> str:
    if not url:
        return ''
    p = unquote(urlparse(url).path) if url.startswith('file:') else url
    if len(p) > 3 and p[0] == '/' and p[2] == ':':  # file:///C:/... on Windows
        p = p[1:]
    return p


def kept_spans(xml_path: str, track: str = 'audio'):
    """{source path: [(src_start_s, src_end_s), ...]} for every clip in the sequence."""
    root = ET.parse(xml_path).getroot()
    seq = root.find('.//sequence')
    if seq is None:
        raise SystemExit('no <sequence> in this XML (export the sequence, not a bin)')
    seq_rate = rate_of(seq) or 30.0
    files: dict[str, str] = {}
    for f in root.iter('file'):
        url = f.findtext('pathurl')
        if f.get('id') and url:
            files[f.get('id')] = file_path(url)
    spans = defaultdict(list)
    media = seq.find('media')
    for item in media.find(track).iter('clipitem') if media is not None and media.find(track) is not None else []:
        if (item.findtext('enabled') or 'TRUE').upper() == 'FALSE':
            continue
        f = item.find('file')
        if f is None:
            continue
        path = files.get(f.get('id'), '') or file_path(f.findtext('pathurl') or '')
        r = rate_of(item) or seq_rate
        try:
            a, b = int(item.findtext('in')), int(item.findtext('out'))
        except (TypeError, ValueError):
            continue
        if b > a:
            spans[path].append((a / r, b / r))
    out = {}
    for path, lst in spans.items():
        lst.sort()
        merged = []
        for s, e in lst:
            if merged and s <= merged[-1][1] + 1e-6:
                merged[-1] = (merged[-1][0], max(merged[-1][1], e))
            else:
                merged.append((s, e))
        out[path] = merged
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('xml')
    ap.add_argument('--out', default='kept.txt')
    ap.add_argument('--source', help='which source file to use (default: the one with the most kept time)')
    args = ap.parse_args()
    spans = kept_spans(args.xml)
    if not spans:
        print('no audio clips found', file=sys.stderr)
        return 1
    src = args.source or max(spans, key=lambda p: sum(e - s for s, e in spans[p]))
    lst = spans[src]
    Path(args.out).write_text(''.join(f'{s:.4f}\t{e:.4f}\tkept\n' for s, e in lst), encoding='utf-8')
    kept = sum(e - s for s, e in lst)
    print(src)
    print(f'{len(lst)} kept stretches, {kept:.1f} s kept, from {lst[0][0]:.1f} s to {lst[-1][1]:.1f} s', file=sys.stderr)
    return 0


if __name__ == '__main__':
    sys.exit(main())
