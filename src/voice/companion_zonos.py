# Voice companion: the expressive voice. ZONOS3-Mini (Apache 2.0, 100M active parameters) speaks English, Hindi and Bengali
# with a mood for each sentence. Zyphra's own server (zonos3-server, C++) runs it on the processor: the first sound after
# about 0.4 s, four times as fast as it is spoken, 1.4 GB of memory, nothing on the graphics card (measured 2027-01-02).
# It listens on this PC only, behind a key made at every start, and ends together with this program.
import ctypes
import glob
import http.client
import json
import os
import secrets
import socket
import subprocess
import threading
import time

import numpy as np

from companion_common import pin

RATE = 44100
WHO = {"savannah": "Savannah", "imogen": "Imogen", "ananya": "Ananya"}
NATIVE = "ananya"  # Hindi and Bengali: the English voices swallow words there, this one is understood word for word
FRAMES = 75  # 5 s of the sample are enough and start sooner; the whole of it sounded no better
# How a sentence is felt. Stronger doses distort the voice.
MOODS = {
    "happy": {"mood.valence": 2, "mood.arousal": 1},
    "excited": {"mood.valence": 2.5, "mood.arousal": 1.5},
    "playful": {"mood.valence": 2, "delivery.conversational": 2},
    "curious": {"emotions.interested": 3, "delivery.conversational": 1.5},
    "surprised": {"emotions.surprised": 1, "mood.arousal": 0.6},
    "sorry": {"emotions.sad": 2.5},
    "calm": {"emotions.serene": 3},
}


def tie(p):
    """Windows ends the server when this program ends, in whatever way."""
    if os.name != "nt":
        return None
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype = ctypes.c_void_p
    job = ctypes.c_void_p(k.CreateJobObjectW(None, None))
    info = (ctypes.c_byte * 144)()  # JOBOBJECT_EXTENDED_LIMIT_INFORMATION; LimitFlags is at byte 16
    ctypes.c_uint32.from_buffer(info, 16).value = 0x2000  # KILL_ON_JOB_CLOSE
    k.SetInformationJobObject(job, 9, info, 144)
    k.AssignProcessToJobObject(job, ctypes.c_void_p(int(p._handle)))
    return job


class Zonos:
    def __init__(self, folder):
        self.dir, self.exe = folder, os.path.join(folder, "zonos3-server.exe" if os.name == "nt" else "zonos3-server")
        self.p, self.ready, self.lock, self.codes, self.fails = None, False, threading.Lock(), {}, 0

    def there(self):
        return all(os.path.exists(f) for f in (self.exe, *(os.path.join(self.dir, n) for n in ("backbone-ptq.gguf", "zac-keep2.gguf", "steer.gguf"))))

    def command(self):
        heads = [(c, os.path.join(self.dir, "heads", n)) for c, n in (("en_us", "zonos3_mini_heads.json"), ("hi", "zonos3_mini_heads_hi.json"), ("bn", "zonos3_mini_heads_bn.json"))]
        return [self.exe, os.path.join(self.dir, "backbone-ptq.gguf"), "--zac", os.path.join(self.dir, "zac-keep2.gguf"), "--cpu", "--batch", "1", "--max", "500", "--zac-threads", "1",
                "--host", "127.0.0.1", "--port", str(self.port)] + [x for c, f in heads if os.path.exists(f) for x in ("--laci-heads", c + "=" + f)]

    def start(self, wait=30):
        """True when it can speak."""
        with self.lock:
            if self.ready and self.p.poll() is None:
                return True
            if self.fails >= 3 or not self.there():
                return False
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                self.port = s.getsockname()[1]
            self.key, self.ready = secrets.token_hex(16), False
            flags = 0x08000000 | 0x8000 if os.name == "nt" else 0  # no window, above normal: speech must not stutter on a busy PC
            self.p = subprocess.Popen(self.command(), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=dict(os.environ, ZONOS3_ACCESS_TOKEN=self.key), creationflags=flags)
            self.job, t = tie(self.p), time.time()
            while time.time() - t < wait and self.p.poll() is None:
                try:
                    c = self.ask("GET", "/v2/capabilities", None, 5)
                    c.getresponse().read()
                    c.close()
                    for _ in self.take("Ready when you are.", "savannah", None):
                        pass
                    pin(int(self.p._handle) if os.name == "nt" else None)
                    self.ready, self.fails = True, 0
                    return True
                except (OSError, http.client.HTTPException, RuntimeError):
                    time.sleep(0.2)
            self.fails += 1
            self.stop()
            return False

    def stop(self):
        self.ready = False
        if self.p and self.p.poll() is None:
            self.p.kill()

    def ask(self, how, path, body, wait):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=wait)
        c.request(how, path, body and json.dumps(body), {"content-type": "application/json", "authorization": "Bearer " + self.key})
        return c

    def sample(self, voice):
        if voice not in self.codes:
            self.codes[voice] = np.load(glob.glob(os.path.join(self.dir, "voices", WHO[voice] + "*.codes.npy"))[0])[:FRAMES].astype(int).tolist()
        return self.codes[voice]

    def speak(self, text, voice, mood=None):
        """Pieces of sound (float32, 44.1 kHz). Closing the generator stops the work."""
        if not self.start():
            raise RuntimeError("the expressive voice did not start")
        yield from self.take(text, voice, mood)

    def take(self, text, voice, mood):
        lang = "bn" if any("\u0980" <= c <= "\u09ff" for c in text) else "hi" if any("\u0900" <= c <= "\u097f" for c in text) else "en_us"
        body = {"text": text, "language": lang, "stream": True, "speaker_mode": "reference", "speaker_reference_codes": self.sample(voice if lang == "en_us" and voice in WHO else NATIVE if lang != "en_us" else "savannah")}
        if lang == "en_us" and mood in MOODS:
            body["controls"] = MOODS[mood]
        c = self.ask("POST", "/v2/generate", body, 12)
        try:
            r, rest = c.getresponse(), b""
            if r.status != 200:
                raise RuntimeError("voice server: %d %s" % (r.status, r.read(200)))
            while True:
                d = r.read1(1 << 16)
                if not d:
                    return
                d = rest + d
                n = len(d) // 4 * 4
                rest = d[n:]
                if n:
                    yield np.frombuffer(d[:n], np.float32)
        finally:
            c.close()
