# The listener's rules with played sound: 0.5 = the owner talking, -0.2 = somebody else, 0 = silence. No models, no microphone.
import os
import sys

import numpy as np

sys.dont_write_bytecode = True  # nothing extra in src: the build is compared with it
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "voice"))
import companion_ear as ce  # noqa: E402

R = ce.RATE
ME, HE, NO = 0.5, -0.2, 0.0


def run(parts, ends=".", only=True, block=512, known=True, over=None, like=0.55):
    out, reads, t = [], [], [0]

    def alike(x):
        if not known:
            return None
        v = x[np.abs(x) > 0.01]
        return like * float(np.mean(v > 0)) if len(v) else 0.0

    def write(x):
        reads.append(len(x) / R)
        return f"{np.sum(x > 0) / R:.1f} s of the owner{ends}"

    ear = ce.Ear(lambda w: float(np.abs(w).mean()) > 0.01, alike, write, lambda m: out.append((round(t[0] / R, 2), m)), direct=True, over=over)
    ear.only = only
    x = np.concatenate([np.full(int(s * R), v, np.float32) for v, s in parts])
    longest = 0
    for i in range(0, len(x), block):
        t[0] = i
        ear.feed(x[i:i + block])
        longest = max(longest, ear.len)
    said = [(at, m) for at, m in out if m.get("ev") == "said"]
    return said, out, reads, longest / R


def mine(m):
    return float(m["text"].split()[0])


# a sentence: over after a real silence, once
said, out, reads, _ = run([(NO, 1), (ME, 2), (NO, 3)])
assert len(said) == 1 and 4.1 < said[0][0] < 4.35 and abs(mine(said[0][1]) - 2) < 0.1, said
# stops at "and": waits longer; goes on after a short stop: one sentence
said, *_ = run([(NO, 1), (ME, 2), (NO, 3)], " and")
assert len(said) == 1 and 5.1 < said[0][0] < 5.4, said
said, *_ = run([(NO, 1), (ME, 2), (NO, 0.3), (ME, 1), (NO, 2)])
assert len(said) == 1 and abs(mine(said[0][1]) - 3) < 0.1, said
# the voice itself tells: a finished sentence is a draft at once and ends after a second; a pause to think does not end it
kinds = lambda out: [m["ev"] for _, m in out if m.get("ev") in ("draft", "on", "pause", "said", "part")]  # noqa: E731
said, out, *_ = run([(NO, 1), (ME, 2), (NO, 3)], over=lambda x: 0.97)
assert len(said) == 1 and 3.95 < said[0][0] < 4.15 and kinds(out) == ["draft", "said"], (said, kinds(out))
assert [m for _, m in out if m.get("ev") == "draft"][0]["text"] == said[0][1]["text"] and [a for a, m in out if m.get("ev") == "draft"][0] < 3.3
# sentences with a breath between them (0.8 s): the draft is taken back, everything arrives as one
said, out, *_ = run([(NO, 1), (ME, 2), (NO, 0.8), (ME, 2), (NO, 0.8), (ME, 1), (NO, 3)], over=lambda x: 0.97)
assert len(said) == 1 and abs(mine(said[0][1]) - 5) < 0.1 and kinds(out) == ["draft", "on", "draft", "on", "draft", "said"], (said, kinds(out))
said, out, *_ = run([(NO, 1), (ME, 3.5), (NO, 2.5), (ME, 1), (NO, 4)], over=lambda x: 0.05)
assert len(said) == 1 and abs(mine(said[0][1]) - 4.5) < 0.1 and kinds(out) == ["pause", "said"], (said, kinds(out))
# a long story with stops: what was read stays, only the rest is read again, nothing is lost
said, out, reads, _ = run([(NO, 1), (ME, 9), (NO, 0.5), (ME, 3), (NO, 4)], over=lambda x: 0.05)
assert len(said) == 1 and max(reads) < 9.8 and reads[-1] < 4 and "9." in said[0][1]["text"] and "3." in said[0][1]["text"], (said, reads)
# a question or "please" is not an unfinished thought
assert ce.silence("Which one would you go with?", 0.09) == ce.LIKELY and ce.silence("Open it, please.", 0.96) == ce.SURE and ce.silence("I want to", 0.96) == ce.OPEN
# one short word
said, *_ = run([(NO, 1), (ME, 0.35), (NO, 2)])
assert len(said) == 1, said
# somebody else: nothing; with "only me" off, or before a voice is known, it counts
assert not run([(NO, 1), (HE, 3), (NO, 2)])[0]
assert len(run([(NO, 1), (HE, 3), (NO, 2)], only=False)[0]) == 1 and len(run([(NO, 1), (HE, 3), (NO, 2)], known=False)[0]) == 1
# a voice a bit like the owner's (0.2 to 0.36 in real use): not written down, not even read; a chance hit at the start does not open the door
for like in (0.25, 0.36):
    said, out, reads, _ = run([(NO, 1), (ME, 3), (NO, 2)], like=like)
    assert not said and not [r for r in reads if r > 0] and not [m for _, m in out if m.get("ev") in ("draft", "words", "part")], (like, out)
