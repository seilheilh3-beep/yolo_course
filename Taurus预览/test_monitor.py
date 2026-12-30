"""Run offline tests with python -B test_monitor.py. No serial or camera access."""
import io,struct,time,sys,threading
from openpyxl import load_workbook
import view
from monitor import Metrics,report

def sample(i,mode,label,num,event):
    hand=mode=='hand'
    return (0x31564154,i,i*160,3 if event else 4,label,4000,label,num,int(event),
            *( (150,42,335,310) if hand else (0,0,0,0) ),0,0,0,0,label,int(hand)*2-1,view.N)

def test():
    assert view.same_lan('192.168.43.7','192.168.43.12')
    assert view.same_lan('172.20.10.2','172.20.10.3')
    assert not view.same_lan('192.168.43.7','192.168.44.7')
    assert not view.same_lan('10.3.2.5','10.3.2.5')
    assert not view.same_lan('203.0.113.7','203.0.113.9')
    m=Metrics()
    m.add(sample(1,'hand',3,1,True),0,'hand')
    m.add(sample(2,'hand',3,1,False),0.1,'hand')
    m.add(sample(3,'trash',6,1,True),2.1,'trash')
    m.add(sample(4,'hand',0,2,True),3.1,'hand')
    stats=m.snapshot(4)
    assert stats['bins']==[[2,2,1,0],[0,0,0,0],[1,0,1,0],[1,1,1,0]]
    assert stats['counts']['hand'][3]==1 and stats['counts']['trash'][6]==1
    assert stats['by_mode']=={'hand':3,'trash':1}
    wb=load_workbook(io.BytesIO(report(stats)))
    assert wb['确认记录']['C2'].value=='张掌' and wb['确认记录']['D3'].value=='有害垃圾'
    assert wb['确认记录'].max_row==4 and wb['分类汇总'].max_row==28
    assert wb['逐秒趋势']['B3'].value==0 and wb['会话']['C2'].value==2
    assert load_workbook(io.BytesIO(report(Metrics().snapshot(0))))['确认记录'].max_row==1
    print('PASS modes, consecutive holds, gaps, Excel round-trip and empty report',flush=True)

def demo(port=18739):
    view.HOST=f'127.0.0.1:{port}'
    view.log=lambda *a:None
    s=view.view=view.Session()
    s.ip='模拟数据'
    view.LOG=view.ROOT/'demo.log'
    http=view.ThreadingHTTPServer(('127.0.0.1',port),view.UI)
    http.timeout=.2
    def frames():
        n=0
        counters={'hand':0,'trash':0}
        begin=time.monotonic()
        while not s.stop.is_set() and time.monotonic()-begin<300:
            mode=s.requested
            n+=1
            event=n%29==1
            counters[mode]+=event
            label=([3,0,4,2,1,3,3] if mode=='hand' else [6,15,16,1,0,4,5])[((n-1)//29)%7]
            meta=sample(n,mode,label,counters[mode],event)
            stamp=time.monotonic()
            s.metrics.add(meta,stamp,mode)
            s.frame=n
            s.count+=event
            s.latest=(n,struct.pack('<20i',*meta)+bytes([60])*82944+bytes([145,112])*20736,stamp)
            time.sleep(.16)
        s.finished=time.monotonic()
        s.stop.set()
        s.done.set()
    threading.Thread(target=frames,daemon=True).start()
    while not s.done.is_set():http.handle_request()
    end=time.monotonic()+6
    while time.monotonic()<end:http.handle_request()
    http.server_close()

if __name__=='__main__':
    test()
    if '--demo' in sys.argv:demo()
