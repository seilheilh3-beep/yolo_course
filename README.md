# Taurus 局域网视觉实验

HiSpark Taurus Hi3516DV300 在板上采集 IMX335 图像并运行课程模型。电脑通过串口控制临时程序，通过私人热点接收图像和推理结果，在本机网页显示。无需启动板载 LCD。

| 任务 | 实现 | 当前验证范围 |
|---|---|---|
| 手势识别 | YOLO2 找手，主手裁剪后按四个方向分类，支持 7 种手势 | 实机浏览器显示过张掌、握拳和胜利手势，尚未完成逐类准确率测试 |
| 垃圾分类 | 中央固定区域分类，20 类物品归入 4 组 | 已验证模式切换和画面，尚未用带标签的物品验证分类 |
| 显示与记录 | 384 × 216 彩色预览、确认计数、逐秒帧率和 Excel 导出 | 已验证浏览器帧回执及工作簿读回 |

[预览使用说明](Taurus预览/使用说明.md) · [识别类别](Taurus预览/monitor.py) · [推理实现](Taurus多角度/src/infer.c) · [实验记录](CHANGELOG.md)

## 不接板子先跑通界面

使用 Python 3.10 或更高版本。在 Windows PowerShell 进入仓库根目录，运行以下命令。

```powershell
git clone https://github.com/seilheilh3-beep/yolo_course.git
cd yolo_course
python -m pip install -r requirements.txt
python -B .\Taurus预览\test_monitor.py
python -B .\Taurus预览\test_monitor.py --demo
```

看到 PASS 后，在运行演示的电脑打开 [模拟监控页](http://127.0.0.1:18739/)。模拟数据使用固定色块和合成事件，约 5 分钟后退出。可先检查模式切换、计数、筛选和 Excel，无法用它评估识别效果。

## 连接开发板

**本地依赖**　从课程方取得与开发板匹配的“板端源码”目录，里面应有 `src` 和 `sdk/lib/libc.so`。本仓库仅包含实验开发的文件。未改动的启动、判定、显示等源码由构建脚本从课程包读取。固件、模型、第三方运行库和工具链需自行按原许可获取。

1. 板上需已有课程系统，`/userdata/taurus/lib` 和 `models` 完整。核对 `models/hand_classify/hand_detect.wk`、`hand_gesture.wk` 以及 `models/cnn_trash_classify/resnet_inst.wk`。
2. 右侧 Type-C 供电，CH340 串口保持连接，关闭占用串口的工具。板子应已进入可执行命令的系统终端。不要按 UPDATE。
3. 两端加入同一可信私人热点，允许设备互访。当前版本要求两端私有 IPv4 地址前三段相同。板端应已通过 wlan0 获取地址。脚本不会写入 Wi-Fi 密码。
4. 在同一 PowerShell 窗口中运行以下命令。将示例路径、串口和电脑无线 IPv4 地址换成自己的值。默认使用 COM3 和 192.168.34.* 网段。

```powershell
python -m pip install ziglang==0.13.0
$env:TAURUS_COURSE = 'D:\course\板端源码'
$env:TAURUS_COM = 'COM3'
$env:TAURUS_PC = '192.168.34.10'
python -B .\Taurus预览\build.py
python -B .\Taurus预览\view.py
```

已有 Zig 0.13.0 可用环境变量 `TAURUS_ZIG` 指定可执行文件绝对路径。编译后预览程序自动打开[实机监控页](http://127.0.0.1:18736/)。预览仅监听本机，单次最长约 10 分钟。点击停止监控，等终端完成板上临时文件清理并释放串口。

**数据边界**　板端视频传输未加应用层加密。仅在可信私人网络中操作。预览只保存文字记录。独立抓拍工具会保存图片，需另外运行。不要将照片、日志、工作簿、热点配置或课程资料上传到公开仓库。

## 如何复测

- 手势模式下依次张掌、握拳、比 V。每个保持 4 秒，中间移开 2 秒。核对事件的类别、顺序和次数。模型得分不能替代准确率。
- 垃圾分类先用空背景作对照，再将一张课程卡片放在中央虚线区域 5 秒，移开后再换。记录真实类别、是否确认、是否重复。照片和实物分开统计。
- [多角度实验](Taurus多角度/README.md)用于比较裁剪方向与补检。[抓拍工具](Taurus抓拍/)用于单帧采集和离线对照。两者与预览共用串口，请勿并行运行。

## 协作

从最新 main 创建个人分支，例如 `git switch -c feature/trash-test`。修改后运行离线测试，更新 [CHANGELOG.md](CHANGELOG.md)，检查 `git diff --cached`，推送个人分支并创建 Pull Request。涉及实机测试时，请在说明中写明硬件、输入、预期、实际结果和未验证项，不附带个人数据。
