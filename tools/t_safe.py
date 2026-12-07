import sys, json
sys.path.insert(0, r"C:\PremiumPremiere\engine")
import pp_engine as e
m = r"C:\Users\Miner\.deepai-code\scratch\2026-12-06-remove-and-fix-this-shit-4c8ff5ab\nappy-test.mov"
pieces = [{"path": m, "in": 5.0, "out": 6.5}, {"path": m, "in": 10.0, "out": 10.8}]
out = r"C:\NappyTest\_safe_test2.wav"
info = e.render_safe_audio(pieces, out)
print(json.dumps(info, ensure_ascii=False))
import wave
w = wave.open(out)
print("canais", w.getnchannels(), "rate", w.getframerate(), "frames", w.getnframes(), "dur", round(w.getnframes()/w.getframerate(), 3))
w.close()