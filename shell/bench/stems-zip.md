# 分轨 ZIP 离线复测

在仓库根目录运行，无需模型、麦克风或网络。Node 24 即可运行基准；独立解压检查另用 Python 3.11+ 标准库。这些大样本检查为手动选项，不计入 npm test，不进安装包。

```sh
node --test shell/test/stems-zip.test.js
node shell/bench/stems-zip.js --compare
node shell/bench/stems-zip.js --compare --long
python3 shell/bench/verify-stems.py
```

Windows 可用 `py -3.11 shell/bench/verify-stems.py`（或已安装的更高版本）。请勿加 Python 的 `-O`。临时空间预留约 65 MiB；一次只保留一份测试 ZIP，校验结束即关闭删除，不向磁盘解包各个音轨。

## 样本与检查

- 默认样本：10 角色依次各 12 秒，120 秒完整时间轴，附中文 SRT。
- `--long`：3 角色轮流说话，60 段、59 个 250 毫秒停顿，共 420 秒。字幕带说话人前缀。
- 都使用 24 kHz 单声道 16 位合成 PCM，分两块送入真实章节时间轴及分轨导出函数。没有读取实际工程或用户文件。
- Python 独立调用两种路径，使用 zipfile 逐成员读出并验证名称、顺序、Store、UTF-8 和 CRC。按独立规则重新构造 WAV 头和每段 PCM（含静音）、SRT 文本和时间戳，逐字节比较。两种路径生成的完整 ZIP 摘要也必须一致。

## 如何读数据

`--compare` 在同一份代码中对比两条组装路径：`blob` 用旧回调返回完整 Blob 再转 Buffer，`direct` 直接拼成 Buffer。每条路径 6 个独立子进程，逐对交换先后顺序，ZIP 字节数或摘要有差异即失败。JSON 包含每次结果和各自中位数。

- `peakKiB` 是分轨导出返回时子进程的最高常驻内存（`process.resourceUsage().maxRSS`）。它包含 Node 及输入，不是分配量或整个 Electron 的占用；`initialPeakKiB` 是导出前的高水位。汇总中位数按 1024 KiB = 1 MiB 换算。
- `elapsedMs` 从进入分轨打包至拿到 Buffer 为止，不含准备样本、模型推理、写盘或摘要计算。机器负载和垃圾回收会影响读数，不能把单次结果作为速度结论。
- 时间、内存没有通过门槛。仅做一次抽测时可省略 `--compare`，默认走直接拼接；`--blob` 单跑旧回调。独立检查用 `--emit` 传递二进制 ZIP，不要向终端输出。
