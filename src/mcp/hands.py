# The voice companion's hands (MCP over stdio): works the user's apps without taking their mouse, keyboard or focus.
# 1. Buttons, fields, lists and menus are operated inside the app (Windows UI Automation), also when it is behind other windows.
# 2. What an app draws itself is clicked and typed with messages to its window; the real pointer does not move.
# 3. Real mouse and keyboard ("mouse") only when nothing else works: in one short burst while the user has their hands off,
#    never into another window, stopped as soon as the user moves; then pointer and focus go back to where they were.
import base64
import ctypes
import difflib
import json
import os
import subprocess
import sys
import threading
import time
import zlib
from ctypes import wintypes as w

sys.coinit_flags = 0  # UI Automation wants a thread without windows of its own
import comtypes.client  # noqa: E402

U, K, G, D, S = (ctypes.WinDLL(n, use_last_error=True) for n in ("user32", "kernel32", "gdi32", "dwmapi", "shcore"))
for f, res, args in ((U.GetWindowDC, w.HDC, [w.HWND]), (U.GetDC, w.HDC, [w.HWND]), (U.ReleaseDC, ctypes.c_int, [w.HWND, w.HDC]), (U.PrintWindow, w.BOOL, [w.HWND, w.HDC, w.UINT]), (U.GetForegroundWindow, w.HWND, []),
                     (U.GetAncestor, w.HWND, [w.HWND, w.UINT]), (U.PostMessageW, w.BOOL, [w.HWND, w.UINT, w.WPARAM, w.LPARAM]), (U.ChildWindowFromPointEx, w.HWND, [w.HWND, w.POINT, w.UINT]), (G.SetStretchBltMode, ctypes.c_int, [w.HDC, ctypes.c_int]), (U.GetWindow, w.HWND, [w.HWND, w.UINT]), (U.MonitorFromWindow, w.HMONITOR, [w.HWND, w.DWORD]),
                     (G.CreateCompatibleDC, w.HDC, [w.HDC]), (G.CreateCompatibleBitmap, w.HBITMAP, [w.HDC, ctypes.c_int, ctypes.c_int]), (G.SelectObject, w.HGDIOBJ, [w.HDC, w.HGDIOBJ]), (G.DeleteObject, w.BOOL, [w.HGDIOBJ]), (G.DeleteDC, w.BOOL, [w.HDC]),
                     (G.StretchBlt, w.BOOL, [w.HDC] + [ctypes.c_int] * 4 + [w.HDC] + [ctypes.c_int] * 4 + [w.DWORD]), (G.GetDIBits, ctypes.c_int, [w.HDC, w.HBITMAP, w.UINT, w.UINT, ctypes.c_void_p, ctypes.c_void_p, w.UINT]),
                     (K.OpenProcess, w.HANDLE, [w.DWORD, w.BOOL, w.DWORD]), (U.SendMessageTimeoutW, ctypes.c_ssize_t, [w.HWND, w.UINT, w.WPARAM, w.LPARAM, w.UINT, w.UINT, ctypes.c_void_p])):
    f.restype, f.argtypes = res, args
WIDE = 1400  # pictures are scaled down to this
KINDS = {50000: "button", 50002: "checkbox", 50003: "combobox", 50004: "field", 50005: "link", 50006: "image", 50007: "item", 50008: "list", 50010: "menubar", 50011: "menuitem", 50013: "radio", 50015: "slider", 50016: "spinner",
         50018: "tabs", 50019: "tab", 50020: "text", 50023: "tree", 50024: "treeitem", 50025: "custom", 50026: "group", 50028: "grid", 50029: "row", 50030: "document", 50031: "splitbutton", 50032: "window", 50033: "pane", 50035: "header"}
PATTERNS = {"press": (30031, 10000), "set": (30043, 10002), "number": (30033, 10003), "toggle": (30041, 10015), "select": (30036, 10010), "expand": (30028, 10005), "legacy": (30090, 10018)}
NAME, TYPE, AID, ON, HIDDEN, RECT, VALUE, READONLY, CHECKED, PICKED, FOCUS = 30005, 30003, 30011, 30010, 30022, 30001, 30045, 30046, 30086, 30079, 30009


class Problem(Exception):
    pass


# ---------- windows ----------
def text_of(h):
    b = ctypes.create_unicode_buffer(400)
    U.GetWindowTextW(h, b, 400)
    return b.value


