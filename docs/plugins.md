# 插件系统与模块按需下载

声轨工坊采用「**核心基础版 + GitHub 按需插件**」的模块化架构：

- **安装包保持轻量**：基础版内置核心音色设计、音色克隆、音色库及可选的内置工作台模块。
- **内置模块可自由精简**：在右上角「插件」弹窗中，可以一键切换「精简基础版」（仅保留核心配音与音色管理）或按需开关「章节配音」「长文配音」「表演指挥」「变声转换」。
- **高阶玩法从 GitHub 按需下载**：扩展插件托管在本仓库的 `plugins/` 目录，由主程序通过 GitHub Raw / jsDelivr 双源拉取，逐文件校验 **SHA-256** 后原子安装到安装目录的 `plugins/` 下（覆盖升级安装包时自动保留已装插件）。

---

## 一、官方扩展插件一览

| 插件 ID | 名称 | 分类 | 功能说明 |
| --- | --- | --- | --- |
| `ai-director` | **AI 导演 3.0（自动分镜配音）** | AI 自动化 | 历史工程、可撤销的分镜质检、每镜最多三个 Take、背景音乐闪避，以及 WAV、MP3、SRT 和分轨 ZIP 导出。 |
| `voice-director-pro` | **声音实验室** | 核心增强 | 多参数 A/B 批量试音（对比多组引导强度 / 随机种子 / 表演情绪），并列盲测，一键「存为音色」，内置中英文表演指令模板库。 |
| `english-listening-studio` | **英语听力工坊** | 英语学习 | 雅思/托福级英语听力制作，支持 `显示文本 \|\| 朗读文本` 双轨脚本与 JSON 导入、一键生成并锁定英/美音考官参考音色防漂移、页面内点句复读与遮罩盲听，导出 WAV + SRT + 时间轴 JSON。 |
| `text-normalizer` | **中英文读音规范化** | 文本预处理 | 纯本地规则引擎，把日期、年份、金额、百分比、房间号（如 `Room 304`）、缩写与 Markdown 杂符号清洗为自然朗读文本，一键发送到「长文配音」或「章节配音」，并开放 `/plugins/text-normalizer/api/normalize`。 |

---

## 二、用户使用步骤

1. 点击应用右上角的 **「插件」** 按钮打开插件中心。
2. 在扩展插件列表中找到所需插件，点击「下载安装」。安装包自带 AI 导演的离线副本，插件中心会在本地副本和在线版本之间选择可用的较新版本。
3. 安装完成后，「扩展插件」会出现在左侧边栏，也可按 `Ctrl+K` 搜索插件名称。插件样式随工作台的浅色和深色主题切换。
4. 不再需要时，可随时点击 **「停用」**（保留文件，侧边栏隐藏并卸载后端路由）或 **「卸载」**。

### AI 导演 3.0

1. 打开「历史工程」可新建、切换或删除项目。编辑文稿、剧组绑定和镜头参数时自动保存。下次可恢复并继续补录，数据位于 `plugin-data/ai-director/projects/<projectId>/`。
2. 在分镜后点击「AI 质检修复」。本地规则检查 75 字以上的镜头、按原文检测遗漏、处理舞台提示和角色名。可启用已配置的模型辅助检查角色归属。确认变更摘要后再应用，需要时点击「撤销上次质检」恢复上一版分镜和录音选择。
3. 在镜头「精调」区重录后盲听 Take A/B/C，再锁定喜欢的版本。锁定的录音参与成片，并在后续重录时保留。解锁后使用最新录音。修改台词或角色后可继续盲听历史 Take，重新生成后再拼入当前成片。
4. 导出前可配置 −18/−16 LUFS 母带、背景音乐和自动闪避。带音乐片头的导出采用同一字幕偏移。在线模式使用已配置的服务，Windows 使用系统凭据加密保存密钥。[导出使用手册](guide.md#母带与背景音乐)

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

修改 `plugins/<id>/` 后保持 LF 换行并按需提升插件版本，再在 `shell/` 目录执行以下命令。

```powershell
npm run build:plugins
npm test
```

`build-plugins-registry.js` 会重新扫描所有插件目录、计算每个文件的字节数与 SHA-256，并更新 `plugins/registry.json`。推送到 `main` 分支后，客户端刷新插件目录即可直接下载安装。
