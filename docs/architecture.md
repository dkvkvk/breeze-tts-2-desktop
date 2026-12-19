# 声轨工坊架构

[产品首页](../README.md) · [开发和验收](development.md) · [插件接口](plugins.md)

```mermaid
flowchart TB
  E["Electron 主进程<br/>窗口、托盘、鉴权头、系统通知"]
  R["原生 HTML / CSS / JS<br/>工作台、共享控件与插件面板"]
  S["本机 HTTP 服务<br/>路由、输入校验与代理"]
  I["Breeze 推理进程<br/>Vulkan 或 CPU"]
  W["母带 Worker<br/>响度、限制器、BGM 与编码"]
  P["插件后端<br/>AI 导演工程、Take 与质检"]
  D[("本地数据目录")]
  E --> R
  E --> S
  E --> I
  R --> S
  S --> I
  S --> W
  S --> P
  S --> D
  P --> D
```

> 以下为当前开发工作树的实现。

## 模块职责

| 位置 | 职责 |
| --- | --- |
| `shell/main.js` · `shell/backend.js` | 创建窗口与托盘，注入桌面令牌，处理系统通知，选择模型、管理推理子进程和下载 |
| `shell/server.js` · `shell/routes/` | 装配路由，校验回环地址、Origin 和令牌，设置安全响应头，处理 JSON、Range 和流式响应 |
| `shell/selftest.js` · `shell/check.js` | Electron 离线与模型自检，语法、打包清单、DOM ID 及渲染器对话框检查 |
| `src/ui/app.js` · `src/ui/core.js` · `src/ui/theme.js` | 启动与导航编排，提供共享 API、事件、DOM、对话框和 Blob URL 管理 |
| `src/ui/dropzone.js` · `src/ui/tasks.js` | 全局文件导入、跨工作台任务进度、预计剩余时间和后台通知请求 |
| `src/ui/microphone.js` · `src/ui/mic-worklet.js` | 录音权限、实时电平、首尾静音裁剪、24 kHz 单声道 WAV 与回听 |
| `src/ui/*-ui.js` · `src/ui/outputs-player.js` | 按工作台和操作拆分的原生界面，包括章节精修、模型、音色、字幕与波形 |
| `shell/lexicon.js` · `shell/audio-export.js` · `shell/outputs.js` | 双轨词典、母带 DSP、成品元数据与波形缓存 |
| `shell/book-splitter.js` · `shell/book-album.js` | 有界整本拆章，按选定章节顺序和统一预设渲染专辑 ZIP |
| `shell/backup.js` · `shell/routes/backup.js` | 配置备份、桌面预览确认、校验与原子恢复 |
| `shell/routes/voices.js` | 有界音色元数据读写，按音色 ID 存取 24 kHz 参考原声 WAV |
| `shell/wsola.js` · `shell/audio-export.js` | 24 kHz PCM16 不变调时长调节、立体声编码与联动母带 |
| `plugins/soundscape-mixer/` · `plugins/video-dubbing-studio/` | 立体声场景混音、视频本机预览、按字幕时间轴逐句合成 |
| `shell/watch-folder.js` · `shell/routes/watch.js` · `src/ui/watch-ui.js` | 目录配置、去重和串行处理、任务状态与原稿流转 |
| `shell/cli.cjs` · `shell/build-cli.js` | esbuild 打包单文件客户端，只使用回环 Agent 接口 |
| `shell/agent-api.js` · `shell/mcp.cjs` | Agent HTTP v1 与 stdio MCP v2：词典、成品、章节和母带导出，兼容原工具 |
| `plugins/ai-director/server.js` · `llm.js` · `projects.js` | AI 导演路由、模型扫描与分镜、工程和 Take 持久化 |
| `plugins/ai-director/panel.js` · `assets/` | 编排插件工作流，分离模型设置、分镜、合成、工程、质检与导出 |

## 路由与访问边界

