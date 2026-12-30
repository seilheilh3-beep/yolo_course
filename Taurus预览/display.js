'use strict';
const $=id=>document.getElementById(id),put=(id,v)=>$(id).textContent=v;
const headers={'X-Taurus':document.querySelector('meta[name=taurus]').content};
const api=(url,method='GET')=>fetch(url,{method,headers,cache:'no-store'});
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const video=$('image').getContext('2d'),pen=$('overlay').getContext('2d'),pic=video.createImageData(384,216);
const modeNames={hand:'手势',trash:'垃圾'};
let data=null,mode='hand',seen=0,ack='',ended=false,stopping=false,reportBlob=null,loading=false;
let last=0,prevEventKey='',barKey='',chartKey='',pending='',misses=0;
const errors={CH340:'请检查黑色串口线和 COM3。',SHELL:'未收到完整串口回显，请确认供电和串口状态。',NETWORK:'请确认电脑和开发板均接入原测试热点。',BUSY:'板上已有任务运行，请先退出。',CHECKSUM:'临时程序校验失败，请检查热点连接。',SERIAL:'请检查 COM3 是否被占用。',CLEANUP:'请查看操作记录，核对临时文件和 COM3 状态。','VIEW_RC=25':'模型加载失败，请检查板端模型文件。','VIEW_RC=31':'板端等待数据请求超时，请检查热点后重启。',TimeoutError:'网络接收超时，请检查热点。'};
function state(text,ok=false){put('state',text);$('state').classList.toggle('live',ok)}
function blank(title,detail){
 video.clearRect(0,0,384,216);pen.clearRect(0,0,1152,648);
 $('message').hidden=false;put('title',title);put('detail',detail);
 put('name',ended?'已停止':'等待画面');put('score','—');$('meter').value=0;
 put('target','无实时画面');put('hint',ended?'本轮统计保留在页面中。':'画面就绪后将显示当前识别结果。');
}
function draw(ab){
 if(ab.byteLength!==124496)throw Error('frame');
 const m=new Int32Array(ab,0,20),yuv=new Uint8Array(ab,80),pixels=pic.data;
 if(m[0]!==0x31564154)throw Error('header');
 for(let y=0,n=0;y<216;y++){
   let row=82944+(y>>1)*384;
   for(let x=0;x<384;x++,n++){
     let uv=row+(x&~1),v=yuv[uv]-128,u=yuv[uv+1]-128,l=1.164*(yuv[n]-16),p=n*4;
     pixels[p]=l+1.596*v;pixels[p+1]=l-.392*u-.813*v;pixels[p+2]=l+2.017*u;pixels[p+3]=255;
   }
 }
 video.putImageData(pic,0,0);pen.clearRect(0,0,1152,648);
 mode=m[18]===-1?'trash':'hand';
 const hand=mode==='hand',has=hand&&m[11]>m[9],name=data.labels[mode][m[4]],status=m[3];
 if(has){
   let x=m[9]*1.8,y=m[10]*1.6875,w=(m[11]-m[9])*1.8,h=(m[12]-m[10])*1.6875;
   pen.strokeStyle='#071c2ba8';pen.lineWidth=6;pen.strokeRect(x,y,w,h);
   pen.strokeStyle='#44ffe1';pen.lineWidth=3;pen.strokeRect(x,y,w,h);
   let label=name||'候选框';pen.font='bold 20px Microsoft YaHei';let width=pen.measureText(label).width+22;
   x=Math.min(x,1152-width);y=y>=33?y-33:Math.min(615,y+2);
   pen.fillStyle='#44ffe1';pen.fillRect(x,y,width,32);pen.fillStyle='#102b39';pen.fillText(label,x+11,y+23);
 }else if(!hand){
   pen.strokeStyle='#66fff1';pen.lineWidth=2;pen.setLineDash([12,8]);pen.strokeRect(72,40.5,1008,567);pen.setLineDash([]);
 }
 const val=name?Math.floor(m[5]*100/4096):null;
 put('target',hand?'候选框 '+m[18]:'虚线内为分类范围');
 put('name',status===7?'推理异常':name||(has?'待识别':hand?'等待手势':'等待物品'));
 const hint=['把一只手完整放在画面中央。','尚未确认，试着调整角度和距离。','连续达标 '+m[15]+' / 3 帧。','已确认，本次计数加 1。','已计数，保持同一姿势不会重复计数。','正在解锁 '+m[16]+' / 5 帧。','请先移开物品。','本帧不可用，等待下一帧。'];
 if(!hand){hint[0]='将单个物品放到虚线范围内。';hint[4]='已计数，请移开物品后再试。'}
 put('hint',m[14]?'多个方向结果冲突，请调整角度。':(!hand&&name?data.groups[data.groupIndex[m[4]]]+' · ':'')+hint[status]);
 put('score',val===null?'—':val+'%');$('meter').value=val||0;
 put('frame',m[1]);put('total',m[7]);put('scope',hand?'四方向推理':'中央区域分类');
 put('kind',hand?'手势分布':'垃圾分组');
 put('stamp',new Date().toLocaleTimeString('zh-CN',{hour12:false}));
 if(pending===mode)pending='';
 $('message').hidden=true;state('实时传输',true);last=performance.now();
 seen=m[1];ack='&mode='+mode+'&box='+Number(has)+'&total='+m[7];
}
function bars(){
 const trash=mode==='trash',names=trash?data.groups:data.labels.hand;
 const nums=trash?[0,0,0,0]:data.counts.hand;
 if(trash)data.counts.trash.forEach((v,i)=>nums[data.groupIndex[i]]+=v);
 const key=mode+nums.join(',');
 if(key===barKey)return;
 barKey=key;
 const sum=nums.reduce((a,b)=>a+b,0);
 $('bars').replaceChildren(...names.map((label,i)=>{
   const row=document.createElement('div');row.className='track';
   const name=document.createElement('span'),track=document.createElement('i'),bar=document.createElement('em'),value=document.createElement('b');
   name.textContent=label;value.textContent=nums[i];
   bar.style.width=100*nums[i]/(sum||1)+'%';track.append(bar);
   row.title=label+' · '+nums[i]+' 次，占 '+(100*nums[i]/(sum||1)).toFixed(1)+'%';
   row.append(name,track,value);return row;
 }));
}
function graph(){
 const bins=data.bins.slice(-60);
 if(chartKey===data.elapsed)return;
 chartKey=data.elapsed;
 const max=Math.max(10,2*Math.ceil(Math.max(0,...bins.map(b=>b[0]))/2));
 $('axis').children[0].textContent=max;$('axis').children[1].textContent=max/2;
 const pts=bins.map((b,i)=>[600-(bins.length-1-i)*600/59,110-100*b[0]/max]);
 const d=pts.length?'M'+pts.map(p=>p.join(' ')).join(' L'):'';
 $('trace').setAttribute('d',d);
 $('fill').setAttribute('d',pts.length?d+' L600 110 L'+pts[0][0]+' 110 Z':'');
 $('dots').replaceChildren();
 bins.forEach((b,i)=>{
   if(!b[2])return;
   const dot=document.createElementNS('http://www.w3.org/2000/svg','circle');
   for(const [k,v] of Object.entries({cx:pts[i][0],cy:pts[i][1],r:4.5,fill:'#495ac3',stroke:'white'}))dot.setAttribute(k,v);
   const tip=document.createElementNS(dot.namespaceURI,'title');
   tip.textContent='第 '+(data.elapsed-bins.length+i+1)+' 秒，接收 '+b[0]+' 帧，确认 '+b[2]+' 次';
   dot.append(tip);$('dots').append(dot);
 });
 const tail=bins.slice(-5);
 put('fps',tail.length?(tail.reduce((s,b)=>s+b[0],0)/tail.length).toFixed(1)+' fps':'—');
 put('errors',data.bins.reduce((s,b)=>s+b[3],0));
}
function historyRows(){
 const filter=$('filter').value,key=filter+data.events.length;
 if(prevEventKey===key)return;
 prevEventKey=key;
 const events=data.events.filter(e=>filter==='all'||filter===e.mode).reverse();
 put('num',events.length);
 const body=$('events');body.replaceChildren();
 if(!events.length){const cell=body.insertRow().insertCell();cell.colSpan=5;cell.textContent='暂无确认记录。连续 3 帧达标后记入。'}
 for(const e of events){
   const row=body.insertRow();
   for(const v of [e.t.slice(-8),modeNames[e.mode],data.labels[e.mode][e.label],e.score+'%',e.frame])row.insertCell().textContent=v;
 }
}
$('filter').onchange=()=>{if(data)historyRows()};
function controls(){
 for(const k of ['hand','trash']){
    $(k).setAttribute('aria-pressed',String((pending||mode)===k));
    $(k).disabled=!seen||!!pending||stopping||ended;
 }
 $('stop').disabled=stopping||ended;
 $('export').disabled=!data?.frames||loading;
}
async function choose(k){
 if(mode===k||pending||ended||stopping)return;
 pending=k;controls();state('切换中');
 try{
   if(!(await api('/mode/'+k,'POST')).ok)throw Error();
 }catch{
   pending='';controls();put('note','模式切换失败，请检查连接。');
 }
}
$('hand').onclick=()=>choose('hand');$('trash').onclick=()=>choose('trash');
$('full').onclick=async()=>{
 try{if(document.fullscreenElement)await document.exitFullscreen();else await document.querySelector('.monitor').requestFullscreen()}
 catch{put('note','浏览器未允许全屏。')}
};
async function getReport(){
 const r=await api('/report');
 if(!r.ok)throw Error();
 return await r.blob();
}
$('export').onclick=async()=>{
 loading=true;controls();
 let file,ext='xlsx';
 try{
   file=reportBlob||await getReport();
 }catch{
   ext='csv';
   const rows=[['本机时间','模式','结果','得分 (%)','帧号','模式内累计'],...data.events.map(e=>[e.t,modeNames[e.mode],data.labels[e.mode][e.label],e.score,e.frame,e.num])];
   file=new Blob(['\ufeff'+rows.map(r=>r.join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
 }
 const a=document.createElement('a');a.href=URL.createObjectURL(file);a.download='Taurus-'+data.session+'-'+data.frames+'.'+ext;
 a.click();setTimeout(()=>URL.revokeObjectURL(a.href),15000);
 put('note',ext==='xlsx'?'已请求下载 Excel，包含本轮两种模式的数据。':'Excel 服务不可用，已改为导出确认记录 CSV。');
 loading=false;controls();
};
function finish(reason){
 ended=true;state('已结束');controls();
 blank('监控已结束',reason||'双击“启动预览.cmd”可再次运行。');
 if(data?.frames)put('note','本页保留最后一次统计。请在关闭前导出数据。');
}
$('stop').onclick=async()=>{
 stopping=true;controls();state('停止中');
 try{if(!(await api('/stop','POST')).ok)throw Error();blank('正在停止监控','等待释放相机和串口。')}
 catch{stopping=false;controls();put('note','停止请求未送达，请检查本机服务。')}
};
async function frames(){
 while(!ended&&!stopping){
   try{
     const r=await api('/frame?seen='+seen+ack);
     if(r.status===200){const a=await r.arrayBuffer();if(!ended&&!stopping)draw(a)}
     else if(r.status!==204)throw Error();
   }catch{await wait(400)}
   await wait(14);
 }
}
async function poll(){
 while(!ended){
   try{
     const r=await api('/status');if(!r.ok)throw Error();
     data=await r.json();misses=0;
     if(data.ip)put('ip',data.ip);
     put('elapsed',[Math.floor(data.elapsed/60),data.elapsed%60].map(v=>String(v).padStart(2,'0')).join(':'));
     put('received',data.frames.toLocaleString('zh-CN'));
     if(!seen&&data.active)mode=data.active;
     if(data.stopping){
       stopping=true;state('释放中');blank('正在结束监控','正在释放相机和串口。');
       put('total',data.counts[mode].reduce((a,b)=>a+b,0));
     }else if(!seen)put('title',data.state);
     else if(performance.now()-last>1800){
       state(pending?'切换中':'等待画面');
       blank(pending?'正在切换模型':'画面已中断',pending?'加载完成后自动继续。':'正在等待新帧，请检查热点连接。');
     }
     if(!seen||mode===data.active||stopping)bars();
     graph();historyRows();controls();
     if(data.done){
        if(data.frames)try{reportBlob=await getReport()}catch{}
        finish(data.fail?(errors[data.fail]||'运行异常 '+data.fail+'，请查看本机日志。'):'');return;
     }
   }catch{
     if(++misses>=3){finish('本机服务连接已断开，请查看日志。');return}
   }
   await wait(500);
 }
}
async function start(){
 const ready=poll();
 while(!data&&!ended)await wait(80);
 if(!ended)frames();
 await ready;
}
start();
