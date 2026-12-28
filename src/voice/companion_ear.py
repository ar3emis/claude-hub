# Voice companion, the listening half: finds speech in the open microphone and tells whether it is the owner's voice.
# Nothing is written to disk here except the voice profile (a list of numbers, not a recording).
# stdin, one JSON per line: {"pcm": base64 16 kHz int16} {"take": n} {"reset": 1} {"learn": wav path} {"forget": 1}
# stdout: {"ready"} {"ev": "start"} {"ev": "voice", "sim", "secs"} {"ev": "pause", "n", "pcm", "secs", "sim", "front", "full"} {"ev": "more"}
import base64
import ctypes
import json
import os
import sys
import wave

import numpy as np
import sherpa_onnx as so

DIR = os.environ["HUB_COMPANION_DIR"]
PROFILE = os.environ["HUB_COMPANION_PROFILE"]
RATE, WIN = 16000, 512
PRE = int(0.45 * RATE)  # kept from before the speech, so the first sound is not cut
PAUSE = int(0.28 * RATE)  # this much silence: hand over what was said so far; the Hub decides whether it is finished
FULL = 28 * RATE


def say(o):
    sys.stdout.write(json.dumps(o) + "\n")
    sys.stdout.flush()


vad = so.VoiceActivityDetector(
    so.VadModelConfig(silero_vad=so.SileroVadModelConfig(model=os.path.join(DIR, "silero_vad.onnx"), threshold=0.5, min_silence_duration=0.1, min_speech_duration=0.1, window_size=WIN, max_speech_duration=60), sample_rate=RATE, num_threads=1),
    buffer_size_in_seconds=90)
spk = so.SpeakerEmbeddingExtractor(so.SpeakerEmbeddingExtractorConfig(model=os.path.join(DIR, "speaker.onnx"), num_threads=2))


def embed(x):
    s = spk.create_stream()
    s.accept_waveform(RATE, x)
    s.input_finished()
    v = np.array(spk.compute(s), dtype=np.float64)
    return v / (np.linalg.norm(v) or 1)


def load():
    try:
        with open(PROFILE, encoding="utf-8") as f:
            j = json.load(f)
        return np.array(j["v"]), int(j["n"])
    except (OSError, ValueError, KeyError):
        return None, 0


me, count = load()


def sim(x):
    if me is None or len(x) < 0.3 * RATE:
        return None
    return round(float(me @ embed(x)) / (np.linalg.norm(me) or 1), 3)


def learn(path):  # from a dictation: the owner pressed the mic button and spoke
    global me, count
    with wave.open(path, "rb") as w:
        x = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
    parts = [x[i:i + 4 * RATE] for i in range(0, len(x) - 2 * RATE, 4 * RATE)][:20]
    parts = [p for p in parts if float(np.sqrt(np.mean(p * p))) > 0.008]
    if not parts:
        return False
    m = np.mean([embed(p) for p in parts], axis=0)
    m /= np.linalg.norm(m) or 1
    if me is not None and count >= 3 and float(me @ m) / (np.linalg.norm(me) or 1) < 0.35:
        return False  # somebody else dictated
    n = min(count, 60)
    me = m if me is None else (me * n + m * len(parts)) / (n + len(parts))
    count = n + len(parts)
    with open(PROFILE + ".tmp", "w", encoding="utf-8") as f:
        json.dump({"v": me.tolist(), "n": count}, f)
    os.replace(PROFILE + ".tmp", PROFILE)
    return True


def front():  # the title of the window in front: what "this" usually refers to
    try:
        u = ctypes.windll.user32
        h = u.GetForegroundWindow()
        b = ctypes.create_unicode_buffer(300)
        u.GetWindowTextW(h, b, 300)
        return b.value
    except (AttributeError, OSError):
        return ""


class Ear:
    def __init__(self):
        self.reset()
        self.n = 0

    def reset(self):
        self.pre = np.zeros(0, np.float32)
        self.buf = np.zeros(0, np.float32)
        self.rest = np.zeros(0, np.float32)
        self.on = False
        self.quiet = 0
        self.paused = 0
        self.voiced = 0
        self.checked = 0
        self.sent = {}
        vad.reset()

    def feed(self, x):
        x = np.concatenate([self.rest, x])
        k = len(x) // WIN * WIN
        for i in range(0, k, WIN):
            self.step(x[i:i + WIN])
        self.rest = x[k:]

    def step(self, w):
        vad.accept_waveform(w)
        speech = vad.is_speech_detected()
        while not vad.empty():
            vad.pop()
        if not self.on:
            self.pre = np.concatenate([self.pre, w])[-PRE:]
            if speech:
                self.on, self.buf, self.quiet, self.paused, self.voiced, self.checked = True, self.pre.copy(), 0, 0, 0, 0
                say({"ev": "start"})
            return
        self.buf = np.concatenate([self.buf, w])
        if speech:
            if self.paused:
                say({"ev": "more"})
            self.quiet, self.paused = 0, 0
            self.voiced += WIN
            if self.voiced >= 0.45 * RATE and self.voiced - self.checked >= 0.45 * RATE and self.checked < 2 * RATE:
                self.checked = self.voiced
                say({"ev": "voice", "sim": sim(self.buf), "secs": round(self.voiced / RATE, 2)})
        else:
            self.quiet += WIN
        full = len(self.buf) >= FULL
        if not self.paused and (self.quiet >= PAUSE or full):
            self.n += 1
            self.paused = self.n
            self.sent = {self.n: len(self.buf)}
            pcm = (np.clip(self.buf, -1, 1) * 32767).astype(np.int16).tobytes()
            say({"ev": "pause", "n": self.n, "pcm": base64.b64encode(pcm).decode(), "secs": round(self.voiced / RATE, 2), "sim": sim(self.buf), "front": front(), "full": full})

    def take(self, n):  # the Hub used pause n: what came after it starts the next sentence
        if n not in self.sent:
            return
        cut = self.sent.pop(n)
        self.buf = self.buf[cut:]
        self.voiced = self.checked = 0
        if self.paused == n:
            self.on, self.paused, self.quiet = False, 0, 0
            self.pre = self.buf[-PRE:]


ear = Ear()
sim(np.zeros(RATE, np.float32))
embed(np.zeros(RATE, np.float32))
say({"ready": True, "learned": count})
for line in sys.stdin:
    try:
        m = json.loads(line)
        if "pcm" in m:
            ear.feed(np.frombuffer(base64.b64decode(m["pcm"]), np.int16).astype(np.float32) / 32768)
        elif "take" in m:
            ear.take(m["take"])
        elif "reset" in m:
            ear.reset()
        elif "learn" in m:
            ok = learn(m["learn"])
            say({"ev": "learned", "ok": ok, "learned": count})
        elif "forget" in m:
            me, count = None, 0
            if os.path.exists(PROFILE):
                os.remove(PROFILE)
            say({"ev": "learned", "ok": True, "learned": 0})
    except Exception as e:  # noqa: BLE001 - one bad block must not end the listening
        say({"error": repr(e)})