def class_of(h):
    b = ctypes.create_unicode_buffer(200)
    U.GetClassNameW(h, b, 200)
    return b.value


def program(h):
    pid = w.DWORD()
    U.GetWindowThreadProcessId(h, ctypes.byref(pid))
    p = K.OpenProcess(0x1000, False, pid.value)
    if not p:
        return ""
    b, n = ctypes.create_unicode_buffer(1000), w.DWORD(1000)
    ok = K.QueryFullProcessImageNameW(w.HANDLE(p), 0, b, ctypes.byref(n))
    K.CloseHandle(w.HANDLE(p))
    return os.path.splitext(os.path.basename(b.value))[0] if ok else ""


def rect(h):
    r = w.RECT()
    if D.DwmGetWindowAttribute(w.HWND(h), 9, ctypes.byref(r), 16):  # without the invisible border
        U.GetWindowRect(w.HWND(h), ctypes.byref(r))
    return r.left, r.top, r.right, r.bottom


def windows():
    out = []

    def each(h, _):
        cloaked = w.DWORD()
        D.DwmGetWindowAttribute(w.HWND(h), 14, ctypes.byref(cloaked), 4)
        if U.IsWindowVisible(h) and not cloaked.value and text_of(h) not in ("", "Claude Hub voice") and class_of(h) not in ("Progman", "WorkerW", "Shell_TrayWnd"):
            out.append(h)
        return True
    U.EnumWindows(ctypes.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)(each), 0)
    return out


def listing():
    front = U.GetForegroundWindow()
    return [{"window": h, "title": text_of(h)[:120], "program": program(h), **({"front": True} if h == front else {}), **({"minimized": True} if U.IsIconic(h) else {})} for h in windows()]


def pick(want):
    """A window by its number, or by a part of its title or program."""
    if want is None:
        raise Problem("which window? give its number or a part of its title")
    l = windows()
    if str(want).isdigit() and int(want) in l:
        return int(want)
    q = str(want).lower().strip()
    for test in (lambda h: text_of(h).lower() == q, lambda h: q in text_of(h).lower(), lambda h: q.replace(" ", "") in program(h).lower().replace(" ", "")):
        hit = [h for h in l if test(h)]
        if hit:
            return hit[0]
    raise Problem(f"no window matches {want!r}. Open windows: " + "; ".join(f"{h} {text_of(h)[:50]}" for h in l[:25]))


def front(h):
    """Give a window the focus although this program does not have it."""
    if U.GetForegroundWindow() == h:
        return True
    me, there = K.GetCurrentThreadId(), U.GetWindowThreadProcessId(w.HWND(U.GetForegroundWindow()), None)
    U.AttachThreadInput(me, there, True)
    try:
        if U.IsIconic(w.HWND(h)):
            U.ShowWindow(w.HWND(h), 9)
        U.BringWindowToTop(w.HWND(h))
        U.SetForegroundWindow(w.HWND(h))
    finally:
        U.AttachThreadInput(me, there, False)
    for _ in range(75):  # a busy app takes a moment
        if U.GetForegroundWindow() == h:
            return True
        time.sleep(0.02)
    return False


# ---------- pictures ----------
def png(width, height, bgra):
    import numpy as np
    a = np.frombuffer(bgra, np.uint8).reshape(height, width, 4)[:, :, 2::-1]
    raw = np.concatenate([np.zeros((height, 1), np.uint8), a.reshape(height, width * 3)], axis=1).tobytes()

    def part(kind, d):
        return len(d).to_bytes(4, "big") + kind + d + zlib.crc32(kind + d).to_bytes(4, "big")
    return b"\x89PNG\r\n\x1a\n" + part(b"IHDR", width.to_bytes(4, "big") + height.to_bytes(4, "big") + b"\x08\x02\0\0\0") + part(b"IDAT", zlib.compress(raw, 3)) + part(b"IEND", b"")


def stretched(h):
    """Windows enlarges old apps on a sharp monitor: they draw, and expect clicks, in their own smaller pixels."""
    x, y = w.UINT(), w.UINT()
    if S.GetDpiForMonitor(w.HMONITOR(U.MonitorFromWindow(h, 2)), 0, ctypes.byref(x), ctypes.byref(y)):
        return 1.0
    return max(1.0, x.value / (U.GetDpiForWindow(w.HWND(h)) or x.value))


scale = {}  # window -> (left, top, factor) of its last picture


