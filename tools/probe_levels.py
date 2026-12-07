import sys
sys.path.insert(0, r"C:\PremiumPremiere\engine")
import pp_engine as e
import numpy as np
p = r"C:\Users\Miner\.deepai-code\scratch\2026-12-06-remove-and-fix-this-shit-4c8ff5ab\nappy-test.mov"
whole, missing = e.build_timeline([{"path": p, "start": 0, "end": 30, "srcIn": 0}], 30)
print("missing", missing, "size", whole.size, "peak", float(np.max(np.abs(whole))) if whole.size else None)
lv = e.levels_from_audio(whole)
print("levels n", len(lv), "min", min(lv), "max", max(lv))
a = e._decode_clip(p, 1.83, 2.67)
print("clip size", a.size, "peak", float(np.max(np.abs(a))) if a.size else None)