| 路径 | 职责 |
| --- | --- |
| `/api/*` | 推理反向代理，语音合成应用词典 |
| `/api/v1/*` | Agent 章节、词典、成品和导出接口；外部客户端使用独立 Bearer 令牌 |
| `/local/status` · `/local/models` · `/local/runtime` · `/local/restart` | 引擎状态、模型管理和恢复 |
| `/local/lexicon/*` · `/local/design-presets` · `/local/cast-sheets` | 词典、音色预设与剧组表 |
| `/local/voices-meta` · `/local/voices-meta/:id/reference` | 音色资料、原声读写与 Range 播放 |
| `/local/document-import` · `/local/tasks` · `/local/task-notification` | 文件解析、任务轮询与桌面通知入口 |
| `/local/master` · `/local/audio-export` · `/local/master/measure` | 母带 Worker、独立 PCM 测量、归档 WAV 精修 |
| `/local/book/split` · `/local/book/album` | 按文档格式拆章，或按已完成任务 ID 打包专辑 |
| `/local/backup/export` · `/local/backup/preview` · `/local/backup/import` | 导出受限配置、验证并预览差异、按匹配的预览 ID 确认导入 |
| `/local/outputs/*` | 归档、波形、音频 Range、SRT 校对、区间裁剪、批量 ZIP 和文件定位 |
| `/local/plugins/*` · `/plugins/<id>/*` · `/local/update` | 插件目录、安装、静态资源和运行时接口，应用更新检查 |
| `/local/watch` 相关路由 | 本机目录配置和监控状态，不通过 Agent API 开放 |
| `/local/diagnostics` | 环境与引擎摘要、已装插件、最近 200 条脱敏事件 |

`/local/*` 和 `/plugins/*` 由桌面令牌保护。外部 Agent 的成品链接仅指向当前本机回环服务，下载仍要带 Bearer 令牌。主进程只给同源应用窗口注入令牌。插件或媒体文件先校验根目录和相对路径，上传按接口设定大小上限。渲染进程开启上下文隔离并受内容安全策略约束。

## 关键数据流

- **双轨配音**。编辑器和字幕保留展示原文。合成入口将对应的朗读文本按词典规则处理后送入推理端。章节任务在开始时读取词典快照，保证该次任务内部读法一致。
- **录音与试听**。Web Audio 采集音频，录音处理和试听均在本地。用户确认时才把处理后的 WAV 填入参考区；保存音色可将参考原声另存在 `voices/`，收藏、标签和备注等写到 `voices-meta.json`。按音色 ID 与试听短句复用本地缓存，变更词典、模型或参考时使缓存失效。
- **母带和字幕**。Web Audio 将背景音乐解码为 PCM。Worker 执行去齿音侧链（6.2–8.8 kHz，最大衰减约 6 dB）、质感 EQ、响度归一、真峰值限制和闪避混音。指标来自 24 kHz 编码前 PCM，不从文件名或目标预设反推；静音返回 `null`。片头留白用相同的样本偏移对齐字幕和分轨。归档精修、桌面导出、Agent 母带下载与专辑渲染共用渲染槽；导出请求断开时终止 Worker，并在其退出后释放并发槽。
- **成品库**。音频与字幕伴随 `outputs/index.json` 保存。单声道或双声道 PCM16 WAV 的波形区间缓存由文件大小、修改时间和状态变更时间标识。音频 Range 和批量 ZIP 按块读取。裁剪按采样帧复制 PCM16，添加边缘淡入淡出，并截取、平移 SRT，另存为新记录。就地校对只写当前成品的 SRT 文件。
- **场景混音**。渲染端导入人声、配套字幕和短音效；Worker 按种子生成环境声，以等功率声像混合，按人声包络压低环境声。K 加权测量求左右能量之和，峰值限制两路共用增益。WAV 峰值逐帧保留两路最大/最小值，避免反相抵消；MP3 试听回退到双声道解码。24 kHz MP3 的实码率由编码器和 MPEG 版本决定，非固定 192 kbps。
- **视频对轨**。仅向渲染器交付本地视频 File；原片通过 Blob URL 预览，不传给 HTTP 服务。逐句合成走现有词典入口。音频 Worker 在 24 kHz 采样坐标中摆放句子，需要时用互相关选帧和 Hann 交叠窗做 WSOLA；短于 150 ms 或变速幅度不足 2% 的音频直接保留。插件后端由宿主注入音频模块路径、渲染槽和成品库，独立安装目录不依赖开发树。
- **热文件夹与 CLI**。热文件夹按 600 ms 间隔复核大小和修改时间，串行交给本地任务引擎，写成品和字幕后移动源稿；失败信息脱敏。输入输出目录及启用状态只保存在本机 `watch-config.json`，升级保留，不经跨设备备份恢复。CLI 不启动第二个推理进程，也不使用桌面令牌；仅带独立 Bearer 凭据访问回环 `/api/v1/*`。
- **AI 导演**。编辑器在工程目录保存文稿、分镜、剧组与最近三版单镜录音。本地对白识别先解析整组引语，再按长度拆镜，镜头排序保留稳定 ID。章节导入/导出通过共享事件交接。质检先返回差异预览，应用后可撤销；成片使用当前有效的锁定或最新 Take。
- **拖拽与任务**。全局入口避开已有局部拖放框。文档和音色包只经内置解析器在本机读取；任务中心结合渲染器事件与后台轮询。通知在主进程做前台判断与节流，只显示固定文案，不含稿件、音色、路径或密钥。
- **变声队列**。录音控件与快速配音共享。源音频转为 24 kHz WAV 后依次送推理；A/B 同步依赖各自时长归一化后的播放进度，而非把原件裁成同长。完成即归档，已完成的音频不受后续取消影响。
- **专辑与备份**。整本 EPUB 优先走 OPF/Spine 章节；其他格式可按标题或固定前缀拆分。专辑只接收已完成任务 ID，在 Worker 逐章渲染，以样本偏移合并字幕并流式打包 ZIP。`.vtbak` 的 STORE 条目只允许白名单内 JSON，校验文件与展开体积各不超过 16 MiB、最多 512 条，且匹配预览后才恢复；恢复失败时回滚，已有 Take 的冲突工程另存。备份排除凭据、权重、音频和无对应媒体的 Take 引用，但仍可能含私人文稿。
- **本地诊断**。结构化事件只接受预设字段，写入 `logs/app.log`。文件约 2 MiB 时轮转，保留两份历史。用户可从帮助面板复制包含环境和事件的报告。

