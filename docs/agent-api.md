# 本机 Agent 接入

声轨工坊可以在已加载模型的 Windows 应用中接收长文和多角色配音任务。桌面「整篇配音 → 多角色章节」、HTTP 和 MCP 共用同一个后台队列。在桌面项目历史中可打开 Agent 提交的章节，编辑台词、继续合成和导出。任务数据与已生成片段保存在安装数据目录的 `chapter-jobs/` 中。

## 启用

退出正在运行的声轨工坊。在 PowerShell 7 中生成一个仅用于本机接入的令牌，再启动应用。

```powershell
$env:VOICETRACK_AGENT_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24))
& 'D:\BreezeTTS2\VoiceTrackStudio.exe'
```

令牌由当前应用进程和获授权的本机客户端使用。Agent 接口默认关闭，桌面保存与生成章节无需配置令牌。服务只监听本机回环地址，客户端使用 `Authorization: Bearer …`。实际端口可在声轨工坊右上方的「API」面板查看。

## 命令行（无界面客户端）

CLI 用 Node.js 22+ 连接**已启动的桌面服务**，不另外加载模型。安装包中的文件是 `resources\agent\voicetrack-cli.cjs`；在源码的 `shell` 目录可用 `npm run build:cli` 构建。沿用上一步应用启动时的 `VOICETRACK_AGENT_TOKEN`；不要把令牌放进参数、文稿或版本库。若应用换了端口，按「API」面板设置 `VOICETRACK_API_BASE`，只接受 HTTP 的 `127.0.0.1` 或 `localhost`，不跟随重定向。

```powershell
# 在 shell 源码目录中，或把 $cli 指向安装包内的客户端
$cli = '.\agent\voicetrack-cli.cjs'
$env:VOICETRACK_API_BASE = 'http://127.0.0.1:18080'
node $cli status
node $cli voices
node $cli lexicon
node $cli lexicon --preview '行长来了。'
node $cli synth --in '.\原文.txt' --out '.\成片.wav' --title '开场' --preset audiobook --srt '.\成片.srt' --json
node $cli outputs --search '开场' --limit 10
```

- `voices` 通过 `GET /api/v1/voices?names=1` 提供已保存音色的 ID 和显示名。省略查询参数时接口仍只返回 ID。用 `--voice <ID>` 选择音色，不指定则沿用引擎默认值。
- `lexicon` 只列出启用的词条。`--preview` 返回原文与实际发音文本；字幕始终用原文。
- `synth` 读取 UTF-8 文本（最多 10 万字），创建任务、轮询并下载文件。默认 `--format wav --preset raw`。还可选 `mp3` 或 `stems`（指定 .zip 文件；单音色文本只产生一条人声轨），预设另有 `audiobook` 和 `podcast`。需要字幕再加 `--srt`。输出目录须已存在，音频、字幕不覆盖已有文件。客户端退出不会自动取消后台任务。
- `outputs` 的 `--limit` 范围为 1–100。所有命令可加 `--json`：成功向标准输出写入一项 JSON，失败向标准错误写入 JSON 并以非零状态退出。

## 自动化热文件夹

在「帮助 → 自动化热文件夹」或 Ctrl+K 打开。此功能默认关闭，只在桌面应用运行期间工作，不能用 Agent 令牌开启。请选择两个独立的本机专用目录，不能相同、嵌套，不能使用链接、盘符根目录或系统、应用目录。规则保存在本机 `watch-config.json`，不会随跨机备份迁移。

开启会处理输入目录第一层**已有与新放入**的 TXT、MD、DOCX 和 EPUB。每份不超过 10 MiB，正文最多 10 万字，沿用章节合成时长限制。应用间隔至少 600 毫秒检查大小和修改时间，串行处理；建议在别处写完再移入。引擎忙碌时原稿留在原位。应用剧组表、默认音色和发音词典后，输出 WAV 或 MP3 与 SRT，并归档到成品库。同名文件自动加序号。

原稿成功后移入输入目录的 `processed`，失败后移入 `failed` 并附脱敏的 `.error.txt`。修正失败原因后，把原稿移回输入目录即可重试。停止监控会中断当前任务，未完成的原稿留在原地。若原稿无法安全移动，监控会暂停；重新开启前先核对已有成品。

## HTTP

