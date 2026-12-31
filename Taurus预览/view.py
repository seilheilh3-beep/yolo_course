"""Local frame relay. No persistence of image data, no remote HTTP access."""

import argparse
import ipaddress
import os
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import threading
import time
from collections import deque
from datetime import datetime
from pathlib import Path

from canteen import Workbench
from monitor import LABELS, MODES, Metrics
from webserver import Server

ROOT = Path(__file__).resolve().parent
LOG = ROOT / ("view-" + datetime.now().strftime("%Y%m%d-%H%M%S") + ".log")
MD = ROOT.parent / "Taurus烧录操作记录.md"
LOCK = threading.Lock()
N = 384 * 216 * 3 // 2


def log(text, history=False):
    line = datetime.now().strftime("%Y-%m-%d %H:%M:%S") + "　" + text
    with LOCK:
        with LOG.open("a", encoding="utf8") as f:
            f.write(line + "\n")
        if history:
            with MD.open("a", encoding="utf8") as f:
                f.write("- " + line + "\n")
    if sys.stdout:
        print(line, flush=True)


def allowed_pc(addr):
    ip = ipaddress.IPv4Address(addr)
    return ip.packed[-1] not in (0, 255) and any(
        ip in ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
    )


def same_lan(pc, board):
    return (
        allowed_pc(pc)
        and allowed_pc(board)
        and pc != board
        and ipaddress.IPv4Address(board) in ipaddress.ip_network(pc + "/24", strict=False)
    )


def getpc():
    # Select an explicit private hotspot interface. The board address comes from COM.
    pc = os.getenv("TAURUS_PC")
    if not pc:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
            udp.connect(("192.168.34.1", 50000))
            pc = udp.getsockname()[0]
        if not pc.startswith("192.168.34."):
            raise ValueError("NETWORK")
    if not allowed_pc(pc):
        raise ValueError("NETWORK")
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.bind((pc, 0))
    return pc


