# The listener's rules with played sound: 0.5 = the owner talking, -0.2 = somebody else, 0 = silence. No models, no microphone.
import os
import sys

import numpy as np

sys.dont_write_bytecode = True  # nothing extra in src: the build is compared with it
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src", "voice"))
import companion_ear as ce  # noqa: E402

R = ce.RATE
ME, HE, NO = 0.5, -0.2, 0.0


def run(parts, ends=".", only=True, block=512, known=True, over=None):
    out, reads, t = [], [], [0]

    def alike(x):
        if not known:
            return None
        v = x[np.abs(x) > 0.01]
        return 0.55 * float(np.mean(v > 0)) if len(v) else 0.0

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


# a sentence: over soon after its last word, once
said, out, reads, _ = run([(NO, 1), (ME, 2), (NO, 3)])
assert len(said) == 1 and 3.4 < said[0][0] < 3.6 and abs(mine(said[0][1]) - 2) < 0.1, said
# stops at "and": waits longer; goes on after a short stop: one sentence
said, *_ = run([(NO, 1), (ME, 2), (NO, 3)], " and")
assert len(said) == 1 and 4.0 < said[0][0] < 4.3, said
said, *_ = run([(NO, 1), (ME, 2), (NO, 0.3), (ME, 1), (NO, 2)])
assert len(said) == 1 and abs(mine(said[0][1]) - 3) < 0.1, said
# the voice itself tells: a finished sentence ends after a quarter of a second, a pause to think does not end it
said, *_ = run([(NO, 1), (ME, 2), (NO, 3)], over=lambda x: 0.97)
assert len(said) == 1 and 3.2 < said[0][0] < 3.36, said
said, *_ = run([(NO, 1), (ME, 2), (NO, 1), (ME, 1), (NO, 3)], over=lambda x: 0.05)
assert len(said) == 1 and abs(mine(said[0][1]) - 3) < 0.1, said
# a long story with stops: what was read stays, only the rest is read again, nothing is lost
said, out, reads, _ = run([(NO, 1), (ME, 9), (NO, 0.5), (ME, 3), (NO, 3)], over=lambda x: 0.05)
assert len(said) == 1 and max(reads) < 9.8 and reads[-1] < 4 and "9." in said[0][1]["text"] and "3." in said[0][1]["text"], (said, reads)
# one short word
said, *_ = run([(NO, 1), (ME, 0.35), (NO, 2)])
assert len(said) == 1, said
# somebody else: nothing; with "only me" off, or before a voice is known, it counts
assert not run([(NO, 1), (HE, 3), (NO, 2)])[0]
assert len(run([(NO, 1), (HE, 3), (NO, 2)], only=False)[0]) == 1 and len(run([(NO, 1), (HE, 3), (NO, 2)], known=False)[0]) == 1
# three minutes of a video without a break (this made it deaf): few messages, little kept, and the owner is heard over it
said, out, reads, longest = run([(HE, 90), (ME, 3), (HE, 90), (NO, 1), (ME, 2), (NO, 2)])
assert len(out) < 12 and longest < 13, (len(out), longest)
assert len(said) == 2 and 93 < said[0][0] < 95.5 and mine(said[0][1]) > 2.7, said
assert abs(mine(said[1][1]) - 2) < 0.1, said
# the owner talks on and on: handed over in pieces, nothing lost, nothing sent twice
said, out, reads, longest = run([(NO, 1), (ME, 100), (NO, 2)])
assert 4 <= len(said) <= 5 and longest <= 26 and abs(sum(mine(m) for _, m in said) - 100) < 1, [m["text"] for _, m in said]
# sound that arrives late and in one lump is worked off
said, *_ = run([(NO, 1), (ME, 2), (NO, 1), (ME, 2), (NO, 3)], block=9 * R)
assert len(said) == 2, said
print("EAR OK")
