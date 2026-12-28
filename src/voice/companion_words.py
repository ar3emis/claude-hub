# Text to the sounds Kokoro speaks. Words come from its dictionary; what is not in there (many plurals and past forms,
# names, numbers, abbreviations) goes through espeak-ng. Until 2026-12-28 such words were left out: "I opened both videos,
# that's ten minutes" was spoken as "I both ten".
import ctypes
import os
import re
import sys

E2K = {"ʔˌn\u0329": "tᵊn", "ʔn\u0329": "tᵊn", "ʔn": "tᵊn", "ʔ": "t", "a^ɪ": "I", "a^ʊ": "W", "d^ʒ": "ʤ", "e^ɪ": "A", "t^ʃ": "ʧ", "ɔ^ɪ": "Y", "o^ʊ": "O",
       "ə^l": "ᵊl", "ɜːɹ": "ɜɹ", "ɜː": "ɜɹ", "ɪə": "iə", "ʲo": "jo", "ʲə": "jə", "ʲ": "", "ɚ": "əɹ", "r": "ɹ", "x": "k", "ç": "k", "ɐ": "ə", "ɬ": "l",
       "e": "A", "o": "ɔ", "\u0303": "", "ː": "", "^": ""}
ORDER = sorted(E2K, key=len, reverse=True)
ITEM = re.compile(r"[$€£#]?\d[\d.,:/]*\d%?|[$€£#]?\d%?|[^\W\d_]+(?:'[^\W\d_]+)*\d*|[;:,.!?—…]")
PUNCT = set(";:,.!?—…")


class Espeak:
    def __init__(self):
        self.lib = None
        try:
            import espeakng_loader as el
            lib = ctypes.CDLL(el.get_library_path())
            if lib.espeak_Initialize(2, 0, el.get_data_path().encode(), 0) <= 0 or lib.espeak_SetVoiceByName(b"en-us") != 0:
                raise OSError("espeak-ng did not start")
            lib.espeak_TextToPhonemes.restype = ctypes.c_char_p
            lib.espeak_TextToPhonemes.argtypes = [ctypes.POINTER(ctypes.c_char_p), ctypes.c_int, ctypes.c_int]
            self.lib = lib
        except Exception as e:  # noqa: BLE001 - the dictionary alone still says most words
            sys.stderr.write(f"no espeak-ng, unknown words are left out: {e!r}\n")

    def __call__(self, word):
        if not self.lib:
            return ""
        p, out = ctypes.c_char_p(word.encode("utf-8")), []
        while p.value:
            r = self.lib.espeak_TextToPhonemes(ctypes.byref(p), 1, 0x02 | 0x80 | (ord("^") << 8))
            if r:
                out.append(r.decode("utf-8"))
        s = " ".join(out)
        s = re.sub(r"\([a-z-]+\)", "", s).replace("_", "")
        for k in ORDER:
            s = s.replace(k, E2K[k])
        s = re.sub(r"(\S)\u0329", r"ᵊ\1", s)
        return s.replace("\u0329", "").strip()


class Words:
    def __init__(self, folder):
        self.ids, self.dict, self.known = {}, {}, {}
        with open(os.path.join(folder, "tokens.txt"), encoding="utf-8") as f:
            for row in f:
                sym, _, n = row.rstrip("\n").rpartition(" ")
                self.ids[sym or " "] = int(n)
        with open(os.path.join(folder, "lexicon-us-en.txt"), encoding="utf-8") as f:
            for row in f:
                w, _, ph = row.rstrip("\n").partition(" ")
                self.dict.setdefault(w, ph.replace(" ", ""))
        self.espeak = Espeak()

    def word(self, w):
        if w not in self.known:
            low = w.lower()
            caps = len(w) > 1 and w.isupper()
            self.known[w] = self.dict.get(w) or (not caps and self.dict.get(low)) or self.espeak(w) or self.dict.get(low) or ""
        return self.known[w]

    def sounds(self, text):
        out = ""
        for t in ITEM.findall(text.replace("’", "'").replace("–", "—").replace(" - ", " — ")):
            if t in PUNCT:
                out = out.rstrip() + t + " "
            else:
                out += self.word(t) + " "
        return out.strip()

    def tokens(self, text, most=500):
        """Lists of ids, each short enough for one run."""
        out, now = [], []
        for part in re.findall(r"\S+\s*", self.sounds(text)):
            ids = [self.ids[c] for c in part if c in self.ids]
            if now and len(now) + len(ids) > most:
                out.append(now)
                now = []
            now += ids
        return out + [now] if now else out
