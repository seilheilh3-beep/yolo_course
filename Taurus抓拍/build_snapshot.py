"""Build only the standalone snapshot tool using the course SDK and compiler settings."""
from pathlib import Path
import os,subprocess,concurrent.futures,sys
replay='--replay' in sys.argv
hand='--hand' in sys.argv
multi='--multi' in sys.argv
if sum((replay,hand,multi))>1:raise ValueError('select one tool')
here=Path(__file__).resolve().parent
sys.path.insert(0,str(here.parent))
from course import COURSE as base, ZIG as zig
os.chdir(base)
build=here/'obj'
build.mkdir(exist_ok=True)
os.environ['ZIG_GLOBAL_CACHE_DIR']=str(build/'global')
os.environ['ZIG_LOCAL_CACHE_DIR']=str(build/'local')
sources=[Path('src/start.c'),here/'snapshot.c']+[p for p in Path('sdk').rglob('*.c') if p.stem in {
    'sample_comm_isp','sample_comm_vi','sample_comm_vpss','sample_comm_sys',
    'vgs_img','sample_media_ai','misc_util','ive_img','sample_comm_vo'}]
if replay or hand or multi:
    sources[1]=here/('multi.c' if multi else 'hand90.c' if hand else 'replay.c')
    sources.append(Path('src/decision.c'))
    sources.extend(p for p in Path('sdk').rglob('*.c') if p.stem in {
        'sample_comm_nnie','sample_comm_svp','ai_infer_process','sample_svp_nnie_software'})
def compile_unit(src):
    obj=build/(src.stem+'.o')
    flags=['cc','-target','arm-linux-musleabi','-mcpu=cortex_a7','-mfloat-abi=softfp','-mfpu=neon-vfpv4',
        '-std=gnu11','-Oz','-ffunction-sections','-fdata-sections','-fno-stack-protector',
        '-fno-strict-aliasing','-fno-unwind-tables','-fno-asynchronous-unwind-tables','-fno-pie',
        '-D_GNU_SOURCE','-DSENSOR0_TYPE=SONY_IMX335_MIPI_4M_30FPS_12BIT',
        '-DSENSOR1_TYPE=SONY_IMX335_MIPI_4M_30FPS_12BIT','-Isrc']
    flags+=['-I'+d for d in sorted({p.parent.as_posix() for p in Path('sdk').rglob('*.h')})]
    if src.name not in ('snapshot.c','replay.c','hand90.c','multi.c'):flags+=['-w']
    subprocess.run([zig,*flags,'-c',src,'-o',obj],check=True)
    return obj
with concurrent.futures.ThreadPoolExecutor(3) as pool:
    objects=list(pool.map(compile_unit,sources))
libs=sorted('-l'+p.name[3:-3] for p in Path('sdk/lib').glob('lib*.so') if p.name!='libc.so')
exe=here/('taurus_multi' if multi else 'taurus_hand90' if hand else 'taurus_replay' if replay else 'taurus_snap')
subprocess.run([zig,'ld.lld','-m','armelf_linux_eabi','-e','_start','--gc-sections','--strip-all',
    '-z','noexecstack','--dynamic-linker=/lib/ld-musl-arm.so.1','--no-undefined',
    '--allow-shlib-undefined','-Lsdk/lib','--no-as-needed','-o',exe,*objects,*libs,'-lc'],check=True)
print(exe.stat().st_size)
