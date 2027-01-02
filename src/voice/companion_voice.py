# Voice companion, the speaking half. The expressive voices (companion_zonos.py) speak English, Hindi and Bengali with a mood
# for each sentence. Phonon 31M (Apache 2.0) speaks the older voices, and steps in when the other one cannot.
# Both work on the processor and are heard while they are still working the sentence out.
# A laugh, chuckle or sigh written as [laugh] is played from recordings made in the same voice (voice/reactions).
# stdin, one JSON per line: {"id", "text", "voice", "speed", "mood"} {"hush": 1} {"ping": n}
# stdout: {"id", "rate", "pcm": base64 int16} for each piece, then {"id", "end": 1}
import base64
import http.client
import json
import os
import queue
import random
import re
import sys
import threading
import wave

import numpy as np
import ptts

from companion_common import pin, say
from companion_zonos import RATE as FINE, WHO, Zonos

RATE = 24000
TAG = re.compile(r"\[(laugh|chuckle|sigh)\]", re.I)
HERE = os.path.dirname(os.path.abspath(__file__))
INDIC = re.compile(r"[\u0904-\u0939\u0958-\u0963\u0980-\u09FF]")  # Devanagari and Bengali letters


class Stretch:
    """Faster or slower at the same pitch (WSOLA), piece by piece."""

    def __init__(self, speed, rate=RATE):
        h = 360 * rate // RATE
        self.v, self.n, self.h, self.look = speed, 2 * h, h, h * 2 // 3
        self.win = np.hanning(self.n + 1)[:-1].astype(np.float32)
        self.x, self.at, self.tail = np.zeros(0, np.float32), 0.0, None

    def __call__(self, x, last=False):
        if self.v == 1:
            return x
        self.x, out = np.concatenate([self.x, x, np.zeros(self.n + self.look if last else 0, np.float32)]), []
        while int(self.at) + self.n + self.h + self.look <= len(self.x):
            a = int(self.at)
            if self.tail is not None:  # the spot nearby that goes on most like the last piece
                lo = max(0, a - self.look)
                c = np.correlate(self.x[lo:a + self.look + self.h], self.want, "valid")
                a = lo + int(np.argmax(c))
            f = self.x[a:a + self.n] * self.win
            out.append(f[:self.h] + (self.tail if self.tail is not None else 0))
            self.tail, self.want = f[self.h:], self.x[a + self.h:a + self.n]
            self.at += self.h * self.v
        cut = max(0, int(self.at) - self.look)
        self.x, self.at = self.x[cut:], self.at - cut
        return np.concatenate(out) if out else np.zeros(0, np.float32)


def reactions(folder):  # {"delia": {"laugh": [samples, ...]}}
    r = {}
    for f in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
        m = re.match(r"(\w+?)_(\w+?)_\d+\.wav$", f)
        if m:
            with wave.open(os.path.join(folder, f), "rb") as w:
                r.setdefault(m[1], {}).setdefault(m[2], []).append(np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768)
    return r


class Mouth:
    def __init__(self, tts, clips, out, zonos=None):
        self.tts, self.clips, self.out, self.jobs, self.gen = tts, clips, out, queue.Queue(), 0
        self.zonos, self.rate = zonos, RATE

    def hush(self):
        self.gen += 1

    def add(self, m):
        self.jobs.put((self.gen, m))

    def run(self):
        while True:
            gen, m = self.jobs.get()
            if gen != self.gen:
                continue
            try:
                for x in self.speak(m, lambda: gen != self.gen):
                    if len(x):
                        self.out({"id": m["id"], "rate": self.rate, "pcm": base64.b64encode((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()).decode()})
                if gen == self.gen:
                    self.out({"id": m["id"], "end": 1})
            except Exception as e:  # noqa: BLE001
                self.out({"id": m.get("id"), "error": repr(e)})

    def speak(self, m, stop):
        voice, speed, indic = m.get("voice") or "delia", float(m.get("speed") or 1), INDIC.search(m["text"])
        if self.zonos and (voice in WHO or indic):
            some = False
            try:
                for x in self.fine(TAG.sub(" ", m["text"]).strip(), voice, m.get("mood"), speed, stop):
                    self.rate, some = FINE, True
                    yield x
                return
            except (OSError, RuntimeError, LookupError, http.client.HTTPException) as e:
                if some or indic:  # half a sentence is not begun again in another voice; Phonon knows English only
                    raise
                self.out({"note": "the older voice steps in: " + repr(e)[:200]})
        elif indic:
            raise RuntimeError('Hindi and Bengali speech is not installed: run "node scripts/hub.js voice"')
        self.rate = RATE
        yield from self.plain(m["text"], "delia" if voice in WHO else voice, speed, stop)

    def fine(self, text, voice, mood, speed, stop):
        st, sound = Stretch(speed, FINE), self.zonos.speak(text, voice, mood)
        try:
            for x in begun(sound):
                if stop():
                    return
                yield st(x)
        finally:
            sound.close()
        if speed != 1:
            yield st(np.zeros(0, np.float32), True)
        yield np.zeros(int(0.16 * FINE), np.float32)  # a breath before the next sentence

    def plain(self, text, voice, speed, stop):
        for i, part in enumerate(TAG.split(text)):
            if stop():
                return
            if i % 2:
                mine, kind = self.clips.get(voice, {}), part.lower()
                takes = mine.get(kind) or mine.get({"laugh": "chuckle", "chuckle": "laugh"}.get(kind))
                if takes:
                    yield np.concatenate([random.choice(takes), np.zeros(int(0.08 * RATE), np.float32)])
            elif re.search(r"\w", part):
                st = Stretch(speed)
                with self.tts.stream(part.strip(), voice=voice, temperature=1.0, seed=random.randrange(1 << 30)) as audio:
                    for x in begun(audio):
                        if stop():
                            return
                        yield st(x)
                if speed != 1:
                    yield st(np.zeros(0, np.float32), True)


def begun(audio):
    """Without the silence before the first sound: it only costs time."""
    first = True
    for x in audio:
        x = np.asarray(x, np.float32)
        if first:
            loud = np.where(np.abs(x) > 0.004)[0]
            if not len(loud):
                continue
            x, first = x[max(0, loud[0] - 120):], False
        yield x


def main():
    folder = os.path.join(os.environ["HUB_COMPANION_DIR"], "phonon")
    ptts.set_num_threads(int(os.environ.get("HUB_COMPANION_THREADS") or 4))
    tts, names = ptts.TTS(folder, lang="en", quant="q8"), []
    for f in sorted(os.listdir(os.path.join(folder, "voices"))):
        names.append(f.split(".")[0])
        tts.add_voice(names[-1], os.path.join(folder, "voices", f))
    root = os.environ.get("HUB_SPEECH_DIR") or ""
    zonos = Zonos(os.path.join(root, "zonos3"))
    zonos = zonos if root and zonos.there() else None
    mouth = Mouth(tts, reactions(os.path.join(HERE, "reactions")), say, zonos)
    for x in mouth.speak({"text": "Ready.", "voice": "savannah"}, lambda: False):
        pass
    if zonos:  # the one that steps in is warm too
        for x in mouth.plain("Ready.", "delia", 1, lambda: False):
            pass
    say({"ready": True, "voices": names + (list(WHO) if zonos else []), "pinned": pin()})
    threading.Thread(target=mouth.run, daemon=True).start()
    for line in sys.stdin:
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if "ping" in m:
            say({"pong": m["ping"]})
        elif "hush" in m:
            mouth.hush()
        elif m.get("text"):
            mouth.add(m)


if __name__ == "__main__":
    main()
