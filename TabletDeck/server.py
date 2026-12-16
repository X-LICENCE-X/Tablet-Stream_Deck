"""Tablet Deck server: serves the button grid and runs actions on this Windows PC.

Standard library only. Run:  py server.py            (localhost only - use with USB/adb)
                             py server.py --lan      (also reachable over Wi-Fi, token required)
"""
import ctypes
import json
import re
import urllib.error
import urllib.parse
import urllib.request
import os
import secrets
import subprocess
import sys
import threading
import time
import webbrowser
import winreg
from ctypes import wintypes
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from obs import OBS, OBSError

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
CONFIG = ROOT / "config.json"
EXAMPLE_CONFIG = ROOT / "config.example.json"
BACKUPS = ROOT / "backups"
APK = ROOT / "android" / "TabletDeck.apk"
PORT = 8765
APP_PACKAGE = "com.tabletdeck.app"
VERSION = "1.0"

# --------------------------------------------------------------------------- keyboard (SendInput)

user32 = ctypes.WinDLL("user32", use_last_error=True)
ULONG_PTR = ctypes.c_size_t

KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004
INPUT_KEYBOARD = 1


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("mouseData", wintypes.DWORD),
                ("dwFlags", wintypes.DWORD), ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [("wVk", wintypes.WORD), ("wScan", wintypes.WORD), ("dwFlags", wintypes.DWORD),
                ("time", wintypes.DWORD), ("dwExtraInfo", ULONG_PTR)]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [("uMsg", wintypes.DWORD), ("wParamL", wintypes.WORD), ("wParamH", wintypes.WORD)]


class _INPUTUNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _anonymous_ = ("u",)
    _fields_ = [("type", wintypes.DWORD), ("u", _INPUTUNION)]


user32.SendInput.argtypes = (wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int)
user32.SendInput.restype = wintypes.UINT
user32.VkKeyScanW.argtypes = (wintypes.WCHAR,)
user32.VkKeyScanW.restype = ctypes.c_short

VK = {
    "backspace": 0x08, "tab": 0x09, "enter": 0x0D, "return": 0x0D, "shift": 0x10, "ctrl": 0x11,
    "control": 0x11, "alt": 0x12, "pause": 0x13, "capslock": 0x14, "esc": 0x1B, "escape": 0x1B,
    "space": 0x20, "pageup": 0x21, "pagedown": 0x22, "end": 0x23, "home": 0x24, "left": 0x25,
    "up": 0x26, "right": 0x27, "down": 0x28, "printscreen": 0x2C, "insert": 0x2D, "delete": 0x2E,
    "win": 0x5B, "windows": 0x5B, "menu": 0x5D, "numlock": 0x90, "scrolllock": 0x91,
    "volume_mute": 0xAD, "volume_down": 0xAE, "volume_up": 0xAF, "media_next": 0xB0,
    "media_prev": 0xB1, "media_stop": 0xB2, "media_play_pause": 0xB3,
    "lshift": 0xA0, "rshift": 0xA1, "lctrl": 0xA2, "rctrl": 0xA3, "lalt": 0xA4, "ralt": 0xA5,
    "num0": 0x60, "num1": 0x61, "num2": 0x62, "num3": 0x63, "num4": 0x64, "num5": 0x65,
    "num6": 0x66, "num7": 0x67, "num8": 0x68, "num9": 0x69, "multiply": 0x6A, "add": 0x6B,
    "subtract": 0x6D, "decimal": 0x6E, "divide": 0x6F,
}
VK.update({f"f{i}": 0x6F + i for i in range(1, 25)})
EXTENDED = {0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D, 0x2E, 0x5B, 0x5D,
            0x6F, 0x90, 0xA3, 0xA5, 0xAD, 0xAE, 0xAF, 0xB0, 0xB1, 0xB2, 0xB3}


def _vk_for(name: str) -> int:
    key = name.strip().lower()
    if key in VK:
        return VK[key]
    if len(key) == 1:
        if key.isalnum():
            return ord(key.upper())
        scan = user32.VkKeyScanW(key)
        if scan != -1:
            return scan & 0xFF
    raise ValueError(f"Unknown key: {name!r}")


