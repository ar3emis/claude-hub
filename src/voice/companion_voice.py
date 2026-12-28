# Voice companion, the speaking half: Kokoro on the processor.
# stdin, one JSON per line: {"id", "text", "sid", "speed"} -> stdout {"id", "rate", "pcm": base64 int16}
import base64
import json
import os
import sys

import numpy as np
import onnxruntime as ort

from companion_common import pin, say
from companion_words import Words

D = os.path.join(os.environ["HUB_COMPANION_DIR"], "kokoro")
RATE = 24000
opt = ort.SessionOptions()
opt.intra_op_num_threads = int(os.environ.get("HUB_COMPANION_THREADS") or 8)
opt.log_severity_level = 3
net = ort.InferenceSession(os.path.join(D, "model.onnx"), opt, providers=["CPUExecutionProvider"])
voices = np.fromfile(os.path.join(D, "voices.bin"), dtype=np.float32).reshape(-1, 510, 1, 256)
words = Words(D)


def generate(text, sid=3, speed=1.1):
    out = [np.zeros(0, np.float32)]
    for ids in words.tokens(text):
        out.append(net.run(None, {"tokens": np.array([[0, *ids, 0]], np.int64), "style": voices[sid][len(ids)], "speed": np.array([speed], np.float32)})[0].reshape(-1))
    return np.concatenate(out)


generate("Ready.")
cache = {}  # the short words said while work begins: spoken without a wait


def speak(m):
    key = (m["text"], int(m.get("sid", 3)), float(m.get("speed", 1.1)))
    if key in cache:
        return cache[key]
    x = generate(*key)
    if not len(x):
        return {"error": "nothing to say"}
    r = {"rate": RATE, "pcm": base64.b64encode((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()).decode()}
    if m.get("keep"):
        if len(cache) > 40:
            cache.clear()
        cache[key] = r
    return r


PIN = pin()
say({"ready": True, "voices": len(voices), "pinned": PIN})
for line in sys.stdin:
    m = {}
    try:
        m = json.loads(line)
        if "ping" in m:
            say({"pong": m["ping"]})
            continue
        r = speak(m)
        if m.get("id"):
            say(dict(r, id=m["id"]))
    except Exception as e:  # noqa: BLE001
        say({"id": m.get("id"), "error": repr(e)})
