# Voice companion, the listening half: finds speech in the open microphone, tells whether it is the owner's voice, writes it
# down and says when a sentence is over. All in this one process: no sound leaves it, only the finished text.
# Nothing is written to disk here except the voice profile (a list of numbers, not a recording).
# stdin, one JSON per line: {"pcm": base64 16 kHz int16} {"only": bool} {"reset": 1} {"learn": wav path} {"forget": 1} {"adapt": 1} {"talk": s} {"ping": n}
# A finished-sounding sentence is handed over early as a "draft" (the answer is prepared, unheard); "on" takes it back when
# you go on; "said" comes only after a real silence. "pause": a longer stop in the middle of a thought. "part": you talk on and on.
# "echo": it was this PC's own sound, a video for example (speaker_watch.py).
# stdout: {"ready"} {"ev": "me", "sim"} {"ev": "words", "text"} (so far, while you talk) {"ev": "said", "text", "secs", "sim", "front", "ms"} {"ev": "other", "sim", "secs"} {"pong"}
#
# A room is not quiet: a video, music with singing or a call can go on for minutes. So the voice is judged on the last
# 1.6 s, not on everything since the last silence: the owner's sentence begins when that turns into the owner's voice and
# ends at a silence, or when it is somebody else's voice again. Sound that is not the owner's is dropped as it comes.
# (Until 2026-12-28 one buffer held everything up to a silence; past 28 s it was sent again 30 times a second and nothing
# was heard any more.)
import base64
import ctypes
import json
import os
import queue
import re
import sys
import threading
import time
import wave

import numpy as np

from speaker_watch import Speakers, verdict

RATE, WIN = 16000, 512
PRE = int(0.45 * RATE)  # kept from before the speech, so the first sound is not cut
LOOK = int(1.6 * RATE)  # the voice is judged on this much
STEP = int(0.4 * RATE)  # ...this often
KEEP = int(2.4 * RATE)  # kept while it is not (yet) the owner: the beginning of a sentence is in here
FULL = 25 * RATE  # a sentence this long is handed over as it is
READ = int(0.16 * RATE)  # silence after which the text is read, before it is known whether the sentence is over
DROP = int(0.6 * RATE)  # silence that ends somebody else's speech
ENDS, OPEN, PLAIN = int(1.2 * RATE), int(2.2 * RATE), int(1.5 * RATE)  # silence that ends "…done." / "…and" / anything else
# The same when the voice itself tells (turn_end.py). It is sure at the end of nearly every sentence, also when the next one
# follows: 0.24 s here cut the user off all the time (2026-12-29).
SURE, LIKELY, THINKING = int(0.8 * RATE), int(1.2 * RATE), int(2.5 * RATE)  # 1.0 / 1.5 / 3.0 felt slow (2027-01-02)
MORE = int(0.4 * RATE)  # longer still in a long story: more sentences usually follow
MAYBE = int(0.45 * RATE)  # perhaps the end: the answer is prepared after this much, so the long wait costs nothing (2027-01-02)
NOD = int(1.3 * RATE)  # a stop in the middle of a thought after which a listener would say "mhm"
LIVE = int(0.7 * RATE)  # while you talk, what was said so far is read this often
LONG = 8 * RATE  # a stop after this much: what was read stays as it is, only the rest is read again
DANGLING = re.compile(r"\b(and|or|but|so|because|then|the|a|an|to|of|in|on|for|with|from|that|which|if|when|my|your|is|are|was|like|um+|uh+|i|we|you|it's|can you)\W*$", re.I)


def needs(secs, talk=False):
    """How alike the voice has to be. Measured over two days of use: the owner 0.40-0.74 (short words from 0.31), other
    people and videos up to 0.36. The limit was 0.20-0.28 and let one in five of them through (2026-12-29)."""
    if talk and secs < 1.5:  # a short answer right after she spoke: the owner's were turned away at 0.26-0.30 (2027-01-01)
        return 0.25 if secs < 1 else 0.3
    return 0.3 if secs < 1 else 0.35 if secs < 1.5 else 0.38


