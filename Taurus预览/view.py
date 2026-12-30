"""Local frame relay. No persistence of image data, no remote HTTP access."""
import os, sys, threading, time, socket, struct, subprocess, secrets, ipaddress
import json,shutil
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from monitor import Metrics, report, MODES, LABELS

ROOT=Path(__file__).resolve().parent
LOG=ROOT/('view-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'.log')
MD=ROOT.parent/'Taurus烧录操作记录.md'
URLKEY=secrets.token_hex(16)
LOCK=threading.Lock()
N=384*216*3//2
def log(text,history=False):
    line=datetime.now().strftime('%Y-%m-%d %H:%M:%S')+'　'+text
    with LOCK:
        with LOG.open('a',encoding='utf8') as f:f.write(line+'\n')
        if history:
            with MD.open('a',encoding='utf8') as f:f.write('- '+line+'\n')
    if sys.stdout:print(line,flush=True)

def allowed_pc(addr):
    ip=ipaddress.IPv4Address(addr)
    return (ip.packed[-1] not in (0,255) and
            any(ip in ipaddress.ip_network(n) for n in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')))

def same_lan(pc,board):
    return (allowed_pc(pc) and allowed_pc(board) and pc!=board and
            ipaddress.IPv4Address(board) in ipaddress.ip_network(pc+'/24',strict=False))

def getpc():
    # Select an explicit private hotspot interface. The board address comes from COM.
    pc=os.getenv('TAURUS_PC')
    if not pc:
        with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as udp:
            udp.connect(('192.168.34.1',50000))
            pc=udp.getsockname()[0]
        if not pc.startswith('192.168.34.'):raise ValueError('NETWORK')
    if not allowed_pc(pc):raise ValueError('NETWORK')
    with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as probe:
        probe.bind((pc,0))
    return pc

class Session:
    def __init__(self):
        self.stop=threading.Event()
        self.done=threading.Event()
        self.fail=''
        self.status='正在检查串口与热点'
        self.ip=''
        self.link=None
        self.latest=None
        self.frame=0
        self.shown=0
        self.changes=0
        self.last_seen=time.monotonic()
        self.first_paint=0
        self.start=0
        self.metrics=Metrics()
        self.requested='hand'
        self.finished=None
        self.boxes=0
        self.count=0
        self.drawn_box=False
        self.drawn_count={'hand':0,'trash':0}
        self.drawn_mode=None
    def snapshot(self):
        data=self.metrics.snapshot(self.finished or time.monotonic())
        data.update(state=self.status,ip=self.ip,done=self.done.is_set(),stopping=self.stop.is_set(),
                    fail=self.fail,requested=self.requested,session=LOG.stem)
        return data
    def messages(self,p):
        for raw in p.stdout:
            msg=raw.decode('ascii','ignore').strip()
            if msg.startswith('LISTEN '):
                self.ip=str(ipaddress.IPv4Address(msg.split()[-1]))
                self.status='正在连接开发板'
            elif msg=='UPLOAD':self.status='正在通过热点传送临时程序'
            elif msg=='READY':self.status='摄像头已就绪，等待首帧'
            elif msg.startswith('FAIL '):self.fail=msg[5:]
            elif msg.startswith('VIEW_RC=') and msg!='VIEW_RC=0':self.fail=msg
            elif not msg.startswith(('VIEW_STOP ','VIEW_RC=','VIEW_IO ','CLEAN')):
                if not self.ip and ('ErrorId' in msg or 'Exception' in msg or 'CategoryInfo' in msg):
                    log('PowerShell '+msg[:180])
                continue
            log(msg)
    def run(self):
        proc=None
        try:
            token=secrets.token_hex(16)
            pc=getpc()
            port=49152+secrets.randbelow(15000)
            shell=shutil.which('pwsh.exe') or 'powershell.exe'
            env=os.environ.copy()
            if shell=='powershell.exe':env.pop('PSModulePath',None)
            proc=subprocess.Popen([shell,'-NoProfile','-NonInteractive','-File',str(ROOT/'link.ps1'),
                                   '-Pc',pc,'-Port',str(port)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW,env=env)
            proc.stdin.write(token.encode()+b'\n');proc.stdin.close()
            reader=threading.Thread(target=self.messages,args=(proc,),daemon=True)
            reader.start()
            deadline=time.monotonic()+105
            while not self.ip:
                if proc.poll() is not None or time.monotonic()>deadline:raise ValueError(self.fail or 'SERIAL')
                if self.stop.wait(.15):return
            if not same_lan(pc,self.ip):raise ValueError('NETWORK')
            with socket.create_connection((self.ip,port),timeout=5,source_address=(pc,0)) as sock:
                self.link=sock
                sock.setsockopt(socket.IPPROTO_TCP,socket.TCP_NODELAY,1)
                sock.settimeout(42)
                sock.sendall(token.encode('ascii'))
                self.status='正在启动 IMX335 和手势模型'
                prev=None
                previous_mode=None
                self.start=time.monotonic()
                while not self.stop.is_set() and time.monotonic()-self.start<595:
                    if time.monotonic()-self.last_seen>26:
                        log('页面未再请求数据，停止采集');break
                    mode=self.requested
                    sock.sendall(b'F' if mode=='hand' else b'T')
                    buf=bytearray(N+80)
                    remain=memoryview(buf)
                    while len(remain):
                        count=sock.recv_into(remain)
                        if not count:raise ConnectionError()
                        remain=remain[count:]
                    if self.stop.is_set():break
                    m=struct.unpack_from('<20i',buf)
                    if m[0]!=0x31564154 or m[19]!=N or m[1]!=self.frame+1:raise ValueError('PACKET')
                    stamp=time.monotonic()
                    if (m[18]==-1)!=(mode=='trash'):raise ValueError('MODE')
                    self.metrics.add(m,stamp,mode)
                    if previous_mode!=mode:
                        log(f'已收到{MODES[mode]}画面 frame={m[1]}',True)
                        previous_mode=mode
                    self.count+=m[8]
                    if m[11]>m[9]:
                        self.boxes+=1
                        if self.boxes==1:log(f'首次检出主手框 frame={m[1]}')
                    if m[8]:log(f'{MODES[mode]}确认 {LABELS[mode][m[6]]} frame={m[1]} label={m[6]} score={m[5]*100//4096}% count={m[7]}')
                    if prev is not None and prev!=buf[80::509]:self.changes+=1
                    prev=buf[80::509]
                    self.latest=(m[1],bytes(buf),stamp)
                    self.frame=m[1]
                    self.status='实时预览'
                    if self.frame in (1,10,30,60) or self.frame%100==0:
                        log(f'frames={self.frame} changed={self.changes} browser={self.shown} boxes={self.boxes} count={self.count} elapsed={m[2]/1000:.1f}s')
        except Exception as ex:
            if not self.stop.is_set():
                self.fail=self.fail or (str(ex) if isinstance(ex,ValueError) else type(ex).__name__)
                log('连接结束 '+self.fail)
        finally:
            self.finished=time.monotonic()
            self.latest=None
            self.stop.set()
            self.status='正在释放相机和串口'
            if proc:
                try:proc.wait(timeout=42);reader.join(2)
                except subprocess.TimeoutExpired: self.fail='CLEANUP'
            self.status='预览已结束'
            self.done.set()
            log(f'本机预览结束，共接收 {self.frame} 帧，浏览器最后确认帧号 {self.shown}，有主框 {self.boxes} 帧，已确认 {self.count} 次，结果 {self.fail or "正常结束"}。',True)

class UI(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def send(self,kind,data,code=200):
        self.send_response(code)
        self.send_header('Content-Type',kind)
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'")
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        try:self.wfile.write(data)
        except OSError:pass
    def allowed(self):
        return self.headers.get('Host')==HOST and self.headers.get('X-Taurus')==URLKEY
    def do_POST(self):
        if not self.allowed():return self.send_error(403)
        if self.path=='/stop':
            view.stop.set()
            if view.link and view.metrics.last and time.monotonic()-view.metrics.last>2:
                try:view.link.shutdown(socket.SHUT_RDWR)
                except OSError:pass
        elif self.path in ('/mode/hand','/mode/trash') and view.frame and not view.stop.is_set():
            mode=self.path.rsplit('/',1)[1]
            if view.requested!=mode:
                view.requested=mode
                log('请求切换至'+MODES[mode],True)
        else:return self.send_error(400)
        self.send('text/plain',b'ok')
    def do_GET(self):
        url=urlsplit(self.path)
        if self.headers.get('Host')!=HOST:return self.send_error(403)
        if url.path=='/':
            self.send('text/html; charset=utf-8',(ROOT/'index.html').read_bytes().replace(b'__KEY__',URLKEY.encode()))
            return
        if url.path in ('/display.js','/monitor.css'):
            return self.send(('text/javascript' if url.path.endswith('.js') else 'text/css')+'; charset=utf-8',
                             (ROOT/url.path[1:]).read_bytes())
        if url.path=='/favicon.ico':return self.send('text/plain',b'',204)
        if not self.allowed():return self.send_error(403)
        if url.path=='/status':
            return self.send('application/json',json.dumps(view.snapshot()).encode())
        if url.path=='/report':
            try:content=report(view.snapshot())
            except ImportError:return self.send_error(503)
            return self.send('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',content)
        if url.path!='/frame':return self.send_error(404)
        view.last_seen=time.monotonic()
        params=parse_qs(url.query)
        seen=params.get('seen',['0'])[0]
        if seen.isdigit() and len(seen)<10 and 0<int(seen)<=view.frame:
            view.shown=max(view.shown,int(seen))
            if not view.drawn_box and params.get('box')==['1']:
                view.drawn_box=True;log(f'浏览器已绘制主手框 frame={seen}')
            shown_count=params.get('total',['0'])[0]
            mode=params.get('mode',[''])[0]
            if mode in MODES:
                if mode!=view.drawn_mode:
                    view.drawn_mode=mode
                    log(f'浏览器已绘制{MODES[mode]} frame={seen}')
                if shown_count.isdecimal() and len(shown_count)<9 and view.drawn_count[mode]<int(shown_count)<=view.count:
                    view.drawn_count[mode]=int(shown_count);log(f'浏览器已显示{MODES[mode]}计数 frame={seen} count={shown_count}')
            if not view.first_paint:
                view.first_paint=view.shown;log(f'浏览器已解码并绘制帧 {view.shown}')
        t=time.monotonic()
        while time.monotonic()-t<.35 and not view.stop.is_set():
            data=view.latest
            if data and data[0]>int(seen[:9] if seen[:9].isdigit() else 0) and time.monotonic()-data[2]<1.5:
                return self.send('application/octet-stream',data[1])
            time.sleep(.012)
        self.send('text/plain',b'',204)

if __name__=='__main__':
    view=Session()
    with ThreadingHTTPServer(('127.0.0.1',18736),UI) as http:
        HOST='127.0.0.1:18736'
        log(f'启动 [视觉监控](./Taurus预览/{LOG.name})，仅限本机 {HOST}，不保存画面。',True)
        http.timeout=.4
        task=threading.Thread(target=view.run)
        task.start()
        try:
            if '--manual' not in sys.argv:os.startfile('http://'+HOST+'/')
            while not view.done.is_set():http.handle_request()
            end=time.monotonic()+6
            while time.monotonic()<end:http.handle_request()
        finally:
            view.stop.set()
            task.join()
