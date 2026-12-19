# 声轨工坊开发文档

[返回产品首页](../README.md) · [使用手册](guide.md) · [模块架构](architecture.md)

AI Agent 和脚本可参阅[本机 Agent 接入](agent-api.md)，包括角色音色、章节队列和产物下载。

## 本机 API

打开界面右上角的「API」可以复制当前地址。界面服务通常从 `http://127.0.0.1:18080` 启动，端口占用时会尝试顺延。推理服务默认使用 `18099`，界面服务将 `/api/*` 代理到本机推理后端。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/health` | 查询推理服务是否就绪 |
| POST | `/api/audio/speech` | 流式合成，返回 24 kHz 单声道 `audio/pcm`，样本为 16 位小端序 |
| POST | `/api/voices` | 注册音色，使用 `ref_audio`、`ref_text` 和 `name` |
| GET | `/api/voices` | 列出音色 |
| DELETE | `/api/voices/<id>` | 从当前音色列表移除 |
| POST | `/api/audio/convert` | 将源录音转换为选定的目标音色 |

界面和推理服务只监听本机回环地址。`/local/*` 和 `/plugins/*` 要求当前进程的桌面令牌，`/api/v1/*` 另有 Agent 授权机制。兼容推理代理 `/api/*` 可供本机脚本调用。

## 本地开发

界面源码统一维护在 `src/ui/`。`shell/ui/` 是构建时生成的副本，启动和打包脚本会重新同步。直接启动 Electron 前若改过界面，请先运行 `npm run sync-ui`，避免加载上次生成的文件。

使用 Windows 和 Node.js 24。在 `shell` 目录运行以下命令。开发版默认使用 `shell/runtime/breeze-server.exe`，也可以将 `BREEZE_RUNTIME` 指向其他包含该程序的目录。启动后选择已有模型或通过界面下载。

```powershell
cd shell
npm ci
npm test
npm start
```

`npm test` 检查语法、DOM ID、打包资源和插件校验和，并运行词典、母带、成品库、Agent、插件、鉴权、导出中止与日志脱敏测试。已有本地模型和运行时时可运行 `npm run selftest`，验证推理服务与应用界面。

检查无模型首次启动时，运行时目录应没有模型，并使用以下命令指定独立数据目录。

```powershell
Remove-Item Env:BREEZE_MODEL -ErrorAction SilentlyContinue
$env:BREEZE_DATA = Join-Path ([System.IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
npm run selftest:offline
```

离线自检打开 Electron 窗口，覆盖 1024×700、1440×860、1920×1080 的五个核心页面和 AI 导演，验证深浅主题、横向溢出、命令面板、Esc、焦点恢复和波形重绘，并记录首屏、1000 句章节和 200 条成品的耗时。测试结束后可删除该次创建的独立数据目录。

更新文档截图时，可在同一次离线自检前将 `VOICETRACK_DOC_SCREENSHOTS` 设为已有的 `docs/screenshots` 绝对路径，运行时会用测试文稿刷新三张 1440×860 PNG。

## Windows 安装包

参阅 [3.2.0 本地验证范围](优化与新功能计划.md#本地验证范围)和 [3.1.1 冻结基线验证记录](verification-3.1.1.md)。[2.9.0 开发阶段](history/2.9.0-preview.md)和 [3.0.0 发布前](history/3.0.0-preview.md)的报告仅供追溯。

宿主版本以 `shell/package.json` 为准。`node check.js` 检查锁文件的两处版本号，在 GitHub Actions 的版本标签构建中还会检查标签。发布前请同步[更新日志](../CHANGELOG.md)和首页的下载状态。各插件的独立版本见[插件说明](plugins.md)。

在具有三个历史版本提交的本地仓库中，从 `shell` 执行 `npm run test:upgrade`。该套件使用固定的 Git 对象生成旧工程，在隔离目录中模拟安装器清单的数据转移，再由当前源码打开。普通浅克隆缺少历史对象时，此套件会明确失败。详见 [3.1.1 验证记录](verification-3.1.1.md)。

在 Windows 上可将 `MAKENSIS` 指向已有的 `makensis.exe` 绝对路径，从 `shell` 运行 `npm run test:installer`。它编译[专用验收程序](../shell/test/installer-acceptance.cjs)，将注册表路径改为随机测试目录，通过文件占用、冲突和中断检查数据恢复。隐藏的 Electron 窗口会写入真实 IndexedDB 文件，退出后重新打开并点击重试。脚本不启动产品安装器，不调用旧版卸载程序。完整安装仍需在可还原的 Windows 虚拟机单独验证。

[GitHub Actions 构建工作流](../.github/workflows/build.yml)下载上游 `v0.1.3` Windows x64 Vulkan 运行时，执行 `npm ci`、`npm test` 和 `npm run dist`，再静默安装并运行首次启动自检。产物 `VoiceTrackStudio-Setup` 包含安装包和 `SHA256SUMS.txt`。以 `v` 开头的 Git 标签会触发产物上传到对应 Release。

如需本地构建，将准备好的运行时放入 `shell/runtime/`，在 Windows 下运行 `npm run dist`。优先选择纯 ASCII 字符的源码路径，便于使用 Electron 和 NSIS 工具。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| [`shell/main.js`](../shell/main.js) | Electron 窗口、托盘、生命周期和桌面鉴权桥接 |
| [`shell/backend.js`](../shell/backend.js) | 推理进程、模型选择和下载 |
| [`shell/server.js`](../shell/server.js) · [`routes/`](../shell/routes/) | HTTP 装配、反向代理与各领域接口 |
| [`shell/selftest.js`](../shell/selftest.js) | Electron 离线场景、窗口尺寸和模型自检 |
| [`src/ui/`](../src/ui/) | 原生 HTML、CSS 和 JavaScript 界面 |
| [`shell/test/`](../shell/test/) | 基础功能和代理自动测试 |
| [`src/launcher/`](../src/launcher/) 与 [`src/setup/`](../src/setup/) | v1.x 的 C# 与 WebView2 版本，保留供参考 |

前端源码位于 `src/ui/`。`npm start` 和 `npm run dist` 会在运行前同步到 `shell/ui/`。图标脚本位于 [`build/make-icon.py`](../build/make-icon.py)，依赖 Pillow。

修改插件后更新对应版本并运行 `npm run build:plugins`。新增可执行模块需纳入 `build.files` 和静态检查。新增数据目录需同步更新 NSIS 迁移规则与 CI 覆盖升级保留清单。[插件开发说明](plugins.md)

## 早期性能记录

以下是早期版本在 Radeon 780M 核显与 16 核 CPU 上使用 Q4_K 的样例数据。实际表现随硬件、模型、文本和运行时变化。

| 场景 | Vulkan | CPU |
| --- | --- | --- |
| 约 11.4 秒音频 | 约 35.3 秒 | 约 77.6 秒 |
| 约 3.3 秒音频 | 约 21.9 秒，首音 10.5 秒 | 约 24.8 秒，首音 2.7 秒 |

当前启动器给推理程序传入 `--no-warmup`，以缩短早期机器测试中观察到的启动预热时间。
