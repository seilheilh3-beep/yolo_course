"""Deterministic sample history for a new demo database only."""

from datetime import datetime, timedelta


def example_events():
    now = datetime.now()
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    mix = (
        0,
        1,
        2,
        15,
        3,
        5,
        9,
        0,
        3,
        13,
        1,
        18,
        2,
        4,
        0,
        2,
        5,
        15,
        0,
        1,
        2,
        13,
        3,
        16,
        1,
        2,
        5,
        19,
        0,
        3,
        13,
        1,
        4,
        0,
        2,
        5,
        15,
        0,
    )

    def event(when, item, scene):
        ack = min(now, when + timedelta(seconds=30))
        return int(when.timestamp() * 1000), item, scene, int(ack.timestamp() * 1000)

    for day, volume in enumerate((31, 45, 37, 49, 28, 42)):
        date = midnight - timedelta(days=6 - day)
        for i in range(volume):
            stamp = date + timedelta(
                minutes=420 + 760 * (i + 1) // (volume + 1), seconds=i * 7 % 60
            )
            scene = ("kitchen", "return", "kitchen", "general")[(day + i) % 4]
            item = mix[(i * 13 + day * 3) % len(mix)]
            if item == 9:
                item = (7, 8, 6, 7, 9, 8)[day]
            if i == 9 and day % 2 == 0:
                item = 6
            yield event(stamp, item, scene)

    elapsed = now - midnight
    index = 0
    for hour, volume in enumerate((5, 4, 9, 7, 8, 5)):
        for n in range(volume):
            minutes = (5 - hour) * 60 + (volume - n) * 4 + 8
            stamp = (
                midnight + elapsed * ((335 - minutes) / 335)
                if elapsed < timedelta(hours=6)
                else now - timedelta(minutes=minutes)
            )
            scene = "return" if index % 7 == 0 else "general" if index % 4 == 0 else "kitchen"
            yield event(stamp, mix[index], scene)
            index += 1
