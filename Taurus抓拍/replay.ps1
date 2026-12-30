# Input stays in memory on the same board. Never save the image or its echo there.
$inputPath=$env:TAURUS_SAMPLE
if(!$inputPath -or ![IO.Path]::IsPathRooted($inputPath)){throw 'Set TAURUS_SAMPLE to an absolute 640x360 NV21 path'}
$sample=[IO.File]::ReadAllBytes($inputPath)
if($sample.Length -ne 345600){throw 'Invalid size'}
[uint64]$sum=0
foreach($byte in $sample){$sum=($sum*33+$byte) % 4294967296}
$sampleId=$sum.ToString('x8')
$text=[Convert]::ToBase64String($sample)
$resultPath=Join-Path $PSScriptRoot ('replay-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.log')
$null=Invoke-TaurusLine 'cd /userdata/taurus'
$cmd="uudecode -o - | LD_LIBRARY_PATH=./lib:/usr/lib:/lib $BoardPath $sampleId; echo RUN_RC="+'$?'
if($MultiTool){
    $resultPath=Join-Path $PSScriptRoot ('multi-replay-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'.log')
    $cmd="uudecode -o - | LD_LIBRARY_PATH=./lib:/usr/lib:/lib $BoardPath replay $sampleId; echo RUN_RC="+'$?'
}
$info=Invoke-TaurusLine $cmd 1200
if($info -notmatch '(?m)^WAIT_NV21\s*$'){throw 'No input receiver'}
Write-TaurusLog '指定的 NV21 样本通过标准输入发送至本板临时分析进程。只保留文字结果，不写入板端图像文件。'
$port.Write("begin-base64 600 frame"+[char]13)
$answer=''
for($j=0;$j -lt $text.Length;$j+=384){
    $port.Write($text.Substring($j,384)+[char]13)
    Start-Sleep -Milliseconds 38
    $response=$port.ReadExisting()
    if($j -ge $text.Length-768){$answer+=$response}
}
$answer+=Get-TaurusText 800
$port.Write('===='+[char]13)
for($j=0;$j -lt 50;$j++){
    $answer+=Get-TaurusText 350
    if($answer -match 'RUN_RC=\d+'){break}
}
$report=($answer -split [char]10 | Where-Object {$_ -match 'INPUT [a-f0-9]{8}|CASE input=|AUTO rc|BOX (palm|wide|detector)|RUN_RC=|SDK exit|error|failed|fault|model=\{'}) -join [char]10
Set-Content -LiteralPath $resultPath -Value $report -Encoding utf8
Write-TaurusLog "离线对照结果保存至 $resultPath。"
Write-Host $report
if($answer -notmatch "INPUT $sampleId" -or $answer -notmatch 'RUN_RC=0'){throw 'Playback not verified'}