| 方法与路径 | 用途 |
| --- | --- |
| GET `/api/v1/health` | 查看模型是否加载 |
| GET `/api/v1/voices` | 取得已保存的参考音色 ID |
| GET `/api/v1/lexicon` | 返回已启用的发音词条数组 |
| POST `/api/v1/lexicon/preview` | 提交 `{"text":"行长来了。"}`，返回 `original` 原稿和 `spoken` 朗读稿，1–65536 字 |
| GET `/api/v1/outputs` | 在本机成品库中按关键词、来源和收藏状态组合筛选 |
| GET / HEAD `/api/v1/outputs/{id}/audio` 或 `/srt` | 带令牌下载成品或字幕，音频支持 Range |
| POST `/api/v1/jobs` | 提交配音任务并取得任务 ID |
| GET `/api/v1/jobs/{id}` | 查询进度和错误 |
| POST `/api/v1/jobs/{id}/cancel` | 停止任务并保留已完成片段 |
| POST `/api/v1/jobs/{id}/resume` | 使用原模型继续未完成的任务 |
| GET `/api/v1/jobs/{id}/artifacts` | 获取成品列表和下载路径 |

从 3.2.0 起，`GET /api/v1/outputs` 的 `keyword` 也可按角色、生成时的音色名或编号检索。成品保留原有 `voice` 摘要，可选的 `voiceRefs` 数组逐项提供 `role`、`voiceId` 和 `displayName`。单音色长文的角色字段为空，模型默认音色的编号为空。旧数据可能没有该数组，请勿根据显示名反推编号。

提交单音色长文时可发送 `{"text":"这里是旁白。","pauseMs":500}`。多角色章节可按以下格式提交。先从音色列表读取实际 ID，再替换例子中的 `linxia-saved-voice`。

```json
{
  "title": "第三章 走廊",
  "pauseMs": 500,
  "includeSpeakers": true,
  "roles": [
    {"id":"narrator","name":"旁白","voiceId":"","instruction":""},
    {"id":"linxia","name":"林夏","voiceId":"linxia-saved-voice","instruction":""}
  ],
  "segments": [
    {"speakerId":"narrator","text":"走廊里安静下来。"},
    {"speakerId":"linxia","text":"你终于来了。"}
  ]
}
```

创建任务时可使用 `Idempotency-Key`。同一标识重试相同内容会返回原任务 ID。任务完成后用同一个令牌访问返回的 WAV 和 SRT 路径。

在启动应用的 PowerShell 会话中可试跑以下单音色任务。任务状态为 `complete` 后再下载，两次请求均使用同一个令牌。

```powershell
$base = 'http://127.0.0.1:18080/api/v1'
$headers = @{ Authorization = "Bearer $env:VOICETRACK_AGENT_TOKEN" }
$job = Invoke-RestMethod "$base/jobs" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body '{"title":"接入测试","text":"列车即将到站。","pauseMs":500}'
do {
  Start-Sleep -Milliseconds 750
  $progress = Invoke-RestMethod "$base/jobs/$($job.id)" -Headers $headers
} while ($progress.state -in @('queued', 'running'))
if ($progress.state -ne 'complete') { throw "任务状态为 $($progress.state)。$($progress.error)" }
Invoke-WebRequest "$base/jobs/$($job.id)/artifacts/chapter.wav" -Headers $headers -OutFile 'chapter.wav'
```

### 查询成品和导出母带

查询成品时，`keyword` 最多 100 字，`source` 最多 64 字并需完全匹配；`favorite` 取 `true` 或 `false`。分页用 `limit`（1–100，默认 50）与 `offset`（0–10000，默认 0）。结果包括 `total` 和 `items`，每条有 `audioUrl` 和可空的 `srtUrl`。链接只在本机有效，下载仍需同一个 Bearer 令牌，不把令牌写入 URL。凭据持有者能读取本机所有归档成品与启用的词条，请只授权可信客户端。

创建任务和获取 `/jobs/{id}/artifacts` 时均可指定：

- `format`：`wav`（默认）、`mp3` 或 `stems`。分轨 ZIP 含 `00-master.wav`、各角色的等长原始分轨和 `chapter.srt`。
- `masterPreset`：`raw`（默认）、`audiobook`（目标 −18 LUFS）或 `podcast`（目标 −16 LUFS）。

任务完成后请求清单，下载返回的路径时才渲染所选格式。查询参数可覆盖任务默认值，不修改原始 WAV 或历史记录。同一幂等标识不能混用不同导出配置。请求体限制 1 MiB；额外参数、重复查询字段和非法枚举会被拒绝。已有母带任务占用时，下载会返回 409，请稍后重试。

