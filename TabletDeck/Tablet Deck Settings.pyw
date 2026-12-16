"""Opens the Tablet Deck settings app in its own window (starting the deck in the background if needed).

This is what the "Tablet Deck" Start menu and desktop shortcuts run.
"""
import ctypes
import os
import socket
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PORT = 8765
URL = f"http://127.0.0.1:{PORT}/settings"


def server_up():
    try:
        socket.create_connection(("127.0.0.1", PORT), 0.5).close()
        return True
    except OSError:
        return False


def message(text):
    ctypes.windll.user32.MessageBoxW(None, text, "Tablet Deck", 0x10)


if not server_up():
    exe = Path(sys.executable)
    pythonw = exe.with_name("pythonw.exe") if exe.name.lower() == "python.exe" else exe
    subprocess.Popen([str(pythonw), str(ROOT / "start-hidden.pyw")], cwd=ROOT,
                     creationflags=0x00000008 | 0x08000000)  # detached, no window
    for _ in range(40):
        time.sleep(0.25)
        if server_up():
            break
    else:
        message("Tablet Deck didn't start.\n\nSee deck.log in:\n" + str(ROOT))
        sys.exit(1)

# Edge or Chrome in "app" mode: a plain window with no tabs or address bar.
candidates = [
    Path(os.environ.get("PROGRAMFILES(X86)", r"C:\Program Files (x86)")) / "Microsoft/Edge/Application/msedge.exe",
    Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Microsoft/Edge/Application/msedge.exe",
    Path(os.environ.get("PROGRAMFILES", r"C:\Program Files")) / "Google/Chrome/Application/chrome.exe",
    Path(os.environ.get("LOCALAPPDATA", "")) / "Google/Chrome/Application/chrome.exe",
]
for browser in candidates:
    if browser.is_file():
        subprocess.Popen([str(browser), f"--app={URL}", "--window-size=1440,900"])
        break
else:
    webbrowser.open(URL)
