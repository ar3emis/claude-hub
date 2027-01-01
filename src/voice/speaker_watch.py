# What this PC itself is playing (a video, music, a call), so the voice companion can tell it from the user: a narrator can
# sound enough like the owner to pass the voice check (2026-12-30: a video was answered as if the user had spoken).
# Windows gives a copy of what goes to the loudspeakers (WASAPI loopback). The last half minute is held in memory only,
# never written down or sent, and only while a program is playing something. A sentence from the microphone is compared
# with it in two ways: the words, and the rise and fall of the loudness.
import collections
import ctypes
import difflib
import os
import re
import threading
import time
from ctypes import POINTER

import numpy as np

RATE, HOLD = 16000, 40.0  # s
FRAME = 320  # 20 ms
QUIET = 0.0015  # below this nothing is really playing
# From here on a sentence counts as the PC's own sound. Measured with played speech in a simulated room: a video 1.0 and
# 0.80 to 0.94, the user talking over one 0 to 0.22 and up to 0.73 (2026-12-30).
WORDS, LOUD = 0.5, 0.75


def words(text):
    return re.findall(r"[^\W_]+(?:'[^\W_]+)?", text.lower().replace("’", "'"))


def alike(a, b):
    return a == b or (min(len(a), len(b)) >= 4 and difflib.SequenceMatcher(None, a, b, False).ratio() >= 0.75)


def matched(mic, pc):
    """Which words of the microphone's text the PC said, in the same order. A lone small word proves nothing."""
    hit = [False] * len(mic)
    if not mic or not pc:
        return hit
    names = list(pc)  # the same word heard slightly differently counts as the same
    near = [next((q for q in names if alike(w, q)), w) if w not in names else w for w in mic]
    for i, _, n in difflib.SequenceMatcher(None, near, pc, False).get_matching_blocks():
        if n >= 2 or (n == 1 and len(mic[i]) >= 6):
            for k in range(i, i + n):
                hit[k] = True
    return hit


def bands(x):  # loudness of five ranges of pitch every 20 ms, without its slow drift
    n = len(x) // FRAME
    if n < 30:
        return None
    s = np.abs(np.fft.rfft(x[:n * FRAME].reshape(n, FRAME) * np.hanning(FRAME), axis=1)) ** 2
    e = np.stack([np.log10(s[:, a:b].mean(1) + 1e-6) for a, b in ((4, 10), (10, 20), (20, 36), (36, 64), (64, 100))])
    return e


def follows(mic, pc, lead):
    """0..1: how well the loudness of the microphone follows that of the PC. pc begins `lead` samples before mic."""
    a, b = bands(mic), bands(pc)
    if a is None or b is None or b.shape[1] < a.shape[1]:
        return 0.0
    n, best = a.shape[1], 0.0
    a = a - a.mean(1, keepdims=True)
    na = np.sqrt((a * a).sum())
    mid = lead // FRAME
    for k in range(max(0, mid - 60), min(b.shape[1] - n, mid + 20) + 1):
        w = b[:, k:k + n]
        w = w - w.mean(1, keepdims=True)
        d = na * np.sqrt((w * w).sum())
        if d > 1e-6:
            best = max(best, float((a * w).sum() / d))
    return best


def to16(x, rate):
    if rate == RATE:
        return x
    step = rate / RATE
    h = int(12 * step)
    t = np.arange(-h, h + 1)
    f = np.sinc(0.94 * t / step) * np.hanning(2 * h + 3)[1:-1]
    y = np.convolve(x, (f / f.sum()).astype(np.float32), "same")
    return np.interp(np.arange(int(len(x) / step)) * step, np.arange(len(x)), y).astype(np.float32)


