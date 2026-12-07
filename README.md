<p align="center"><img src="docs/icon.png" width="88" alt="声轨工坊图标"></p>
<h1 align="center">声轨工坊</h1>
<p align="center"><strong>Windows 本地多角色配音、AI 导演分镜与字幕制作。</strong></p>
<p align="center">
  <a href="https://github.com/dkvkvk/breeze-tts-2-desktop/releases"><strong>下载 · Windows x64</strong></a>
  · <a href="docs/quickstart.md"><strong>新手教程</strong></a>
  · <a href="docs/plugins.md"><strong>插件中心</strong></a>
  · <a href="docs/guide.md">使用手册</a>
  · <a href="docs/development.md">开发文档</a>
</p>

声轨工坊是一个开源 Windows 本地配音应用。它将小说章节、剧本与各类文档制作成多角色音频与字幕，提供音色设计、参考音色克隆、按需扩展插件体系（含 AI 导演 Agent 工作台）和本机 Agent 接口。推理基于 [Breeze TTS 2 模型](https://huggingface.co/BreezeBlue/Breeze-TTS-2) 和 [Breeze-TTS-2.cpp](https://github.com/HoppouAI/Breeze-TTS-2.cpp)。

![声轨工坊正文批注。原创短篇中的角色用彩色下划线区分，页边显示选中台词的音色](docs/examples/blue-envelope/workbench.png)

<p align="center">
  <a href="docs/examples/blue-envelope/README.md">《末班渡船的蓝信封》完整原创示例</a>
  · <a href="https://raw.githubusercontent.com/dkvkvk/breeze-tts-2-desktop/main/docs/examples/blue-envelope/blue-envelope.wav">听四角色完整配音</a>
  · <a href="docs/examples/blue-envelope/annotation-full.png">查看全篇标注长图</a>
</p>

## 界面与插件预览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/ai-director-workbench.png" alt="AI 导演 v2.0 Agent 自动分镜工作台"><br>
      <sub><b>AI 导演 v2.0 Agent 工作台</b> · 多格式文档导入、自动分镜、首句锁音色与一键成片</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/plugins-center.png" alt="插件中心与模块按需下载"><br>
      <sub><b>插件中心</b> · GitHub 按需下载校验 SHA-256，内置模块可一键精简</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/voice-design.png" alt="音色设计与情绪拟声标签"><br>
      <sub><b>音色设计</b> · 自然语言描述捏声、中英文拟声标签与本地预设管理</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/longform-workspace.png" alt="长文配音与分段续传导出 WAV/SRT"><br>
      <sub><b>长文配音</b> · 自动分段、逐段试听、断点续传与 WAV + SRT 导出</sub>
    </td>
  </tr>
</table>

## 核心功能

| 功能 | 使用方式 |
| :--- | :--- |
| **多角色章节配音** | 连续正文保留原排版，自动标记对白。选中文字可套用或新建音色、设置单句语气，支持撤销/重做与待确认跳转。 |
| **音色设计** | 用自然语言描述想要的声音，支持 `[叹气]` / `[笑]` / `(sigh)` 等中英文拟声标签与引导强度/种子精调，常用描述可保存为本地预设。 |
| **音色克隆与表演指挥** | 从获授权的参考录音（支持 MP3/M4A/FLAC/OGG/WAV 自动转码）建立音色，可导出 `.btv` 音色包，并用文字调整语气、情绪和语速。 |
| **长文配音** | 粘贴脚本或导入 UTF-8 TXT，自动分段，设置段间停顿，逐段或整篇试听。当前任务停止或失败后可继续生成。 |
| **音频与字幕导出** | 导出 24 kHz 单声道 WAV 和同名 SRT。支持自动静音裁剪、响度均衡与淡入淡出优化，以及按字数智能拆分的视频友好型字幕。 |
| **配音草稿与音色库** | 将脚本和配音设置保存为 JSON 草稿。音色库支持批量导入、一键试听与彻底删除。 |
| **变声转换** | 为已有录音（支持常见音频自动转码）选择目标音色，保留原录音的说话节奏。 |

## 插件中心与 AI 导演 v2.0

采用「**核心基础版 + GitHub 按需插件**」模块化架构：点击右上角「插件」可精简内置模块，或按需从 GitHub 拉取官方插件（逐文件校验 SHA-256，用户配置持久保存于 `plugin-data/`，升级插件不丢失 API Key）。详见[插件中心与开发文档](docs/plugins.md)。

| 官方扩展插件 | 定位与亮点 |
| :--- | :--- |
| **AI 导演（v2.0 Agent 工作台）** | 4 阶段自动化流水线与宽屏双栏工作台：支持拖入 `TXT / MD / DOCX / EPUB / SRT / VTT / ASS / HTML / JSON / CSV / RTF` 文档，接入 OpenRouter / DeepSeek / 通义千问 / OpenAI / 本机 Ollama（内置在线/本机模型扫描器与免费筛选），自动拆解分镜、分配角色音色并首句锁音色防漂移，支持折叠精调、断点续跑与一键导出 WAV + SRT。 |
| **声音实验室（Voice Director Pro）** | 一句台词批量生成多组引导强度 / 种子 / 表演情绪变体并列盲测，满意结果一键存入音色库。 |
| **英语听力工坊** | 雅思/托福级双轨脚本与 JSON 导入、英美音考官音色锁定、点句复读与遮罩盲听，导出 WAV + SRT + 时间轴 JSON。 |
| **中英文读音规范化** | 纯本地规则清洗日期、年份、金额、百分比、房间号与 Markdown 符号，一键发往长文或章节配音。 |

## 快速开始

1. **下载安装包。** 在 [GitHub Releases](https://github.com/dkvkvk/breeze-tts-2-desktop/releases) 下载 `VoiceTrackStudio-Setup-*.exe`，双击运行并选择安装位置。
2. **准备模型。** 首次打开应用后，可以下载默认 Q4_K 模型（约 2.54 GB，支持断点续传），也可以选择已下载的 Breeze TTS 2 `.gguf` 文件。安装包已包含推理运行时，模型权重需要单独准备。
3. **生成第一段语音。** 打开「音色设计」，输入台词和可选的音色描述，点击「生成语音」。完成后可试听并下载 WAV。

## 长文配音流程

[试听约 21 秒的示例 WAV](https://raw.githubusercontent.com/dkvkvk/breeze-tts-2-desktop/main/docs/examples/quickstart.wav) · [原始脚本 TXT](docs/examples/quickstart.txt) · [配套字幕 SRT](docs/examples/quickstart.srt) · [示例说明](docs/examples/README.md)

1. 打开「长文配音」，导入 TXT 或粘贴脚本。换行会开启新段，过长的段落会按附近的标点或空格拆分。
2. 选择参考音色或填写音色描述，设置段间停顿。生成过程中可以停止，继续时会保留已完成的片段。
3. 逐段试听后，导出 WAV 和 SRT。需要下次接着编辑脚本时，另存一份 JSON 配音草稿。

草稿保存脚本、音色设置与段间停顿。生成的音频和字幕需单独导出。更多关于模型切换、批量导入音色和数据位置的说明见[使用手册](docs/guide.md)。

## 章节配音与 Agent 接入

像批注书页一样给正文配音。选中句子后，可套用预设音色或新建音色。台词以对应角色颜色的下划线显示，正文保留原有段落和标点。自动识别会标出明确的对白，归属不清的地方可手动确认。项目和已生成片段可以在下次启动时继续使用。

「一键配音色」为未配置的角色补齐内置音色。「AI 标定」接入兼容 OpenAI 的本机或在线模型，生成说话人和音色建议，确认后应用到正文。

支持本机 HTTP 和 MCP。Agent 可标定桌面明确分享的单章，也能提交新的配音任务。参见[章节配音操作指南](docs/chapter-workflow.md)和[本机 Agent 接入文档](docs/agent-api.md)。

## 开发与许可

- [开发文档](docs/development.md)包含本机 API、源码构建、测试命令和项目结构。
- 桌面版源码采用 [Apache-2.0](LICENSE)。模型权重适用上游的 BreezeBlue Research and Non-Commercial License，使用前请查阅[模型条款](https://huggingface.co/HoppouAI/Breeze-TTS-2.cpp)和[第三方组件声明](THIRD_PARTY_NOTICES.txt)。

声轨工坊是独立开发的应用。Breeze TTS 2 为上游模型名称。
