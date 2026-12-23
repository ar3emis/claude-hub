# Claude Hub speech worker: faster-whisper (large-v3) on the GPU, kept warm while the mic is in use.
# Protocol: one JSON request per stdin line {"id", "wav", "final"} -> one JSON reply per stdout line {"id", "text", "final"}.
import json
import os
import sys

# The models live in their own folder, not in the download cache: a cache cleaner removed them from there and voice stopped
# working (2026-12-22). A missing model is downloaded into the folder once.
WANT = os.environ.get("HUB_WHISPER_MODEL", "large-v3-turbo")
MODELS_DIR = os.environ.get("HUB_MODELS_DIR") or (os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), "ClaudeHub", "models"))
MISSING = not os.path.isfile(os.path.join(MODELS_DIR, WANT, "model.bin"))
os.environ["HF_HUB_OFFLINE"] = "0" if MISSING else "1"

# CUDA 12 runtime from the nvidia-cublas-cu12 / nvidia-cudnn-cu12 pip packages (ctranslate2 needs both).
try:
    import nvidia.cublas, nvidia.cudnn  # noqa: E401
    for mod in (nvidia.cublas, nvidia.cudnn):
        for p in mod.__path__:
            b = os.path.join(p, "bin")
            if os.path.isdir(b):
                os.add_dll_directory(b)
                os.environ["PATH"] = b + os.pathsep + os.environ.get("PATH", "")
except Exception:  # noqa: BLE001 - no pip CUDA libs: rely on a system CUDA install or fall back to CPU
    pass

def say(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()

try:
    from faster_whisper import WhisperModel
except Exception as e:  # noqa: BLE001
    say({"error": f"faster-whisper is not installed for this Python ({e}). Run: pip install faster-whisper"})
    sys.exit(1)

# large-v3-turbo: large-v3 accuracy with a 4-layer decoder, several times faster. int8 weights keep VRAM small (~1 GB).
MODEL = WANT
def local(name):
    d = os.path.join(MODELS_DIR, name)
    if not os.path.isfile(os.path.join(d, "model.bin")):
        from faster_whisper.utils import download_model
        sys.stderr.write(f"downloading the {name} speech model to {d}\n")
        download_model(name, output_dir=d)
    return d
device = "cuda"
model = None
if os.environ.get("HUB_WHISPER_DEVICE", "cuda") != "cpu":
    try:
        model = WhisperModel(local(MODEL), device="cuda", compute_type="int8_float16")
    except Exception as e:  # noqa: BLE001 - no usable GPU (busy, out of VRAM, driver): use the CPU instead
        sys.stderr.write(f"GPU load failed: {e!r}\n")
        device = f"cpu ({e.__class__.__name__})"
else:
    device = "cpu (forced)"
if model is None:
    # CPU fallback: same turbo model if it loads (accurate, slower), else small.en.
    try:
        model = WhisperModel(local(MODEL), device="cpu", compute_type="int8", cpu_threads=int(os.environ.get("HUB_WHISPER_THREADS") or max(2, (os.cpu_count() or 4) // 2)))
    except Exception as e:  # noqa: BLE001
        sys.stderr.write(f"CPU {MODEL} failed: {e!r}\n")
        MODEL = "small.en"
        model = WhisperModel(local("small.en"), device="cpu", compute_type="int8")

# Vocabulary hint: names Whisper would otherwise mangle.
PROMPT = ("Claude, Claude Code, Claude Hub, Haiku, Sonnet, Opus, Fable, subagent, fork, repo, commit, "
          "Unreal Engine, Blender, "
          "Gemini, GPT, Codex, Cursor, Grok, Antigravity, UI, dropdown, Electron, PowerShell, JSON, API, MCP.")
# Your own names and words, one or more per line, in <data folder>/voice-words.txt.
try:
    with open(os.path.join(os.environ.get("CLAUDEHUB_DATA") or os.path.join(os.environ.get("APPDATA") or os.path.expanduser("~"), "ClaudeHub"), "voice-words.txt"), encoding="utf-8") as f:
        PROMPT += " " + ", ".join(w.split("=")[0].strip() for w in f.read().splitlines() if w.strip()) + "."
except OSError:
    pass

# Warm up once (CUDA/cuDNN kernel init) so the first real utterance is fast.
try:
    import numpy as np
    list(model.transcribe(np.zeros(16000, dtype=np.float32), language="en", beam_size=1)[0])
except Exception:  # noqa: BLE001
    pass

say({"ready": True, "model": MODEL, "device": device})

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req = None
    try:
        req = json.loads(line)
        final = bool(req.get("final"))
        segments, _info = model.transcribe(
            req["wav"], language=req.get("lang") or "en", beam_size=5 if final else 1,
            vad_filter=final, vad_parameters={"min_silence_duration_ms": 400},  # live reads skip VAD: they are short and must be quick
            initial_prompt=PROMPT, condition_on_previous_text=False, without_timestamps=True,
        )
        text = " ".join(s.text.strip() for s in segments).strip()
        say({"id": req.get("id"), "text": text, "final": final})
    except Exception as e:  # noqa: BLE001
        say({"id": req.get("id") if isinstance(req, dict) else None, "error": str(e), "final": True})
