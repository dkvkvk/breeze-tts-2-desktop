# 声轨工坊架构

[产品首页](../README.md) · [开发和验收](development.md) · [插件接口](plugins.md)

```mermaid
flowchart TB
  E["Electron 主进程<br/>窗口、托盘、鉴权头、文件定位"]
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

## 模块职责

| 位置 | 职责 |
| --- | --- |
| `shell/main.js` · `shell/backend.js` | 创建窗口与托盘，注入每次启动生成的桌面令牌，选择模型、管理推理子进程和下载 |
| `shell/server.js` · `shell/routes/` | 装配路由，校验回环地址、Origin 和令牌，设置安全响应头，处理 JSON、Range 和流式响应 |
| `shell/selftest.js` · `shell/check.js` | Electron 离线与模型自检，语法、打包清单、DOM ID 及渲染器对话框检查 |
| `src/ui/app.js` · `src/ui/core.js` · `src/ui/theme.js` | 启动与导航编排，提供共享 API、事件、DOM、对话框和 Blob URL 管理 |
| `src/ui/*-ui.js` · `src/ui/outputs-player.js` | 按工作台和操作拆分的原生界面，包括章节精修、模型、音色、字幕与波形 |
| `shell/lexicon.js` · `shell/audio-export.js` · `shell/outputs.js` | 双轨词典、母带 DSP、成品元数据与波形缓存 |
| `plugins/ai-director/server.js` · `llm.js` · `projects.js` | AI 导演路由、模型扫描与分镜、工程和 Take 持久化 |
| `plugins/ai-director/panel.js` · `assets/` | 编排插件工作流，分离模型设置、分镜、合成、工程、质检与导出 |

## 路由与访问边界

| 路径 | 职责 |
| --- | --- |
| `/api/*` | 推理反向代理，语音合成应用词典 |
| `/api/v1/*` | Agent 章节、任务和导出接口，使用独立的授权机制 |
| `/local/status` · `/local/models` · `/local/runtime` · `/local/restart` | 引擎状态、模型管理和恢复 |
| `/local/lexicon/*` · `/local/design-presets` · `/local/cast-sheets` | 词典、音色预设与剧组表 |
| `/local/master` · `/local/audio-export` | 母带任务入口，由 Worker 处理，客户端中止时终止 |
| `/local/outputs/*` | 归档、波形、音频 Range、SRT、批量 ZIP 和文件定位 |
| `/local/plugins/*` · `/plugins/<id>/*` · `/local/update` | 插件目录、安装、静态资源和运行时接口，应用更新检查 |
| `/local/diagnostics` | 环境与引擎摘要、已装插件、最近 200 条脱敏事件 |

`/local/*` 和 `/plugins/*` 由桌面令牌保护。主进程只给同源应用窗口注入令牌。插件或媒体文件先校验根目录和相对路径，上传按接口设定大小上限。渲染进程开启上下文隔离并受内容安全策略约束。

## 关键数据流

- **双轨配音**。编辑器和字幕保留展示原文。合成入口将对应的朗读文本按词典规则处理后送入推理端。章节任务在开始时读取词典快照，保证该次任务内部读法一致。
- **母带和字幕**。Web Audio 将背景音乐解码为 PCM。Worker 处理响度、峰值和闪避混音。片头留白用相同的样本偏移对齐字幕和分轨。导出请求断开时终止 Worker，并在其退出后释放并发槽。
- **成品库**。音频与字幕伴随 `outputs/index.json` 保存。单声道 PCM WAV 的 360 个波形区间缓存由文件大小、修改时间和状态变更时间标识。音频 Range 和批量 ZIP 按块读取。
- **AI 导演**。编辑器在工程目录保存文稿、分镜、剧组与最近三版单镜录音。质检先返回差异预览，应用后可撤销。成片从当前有效的锁定或最新 Take 读取音频。
- **本地诊断**。结构化事件只接受预设字段，写入 `logs/app.log`。文件约 2 MiB 时轮转，保留两份历史。用户可从帮助面板复制包含环境和事件的报告。
