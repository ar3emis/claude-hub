# Claude Hub speech worker: NVIDIA Parakeet TDT 0.6b v3 on the processor (sherpa-onnx). About 0.1 s for 3 s of speech, also while
# Unreal or a render keeps the graphics card busy. Same protocol as whisper_worker.py: one JSON request per stdin line
# {"id", "wav"} -> one JSON reply per stdout line {"id", "text"}.
import json
import os
import re
import sys
import wave

DATA = os.environ.get("CLAUDEHUB_DATA") or os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), "ClaudeHub")
DIR = os.environ["HUB_PARAKEET_DIR"]


def say(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


import numpy as np  # noqa: E402
import sherpa_onnx  # noqa: E402

# Names the model would otherwise mishear, plus your own from <data folder>/voice-words.txt (one or more per line).
# "Name = sounds like, or like this" writes the name wherever one of the others was heard.
WORDS = ["Claude", "Claude Code", "Claude Hub", "Claude desktop app", "Haiku", "Sonnet", "Opus", "subagent", "GitHub", "Unreal Engine",
         "Blender", "Gemini", "GPT", "Codex", "Antigravity", "dropdown", "PowerShell", "JSON", "API", "MCP"]
WORDS += [w for w in [os.environ.get("HUB_COMPANION_NAME", "").strip()] if w]  # the companion listens for its own name
ALIAS = [(re.compile(r"\bsub agent(s?)\b", re.I), r"subagent\1")]
try:
    with open(os.path.join(DATA, "voice-words.txt"), encoding="utf-8-sig") as f:
        for row in f.read().splitlines():
            name, eq, heard = row.partition("=")
            if eq and name.strip():
                WORDS.append(name.strip())
                ALIAS += [(re.compile(r"\b" + re.escape(h.strip()) + r"\b", re.I), name.strip().replace("\\", r"\\")) for h in heard.split(",") if h.strip()]
            else:
                WORDS += [w.strip() for w in row.split(",") if w.strip()]
except OSError:
    pass


def load(words):
    p = lambda n: os.path.join(DIR, n)  # noqa: E731
    extra = {}
    if words:
        hot = os.path.join(DATA, "voice-tmp", os.environ.get("HUB_WORDS_FILE") or "names.txt")
        os.makedirs(os.path.dirname(hot), exist_ok=True)
        with open(hot, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(dict.fromkeys(words)) + "\n")
        extra = dict(hotwords_file=hot, hotwords_score=1.5, modeling_unit="bpe", bpe_vocab=p("bpe.vocab"))
    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=p("encoder.int8.onnx"), decoder=p("decoder.int8.onnx"), joiner=p("joiner.int8.onnx"), tokens=p("tokens.txt"),
        num_threads=int(os.environ.get("HUB_WHISPER_THREADS") or 4), model_type="nemo_transducer",
        decoding_method="modified_beam_search", **extra)


def read(samples):
    s = model.create_stream()
    s.accept_waveform(16000, samples)
    model.decode_stream(s)
    return s.result.text


try:
    model = load(WORDS)
    read(np.zeros(16000, dtype=np.float32))
except Exception as e:  # noqa: BLE001 - a word it cannot spell must not stop dictation
    sys.stderr.write(f"word list not used: {e!r}\n")
    model = load([])
    read(np.zeros(16000, dtype=np.float32))

# Small words said twice while thinking ("there are are", "is is") are written once.
TWICE = re.compile(r"\b(there is|there are|the|a|an|is|are|to|of|in|and|i|it|we|you|for|on|with|this|but|so|my)(?:,? \1\b)+", re.I)


def tidy(text):
    text = TWICE.sub(r"\1", text.strip())
    for heard, name in ALIAS:
        text = heard.sub(name, text)
    return text



def main():
    say({"ready": True, "model": "parakeet-v3", "device": "cpu"})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = None
        try:
            req = json.loads(line)
            with wave.open(req["wav"], "rb") as w:
                pcm = np.frombuffer(w.readframes(w.getnframes()), np.int16).astype(np.float32) / 32768
            say({"id": req.get("id"), "text": tidy(read(pcm))})
        except Exception as e:  # noqa: BLE001
            say({"id": req.get("id") if isinstance(req, dict) else None, "error": str(e)})


if __name__ == "__main__":  # the voice companion uses load/read/tidy from here in its own process
    main()
