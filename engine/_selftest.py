import json, math, os, struct, subprocess, sys, time, wave
import urllib.request

PY = r'C:\\PremiumPremiere\\engine\\.venv\\Scripts\\python.exe'
ENG = r'C:\\PremiumPremiere\\engine\\pp_engine.py'

# 1) audio sintetico: fala falsa (amplitude variavel) + 2 silencios longos
import numpy as np
rate = 16000
dur = 20.0
t = np.arange(int(rate*dur))/rate
sig = np.zeros_like(t)
def add_speech(a,b,amp=0.25):
    i,j = int(a*rate), int(b*rate)
    tt = t[i:j]
    env = 0.55 + 0.45*np.sin(2*np.pi*0.7*tt)
    sig[i:j] = amp*env*(0.6*np.sin(2*np.pi*180*tt)+0.4*np.sin(2*np.pi*310*tt))
add_speech(1.0, 5.0)
add_speech(7.5, 11.2)
add_speech(14.0, 19.0)
sig += np.random.normal(0, 0.0008, sig.size)  # ruido de fundo
path = r'C:\\PremiumPremiere\\engine\\cache\\_selftest.wav'
os.makedirs(os.path.dirname(path), exist_ok=True)
w = wave.open(path,'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
w.writeframes((np.clip(sig,-1,1)*32767).astype('<i2').tobytes()); w.close()

proc = subprocess.Popen([PY, ENG], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
hello = json.loads(proc.stdout.readline())
print('HELLO', {k: hello[k] for k in ('ready','port','version')})
base = 'http://127.0.0.1:%d' % hello['port']
def post(p, body):
    req = urllib.request.Request(base+p, data=json.dumps(body).encode(), headers={'X-PP-Token': hello['token'], 'Content-Type':'application/json'})
    return json.loads(urllib.request.urlopen(req, timeout=60).read().decode())
def get(p):
    req = urllib.request.Request(base+p, headers={'X-PP-Token': hello['token']})
    return json.loads(urllib.request.urlopen(req, timeout=60).read().decode())

health = urllib.request.urlopen(base+'/health').read().decode()
print('HEALTH', health)
clips = [{'path': path, 'start': 0, 'end': dur, 'srcIn': 0, 'srcOut': dur}]
r = post('/levels', {'clips': clips, 'duration': dur})
print('LEVELS ok=%s n=%d missing=%s' % (r['ok'], len(r['levels']), r['missing']))
print('  first 12:', r['levels'][:12])
c = post('/calibrate', {'levels': r['levels'], 'fps': 30, 'duration': dur})
print('CALIB', json.dumps({k:c[k] for k in ('threshold','minSilence','padding','merge','minKeep','noiseFloor','speechLevel','silenceRatio','medianPause','confident')}, ensure_ascii=False))
print('SLANG', post('/slang', {'text':'gg mano, ele baitou o gank e deu ff, muito tilt', 'enabled': True})['text'])
# auth negativa
try:
    urllib.request.urlopen(base+'/levels')
    print('AUTH FAIL: aceitou sem token')
except Exception as e:
    print('AUTH ok (bloqueou sem token):', str(e)[:60])
proc.terminate()
print('DONE')
