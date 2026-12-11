<p align="center"><img src="docs/icon.png" width="88" alt="声轨工坊图标"></p>
<h1 align="center">声轨工坊 · VoiceTrack Studio</h1>
<p align="center"><strong>轻量模块化 Windows 本地 AI 配音、有声书制作与自动化分镜工作台。</strong></p>
<p align="center">
  <a href="https://github.com/dkvkvk/breeze-tts-2-desktop/releases"><strong>下载安装包 · Windows x64（约 108 MiB）</strong></a>
  · <a href="docs/quickstart.md"><strong>新手教程</strong></a>
  · <a href="docs/plugins.md"><strong>插件中心与开发</strong></a>
  · <a href="docs/guide.md">使用手册</a>
  · <a href="docs/development.md">开发文档</a>
</p>

**声轨工坊**是一款 Windows 本地开源配音软件，使用 Breeze TTS 2 和 Breeze-TTS-2.cpp（Vulkan GPU / CPU）。语音合成、音色克隆、母带处理与成品归档在本机完成。选择在线 AI 分镜、质检或章节标定时，文稿由已配置的模型服务处理。[Breeze TTS 2](https://huggingface.co/BreezeBlue/Breeze-TTS-2) · [Breeze-TTS-2.cpp](https://github.com/HoppouAI/Breeze-TTS-2.cpp)

软件采用 **「极简核心基础版 + GitHub 按需插件」** 架构：基础版仅保留 5 个零重叠核心入口，高阶玩法（如 AI 自动分镜导演、英语听力工坊、声音参数实验室、中英文读音规范化）托管在本仓库 `plugins/` 目录，可在软件内一键校验下载、热加载与自动更新。

---

## 界面预览

![AI 导演 Agent 工作台：宽屏双栏、4 阶段流水线、多格式文档导入与紧凑可展开分镜](docs/screenshots/ai-director-workbench.png)

<details>
<summary>查看更多界面截图（快速配音 / 插件中心 / 章节正文批注）</summary>

![快速配音：5 入口精简侧栏 + 文字捏声 / 选音色表演 / 录音克隆三合一](docs/screenshots/voice-design.png)

![插件中心：GitHub 按需下载、SHA-256 校验与一键升级](docs/screenshots/plugins-center.png)

![多角色章节正文批注](docs/examples/blue-envelope/workbench.png)

</details>

🎧 **实机试听示例**：[《末班渡船的蓝信封》四角色完整配音 WAV](https://raw.githubusercontent.com/dkvkvk/breeze-tts-2-desktop/main/docs/examples/blue-envelope/blue-envelope.wav)（[示例说明](docs/examples/blue-envelope/README.md)） · [21 秒长文配音示例 WAV](https://raw.githubusercontent.com/dkvkvk/breeze-tts-2-desktop/main/docs/examples/quickstart.wav)（[脚本与字幕](docs/examples/README.md)）

---

## 核心功能（5 个精简入口）

| 导航分组 | 入口 | 核心能力 |
| --- | --- | --- |
| **配音创作** | **整篇配音** | 切换多角色章节与单音色长文。章节最多支持 1000 个配音片段，可划词换角色、设单句语气、复用剧组和批量排队。提供母带预设、WAV/MP3 背景音乐自动闪避，以及 WAV、MP3、SRT 和章节分轨 ZIP。 |
| **配音创作** | **快速配音** | 顶部一键切换 **`文字捏声`** / **`选音色表演`** / **`录音克隆`**：支持自然语言描述生成人声、`[叹气]` `[笑]` `(sigh)` `(laugh)` 拟声标签一键插入、`cfg_scale` / 随机种子 / 温度微调、流式边算边听，满意一键「存为音色」。 |
| **素材成品** | **音色库** | 集中管理已保存的参考音色：支持 MP3/M4A/FLAC/OGG/WAV 自动转 24 kHz WAV、批量导入、`.btv` 音色包导出导入、一键试听与彻底删除。 |
| **素材成品** | **成品库** | 本机归档音频和配套字幕。拖动波形精听，点击字幕跳到对应句，支持五档倍速、星标、标签、组合筛选、批量 ZIP 和资源管理器定位。 |
| **音频工具** | **变声转换** | 保留原录音的说话节奏与停顿，将说话人替换为音色库中的目标音色。 |

右上角「发音词典」可预览多音字、专有名词和缩写的读法。词条在合成时应用于朗读，编辑区和 SRT 采用原始文稿。支持常用模板和 JSON 导入导出。[使用手册](docs/guide.md)

侧栏底部可切换浅色纸感、深色工作室或跟随系统。按 `Ctrl+K` 可用中文、英文或拼音搜索页面、插件与常用操作。「帮助 → 诊断日志」可复制脱敏报告。推理服务异常退出时，可在恢复卡片上启动后端或切换至仅 CPU 模式。

> 💡 **交互式新手引导与自动更新**：首次启动可一键开启全界面「聚光灯 + 方向箭头」引导（按 `F1` 随时重开）；应用启动后会在后台静默检查软件新版本（支持 GitHub Releases / jsDelivr 多源防 403 回退）与已装插件新版本（右上角自动亮起更新提示角标）。

---

## GitHub 官方插件市场（按需热安装）

点击右上角「插件」即可按需安装或更新。AI 导演随安装包提供可选离线安装资源。插件配置和项目保存在 `plugin-data/`，覆盖安装时会保留。[插件文档](docs/plugins.md)

| 插件 ID | 名称 | 分类 | 功能简介 |
| --- | --- | --- | --- |
| `ai-director` | **AI 导演 3.0** | AI 自动化 | 支持拖拽导入文档、长文分块分镜、历史工程自动保存、质检修复预览与撤销。单镜可盲听三版 Take 并锁定选中版本，再导出母带 WAV、MP3、SRT 和分轨 ZIP。 |
| `english-listening-studio` | **英语听力工坊** | 英语学习 | 雅思/托福级英语听力制作，支持 `显示文本 \|\| 朗读文本` 双轨脚本与 JSON 导入、一键锁定英/美音考官参考音色防漂移、页内点句复读与遮罩盲听，导出 `WAV` + `SRT` + `timeline.json`。 |
| `voice-director-pro` | **声音实验室** | 核心增强 | 一句台词批量生成多组 `cfg_scale` / 随机种子 / 表演情绪变体并列盲测，内置中英文指令模板，满意一键存为音色。 |
| `text-normalizer` | **中英文读音规范化** | 文本预处理 | 本地规则清洗日期、年份、金额、百分比、房间号（如 `Room 304`）、英文缩写与 Markdown 杂符号，一键发往整篇配音，并开放本地 API。 |

---

## 快速上手

1. 下载 Windows 安装包 `VoiceTrackStudio-Setup-*.exe`，内含 Electron 和推理运行时。[GitHub Releases](https://github.com/dkvkvk/breeze-tts-2-desktop/releases)
2. **准备模型**：首次启动可直接一键下载默认 `Q4_K` 模型（2.54 GB，多源加速与断点续传），也可在右上角「模型」中切换更高精度的 `Q6_K / Q8_0`、选择已有 `.gguf` 文件，或切换 `自动 Vulkan GPU / 仅 CPU`。
3. **跟着箭头 30 秒上手**：点击顶部「开始箭头引导」或按 `F1`，跟着聚光灯箭头体验文字捏声、整篇配音、成品库与插件安装。

---

## 本机 API、MCP 与源码开发

- **本机 HTTP 与 MCP 接口**：支持外部工具与 AI Agent 调用本机推理与章节审阅能力，详见 [本机 Agent 接入文档](docs/agent-api.md) 与 [章节配音指南](docs/chapter-workflow.md)。
- **网络与代理**：主程序与插件的远端请求自动优先走 Electron `net.fetch`，无缝遵循 Windows 系统代理。
- **从源码运行与测试**：

```powershell
cd shell
npm install
npm run build:plugins    # 重新计算 plugins/registry.json 校验索引
npm run sync-ui          # 同步原生前端资源
npm test                 # 静态语法、打包、DOM、单元与集成测试
npm run selftest:offline # Electron 离线桌面自检
npm run dist             # 打包 Windows NSIS 安装包
```

模块职责、路由与数据流见 [架构文档](docs/architecture.md)。本地测试与构建流程见 [开发文档](docs/development.md)。

---

## 开源许可与声明

- 声轨工坊桌面版与官方插件源码采用 [Apache-2.0](LICENSE) 开源许可。
- 上游 **Breeze TTS 2 模型权重**（不包含在仓库与安装包内，首次启动按需下载）与内置示例音色遵循上游 **BreezeBlue Research and Non-Commercial License**（仅限研究与非商业用途）。使用前请查阅 [模型条款](https://huggingface.co/BreezeBlue/Breeze-TTS-2) 与 [第三方组件声明](THIRD_PARTY_NOTICES.txt)。

> 声轨工坊是独立开发的开源桌面应用，与 Breeze TTS 2 上游作者无隶属关系。