class Session:
    def __init__(self, desk):
        self.desk = desk
        self.roundtrips = deque(maxlen=10)
        self.arrivals = deque(maxlen=32)
        self.telemetry_lock = threading.Lock()
        self.stop = threading.Event()
        self.done = threading.Event()
        self.fail = ""
        self.status = "正在检查串口与热点"
        self.ip = ""
        self.link = None
        self.latest = None
        self.frame = 0
        self.shown = 0
        self.changes = 0
        self.last_seen = time.monotonic()
        self.first_paint = 0
        self.start = 0
        self.metrics = Metrics()
        self.finished = None
        self.boxes = 0
        self.count = 0
        self.drawn_box = False
        self.drawn_count = {"hand": 0, "trash": 0}
        self.drawn_mode = None

    @property
    def requested(self):
        return self.desk.mode

    def telemetry(self):
        now = time.monotonic()
        with self.telemetry_lock:
            stamps = [stamp for stamp in self.arrivals if now - stamp <= 5]
            ms = round(sum(self.roundtrips) / len(self.roundtrips)) if self.roundtrips else None
        active = bool(stamps and now - stamps[-1] < 2 and not self.stop.is_set())
        fps = None
        if active and len(stamps) > 1 and stamps[-1] > stamps[0]:
            fps = round((len(stamps) - 1) / (stamps[-1] - stamps[0]), 1)
        return dict(
            state=self.status,
            done=self.done.is_set(),
            stopping=self.stop.is_set(),
            fail=self.fail,
            frames=self.frame,
            connected=active,
            fps=fps,
            latency=ms if active else None,
            mode=self.requested,
            version=self.desk.version,
            session=LOG.stem,
        )

    def ingest(self, buf, mode, started):
        """Decode one complete little-endian response. Store metadata only."""
        if len(buf) != N + 80:
            raise ValueError("PACKET")
        m = struct.unpack_from("<20i", buf)
        if m[0] != 0x31564154 or m[19] != N or m[1] != self.frame + 1:
            raise ValueError("PACKET")
        if (m[18] == -1) != (mode == "trash"):
            raise ValueError("MODE")
        stamp = time.monotonic()
        self.metrics.add(m, stamp, mode)
        self.desk.accept_frame(m, mode)
        with self.telemetry_lock:
            self.roundtrips.append((stamp - started) * 1000)
            self.arrivals.append(stamp)
        self.frame = m[1]
        self.latest = (m[1], bytes(buf), stamp)
        self.count += m[8]
        return m

    def painted(self, seen, params):
        self.shown = max(self.shown, seen)
        if not self.drawn_box and params.get("box") == "1":
            self.drawn_box = True
            log(f"浏览器已绘制主手框 frame={seen}")
        mode = params.get("mode")
        total = params.get("total", "0")
        if mode in MODES:
            if mode != self.drawn_mode:
                self.drawn_mode = mode
                log(f"浏览器已绘制{MODES[mode]} frame={seen}")
            if (
                total.isdecimal()
                and len(total) < 9
                and self.drawn_count[mode] < int(total) <= self.count
            ):
                self.drawn_count[mode] = int(total)
                log(f"浏览器已显示{MODES[mode]}计数 frame={seen} count={total}")
        if not self.first_paint:
            self.first_paint = self.shown
            log(f"浏览器已解码并绘制帧 {self.shown}")

    def snapshot(self):
        data = self.metrics.snapshot(self.finished or time.monotonic())
        data.update(
            state=self.status,
            ip=self.ip,
            done=self.done.is_set(),
            stopping=self.stop.is_set(),
            fail=self.fail,
            requested=self.requested,
            session=LOG.stem,
        )
        return data

    def messages(self, p):
        for raw in p.stdout:
            msg = raw.decode("ascii", "ignore").strip()
            if msg.startswith("LISTEN "):
                self.ip = str(ipaddress.IPv4Address(msg.split()[-1]))
                self.status = "正在连接开发板"
            elif msg == "UPLOAD":
                self.status = "正在通过热点传送临时程序"
            elif msg == "READY":
                self.status = "摄像头已就绪，等待首帧"
            elif msg.startswith("FAIL "):
                self.fail = msg[5:]
            elif msg.startswith("VIEW_RC=") and msg != "VIEW_RC=0":
                self.fail = msg
            elif not msg.startswith(("VIEW_STOP ", "VIEW_RC=", "VIEW_IO ", "CLEAN")):
                if not self.ip and (
                    "ErrorId" in msg or "Exception" in msg or "CategoryInfo" in msg
                ):
                    log("PowerShell " + msg[:180])
                continue
            log(msg)

    def run(self):
        proc = None
        reader = None
        try:
            if not (ROOT / "taurus_view").is_file():
                raise ValueError("BUILD")
            token = secrets.token_hex(16)
            pc = getpc()
            port = 49152 + secrets.randbelow(15000)
            shell = shutil.which("pwsh.exe") or "powershell.exe"
            env = os.environ.copy()
            if shell == "powershell.exe":
                env.pop("PSModulePath", None)
            proc = subprocess.Popen(
                [
                    shell,
                    "-NoProfile",
                    "-NonInteractive",
                    "-File",
                    str(ROOT / "link.ps1"),
                    "-Pc",
                    pc,
                    "-Port",
                    str(port),
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW,
                env=env,
            )
            proc.stdin.write(token.encode() + b"\n")
            proc.stdin.close()
            reader = threading.Thread(target=self.messages, args=(proc,), daemon=True)
            reader.start()
            deadline = time.monotonic() + 105
            while not self.ip:
                if proc.poll() is not None or time.monotonic() > deadline:
                    raise ValueError(self.fail or "SERIAL")
                if self.stop.wait(0.15):
                    return
            if not same_lan(pc, self.ip):
                raise ValueError("NETWORK")
            with socket.create_connection(
                (self.ip, port), timeout=5, source_address=(pc, 0)
            ) as sock:
                self.link = sock
                sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                sock.settimeout(42)
                sock.sendall(token.encode("ascii"))
                self.status = "正在启动 IMX335 和识别模型"
                prev = None
                previous_mode = None
                self.start = time.monotonic()
                while not self.stop.is_set() and time.monotonic() - self.start < 595:
                    if time.monotonic() - self.last_seen > 26:
                        log("页面未再请求数据，停止采集")
                        break
                    mode = self.requested
                    sent = time.monotonic()
                    sock.sendall(b"F" if mode == "hand" else b"T")
                    buf = bytearray(N + 80)
                    remain = memoryview(buf)
                    while len(remain):
                        count = sock.recv_into(remain)
                        if not count:
                            raise ConnectionError()
                        remain = remain[count:]
                    if self.stop.is_set():
                        break
                    m = self.ingest(buf, mode, sent)
                    if previous_mode != mode:
                        log(f"已收到{MODES[mode]}画面 frame={m[1]}", True)
                        previous_mode = mode
                    if m[11] > m[9]:
                        self.boxes += 1
                        if self.boxes == 1:
                            log(f"首次检出主手框 frame={m[1]}")
                    if m[8]:
                        log(
                            f"{MODES[mode]}确认 {LABELS[mode][m[6]]} frame={m[1]} label={m[6]} score={m[5] * 100 // 4096}% count={m[7]}"
                        )
                    if prev is not None and prev != buf[80::509]:
                        self.changes += 1
                    prev = buf[80::509]
                    self.status = "实时预览"
                    if self.frame in (1, 10, 30, 60) or self.frame % 100 == 0:
                        log(
                            f"frames={self.frame} changed={self.changes} browser={self.shown} boxes={self.boxes} count={self.count} elapsed={m[2] / 1000:.1f}s"
                        )
        except Exception as ex:
            if not self.stop.is_set():
                self.fail = self.fail or (
                    str(ex) if isinstance(ex, ValueError) else type(ex).__name__
                )
                log("连接结束 " + self.fail)
        finally:
            self.finished = time.monotonic()
            self.latest = None
            self.stop.set()
            self.status = "正在释放相机和串口"
            if proc:
                try:
                    proc.wait(timeout=42)
                    if reader:
                        reader.join(2)
                except subprocess.TimeoutExpired:
                    self.fail = "CLEANUP"
            self.status = "预览已结束"
            self.done.set()
            log(
                f"本机预览结束，共接收 {self.frame} 帧，浏览器最后确认帧号 {self.shown}，有主框 {self.boxes} 帧，已确认 {self.count} 次，结果 {self.fail or '正常结束'}。",
                True,
            )


def serve(*, demo=False, manual=False, port=None, directory=None):
    """Run the same workspace with either a board or manual sample events."""
    desk = Workbench(directory, demo=demo)
    view = Session(desk)
    try:
        with Server(view, port if port is not None else (18739 if demo else 18736)) as http:
            url = f"http://{http.host}/"
            print(url, flush=True)
            task = None
            if demo:
                view.status = "本机演示"
            else:
                log(
                    f"启动 [视觉监控](./Taurus预览/{LOG.name})，仅限本机 {http.host}，不保存画面。",
                    True,
                )
                task = threading.Thread(target=view.run)
                task.start()
            try:
                if not manual and hasattr(os, "startfile"):
                    os.startfile(url)
                while not (view.stop.is_set() if demo else view.done.is_set()):
                    http.handle_request()
                if not demo:
                    end = time.monotonic() + 6
                    while time.monotonic() < end:
                        http.handle_request()
            except KeyboardInterrupt:
                pass
            finally:
                view.stop.set()
                if task:
                    task.join()
    finally:
        desk.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Taurus 智慧食堂工作台")
    parser.add_argument("--demo", action="store_true", help="本机演示，不打开串口")
    parser.add_argument("--manual", action="store_true", help="不自动打开浏览器")
    parser.add_argument("--port", type=int, help="本机 HTTP 端口")
    serve(**vars(parser.parse_args()))
