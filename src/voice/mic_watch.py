# Who else has the microphone open right now? Talking to another assistant, on a call or into a recorder is not meant for
# the companion, and no words can tell that as surely as this. From the audio sessions of Windows (WASAPI): the names of the
# programs only, no sound. The privacy settings' own record ("in use by") is not kept up to date on every PC.
import ctypes
import os
import sys
import time
from ctypes import POINTER, wintypes

sys.coinit_flags = 0  # comtypes would claim the thread for windows of its own
import comtypes  # noqa: E402
from comtypes import COMMETHOD, GUID, HRESULT, IUnknown  # noqa: E402

U = ctypes.c_uint32
# These pass the sound on (noise removal, mixers, drivers, Windows itself): somebody talking *to* them there is not.
PASS = ("nvidia", "nvcontainer", "nvbroadcast", "rtxvoice", "krisp", "voicemeeter", "audiodg", "svchost", "steelseries", "ghub", "lghub", "razer", "wavelink", "realtek", "rtkaud")


def _m(name, *args):
    return COMMETHOD([], HRESULT, name, *args)


def _in(t):
    return (["in"], t)


def _out(t):
    return (["out"], POINTER(t))


class Session(IUnknown):  # IAudioSessionControl2
    _iid_ = GUID("{bfb7ff88-7239-4fc9-8fa2-07c950be9c6d}")
    _methods_ = [_m("GetState", _out(U))] + [_m("x%d" % i) for i in range(8)] + [_m("GetSessionIdentifier"), _m("GetSessionInstanceIdentifier"), _m("GetProcessId", _out(U))]


class Sessions(IUnknown):  # IAudioSessionEnumerator
    _iid_ = GUID("{E2F5BB11-0570-40CA-ACDD-3AA01277DEE8}")
    _methods_ = [_m("GetCount", _out(ctypes.c_int)), _m("GetSession", _in(ctypes.c_int), _out(POINTER(IUnknown)))]


class Manager(IUnknown):  # IAudioSessionManager2
    _iid_ = GUID("{77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F}")
    _methods_ = [_m("a"), _m("b"), _m("GetSessionEnumerator", _out(POINTER(Sessions)))]


class Device(IUnknown):  # IMMDevice
    _iid_ = GUID("{D666063F-1587-4E43-81F1-B948E807363F}")
    _methods_ = [_m("Activate", _in(POINTER(GUID)), _in(U), _in(ctypes.c_void_p), _out(POINTER(IUnknown)))]


class Devices(IUnknown):  # IMMDeviceCollection
    _iid_ = GUID("{0BD7A1BE-7A1A-44DB-8397-CC5392387B5E}")
    _methods_ = [_m("GetCount", _out(U)), _m("Item", _in(U), _out(POINTER(Device)))]


class Enumerator(IUnknown):  # IMMDeviceEnumerator
    _iid_ = GUID("{A95664D2-9614-4F35-A746-DE8DB63617E6}")
    _methods_ = [_m("EnumAudioEndpoints", _in(U), _in(U), _out(POINTER(Devices)))]


def program(pid):
    k = ctypes.windll.kernel32
    k.OpenProcess.restype = wintypes.HANDLE
    h = k.OpenProcess(0x1000, False, pid)
    if not h:
        return ""
    b, n = ctypes.create_unicode_buffer(1000), U(1000)
    ok = k.QueryFullProcessImageNameW(wintypes.HANDLE(h), 0, b, ctypes.byref(n))
    k.CloseHandle(wintypes.HANDLE(h))
    return b.value if ok else ""


def users():
    """Paths of the programs that take sound from any microphone now."""
    found, out = comtypes.CoCreateInstance(GUID("{BCDE0395-E52F-467C-8E3D-C4579291692E}"), Enumerator), set()
    devices = found.EnumAudioEndpoints(1, 1)  # microphones, active
    for i in range(devices.GetCount()):
        try:
            all_ = devices.Item(i).Activate(Manager._iid_, 23, None).QueryInterface(Manager).GetSessionEnumerator()
            for j in range(all_.GetCount()):
                s = all_.GetSession(j).QueryInterface(Session)
                if s.GetState() == 1:
                    out.add(program(s.GetProcessId()))
        except (OSError, comtypes.COMError):
            continue  # a device that was just unplugged
    return out - {""}


def others(paths, own):
    """Names of those the user can be talking to: not the Hub itself, nor what only passes the sound on."""
    names = set()
    for p in paths:
        if own and os.path.normcase(p) == os.path.normcase(own):
            continue
        n = os.path.splitext(os.path.basename(p))[0]
        if not any(x in os.path.normcase(p).replace(" ", "") for x in PASS):
            names.add(n)
    return sorted(names)


def watch(tell, own, look=users, pause=0.25):
    """tell([names]) at every change. Runs for ever, in a thread of its own."""
    comtypes.CoInitializeEx(comtypes.COINIT_MULTITHREADED)
    was = []
    while True:
        try:
            now = others(look(), own)
        except (OSError, comtypes.COMError):
            now = was
        if now != was:
            was = now
            tell(now)
        time.sleep(pause)


if __name__ == "__main__":
    t = time.perf_counter()
    x = users()
    print(x, others(x, ""), round((time.perf_counter() - t) * 1000), "ms")