assert len(run([(NO, 1), (ME, 3), (NO, 2)], like=0.41)[0]) == 1
# who else has the microphone: programs you can talk to, not the Hub, not what only passes the sound on
try:
    import mic_watch as mw
except ImportError:  # no comtypes here, or not Windows
    mw = None
if mw:
    assert mw.others({r"C:\Hub\Hub.exe", r"C:\Program Files\NVIDIA Corporation\NVIDIA Broadcast\NVIDIA Broadcast.exe", r"C:\Apps\ChatGPT.exe"}, r"c:\hub\hub.exe") == ["ChatGPT"]
# three minutes of a video without a break (this made it deaf): few messages, little kept, and the owner is heard over it
said, out, reads, longest = run([(HE, 90), (ME, 3), (HE, 90), (NO, 1), (ME, 2), (NO, 2)])
assert len(out) < 12 and longest < 13, (len(out), longest)
assert len(said) == 2 and 93 < said[0][0] < 95.5 and mine(said[0][1]) > 2.7, said
assert abs(mine(said[1][1]) - 2) < 0.1, said
# the owner talks on and on: read in pieces, over only once they stop, nothing lost, nothing twice
said, out, reads, longest = run([(NO, 1), (ME, 100), (NO, 3)])
parts = [m for _, m in out if m.get("ev") == "part"]
assert len(said) == 1 and said[0][0] > 101 and 3 <= len(parts) <= 4 and longest <= 26 and abs(sum(mine(m) for m in parts + [said[0][1]]) - 100) < 1, (parts, said)
# a long request is cut between two words, not where the 25 s are full: every word (0.5 s, a breath of 0.1 s after it) stays whole
words_, cuts = [(ME, 0.5), (0.02, 0.1)] * 75, []
ear = ce.Ear(lambda w: True, lambda x: 0.5, lambda x: cuts.append(x.copy()) or "x", lambda m: None, direct=True)
sound = np.concatenate([np.full(int(s * R), v, np.float32) for v, s in words_])
for i in range(0, len(sound), 512):
    ear.feed(sound[i:i + 512])
assert len(cuts) == 1 and 17 * R < len(cuts[0]) <= 25 * R and abs(cuts[0][-1]) < 0.03 and abs(ear.buf[0]) < 0.03, (len(cuts), cuts[0][-1])
assert abs(len(cuts[0]) + ear.len + len(ear.rest) - len(sound)) < 1, "nothing lost, nothing twice"
# sound that arrives late and in one lump is worked off
said, *_ = run([(NO, 1), (ME, 2), (NO, 1.6), (ME, 2), (NO, 3)], block=9 * R)
assert len(said) == 2, said
# what the PC itself plays: compared by words and by loudness
import speaker_watch as sw  # noqa: E402

assert sum(sw.matched(sw.words("Find Claude AI and choose application delete"), sw.words("then find Claude AI, and choose Application Delete to remove it"))) == 7
assert sum(sw.matched(sw.words("open the trailer and make it louder"), sw.words("the best way to make a cake is to open it slowly"))) <= 2
assert sw.verdict([None, None]) is None and sw.verdict([None, {"hit": 6, "all": 7, "loud": 0.2, "text": "x"}])["echo"] and not sw.verdict([{"hit": 2, "all": 9, "loud": 0.73, "text": "x"}])["echo"]
rng = np.random.default_rng(3)


