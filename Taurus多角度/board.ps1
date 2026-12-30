param(
    [Parameter(Mandatory)][ValidateSet('stage','selftest','live','cleanup','replay')][string]$Action,
    [switch]$ReplayTool,
    [string]$BoardPath,
    [ValidateSet('multi','90','original')][string]$Angles='multi',
    [switch]$Retry180,
    [ValidateRange(1,1500)][int]$Frames=80
)
$ErrorActionPreference='Stop'
$comName=if($env:TAURUS_COM){$env:TAURUS_COM}else{'COM3'}
if($comName -notmatch '^COM[1-9][0-9]{0,2}$'){throw 'Invalid TAURUS_COM'}
if($Retry180 -and ($Angles -ne 'multi' -or $Action -ne 'live')){throw 'Retry180 needs live multi'}
$md=Join-Path (Split-Path $PSScriptRoot -Parent) 'Taurus烧录操作记录.md'
$bin=Join-Path $PSScriptRoot 'dist\taurus_angles'
if($ReplayTool){
    if($Action -notin 'stage','replay','cleanup'){throw 'Invalid replay tool action'}
    $bin=Join-Path $PSScriptRoot 'dist\angles_replay'
}elseif($Action -eq 'replay'){throw 'Replay requires -ReplayTool'}
$expected=(Get-FileHash -LiteralPath $bin -Algorithm MD5).Hash.ToLowerInvariant()
function Write-TaurusLog([string]$note){
    Add-Content -LiteralPath $md -Encoding utf8 -Value ("- "+(Get-Date -Format 'HH:mm:ss')+"　"+$note)
}
$port=[IO.Ports.SerialPort]::new($comName,115200,[IO.Ports.Parity]::None,8,[IO.Ports.StopBits]::One)
$port.ReadBufferSize=131072
$port.WriteTimeout=2000
$port.DtrEnable=$false
$port.RtsEnable=$false
function Get-TaurusText([int]$ms){
    $s=[Text.StringBuilder]::new()
    $time=[Diagnostics.Stopwatch]::StartNew()
    do {Start-Sleep -Milliseconds 40; [void]$s.Append($port.ReadExisting())}while($time.ElapsedMilliseconds -lt $ms)
    return $s.ToString()
}
function Invoke-TaurusLine([string]$cmd,[int]$pause=600) {
    Write-TaurusLog ("板端命令 " + [char]96 + $cmd + [char]96)
    $port.Write($cmd+[char]13)
    $reply=Get-TaurusText $pause
    Write-Host (($reply -split [char]10 | Where-Object {$_ -notmatch 'Internal ipc request|Cannot Find Feature<WMS'}) -join [char]10)
    return $reply
}
try{
    if(-not (pnputil.exe /enum-devices /connected /class Ports | Select-String -SimpleMatch "USB-SERIAL CH340 ($comName)")) {throw "No CH340 $comName"}
    $port.Open()
    Write-TaurusLog "工具 $(Split-Path $bin -Leaf) 操作 $Action，打开 $comName。"
    if((Invoke-TaurusLine 'echo ANGLES_SHELL') -notmatch '(?m)^ANGLES_SHELL\s*$'){throw 'No shell'}
    if($Action -eq 'stage'){
        $r=Invoke-TaurusLine 'mktemp /tmp/tangle.XXXXXX'
        if($r -notmatch '(?m)^(/tmp/tangle\.[A-Za-z0-9]{6})\s*$'){throw 'No temporary path'}
        $BoardPath=$Matches[1]
        Write-TaurusLog "新建板端临时文件 $BoardPath，预期 MD5 为 $expected。"
        $b64=[Convert]::ToBase64String([IO.File]::ReadAllBytes($bin),[Base64FormattingOptions]::InsertLineBreaks)
        $null=Invoke-TaurusLine "uudecode -o $BoardPath" 350
        $port.Write("begin-base64 600 angles"+[char]13)
        foreach($line in ($b64 -split '\r\n')){
            $port.Write($line+[char]13)
            Start-Sleep -Milliseconds 10
            $null=$port.ReadExisting()
        }
        $port.Write('===='+[char]13)
        $null=Get-TaurusText 800
        Write-TaurusLog "从本地 $(Split-Path $bin -Leaf) 发送工具到 $BoardPath，未传输其他文件。"
    }
    if($BoardPath -notmatch '^/tmp/tangle\.[A-Za-z0-9]{6}$'){throw 'Invalid path'}
    $sum=Invoke-TaurusLine "md5sum $BoardPath" 750
    if(-not $sum.Contains("$expected  $BoardPath")){throw 'File check failed'}
    Write-TaurusLog "校验通过 $BoardPath，MD5 $expected。"
    if($Action -eq 'stage'){
        $null=Invoke-TaurusLine "chmod 700 $BoardPath"
        Write-Output $BoardPath
    }elseif($Action -eq 'replay'){
        & (Join-Path $PSScriptRoot 'tools\replay.ps1')
    }elseif($Action -eq 'cleanup'){
        $null=Invoke-TaurusLine "rm $BoardPath"
        $r=Invoke-TaurusLine "test ! -e $BoardPath && echo REMOVED_OK"
        if($r -notmatch '(?m)^REMOVED_OK\s*$'){throw 'Removal not confirmed'}
        Write-TaurusLog "已移除本次创建的板端临时工具 $BoardPath。"
    }else{
        $null=Invoke-TaurusLine 'cd /userdata/taurus'
        $opts='--selftest'
        if($Action -eq 'live'){
            $opts="1 --headless --angles $Angles --trace --frames $Frames"
            if($Retry180){$opts+=' --retry180'}
        }
        $cmd="LD_LIBRARY_PATH=./lib:/usr/lib:/lib $BoardPath $opts; echo ANGLES_RC="+'$?'
        $logfile=Join-Path $PSScriptRoot ("angles-$Action-"+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.log')
        Write-TaurusLog "板端命令 $cmd，记录 $logfile。"
        $port.Write($cmd+[char]13)
        $timer=[Diagnostics.Stopwatch]::StartNew()
        $buffer=''
        while($timer.Elapsed.TotalSeconds -lt (40+$Frames)){
            $buffer+=Get-TaurusText 200
            while($buffer.Contains([char]10)){
                $i=$buffer.IndexOf([char]10)
                $row=$buffer.Substring(0,$i).Trim()
                $buffer=$buffer.Substring($i+1)
                if($row -match '^(TEST |SELFTEST |HAND |Ready\.|F=\d+ |STOP frames|ANGLES_RC=\d+)|error|failed|SDK exit|Unhandled fault'){
                    Add-Content -LiteralPath $logfile -Value $row -Encoding utf8
                    if($row -notmatch '^F=' -or $row -match 'event=1'){Write-Host $row}
                }
                if($row -match '^ANGLES_RC=(\d+)$'){
                    $rc=[int]$Matches[1]
                    Write-TaurusLog "多角度程序退出码 $rc。"
                    if($rc -ne 0){throw "App exit $rc"}
                    return
                }
            }
        }
        throw 'Timed out, verify board'
    }
}catch{Write-TaurusLog "多角度操作暂停 $($_.Exception.Message)";throw}
finally{$port.Dispose();Write-TaurusLog "本次已释放 $comName。"}
