import json, subprocess, time, urllib.request, os
PY = r'C:\\PremiumPremiere\\engine\\.venv\\Scripts\\python.exe'
ENG = r'C:\\PremiumPremiere\\engine\\pp_engine.py'
WAV = r'C:\\PremiumPremiere\\engine\\cache\\_speech.wav'
import wave
w = wave.open(WAV); dur = w.getnframes()/w.getframerate(); w.close()
print('wav dur %.2fs' % dur)
proc = subprocess.Popen([PY, ENG], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
hello = json.loads(proc.stdout.readline())
base = 'http://127.0.0.1:%d' % hello['port']
def post(p, b):
    r = urllib.request.Request(base+p, data=json.dumps(b).encode(), headers={'X-PP-Token': hello['token'],'Content-Type':'application/json'})
    return json.loads(urllib.request.urlopen(r, timeout=300).read().decode())
def get(p):
    r = urllib.request.Request(base+p, headers={'X-PP-Token': hello['token']})
    return json.loads(urllib.request.urlopen(r, timeout=120).read().decode())
clips=[{'path':WAV,'start':0,'end':dur,'srcIn':0,'srcOut':dur}]
lv = post('/levels', {'clips':clips,'duration':dur})
print('levels n=%d  min=%.1f max=%.1f' % (len(lv['levels']), min(lv['levels']), max(lv['levels'])))
c = post('/calibrate', {'levels':lv['levels'],'fps':30,'duration':dur})
print('calib', {k:c[k] for k in ('threshold','minSilence','padding','merge','minKeep','silenceRatio','confident')})
t0=time.time()
j = post('/transcribe', {'clips':clips,'duration':dur,'model':'small','language':'pt'})
jid=j['job']
while True:
    st=get('/job/'+jid)['job']
    if st['state']!='running': break
    time.sleep(1)
res=st.get('result') or {}
print('state',st['state'],st['error'],'%.1fs'%(time.time()-t0),'device',res.get('device'))
for s in (res.get('segments') or [])[:10]:
    print('  [%6.2f-%6.2f] %s' % (s['start'], s['end'], s['text'][:110]))
proc.terminate()