def _key_input(vk=0, scan=0, flags=0) -> INPUT:
    inp = INPUT(type=INPUT_KEYBOARD)
    inp.ki = KEYBDINPUT(wVk=vk, wScan=scan, dwFlags=flags, time=0, dwExtraInfo=0)
    return inp


def _send(inputs):
    arr = (INPUT * len(inputs))(*inputs)
    if user32.SendInput(len(inputs), arr, ctypes.sizeof(INPUT)) != len(inputs):
        raise OSError(f"SendInput failed (error {ctypes.get_last_error()})")


def send_hotkey(combo: str):
    """Press a combo like 'ctrl+shift+m' or 'media_play_pause' (all down, then all up)."""
    vks = [_vk_for(k) for k in combo.split("+") if k.strip()]
    down = [_key_input(vk, flags=KEYEVENTF_EXTENDEDKEY if vk in EXTENDED else 0) for vk in vks]
    up = [_key_input(vk, flags=KEYEVENTF_KEYUP | (KEYEVENTF_EXTENDEDKEY if vk in EXTENDED else 0))
          for vk in reversed(vks)]
    _send(down + up)


def type_text(text: str):
    inputs = []
    data = text.encode("utf-16-le")
    for i in range(0, len(data), 2):  # UTF-16 code units (emoji become surrogate pairs)
        code = int.from_bytes(data[i:i + 2], "little")
        if code == 0x0A:  # newline -> Enter
            vk = VK["enter"]
            inputs += [_key_input(vk), _key_input(vk, flags=KEYEVENTF_KEYUP)]
            continue
        inputs += [_key_input(scan=code, flags=KEYEVENTF_UNICODE),
                   _key_input(scan=code, flags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)]
    if inputs:
        _send(inputs)


# --------------------------------------------------------------------------- actions

CREATE_NO_WINDOW = 0x08000000


class WinHelper:
    """Talks to winhelper.ps1 (kept running): speaker/mic mute, volume, and Windows media controls."""

    def __init__(self):
        self.proc = None
        self.lock = threading.Lock()

    def _start(self):
        self.proc = subprocess.Popen(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ROOT / "winhelper.ps1")],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, encoding="utf-8", bufsize=1, creationflags=CREATE_NO_WINDOW)
        ready = self.proc.stdout.readline()
        if not ready:
            raise OSError("winhelper.ps1 failed to start")

    def _kill(self):
        if self.proc:
            try:
                self.proc.kill()
            except OSError:
                pass
        self.proc = None

    def call(self, cmd, value=None, **extra):
        with self.lock:
            for attempt in (1, 2):
                try:
                    if not self.proc or self.proc.poll() is not None:
                        self._start()
                    self.proc.stdin.write(json.dumps({"cmd": cmd, "value": value, **extra}) + "\n")
                    self.proc.stdin.flush()
                    line = self.proc.stdout.readline()
                    if not line:
                        raise OSError("winhelper.ps1 exited")
                    res = json.loads(line)
                    if not res.get("ok"):
                        raise RuntimeError(res.get("error") or "helper error")
                    return res
                except (OSError, ValueError):
                    self._kill()
                    if attempt == 2:
                        raise


helper = WinHelper()
obs = OBS()

AUDIO_COMMANDS = {
    "toggle_mic_mute": ("toggle_mic_mute", None), "mic_mute": ("set_mic_mute", True),
    "mic_unmute": ("set_mic_mute", False), "toggle_mute": ("toggle_mute", None),
    "mute": ("set_mute", True), "unmute": ("set_mute", False),
}
MEDIA_KEYS = {"play_pause": "media_play_pause", "next": "media_next", "previous": "media_prev"}
THEME_KEY = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize"


def dark_mode_on():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, THEME_KEY) as k:
            return winreg.QueryValueEx(k, "AppsUseLightTheme")[0] == 0
    except OSError:
        return False


def set_dark_mode(on: bool):
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, THEME_KEY, 0, winreg.KEY_SET_VALUE) as k:
        for name in ("AppsUseLightTheme", "SystemUsesLightTheme"):
            winreg.SetValueEx(k, name, 0, winreg.REG_DWORD, 0 if on else 1)


