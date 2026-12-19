# 插件系统与模块按需下载

声轨工坊采用「**核心基础版 + GitHub 按需插件**」的模块化架构：

- **安装包保持轻量**：基础版内置整篇配音、快速配音、音色库、成品库与变声转换五个工作台。
- **内置模块可自由精简**：在右上角「插件」弹窗中，可以一键切换「精简基础版」（仅保留核心配音与音色管理）或选「开启全部内置模块」。精简后保留快速配音、音色库与成品库。
- **高阶玩法从 GitHub 按需下载**：扩展插件托管在本仓库的 `plugins/` 目录，由主程序通过 GitHub Raw / jsDelivr 双源拉取，逐文件校验 **SHA-256** 后原子安装到安装目录的 `plugins/` 下（覆盖升级安装包时自动保留已装插件）。

---

## 一、官方扩展插件一览

| 插件 ID | 名称 | 分类 | 功能说明 |
| --- | --- | --- | --- |
| `ai-director` | **AI 导演（自动分镜配音）** | AI 自动化 | 本地引语分镜、镜头编排、与整篇配音互传草稿、可撤销质检、每镜最多三个 Take，以及背景音乐闪避与多格式导出。 |
| `voice-director-pro` | **声音实验室** | 核心增强 | 2×2 引导强度与温度盲听矩阵、自选种子、实测时长和响度/真峰值；收藏为音色或预设，或把选中参数送到快速配音。 |
| `english-listening-studio` | **英语听力工坊** | 英语学习 | 双轨脚本与多格式导入，每位说话人可选或生成独立参考音色。支持跟读留白、挖空听写、错句重听与母带导出。 |
| `text-normalizer` | **中英文读音规范化** | 文本预处理 | 纯本地规则引擎，把日期、年份、金额、百分比、房间号（如 `Room 304`）、缩写与 Markdown 杂符号清洗为自然朗读文本，一键发送到「整篇配音」下的「单音色长文」或「多角色章节」，并开放 `/plugins/text-normalizer/api/normalize`。 |
| `soundscape-mixer` | **场景混音台** | 广播剧 | 导入人声分轨，调节左右位置、环境声与定点音效，归档 24 kHz 立体声 WAV 或 MP3 及配套字幕。 |
| `video-dubbing-studio` | **视频对轨配音** | 视频译配 | 在本机对照原片和双语字幕逐句试配，不变调微缩超时台词，导出独立音轨与 SRT。 |

---

## 二、用户使用步骤

1. 点击应用右上角的 **「插件」** 按钮打开插件中心。
2. 在扩展插件列表中找到所需插件，点击「下载安装」。安装包自带六款官方插件的离线副本，插件中心可离线安装；有网络时可刷新目录检查在线更新。
3. 安装完成后，「扩展插件」会出现在左侧边栏，也可按 `Ctrl+K` 搜索插件名称。插件样式随工作台的浅色和深色主题切换。
4. 不再需要时，可随时点击 **「停用」**（保留文件，侧边栏隐藏并卸载后端路由）或 **「卸载」**。

### AI 导演

