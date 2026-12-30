"""Link a separate preview from the course SDK and four-angle sources."""
from pathlib import Path
import os, subprocess
root = Path(__file__).resolve().parent
os.chdir(root)
angles = root.parent / 'Taurus多角度'
import sys
sys.path.insert(0, str(root.parent))
from course import SDK as sdk, SRC, ZIG as zig
cache = root / 'obj'
cache.mkdir(exist_ok=True)
os.environ['ZIG_GLOBAL_CACHE_DIR'] = str(cache / 'global')
os.environ['ZIG_LOCAL_CACHE_DIR'] = str(cache / 'local')
includes = ['-I'+str(angles/'src'), '-I'+str(SRC)] + ['-I'+d for d in sorted({str(h.parent) for h in sdk.rglob('*.h')})]
flags = ['-target','arm-linux-musleabi','-mcpu=cortex_a7','-mfloat-abi=softfp','-mfpu=neon-vfpv4',
         '-std=gnu11','-O2','-ffunction-sections','-fdata-sections','-fno-stack-protector','-fno-strict-aliasing',
         '-fno-unwind-tables','-fno-asynchronous-unwind-tables','-fno-pie','-fno-common','-D_GNU_SOURCE',
         '-DSENSOR0_TYPE=SONY_IMX335_MIPI_4M_30FPS_12BIT','-DSENSOR1_TYPE=SONY_IMX335_MIPI_4M_30FPS_12BIT']
sources = [root/'preview.c',SRC/'start.c',SRC/'decision.c']+[angles/'src'/f for f in ('angles.c','infer.c')]
objects=[]
for file in sources+sorted(sdk.rglob('*.c')):
    obj=cache/(file.stem+'.o')
    subprocess.run([zig,'cc',*flags,*includes,*(['-Wall','-Wextra','-Werror'] if file in sources and file.parent != SRC else ['-w']),'-c',file,'-o',obj],check=True)
    objects.append(obj)
libs=sorted('-l'+p.name[3:-3] for p in (sdk/'lib').glob('lib*.so') if p.name!='libc.so')
subprocess.run([zig,'ld.lld','-m','armelf_linux_eabi','-e','_start','--gc-sections','--strip-all','-z','noexecstack',
    '--dynamic-linker=/lib/ld-musl-arm.so.1','--no-undefined','--allow-shlib-undefined',
    '-L'+str(sdk/'lib'),'--no-as-needed','-o','taurus_view',*objects,*libs,'-lc'],check=True)
print('taurus_view',Path('taurus_view').stat().st_size)
