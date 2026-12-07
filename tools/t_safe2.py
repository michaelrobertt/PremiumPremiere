import sys, wave, numpy as np
sys.path.insert(0, r"C:\PremiumPremiere\engine")
import pp_engine as e
m = r"C:\Users\Miner\.deepai-code\scratch\2026-12-06-remove-and-fix-this-shit-4c8ff5ab\nappy-test.mov"
w = wave.open(r"C:\NappyTest\_safe_test2.wav")
a = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype("float32")/32768.0
w.close()
seg1, seg2 = a[:int(1.5*48000)], a[int(1.5*48000):]
print("rms peça1", round(float(np.sqrt((seg1**2).mean())), 4), "peça2", round(float(np.sqrt((seg2**2).mean())), 4))
orig1 = e._decode_clip(m, 5.0, 1.5)
orig2 = e._decode_clip(m, 10.0, 0.8)
print("rms original1", round(float(np.sqrt((orig1**2).mean())), 4), "original2", round(float(np.sqrt((orig2**2).mean())), 4))
print("pico", round(float(np.abs(a).max()), 3))