def run_action(action: dict):
    kind = action.get("type")
    if kind == "audio":
        cmd = action["command"]
        if cmd in AUDIO_COMMANDS:
            helper.call(*AUDIO_COMMANDS[cmd])
        elif cmd == "volume_up":
            helper.call("change_volume", action.get("step", 5))
        elif cmd == "volume_down":
            helper.call("change_volume", -action.get("step", 5))
        elif cmd == "set_volume":
            helper.call("set_volume", action["value"])
        else:
            raise ValueError(f"Unknown audio command: {cmd!r}")
    elif kind == "media":
        cmd = action["command"]
        target = (action.get("target") or media_target()).lower()  # a button can name its app
        handled = False
        try:
            handled = helper.call("media", cmd, target=target).get("handled")
        except (OSError, RuntimeError):
            pass
        if not handled:
            if target != "all":
                # Media keys would control whatever else is playing (e.g. a video), so don't.
                raise RuntimeError(f"{target.capitalize()} isn't open")
            if cmd in MEDIA_KEYS:  # no media app reporting to Windows: fall back to media keys
                send_hotkey(MEDIA_KEYS[cmd])
    elif kind == "obs":
        obs.request(action["request"], action.get("data") or None)
    elif kind == "discord":
        # Presses Discord's own buttons (works while a game is focused; no Discord keybinds needed).
        cmd = action.get("command")
        names = {"mute": "Mute", "deafen": "Deafen"}
        if cmd in names:
            helper.call("discord_toggle", names[cmd])
        elif cmd == "screenshare":
            helper.call("discord_screenshare", action.get("screen") or "Screen 1")
        else:
            raise ValueError(f"unknown Discord command {cmd!r}")
    elif kind == "audio_device":
        helper.call("set_default", action["id"])
    elif kind == "theme":
        set_dark_mode(not dark_mode_on() if action.get("command", "toggle") == "toggle"
                      else action["command"] == "dark")
    elif kind == "hotkey":
        send_hotkey(action["keys"])
    elif kind == "text":
        type_text(action["text"])
    elif kind == "launch":
        target = os.path.expandvars(action["target"])
        args = action.get("args")
        if args:
            subprocess.Popen([target, *args], cwd=action.get("cwd"))
        else:
            os.startfile(target)  # works for exes, files, folders, shell: URIs
    elif kind == "url":
        webbrowser.open(action["url"])
    elif kind == "powershell":
        subprocess.Popen(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass",
                          "-Command", action["command"]],
                         creationflags=0 if action.get("show") else CREATE_NO_WINDOW)
    elif kind == "multi":
        for step in action["steps"]:
            run_action(step)
            time.sleep(action.get("delay_ms", 50) / 1000)
    elif kind == "delay":
        time.sleep(action.get("ms", 100) / 1000)
    elif kind in (None, "page", "back"):
        pass  # handled by the tablet
    else:
        raise ValueError(f"Unknown action type: {kind!r}")


# --------------------------------------------------------------------------- config

_config_lock = threading.Lock()
_config_cache = {"mtime": None, "data": None}


def ensure_config():
    """First run: start from the example layout."""
    if not CONFIG.exists():
        CONFIG.write_bytes(EXAMPLE_CONFIG.read_bytes())
        print("  created config.json from config.example.json")


def load_config():
    with _config_lock:
        mtime = CONFIG.stat().st_mtime
        if _config_cache["mtime"] != mtime:
            with open(CONFIG, encoding="utf-8") as f:
                _config_cache["data"] = json.load(f)
            _config_cache["mtime"] = mtime
        return _config_cache["data"]


def find_button(cfg, page_id, index):
    for page in cfg["pages"]:
        if page["id"] == page_id:
            return page["buttons"][index]
    raise KeyError(page_id)


def validate_config(cfg):
    if not isinstance(cfg, dict) or not isinstance(cfg.get("pages"), list) or not cfg["pages"]:
        raise ValueError("config needs at least one page")
    ids = set()
    for page in cfg["pages"]:
        if not isinstance(page, dict) or not isinstance(page.get("id"), str) or not page["id"]:
            raise ValueError("every page needs an id")
        if page["id"] in ids:
            raise ValueError(f"two pages are called {page['id']!r}")
        ids.add(page["id"])
        if not isinstance(page.get("buttons"), list):
            raise ValueError(f"page {page['id']!r} has no buttons list")
        for b in page["buttons"]:
            if not isinstance(b, dict):
                raise ValueError(f"page {page['id']!r} has a bad button")


