# Hindi and Bengali without any model: which recognizer reads what, and what is sent to the second voice.
import os
import sys
import types

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "voice"))
import companion_lang  # noqa: E402

heard = []
says = iter(["hi", "en", "as", "fr"])
l = companion_lang.Languages(lambda x: next(says), {"hi": lambda x: "hindi", "bn": lambda x: "bangla"}, lambda x: "english")
long, brief = [0] * 32000, [0] * 4000
assert l.write(long) == "hindi"
assert l.write(brief) == "hindi", "too short to tell: the last language"
assert l.write(long) == "english"
assert l.write(long) == "bangla"
assert l.write(long) == "english"
# English taken for Bengali or Hindi by the small model stays English, and the next short word does too
m = companion_lang.Languages(lambda x: "bn", {"bn": lambda x: "bangla"}, lambda x: "Can you show me what the chat did")
assert m.write(long) == "Can you show me what the chat did" and m.last == "en" and m.write(brief).startswith("Can you")
assert companion_lang.english_like("show me") and companion_lang.english_like("Fix the Iris bug please.")
assert not companion_lang.english_like("Ami tomake bhalo basi") and not companion_lang.english_like("mujhe yeh batao kya hua") and not companion_lang.english_like("")
assert companion_lang.load("", "plain") == "plain", "without models she listens as before"

# Hindi text goes to the second process, English stays; a stand-in plays that process.
import base64, tempfile, wave  # noqa: E402,E401

import numpy as np  # noqa: E402

sys.modules["ptts"] = types.ModuleType("ptts")
import companion_voice as cv  # noqa: E402

tmp = tempfile.mkdtemp()
fake = os.path.join(tmp, "fake.py")
with open(fake, "w", encoding="utf-8") as f:
    f.write("""import sys, json, base64
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    m = json.loads(line)
    assert m["ref"].endswith("ref-delia.wav") and m["ref_text"]
    print(json.dumps({"pcm": base64.b64encode(bytes(200)).decode()}), flush=True)
    print(json.dumps({"end": True}), flush=True)
""")
os.makedirs(os.path.join(tmp, "model"))
open(os.path.join(tmp, "model", "model.safetensors"), "w").close()


class Tts:
    def stream(self, text, **kw):
        class A:
            def __enter__(s):
                return iter([np.full(50, 0.5, np.float32)])

            def __exit__(s, *a):
                return False

        return A()


indic = cv.Indic(sys.executable, os.path.join(tmp, "model"), fake)
mouth = cv.Mouth(Tts(), {}, lambda o: None, indic, tmp)
for _ in range(2):
    assert [len(x) for x in mouth.speak({"text": "ठीक है।"}, lambda: False)] == [100]
assert [len(x) for x in mouth.speak({"text": "Okay."}, lambda: False)] == [50]
with wave.open(os.path.join(tmp, "ref-delia.wav")) as w:
    assert w.getframerate() == 24000 and w.getnframes() == 50
indic.p.stdin.close()
indic.p.wait(10)
print("COMPANIONLANG OK")
