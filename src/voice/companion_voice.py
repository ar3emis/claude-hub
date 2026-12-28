# Voice companion, the speaking half: Phonon 31M (Apache 2.0) on the processor. It speaks while it is still working the
# sentence out: the first sound comes after about 30 ms, also while the PC is busy (Kokoro before it: 200 to 900 ms, and flat).
# A laugh, chuckle or sigh written as [laugh] is played from recordings made in the same voice (voice/reactions).
# stdin, one JSON per line: {"id", "text", "voice", "speed"} {"hush": 1} {"ping": n}
# stdout: {"id", "rate", "pcm": base64 int16} for each piece, then {"id", "end": 1}
import base64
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

RATE = 24000
TAG = re.compile(r"\[(laugh|chuckle|sigh)\]", re.I)
HERE = os.path.dirname(os.path.abspath(__file__))


class Stretch:
    """Faster or slower at the same pitch (WSOLA), piece by piece."""

    def __init__(self, speed):
        self.v, self.n, self.h, self.look = speed, 720, 360, 240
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
    def __init__(self, tts, clips, out):
        self.tts, self.clips, self.out, self.jobs, self.gen = tts, clips, out, queue.Queue(), 0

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
                        self.out({"id": m["id"], "rate": RATE, "pcm": base64.b64encode((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()).decode()})
                if gen == self.gen:
                    self.out({"id": m["id"], "end": 1})
            except Exception as e:  # noqa: BLE001
                self.out({"id": m.get("id"), "error": repr(e)})

    def speak(self, m, stop):
        voice = m.get("voice") or "delia"
        for i, part in enumerate(TAG.split(m["text"])):
            if stop():
                return
            if i % 2:
                mine, kind = self.clips.get(voice, {}), part.lower()
                takes = mine.get(kind) or mine.get({"laugh": "chuckle", "chuckle": "laugh"}.get(kind))
                if takes:
                    yield np.concatenate([random.choice(takes), np.zeros(int(0.08 * RATE), np.float32)])
            elif re.search(r"\w", part):
                st, first = Stretch(float(m.get("speed") or 1)), True
                with self.tts.stream(part.strip(), voice=voice, temperature=1.0, seed=random.randrange(1 << 30)) as audio:
                    for x in audio:
                        if stop():
                            return
                        x = np.asarray(x, np.float32)
                        if first:  # silence before the first sound only costs time
                            loud = np.where(np.abs(x) > 0.004)[0]
                            if not len(loud):
                                continue
                            x, first = x[max(0, loud[0] - 120):], False
                        yield st(x)
                if st.v != 1:
                    yield st(np.zeros(0, np.float32), True)


def main():
    folder = os.path.join(os.environ["HUB_COMPANION_DIR"], "phonon")
    ptts.set_num_threads(int(os.environ.get("HUB_COMPANION_THREADS") or 4))
    tts, names = ptts.TTS(folder, lang="en", quant="q8"), []
    for f in sorted(os.listdir(os.path.join(folder, "voices"))):
        names.append(f.split(".")[0])
        tts.add_voice(names[-1], os.path.join(folder, "voices", f))
    mouth = Mouth(tts, reactions(os.path.join(HERE, "reactions")), say)
    for x in mouth.speak({"text": "Ready."}, lambda: False):
        pass
    say({"ready": True, "voices": names, "pinned": pin()})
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