def babble(secs):  # noise that rises and falls like speech
    n = int(secs * R)
    x = rng.normal(size=n)
    env = np.interp(np.arange(n), np.arange(0, n + R // 6, R // 6), rng.random(n // (R // 6) + 2) ** 2)
    return (x * env * 0.2).astype(np.float32)


a, b = babble(8), babble(8)
s = sw.Speakers(lambda x: "one two three four")
s.tapes["x"] = sw.Tape(48000)
for i in range(0, 8 * 48000, 480):  # it arrives in pieces of 10 ms
    s.tapes["x"].put(100 + i / 48000, np.repeat(a, 3)[i:i + 480])
late = np.concatenate([np.zeros(int(0.15 * R), np.float32), a])  # it reaches the microphone 0.15 s later
got = s.check(late[3 * R:7 * R] * 0.3, "one two three four", 107)
assert got["hit"] == 4 and got["loud"] > 0.9, got
assert s.early(late[3 * R:5 * R] * 0.3, 105) and not s.early(b[3 * R:5 * R], 105)
assert s.check(b[3 * R:7 * R], "quite something else here", 107)["loud"] < 0.6
assert s.check(b[:2 * R], "after the video", 200) is None  # nothing played then
# a short answer right after she spoke may sound a little less like the owner; otherwise it may not
assert ce.needs(0.6, True) < 0.27 < ce.needs(0.6) and ce.needs(1.2, True) < 0.31 < ce.needs(1.2) and ce.needs(3, True) == ce.needs(3)
assert not ear.talking()
ear.talk = ce.time.perf_counter() + 9
assert ear.talking()
# a loudspeaker that stamps its sound with a clock of its own (years off): heard all the same, at the right moment
t = s.tapes["x"] = sw.Tape(48000)
for i in range(0, 8 * 48000, 480):
    now = 100.01 + (i // 2400) * 0.05 + 0.05  # collected every 50 ms, five pieces at once
    t.put(t.when(6e8 + i / 48000, 480, now), np.repeat(a, 3)[i:i + 480])
assert abs(t.parts[0][0] - 100) < 0.1 and abs(t.parts[-1][0] - 107.99) < 0.1, (t.parts[0][0], t.parts[-1][0])
got = s.check(late[3 * R:7 * R] * 0.3, "one two three four", 107)
assert got["hit"] == 4 and got["loud"] > 0.9, got
assert t.when(109.5, 480, 109.6) == 109.5 and abs(t.when(6e8, 480, 120) - 119.99) < 1e-6  # a good clock is believed; after a pause: now


class Pc:  # a loudspeaker that says everything the microphone hears (or nothing of it)
    def __init__(self, hit):
        self.hit = hit

    def early(self, x, end):
        return False

    def check(self, x, text, end):
        return {"hit": self.hit, "all": 10, "loud": 0.5, "text": "the video"}


def with_pc(hit, parts, over=None):
    out, t = [], [0]
    ear = ce.Ear(lambda w: float(np.abs(w).mean()) > 0.01, lambda x: 0.5, lambda x: "Can you open it?", out.append, direct=True, over=over, pc=Pc(hit))
    x = np.concatenate([np.full(int(n * R), v, np.float32) for v, n in parts])
    for i in range(0, len(x), 512):
        ear.feed(x[i:i + 512])
    return [m["ev"] for m in out if m.get("ev") in ("draft", "said", "part", "echo")], out


kinds_, out = with_pc(9, [(NO, 1), (ME, 3), (NO, 3)], lambda x: 0.97)
assert kinds_ == ["echo"], kinds_  # a video in a voice like the owner's: no draft, not said
kinds_, out = with_pc(1, [(NO, 1), (ME, 3), (NO, 3)], lambda x: 0.97)
assert kinds_ == ["draft", "said"] and out[-1]["pc"] == "the video", out  # the owner while a video plays
assert "said" not in with_pc(9, [(NO, 1), (ME, 60), (NO, 3)])[0]  # also when it goes on for a minute
print("EAR OK")
