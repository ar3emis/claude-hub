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

# The expressive voice speaks Hindi and everything of its own voices; the older one steps in for English only.
import types as _t  # noqa: E402,E401

import numpy as np  # noqa: E402

sys.modules["ptts"] = _t.ModuleType("ptts")
import companion_voice as cv  # noqa: E402
import companion_zonos as cz  # noqa: E402


class Tts:
    def stream(self, text, **kw):
        class A:
            def __enter__(s):
                return iter([np.full(50, 0.5, np.float32)])

            def __exit__(s, *a):
                return False

        return A()


class Fine:
    broken, asked = False, []

    def speak(self, text, voice, mood=None):
        self.asked.append((text, voice, mood))
        if self.broken:
            raise OSError("gone")
        yield np.zeros(300, np.float32)
        yield np.full(1000, 0.5, np.float32)


notes, fine = [], Fine()
mouth = cv.Mouth(Tts(), {}, notes.append, fine)
say = lambda **m: [len(x) for x in mouth.speak(m, lambda: False)]  # noqa: E731
breath = int(0.16 * cz.RATE)
assert say(text="ठीक है।", voice="delia") == [1000, breath] and mouth.rate == cz.RATE
assert say(text="[laugh] Okay.", voice="savannah", mood="happy") == [1000, breath] and fine.asked[-1] == ("Okay.", "savannah", "happy")
assert say(text="Okay.", voice="delia") == [50] and mouth.rate == cv.RATE and len(fine.asked) == 2
fine.broken = True
assert say(text="Okay.", voice="savannah") == [50] and "steps in" in notes[0]["note"] and mouth.rate == cv.RATE
try:
    say(text="ठीक है।", voice="savannah")
    raise SystemExit("Hindi must not go to the English voice")
except OSError:
    pass
assert [len(x) for x in cv.Mouth(Tts(), {}, None).speak({"text": "Okay.", "voice": "savannah"}, lambda: False)] == [50], "not installed: as before"
# faster speech at the finer rate: about the length it should have
st = cv.Stretch(1.25, cz.RATE)
out = np.concatenate([st(np.sin(np.arange(44100) / 30).astype(np.float32)), st(np.zeros(0, np.float32), True)])
assert abs(len(out) - 44100 / 1.25) < 2500, len(out)
assert not cz.Zonos("nowhere").start() and set(cz.MOODS) == {"happy", "excited", "playful", "curious", "surprised", "sorry", "calm"}
print("COMPANIONLANG OK")