def shoot(h, box=None):
    """A window (also behind others), or with h = 0 a part of the screen."""
    if h:
        r = w.RECT()
        U.GetWindowRect(w.HWND(h), ctypes.byref(r))
        box = (r.left, r.top, r.right, r.bottom)
    own = stretched(h) if h else 1.0
    x, y, wide, high = box[0], box[1], int((box[2] - box[0]) / own), int((box[3] - box[1]) / own)
    if wide <= 0 or high <= 0:
        raise Problem("the window has no size")
    k = max(1.0, wide / WIDE)
    sw, sh = int(wide / k), int(high / k)
    screen = U.GetDC(None)
    a, b = G.CreateCompatibleDC(screen), G.CreateCompatibleDC(screen)
    full, small = G.CreateCompatibleBitmap(screen, wide, high), G.CreateCompatibleBitmap(screen, sw, sh)
    G.SelectObject(a, full)
    G.SelectObject(b, small)
    try:
        if h:
            U.PrintWindow(h, a, 2)
        else:
            G.StretchBlt(a, 0, 0, wide, high, screen, x, y, wide, high, 0x00CC0020)
        G.SetStretchBltMode(b, 4)
        G.StretchBlt(b, 0, 0, sw, sh, a, 0, 0, wide, high, 0x00CC0020)
        head = (ctypes.c_uint32 * 10)(40, sw, (-sh) & 0xFFFFFFFF, 1 | 32 << 16, 0, 0, 0, 0, 0, 0)
        bits = ctypes.create_string_buffer(sw * sh * 4)
        G.GetDIBits(b, small, 0, sh, bits, head, 0)
    finally:
        for o in (full, small):
            G.DeleteObject(o)
        G.DeleteDC(a)
        G.DeleteDC(b)
        U.ReleaseDC(None, screen)
    scale[h] = (x, y, k * own)
    return {"type": "image", "mimeType": "image/png", "data": base64.b64encode(png(sw, sh, bits.raw)).decode()}


def monitors():
    out = []

    def each(m, _dc, r, _):
        out.append((r[0].left, r[0].top, r[0].right, r[0].bottom))
        return True
    U.EnumDisplayMonitors(None, None, ctypes.WINFUNCTYPE(w.BOOL, w.HMONITOR, w.HDC, ctypes.POINTER(w.RECT), w.LPARAM)(each), 0)
    return out


# ---------- controls ----------
def answers(e):
    """False for a control that fails on being asked anything: a few in Claude Hub while it redraws."""
    try:
        e.CachedControlType, e.CachedName
        return True
    except comtypes.COMError:
        return False


