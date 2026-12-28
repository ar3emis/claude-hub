# Voice companion, the speaking half: Kokoro on the processor (sherpa-onnx).
# stdin, one JSON per line: {"id", "text", "sid", "speed"} -> stdout {"id", "rate", "pcm": base64 int16}
import base64
import json
import os
import sys

import numpy as np
import sherpa_onnx as so

D = os.path.join(os.environ["HUB_COMPANION_DIR"], "kokoro")


def say(o):
    sys.stdout.write(json.dumps(o) + "\n")
    sys.stdout.flush()


p = lambda n: os.path.join(D, n)  # noqa: E731
tts = so.OfflineTts(so.OfflineTtsConfig(model=so.OfflineTtsModelConfig(kokoro=so.OfflineTtsKokoroModelConfig(
    model=p("model.onnx"), voices=p("voices.bin"), tokens=p("tokens.txt"), data_dir=p("espeak-ng-data"), lexicon=p("lexicon-us-en.txt"), lang="en-us"),
    num_threads=int(os.environ.get("HUB_COMPANION_THREADS") or 8)), max_num_sentences=1))
tts.generate("Ready.", sid=3)
say({"ready": True, "voices": tts.num_speakers})
for line in sys.stdin:
    m = {}
    try:
        m = json.loads(line)
        a = tts.generate(m["text"], sid=int(m.get("sid", 3)), speed=float(m.get("speed", 1.1)))
        x = np.asarray(a.samples, dtype=np.float32)
        say({"id": m["id"], "rate": a.sample_rate, "pcm": base64.b64encode((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()).decode()})
    except Exception as e:  # noqa: BLE001
        say({"id": m.get("id"), "error": repr(e)})
