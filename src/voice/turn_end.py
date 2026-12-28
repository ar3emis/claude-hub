# Has somebody finished talking, or are they only thinking? Heard from the voice itself (melody, slowing down), not from
# the words: Smart Turn v3 by Pipecat (BSD-2-Clause), about 15 ms on the processor. Silence alone cannot tell: a short
# wait cuts people off, a long one makes the answer late.
import numpy as np
import onnxruntime as ort

RATE, N = 16000, 8 * 16000


def mel_filters():  # the 80 bands Whisper uses
    def hz(m):
        return np.where(m >= 15, 1000 * np.exp(np.log(6.4) / 27 * (m - 15)), 200 / 3 * m)
    top = 15 + 27 / np.log(6.4) * np.log(8000 / 1000)
    f, p = np.linspace(0, 8000, 201), hz(np.linspace(0, top, 82))
    up, down = (f[None] - p[:-2, None]) / (p[1:-1] - p[:-2])[:, None], (p[2:, None] - f[None]) / (p[2:] - p[1:-1])[:, None]
    return (np.maximum(0, np.minimum(up, down)) * (2 / (p[2:] - p[:-2]))[:, None]).astype(np.float32)


class TurnEnd:
    def __init__(self, path):
        o = ort.SessionOptions()
        o.intra_op_num_threads, o.inter_op_num_threads, o.log_severity_level = 2, 1, 3
        self.net, self.mel = ort.InferenceSession(path, o, providers=["CPUExecutionProvider"]), mel_filters()
        self.win = (0.5 - 0.5 * np.cos(2 * np.pi * np.arange(400) / 400)).astype(np.float32)

    def features(self, x):
        x = np.pad(x[-N:], (max(0, N - len(x)), 0)).astype(np.float32)
        x = np.pad((x - x.mean()) / np.sqrt(x.var() + 1e-7), 200, mode="reflect")
        frames = np.lib.stride_tricks.sliding_window_view(x, 400)[::160][:800]
        m = np.log10(np.maximum(1e-10, self.mel @ (np.abs(np.fft.rfft(frames * self.win, axis=1)) ** 2).T.astype(np.float32)))
        return ((np.maximum(m, m.max() - 8) + 4) / 4).astype(np.float32)

    def __call__(self, x):  # 0 = in the middle of it ... 1 = finished
        return float(self.net.run(None, {"input_features": self.features(x)[None]})[0].reshape(-1)[0])
