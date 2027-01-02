# Voice companion: Hindi and Bengali. A small Whisper tells which language was spoken; Hindi and Bengali are then written
# down by AI4Bharat's IndicConformer (both on the processor), everything else stays with Parakeet. Without the models
# (scripts/hub.js voice downloads them) she listens in English only, as before.
import os

RATE = 16000
SURE = int(1.0 * RATE)  # a language cannot be told from less ("हाँ", "yes"): the last one heard is kept
NEAR = {"hi": "hi", "ur": "hi", "bn": "bn", "as": "bn"}  # what the small model takes the two for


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
        return self.readers[self.last](x) if len(x) else ""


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
