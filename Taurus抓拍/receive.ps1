# Invoked by board.ps1 after the board tool and current terminal are verified.
$name='Taurus-'+(Get-Date -Format 'yyyyMMdd-HHmmss')
$raw=Join-Path $PSScriptRoot "$name.nv21"
$png=Join-Path $PSScriptRoot "$name.png"
$bytes=[byte[]]::new(345600)
$ok=[bool[]]::new(2880)
$null=Invoke-TaurusLine 'cd /userdata/taurus' 400
$cmd="LD_LIBRARY_PATH=./lib:/usr/lib:/lib $BoardPath"
Write-TaurusLog "拍摄单帧，板端命令 $cmd"
$port.Write($cmd+[char]13)
$status='starting'
for($round=0;$round -lt 23;$round++){
    $data=[Text.StringBuilder]::new()
    $tm=[Diagnostics.Stopwatch]::StartNew()
    $seen=$false
    $last=0
    $limit=if($round -eq 0){92}else{12}
    while($tm.Elapsed.TotalSeconds -lt $limit){
        $s=Get-TaurusText 200
        [void]$data.Append($s)
        $tail=$data.ToString([math]::Max(0,$data.Length-700),[math]::Min(700,$data.Length))
        if($tail.Contains('@FRAMEEND')){$seen=$true;break}
        if($tail -match '@CAMFAIL|not found|Permission denied|Segmentation fault|Unhandled fault|Error loading shared library|Error relocating'){
            Write-Host ($tail -replace '@PIC[^!]*!','')
            throw 'Camera execution failed'
        }
        if($s.Contains('@PIC')){$last=$tm.Elapsed.TotalSeconds}
        if($last -gt 0 -and $tm.Elapsed.TotalSeconds-$last -gt 3){$seen=$true;break}
        if($round -eq 0 -and $last -eq 0 -and $tm.Elapsed.TotalSeconds -gt 18){
            Write-Host (($data.ToString() -split [char]10 | Where-Object {$_ -notmatch 'Internal ipc request|Cannot Find Feature<WMS|@PIC'} | Select-Object -Last 22) -join [char]10)
            throw 'No camera packet received'
        }
        if($last -gt 0 -and $status -eq 'starting'){
            $status='receiving'
            Write-Host 'Camera frame captured, receiving packets'
            Write-TaurusLog '已收到图片数据，摄像头采集已结束，正在回传。'
        }
    }
    if(!$seen){throw 'Missing end marker'}
    foreach($item in [regex]::Matches($data.ToString(),'@PIC(\d{4}):([a-zA-Z0-9+/]{160}):([a-f0-9]{8})!')){
        $id=[int]$item.Groups[1].Value
        if($id -ge 2880){continue}
        $chunk=[Convert]::FromBase64String($item.Groups[2].Value)
        [long]$check=0
        foreach($v in $chunk){$check=($check*33+$v) -band 4294967295L}
        if($check -eq [Convert]::ToInt64($item.Groups[3].Value,16)){
            [array]::Copy($chunk,0,$bytes,120*$id,120)
            $ok[$id]=$true
        }
    }
    $missing=@(0..2879 | Where-Object {!$ok[$_]})
    Write-Host "Missing $($missing.Count) of 2880"
    if($missing.Count -eq 0){
        $port.Write([string][char]13)
        Write-TaurusLog "2880 段全部校验通过，发送回车结束工具。重传轮数 $round。"
        $null=Get-TaurusText 550
        [IO.File]::WriteAllBytes($raw,$bytes)
        Write-TaurusLog "本地原始单帧 [NV21](./Taurus抓拍/$name.nv21)，345600 字节。"
        & ffmpeg.exe -hide_banner -loglevel error -n -f rawvideo -pixel_format nv21 -video_size 640x360 -i $raw -frames:v 1 -update 1 $png
        if($LASTEXITCODE -ne 0){throw 'PNG conversion failed'}
        Write-TaurusLog "用 FFmpeg 解码得到 [实拍 PNG](./Taurus抓拍/$name.png)。未旋转、裁切或增强。"
        Write-Host $png
        return
    }
    $retry='R '+(($missing | Select-Object -First 65) -join ' ')
    Write-TaurusLog "同一帧重传段号 $retry"
    $port.Write($retry+[char]13)
}
throw 'Missing camera data'