1. 打开「历史工程」可新建、切换或删除项目。编辑文稿、剧组绑定和镜头参数时自动保存。下次可恢复并继续补录，数据位于 `plugin-data/ai-director/projects/<projectId>/`。
2. 点「本地分镜（免 Key）」即可处理中文全角引号、直角引号或英文双引号，剥离前后提示语里的说话动词。短引语内的多句保持同镜；长引语按句末标点拆分，角色归属不变。
3. 在单镜「精调」中上下移动、插入、按光标拆分或合并相邻同角色镜头。勾选多个镜头可一起改说话人或句间停顿。无需合成就能点「发送到整篇配音」新建章节草稿，保留角色与音色映射；章节侧使用统一的 500 ms 停顿，不会复刻每镜时距。从多角色章节也可「发送到 AI 导演」新建工程。
4. 在分镜后点击「AI 质检修复」。本地规则检查 75 字以上的镜头、按原文检测遗漏、处理舞台提示和角色名。可启用已配置的模型辅助检查角色归属。确认变更摘要后再应用，需要时点击「撤销上次质检」恢复上一版分镜和录音选择。
5. 在镜头「精调」区重录后盲听 Take A/B/C，再锁定喜欢的版本。锁定的录音参与成片，并在后续重录时保留。解锁后使用最新录音。修改台词或角色后可继续盲听历史 Take，重新生成后再拼入当前成片。
6. 导出前可配置 −18/−16 LUFS 母带、背景音乐和自动闪避。带音乐片头的导出采用同一字幕偏移。在线模式使用已配置的服务，Windows 使用系统凭据加密保存密钥。[导出使用手册](guide.md#母带与背景音乐)

---

### 英语听力工坊 v2.0.0

- 每行写 `Speaker: 句子`，也可用 `显示文本 || 朗读文本` 分开控制字幕和读音，或导入 TXT、DOCX、SRT、JSON。识别角色后，可在「分角色参考音色」为每人独立选用或生成并锁定英/美音考官参考。
- 「跟读留白」支持按该句时长 ×1.0 / ×1.5 或固定 2 秒。留白计入整段音频，不延长字幕显示时间，SRT 与 `timeline.json` 共享同一时间轴。可选择 −18/−16 LUFS 导出 WAV。
- 音频生成后可逐句循环或遮罩盲听；打开「挖空听写」，填写缺词与数字，点「评分」查看结果，再用「仅重听错句」巩固。

### 声音实验室 v2.0.0

- 默认保留 3 档引导强度。需要同时比较引导和温度时，选「2×2 参数矩阵盲听」，设定高低两档与固定种子。卡片位置随机，先比较 A/B/C/D，满意后再点「揭晓参数」。
- 同参数种子模式可填 2–4 个不同整数；留空会随机生成三组。每张试音卡提供波形、时长、LUFS 和 dBTP。
- 选定的版本可下载，或「存为音色」「存为文字捏声预设」「发往快速配音精修」。已有音色的试音发送到「选音色表演」，从描述开始的试音发送到「文字捏声」。预设保存描述与参数，不会替你备份 WAV。

### 场景混音台

1. 从成品库挑选作品，或导入按角色分轨的 ZIP、单独的 WAV / MP3 和配套 SRT。各轨从零点对齐，别剪掉角色第一次开口前的静音。ZIP 仅接受工作室生成的平铺、无压缩 STORE 分轨包，不支持第三方重新压缩的 ZIP。最多 32 轨、总长 20 分钟，解码后合计不超过 128 MiB。
2. 双人对谈可把人声分到左右各 35%，旁白居中。需强调某句时先降低环境声，不要只提高人声。细雨、壁炉、夜风与室内底噪由本机计算生成，不下载音效素材。
3. 点字幕句首或句尾设定时间，也可输入秒数，再添加门铃、敲门、闷雷或自己的短音效（≤ 15 秒）。戴耳机试听音量和位置，再决定是否套用母带或去齿音。
4. 导出后在成品库回听。后续还要选区裁剪，优先选 WAV；只需分享可选 MP3。字幕来自导入的 SRT，不是语音识别结果。

### 视频对轨配音

1. 选本地 MP4、WebM 或 MOV，再导入 SRT / VTT，或粘贴字幕。也可从全局拖放选择「用视频对轨配音打开」。只导入字幕也能试配。字幕文件限 1 MiB（UTF-8），项目最多 40 分钟 / 1000 句，单句录音最多 60 秒。视频不会上传；能否播放取决于 Chromium 支持的封装和编码。
2. 双语字幕上行为参考原文、下行为待配台词。点击句子时间定位画面，给角色选音色并写入表演提示，再全片合成或单句重录。合成时可暂停并继续。
3. 先看超时标记。开启不变调微缩后，轻度超时的录音可自动贴合；超过原窗口 130% 的句子应优先精简。只有下句前确有空隙时才考虑借位。未载入视频时最后一句不能借位；短于 150 ms 的片段不做 WSOLA。
4. 拖动原片进度，分别调节原声和新配音音量，核对双语字幕。在剪辑软件里静音原轨，把导出的 WAV / MP3 放在时间线零点，另导入单语或双语 SRT。这里不重新封装或转码视频。

---

## 三、开发自定义插件（Plugin SDK）

每个插件是 `plugins/<id>/` 下的独立目录，结构如下：

```text
plugins/my-plugin/
├── plugin.json   # 必填：清单与入口声明
├── panel.html    # 可选：注入到新标签页的 HTML 片段
├── panel.css     # 可选：标签页样式
├── panel.js      # 可选：前端交互脚本（通过 VoiceTrackPlugins.register 注册）
└── server.js     # 可选：本地 Node 后端处理器，挂载在 /plugins/<id>/api/*
```

### 1. `plugin.json` 清单格式

```json
{
  "id": "my-plugin",
  "name": "示例插件",
  "version": "1.0.0",
  "category": "扩展插件",
  "author": "Your Name",
  "tabTitle": "示例标签",
  "tabDesc": "显示在页面顶部的简短副标题",
  "description": "显示在插件中心卡片中的功能介绍",
  "entry": {
    "html": "panel.html",
    "js": "panel.js",
    "css": "panel.css",
    "server": "server.js"
  }
}
```

### 2. 前端注册（`panel.js`）

```js
'use strict';
VoiceTrackPlugins.register('my-plugin', function (root, api) {
  // root: 当前插件的 <section> 容器
  // api 提供的宿主能力：
  // - api.apiBase          -> '/plugins/my-plugin/api'
  // - api.speechUrl        -> '/api/speech'
  // - api.toast(msg)       -> 底部提示
  // - api.switchTab(key)   -> 切换标签页
  // - api.getVoices()      -> 当前已保存音色数组
  // - api.loadVoices()     -> 刷新音色库
  // - api.buildSpeechForm(text, inst, voiceId, refAudio, refText, opts)
  // - api.downloadBlob(blob, filename)
  // - api.longform         -> BreezeLongform（readPcm / processTimeline / wav / srt / splitScript）
  // - api.audio            -> BreezeAudio
  // - api.master           -> 可选的母带与背景音乐导出控件
  // - api.core             -> 请求、事件、DOM、对话框和 Blob URL 注册表
  // - api.measureAudio(wavBlob, signal)             -> 本机实测的 LUFS / dBTP
  // - api.saveDesignPreset({ name, instruction, cfgScale, temperature, seed })
  // - api.openQuickDesign({ text, instruction, voiceId, cfgScale, temperature, seed })
  // - api.sendToLongform(text)
  // - api.sendToChapter(text, title)
});
```

渲染时用 `api.core.el()` 或 `textContent` 放置用户输入。用 `api.core.bus.on('page:changed', listener)` 监听导航，并在返回的 `dispose()` 中取消订阅、中止请求、清理播放资源。可返回 `flush()` 保存待写入的工程数据。

插件前端可从入口按需加载同目录脚本。AI 导演用 `assets/` 分离配置、分镜、项目、合成、质检和导出，后端由 `llm.js` 处理模型调用。[架构文档](architecture.md)

### 3. 可选本地后端（`server.js`）

所有 `/plugins/<id>/api/*` 请求都会先经过本机回环校验与桌面令牌校验，然后路由到导出的工厂函数：

```js
'use strict';
module.exports = function createHandler(ctx) {
  // ctx: { inferUrl(), dataRoot, pluginDataDir, backend, json, readBody, secureStorage }
  return {
    async handle(req, res, url, routePath) {
      if (routePath === '/ping' && req.method === 'GET') {
        return ctx.json(res, { ok: true, pong: true });
      }
      return false; // 返回 false 时宿主自动返回 404
    },
    dispose() {
      // 插件停用或卸载时调用，用于清理定时器或句柄
    }
  };
};
```

### 4. 发布到 GitHub 插件目录

修改 `plugins/<id>/` 后保持 LF 换行并提升插件版本，再在 `shell/` 目录执行以下命令。

```powershell
npm run build:plugins
npm test
```

`build-plugins-registry.js` 会重新扫描所有插件目录、计算每个文件的字节数与 SHA-256，并更新 `plugins/registry.json`。推送到 `main` 分支后，客户端刷新插件目录即可直接下载安装。

## 3.1.1 插件归档兼容性

主程序升级会保留已装插件。请在插件中心核对插件自身的版本，旧副本可能没有下表中的修复。以下版本随 3.1.1 候选源码提供，主程序和插件分别编号。

| 插件 | 版本 | 保存失败后 |
| --- | --- | --- |
| AI 导演 | 3.2.6 | 保留导出文件，区分音频和字幕的归档结果 |
| 英语听力工坊 | 2.0.1 | 到待保存区下载或重试，音频已保存时只补字幕 |
| 场景混音台 | 1.1.3 | 保留混音、时长及已有字幕，可直接下载或重试 |
| 视频对轨配音 | 1.1.2 | 保留导出录音和字幕，可单独补字幕 |
| 声音实验室 | 2.0.0 | 直接从试音卡下载 WAV |
| 读音规范化 | 1.0.3 | 只处理文本 |

## 3.1.0 工作台功能

api.core.handoff.receive(page, callback) 在插件挂载时注册，卸载时调用返回的注销函数。send(page, files) 直接传递内存 File（最多 33 个、合计 160 MiB），不落地、不排队，接收端仍执行原有校验。同一目标不并发交付。成品库目标只收存档 ID。
api.core.subtitleMenu(source, name, actions) 通过本机 /local/subtitles 导出 ASS / WebVTT / LRC / Audacity Labels / CMX。插件应检测宿主能力。视频缩句使用宿主受保护的 /local/video-shorten，不会把密钥交给插件。
