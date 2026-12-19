<p align="center"><img src="docs/icon.png" width="88" alt="声轨工坊图标"></p>
<h1 align="center">声轨工坊 · VoiceTrack Studio</h1>
<p align="center"><strong>轻量模块化 Windows 本地 AI 配音、有声书制作与自动化分镜工作台。</strong></p>
<p align="center">
  <a href="https://github.com/dkvkvk/breeze-tts-2-desktop/releases"><strong>下载安装包 · Windows x64（约 99 MiB）</strong></a>
  · <a href="docs/quickstart.md"><strong>新手教程</strong></a>
  · <a href="docs/plugins.md"><strong>插件中心与开发</strong></a>
  · <a href="docs/guide.md">使用手册</a>
  · <a href="docs/development.md">开发文档</a>
  · <a href="CHANGELOG.md">更新日志</a>
</p>

> **3.1.1 稳定性修复版正在本地验证，尚未发布。** 当前公开下载的是 [3.1.0](https://github.com/dkvkvk/breeze-tts-2-desktop/releases/tag/v3.1.0)。使用旧版时，请在成品库接近 500 条前备份音频与字幕，旧版满库后新增作品可能移除最早的成品，包括加星项。
>
> 3.1.1 会保留满库时的已有作品。新录音未能归档时，可在「成品库 → 待保存」下载文件或重试。若只缺字幕，重试只补 SRT。整篇配音可从工程导出。[取回作品](docs/guide.md#归档失败后如何取回作品) · [升级兼容性与验证范围](docs/verification-3.1.1.md)

**声轨工坊**是一款 Windows 本地开源配音软件，使用 Breeze TTS 2 和 Breeze-TTS-2.cpp（Vulkan GPU / CPU）。语音合成、音色克隆、母带处理与成品归档在本机完成。选择在线 AI 分镜、质检或章节标定时，文稿由已配置的模型服务处理。[Breeze TTS 2](https://huggingface.co/BreezeBlue/Breeze-TTS-2) · [Breeze-TTS-2.cpp](https://github.com/HoppouAI/Breeze-TTS-2.cpp)

软件采用 **「极简核心基础版 + GitHub 按需插件」** 架构：基础版仅保留 5 个零重叠核心入口，高阶玩法（AI 导演、场景混音台、视频对轨配音、英语听力工坊、声音实验室、中英文读音规范化）托管在本仓库 `plugins/` 目录，全部随安装包内置并支持在线一键更新。

---

## 界面预览

![AI 导演工作台：本地分镜、角色音色、批量编排与章节草稿](docs/screenshots/ai-director-workbench.png)

<details>
<summary>查看更多界面截图（变声、听力、声音实验室、混音、视频对轨、快速配音、成品库与插件中心）</summary>

![变声转换：同一播放进度下对比原声、变声双波形，按条归档](docs/screenshots/convert-studio.png)

![英语听力：角色独立锁音与句后跟读](docs/screenshots/listening-studio.png)

![听写评分：错题显示正确拼写，支持单独重听](docs/screenshots/listening-dictation.png)

![声音实验室：揭晓四张盲听卡的引导强度、温度和实测读数](docs/screenshots/voice-lab.png)

![快速配音：5 入口精简侧栏 + 文字捏声 / 选音色表演 / 录音克隆三合一](docs/screenshots/voice-design.png)

![成品库：拖动波形选区、同步字幕与配乐精修](docs/screenshots/outputs-studio.png)

![场景混音台：双人声像、环境声和音效贴片](docs/screenshots/soundscape-mixer.png)

![视频对轨配音：双语字幕与逐句时长检查](docs/screenshots/video-dubbing.png)

![插件中心：离线安装、在线更新与 SHA-256 校验](docs/screenshots/plugins-center.png)

![多角色章节正文批注](docs/examples/blue-envelope/workbench.png)

</details>

🎧 **实机试听示例**：[《末班渡船的蓝信封》四角色完整配音 WAV](https://raw.githubusercontent.com/dkvkvk/breeze-tts-2-desktop/main/docs/examples/blue-envelope/blue-envelope.wav)（[示例说明](docs/examples/blue-envelope/README.md)） · [21 秒长文配音示例 WAV](https://raw.githubusercontent.com/dkvkvk/breeze-tts-2-desktop/main/docs/examples/quickstart.wav)（[脚本与字幕](docs/examples/README.md)）

---

## 核心功能（5 个精简入口）

| 导航分组 | 入口 | 核心能力 |
| --- | --- | --- |
| **配音创作** | **整篇配音** | 切换多角色章节与单音色长文。章节最多支持 1000 个配音片段，可划词换角色、设置表演、复用剧组。整本 TXT、Markdown、DOCX、EPUB 可先拆章预览，再存草稿或入队；多章可统一响度打包，也可合并成单文件并附时间戳。 |
| **配音创作** | **快速配音** | 顶部一键切换 **`文字捏声`** / **`选音色表演`** / **`录音克隆`**：支持自然语言描述生成人声、`[叹气]` `[笑]` `(sigh)` `(laugh)` 拟声标签一键插入、`cfg_scale` / 随机种子 / 温度微调、流式边算边听，也可用麦克风直录并回听后克隆或存为音色。 |
| **素材成品** | **音色库** | 收藏置顶、标签、备注与搜索。可直接听已保存的原声，或自定短句后试听合成；同一音色和短句可复用本地缓存。支持直录、音频批量导入与 `.btv` 音色包。 |
| **素材成品** | **成品库** | 本机归档音频和配套字幕。拖选波形后试听并把裁剪另存为新成品；字幕可逐句校对。已有 WAV 可单独做母带或配乐并另存。支持星标、标签、组合筛选与批量 ZIP。 |
| **音频工具** | **变声转换** | 麦克风直录或一次导入最多 20 条录音，选韵律预设后逐条变声和归档。原录音与成品可在双波形播放器按进度 A/B 切换，支持母带另存与批量 ZIP。 |

导出和成品精修支持柔和去齿音、温暖近讲和清晰播讲，显示编码前 PCM 的实测响度与真峰值。「帮助 → 诊断日志」或 `Ctrl+K` 可迁移工作室配置：`.vtbak` 不含密钥、权重或录音，但可能含文稿和备注，请妥善保管。

右上角「发音词典」可预览多音字、专有名词和缩写的读法。词条在合成时应用于朗读，编辑区和 SRT 采用原始文稿。支持常用模板和 JSON 导入导出。[使用手册](docs/guide.md)

把文档、音频或 `.btv` 拖到窗口，选择用整篇配音、AI 导演、录音克隆或变声转换处理，也可送入音色库。左下角「当前任务」可查看后台进度、跳回工作页或停止任务。长配音任务在后台结束时可接收桌面通知。

侧栏底部可切换浅色纸感、深色工作室或跟随系统。按 `Ctrl+K` 可用中文、英文或拼音搜索页面、插件与常用操作。「帮助 → 诊断日志」可复制脱敏报告。推理服务异常退出时，可在恢复卡片上启动后端或切换至仅 CPU 模式。

> 💡 **交互式新手引导与自动更新**：首次启动可一键开启全界面「聚光灯 + 方向箭头」引导（按 `F1` 随时重开）；应用启动后会在后台静默检查软件新版本（支持 GitHub Releases / jsDelivr 多源防 403 回退）与已装插件新版本（右上角自动亮起更新提示角标）。

---

## GitHub 官方插件市场（按需热安装）

点击右上角「插件」即可按需安装或更新。六款官方插件均随安装包提供离线安装资源。插件配置和项目保存在 `plugin-data/`，覆盖安装时会保留。[插件文档](docs/plugins.md)

| 插件 ID | 名称 | 分类 | 功能简介 |
| --- | --- | --- | --- |
| `ai-director` | **AI 导演** | AI 自动化 | 本地分镜识别中文引语与说话提示，长对白分镜仍保留说话人。支持镜头排序、拆分、合并与批量修改，可与整篇配音互传草稿。历史工程、可撤销质检、三版 Take 和母带导出均保留。 |
| `english-listening-studio` | **英语听力工坊** | 英语学习 | 雅思/托福级英语听力制作，支持双轨脚本和 TXT/DOCX/SRT/JSON 导入。每位说话人可选或锁定独立音色；提供句后跟读留白和挖空听写评分，导出对齐的 WAV、SRT 和时间轴。 |
| `voice-director-pro` | **声音实验室** | 核心增强 | 同一句台词可比较 2×2 引导强度与温度、自选种子或表演情绪。盲听后揭晓参数，查看波形和响度，可保存音色、文字捏声预设，或发往快速配音。 |
| `text-normalizer` | **中英文读音规范化** | 文本预处理 | 本地规则清洗日期、年份、金额、百分比、房间号（如 `Room 304`）、英文缩写与 Markdown 杂符号，一键发往整篇配音，并开放本地 API。 |
| `soundscape-mixer` | **场景混音台** | 广播剧 | 导入人声分轨，调节左右位置、环境声与定点音效，归档 24 kHz 立体声 WAV 或 MP3 及配套字幕。 |
| `video-dubbing-studio` | **视频对轨配音** | 视频译配 | 在本机对照原片和双语字幕逐句试配，不变调微缩超时台词，导出独立音轨与 SRT。 |

---

## 快速上手

1. 下载 Windows 安装包 `VoiceTrackStudio-Setup-*.exe`，内含 Electron 和推理运行时。[GitHub Releases](https://github.com/dkvkvk/breeze-tts-2-desktop/releases)
2. **准备模型**：首次启动可直接一键下载默认 `Q4_K` 模型（2.54 GB，多源加速与断点续传），也可在右上角「模型」中切换更高精度的 `Q6_K / Q8_0`、选择已有 `.gguf` 文件，或切换 `自动 Vulkan GPU / 仅 CPU`。
3. **跟着箭头 30 秒上手**：点击顶部「开始箭头引导」或按 `F1`，跟着聚光灯箭头体验文字捏声、整篇配音、成品库与插件安装。

---

## 自动化、本机 API、MCP 与源码开发

- **热文件夹**：在「帮助 → 自动化」或 `Ctrl+K` 搜索「自动化热文件夹」。默认关闭。给输入和输出各选一个独立目录，先用一份测试稿确认音色与路径；运行时会把原稿移到 `processed/` 或 `failed/`。[操作与注意事项](docs/guide.md#自动化热文件夹)
- **命令行**：桌面端启动并启用 Agent 后，可用 Node 运行 `resources/agent/voicetrack-cli.cjs`，从脚本查状态、音色、词条和成品，或提交配音并下载音频与 SRT。[CLI 参数](docs/agent-api.md)

- **本机 HTTP 与 MCP 接口**：支持外部工具与 AI Agent 调用本机推理与章节审阅；MCP v2 可查启用的词条、预览读音、查询成品和指定母带导出格式，详见 [本机 Agent 接入文档](docs/agent-api.md) 与 [章节配音指南](docs/chapter-workflow.md)。
- **网络与代理**：主程序与插件的远端请求自动优先走 Electron `net.fetch`，无缝遵循 Windows 系统代理。
- **从源码运行与测试**：

```powershell
cd shell
npm install
npm run build:plugins    # 重新计算 plugins/registry.json 校验索引
npm run build:mcp        # 构建独立 stdio MCP 服务
npm run build:cli        # 构建回环 API 命令行客户端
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

## 3.1.0 工作台功能

固定种子合成可复用本地 PCM，随机种子和上传参考录音不缓存。模型管理可关闭或清空。整篇配音、AI 导演可一键接力分轨到场景混音台；成品库还能把录音送去变声。视频对轨支持点击时间轴、批量绑定角色与可撤销的 AI 缩句。按 **?** 查看快捷键，在「帮助」选择默认快捷导出目录。