class Controls:
    def __init__(self):
        self.m = comtypes.client.GetModule("UIAutomationCore.dll")
        self.ui = comtypes.client.CreateObject("{e22ad333-b25f-460c-83d0-0581107395c9}", interface=self.m.IUIAutomation2)
        self.ui.ConnectionTimeout, self.ui.TransactionTimeout, self.ui.AutoSetFocus = 3000, 6000, False
        self.seen = {}  # window -> [element]
        self.want = self.ui.CreateCacheRequest()
        for p in [NAME, TYPE, AID, ON, HIDDEN, RECT, VALUE, READONLY, CHECKED, PICKED, FOCUS] + [v[0] for v in PATTERNS.values()]:
            self.want.AddProperty(p)

    def can(self, e):
        return [k for k, (p, _) in PATTERNS.items() if k != "legacy" and e.GetCachedPropertyValue(p) and not (k == "set" and e.GetCachedPropertyValue(READONLY))] or (["click"] if e.CachedName and e.GetCachedPropertyValue(FOCUS) and e.CachedControlType not in (50030, 50032, 50033) else [])

    def all(self, h):
        # An app that is redrawing answers "no subscribers" (0x80040201), Claude Hub while a chat is added for one: that is
        # no failure. Asked again for a few seconds, then read piece by piece, leaving out the parts that keep failing.
        for pause in (0.3, 0.8, 1.6, None):
            try:
                root = self.ui.ElementFromHandleBuildCache(w.HWND(h), self.want)
                found = root.FindAllBuildCache(4, self.ui.ControlViewCondition, self.want)
                self.seen[h] = [e for e in (found.GetElement(i) for i in range(min(found.Length, 3000))) if answers(e)]
                return self.seen[h]
            except comtypes.COMError:
                if pause is None:
                    break
                time.sleep(pause)
        self.seen[h] = [e for e in self.walk(h) if answers(e)]
        return self.seen[h]

    def walk(self, h):
        """The same controls in the same order, asked level by level."""
        out, end = [], time.time() + 8
        todo = [self.ui.ElementFromHandleBuildCache(w.HWND(h), self.want)]
        first = True
        while todo and len(out) < 3000 and time.time() < end:
            e = todo.pop()
            if not first:
                out.append(e)
            try:
                kids = e.FindAllBuildCache(2, self.ui.ControlViewCondition, self.want)
                todo += [kids.GetElement(i) for i in range(kids.Length - 1, -1, -1)]
            except comtypes.COMError:
                if first:
                    raise
            first = False
        return out

    def line(self, i, e):
        can, value = self.can(e), e.GetCachedPropertyValue(VALUE)
        kind, name = KINDS.get(e.CachedControlType, "other"), (e.CachedName or "").strip().replace("\n", " ")
        if not can and (kind not in ("text", "document") or not name):
            return None
        s = f'{i} {kind} "{name[:90]}"'
        if e.CachedAutomationId and not name:
            s += f" ({e.CachedAutomationId[:40]})"
        if value and value != name:
            s += f" = {str(value)[:200]!r}"
        if "toggle" in can:
            s += [" off", " on", " partly"][e.GetCachedPropertyValue(CHECKED)]
        if e.GetCachedPropertyValue(PICKED) is True:
            s += " selected"
        if not e.CachedIsEnabled:
            s += " disabled"
        return s + (" {" + ",".join(can) + "}" if can else "")

    def describe(self, h, find="", limit=160):
        out, n = [], 0
        for i, e in enumerate(self.all(h)):
            try:
                s = None if e.CachedIsOffscreen and not find else self.line(i, e)
            except comtypes.COMError:  # this one control went away or does not answer: the others still count
                s = None
            if s and (not find or find.lower() in s.lower()):
                n += 1
                if n <= limit:
                    out.append(s)
        return out + ([f"... {n - limit} more: look again with find"] if n > limit else [])

    def get(self, h, want):
        """By the number from the last look, or by name."""
        if h not in self.seen or not str(want).isdigit():
            self.all(h)
        l = self.seen[h]
        if isinstance(want, int) or (str(want).isdigit() and not any((e.CachedName or "") == str(want) for e in l)):
            if int(want) >= len(l):
                raise Problem(f"there is no control {want}")
            return l[int(want)]
        q, names = str(want).strip().lower(), [((e.CachedName or "").strip().lower(), (e.CachedAutomationId or "").lower(), e) for e in l]
        for test in (lambda n, a: n == q, lambda n, a: a == q, lambda n, a: q in n):
            hit = [e for n, a, e in names if test(n, a) and self.can(e)]
            if hit:
                return hit[0]
        near = difflib.get_close_matches(q, [n for n, _, e in names if n and self.can(e)], 6, 0.4)
        raise Problem(f"no control is called {want!r}" + (f"; close: {', '.join(near)}" if near else ""))

    def pattern(self, e, key):
        name = {"press": "Invoke", "set": "Value", "number": "RangeValue", "toggle": "Toggle", "select": "SelectionItem", "expand": "ExpandCollapse", "legacy": "LegacyIAccessible"}[key]
        p = e.GetCurrentPattern(PATTERNS[key][1])
        return p.QueryInterface(getattr(self.m, f"IUIAutomation{name}Pattern")) if p else None

    def press(self, e):
        if self.can(e) == ["click"]:
            raise Problem("this control cannot be pressed from the inside: use at with its name")
        for key, act in (("press", "Invoke"), ("select", "Select"), ("toggle", "Toggle")):
            p = self.pattern(e, key)
            if p:
                return getattr(p, act)()
        p = self.pattern(e, "expand")
        if p:
            return p.Collapse() if p.CurrentExpandCollapseState == 1 else p.Expand()
        p = self.pattern(e, "legacy")
        if not p or not p.CurrentDefaultAction:
            raise Problem("this control cannot be pressed from the inside: click it with at")
        p.DoDefaultAction()

    def set(self, e, value, add=False):
        p = self.pattern(e, "set")
        if p and not p.CurrentIsReadOnly:
            p.SetValue((p.CurrentValue or "") + value if add else value)
            return
        p = self.pattern(e, "number")
        if p:
            return p.SetValue(float(value))
        raise Problem("this control takes no text from the inside: click it with at, then use type")


