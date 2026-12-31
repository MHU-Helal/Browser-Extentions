import json
import os
import socket
import struct
import subprocess
import sys
import time


PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))
HOST = "127.0.0.1"
PORT = 3000


def read_message():
    raw_length = sys.stdin.buffer.read(4)
    if len(raw_length) != 4:
        return None
    length = struct.unpack("<I", raw_length)[0]
    raw = sys.stdin.buffer.read(length)
    return json.loads(raw.decode("utf-8"))


def send_message(message):
    encoded = json.dumps(message).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def server_is_running():
    try:
        with socket.create_connection((HOST, PORT), timeout=0.4):
            return True
    except OSError:
        return False


def start_server():
    if server_is_running():
        return {"ok": True, "alreadyRunning": True}
    try:
        creation_flags = 0x00000008 | 0x08000000
        subprocess.Popen(
            ["node", "server.js"],
            cwd=PROJECT_DIR,
            creationflags=creation_flags,
            close_fds=True,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except Exception as error:
        return {"ok": False, "error": str(error)}
    for _ in range(30):
        time.sleep(0.1)
        if server_is_running():
            return {"ok": True, "alreadyRunning": False}
    return {"ok": False, "error": "Node server did not become ready."}


def main():
    request = read_message()
    if not request or request.get("type") != "START_SERVER":
        send_message({"ok": False, "error": "Unsupported request."})
        return
    send_message(start_server())


if __name__ == "__main__":
    main()
