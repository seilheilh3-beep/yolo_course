"""Locate the course source tree and compiler without copying either into Git."""
import os
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent
COURSE = Path(os.environ.get('TAURUS_COURSE', ROOT/'Taurus_新板烧录与板端源码'/'板端源码')).expanduser().resolve()
SDK = COURSE / 'sdk'
SRC = COURSE / 'src'
if not (SDK/'lib'/'libc.so').is_file() or not (SRC/'decision.c').is_file():
    raise SystemExit('Set TAURUS_COURSE to the absolute course directory containing sdk/ and src/.')
ZIG = os.getenv('TAURUS_ZIG') or shutil.which('zig')
if not ZIG:
    try:
        import ziglang
    except ImportError:
        raise SystemExit('Install ziglang==0.13.0 or set TAURUS_ZIG to the compiler executable.')
    ZIG = str(Path(ziglang.__file__).parent / ('zig.exe' if os.name == 'nt' else 'zig'))
if subprocess.check_output([ZIG, 'version'], text=True).strip() != '0.13.0':
    raise SystemExit('Use Zig 0.13.0.')
