"""Minimal OBS WebSocket (v5, built into OBS 28+) client. Standard library only.

Connection settings come from OBS's own config file, so nothing needs copying:
  %APPDATA%\\obs-studio\\plugin_config\\obs-websocket\\config.json
They can be overridden with an "obs" block in config.json: {"host", "port", "password"}.
"""
import base64
import hashlib
import json
import os
import socket
import struct
import threading
import time
from pathlib import Path

OBS_CONFIG = Path(os.environ.get("APPDATA", "")) / "obs-studio" / "plugin_config" / "obs-websocket" / "config.json"


class OBSError(Exception):
    pass


class OBS:
    RETRY_SECONDS = 4  # don't hammer a closed OBS

    def __init__(self):
        self._sock = None
        self._buf = b""
        self._lock = threading.Lock()
        self._next_id = 0
        self._last_fail = 0.0
        self.last_error = None
        self.overrides = {}
        self._connecting = False

    # ---------------------------------------------------------------- settings

    def settings(self):
        s = {"host": "127.0.0.1", "port": 4455, "password": "", "enabled": None}
        try:
            cfg = json.loads(OBS_CONFIG.read_text(encoding="utf-8"))
            s["port"] = int(cfg.get("server_port", 4455))
            s["enabled"] = bool(cfg.get("server_enabled"))
            if cfg.get("auth_required", True):
                s["password"] = cfg.get("server_password", "")
        except (OSError, ValueError):
            pass
        s.update({k: v for k, v in self.overrides.items() if v not in (None, "")})
        return s

    # ---------------------------------------------------------------- websocket framing

    def _send_frame(self, payload: bytes, opcode=0x1):
        mask = os.urandom(4)
        n = len(payload)
        if n < 126:
            header = struct.pack("!BB", 0x80 | opcode, 0x80 | n)
        elif n < 65536:
            header = struct.pack("!BBH", 0x80 | opcode, 0x80 | 126, n)
        else:
            header = struct.pack("!BBQ", 0x80 | opcode, 0x80 | 127, n)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self._sock.sendall(header + mask + masked)

    def _recv_exact(self, n):
        while len(self._buf) < n:
            chunk = self._sock.recv(65536)
            if not chunk:
                raise OBSError("OBS closed the connection")
            self._buf += chunk
        data, self._buf = self._buf[:n], self._buf[n:]
        return data

    def _recv_message(self):
        message = b""
        while True:
            b1, b2 = self._recv_exact(2)
            opcode, n = b1 & 0x0F, b2 & 0x7F
            if n == 126:
                n = struct.unpack("!H", self._recv_exact(2))[0]
            elif n == 127:
                n = struct.unpack("!Q", self._recv_exact(8))[0]
            mask = self._recv_exact(4) if b2 & 0x80 else None
            payload = self._recv_exact(n)
            if mask:
                payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
            if opcode == 0x8:
                raise OBSError("OBS closed the connection")
            if opcode == 0x9:  # ping
                self._send_frame(payload, 0xA)
                continue
            if opcode in (0x1, 0x0, 0x2):
                message += payload
                if b1 & 0x80:
                    return json.loads(message)

    # ---------------------------------------------------------------- connection

    def _connect(self):
        s = self.settings()
        sock = socket.create_connection((s["host"], s["port"]), timeout=1.5)
        key = base64.b64encode(os.urandom(16)).decode()
        sock.sendall((f"GET / HTTP/1.1\r\nHost: {s['host']}:{s['port']}\r\nUpgrade: websocket\r\n"
                      f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n"
                      f"Sec-WebSocket-Protocol: obswebsocket.json\r\n\r\n").encode())
        self._sock, self._buf = sock, b""
        while b"\r\n\r\n" not in self._buf:
            chunk = sock.recv(4096)
            if not chunk:
                raise OBSError("OBS refused the WebSocket upgrade")
            self._buf += chunk
        head, self._buf = self._buf.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n", 1)[0]:
            raise OBSError("OBS refused the WebSocket upgrade")

        hello = self._recv_message()
        identify = {"rpcVersion": 1, "eventSubscriptions": 0}
        auth = hello.get("d", {}).get("authentication")
        if auth:
            if not s["password"]:
                raise OBSError("OBS wants a password but none is set")
            secret = base64.b64encode(hashlib.sha256((s["password"] + auth["salt"]).encode()).digest())
            identify["authentication"] = base64.b64encode(
                hashlib.sha256(secret + auth["challenge"].encode()).digest()).decode()
        self._send_frame(json.dumps({"op": 1, "d": identify}).encode())
        reply = self._recv_message()
        if reply.get("op") != 2:
            raise OBSError("OBS rejected the login (wrong password?)")

    def _close(self):
        if self._sock:
            try:
                self._sock.close()
            except OSError:
                pass
        self._sock = None

    @property
    def connected(self):
        return self._sock is not None

    def ensure_connected(self):
        """Connect if needed. Returns False (without raising) if OBS isn't reachable."""
        with self._lock:
            return self._ensure_locked()

    def connect_in_background(self):
        """Non-blocking: report whether we're connected now, and if not, try connecting on a
        background thread. (A refused connection takes ~2 s on Windows; never stall the tablet.)"""
        if self._sock:
            return True
        if not self._connecting and time.time() - self._last_fail >= self.RETRY_SECONDS:
            self._connecting = True

            def run():
                try:
                    self.ensure_connected()
                finally:
                    self._connecting = False
            threading.Thread(target=run, daemon=True).start()
        return False

    def _ensure_locked(self):
        if self._sock:
            return True
        if time.time() - self._last_fail < self.RETRY_SECONDS:
            return False
        try:
            self._connect()
            self.last_error = None
            return True
        except (OSError, OBSError, ValueError) as e:
            self._close()
            self._last_fail = time.time()
            s = self.settings()
            if isinstance(e, ConnectionRefusedError) or (isinstance(e, OSError) and not isinstance(e, OBSError)):
                self.last_error = ("OBS's WebSocket server is off (OBS → Tools → WebSocket Server Settings)"
                                   if s["enabled"] is False else "OBS isn't running")
            else:
                self.last_error = str(e)
            return False

    # ---------------------------------------------------------------- requests

    def request(self, request_type, data=None):
        with self._lock:
            if not self._ensure_locked():
                raise OBSError(self.last_error or "OBS isn't reachable")
            self._next_id += 1
            rid = str(self._next_id)
            msg = {"op": 6, "d": {"requestType": request_type, "requestId": rid}}
            if data:
                msg["d"]["requestData"] = data
            try:
                self._send_frame(json.dumps(msg).encode())
                while True:
                    reply = self._recv_message()
                    if reply.get("op") == 7 and reply["d"].get("requestId") == rid:
                        break
            except (OSError, OBSError, ValueError) as e:
                self._close()
                self._last_fail = time.time()
                self.last_error = str(e)
                raise OBSError(f"Lost connection to OBS: {e}")
            status = reply["d"].get("requestStatus", {})
            if not status.get("result"):
                raise OBSError(status.get("comment") or f"OBS error {status.get('code')}")
            return reply["d"].get("responseData") or {}

    def try_request(self, request_type, data=None, default=None):
        try:
            return self.request(request_type, data)
        except OBSError:
            return default
