"""Check trace completeness and replay consistency using saved text only."""
from collections import Counter
from pathlib import Path
import os
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
BASE = Path(os.getenv("TAURUS_BASELINE", "baseline.log"))


def rows(path, prefix):
    lines = path.read_text(encoding="utf-8-sig").splitlines()
    return [dict(re.findall(r"(\w+)=(\S+)", line)) for line in lines if line.startswith(prefix)]


def check(condition, msg):
    if not condition:
        raise ValueError(msg)


def live(path):
    frames = rows(path, "F=")
    stop, = rows(path, "STOP ")
    check(rows(path, "ANGLES_RC=") == [{"ANGLES_RC": "0"}], "exit status")
    check(len(frames) == int(stop["frames"]) > 0, "incomplete trace")
    metrics = Counter()
    last = 0
    for number, frame in enumerate(frames, 1):
        check(int(frame["F"]) == number and int(frame["ms"]) >= last, f"timing at {number}")
        last = int(frame["ms"])
        check(len(frame["votes"].split(",")) == 4, f"vote fields at {number}")
        check(all(k in frame for k in ("locked","streak","absent","candidate","box")), "trace fields")
        for key in ("retry","recovered","event","conflict"):
            metrics[key] += int(frame[key])
        metrics["acceptedRetry"] += int(frame["event"]) * int(frame["recovered"])
        metrics["classified"] += frame["box"] != "0,0,0,0"
    for key in ("retry","recovered","acceptedRetry"):
        check(metrics[key] == int(stop[key]), f"mismatched {key}")
    print(path.name, len(frames), "frames", round(len(frames)*1000/max(int(stop["ms"]),1),2),
          "fps", dict(metrics), "errors", stop["errors"])


def replay(path):
    def sample_id(p):
        return re.findall(r"^INPUT ([a-f0-9]{8})$",p.read_text(encoding="utf-8-sig"),re.M)
    check(len(sample_id(path)) == 1 and sample_id(path) == sample_id(BASE), "sample mismatch")
    check(rows(path, "RUN_RC=") == [{"RUN_RC": "0"}], "replay exit status")
    baseline = {r["input"]: r for r in rows(BASE,"CASE ")}
    items = rows(path,"CASE ")
    lookup = {(r["input"], r["retry180"]): r for r in items}
    check(len(baseline)==6 and len(items)==len(lookup)==12, "missing or duplicate case")
    for angle, ref in baseline.items():
        normal, extra = lookup[angle,"0"], lookup[angle,"1"]
        for field in ("box","votes","rot","pred","q","conflict"):
            check(normal[field]==ref[field], f"input {angle} {field} differs from prototype")
        check(normal["tried"]=="0" and int(extra["tried"])==(normal["box"]=="0,0,0,0"),
              f"retry gating at {angle}")
        print(angle, normal["pred"], "->", extra["pred"], "recovered", extra["recovered"])
    print(path.name,"6/6 reference outputs matched, 6 retry comparisons")


if __name__=="__main__":
    if len(sys.argv)<2:
        sys.exit("Pass one or more angles-live or angles-replay log paths")
    for argument in sys.argv[1:]:
        path=Path(argument)
        if path.name.startswith("angles-live-"):
            live(path)
        elif path.name.startswith("angles-replay-"):
            replay(path)
        else:
            sys.exit(f"Unsupported log: {path}")