class Tape:
    """The last moments of one loudspeaker, by the clock."""

    def __init__(self, rate):
        self.born = time.perf_counter()
        self.rate, self.parts, self.lock = rate, collections.deque(), threading.Lock()

    def when(self, stamp, n, now):
        """The moment n samples began. Some loudspeakers stamp them with a clock of their own, years away (2027-01-01: all
        she said counted as silent, and a video as you): then they follow the piece before, or end now."""
        if abs(stamp - now) < 5:
            return stamp
        with self.lock:
            last = self.parts[-1][0] + len(self.parts[-1][1]) / self.rate if self.parts else -1e9
        return last if abs(last - now) < 0.25 else now - n / self.rate

    def put(self, at, x):
        with self.lock:
            if self.parts:
                last = self.parts[-1][0] + len(self.parts[-1][1]) / self.rate
                if abs(at - last) < 0.03:
                    at = last  # one piece follows the other
            self.parts.append((at, x))
            while self.parts and self.parts[0][0] < at - HOLD:
                self.parts.popleft()

    def get(self, start, end):
        out = np.zeros(max(0, int((end - start) * self.rate)), np.float32)
        with self.lock:
            parts = list(self.parts)
        for at, x in parts:
            i = int(round((at - start) * self.rate))
            a, b = max(0, i), min(len(out), i + len(x))
            if b > a:
                out[a:b] = x[a - i:b - i]
        return to16(out, self.rate)


class Speakers:
    """read(samples) -> text is the same reader the microphone uses."""

    def __init__(self, read):
        self.read, self.tapes = read, {}
        self.works, self.out = False, None  # listening in works here; (name, volume 0..1, muted) of the Windows default

    def sound(self, start, end):  # the loudest loudspeaker in that time, or None when all were quiet
        best, top = None, QUIET
        for t in list(self.tapes.values()):
            x = t.get(start, end)
            r = float(np.sqrt(np.mean(x * x))) if len(x) else 0
            if r > top:
                best, top = x, r
        return best

    def level(self, secs):
        """The loudest moment any loudspeaker had in the last `secs` seconds. sure: it was listened to from the start."""
        if not self.works:
            return {"level": None}
        now, top, sure = time.perf_counter(), 0.0, False
        for t in list(self.tapes.values()):
            sure = sure or t.born <= now - secs + 1.0
            x = t.get(now - secs, now)
            if len(x):
                top = max(top, float(np.abs(x).max()))
        name, vol, mute = self.out or ("", None, False)
        return {"level": round(top, 5), "sure": sure, "name": name, "vol": vol, "mute": mute}

    def early(self, mic, end):
        """While the sentence is still going on: is this plainly the PC's own sound?"""
        if len(mic) < 1.2 * RATE:
            return False
        lead = int(1.5 * RATE)
        pc = self.sound(end - (len(mic) + lead) / RATE, end + 0.2)
        return pc is not None and follows(mic, pc, lead) >= 0.8

    def check(self, mic, text, end):
        """mic: a finished piece of speech that ended at `end` (perf_counter). None: the PC was quiet."""
        lead = int(1.5 * RATE)
        pc = self.sound(end - (len(mic) + lead) / RATE, end + 0.3)
        if pc is None:
            return None
        said = self.read(pc)
        mine = words(text)
        return {"hit": sum(matched(mine, words(said))), "all": len(mine), "loud": round(follows(mic, pc, lead), 2), "text": said}


def verdict(parts):
    """Several pieces of one sentence -> what the companion is told. None: the PC was quiet all the time."""
    parts = [p for p in parts if p]
    if not parts:
        return None
    share = sum(p["hit"] for p in parts) / max(1, sum(p["all"] for p in parts))
    loud = max(p["loud"] for p in parts)
    return {"share": round(share, 2), "loud": loud, "echo": share >= WORDS or (loud >= LOUD and share >= 0.35) or loud >= 0.85, "text": " ".join(p["text"] for p in parts).strip()[-400:]}


