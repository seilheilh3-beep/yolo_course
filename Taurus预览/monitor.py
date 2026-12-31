"""Keep only numeric telemetry and recognized classes, never camera pixels."""

import io
import threading
from datetime import datetime

MODES = {"hand": "手势识别", "trash": "垃圾分类"}
LABELS = {
    "hand": "握拳 食指 OK 张掌 胜利 指夹 电话".split(),
    "trash": "西瓜皮 蛋壳 鱼骨 茄子 葱 蘑菇 电池 化妆品 创可贴 纱布 玩偶 夹子 牙刷 牛奶盒 包 易拉罐 烟头 马桶 砖块 碟子".split(),
}
GROUPS = ["厨余垃圾", "有害垃圾", "可回收物", "其他垃圾"]
GROUP_INDEX = [0] * 6 + [1] * 4 + [2] * 6 + [3] * 4


class Metrics:
    def __init__(self):
        self.lock = threading.Lock()
        self.origin = None
        self.last = None
        self.events = []
        self.bins = []
        self.active = None
        self.counts = {k: [0] * len(v) for k, v in LABELS.items()}
        self.frames = 0
        self.by_mode = {"hand": 0, "trash": 0}

    def add(self, m, stamp, mode):
        with self.lock:
            # Validate the whole confirmation before mutating counters used by /report.
            if m[8] not in (0, 1) or bool(m[8]) != (m[3] == 3):
                raise ValueError("EVENT")
            if m[8] and not (0 <= m[6] < len(LABELS[mode]) and m[6] == m[4] and 0 <= m[5] <= 4096):
                raise ValueError("LABEL")
            if sum(self.counts[mode]) + m[8] != m[7]:
                raise ValueError("COUNT")
            if self.origin is None:
                self.origin = stamp
            self.last = stamp
            sec = int(stamp - self.origin)
            while len(self.bins) <= sec:
                self.bins.append([0, 0, 0, 0])
            sample = self.bins[sec]
            sample[0] += 1
            sample[1] += int(m[11] > m[9])
            sample[2] += m[8]
            sample[3] += int(m[3] == 7)
            self.frames = m[1]
            self.by_mode[mode] += 1
            self.active = mode
            if m[8]:
                self.counts[mode][m[6]] += 1
                self.events.append(
                    dict(
                        t=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                        mode=mode,
                        label=m[6],
                        num=m[7],
                        score=m[5] * 100 // 4096,
                        frame=m[1],
                    )
                )

    def snapshot(self, stamp):
        with self.lock:
            elapsed = 0 if self.origin is None else max(0, stamp - self.origin)
            # Only complete one-second intervals enter the graph. Gaps stay zero.
            n = int(elapsed)
            bins = self.bins[:n] + [[0, 0, 0, 0]] * max(0, n - len(self.bins))
            return dict(
                active=self.active,
                frames=self.frames,
                age=None if self.last is None else stamp - self.last,
                elapsed=n,
                events=self.events.copy(),
                counts={k: v.copy() for k, v in self.counts.items()},
                by_mode=self.by_mode.copy(),
                bins=bins,
                labels=LABELS,
                groups=GROUPS,
                groupIndex=GROUP_INDEX,
            )


def report(data):
    from openpyxl import Workbook
    from openpyxl.styles import Font, PatternFill

    wb = Workbook()
    wb.remove(wb.active)

    def sheet(name, headers, widths, rows):
        ws = wb.create_sheet(name)
        ws.append(headers)
        for row in rows:
            ws.append(row)
        for cell, width in zip(ws[1], widths):
            cell.font = Font(bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="106D68")
            ws.column_dimensions[cell.column_letter].width = width
        ws.freeze_panes = "A2"
        ws.auto_filter.ref = ws.dimensions

    def group(mode, label):
        return GROUPS[GROUP_INDEX[label]] if mode == "trash" else ""

    sheet(
        "会话",
        ["模式", "接收帧数", "确认次数"],
        [20, 18, 18],
        [(v, data["by_mode"][k], sum(data["counts"][k])) for k, v in MODES.items()],
    )
    sheet(
        "确认记录",
        ["本机时间", "模式", "类别", "垃圾分组", "模型得分 (%)", "帧号", "模式内累计"],
        [24, 16, 16, 18, 18, 13, 16],
        [
            (
                e["t"],
                MODES[e["mode"]],
                LABELS[e["mode"]][e["label"]],
                group(e["mode"], e["label"]),
                e["score"],
                e["frame"],
                e["num"],
            )
            for e in data["events"]
        ],
    )
    sheet(
        "分类汇总",
        ["模式", "类别", "垃圾分组", "确认次数"],
        [18, 18, 18, 16],
        [
            (MODES[k], label, group(k, i), data["counts"][k][i])
            for k, labels in LABELS.items()
            for i, label in enumerate(labels)
        ],
    )
    sheet(
        "逐秒趋势",
        ["第几秒", "接收帧数", "主手框帧数", "确认次数", "异常帧数"],
        [14, 16, 18, 16, 16],
        [(i + 1, *row) for i, row in enumerate(data["bins"])],
    )
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()