def media_target(cfg=None):
    """Which app the media buttons control: "all" (whatever Windows says is playing) or an app name."""
    return ((cfg or load_config()).get("media_target") or "all").lower()


def save_config(cfg):
    """Write config.json, keeping the previous version in backups/ (last 30)."""
    validate_config(cfg)
    BACKUPS.mkdir(exist_ok=True)
    if CONFIG.exists():
        stamp = time.strftime("%Y%m%d-%H%M%S")
        (BACKUPS / f"config-{stamp}.json").write_bytes(CONFIG.read_bytes())
        for old in sorted(BACKUPS.glob("config-*.json"))[:-30]:
            old.unlink()
    tmp = CONFIG.with_suffix(".tmp")
    tmp.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, CONFIG)


_state_lock = threading.Lock()
_state_cache = {"time": 0.0, "data": None}


def referenced_states(cfg):
    keys, displays = set(), set()
    for page in cfg["pages"]:
        for b in page["buttons"]:
            if b.get("state"):
                keys.add(b["state"])
            if b.get("display"):
                displays.add(b["display"])
    return keys, displays


def collect_state():
    """Everything the tablet needs to light up buttons. Cached briefly; the tablet polls ~1/s."""
    with _state_lock:
        if time.time() - _state_cache["time"] < 0.35 and _state_cache["data"]:
            return _state_cache["data"]
        cfg = load_config()
        keys, displays = referenced_states(cfg)
        states = {}
        out = {"states": states, "media_target": media_target(cfg)}

        if any(k in ("mic_muted", "pc_muted", "media_playing") for k in keys) or displays:
            try:
                w = helper.call("state", target=out["media_target"])["state"]
                states.update(mic_muted=w["mic_muted"], pc_muted=w["muted"],
                              media_playing=bool(w.get("media") and w["media"].get("playing")))
                out.update(volume=w["volume"], media=w.get("media"))
            except (OSError, RuntimeError, KeyError) as e:
                out["helper_error"] = str(e)

        if any(k.startswith("discord_") for k in keys):
            try:
                d = helper.call("discord_state").get("discord") or {}
                states.update(discord_muted=bool(d.get("muted")), discord_deafened=bool(d.get("deafened")),
                              discord_in_voice=bool(d.get("in_voice")),
                              discord_streaming=bool(d.get("streaming")))
            except (OSError, RuntimeError) as e:
                out["helper_error"] = str(e)

        if "dark_mode" in keys:
            states["dark_mode"] = dark_mode_on()

        obs_keys = [k for k in keys if k.startswith("obs_")]
        if obs_keys:
            up = obs.connect_in_background()
            out["obs"] = {"connected": up, "error": None if up else obs.last_error}
            if up:
                if "obs_recording" in obs_keys:
                    states["obs_recording"] = obs.try_request("GetRecordStatus", default={}).get("outputActive", False)
                if "obs_streaming" in obs_keys:
                    states["obs_streaming"] = obs.try_request("GetStreamStatus", default={}).get("outputActive", False)
                if "obs_replay" in obs_keys:
                    states["obs_replay"] = obs.try_request("GetReplayBufferStatus", default={}).get("outputActive", False)
                if any(k.startswith("obs_scene:") for k in obs_keys):
                    current = obs.try_request("GetCurrentProgramScene", default={})
                    name = current.get("sceneName") or current.get("currentProgramSceneName")
                    for k in obs_keys:
                        if k.startswith("obs_scene:"):
                            states[k] = (k.split(":", 1)[1] == name)
                for k in obs_keys:
                    if k.startswith("obs_muted:"):
                        r = obs.try_request("GetInputMute", {"inputName": k.split(":", 1)[1]}, default={})
                        states[k] = r.get("inputMuted", False)

        _state_cache.update(time=time.time(), data=out)
        return out


# ---------------------------------------------------------------- lyrics
# Spotify doesn't share its lyrics with other programs, so they come from LRCLIB (lrclib.net), a free
# public lyrics database. Only the song's title, artist, album and length are sent.
LRCLIB = "https://lrclib.net/api/"
_lyrics_cache = {}   # (artist, title) -> lyrics dict (misses too, so we don't keep asking)
_LRC_LINE = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\]")


