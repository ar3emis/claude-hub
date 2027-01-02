# Voice companion: Hindi and Bengali speech in the same voice. Phonon speaks English only, so these are spoken by
# OmniVoice (code Apache 2.0, weights CC BY-NC: not for commercial use) on the graphics card, cloning a few seconds of the
# chosen voice. It runs in a Python of its own (speech-models/indic-venv), is started by companion_voice.py when first
# needed, and ends by itself after a while without work, which gives the graphics memory back.
# stdin, one JSON per line: {"text", "ref": wav, "ref_text"} {"warm": 1}
# stdout: {"ready"} then for each text {"pcm": base64 int16 at 24 kHz} and {"end"}, or {"error"}.
import base64
import json
import os
import queue
import sys
import threading

IDLE = float(os.environ.get("HUB_INDIC_IDLE") or 600)


def main():
    out = sys.stdout
    sys.stdout = sys.stderr  # the libraries print; the pipe is for JSON only

    def say(o):
        out.write(json.dumps(o) + "\n")
        out.flush()

    lines = queue.Queue()

    def read():
        for line in sys.stdin:
            lines.put(line)
        lines.put(None)

    try:
        import numpy as np
        import torch
        from omnivoice import OmniVoice

        if not torch.cuda.is_available():
            raise RuntimeError("no graphics card for Hindi and Bengali speech")
        model = OmniVoice.from_pretrained(os.environ["HUB_OMNIVOICE_DIR"], device_map="cuda:0", dtype=torch.float16)
    except Exception as e:  # noqa: BLE001
        say({"error": repr(e)})
        return
    # Only now: on Windows, loading torch hangs for ever while another thread is waiting on the input pipe.
    threading.Thread(target=read, daemon=True).start()
    say({"ready": True})
    prompts = {}
    while True:
        try:
            line = lines.get(timeout=IDLE)
        except queue.Empty:
            return
        if line is None:
            return
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if not m.get("text"):
            continue
        try:
            if m["ref"] not in prompts:
                prompts[m["ref"]] = model.create_voice_clone_prompt(ref_audio=m["ref"], ref_text=m["ref_text"])
            audio = model.generate(text=m["text"], voice_clone_prompt=prompts[m["ref"]], language="bn" if any("\u0980" <= c <= "\u09ff" for c in m["text"]) else "hi", num_step=int(os.environ.get("HUB_INDIC_STEPS") or 16))
            for a in audio:
                x = np.asarray(a, np.float32).reshape(-1)
                say({"pcm": base64.b64encode((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()).decode()})
            say({"end": True})
        except Exception as e:  # noqa: BLE001
            say({"error": repr(e)})


if __name__ == "__main__":
    main()
