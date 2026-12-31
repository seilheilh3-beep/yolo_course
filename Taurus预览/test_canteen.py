"""Run with python -B -m unittest -v test_canteen from this directory."""

import csv
import io
import json
import struct
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from openpyxl import load_workbook

from canteen import Workbench, classify, export_rows, history_file, meal
from view import N, Session
from webserver import STATIC, Server


def packet(frame, mode, label, total, status=3, score=4000):
    """Same 20-word header and 384 x 216 NV21 payload as preview.c."""
    hand = mode == "hand"
    box = (110, 30, 440, 300) if hand else (0, 0, 0, 0)
    meta = (
        0x31564154,
        frame,
        frame * 160,
        status,
        label,
        score,
        label,
        total,
        int(status == 3),
        *box,
        0,
        0,
        0,
        0,
        label,
        1 if hand else -1,
        N,
    )
    return struct.pack("<20i", *meta) + bytes([90]) * 82944 + bytes([155, 115]) * 20736


class LocalStore(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.directory = Path(folder.name)

    def store(self, demo=False):
        desk = Workbench(self.directory, demo=demo)
        self.addCleanup(desk.close)
        return desk

    def test_sixty_rules(self):
        for scene in ("kitchen", "general", "return"):
            for item in range(20):
                expected = (
                    "normal"
                    if scene == "general" or item < 6
                    else "danger"
                    if item < 10
                    else "reminder"
                )
                level, hint = classify(scene, item)
                self.assertEqual(level, expected)
                self.assertTrue(hint)
        self.assertIn("餐具", classify("return", 19)[1])
        self.assertIn("分离", classify("return", 15)[1])
        self.assertIn("有害", classify("kitchen", 6)[1])
        for item in (True, -1, 20, "0", None):
            with self.assertRaises(ValueError):
                classify("kitchen", item)

    def test_repeat_and_restart(self):
        demo = self.store(True)
        self.assertEqual(len(demo.records()), 270)
        demo.control("item", 6)
        self.assertFalse(demo.control("item", 6))
        demo.control("item", None)
        demo.control("item", 6)
        self.assertEqual(len(demo.records()), 272)
        target = demo.records()[-1]["id"]
        demo.control("ack", target)
        self.assertFalse(demo.control("ack", target))
        demo.control("scene", "return")
        reopened = self.store(True)
        self.assertEqual(reopened.records(), demo.records())
        self.assertEqual(reopened.scene, "return")
        self.assertEqual(reopened.records()[-1]["scene"], "kitchen")
        self.assertFalse(reopened.snapshot()["visibleRecorded"])
        board = self.store()
        self.assertEqual(board.records(), [])
        self.assertNotEqual(demo.path, board.path)
        with self.assertRaises(ValueError):
            board.control("item", 6)

    def test_gestures_and_no_camera_data(self):
        demo = self.store(True)
        demo.control("item", 6)
        demo.control("mode", "hand")
        for gesture in ("ok", "palm", "victory", "point"):
            demo.control("gesture", gesture)
        self.assertTrue(demo.paused)
        self.assertEqual(demo.scene, "return")
        self.assertIsNotNone(demo.records()[-1]["ackTime"])
        demo.control("mode", "trash")
        demo.control("item", 1)
        self.assertEqual(len(demo.records()), 271)
        demo.control("mode", "hand")
        demo.control("gesture", "fist")
        self.assertFalse(demo.paused)
        self.assertEqual(demo.mode, "trash")
        self.assertEqual(len(demo.gestures), 3)
        self.assertEqual(
            set(demo.records()[0]),
            {"id", "itemId", "time", "scene", "level", "ackTime", "source", "score"},
        )

    def test_duplicate_requests_are_idempotent(self):
        demo = self.store(True)
        with ThreadPoolExecutor(5) as pool:
            result = list(pool.map(lambda _: demo.control("item", 6), range(15)))
            self.assertEqual(sum(result), 1)
            event = demo.records()[-1]["id"]
            self.assertEqual(sum(pool.map(lambda _: demo.control("ack", event), range(15))), 1)

    def test_exports_match(self):
        demo = self.store(True)
        demo.control("item", 6)
        rows = demo.records()
        self.assertEqual([meal(h) for h in [0, 10, 11, 15, 16, 23]], [0, 0, 1, 1, 2, 2])
        selected = {
            "scene": "kitchen",
            "group": "1",
            "item": "6",
            "from": datetime.now().strftime("%Y-%m-%d"),
        }
        for filters in ({}, selected, {"group": "0", "item": "6"}, {"meal": "1"}):
            result = export_rows(rows, filters)
            data = history_file(rows, filters)
            self.assertTrue(data.startswith(b"\xef\xbb\xbf"))
            text = list(csv.reader(io.StringIO(data.decode("utf-8-sig"))))
            wb = load_workbook(io.BytesIO(history_file(rows, filters, True)))
            values = list(wb["分类记录"].values)
            self.assertEqual(len(values), len(result) + 1)
            self.assertEqual(
                text, [[str(v) if v is not None else "" for v in row] for row in values]
            )
            self.assertEqual(sum(r[1] for r in list(wb["分类汇总"].values)[1:]), len(result))
        self.assertEqual(len(export_rows(rows, selected)), 1)
        for filters in ({"from": "2026-02-29"}, {"item": "20"}, {"meal": "8"}, {"scene": "other"}):
            with self.assertRaises(ValueError):
                export_rows(rows, filters)

    def test_board_controls_without_a_browser(self):
        board = self.store()
        view = Session(board)

        def ingest(n, mode, label, total, status=3):
            return view.ingest(
                packet(n, mode, label, total, status), mode, time.monotonic() - 0.025
            )

        meta = ingest(1, "trash", 6, 1)
        board.accept_frame(meta, "trash")
        ingest(2, "trash", 6, 1, 4)
        self.assertEqual(len(board.records()), 1)
        self.assertEqual(board.records()[0]["source"], "board")
        self.assertGreaterEqual(view.telemetry()["latency"], 25)
        board.control("mode", "hand")
        ingest(3, "hand", 2, 1)
        self.assertIsNotNone(board.records()[0]["ackTime"])
        ingest(4, "hand", 3, 2)
        board.control("mode", "trash")
        ingest(5, "trash", 1, 2)
        self.assertEqual(len(board.records()), 1)
        board.control("mode", "hand")
        ingest(6, "hand", 4, 3)
        self.assertEqual(board.scene, "return")
        ingest(7, "hand", 1, 4)
        self.assertEqual(board.gestures[0]["id"], "point")
        ingest(8, "hand", 0, 5)
        self.assertEqual(board.mode, "trash")
        ingest(9, "trash", 19, 3)
        self.assertEqual(board.records()[-1]["level"], "reminder")
        board.control("mode", "hand")
        ingest(10, "hand", 0, 6)
        ingest(11, "trash", 19, 4)
        self.assertEqual(len(board.records()), 2)
        ingest(12, "trash", 20, 4, 0)
        ingest(13, "trash", 19, 5)
        self.assertEqual(len(board.records()), 3)
        self.assertEqual(self.store().records(), board.records())
        with self.assertRaisesRegex(ValueError, "PACKET"):
            ingest(13, "trash", 19, 5, 4)
        self.assertEqual(len(board.records()), 3)

    def test_invalid_confirmation_does_not_change_counters(self):
        board = self.store()
        view = Session(board)
        first = packet(1, "trash", 6, 1)
        view.ingest(first, "trash", time.monotonic())
        before = view.snapshot()
        history = board.snapshot()
        for field, value, reason in (
            (7, 3, "COUNT"),
            (8, 0, "EVENT"),
            (3, 4, "EVENT"),
            (5, 4097, "LABEL"),
            (6, 20, "LABEL"),
            (4, 1, "LABEL"),
        ):
            with self.subTest(field=field):
                damaged = bytearray(packet(2, "trash", 6, 2))
                struct.pack_into("<i", damaged, 4 * field, value)
                with self.assertRaisesRegex(ValueError, reason):
                    view.ingest(damaged, "trash", time.monotonic())
                for key in ("frames", "events", "by_mode", "counts"):
                    self.assertEqual(view.snapshot()[key], before[key])
                self.assertEqual(view.frame, 1)
                self.assertEqual(board.snapshot(), history)
        view.ingest(packet(2, "trash", 6, 1, 4), "trash", time.monotonic())
        self.assertEqual(view.frame, 2)

    def test_in_flight_frame_and_one_action_per_gesture(self):
        board = self.store()
        view = Session(board)
        board.control("mode", "hand")
        # A reply to the previous model request belongs only to the raw session report.
        view.ingest(packet(1, "trash", 6, 1), "trash", time.monotonic())
        self.assertEqual(board.records(), [])
        self.assertEqual(view.snapshot()["counts"]["trash"][6], 1)
        view.ingest(packet(2, "hand", 4, 1), "hand", time.monotonic())
        for n in range(3, 9):
            view.ingest(packet(n, "hand", 4, 1, 4), "hand", time.monotonic())
        self.assertEqual(board.scene, "return")
        self.assertEqual(len(board.gestures), 1)
        view.ingest(packet(9, "hand", 0, 2), "hand", time.monotonic())
        view.ingest(packet(10, "trash", 6, 2), "trash", time.monotonic())
        self.assertEqual(len(board.records()), 1)
        self.assertEqual(board.records()[0]["scene"], "return")
        self.assertEqual(board.records()[0]["level"], "danger")

    def test_http_and_existing_protocol(self):
        desk = self.store()
        session = Session(desk)
        server = Server(session, 0)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)

        def fetch(path, body=None, key=True):
            headers = {"X-Taurus": server.key} if key else {}
            req = Request(
                "http://" + server.host + path,
                data=None if body is None else json.dumps(body).encode(),
                headers=headers,
            )
            with urlopen(req, timeout=4) as resp:
                return resp.status, resp.read()

        self.assertIn(server.key.encode(), fetch("/", key=False)[1])
        for name in STATIC:
            self.assertTrue(fetch("/" + name, key=False)[1])
        self.assertFalse(json.loads(fetch("/workbench")[1])["demo"])
        self.assertEqual(fetch("/workbench?since=0")[0], 204)
        with self.assertRaises(HTTPError) as err:
            fetch("/action", {"action": "item", "value": 6})
        err.exception.close()
        self.assertEqual(err.exception.code, 403)
        with self.assertRaises(HTTPError) as err:
            fetch("/status", key=False)
        err.exception.close()
        self.assertEqual(err.exception.code, 403)
        self.assertEqual(fetch("/mode/hand", {})[1], b"ok")
        data = packet(1, "hand", 3, 1)
        session.ingest(data, "hand", time.monotonic() - 0.01)
        self.assertEqual(fetch("/frame?seen=0")[1], data)
        self.assertTrue(json.loads(fetch("/workbench?since=0")[1])["paused"])
        self.assertEqual(json.loads(fetch("/status")[1])["frames"], 1)
        wb = load_workbook(io.BytesIO(fetch("/report")[1]))
        self.assertEqual(wb["确认记录"]["C2"].value, "张掌")
        self.assertEqual(fetch("/stop", {})[0], 200)
        self.assertTrue(session.stop.is_set())


if __name__ == "__main__":
    unittest.main()
