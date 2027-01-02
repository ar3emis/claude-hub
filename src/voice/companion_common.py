# Shared by the two halves of the voice companion.
import ctypes
import json
import os
import sys
import threading

lock = threading.Lock()


def say(o):
    line = json.dumps(o) + "\n"
    with lock:
        sys.stdout.write(line)
        sys.stdout.flush()


def pin(handle=None):
    """Windows moves the memory of a quiet process to disk; the first sentence after a pause then took 12 s (2026-12-28).
    What is loaded now stays in memory. handle: of another process, else this one."""
    if os.name != "nt":
        return False
    try:
        k = ctypes.WinDLL("kernel32", use_last_error=True)
        k.GetCurrentProcess.restype = ctypes.c_void_p
        me = ctypes.c_void_p(handle or k.GetCurrentProcess())

        class Mem(ctypes.Structure):
            _fields_ = [("cb", ctypes.c_uint32), ("faults", ctypes.c_uint32)] + [(n, ctypes.c_size_t) for n in ("peak", "ws", "a", "b", "c", "d", "page", "peakpage")]

        m = Mem()
        m.cb = ctypes.sizeof(m)
        k.K32GetProcessMemoryInfo(me, ctypes.byref(m), m.cb)
        low = ctypes.c_size_t(int(m.ws))
        high = ctypes.c_size_t(int(m.ws) + (1 << 30))
        return bool(k.SetProcessWorkingSetSizeEx(me, low, high, 1 | 8))  # the lower limit holds, the upper one does not
    except (AttributeError, OSError):
        return False
