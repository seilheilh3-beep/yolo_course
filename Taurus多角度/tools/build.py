"""Reproducible app build. Python 3.10+, Zig 0.13.0, no WSL/container."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import os,sys,subprocess,hashlib
ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
sys.path.insert(0, str(ROOT.parent))
from course import SDK, SRC, ZIG
WORK = ROOT / ".build-work"
WORK.mkdir(exist_ok=True)
BUILD=Path(os.environ.get("TAURUS_BUILD", str(WORK/"objects" if WORK.is_dir() else ROOT/"build")))
BUILD.mkdir(parents=True,exist_ok=True)
OUT=Path("dist"); OUT.mkdir(exist_ok=True)
if WORK.is_dir():os.environ.setdefault("ZIG_GLOBAL_CACHE_DIR",str(WORK/"zcache"))
os.environ.setdefault("ZIG_LOCAL_CACHE_DIR",str(BUILD/"zig-local"))
def run(args):
    r=subprocess.run([ZIG]+list(map(str,args)),stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    result=r.stdout.decode("utf-8","replace")
    if result:print(result,flush=True)
    if r.returncode:raise RuntimeError("command failed: zig "+" ".join(map(str,args[:8])))
    return result
def digest(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def build_arm():
    replay="--replay" in sys.argv
    if not Path('src/main.c').is_file():raise FileNotFoundError('Missing src/main.c')
    dirs=sorted({p.parent.as_posix() for p in SDK.rglob("*.h")})
    flags=["cc","-target","arm-linux-musleabi","-mcpu=cortex_a7","-mfloat-abi=softfp","-mfpu=neon-vfpv4",
        "-std=gnu11","-O2","-ffunction-sections","-fdata-sections","-fno-stack-protector","-fno-strict-aliasing",
        "-fno-unwind-tables","-fno-asynchronous-unwind-tables","-fno-pie","-fno-common","-D_GNU_SOURCE",
        "-DSENSOR0_TYPE=SONY_IMX335_MIPI_4M_30FPS_12BIT","-DSENSOR1_TYPE=SONY_IMX335_MIPI_4M_30FPS_12BIT",
        "-Isrc","-I"+str(SRC),*["-I"+p for p in dirs]]
    def compile_file(p):
        obj=BUILD / (p.stem+".o")
        opts=["-Wall","-Wextra","-Werror"] if p.parent==Path("src") else ["-Wno-unused-value","-Wno-format-security","-Wno-pointer-sign","-Wno-format","-Wno-logical-op-parentheses","-Wno-parentheses-equality","-Wno-unused-command-line-argument"]
        run(flags+opts+["-c",p,"-o",obj])
        return obj
    sources=sorted(SDK.rglob("*.c"))+sorted(Path("src").glob("*.c"))
    sources.extend(SRC/f for f in ("decision.c","hud.c","output.c","panel.c","start.c"))
    if replay:
        # The test entry includes infer.c to exercise its internal hand pipeline.
        sources.remove(Path("src/main.c"))
        sources.remove(Path("src/infer.c"))
        sources.append(Path("tools/replay.c"))
    assert len({p.stem for p in sources})==len(sources)
    with ThreadPoolExecutor(3) as jobs:obj=list(jobs.map(compile_file,sources))
    print("ARM source units",len(obj),flush=True)
    if "objects" in sys.argv:return
    libs=sorted(p.name[3:-3] for p in (SDK/"lib").glob("lib*.so") if p.name!="libc.so")
    exe=OUT/("angles_replay" if replay else "taurus_angles")
    run(["ld.lld","-m","armelf_linux_eabi","-e","_start","--gc-sections","--strip-all" if replay else "--strip-debug","-z","noexecstack",
         "--dynamic-linker=/lib/ld-musl-arm.so.1","--no-undefined","--allow-shlib-undefined",
         "-L"+str(SDK/"lib"),"--no-as-needed","-o",exe,*obj,*["-l"+x for x in libs],"-lc"])
    print("ARM",exe,exe.stat().st_size,digest(exe))

if __name__=="__main__":
    if run(["version"]).strip()!="0.13.0":sys.exit("Use Zig 0.13.0")
    build_arm()
