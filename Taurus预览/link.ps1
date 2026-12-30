param([string]$Pc,[int]$Port)
$ErrorActionPreference='Stop'
$comName=if($env:TAURUS_COM){$env:TAURUS_COM}else{'COM3'}
if($comName -notmatch '^COM[1-9][0-9]{0,2}$'){throw 'Invalid TAURUS_COM'}
$md=Join-Path (Split-Path $PSScriptRoot -Parent) 'Taurus烧录操作记录.md'
$bin=Join-Path $PSScriptRoot 'taurus_view'
$digest=(Get-FileHash -LiteralPath $bin -Algorithm MD5).Hash.ToLowerInvariant()
$p=[IO.Ports.SerialPort]::new($comName,115200,[IO.Ports.Parity]::None,8,[IO.Ports.StopBits]::One)
$p.ReadBufferSize=131072
$p.WriteTimeout=2000
$p.DtrEnable=$false
$p.RtsEnable=$false
function Add-ViewRecord([string]$line){
    Add-Content -LiteralPath $md -Encoding UTF8 -Value ("- "+(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')+"　"+$line)
}
function Read-ViewPort([int]$delay) {
    $b=[Text.StringBuilder]::new()
    $t=[Diagnostics.Stopwatch]::StartNew()
    do {Start-Sleep -Milliseconds 35;[void]$b.Append($p.ReadExisting())} while($t.ElapsedMilliseconds -lt $delay)
    return $b.ToString()
}
function Send-ViewLine([string]$line,[int]$ms=1180){
    foreach($ch in $line.ToCharArray()){
        $p.Write([string]$ch)
        Start-Sleep -Milliseconds 7
    }
    $p.Write([string][char]13)
    return (Read-ViewPort $ms)
}
$remote=$null
$running=$false
$verified=$false
try{
    $token=[Console]::ReadLine()
    if($token -notmatch '^[a-f0-9]{32}$' -or $Pc -notmatch '^(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}$' -or $Port -lt 49152 -or $Port -gt 65535){throw 'PARAMETERS'}
    if(-not (pnputil.exe /enum-devices /connected /class Ports | Select-String -SimpleMatch "USB-SERIAL CH340 ($comName)")){throw 'CH340'}
    Add-ViewRecord "检查 $comName、板端热点及进程，准备单连接临时预览。"
    for($attempt=1;$attempt -le 8;$attempt++){
        $p.Open()
        $first=Read-ViewPort 1400
        if($first -match 'Hit any key|F=\d+|U-Boot|WAIT_NV21|Booting kernel'){throw 'BUSY'}
        $p.Write([string][char]13)
        Start-Sleep -Milliseconds 220
        $p.Write("echo VIEW_SHELL_$attempt"+[char]13)
        $probe=Read-ViewPort 1450
        if($probe -match ("(?m)^VIEW_SHELL_"+$attempt+'\s*$')){break}
        Add-ViewRecord "串口握手 $attempt，接收 $($probe.Length) 字符，未匹配完整回显。"
        if($attempt -eq 8){throw 'SHELL'}
        $p.Close()
        Start-Sleep -Milliseconds 850
    }
    $nic=Send-ViewLine 'ifconfig wlan0'
    $prefix=[regex]::Escape($Pc.Substring(0,$Pc.LastIndexOf('.')+1))
    if($nic -notmatch ('inet addr:('+$prefix+'\d{1,3})\s') -or $Matches[1] -eq $Pc){throw 'NETWORK'}
    $ip=$Matches[1]
    $jobs=Send-ViewLine 'ps -A | grep -E "taurus|angle|tview|ohos_camera"'
    if($jobs -cmatch '(?m)^[ \t]*\d+[ \t]+[^\r\n]*(taurus|angle|tview|ohos_camera)'){throw 'BUSY'}
    if((Send-ViewLine 'cd /userdata/taurus && echo VIEW_DIR') -notmatch '(?m)^VIEW_DIR\s*$'){throw 'FOLDER'}
    $reply=Send-ViewLine 'mktemp /tmp/tview.XXXXXX'
    if($reply -notmatch '(?m)^(/tmp/tview\.[A-Za-z0-9]{6})\s*$'){throw 'MKTEMP'}
    $remote=$Matches[1]
    Add-ViewRecord "创建临时文件 $remote，上传 taurus_view，预期 MD5 $digest。不替换原程序。"
    Write-Output 'UPLOAD'
    $bytes=[IO.File]::ReadAllBytes($bin)
    $staging=Get-Random -Minimum 49152 -Maximum 65534
    if ($staging -eq $Port){$staging++}
    Add-ViewRecord "串口只发控制指令。热点 TCP $staging 临时接收 $($bytes.Length) 字节文件，12 秒超时，校验成功才运行。"
    $null=Send-ViewLine "timeout 12 nc -l -p $staging | head -c $($bytes.Length) > $remote" 820
    $client=[Net.Sockets.TcpClient]::new()
    try {
        $pending=$client.BeginConnect($ip,$staging,$null,$null)
        if(!$pending.AsyncWaitHandle.WaitOne(4000)){throw 'TRANSFER'}
        $client.EndConnect($pending)
        $client.SendTimeout=4000
        $client.GetStream().Write($bytes,0,$bytes.Length)
        $client.Client.Shutdown([Net.Sockets.SocketShutdown]::Send)
    }finally{$client.Dispose()}
    $null=Read-ViewPort 1250
    $hash=Send-ViewLine "md5sum $remote"
    if(!$hash.Contains("$digest  $remote")){throw 'CHECKSUM'}
    $verified=$true
    $null=Send-ViewLine "chmod 700 $remote"
    Add-ViewRecord "校验通过。板端 $ip 临时监听 $Port，仅允许本机 $Pc 和本次口令。握手后运行 384×216 无屏监控，支持手势与垃圾分类切换，最长 10 分钟。"
    $running=$true
    $buf=Send-ViewLine ("LD_LIBRARY_PATH=./lib:/usr/lib:/lib $remote $ip $Pc $Port $token; echo VIEW_RC="+'$?') 300
    $clock=[Diagnostics.Stopwatch]::StartNew()
    while($clock.Elapsed.TotalSeconds -lt 680){
        $buf+=Read-ViewPort 180
        while($buf.Contains([char]10)){
            $i=$buf.IndexOf([char]10)
            $line=$buf.Substring(0,$i).Trim()
            $buf=$buf.Substring($i+1)
            if($line -eq 'VIEW_LISTEN'){Write-Output "LISTEN $ip"}
            if($line -eq 'VIEW_READY'){Write-Output 'READY'}
            if($line -match '^VIEW_IO (recv|send) -?\d+ \d+$'){Write-Output $line}
            if($line -match '^VIEW_STOP frames=\d+ count=\d+ rc=\d+$'){Write-Output $line; Add-ViewRecord $line}
            if($line -match '^VIEW_RC=(\d+)$'){
                $running=$false
                Write-Output $line
                Add-ViewRecord "板端预览退出，$line。"
                return
            }
        }
    }
    throw 'TIMEOUT'
} catch {
    $why=$_.Exception.Message
    if($why -notmatch '^[A-Z0-9_]+$'){$why='SERIAL'}
    Write-Output "FAIL $why"
    Add-ViewRecord "预览串口步骤停止，原因 $why。"
    exit 1
} finally {
    try {
        if($p.IsOpen -and $remote -and !$running -and $verified){
            $clean=$false
            foreach($j in 1..3){
                $hash=Send-ViewLine "md5sum $remote" 1500
                if($hash.Contains("$digest  $remote")){
                    $r=Send-ViewLine "rm $remote && echo VIEW_REMOVED"
                    if($r -match '(?m)^VIEW_REMOVED\s*$'){$clean=$true;break}
                }elseif($hash.Contains("$remote") -and $hash.Contains('No such file')){$clean=$true;break}
            }
            if($clean){Add-ViewRecord "已确认本次临时程序 $remote 不再存在。";Write-Output 'CLEAN'}
            else{Add-ViewRecord "未能确认本次临时文件 $remote 是否已移除，请复核。";Write-Output 'FAIL CLEANUP'}
        }
    } finally {
        $p.Dispose()
        Add-ViewRecord "预览串口进程已释放 $comName。"
    }
}
