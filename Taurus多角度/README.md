# 四方向手势识别

先完成[根目录的环境配置](../README.md)。使用课程原始模型，附加 0°、90°、180° 和 270° 裁剪校正。角度值是分类时使用的校正角，不能当作真实方向。分类冲突、低分或未检测到手时可能没有确认事件。

## 构建和短测

在仓库根目录运行。确保预览已关闭，开发板系统命令行空闲。

```powershell
python -B .\Taurus多角度\tools\build.py
$tool = '.\Taurus多角度\board.ps1'
$remote = & $tool -Action stage
& $tool -Action selftest -BoardPath $remote
& $tool -Action live -BoardPath $remote -Frames 300
& $tool -Action cleanup -BoardPath $remote
```

默认无屏运行。可用 `-Angles original`、`-Angles 90`、`-Angles multi` 比较分类裁剪。仅多角度实机实验支持用 `-Retry180` 尝试在未检测到手时翻转重检。等待程序退出再清理，清理前不要替换本地二进制。

## 本地样本

`python -B .\Taurus抓拍\build_snapshot.py` 编译独立抓拍工具。抓拍会保存 640 × 360 NV21 图片，安装 FFmpeg 后可转换为 PNG。使用自有样本时设置 `TAURUS_SAMPLE` 为 345600 字节 NV21 文件的绝对路径。

`python -B .\Taurus多角度\tools\build.py --replay` 编译板端回放程序。用上述脚本依次执行 stage、replay、cleanup，三次都传入 `-ReplayTool`，后两次传入 stage 返回的 BoardPath。回放通过串口把样本发送给同一块开发板，不打开摄像头。

`tools/check_logs.py` 接受 angles-live 或 angles-replay 日志路径。比较回放结果时将 `TAURUS_BASELINE` 指向同一样本的 multi-replay 基线日志。原始样本及日志仅留本地。