# ---------- Windows ----------
def watch(speakers, tell=lambda m: None):
    """Runs for ever in a thread of its own: listens in on every loudspeaker a program is playing on."""
    import mic_watch as mw
    import comtypes
    from comtypes import COMMETHOD, GUID, HRESULT, IUnknown
    _m, _in, _out, U = mw._m, mw._in, mw._out, ctypes.c_uint32

    class Format(ctypes.Structure):
        _pack_ = 1
        _fields_ = [("tag", ctypes.c_uint16), ("ch", ctypes.c_uint16), ("rate", U), ("bytes", U), ("align", ctypes.c_uint16), ("bits", ctypes.c_uint16), ("more", ctypes.c_uint16), ("valid", ctypes.c_uint16), ("mask", U), ("sub", U)]

    class Capture(IUnknown):  # IAudioCaptureClient
        _iid_ = GUID("{C8ADBD64-E71E-48A0-A4DE-185C395CD317}")
        _methods_ = [COMMETHOD([], HRESULT, "GetBuffer", (["in"], POINTER(ctypes.c_void_p)), (["in"], POINTER(U)), (["in"], POINTER(U)), (["in"], POINTER(ctypes.c_uint64)), (["in"], POINTER(ctypes.c_uint64))),
                     _m("ReleaseBuffer", _in(U)), _m("GetNextPacketSize", _out(U))]

    class Client(IUnknown):  # IAudioClient
        _iid_ = GUID("{1CB9AD4C-DBFA-4C32-B178-C2F568A703B2}")
        _methods_ = [_m("Initialize", _in(ctypes.c_int), _in(U), _in(ctypes.c_int64), _in(ctypes.c_int64), _in(ctypes.c_void_p), _in(ctypes.c_void_p)), _m("a"), _m("b"), _m("c"), _m("d"), _m("GetMixFormat", _out(ctypes.c_void_p)), _m("e"),
                     _m("Start"), _m("Stop"), _m("Reset"), _m("f"), _m("GetService", _in(POINTER(GUID)), _out(POINTER(IUnknown)))]

    class Key(ctypes.Structure):
        _fields_ = [("group", GUID), ("n", U)]

    class Value(ctypes.Structure):
        _fields_ = [("kind", ctypes.c_uint16), ("x", ctypes.c_uint16 * 3), ("text", ctypes.c_void_p), ("y", ctypes.c_void_p)]

    class Store(IUnknown):  # IPropertyStore
        _iid_ = GUID("{886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99}")
        _methods_ = [_m("a"), _m("b"), _m("GetValue", _in(POINTER(Key)), _in(POINTER(Value)))]

    class Named(IUnknown):  # IMMDevice, as far as its name
        _iid_ = mw.Device._iid_
        _methods_ = mw.Device._methods_ + [_m("OpenPropertyStore", _in(U), _out(POINTER(Store))), _m("GetId", _out(ctypes.c_void_p))]

    class Volume(IUnknown):  # IAudioEndpointVolume
        _iid_ = GUID("{5CDF2C82-841E-4546-9722-0CF74078229A}")
        _methods_ = [_m(c) for c in "abcdef"] + [_m("GetVolume", _out(ctypes.c_float))] + [_m(c) for c in "ghijk"] + [_m("GetMute", _out(ctypes.c_int))]

    class Default(IUnknown):  # IMMDeviceEnumerator, with the default device
        _iid_ = mw.Enumerator._iid_
        _methods_ = mw.Enumerator._methods_ + [_m("GetDefault", _in(U), _in(U), _out(POINTER(mw.Device)))]

    def default():  # name, volume and mute of the loudspeaker Windows uses
        d, v = found.QueryInterface(Default).GetDefault(0, 0), Value()
        d.QueryInterface(Named).OpenPropertyStore(0).GetValue(Key(GUID("{A45C254E-DF1C-4EFD-8020-67D146A850E0}"), 14), ctypes.byref(v))
        name = ctypes.wstring_at(v.text) if v.kind == 31 and v.text else "Loudspeaker"
        ctypes.windll.ole32.PropVariantClear(ctypes.byref(v))
        e = d.Activate(Volume._iid_, 23, None).QueryInterface(Volume)
        return name, round(e.GetVolume(), 2), bool(e.GetMute())

    free = ctypes.windll.ole32.CoTaskMemFree
    free.argtypes = [ctypes.c_void_p]

    def playing():  # {name: device} of the loudspeakers a program other than this one plays on now
        devices, out = found.EnumAudioEndpoints(0, 1), {}
        for i in range(devices.GetCount()):
            try:
                d = devices.Item(i)
                all_ = d.Activate(mw.Manager._iid_, 23, None).QueryInterface(mw.Manager).GetSessionEnumerator()
                for j in range(all_.GetCount()):
                    s = all_.GetSession(j).QueryInterface(mw.Session)
                    if s.GetState() == 1 and s.GetProcessId() != os.getpid():
                        p = d.QueryInterface(Named).GetId()
                        out[ctypes.wstring_at(p)] = d
                        free(p)
                        break
            except (OSError, comtypes.COMError):
                continue
        return out

    def listen(d):
        c = d.Activate(Client._iid_, 23, None).QueryInterface(Client)
        p = c.GetMixFormat()
        f = Format.from_address(p)
        ch, rate, isfloat = f.ch, f.rate, f.tag == 3 or (f.tag == 0xFFFE and f.sub == 3)
        kind = np.float32 if isfloat and f.bits == 32 else {16: np.int16, 32: np.int32}.get(f.bits)
        try:
            if kind is None:
                raise OSError(f"sound format {f.tag}/{f.bits}")
            c.Initialize(0, 0x20000, 5_000_000, 0, p, None)  # shared, loopback, 0.5 s
        finally:
            free(p)
        cap = c.GetService(Capture._iid_).QueryInterface(Capture)
        c.Start()
        return {"client": c, "cap": cap, "ch": ch, "kind": kind, "tape": Tape(rate), "idle": 0}

    def drain(o):
        data, n, flags, pos, qpc = ctypes.c_void_p(), U(), U(), ctypes.c_uint64(), ctypes.c_uint64()
        while o["cap"].GetNextPacketSize():
            o["cap"].GetBuffer(ctypes.byref(data), ctypes.byref(n), ctypes.byref(flags), ctypes.byref(pos), ctypes.byref(qpc))
            if n.value and not flags.value & 2:
                size = n.value * o["ch"] * np.dtype(o["kind"]).itemsize
                x = np.frombuffer(ctypes.string_at(data, size), o["kind"]).reshape(-1, o["ch"]).astype(np.float32).mean(1)
                if o["kind"] is not np.float32:
                    x /= float(np.iinfo(o["kind"]).max)
                o["tape"].put(o["tape"].when(qpc.value / 1e7, len(x), time.perf_counter()), x)  # normally the clock of perf_counter()
            o["cap"].ReleaseBuffer(n.value)

    comtypes.CoInitializeEx(comtypes.COINIT_MULTITHREADED)
    found = comtypes.CoCreateInstance(GUID("{BCDE0395-E52F-467C-8E3D-C4579291692E}"), mw.Enumerator)
    on, bad, looked = {}, {}, 0
    while True:
        now = time.perf_counter()
        if now - looked > 0.4:
            looked = now
            try:
                live = playing()
                speakers.works = True
            except (OSError, comtypes.COMError):
                live, speakers.works = {}, False
            if live:
                try:
                    speakers.out = default()
                except (OSError, comtypes.COMError):
                    speakers.out = None
            for name, d in live.items():
                if name not in on and bad.get(name, 0) < now:
                    try:
                        on[name] = listen(d)
                        speakers.tapes[name] = on[name]["tape"]
                    except (OSError, comtypes.COMError) as e:
                        bad[name] = now + 60
                        tell({"error": "cannot hear what the PC plays: " + repr(e)[:160]})
            for name in list(on):
                on[name]["idle"] = now if name in live else on[name]["idle"]
                if now - on[name]["idle"] > HOLD:  # nothing plays there any more: let the device sleep
                    try:
                        on[name]["client"].Stop()
                    except (OSError, comtypes.COMError):
                        pass
                    del on[name], speakers.tapes[name]
        for name in list(on):
            try:
                drain(on[name])
            except (OSError, comtypes.COMError):  # unplugged, or its format changed: opened again
                on.pop(name)
                speakers.tapes.pop(name, None)
        time.sleep(0.05 if on else 0.4)