# ---------- messages to a window: no pointer, no focus ----------
KEYS = {"enter": 13, "return": 13, "tab": 9, "esc": 27, "escape": 27, "space": 32, "backspace": 8, "delete": 46, "del": 46, "insert": 45, "home": 36, "end": 35, "pageup": 33, "pagedown": 34, "left": 37, "up": 38, "right": 39, "down": 40,
        "ctrl": 17, "control": 17, "shift": 16, "alt": 18, "win": 91, "windows": 91, "plus": 187, "minus": 189, "comma": 188, "period": 190, **{f"f{i}": 111 + i for i in range(1, 25)}}


def key(name):
    n = name.strip().lower()
    if n in KEYS:
        return KEYS[n]
    if len(n) == 1:
        v = U.VkKeyScanW(ord(n)) & 0xFF
        if v != 0xFF:
            return v
    raise Problem(f"unknown key {name!r}")


def screen_point(h, at, controls):
    if isinstance(at, (list, tuple)):
        x, y, k = scale.get(h) or (*rect(h)[:2], 1.0)
        return int(x + at[0] * k), int(y + at[1] * k)
    r = controls.get(h, at).CurrentBoundingRectangle
    return (r.left + r.right) // 2, (r.top + r.bottom) // 2


def deepest(h, x, y):
    while True:
        p = w.POINT(x, y)
        U.ScreenToClient(w.HWND(h), ctypes.byref(p))
        c = U.ChildWindowFromPointEx(h, p, 1)
        if not c or c == h:
            k = stretched(h)
            return h, int(p.x / k) & 0xFFFF | (int(p.y / k) & 0xFFFF) << 16
        h = c


typing = {}  # window -> the part of it that was clicked last


def post_click(h, x, y, right=False, times=1):
    c, p = deepest(h, x, y)
    typing[h] = c
    down, up, held = (0x204, 0x205, 2) if right else (0x201, 0x202, 1)
    U.PostMessageW(c, 0x200, 0, p)
    for i in range(times):
        U.PostMessageW(c, down if i == 0 else down + 2, held, p)
        time.sleep(0.03)
        U.PostMessageW(c, up, 0, p)


def post_text(h, text):
    c = typing.get(h) or h
    for ch in text.replace("\r\n", "\n"):
        for unit in ch.encode("utf-16-le")[::2] and [int.from_bytes(ch.encode("utf-16-le")[i:i + 2], "little") for i in range(0, len(ch.encode("utf-16-le")), 2)]:
            U.PostMessageW(c, 0x102, 13 if unit == 10 else unit, 1)
        time.sleep(0.002)


def post_key(h, combo):
    names = [n for n in combo.split("+") if n.strip()] or ["plus"]
    if len(names) > 1:
        raise Problem("a key together with ctrl, alt or shift does not reach a window in the background: press the menu item or button for it, or use the mouse tool")
    c, v = typing.get(h) or h, key(names[0])
    code = U.MapVirtualKeyW(v, 0) << 16 | 1
    U.PostMessageW(c, 0x100, v, code)
    U.PostMessageW(c, 0x101, v, code | 0xC0000000)


# ---------- the real mouse and keyboard ----------
class MI(ctypes.Structure):
    _fields_ = [("dx", w.LONG), ("dy", w.LONG), ("data", w.DWORD), ("flags", w.DWORD), ("time", w.DWORD), ("extra", ctypes.c_size_t)]


class KI(ctypes.Structure):
    _fields_ = [("vk", w.WORD), ("scan", w.WORD), ("flags", w.DWORD), ("time", w.DWORD), ("extra", ctypes.c_size_t)]


class IN(ctypes.Structure):
    class _U(ctypes.Union):
        _fields_ = [("mi", MI), ("ki", KI)]
    _anonymous_ = ("u",)
    _fields_ = [("type", w.DWORD), ("u", _U)]


def send(events):
    a = (IN * len(events))(*events)
    if U.SendInput(len(events), a, ctypes.sizeof(IN)) != len(events):
        raise Problem("Windows refused the input (a program with administrator rights, or the lock screen, is in front)")


def mouse_event(flags, data=0):
    return IN(type=0, mi=MI(0, 0, data & 0xFFFFFFFF, flags, 0, 0))


