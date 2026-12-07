import sys
sys.path.insert(0, r"C:\PremiumPremiere\engine")
import pp_engine as e
import numpy as np
p = r"C:\Users\Miner\.deepai-code\scratch\2026-12-06-remove-and-fix-this-shit-4c8ff5ab\nappy-test.mov"
clips = [{"path": p, "start": 0.0, "end": 0.1667, "srcIn": 0.0},
         {"path": p, "start": 0.1667, "end": 4.5, "srcIn": 1.8333},
         {"path": p, "start": 4.5, "end": 8.8333, "srcIn": 6.8333},
         {"path": p, "start": 8.8333, "end": 18.1667, "srcIn": 11.8333},
         {"path": p, "start": 18.1667, "end": 23.5, "srcIn": 22.8333},
         {"path": p, "start": 23.5, "end": 23.6667, "srcIn": 29.8333}]
buf, missing = e.build_timeline(clips, 30)
lv = e.levels_from_audio(buf)
print("n", len(lv), "missing", missing)
secs = []
for s in range(30):
    chunk = lv[s*50:(s+1)*50]
    secs.append(str(int(max(chunk))) if chunk else "-")
print("max por segundo:", " ".join(secs))
below = sum(1 for v in lv if v <= -40)
print("percentual silencio <=-40:", round(100*below/len(lv),1))