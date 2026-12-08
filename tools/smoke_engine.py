r"""Teste de fumaça do motor instalado: sobe o pp_engine.py com o Python do
ambiente e confere /health, /levels (com IA de fala), /calibrate e /slang.

  engine\.venv\Scripts\python.exe tools\smoke_engine.py

Sai com erro se alguma rota falhar. Não precisa do Premiere nem de internet.
"""
import json
import math
import os
import struct
import subprocess
import sys
import tempfile
import urllib.request
import wave

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RATE = 16000


def make_wav(path: str) -> float:
    """6 s: 2 s de 'voz' (tons modulados), 2 s de ruído baixo, 2 s de 'voz'."""
    n = RATE * 6
    frames = bytearray()
    seed = 1
    for i in range(n):
        t = i / RATE
        seed = (seed * 1103515245 + 12345) & 0x7FFFFFFF
        noise = (seed / 0x7FFFFFFF - 0.5) * 0.004
        voice = 0.0
        if t < 2 or t >= 4:
            env = 0.5 + 0.5 * math.sin(2 * math.pi * 4 * t)
            voice = 0.3 * env * (math.sin(2 * math.pi * 180 * t) + 0.5 * math.sin(2 * math.pi * 360 * t))
        frames += struct.pack('<h', int(max(-1, min(1, voice + noise)) * 32767))
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(bytes(frames))
    return n / RATE


def main() -> int:
    tmp = tempfile.mkdtemp()
    wav = os.path.join(tmp, 'smoke.wav')
    dur = make_wav(wav)
    proc = subprocess.Popen([sys.executable, os.path.join(ROOT, 'engine', 'pp_engine.py')],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        hello = json.loads(proc.stdout.readline())
        base = 'http://127.0.0.1:%d' % hello['port']

        def post(path, body):
            req = urllib.request.Request(base + path, data=json.dumps(body).encode(),
                                         headers={'X-PP-Token': hello['token'], 'Content-Type': 'application/json'})
            return json.loads(urllib.request.urlopen(req, timeout=300).read())

        health = json.loads(urllib.request.urlopen(base + '/health', timeout=60).read())
        print('versão', health['version'], 'bibliotecas', health['deps'])
        missing = [k for k, v in health['deps'].items() if not v]
        assert not missing, 'bibliotecas faltando: %s' % missing
        lv = post('/levels', {'clips': [{'path': wav, 'start': 0, 'end': dur, 'srcIn': 0, 'srcOut': dur}],
                              'duration': dur, 'speech': True})
        assert lv['ok'] and len(lv['levels']) == int(dur * 50), lv
        assert 'speech' in lv, 'IA de fala falhou: %s' % lv.get('speechError')
        print('níveis', len(lv['levels']), 'trechos de fala', len(lv['speech']))
        cal = post('/calibrate', {'levels': lv['levels'], 'fps': 29.97, 'duration': dur})
        assert cal['ok'], cal
        print('calibração', {k: cal[k] for k in ('threshold', 'minSilence', 'padding')})
        slang = post('/slang', {'text': 'gg\nbaron', 'enabled': True})['text']
        assert slang.split('\n') == ['GG', 'Barão'], slang
        print('motor ok')
        return 0
    finally:
        proc.terminate()


if __name__ == '__main__':
    sys.exit(main())
