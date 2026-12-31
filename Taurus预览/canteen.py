"""Canteen events, kept separately from frame telemetry and camera pixels."""

import csv
import io
import os
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path

from monitor import GROUP_INDEX, GROUPS, LABELS

SCENES = {"general": "通用分类", "kitchen": "食堂后厨", "return": "餐盘回收"}
LEVELS = {"normal": "正常", "reminder": "分离提醒", "danger": "红色告警"}
GESTURES = ("fist", "point", "ok", "palm", "victory", "pinch", "phone")
MEALS = ("早餐", "午餐", "晚餐")
SCORES = (
    98.6,
    97.4,
    94.2,
    95.1,
    96.8,
    92.4,
    99.1,
    93.6,
    89.2,
    91.6,
    96.3,
    92.1,
    96.2,
    95.7,
    91.1,
    97.3,
    90.5,
    96.7,
    93.8,
    97.1,
)
COLUMNS = (
    "记录时间",
    "场景",
    "识别类别",
    "垃圾分组",
    "模型得分（%）",
    "告警级别",
    "处理状态",
    "确认时间",
    "数据来源",
    "餐次",
)


def classify(scene, item):
    """Course grouping is fixed. The collection point determines the response."""
    if scene not in SCENES or type(item) is not int or not 0 <= item < len(GROUP_INDEX):
        raise ValueError("Invalid scene or item")
    group = GROUP_INDEX[item]
    standard = ("投入厨余垃圾桶", "单独投入有害垃圾箱", "清空后投入可回收物箱", "投入其他垃圾桶")
    if scene == "general" or group == 0:
        return "normal", standard[group]
    if group == 1:
        return "danger", "停止混投，移至有害垃圾箱"
    if scene == "return" and item == 19:
        return "reminder", "碟子放至餐具回收架"
    if group == 2:
        return "reminder", "分离残余，清空后回收" if scene == "return" else "分开收集可回收物"
    return "reminder", "分离后投入其他垃圾桶"


def meal(hour):
    return 0 if hour < 11 else 1 if hour < 16 else 2


def local_time(ms):
    return datetime.fromtimestamp(ms / 1000)


def milliseconds():
    return time.time_ns() // 1_000_000


def export_rows(records, filters):
    """Both downloads use the same local calendar and category predicates."""

    def value(key):
        entry = filters.get(key, "")
        return "" if entry == "all" else entry

    start, end = value("from"), value("to")
    for date in (start, end):
        if date and datetime.strptime(date, "%Y-%m-%d").strftime("%Y-%m-%d") != date:
            raise ValueError("Invalid date")
    if start and end and start > end:
        raise ValueError("Invalid range")
    for key, valid in (
        ("scene", SCENES),
        ("group", range(4)),
        ("item", range(20)),
        ("meal", range(3)),
    ):
        if value(key) and value(key) not in map(str, valid):
            raise ValueError("Invalid filter")

    result = []
    for r in reversed(records):
        stamp = local_time(r["time"])
        day = stamp.strftime("%Y-%m-%d")
        item = r["itemId"]
        group = GROUP_INDEX[item]
        period = meal(stamp.hour)
        if (start and day < start) or (end and day > end):
            continue
        if any(
            value(k) and value(k) != str(v)
            for k, v in (("scene", r["scene"]), ("group", group), ("item", item), ("meal", period))
        ):
            continue
        ack = r["ackTime"]
        status = (
            "无须处理" if r["level"] != "danger" else ("已处理" if ack is not None else "待处理")
        )
        result.append(
            (
                stamp.strftime("%Y-%m-%d %H:%M:%S"),
                SCENES[r["scene"]],
                LABELS["trash"][item],
                GROUPS[group],
                r["score"],
                LEVELS[r["level"]],
                status,
                local_time(ack).strftime("%Y-%m-%d %H:%M:%S") if ack is not None else "",
                {"seed": "示例数据", "demo": "模拟投放", "board": "开发板"}[r["source"]],
                MEALS[period],
            )
        )
    return result