## 归档与重试

- [成品存储](../shell/outputs.js)写入前检查完整索引。暂缺音频的记录不进入播放列表，仍占用名额并保留在索引中。引用不安全或编号重复时拒绝写入。达到 500 条后只拒绝新增，仍可为可用成品补字幕。
- [归档助手](../src/ui/outputs-ui.js)为每次生成分配独立请求编号。音频请求携带 `X-Output-Request`，重复请求优先核对已有文件。字幕补存使用 `If-None-Match: *`，相同内容视为完成，内容冲突保留原字幕。主动校对字幕沿用独立的写入流程。
- [待保存区](../src/ui/pending-outputs.js)在当前本地服务地址的 IndexedDB 中存放音频、字幕及重试状态，写入失败时回退到窗口内存。恢复时逐条检查，缺少必要数据的记录保留可用附件供下载。[重试归档](../src/ui/outputs-ui.js)不调用合成引擎。找到已有成品时，分块读取本机音频并与暂存录音逐字节核对，一致后才补存字幕或确认归档成功。成功后才清理暂存。整篇配音沿用工程产物。

## 模块、合成缓存与导出

- shell/selftest/ 分离工作台、插件、截图和主流程；shell/audio/ 分离 DSP、滤镜、PCM、编码、字幕和交付。原入口继续支持 Worker 与旧模块。
- shell/synth-cache.js 在已应用词典的 multipart 请求上按模型路径、mtime/size、音色、文本、指令、引导值、温度和固定种子建立 SHA-256 键。PCM 仅存本机，缓存配置保存在 synth-settings.json；禁用或清空时失效在途写入。仅桌面令牌可操作 /local/cache/synth。
- 混音 Worker 采用四阶带通、并行反馈梳状和串联全通。湿声与干声等长；混音导出走双声道联动真峰值限制器。视频缩句受本机认证，仅宿主解密已有设置。
- /local/export 仅接受原生目录选择器的结果；写入前复核目录链，以 wx 独占创建。runtime-settings.json 的 exportDir 只保留本机，备份既不带出也不允许注入。
