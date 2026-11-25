"""
DJI Tello dashboard, no djitellopy needed  ->  http://127.0.0.1:8000

Files (keep them in the same folder): app.py, index.html, style.css, script.js, camera.js

Install:  pip install flask
Run:      python app.py                      (PC connected to the TELLO-xxxxxx Wi-Fi)
          python app.py --ip 192.168.x.x     (Tello in station mode on a router)
Test:     python app.py --demo               (fake data, no drone needed)

Uses the Tello SDK 2.0 text protocol directly:
  commands   PC (UDP 9000) -> drone 192.168.10.1:8889, drone replies "ok" / "error" / value
  telemetry  drone -> PC UDP 8890 ("pitch:0;roll:0;...;")
  video      drone -> PC UDP 11111 (raw H.264), decoded in the browser (Chrome / Edge)
"""
import argparse
import math
import queue
import random
import socket
import threading
import time
import os

from flask import Flask, Response, jsonify, request, send_from_directory

parser = argparse.ArgumentParser()
parser.add_argument("--demo", action="store_true", help="fake data, no drone needed")
parser.add_argument("--ip", default="192.168.10.1", help="drone IP (default 192.168.10.1)")
args = parser.parse_args()
DEMO = args.demo

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CLIENT_DIR = os.path.normpath(os.path.join(BASE_DIR, "..", "client"))
JS_DIR = os.path.join(CLIENT_DIR, "js")
VENDOR_DIR = os.path.join(CLIENT_DIR, "vendor")
VENDOR_MIME = {
    ".mjs": "text/javascript",
    ".js": "text/javascript",
    ".wasm": "application/wasm",
    ".task": "application/octet-stream",
}

class Busy(Exception):
    """Another command is still running."""


class TelloError(Exception):
    """The drone did not answer, or answered with an error."""


def parse_state(text):
    """'pitch:0;roll:1;mpry:0,0,0;baro:12.5;' -> {'pitch': 0, 'roll': 1, 'mpry': '0,0,0', 'baro': 12.5}"""
    out = {}
    for part in text.replace("\r", ";").replace("\n", ";").split(";"):
        key, sep, val = part.strip().partition(":")
        if not sep:
            continue
        val = val.strip()
        for cast in (int, float):
            try:
                out[key.strip()] = cast(val)
                break
            except ValueError:
                pass
        else:
            out[key.strip()] = val
    return out


class Tello:
    def __init__(self, host):
        self.host = host
        self.addr = (host, 8889)
        self.lock = threading.Lock()          # only one command at a time
        self.reply = None
        self.reply_evt = threading.Event()
        self.state, self.state_time = {}, 0.0
        self.info = {"sdk": "-", "serial": "-"}
        self.connected = False
        self._last_error = None

        self.cmd_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.cmd_sock.bind(("", 9000))
        self.state_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.state_sock.bind(("", 8890))

        # video: raw H.264 over UDP 11111, relayed to browsers untouched
        self.video_sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.video_sock.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 1 << 20)
        self.video_sock.bind(("", 11111))
        self.video_on = False
        self.video_subs = []
        self.video_lock = threading.Lock()

        for target in (self._reply_loop, self._state_loop, self._video_loop, self._maintain):
            threading.Thread(target=target, daemon=True).start()

    # ---- background threads ----
    def _reply_loop(self):
        while True:
            try:
                data, (ip, _) = self.cmd_sock.recvfrom(1024)
            except ConnectionResetError:      # Windows: ICMP "port unreachable", ignore
                continue
            except OSError:
                return
            if ip == self.host:
                self.reply = data.decode(errors="ignore").strip()
                self.reply_evt.set()

    def _state_loop(self):
        while True:
            try:
                data, _ = self.state_sock.recvfrom(1024)
            except ConnectionResetError:
                continue
            except OSError:
                return
            parsed = parse_state(data.decode(errors="ignore"))
            if parsed:
                self.state, self.state_time = parsed, time.time()

    def _video_loop(self):
        while True:
            try:
                data, _ = self.video_sock.recvfrom(4096)
            except ConnectionResetError:
                continue
            except OSError:
                return
            with self.video_lock:
                for q in self.video_subs:
                    try:
                        q.put_nowait(data)
                    except queue.Full:            # slow browser: drop the oldest packet, stay live
                        try:
                            q.get_nowait()
                            q.put_nowait(data)
                        except (queue.Empty, queue.Full):
                            pass

    def video_subscribe(self):
        q = queue.Queue(maxsize=400)
        with self.video_lock:
            self.video_subs.append(q)
        return q

    def video_unsubscribe(self, q):
        with self.video_lock:
            if q in self.video_subs:
                self.video_subs.remove(q)

    def _maintain(self):
        """Connect (enter SDK mode) and keep the link alive: the Tello lands by itself
        after 15 s without a command, so send a harmless read command every 5 s."""
        while True:
            if self.lock.acquire(blocking=False):
                try:
                    self._connect() if not self.connected else self._send_locked("battery?", 3)
                except Exception as e:
                    if self.connected or str(e) != self._last_error:
                        print("Drone link:", e)
                    self._last_error = str(e)
                    self.connected = False
                finally:
                    self.lock.release()
            time.sleep(5 if self.connected else 3)

    def _connect(self):
        reply = self._send_locked("command", 3)
        if not reply.lower().startswith("ok"):
            raise TelloError(f"'command' answered: {reply}")
        self.connected, self._last_error = True, None
        print("Connected to the Tello at", self.host)
        for key, cmd in (("sdk", "sdk?"), ("serial", "sn?")):
            try:
                self.info[key] = self._send_locked(cmd, 3)
            except TelloError:
                pass
        try:
            self._send_locked("mon", 3)       # enable mission pad detection
        except TelloError:
            pass

    # ---- sending ----
    def _send_locked(self, cmd, timeout):
        self.reply_evt.clear()
        self.reply = None
        self.cmd_sock.sendto(cmd.encode(), self.addr)
        if not self.reply_evt.wait(timeout):
            raise TelloError(f"no reply to '{cmd}' within {timeout} s (is the PC on the drone's Wi-Fi?)")
        return self.reply

    def control(self, cmd, timeout=7, lock_timeout=1.0):
        """Send a command and wait for 'ok'. Raises Busy / TelloError."""
        if not self.connected:
            raise TelloError("drone not connected yet (it has not answered 'command')")
        if not self.lock.acquire(timeout=lock_timeout):
            raise Busy()
        try:
            reply = self._send_locked(cmd, timeout)
        finally:
            self.lock.release()
        if not reply.lower().startswith("ok"):
            raise TelloError(f"{cmd}: {reply}")

    def urgent(self, cmd):
        """Fire and forget, never waits for another command (stop / emergency)."""
        for _ in range(2):
            self.cmd_sock.sendto(cmd.encode(), self.addr)
            time.sleep(0.05)


