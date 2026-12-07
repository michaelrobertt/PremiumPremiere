import wave, struct
p = r"C:\NappyTest\_safe_test.wav"
w = wave.open(p, "wb")
w.setnchannels(2); w.setsampwidth(2); w.setframerate(48000)
w.writeframes(b"\x00\x00" * 2 * 48000)
w.close()
print(p)