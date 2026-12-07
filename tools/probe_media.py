import av
p = r"C:\Users\Miner\.deepai-code\scratch\2026-12-06-remove-and-fix-this-shit-4c8ff5ab\nappy-test.mov"
c = av.open(p)
print("dur_ms", c.duration)
for s in c.streams:
    print("stream", s.type, s.codec_context.name, "index", s.index, "rate", getattr(s, "rate", None))
print("audios", len(c.streams.audio))