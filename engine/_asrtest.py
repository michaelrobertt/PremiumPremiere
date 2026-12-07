import json, subprocess, time, urllib.request, os
PY = r'C:\\PremiumPremiere\\engine\\.venv\\Scripts\\python.exe'
ENG = r'C:\\PremiumPremiere\\engine\\pp_engine.py'
WAV = r'C:\\PremiumPremiere\\engine\\cache\\_selftest.wav'
proc = subprocess.Popen([PY, ENG], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
hello = json.loads(proc.stdout.readline())
base = 'http://127.0.0.1:%d' % hello['port']
def post(p, b):
    r = urllib.request.Request(base+p, data=json.dumps(b).encode(), headers={'X-PP-Token': hello['token'],'Content-Type':'application/json'})
    return json.loads(urllib.request.urlopen(r, timeout=120).read().decode())
def get(p):
    r = urllib.request.Request(base+p, headers={'X-PP-Token': hello['token']})
    return json.loads(urllib.request.urlopen(r, timeout=120).read().decode())
t0=time.time()
j = post('/transcribe', {'clips':[{'path':WAV,'start':0,'end':20,'srcIn':0,'srcOut':20}], 'duration':20, 'model':'tiny', 'language':'pt'})
jid = j['job']
last=''
while True:
    st = get('/job/'+jid)['job']
    if st['message'] != last:
        last = st['message']; print('  %5.1fs %s (%.0f%%)' % (time.time()-t0, last, st['progress']*100), flush=True)
    if st['state'] != 'running':
        break
    time.sleep(1.0)
print('STATE', st['state'], 'err=', st['error'])
res = st.get('result') or {}
print('LANG', res.get('language'), 'device', res.get('device'), 'segments', len(res.get('segments') or []))
print('TOTAL %.1fs' % (time.time()-t0))
proc.terminate()
