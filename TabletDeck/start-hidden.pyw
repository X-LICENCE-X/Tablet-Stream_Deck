"""Runs the Tablet Deck server with no window (used by the Windows Startup shortcut).

Output goes to deck.log next to this file instead of a console. To stop it, run stop.bat.
"""
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
LOG = ROOT / "deck.log"

# Keep the log small: start fresh if it has grown past 1 MB.
if LOG.exists() and LOG.stat().st_size > 1_000_000:
    LOG.replace(ROOT / "deck.old.log")

log = open(LOG, "a", encoding="utf-8", buffering=1)
sys.stdout = sys.stderr = log
print(f"\n===== started {time.strftime('%Y-%m-%d %H:%M:%S')} =====")

os.chdir(ROOT)
sys.path.insert(0, str(ROOT))
import server  # noqa: E402

server.main()