def _lrclib(endpoint, **params):
    url = LRCLIB + endpoint + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "TabletDeck/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        raise


def _parse_lrc(text):
    lines = []
    for raw in (text or "").splitlines():
        stamps = _LRC_LINE.findall(raw)
        words = _LRC_LINE.sub("", raw).strip()
        for m, sec in stamps:
            lines.append([round(int(m) * 60 + float(sec), 2), words])
    return sorted(lines, key=lambda x: x[0])


def find_lyrics(artist, title, album, duration):
    key = (artist.lower(), title.lower())
    if key in _lyrics_cache:
        return _lyrics_cache[key]
    hit = None
    params = {"artist_name": artist, "track_name": title}
    if album:
        params["album_name"] = album
    if duration:
        params["duration"] = round(duration)
    hit = _lrclib("get", **params)
    if not hit or not (hit.get("syncedLyrics") or hit.get("plainLyrics")):
        # No exact match: search and take the closest length, preferring synced lyrics.
        found = _lrclib("search", artist_name=artist, track_name=title) or []
        found = [f for f in found if f.get("syncedLyrics") or f.get("plainLyrics")]
        found.sort(key=lambda f: (not f.get("syncedLyrics"), abs((f.get("duration") or 0) - (duration or 0))))
        hit = found[0] if found else None
    result = {"found": False, "synced": [], "plain": ""}
    if hit:
        result = {"found": True, "instrumental": bool(hit.get("instrumental")),
                  "synced": _parse_lrc(hit.get("syncedLyrics")), "plain": hit.get("plainLyrics") or ""}
    _lyrics_cache[key] = result
    return result


def lyrics_now():
    """What Spotify is playing, where it is in the song, and the song's lyrics."""
    media = helper.call("state", target="spotify")["state"].get("media")
    if not media or not media.get("title"):
        return {"track": None}
    track = {k: media.get(k) for k in ("title", "artist", "position", "duration", "playing")}
    try:
        lyr = find_lyrics(media.get("artist") or "", media["title"], media.get("album") or "", media.get("duration") or 0)
    except (OSError, ValueError) as e:
        lyr = {"found": False, "error": "Couldn't reach the lyrics service: " + str(e)}
    return {"track": track, "lyrics": lyr}


DEFAULT_HIDDEN_DEVICES = ["Steam Streaming"]


def audio_devices():
    """Sound outputs/inputs for the tablet's self-filling "Audio devices" page."""
    res = helper.call("devices")
    hide = load_config().get("hide_audio_devices", DEFAULT_HIDDEN_DEVICES)

    def keep(d):
        return not any(h.lower() in (d.get("name") or "").lower() for h in hide)
    return {"outputs": [d for d in res.get("outputs", []) if keep(d)],
            "inputs": [d for d in res.get("inputs", []) if keep(d)]}


def obs_lists():
    up = obs.ensure_connected()
    info = {"connected": up, "error": None if up else obs.last_error, "scenes": [], "inputs": []}
    if up:
        scenes = obs.try_request("GetSceneList", default={}).get("scenes", [])
        info["scenes"] = [s["sceneName"] for s in reversed(scenes)]  # OBS lists bottom-up
        info["inputs"] = [i["inputName"] for i in obs.try_request("GetInputList", default={}).get("inputs", [])]
    return info


# --------------------------------------------------------------------------- PC settings app helpers

USB = {"adb": None, "connected": [], "unauthorized": [], "app": {}}  # filled in by adb_watch
STARTUP_LNK = Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup" / "Tablet Deck.lnk"


def _powershell(script, timeout=30, sta=False):
    args = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass"] + (["-STA"] if sta else []) + ["-Command", script]
    r = subprocess.run(args, capture_output=True, text=True, encoding="utf-8", timeout=timeout,
                       creationflags=CREATE_NO_WINDOW)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip().splitlines()[-1] if r.stderr.strip() else "PowerShell failed")
    return r.stdout


_apps_cache = {"time": 0.0, "data": None}