drone = None if DEMO else Tello(args.ip)
app = Flask(__name__)


def demo_state():
    t = time.time()
    return {
        "bat": int(80 - (t % 600) / 30),
        "h": int(80 + 40 * math.sin(t / 5)),
        "tof": int(90 + 40 * math.sin(t / 5)),
        "baro": round(250 + 0.4 * math.sin(t / 5), 2),
        "templ": 41, "temph": 43 + random.randint(0, 1),
        "time": int(t % 300),
        "pitch": int(15 * math.sin(t / 3)),
        "roll": int(25 * math.sin(t / 4)),
        "yaw": int((t * 10) % 360) - 180,
        "vgx": int(20 * math.sin(t / 2)), "vgy": int(15 * math.cos(t / 3)), "vgz": int(5 * math.sin(t)),
        "agx": random.randint(-40, 40), "agy": random.randint(-40, 40), "agz": -1000 + random.randint(-30, 30),
        "mid": -1, "x": 0, "y": 0, "z": 0, "mpry": "0,0,0",
    }


@app.route("/api/state")
def state():
    if DEMO:
        data, info = demo_state(), {"sdk": "20 (demo)", "serial": "DEMO-0000"}
    else:
        if time.time() - drone.state_time > 2:
            return jsonify(error="no telemetry from the drone"), 503
        data, info = dict(drone.state), drone.info
    data["_info"] = info
    return jsonify(data)


MOVES = ("forward", "back", "left", "right", "up", "down")   # distance 20-500 cm
TURNS = ("cw", "ccw")                                         # degrees 1-360


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


@app.route("/api/cmd/<name>", methods=["POST"])
def command(name):
    try:
        amount = int((request.get_json(silent=True) or {}).get("value", 0) or 0)
    except (TypeError, ValueError):
        amount = 0
    try:
        if name in ("emergency", "hover"):   # allowed at any time (SDK: stop works at any time)
            if not DEMO:
                drone.urgent("emergency" if name == "emergency" else "stop")
        else:
            if name == "takeoff":
                cmd, timeout = "takeoff", 20
            elif name == "land":
                cmd, timeout = "land", 20
            elif name in MOVES:
                cmd, timeout = f"{name} {clamp(amount, 20, 500)}", 30
            elif name in TURNS:
                cmd, timeout = f"{name} {clamp(amount, 1, 360)}", 20
            else:
                return jsonify(ok=False, msg=f"Unknown command {name}"), 400
            if DEMO:
                time.sleep(0.5)
            else:
                drone.control(cmd, timeout)
        print("Command:", name, amount or "")
        return jsonify(ok=True, msg=f"{name} done")
    except Busy:
        return jsonify(ok=False, msg="Drone is still busy with the last command"), 409
    except TelloError as e:
        return jsonify(ok=False, msg=str(e)), 502
    except Exception as e:
        return jsonify(ok=False, msg=str(e)), 500


@app.route("/api/video/<action>", methods=["POST"])
def video_control(action):
    if DEMO:
        return jsonify(ok=False, msg="No camera in demo mode"), 400
    if action not in ("on", "off"):
        return jsonify(ok=False, msg="Unknown action"), 404
    try:
        drone.control("streamon" if action == "on" else "streamoff", 5)
        drone.video_on = action == "on"
        return jsonify(ok=True)
    except Busy:
        return jsonify(ok=False, msg="Drone is busy, try again"), 409
    except TelloError as e:
        return jsonify(ok=False, msg=str(e)), 502


@app.route("/video")
def video():
    if DEMO:
        return "No camera in demo mode", 404
    q = drone.video_subscribe()

    def gen():
        try:
            while True:
                try:
                    yield q.get(timeout=2)
                except queue.Empty:
                    if not drone.video_on:       # stream was switched off, end the response
                        return
        finally:
            drone.video_unsubscribe(q)

    return Response(gen(), mimetype="application/octet-stream",
                    headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@app.route("/")
def index():
    return send_from_directory(CLIENT_DIR, "index.html")


@app.route("/<name>")
def static_files(name):
    if name == "style.css" or name.endswith(".css"):
        return send_from_directory(CLIENT_DIR, name)
    return "Not found", 404

@app.route("/js/<path:name>")
def js_files(name):
    return send_from_directory(JS_DIR, name)

@app.route("/vendor/<path:name>")
def vendor(name):
    ext = os.path.splitext(name)[1].lower()
    return send_from_directory(VENDOR_DIR, name, mimetype=VENDOR_MIME.get(ext))

if __name__ == "__main__":
    app.run(host="127.0.0.1", port=8000, debug=False)