def history_file(records, filters, excel=False):
    rows = export_rows(records, filters)
    if not excel:
        text = io.StringIO(newline="")
        writer = csv.writer(text)
        writer.writerow(COLUMNS)
        writer.writerows(rows)
        return text.getvalue().encode("utf-8-sig")

    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill

    wb = Workbook()
    sheet = wb.active
    sheet.title = "分类记录"
    sheet.append(COLUMNS)
    for row in rows:
        sheet.append(row)
    for cell, width in zip(sheet[1], (23, 15, 15, 15, 19, 14, 14, 23, 14, 12)):
        cell.font = Font(bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor="243141")
        sheet.column_dimensions[cell.column_letter].width = width
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions
    summary = wb.create_sheet("分类汇总")
    summary.append(("类别", "次数", "占比"))
    for name in GROUPS:
        count = sum(r[3] == name for r in rows)
        summary.append((name, count, count / max(len(rows), 1)))
        summary.cell(summary.max_row, 3).number_format = "0.0%"
    summary.column_dimensions["A"].width = 18
    summary.column_dimensions["C"].width = 14
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


class Workbench:
    """One local operator session. Only confirmed items enter the history."""

    def __init__(self, directory=None, *, demo=False):
        root = Path(
            directory
            or os.getenv("TAURUS_DATA")
            or Path(__file__).resolve().parents[1] / ".taurus-data"
        )
        root.mkdir(exist_ok=True, parents=True)
        self.demo = demo
        self.path = root / ("demo.sqlite3" if demo else "board.sqlite3")
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.path, check_same_thread=False, timeout=5)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY,
                itemId INTEGER NOT NULL CHECK (itemId BETWEEN 0 AND 19),
                scene TEXT NOT NULL CHECK (scene IN ('general', 'kitchen', 'return')),
                time INTEGER NOT NULL,
                score REAL NOT NULL CHECK (score BETWEEN 0 AND 100),
                level TEXT NOT NULL CHECK (level IN ('normal','danger','reminder')),
                ackTime INTEGER,
                source TEXT NOT NULL CHECK (source IN ('board','demo','seed'))
            );
            CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
        """)
        self.version = 0
        self.frame = 0
        self.mode = "trash"
        self.paused = False
        self.visible = None
        self.recorded = False
        self.gestures = []
        self.command_number = 0
        self.scene = self.setting("scene") or "kitchen"
        if demo and not self.setting("initialized"):
            with self.db:
                self._seed()
                self._remember("initialized", "1")
                self._remember("visible", "0")
                self._remember("recorded", "1")
        if demo:
            raw = self.setting("visible")
            self.visible = int(raw) if raw else None
            self.recorded = self.setting("recorded") == "1"
        self._records = None

    def close(self):
        with self.lock:
            self.db.close()

    def setting(self, key):
        row = self.db.execute("SELECT value FROM settings WHERE name=?", (key,)).fetchone()
        return row[0] if row else None

    def _remember(self, key, value):
        self.db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (key, value))

    def _seed(self):
        from examples import example_events

        for stamp, item, scene, ack in example_events():
            self._insert(item, SCORES[item], scene, stamp, "seed", ack)

    def _insert(self, item, score, scene, stamp, source, ack=None):
        level = classify(scene, item)[0]
        self.db.execute(
            "INSERT INTO events(itemId,scene,time,score,level,ackTime,source) VALUES (?,?,?,?,?,?,?)",
            (item, scene, stamp, score, level, ack if level == "danger" else None, source),
        )
        self._records = None

    def _acknowledge(self, event_id):
        if type(event_id) is not int or not 0 < event_id < 2**63:
            raise ValueError("Invalid event")
        result = self.db.execute(
            "UPDATE events SET ackTime=? WHERE id=? AND level='danger' AND ackTime IS NULL",
            (milliseconds(), event_id),
        )
        self._records = None
        return bool(result.rowcount)

    def _scene(self, name):
        if name not in SCENES:
            raise ValueError("Invalid scene")
        if self.scene != name:
            self.scene = name
            self.recorded = False
            self._remember("scene", name)

    def _gesture(self, name):
        if self.mode != "hand" or name not in GESTURES:
            raise ValueError("Invalid gesture")
        if name == "palm":
            self.paused = True
            outcome = "暂停计数"
        elif name == "fist":
            self.mode, self.paused = "trash", False
            outcome = "恢复分类"
        elif name == "victory":
            order = list(SCENES)
            self._scene(order[(order.index(self.scene) + 1) % len(order)])
            outcome = "切换至" + SCENES[self.scene]
        elif name == "ok":
            row = self.db.execute(
                "SELECT id,itemId FROM events WHERE level='danger' AND ackTime IS NULL ORDER BY id DESC LIMIT 1"
            ).fetchone()
            if row and self._acknowledge(row["id"]):
                outcome = LABELS["trash"][row["itemId"]] + "告警已处理"
            else:
                outcome = "暂无待处理告警"
        elif name == "point":
            outcome = "查看统计"
        else:
            outcome = "无绑定指令"
        self.command_number += 1
        self.gestures.insert(
            0,
            {
                "id": name,
                "number": self.command_number,
                "time": milliseconds(),
                "message": LABELS["hand"][GESTURES.index(name)] + " · " + outcome,
            },
        )
        del self.gestures[3:]

    def _item(self, item):
        if self.mode != "trash":
            raise ValueError("Wrong mode")
        if item is not None and (type(item) is not int or not 0 <= item < 20):
            raise ValueError("Invalid item")
        if self.visible == item:
            return False
        self.visible = item
        self.recorded = item is not None and not self.paused
        if self.recorded:
            self._insert(item, SCORES[item], self.scene, milliseconds(), "demo")
        return True

    def control(self, action, value=None):
        """One transaction per operator action, with no synthetic inputs in board mode."""
        with self.lock, self.db:
            changed = True
            if action == "scene":
                self._scene(value)
            elif action == "mode" and value in ("hand", "trash"):
                self.mode = value
            elif action == "resume":
                self.paused = False
            elif action == "ack":
                changed = self._acknowledge(value)
            elif action == "item" and self.demo:
                changed = self._item(value)
            elif action == "gesture" and self.demo and value in GESTURES[:5]:
                self._gesture(value)
            else:
                raise ValueError("Invalid command")
            if changed:
                if self.demo:
                    self._remember("visible", "" if self.visible is None else str(self.visible))
                    self._remember("recorded", str(int(self.recorded)))
                self.version += 1
            return changed

    def accept_frame(self, meta, mode):
        """Consume board confirmations once even if the browser skipped this frame."""
        with self.lock:
            if self.demo or meta[1] <= self.frame:
                return
            self.frame = meta[1]
            if mode != self.mode:  # last in-flight reply to the previous model request
                return
            if mode == "trash" and meta[3] == 0 and self.visible is not None:
                self.visible, self.recorded = None, False
                self.version += 1
            if not meta[8]:
                return
            if (
                meta[8] != 1
                or meta[3] != 3
                or not 0 <= meta[6] < len(LABELS[mode])
                or not 0 <= meta[5] <= 4096
            ):
                raise ValueError("Invalid confirmation")
            with self.db:
                if mode == "hand":
                    self._gesture(GESTURES[meta[6]])
                else:
                    # Switching models rearms the board. Do not recount a card left in place.
                    if self.visible == meta[6]:
                        return
                    self.visible = meta[6]
                    self.recorded = not self.paused
                    if self.recorded:
                        self._insert(
                            meta[6],
                            round(meta[5] * 100 / 4096, 1),
                            self.scene,
                            milliseconds(),
                            "board",
                        )
                self.version += 1

    def records(self):
        with self.lock:
            if self._records is None:
                self._records = [
                    dict(row) for row in self.db.execute("SELECT * FROM events ORDER BY id")
                ]
            return self._records

    def snapshot(self, version=None):
        with self.lock:
            if str(self.version) == version:
                return None
            return {
                "version": self.version,
                "demo": self.demo,
                "mode": self.mode,
                "scene": self.scene,
                "paused": self.paused,
                "records": self.records(),
                "visibleItemId": self.visible,
                "visibleRecorded": self.recorded,
                "gestures": self.gestures.copy(),
                "labels": LABELS,
                "groupIndex": GROUP_INDEX,
                "groups": GROUPS,
                "rules": [classify(self.scene, i)[1] for i in range(len(GROUP_INDEX))],
            }