def gap(x):
    """Where to cut speech that goes on: the last spot as quiet as any in the final 8 s, so between two words. The cut used
    to fall where the 25 s were full, also inside a word, and the words around it came out as nonsense (2026-12-30)."""
    n, k = int(0.02 * RATE), min(len(x), 8 * RATE) // int(0.02 * RATE)
    if k < 20:
        return len(x)
    e = np.square(x[len(x) - k * n:]).reshape(k, n).mean(1)
    e = np.convolve(e, np.ones(5) / 5, "valid")  # 0.1 s of it: a short breath
    low = np.where(e <= e.min() * 1.3 + 1e-9)[0][-1]
    return len(x) - k * n + (int(low) + 3) * n if low + 5 < k else len(x)


def silence(text, done=None, voiced=0):
    """How long to wait before the sentence counts as finished. done: 0..1 from the melody of the voice."""
    more = MORE if voiced > 6 * RATE else 0
    if re.search(r"\?\W*$", text):  # a question wants its answer, whatever the melody
        return (SURE if (done or 0) > 0.8 else LIKELY) + more
    if done is not None:
        if DANGLING.search(text):
            return THINKING if done < 0.5 else OPEN
        return SURE + more if done > 0.8 else LIKELY + more if done > 0.5 else OPEN if done > 0.12 else THINKING
    return OPEN if DANGLING.search(text) else (ENDS if re.search(r"[.?!]\W*$", text) else PLAIN) + more


