# 食光 · 智慧食堂工作台

HiSpark Taurus 负责采集和识别，电脑负责场景规则、告警、图表与历史记录。打开同一套网页即可演示投放或连接 Hi3516DV300。板载 LCD 可以保持关闭。

## 在电脑上体验

在仓库根目录使用 Python 3.10 或更高版本。演示无需开发板、课程 SDK 或 Zig。

```powershell
python -m pip install -r requirements.txt
python -B .\Taurus预览\view.py --demo
```

Windows 也可以双击 [启动演示.cmd](Taurus预览/启动演示.cmd)。浏览器未自动打开时访问 [本机演示](http://127.0.0.1:18739/)。右上角电源键结束演示。网页依赖本机服务，直接打开 HTML 无法读取数据库。

1. 选择「食堂后厨」，点击「电池」触发红色告警。同一物品需要移开再投。
2. 点击画面上方的「手势控制」，选 OK 确认最近的告警，比 V 切换场景，握拳返回分类。
3. 在「餐盘回收」投放碟子，查看餐具回收提示。
4. 在「数据中心」选择近 7 天，点「热力」，再点某一餐的格子。按筛选结果导出 CSV 或 Excel。

## 连接开发板

先向课程方取得含 `src` 和 `sdk/lib/libc.so` 的板端源码。已有课程 Linux 系统、IMX335、运行库和模型的板子无需重新烧录。

1. 核对板上 `/userdata/taurus/lib`，以及 `/userdata/taurus/models` 下的 `hand_classify/hand_detect.wk`、`hand_classify/hand_gesture.wk` 和 `cnn_trash_classify/resnet_inst.wk`。
2. 右侧 Type-C 供电，连接 CH340 串口，等待系统进入命令行。关闭其他预览、抓拍及串口终端，保持串口空闲。
3. 确认板上 `wlan0` 已获取地址，热点允许设备互访。连接脚本从串口读取地址，不配置无线网络。

在电脑和板子接入同一可信私人热点后，按实际路径、串口和电脑网卡地址修改下列示例。电脑与板子应处于同一个私有 /24 网段。

```powershell
python -m pip install -r requirements.txt
python -m pip install ziglang==0.13.0
$env:TAURUS_COURSE = 'D:\course\板端源码'
$env:TAURUS_COM = 'COM3'
$env:TAURUS_PC = '192.168.34.10'
python -B .\Taurus预览\build.py
python -B .\Taurus预览\view.py
```

已安装 Zig 0.13.0 可设置 `TAURUS_ZIG` 指向可执行文件。板端代码未变可复用本地构建结果。连接后访问 [本机工作台](http://127.0.0.1:18736/)。选择「停止监控」并等待串口释放。详见[使用说明](Taurus预览/使用说明.md)与[多角度实验](Taurus多角度/README.md)。

## 运行与数据

| 入口 | 输入 | 记录 |
|---|---|---|
| 启动演示 | 20 种内置示例与手动指令 | `.taurus-data/demo.sqlite3`，首次生成 270 条示例 |
| 启动预览 | 开发板传回的图像与推理结果 | `.taurus-data/board.sqlite3`，首次为空 |

服务只监听本机。记录保存在电脑上，设置 `TAURUS_DATA` 可更改数据目录。实机预览不保存照片或视频。演示中的物品和手势示意图仅供交互测试。板端传输没有额外的应用层加密，请仅使用受信任的局域网。

## 检查与协作

```powershell
python -B .\Taurus预览\test_monitor.py
python -B -m unittest discover -s .\Taurus预览 -p test_canteen.py -v
```

从最新 main 创建个人分支，完成测试后更新 [CHANGELOG.md](CHANGELOG.md)，检查 `git diff --cached` 后推送个人分支。合并通过 Pull Request 进行。不要提交设备日志、热点配置、数据库、抓拍、导出表格、课程模型、SDK 或编译产物。

浏览器、数据库和合成帧测试可以验证软件行为。实际识别准确率、手势联动时延和长时间传输稳定性仍需用板卡及带标签的测试样本验证。