```powershell
$chapter = Invoke-RestMethod "$base/jobs" -Method Post -Headers $headers -ContentType 'application/json; charset=utf-8' -Body '{"text":"晚安，明天见。","format":"mp3","masterPreset":"podcast"}'
# 待状态为 complete 后
$assets = Invoke-RestMethod "$base/jobs/$($chapter.id)/artifacts?format=stems&masterPreset=audiobook" -Headers $headers
Invoke-WebRequest ([uri]::new([uri]$base, $assets[0].path)) -Headers $headers -OutFile 'chapter-stems.zip'
```

## MCP 2.0

旧工具名和默认行为不变。以下是逐个发送的工具名与参数示例（把最后一行的 id 换为创建任务返回的 UUID）：

```json
[
  {"name":"breeze_list_lexicon","arguments":{}},
  {"name":"breeze_preview_lexicon","arguments":{"text":"行长介绍了 API。"}},
  {"name":"breeze_list_outputs","arguments":{"keyword":"书店","source":"AI 导演","favorite":true,"limit":10}},
  {"name":"breeze_create_job","arguments":{"text":"这是第一章。","format":"mp3","masterPreset":"audiobook"}},
  {"name":"breeze_get_artifacts","arguments":{"id":"00000000-0000-4000-8000-000000000001","format":"stems","masterPreset":"podcast"}}
]
```

使用支持 stdio 的客户端启动 Node.js 22 或更高版本。安装版适配器位于 `resources\agent\voicetrack-mcp.cjs`。源码调试时可在 `shell` 目录运行 `npm run build:mcp` 生成相同的单文件适配器。

在客户端传入环境变量 `VOICETRACK_AGENT_TOKEN` 和 `VOICETRACK_API_BASE`。后者默认取 `http://127.0.0.1:18080/`。请在可信的客户端配置中设置令牌。

工具提供 `breeze_get_status`、`breeze_list_voices`、`breeze_create_job`、`breeze_get_job`、`breeze_cancel_job`、`breeze_resume_job` 和 `breeze_get_artifacts`。先查询音色，再提交原文或已核对的角色与台词列表。完成后用本机链接下载产物。

采用 `mcpServers` 配置的客户端可按下面的结构填写，替换安装路径、令牌和实际端口。

```json
{
  "mcpServers": {
    "voicetrack-studio": {
      "command": "node",
      "args": ["D:\\BreezeTTS2\\resources\\agent\\voicetrack-mcp.cjs"],
      "env": {
        "VOICETRACK_AGENT_TOKEN": "填入启动桌面应用时使用的令牌",
        "VOICETRACK_API_BASE": "http://127.0.0.1:18080/"
      }
    }
  }
}
```

## 单章标定

桌面用户在「AI 标定」点击「复制 Agent 任务」，获得限这一章、有效 30 分钟的令牌。Agent 建议会暂存到桌面预览，用户确认后生效。用户可随时结束授权。

| HTTP | MCP | 用途 |
| --- | --- | --- |
| `GET /api/v1/chapter-review` | `breeze_read_chapter_review` | 读取章节片段、已有角色和可用音色。 |
| `POST /api/v1/chapter-review` | `breeze_submit_chapter_review` | 提交待确认对白的说话人和角色音色建议。 |

HTTP 使用 `Authorization: Bearer <单章令牌>`。MCP 将单章令牌作为工具的 `token` 参数，可省略合成任务所用的全局环境变量。使用与桌面一致的本机端口。提交格式如下，`index` 使用读取结果里的数字索引。已有角色只填 `id` 和拟使用的 `voiceId`，新角色需附 `name` 且 ID 以 `ai-` 开头。

```json
{
  "roles": [{"id": "ai-1", "name": "林夏", "voiceId": "voicetrack-young-woman"}],
  "marks": [{"index": 3, "speakerId": "ai-1", "instruction": "压低声音，带着焦急"}]
}
```

其中 `instruction` 为可选字段（最多 200 字），用于补充该句对白的情绪与语气；提交合成任务时 `segments` 条目也支持同样的可选 `instruction` 字段。

## 排查

| 情况 | 处理 |
| --- | --- |
| 连不上应用 | 确认桌面应用仍在运行，并查看「API」面板的实际端口。 |
| `agent_disabled` 或 `invalid_token` | 用同一个令牌启动应用所在进程和 Agent 客户端。已经打开的应用需要完全退出再启动。 |
| `engine_unavailable` | 等桌面应用加载本地模型后重试。 |
| `model_changed` | 在桌面切回项目原来使用的模型，再继续未完成任务。 |
| 成品列表为空 | 查询任务状态。`failed` 时查看 `error` 字段。`complete` 后可获取 WAV 和 SRT。 |