class Ear:
    """Fed with sound. speech(window) -> bool, alike(samples) -> float or None (no profile), write(samples) -> text."""

    def __init__(self, speech, alike, write, out, front=lambda: "", direct=False, over=None, pc=None):
        self.speech, self.alike, self.write, self.out, self.front, self.direct, self.over = speech, alike, write, out, front, direct, over
        self.pc = pc  # speaker_watch.Speakers: what this PC is playing itself
        self.talk = 0.0  # until then the two are in a talk
        self.only, self.gen, self.rest = True, 0, np.zeros(0, np.float32)
        self.mem = np.zeros(FULL + 8 * RATE, np.float32)
        self.jobs = queue.Queue()
        self.clear()
        if not direct:
            threading.Thread(target=self.reader, daemon=True).start()

    def clear(self):
        self.len, self.on, self.mine, self.quiet, self.voiced, self.seen, self.doubt = 0, False, False, 0, 0, 0, 0
        self.last, self.good, self.bg = None, 0, False
        self.gen += 1
        self.text, self.asked, self.ms, self.melody = None, False, None, None
        self.base, self.before, self.shown, self.reading = 0, "", 0, False
        self.drafted, self.nodded, self.best = False, 0, None
        self.played, self.whole = [], None  # what the PC played during the pieces read so far; the voice of the whole sentence

    def reset(self):
        self.rest = np.zeros(0, np.float32)
        self.clear()

    def owner(self):  # a short start can sound like the owner by chance: the whole of it has to
        return self.best is None or self.best >= needs(min(self.voiced, LOOK) / RATE, self.talking())

    def score(self, x):
        s = self.last = self.alike(x) if self.only else None
        if s is not None:
            self.best = s if self.best is None else max(self.best, s)
        return s

    @property
    def buf(self):
        return self.mem[:self.len]

    def trim(self, n):  # keep the last n samples
        if self.len > n:
            self.mem[:n] = self.mem[self.len - n:self.len].copy()
            self.len = n

    # ---- reading: in a thread of its own, so listening goes on meanwhile ----
    def read(self, x):
        self.gen += 1
        self.text = None
        job = (self.gen, x.copy(), time.perf_counter())
        if self.direct:
            self.take(*job)
        else:
            self.jobs.put(job)

    def compare(self, x, text, end):
        try:
            return self.pc.check(x, text, end) if self.pc and text else None
        except Exception as e:  # noqa: BLE001 - without it the voice alone decides, as before
            self.out({"error": "comparing with the PC's sound: " + repr(e)})
            return None

    def take(self, gen, x, end=0):
        if gen is None:  # so far, while you are still talking
            if self.mine and self.quiet < READ and self.jobs.empty():
                now = self.gen
                text = self.write(x)
                if now == self.gen and self.mine and text:
                    self.out({"ev": "words", "text": self.before + text})
            self.reading = False
            return
        if gen != self.gen:
            return
        t = time.perf_counter()
        try:
            text = self.write(x)
        except Exception as e:  # noqa: BLE001
            self.out({"error": repr(e)})
            text = ""
        ms = round((time.perf_counter() - t) * 1000)
        pc = self.compare(x, text, end) if gen == self.gen else None
        if gen == self.gen:
            self.ms = ms
            self.text = (gen, text, pc)

    def reader(self):
        while True:
            job = self.jobs.get()
            try:
                self.take(*job)
            except Exception as e:  # noqa: BLE001 - the reader must go on
                self.reading = False
                self.out({"error": repr(e)})

    # ---- listening ----
    def feed(self, x):
        x = np.concatenate([self.rest, x])
        k = len(x) // WIN * WIN
        for i in range(0, k, WIN):
            self.step(x[i:i + WIN])
        self.rest = x[k:]

    def step(self, w):
        speech = self.speech(w)
        self.mem[self.len:self.len + WIN] = w
        self.len += WIN
        if not self.on:
            self.trim(PRE)
            if speech:
                self.on = True
            return
        if speech:
            if self.drafted:
                self.drafted = False
                self.out({"ev": "on"})
            if self.quiet >= READ:  # going on after a short stop: read again later
                if self.text is not None and self.text[1] and self.len - self.base >= LONG:
                    self.played.append(self.text[2])
                    self.before, self.base = self.before + self.text[1] + " ", self.len - int(0.1 * RATE)
                self.gen += 1
                self.text = None
            self.quiet = 0
            self.voiced += WIN
            if self.mine and self.owner() and self.voiced - self.shown >= LIVE and not self.reading and not self.direct:
                self.shown, self.reading = self.voiced, True
                self.jobs.put((None, self.mem[max(self.base, self.len - LONG):self.len].copy()))
            if self.voiced - self.seen >= STEP:
                self.seen = self.voiced
                self.judge()
        else:
            self.quiet += WIN
            if self.quiet - WIN < READ <= self.quiet:
                self.last_word()
        if not self.mine:
            if self.bg:
                self.trim(KEEP)
            elif self.len > 12 * RATE:
                self.bg = True
            if self.quiet > DROP:
                self.drop()
            return
        if self.len >= FULL:
            return self.finish(max(self.base + RATE, gap(self.buf)), True)
        if self.quiet >= READ and self.text is None and not self.asked and not self.before and not self.owner():
            return self.drop()  # not written down, not sent
        if self.quiet >= READ and self.text is None and not self.asked:
            self.asked = True
            self.melody = self.over(self.buf) if self.over else None
            self.read(self.buf[self.base:])
        if self.quiet < READ:
            self.asked = False
        elif self.text is not None:
            text, wait = self.text[1], silence(self.text[1], self.melody, self.voiced)
            if self.quiet >= wait:
                self.done(self.before + text)
            elif not self.drafted and text and not self.foreign() and (wait <= LIKELY + MORE and ((self.melody or 0) > 0.5 or text.rstrip().endswith("?"))
                                                                               or wait <= OPEN and self.quiet >= MAYBE and (self.melody or 0) > 0.12 and not DANGLING.search(text)):
                self.drafted = True
                self.out(dict(self.about(self.before + text), ev="draft"))
            elif wait >= OPEN and self.quiet >= NOD and self.voiced - self.nodded >= 3 * RATE:
                self.nodded = self.voiced
                self.out({"ev": "pause"})
        elif self.quiet >= 8 * RATE:  # no text after so long: it is lost, but listening goes on
            self.drop()

    def judge(self):
        """Every 0.4 s of speech: is this the owner?"""
        secs = min(self.voiced, LOOK) / RATE
        s = self.score(self.buf[-LOOK:])
        ok = s is None or s >= needs(secs, self.talking())
        if ok and not self.mine and self.pc and self.pc.early(self.buf[-LOOK:], time.perf_counter()):
            ok, self.best = False, None  # it sounds like the owner, but it is what the PC is playing
        if ok and not self.mine:
            if self.bg:
                self.trim(LOOK + PRE)
                self.voiced = self.seen = min(self.voiced, LOOK)
            self.mine, self.asked = True, False
            self.out({"ev": "me", "sim": s})
        if not self.mine:
            if self.voiced >= 1.2 * RATE:
                self.bg = True  # somebody else is talking: only the last moments are kept from here on
            return
        # A sound mix pulls the number down, so somebody else means clearly not the owner, twice in a row.
        if s is None or s >= 0.16:
            self.doubt, self.good = 0, self.len
        else:
            self.doubt += 1
            if self.doubt >= 2:
                self.finish(min(self.good + STEP, self.len), False)  # the last word may reach into the first doubtful piece

    def talking(self):
        return time.perf_counter() < self.talk

    def last_word(self):
        """A short stop in speech too short to have been judged ("yes", "stop"), or whose end was not."""
        if self.mine:
            return
        s = self.score(self.buf[-(LOOK + PRE):])
        if s is None or s >= needs(self.voiced / RATE, self.talking()):
            self.mine, self.asked = True, False
            self.out({"ev": "me", "sim": s})

    def finish(self, end, full):
        """The sentence is cut here although sound goes on: read what there is of it now."""
        if not full and not self.owner():
            self.out({"ev": "other", "secs": round(self.voiced / RATE, 2), "sim": self.last})
            self.clear()
            self.on = self.bg = True
            return
        x, sim, secs, before = self.mem[min(self.base, end):end].copy(), self.last, self.voiced / RATE, self.before
        played, at = self.played, time.perf_counter() - (self.len - end) / RATE
        tail = self.mem[end:self.len].copy() if full else None
        self.clear()
        self.on, self.bg = True, not full
        if full:  # what came after the cut belongs to the next piece
            self.mine, self.asked = True, False
            self.mem[:len(tail)] = tail
            self.len = self.voiced = self.seen = len(tail)
        job = (x, sim, secs, before, full, played, at)
        if self.direct:
            self.cut(*job)
        else:
            threading.Thread(target=self.cut, args=job, daemon=True).start()

    def cut(self, x, sim, secs, before="", full=False, played=(), at=0):
        try:
            text = self.write(x)
            pc = verdict([*played, self.compare(x, text, at)])
            text = before + text
        except Exception as e:  # noqa: BLE001
            return self.out({"error": repr(e)})
        if pc and pc["echo"]:
            return self.out({"ev": "echo", "part": full, "secs": round(secs, 2), "sim": sim, "share": pc["share"], "loud": pc["loud"]})
        self.out({"ev": "part" if full else "said", "text": text, "pc": pc and pc["text"], "secs": round(secs, 2), "sim": sim, "front": self.front(), "cut": True})

    def heard_pc(self):
        return verdict([*self.played, self.text[2] if self.text else None])

    def foreign(self):
        """Read and finished: was it the PC's own sound, or on the whole not the owner's voice? The reason, or None.
        (One moment that sounded like the owner used to be enough for a sentence of ten seconds.)"""
        pc = self.heard_pc()
        if pc and pc["echo"]:
            return {"ev": "echo", "share": pc["share"], "loud": pc["loud"]}
        if self.only and self.voiced >= 2 * RATE:
            if self.whole is None or self.whole[0] != self.gen:
                self.whole = (self.gen, self.alike(self.buf[-10 * RATE:]))
            s = self.whole[1]
            if s is not None and s < (0.38 if self.voiced >= 4 * RATE else 0.3):  # the owner: 0.37 or more over 2 s, 0.59 over 4 s, 0.8 over 10 s
                return {"ev": "other", "sim": s}
        return None

    def done(self, text):
        no = self.foreign()
        self.out(dict(no, secs=round(self.voiced / RATE, 2), sim=no.get("sim", self.last)) if no else self.about(text))
        self.fresh()

    def about(self, text):
        pc = self.heard_pc()
        return {"ev": "said", "text": text, "pc": pc and pc["text"], "like": self.whole and self.whole[1], "secs": round(self.voiced / RATE, 2), "sim": self.last, "front": self.front(), "ms": self.ms, "wait": round(self.quiet / 16), "over": None if self.melody is None else round(self.melody, 2)}

    def drop(self):
        self.out({"ev": "other", "secs": round(self.voiced / RATE, 2), "sim": self.last})
        self.fresh()

    def fresh(self):
        self.trim(PRE)
        n = self.len
        self.clear()
        self.len = n