def installed_apps():
    """Everything in the Start menu, for the "Open an app" picker. Opens via shell:AppsFolder."""
    if _apps_cache["data"] is not None and time.time() - _apps_cache["time"] < 300:
        return _apps_cache["data"]
    out = _powershell("[Console]::OutputEncoding=[Text.Encoding]::UTF8; "
                      "Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress")
    items = json.loads(out or "[]")
    if isinstance(items, dict):
        items = [items]
    skip = re.compile(r"uninstall|readme|help|documentation|release notes|website", re.I)
    def target(app_id):  # Steam games etc. are listed by their own link (steam://rungameid/...)
        return app_id if "://" in app_id else "shell:AppsFolder\\" + app_id
    apps = sorted(({"name": a["Name"], "target": target(a["AppID"])}
                   for a in items if a.get("Name") and a.get("AppID") and not skip.search(a["Name"])),
                  key=lambda a: a["name"].lower())
    _apps_cache.update(time=time.time(), data=apps)
    return apps


def browse(kind):
    """Show a Windows file/folder picker on the PC and return the chosen path ('' if cancelled)."""
    owner = ("Add-Type -AssemblyName System.Windows.Forms; "
             "$o = New-Object System.Windows.Forms.Form -Property @{TopMost=$true; ShowInTaskbar=$false}; ")
    if kind == "folder":
        script = owner + ("$d = New-Object System.Windows.Forms.FolderBrowserDialog; "
                          "if ($d.ShowDialog($o) -eq 'OK') { $d.SelectedPath }")
    else:
        script = owner + ("$d = New-Object System.Windows.Forms.OpenFileDialog; "
                          "$d.Filter = 'Apps and shortcuts|*.exe;*.lnk;*.bat;*.cmd;*.url|All files|*.*'; "
                          "if ($d.ShowDialog($o) -eq 'OK') { $d.FileName }")
    return _powershell("[Console]::OutputEncoding=[Text.Encoding]::UTF8; " + script, timeout=600, sta=True).strip()


def set_autostart(on):
    script = ROOT / "setup-autostart.ps1"
    args = ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)] + ([] if on else ["-Remove"])
    subprocess.run(args, capture_output=True, timeout=30, creationflags=CREATE_NO_WINDOW)
    return STARTUP_LNK.exists()


def list_backups():
    return [{"name": p.name, "time": p.stat().st_mtime}
            for p in sorted(BACKUPS.glob("config-*.json"), reverse=True)] if BACKUPS.exists() else []


def restore_backup(name):
    src = BACKUPS / name
    if not re.fullmatch(r"config-[\d-]+\.json", name) or not src.is_file():
        raise ValueError("no such backup")
    save_config(json.loads(src.read_text(encoding="utf-8")))


def install_tablet_app():
    """Install (or update) the Tablet Deck app on every connected tablet."""
    if not USB["adb"]:
        raise RuntimeError("adb isn't installed on this PC (see instructions.txt)")
    if not USB["connected"]:
        raise RuntimeError("No tablet connected. Plug it in and allow USB debugging.")
    if not APK.is_file():
        raise RuntimeError("android/TabletDeck.apk is missing")
    for serial in USB["connected"]:
        r = subprocess.run([USB["adb"], "-s", serial, "install", "-r", str(APK)], capture_output=True, text=True,
                           timeout=120, creationflags=CREATE_NO_WINDOW)
        if "Success" not in r.stdout:
            raise RuntimeError((r.stderr or r.stdout).strip() or "install failed")
        USB["app"][serial] = True
        subprocess.run([USB["adb"], "-s", serial, "shell", "am", "start", "-n", f"{APP_PACKAGE}/.MainActivity"],
                       capture_output=True, timeout=10, creationflags=CREATE_NO_WINDOW)
    return len(USB["connected"])


def pc_info():
    return {"version": VERSION, "adb": bool(USB["adb"]), "tablets": USB["connected"],
            "unauthorized": USB["unauthorized"], "app_installed": all(USB["app"].get(s) for s in USB["connected"]),
            "autostart": STARTUP_LNK.exists(), "folder": str(ROOT)}


# --------------------------------------------------------------------------- http

TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".json": "application/json",
         ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"  # keep-alive: no new connection per button press
    server_version = "TabletDeck"
    token = None  # set in --lan mode

    def log_message(self, fmt, *args):
        pass

    def _authorized(self):
        if not self.token:
            return True
        return self.headers.get("X-Deck-Token") == self.token or f"t={self.token}" in self.path

    def _reply(self, code, body=b"", ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/config":
            if not self._authorized():
                return self._reply(403, b'{"error":"bad token"}')
            return self._reply(200, json.dumps(load_config()).encode())
        getters = {"/api/state": collect_state, "/api/obs": obs_lists, "/api/devices": audio_devices,
                   "/api/lyrics": lyrics_now, "/api/info": pc_info, "/api/apps": installed_apps,
                   "/api/backups": list_backups}
        if path in getters:
            if not self._authorized():
                return self._reply(403, b'{"error":"bad token"}')
            try:
                data = getters[path]()
            except Exception as e:  # noqa: BLE001
                return self._reply(500, json.dumps({"error": str(e)}).encode())
            return self._reply(200, json.dumps(data).encode())
        if path == "/":
            path = "/index.html"
        elif path == "/settings":
            path = "/settings.html"
        file = (STATIC / path.lstrip("/")).resolve()
        if STATIC not in file.parents or not file.is_file():
            return self._reply(404, b"not found", "text/plain")
        self._reply(200, file.read_bytes(), TYPES.get(file.suffix, "application/octet-stream"))

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)) or 0)
        tools = {"/api/browse": lambda r: {"path": browse(r.get("kind"))},
                 "/api/autostart": lambda r: {"autostart": set_autostart(bool(r.get("on")))},
                 "/api/restore": lambda r: restore_backup(r.get("name", "")) or {"ok": True},
                 "/api/install_app": lambda r: {"installed": install_tablet_app()}}
        if path not in ("/api/press", "/api/run", "/api/config", "/api/media_target", *tools):
            return self._reply(404, b"{}")
        if not self._authorized():
            return self._reply(403, b'{"error":"bad token"}')
        if path in tools:  # the PC settings app
            try:
                data = tools[path](json.loads(body or b"{}"))
            except Exception as e:  # noqa: BLE001
                return self._reply(400, json.dumps({"error": str(e)}).encode())
            _state_cache["time"] = 0
            return self._reply(200, json.dumps(data).encode())
        try:
            req = json.loads(body)
            if path == "/api/media_target":  # long-press menu on the media buttons
                cfg = load_config()
                cfg["media_target"] = str(req.get("target") or "all").lower()
                save_config(cfg)
                _state_cache["time"] = 0
                print(f"  media buttons now control: {cfg['media_target']}")
                return self._reply(200, b'{"ok":true}')
            if path == "/api/config":
                save_config(req)
                print("  config saved from " + ("the settings app" if self.headers.get("X-Deck-Client") == "settings" else "the tablet"))
                return self._reply(200, b'{"ok":true}')
            if path == "/api/run":  # "Try it" in the tablet's editor: an action that isn't saved yet
                label, action = "(test)", req.get("action") or {}
            else:
                button = find_button(load_config(), req["page"], int(req["index"]))
                label, action = button.get("label", "?"), button.get("action") or {}
        except Exception as e:  # noqa: BLE001
            return self._reply(400, json.dumps({"error": str(e)}).encode())

        # Run in the background, but wait briefly so quick failures (e.g. "OBS isn't running")
        # reach the tablet. Slow actions (launching apps, multi-step) just report OK.
        result = {}
        t = threading.Thread(target=_safe_run, args=(label, action, result), daemon=True)
        t.start()
        t.join(1.5)
        _state_cache["time"] = 0  # make the next state poll fresh so lights update immediately
        if result.get("error"):
            return self._reply(400, json.dumps({"error": result["error"]}).encode())
        self._reply(200, b'{"ok":true}')


def _safe_run(label, action, result):
    try:
        run_action(action)
        print(f"  pressed: {label}")
    except Exception as e:  # noqa: BLE001
        result["error"] = str(e)
        print(f"  ERROR on {label!r}: {e}")


# --------------------------------------------------------------------------- USB (adb reverse)

def find_adb():
    import shutil
    candidates = [shutil.which("adb"),
                  ROOT / "platform-tools" / "adb.exe",
                  Path(os.environ.get("LOCALAPPDATA", "")) / "Android" / "Sdk" / "platform-tools" / "adb.exe",
                  Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "WinGet" / "Links" / "adb.exe"]
    for c in candidates:
        if c and Path(c).is_file():
            return str(c)
    return None


