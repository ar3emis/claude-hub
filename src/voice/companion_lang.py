# Voice companion: Hindi and Bengali. A small Whisper tells which language was spoken; Hindi and Bengali are then written
# down by AI4Bharat's IndicConformer (both on the processor), everything else stays with Parakeet. Without the models
# (scripts/hub.js voice downloads them) she listens in English only, as before.
import os
import re

RATE = 16000
SURE = int(1.0 * RATE)  # a language cannot be told from less ("हाँ", "yes"): the last one heard is kept
NEAR = {"hi": "hi", "ur": "hi", "bn": "bn", "as": "bn"}  # what the small model takes the two for
# The small model takes accented English for Hindi or Bengali, and their writers then spell the English out in their own
# script (2027-01-02, twice in one morning). So the English writer reads it too: when what it wrote is plainly English,
# English it is. Hindi or Bengali read by it comes out as odd words with hardly one of these among them.
COMMON = set("""a about after again all also am an and any are as ask at back be because been before but by can chat check
could did do does doing done fix for from get give go going good got had has have he hello her here hey him his how i if
in into is it its just know last let like look make me more my need new next no not now of off ok okay on one only open
or our out over please put right run said say see send she should show so some start still stop tell than thank thanks
that the their them then there these they thing think this time to today too up us very want was we well were what when
where which who why will with work would yes yet you your i'm i'll i've it's that's what's don't can't didn't doesn't
isn't let's there's you're we're file files video folder app screen why's again
those delete resume everything remove add create close archive stop pause restart update install build push pull render
record play publish upload download read write search find move copy rename save load test fine great sorry again
happened happening work working running waiting ready problem issue bug error window browser message messages voice
speech language script model account project plugin trailer tutorial scene level unreal blender
should would could must might shall still already yet never always sometimes maybe really actually
one two three four five first second last other another each every any many much few lot something nothing anything
morning evening night week day hour minute time yesterday tomorrow here's where's how's who's""".split())


def english_like(text):
    words = re.findall(r"[a-z']+", text.lower())
    if not words or any(ord(c) > 0x24F and c.isalpha() for c in text):
        return False
    share = sum(w in COMMON for w in words) / len(words)
    return share >= (0.33 if len(words) < 4 else 0.25)  # Hindi read as English has next to none of these


class Languages:
    """detect(samples) -> language code. readers: {"hi": write, "bn": write}. english: write."""

    def __init__(self, detect, readers, english):
        self.detect, self.readers, self.english, self.last = detect, readers, english, "en"

    def write(self, x):
        if len(x) >= SURE:
            lang = NEAR.get(self.detect(x), "en")
            self.last = lang if lang in self.readers else "en"
        if self.last == "en":
            return self.english(x)
        if not len(x):
            return ""
        text = self.english(x)
        if english_like(text):
            self.last = "en"
            return text
        return self.readers[self.last](x)


def load(root, english):
    """root: the speech-models folder. The English writer itself when there is nothing else to load."""
    lid = [os.path.join(root, "lang-id", "tiny-" + n + ".int8.onnx") for n in ("encoder", "decoder")]
    asr = {k: os.path.join(root, "indic-asr", k) for k in ("hi", "bn")}
    asr = {k: d for k, d in asr.items() if os.path.exists(os.path.join(d, "model.int8.onnx"))}
    if not root or not asr or not all(map(os.path.exists, lid)):
        return english
    import sherpa_onnx as so

    slid = so.SpokenLanguageIdentification(so.SpokenLanguageIdentificationConfig(whisper=so.SpokenLanguageIdentificationWhisperConfig(encoder=lid[0], decoder=lid[1]), num_threads=2))

    def detect(x):
        s = slid.create_stream()
        s.accept_waveform(RATE, x)
        return slid.compute(s)

    def reader(folder):
        r = so.OfflineRecognizer.from_nemo_ctc(model=os.path.join(folder, "model.int8.onnx"), tokens=os.path.join(root, "indic-asr", "tokens.txt"), num_threads=4)

        def write(x):
            s = r.create_stream()
            s.accept_waveform(RATE, x)
            r.decode_stream(s)
            return s.result.text.strip()

        return write

    return Languages(detect, {k: reader(d) for k, d in asr.items()}, english).write
