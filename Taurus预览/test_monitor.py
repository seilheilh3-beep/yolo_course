"""Run offline tests with python -B test_monitor.py. No serial or camera access."""

import io
import sys

from openpyxl import load_workbook

import view
from monitor import Metrics, report


def sample(i, mode, label, num, event):
    hand = mode == "hand"
    return (
        0x31564154,
        i,
        i * 160,
        3 if event else 4,
        label,
        4000,
        label,
        num,
        int(event),
        *((150, 42, 335, 310) if hand else (0, 0, 0, 0)),
        0,
        0,
        0,
        0,
        label,
        int(hand) * 2 - 1,
        view.N,
    )


def test():
    assert view.same_lan("192.168.43.7", "192.168.43.12")
    assert view.same_lan("172.20.10.2", "172.20.10.3")
    assert not view.same_lan("192.168.43.7", "192.168.44.7")
    assert not view.same_lan("10.3.2.5", "10.3.2.5")
    assert not view.same_lan("203.0.113.7", "203.0.113.9")
    m = Metrics()
    m.add(sample(1, "hand", 3, 1, True), 0, "hand")
    m.add(sample(2, "hand", 3, 1, False), 0.1, "hand")
    m.add(sample(3, "trash", 6, 1, True), 2.1, "trash")
    m.add(sample(4, "hand", 0, 2, True), 3.1, "hand")
    stats = m.snapshot(4)
    assert stats["bins"] == [[2, 2, 1, 0], [0, 0, 0, 0], [1, 0, 1, 0], [1, 1, 1, 0]]
    assert stats["counts"]["hand"][3] == 1 and stats["counts"]["trash"][6] == 1
    assert stats["by_mode"] == {"hand": 3, "trash": 1}
    wb = load_workbook(io.BytesIO(report(stats)))
    assert wb["确认记录"]["C2"].value == "张掌" and wb["确认记录"]["D3"].value == "有害垃圾"
    assert wb["确认记录"].max_row == 4 and wb["分类汇总"].max_row == 28
    assert wb["逐秒趋势"]["B3"].value == 0 and wb["会话"]["C2"].value == 2
    assert load_workbook(io.BytesIO(report(Metrics().snapshot(0))))["确认记录"].max_row == 1
    print("PASS modes, consecutive holds, gaps, Excel round-trip and empty report", flush=True)


if __name__ == "__main__":
    test()
    if "--demo" in sys.argv:
        view.serve(demo=True, manual=True)