def adb_watch(adb):
    """Keep `adb reverse` in place so the tablet's localhost:PORT reaches this PC over USB,
    re-applying it whenever the cable is replugged."""
    def adb_run(*args):
        return subprocess.run([adb, *args], capture_output=True, text=True, timeout=5,
                              creationflags=CREATE_NO_WINDOW)

    url = f"http://localhost:{PORT}"
    seen = set()  # devices we've already opened the deck on
    while True:
        try:
            out = adb_run("devices").stdout
            devices = {ln.split("\t")[0] for ln in out.splitlines()[1:] if ln.endswith("\tdevice")}
            unauthorized = [ln.split("\t")[0] for ln in out.splitlines()[1:] if ln.endswith("\tunauthorized")]
            USB.update(connected=sorted(devices), unauthorized=unauthorized)
            for serial in devices:
                if serial not in USB["app"]:
                    USB["app"][serial] = "package:" in adb_run("-s", serial, "shell", "pm", "path", APP_PACKAGE).stdout
                # Re-check every loop: the link silently disappears when adb reconnects
                # (e.g. right after you tap "Allow"), so don't assume it's still there.
                if f"tcp:{PORT}" in adb_run("-s", serial, "reverse", "--list").stdout:
                    continue
                r = adb_run("-s", serial, "reverse", f"tcp:{PORT}", f"tcp:{PORT}")
                if r.returncode != 0:
                    print(f"USB: reverse failed on {serial}: {r.stderr.strip()}")
                    continue
                if serial in seen:
                    print(f"USB: re-linked tablet {serial}")
                    continue
                seen.add(serial)
                # Prefer the Tablet Deck app (android/TabletDeck.apk); fall back to Chrome, then any browser.
                if USB["app"].get(serial):
                    print(f"USB: tablet {serial} connected -> opening the Tablet Deck app")
                    adb_run("-s", serial, "shell", "am", "start", "-n", f"{APP_PACKAGE}/.MainActivity")
                    continue
                print(f"USB: tablet {serial} connected -> opening {url} in the browser")
                r = adb_run("-s", serial, "shell", "am", "start", "-a", "android.intent.action.VIEW",
                            "-d", url, "-p", "com.android.chrome")
                if r.returncode != 0 or "Error" in r.stdout + r.stderr:
                    adb_run("-s", serial, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", url)
            for serial in seen - devices:
                print(f"USB: tablet {serial} unplugged")
                USB["app"].pop(serial, None)  # re-check next time (the app may get installed meanwhile)
            seen &= devices
            if unauthorized and not hasattr(adb_watch, "warned"):
                adb_watch.warned = True
                print("USB: tap 'Allow' on the USB debugging prompt on the tablet.")
        except Exception as e:  # noqa: BLE001
            print(f"USB: adb error: {e}")
        time.sleep(2)


def main():
    lan = "--lan" in sys.argv
    host = "0.0.0.0" if lan else "127.0.0.1"
    ensure_config()
    if lan:
        Handler.token = load_config().get("lan_token") or secrets.token_urlsafe(8)
    load_config()  # fail fast on bad JSON
    try:
        # Windows lets a second program share a port that has SO_REUSEADDR, so turn it off:
        # a second copy of the deck then fails here instead of silently running alongside.
        ThreadingHTTPServer.allow_reuse_address = False
        server = ThreadingHTTPServer((host, PORT), Handler)
    except OSError:
        print(f"Tablet Deck is already running (port {PORT} is in use). Nothing to do.")
        print("To restart it, run stop.bat first.")
        return
    print(f"Tablet Deck running on http://127.0.0.1:{PORT}")
    if lan:
        print(f"LAN mode: open http://<this-PC-IP>:{PORT}/?t={Handler.token} on the tablet")
    print("Edit config.json any time - the tablet picks it up within a few seconds. Ctrl+C to stop.")
    obs.overrides = load_config().get("obs", {})
    threading.Thread(target=lambda: helper.call("state"), daemon=True).start()  # warm up
    adb = None if "--no-adb" in sys.argv else find_adb()
    USB["adb"] = adb
    if adb:
        print(f"USB: watching for the tablet via {adb}")
        threading.Thread(target=adb_watch, args=(adb,), daemon=True).start()
    elif "--no-adb" not in sys.argv:
        print("USB: adb not found - install it (see README) to use the USB cable.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