def key_events(combo):
    v = [key(n) for n in combo.split("+") if n.strip()] or [187]
    ext = lambda k: 1 if k in (33, 34, 35, 36, 37, 38, 39, 40, 45, 46, 91) else 0  # noqa: E731
    return [IN(type=1, ki=KI(k, 0, ext(k), 0, 0)) for k in v] + [IN(type=1, ki=KI(k, 0, ext(k) | 2, 0, 0)) for k in reversed(v)]


def cursor():
    p = w.POINT()
    U.GetCursorPos(ctypes.byref(p))
    return p.x, p.y


def idle():
    class L(ctypes.Structure):
        _fields_ = [("size", w.UINT), ("time", w.DWORD)]
    l = L(8)
    U.GetLastInputInfo(ctypes.byref(l))
    return ((K.GetTickCount() - l.time) & 0xFFFFFFFF) / 1000


def burst(h, steps, controls, wait=12, rest=1.2):
    """Everything in one go, only while the user has their hands off, and only into this window."""
    end = time.time() + wait
    while idle() < rest or any(U.GetAsyncKeyState(k) & 0x8000 for k in (1, 2, 16, 17, 18)):
        if time.time() > end:
            raise Problem("the user is using the mouse or keyboard right now: nothing was done. Ask them to let go for a moment, then try again")
        time.sleep(0.1)
    was, home, done = U.GetForegroundWindow(), cursor(), 0
    place = home
    try:
        if not front(h):
            raise Problem("the window did not come to the front: nothing was done")
        for s in steps:
            if U.GetAncestor(U.GetForegroundWindow(), 3) != U.GetAncestor(h, 3):
                raise Problem(f"another window came to the front: stopped after {done} steps")
            if cursor() != place:
                raise Problem(f"the user took the mouse back: stopped after {done} steps")
            if "at" in s or "drag" in s:
                x, y = screen_point(h, s.get("at") or s["drag"][0], controls)
                over = U.GetAncestor(U.WindowFromPoint(w.POINT(x, y)), 3)
                if over != U.GetAncestor(h, 3):
                    raise Problem(f"that spot is covered by another window: stopped after {done} steps")
                U.SetCursorPos(x, y)
                time.sleep(0.03)
                if "drag" in s:
                    send([mouse_event(2)])
                    x2, y2 = screen_point(h, s["drag"][1], controls)
                    for i in range(1, 11):
                        U.SetCursorPos(x + (x2 - x) * i // 10, y + (y2 - y) * i // 10)
                        time.sleep(0.015)
                    send([mouse_event(4)])
                elif "scroll" in s:
                    send([mouse_event(0x800, int(-120 * float(s["scroll"])))])
                else:
                    r = s.get("right")
                    send([mouse_event(8 if r else 2), mouse_event(16 if r else 4)] * (2 if s.get("double") else 1))
                place = cursor()
            if "type" in s:
                ev = []
                for ch in str(s["type"]).replace("\r\n", "\n"):
                    if ch == "\n":
                        ev += key_events("enter")
                        continue
                    b = ch.encode("utf-16-le")
                    ev += [IN(type=1, ki=KI(0, int.from_bytes(b[i:i + 2], "little"), 4 | up, 0, 0)) for i in range(0, len(b), 2) for up in (0, 2)]
                send(ev)  # in one piece: keys of the user cannot get in between
            if "keys" in s:
                send(key_events(s["keys"]))
            done += 1
            time.sleep(float(s.get("wait", 0.12)))
    finally:
        if cursor() == place:
            U.SetCursorPos(*home)
        if was and was != h and U.IsWindow(w.HWND(was)) and U.GetForegroundWindow() == h:
            front(was)
    return f"{done} steps done; pointer and focus are back where they were"


# ---------- starting apps ----------
apps = []


def installed():
    global apps
    try:
        r = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | ConvertTo-Json -Compress"], capture_output=True, timeout=60, creationflags=0x08000000)
        apps = [(a["Name"], a["AppID"]) for a in json.loads(r.stdout.decode("utf-8", "replace"))]
    except (OSError, ValueError, subprocess.SubprocessError):
        pass


def find_app(name):
    q = name.lower().strip()
    if not apps:
        installed()
    for test in (lambda n: n == q, lambda n: n.startswith(q), lambda n: q in n):
        hit = sorted((a for a in apps if test(a[0].lower())), key=lambda a: len(a[0]))
        if hit:
            return hit[0]
    near = difflib.get_close_matches(q, [a[0].lower() for a in apps], 1, 0.7)
    if near:
        return next(a for a in apps if a[0].lower() == near[0])
    raise Problem(f"no installed app is called {name!r}")


class Hands:
    def __init__(self):
        self.c = Controls()

    def look(self, a):
        if a.get("screen") is not None and a.get("screen") is not False:
            m = monitors()
            n = int(a["screen"]) if not isinstance(a["screen"], bool) else 0
            if n >= len(m):
                raise Problem(f"there are {len(m)} monitors, counted from 0")
            return [f"monitor {n} of {len(m)}", shoot(0, m[n])]
        if a.get("window") is None:
            return [json.dumps(listing(), ensure_ascii=False)]
        h = pick(a["window"])
        self.awake(h)
        out = [f"window {h} {text_of(h)!r}"]
        if a.get("picture") != "only":
            l = self.c.describe(h, a.get("find") or "")
            out.append("\n".join(l) if l else "no controls to operate from the inside: use picture, then at")
        if a.get("picture"):
            out.append(shoot(h))
        return out

    def awake(self, h):  # a minimized app draws and answers nothing: shown again behind the others, without the focus
        if U.IsIconic(w.HWND(h)):
            was = U.GetForegroundWindow()
            U.ShowWindow(w.HWND(h), 4)
            time.sleep(0.3)
            if was and U.GetForegroundWindow() == h:
                front(was)

    def open(self, a):
        name = str(a.get("app") or "").strip()
        q = name.lower().replace(" ", "")
        have = [h for h in windows() if q and (q in text_of(h).lower().replace(" ", "") and len(text_of(h)) < len(name) + 12 or q == program(h).lower().replace(" ", ""))]
        if have and not a.get("another"):
            shown = front(have[0])
            return ["it was open already" + (", now in front" if shown else "")] + self.look({"window": have[0]})
        label, app = find_app(name)
        before = set(windows())
        subprocess.Popen(["explorer.exe", "shell:AppsFolder\\" + app], creationflags=0x08000000)
        end = time.time() + 15
        while time.time() < end:
            time.sleep(0.15)
            new = [h for h in windows() if h not in before]
            best = [h for h in new if any(x in (text_of(h) + program(h)).lower().replace(" ", "") for x in (q, label.lower().replace(" ", "")))] or (new if time.time() > end - 11 else [])
            if best:
                time.sleep(0.5)
                return [f"{label} is open. Do not open it again."] + self.look({"window": best[0]})
        return [f"{label} was started, but shows no new window yet. Do not start it again: look at the windows first."]

    def do(self, a):
        h = pick(a.get("window"))
        self.awake(h)
        was, steps, done = U.GetForegroundWindow(), a.get("steps") or [], 0
        try:
            for s in steps:
                if "press" in s:
                    self.c.press(self.c.get(h, s["press"]))
                elif "into" in s:
                    self.c.set(self.c.get(h, s["into"]), str(s.get("text", "")), bool(s.get("add")))
                elif "at" in s:
                    post_click(h, *screen_point(h, s["at"], self.c), bool(s.get("right")), 2 if s.get("double") else 1)
                    time.sleep(0.1)
                    if "type" in s:
                        post_text(h, str(s["type"]))
                elif "type" in s:
                    post_text(h, str(s["type"]))
                elif "key" in s:
                    post_key(h, str(s["key"]))
                else:
                    raise Problem(f"unknown step {json.dumps(s)}")
                done += 1
                time.sleep(float(s.get("wait", 0.05)))
        except (Problem, comtypes.COMError, OSError) as e:
            why = str(e) if isinstance(e, Problem) else "the app refused it"
            raise Problem(f"step {done + 1} of {len(steps)} failed ({json.dumps(steps[done], ensure_ascii=False)[:150]}): {why}. The {done} steps before it are done: do not repeat them.") from e
        finally:
            if was and was != h and U.GetForegroundWindow() == h:
                front(was)  # some apps jump to the front when they are operated
        time.sleep(0.25)
        out = [f"{done} steps done. The window now:"]
        if not U.IsWindow(w.HWND(h)):
            return [f"{done} steps done. The window is closed."]
        return out + self.look({"window": h, "picture": a.get("picture"), "find": a.get("find")})

    def mouse(self, a):
        h = pick(a.get("window"))
        r = burst(h, a.get("steps") or [], self.c)
        time.sleep(0.2)
        return [r] + (self.look({"window": h, "picture": "only"}) if U.IsWindow(w.HWND(h)) else [])


STR, OBJ = {"type": "string"}, lambda p, r=(): {"type": "object", "properties": p, "required": list(r)}
WIN = {"type": ["string", "integer"], "description": "Its number, or a part of its title or program name."}
AT = {"description": "[x, y] in the last picture of this window, or the number or name of a control."}
TOOLS = [
    {"name": "open", "description": "Open an app, or bring it to the front when it is open already. Returns its window number and controls. Call it once.", "inputSchema": OBJ({"app": {"type": "string", "description": "Name as in the Start menu."}, "another": {"type": "boolean", "description": "A second window of an app that is open."}}, ["app"])},
    {"name": "look", "description": "Without arguments: the open windows. With window: its controls, one per line: number, kind, \"name\", value, {what it can do; click: only with at}. picture: also a picture of the window, even when it is behind others (\"only\": just the picture). screen: a picture of one monitor (0, 1, ...). Changes nothing.", "inputSchema": OBJ({"window": WIN, "find": {"type": "string", "description": "Only controls with this in their line."}, "picture": {"type": ["boolean", "string"]}, "screen": {"type": "integer"}})},
    {"name": "do", "description": "Operate an app in the background: the user's mouse, keyboard and focus are not touched. Give all steps at once. Steps: {\"press\": control} button, menu item, checkbox, tab, list item; {\"into\": control, \"text\": \"...\", \"add\": true} fill in a field (add: keep what is there); {\"at\": [x, y], \"double\": true, \"right\": true, \"type\": \"...\"} click a spot of the picture, then type there; {\"type\": \"...\"} type where was clicked last; {\"key\": \"enter\"} one key. \"wait\": seconds after a step. A control is its number from the last look or its name. Returns the window as it is afterwards: read there whether it worked.", "inputSchema": OBJ({"window": WIN, "steps": {"type": "array", "items": {"type": "object"}}, "picture": {"type": ["boolean", "string"]}, "find": STR}, ["window", "steps"])},
    {"name": "mouse", "description": "LAST CHOICE, after do has failed: the user's real mouse and keyboard, for a second or two. It waits until their hands are off, does all steps in one go and puts the pointer and focus back. Steps: {\"at\": spot, \"double\", \"right\"}, {\"drag\": [spot, spot]}, {\"at\": spot, \"scroll\": 3}, {\"type\": \"...\"}, {\"keys\": \"ctrl+s\"}. Tell the user first that you need the mouse for a moment.", "inputSchema": OBJ({"window": WIN, "steps": {"type": "array", "items": {"type": "object"}}, "why": {"type": "string", "description": "What failed with do."}}, ["window", "steps", "why"])},
]
for t in TOOLS:
    t["annotations"] = {"readOnlyHint": t["name"] == "look"}


def serve():
    lock, hands = threading.Lock(), None

    def out(o):
        with lock:
            sys.stdout.write(json.dumps(o) + "\n")
            sys.stdout.flush()
    threading.Thread(target=installed, daemon=True).start()
    for line in sys.stdin:
        try:
            m = json.loads(line)
        except ValueError:
            continue
        if m.get("id") is None:
            continue
        method, p, r = m.get("method"), m.get("params") or {}, None
        if method == "initialize":
            r = {"protocolVersion": p.get("protocolVersion") or "2024-11-05", "capabilities": {"tools": {}}, "serverInfo": {"name": "claude-hub-hands", "version": "1.0.0"}}
        elif method == "tools/list":
            r = {"tools": TOOLS}
        elif method == "ping":
            r = {}
        elif method == "tools/call":
            try:
                hands = hands or Hands()
                if p.get("name") not in [t["name"] for t in TOOLS]:
                    raise Problem("unknown tool")
                l = getattr(hands, p["name"])(p.get("arguments") or {})
                r = {"content": [{"type": "text", "text": x} if isinstance(x, str) else x for x in l]}
            except Problem as e:
                r = {"content": [{"type": "text", "text": str(e)}], "isError": True}
            except Exception as e:  # noqa: BLE001 - one app that does not answer must not end her hands
                r = {"content": [{"type": "text", "text": "the app did not answer: " + repr(e)[:300]}], "isError": True}
        out({"jsonrpc": "2.0", "id": m["id"], "result": r} if r is not None else {"jsonrpc": "2.0", "id": m["id"], "error": {"code": -32601, "message": "method not found"}})


try:
    U.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))  # real pixels on every monitor
except AttributeError:
    pass
if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")
    serve()