def front():  # the title of the window in front: what "this" usually refers to
    try:
        u = ctypes.windll.user32
        h = u.GetForegroundWindow()
        b = ctypes.create_unicode_buffer(300)
        u.GetWindowTextW(h, b, 300)
        return b.value
    except (AttributeError, OSError):
        return ""


def main():
    import sherpa_onnx as so
    from companion_common import pin, say
    os.environ["HUB_WORDS_FILE"] = "names-companion.txt"
    import parakeet_worker as pk
    from turn_end import TurnEnd
    folder, profile = os.environ["HUB_COMPANION_DIR"], os.environ["HUB_COMPANION_PROFILE"]
    vad = so.VoiceActivityDetector(
        so.VadModelConfig(silero_vad=so.SileroVadModelConfig(model=os.path.join(folder, "silero_vad.onnx"), threshold=0.5, min_silence_duration=0.1, min_speech_duration=0.1, window_size=WIN, max_speech_duration=60), sample_rate=RATE, num_threads=1),
        buffer_size_in_seconds=90)
    spk = so.SpeakerEmbeddingExtractor(so.SpeakerEmbeddingExtractorConfig(model=os.path.join(folder, "speaker.onnx"), num_threads=2))
    who = {"v": None, "n": 0, "heard": None}
    reading = threading.Lock()

    def embed(x):
        s = spk.create_stream()
        s.accept_waveform(RATE, x)
        s.input_finished()
        v = np.array(spk.compute(s), dtype=np.float64)
        return v / (np.linalg.norm(v) or 1)

    def alike(x):
        if who["v"] is None or len(x) < 0.3 * RATE:
            return None
        e = embed(x)
        s = round(float(who["v"] @ e) / (np.linalg.norm(who["v"]) or 1), 3)
        if len(x) >= LOOK:
            who["heard"] = (s, e)
        return s

    def keep():
        with open(profile + ".tmp", "w", encoding="utf-8") as f:
            json.dump({"v": who["v"].tolist(), "n": who["n"]}, f)
        os.replace(profile + ".tmp", profile)

    def adapt():  # an order that was clearly the owner's: the profile learns how they sound from where they sit now
        s, e = who["heard"] or (0, None)
        who["heard"] = None
        if who["v"] is not None and s >= 0.42:
            v = who["v"] / (np.linalg.norm(who["v"]) or 1)
            who["v"] = v * 0.96 + e * 0.04
            keep()

    def speech(w):
        vad.accept_waveform(w)
        r = vad.is_speech_detected()
        while not vad.empty():
            vad.pop()
        return r

    import companion_lang

    def english(x):
        return pk.tidy(pk.read(x))

    try:
        heard = companion_lang.load(os.environ.get("HUB_SPEECH_DIR", ""), english)
    except Exception as e:  # noqa: BLE001 - English still works
        say({"error": "Hindi and Bengali are off: " + repr(e)})
        heard = english

    def write(x):
        with reading:
            return heard(x)

    def learn(path):  # from a dictation: the owner pressed the mic button and spoke
        with wave.open(path, "rb") as w:
            x = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
        parts = [x[i:i + 4 * RATE] for i in range(0, len(x) - 2 * RATE, 4 * RATE)][:20]
        parts = [p for p in parts if float(np.sqrt(np.mean(p * p))) > 0.008]
        if not parts:
            return False
        m = np.mean([embed(p) for p in parts], axis=0)
        m /= np.linalg.norm(m) or 1
        me, count = who["v"], who["n"]
        if me is not None and count >= 3 and float(me @ m) / (np.linalg.norm(me) or 1) < 0.35:
            return False  # somebody else dictated
        n = min(count, 60)
        who["v"] = m if me is None else (me * n + m * len(parts)) / (n + len(parts))
        who["n"] = n + len(parts)
        keep()
        return True

    try:
        with open(profile, encoding="utf-8") as f:
            j = json.load(f)
        who.update(v=np.array(j["v"]), n=int(j["n"]))
    except (OSError, ValueError, KeyError):
        pass
    over = os.path.join(folder, "smart-turn.onnx")
    over = TurnEnd(over) if os.path.exists(over) else None
    if over:
        over(np.zeros(RATE, np.float32))
    def pc_words(x):  # the PC's own sound: compared as before, and it must not change what language the user is taken for
        with reading:
            return english(x)

    pc = Speakers(pc_words) if os.name == "nt" else None
    ear = Ear(speech, alike, write, say, front, over=over, pc=pc)
    embed(np.zeros(2 * RATE, np.float32))
    write(np.zeros(3 * RATE, np.float32))
    try:  # another program has the microphone: the user is talking to that one
        import mic_watch
        threading.Thread(target=mic_watch.watch, args=(lambda who: say({"ev": "mic", "who": who}), os.environ.get("HUB_COMPANION_EXE", "")), daemon=True).start()
    except Exception as e:  # noqa: BLE001
        say({"error": "cannot see who uses the microphone: " + repr(e)})
    if pc:
        def hear_pc():
            import speaker_watch
            while True:
                try:
                    speaker_watch.watch(pc, say)
                except Exception as e:  # noqa: BLE001
                    say({"error": "cannot hear what the PC plays: " + repr(e)[:160]})
                    pc.tapes.clear()
                    time.sleep(30)
        threading.Thread(target=hear_pc, daemon=True).start()
    pinned = pin()
    say({"ready": True, "learned": who["n"], "pinned": pinned})
    for line in sys.stdin:
        try:
            m = json.loads(line)
            if "pcm" in m:
                ear.feed(np.frombuffer(base64.b64decode(m["pcm"]), np.int16).astype(np.float32) / 32768)
            elif "ping" in m:
                say({"pong": m["ping"]})
            elif "only" in m:
                ear.only = bool(m["only"])
            elif "talk" in m:
                ear.talk = time.perf_counter() + float(m["talk"])
            elif "reset" in m:
                ear.reset()
                vad.reset()
            elif "learn" in m:
                say({"ev": "learned", "ok": learn(m["learn"]), "learned": who["n"]})
            elif "sound" in m:  # she spoke for so many seconds: did it come out of a loudspeaker?
                say(dict(pc.level(m["sound"]) if pc else {"level": None}, ev="sound"))
            elif "adapt" in m:
                adapt()
            elif "forget" in m:
                who.update(v=None, n=0)
                if os.path.exists(profile):
                    os.remove(profile)
                say({"ev": "learned", "ok": True, "learned": 0})
        except Exception as e:  # noqa: BLE001 - one bad block must not end the listening
            say({"error": repr(e)})


if __name__ == "__main__":
    main()
