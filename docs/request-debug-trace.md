# 请求调试轨迹与真实 API 复跑

日期：2026-12-25。目标：让 AI 不接浏览器、不截图，也能拿到某一轮 RP/微信实际发往 `/v1/chat/completions` 的全部请求与返回（思考、正文、工具调用、工具执行结果），并可用真实 API 和 Key 反复复跑、改输入验证。

## 1. 浏览器侧：采集与导出

- **开关**：聊天区模型菜单的「请求调试（Console/轨迹）」（`settings.debugModelRequests`，默认开启）。原有 Console 日志保留，同时把每一笔真实请求写入内存轨迹。
- **采集点**：
  - `api-utils.js` 的 `requestChatCompletionOnce`：每次实际 HTTP 发送（含自动重试的每一笔）记录请求体快照与完整返回；`tools`/`tool_choice`/`stream`/温度等按线上实际请求体保存，可直接用于复跑。
  - `15-generate.js` 的 `generateResponse`：主入口开一个 `rp` 轮次；工具续写的递归调用沿用同一轮，直到整轮工具循环结束。
  - `25-wechat.js` 的 `runWechatGeneration`：微信回合单独成轮。
  - `18-tools-ui.js`：每个工具执行记录调用 ID、名称、参数、结果、耗时、错误，供复跑工具续写时回放。
  - 轮次外的独立请求（前情提要压缩、识图、续写助手、世界模块等）按请求标签在 10 分钟内合并为独立轮，避免重试散成多轮。
- **记录内容**：每轮 `turnId/kind/label/status/时间`；每笔请求含 `requestLabel`、尝试次数、去掉查询参数的地址、`model`、完整 `request.body`（`messages` + `tools` + 参数）；返回含 `reasoning`、`content`、`toolCalls`（保留服务端 ID 与原始参数）、`finishReason`、`usage`、失败/中止错误；原始响应文本最长保留 20 万字符，工具结果最长 40 万字符。
- **缓冲上限**：内存保留最近 12 轮（ring buffer），不写入 IndexedDB；刷新页面会清空。图片 Base64 默认在导出时省略为 `data:<mime>;base64,<已省略 N 字符>`，勾选「含图片」才保留原数据。
- **导出入口**：聊天输入区快捷面板 → 上下文按钮（文档图标）→「真实上下文请求」弹窗顶部的绿色「调试轨迹」条：
  - 「导出本轮 JSON」：最近一轮；
  - 「导出最近 5 轮」；
  - 可选「含图片」。
  - 文件名 `rphub-debug-<角色名>-<YYYYMMDD-HHmmss>.json`，落在浏览器默认下载目录。
- **隐私**：不保存 API Key、Authorization、请求头；URL 去掉 query/userinfo。导出的 `messages` 与工具结果包含完整角色设定、世界书、剧情历史、玩家输入与模型输出，分享前按需裁剪。
- **导出结构**：`{ format: 'rp-hub-debug-trace', version: 1, exportedAt, includesImages, notes, summary: { turnCount, turns: [轮次概览] }, turns: [{ ...轮次概览, calls: [{ request: { body }, response }], tools: [...] }] }`。`summary` 适合一眼总览，完整请求/返回在 `turns[].calls[]`。

## 2. CLI：inspect 与 replay

工具：`tools/debug/rp-debug.mjs`（Node 18+，无新增依赖）。

```bash
# 概览：默认详看最后一轮，多轮先列目录
node tools/debug/rp-debug.mjs inspect 苏祈雪-20261225-083000.json

# 精看某一笔请求的完整 messages（或直接读调试包 JSON）
node tools/debug/rp-debug.mjs inspect 苏祈雪-20261225-083000.json --call 1 --messages

# 用真实 API 原样复跑，看模型是否再次出现同样问题
RP_DEBUG_API_KEY=sk-xxx node tools/debug/rp-debug.mjs replay 苏祈雪-20261225-083000.json --times 3

# 改最后一条用户消息、指定模型、连续试 4 次
RP_DEBUG_API_KEY=sk-xxx node tools/debug/rp-debug.mjs replay 苏祈雪-20261225-083000.json \
  --replace-last-user "我推开门，看见她站在走廊尽头" --model qwen3.7-plus --times 4

# 验证工具续写（用调试包里记录的工具结果回放）
RP_DEBUG_API_KEY=sk-xxx node tools/debug/rp-debug.mjs replay 苏祈雪-20261225-083000.json --tool-loop
```

PowerShell 用 `$env:RP_DEBUG_API_KEY="sk-xxx"` 后运行同一命令。

- **密钥**：`--api-key`、`--api-key-file <文件>` 或环境变量 `RP_DEBUG_API_KEY`（兼容 `RP_TEST_API_KEY`）；不写入报告。
- **地址**：默认用调试包里记录的地址；可 `--url` 精确覆盖，或 `--base-url` 拼 `/v1/chat/completions`。
- **复跑参数**：`--replace-last-user <文本|@文件>` 替换最后一条 user 消息（保留图片等非文本部分）；`--append-user` 追加；可覆盖 `--model` / `--temperature` / `--max-tokens` / `--reasoning-effort`。默认强制 `stream:false` 便于稳定对比，加 `--stream` 按 SSE 解析。
- **工具续写**：`--tool-loop`（`--max-tool-rounds`，默认 3）遇到业务工具调用时，从当前轮 `tools[]` 按 `toolCallId` → 名称+参数 → 名称匹配记录结果并续写；找不到则返回 unavailable。`output_reply` 会解析出正文展示。
- **输出**：终端打印每轮思考/正文/工具调用；同时写 `tmp/debug-replay/<callId>-<标签>-runN.json`（`format: 'rp-hub-debug-replay'`，含实际发送的请求体、每轮响应、工具结果来源、耗时、错误）。单次失败不中断后续次数，存在错误时退出码为 1。
- **复跑边界**：replay 复用录制时的完整请求体，不会重新跑浏览器的上下文组装。改的是提示词/模型参数/用户输入可直接验证；若改的是组装逻辑（世界书、提要、工具注入等），需回浏览器重新复现并导出新调试包。

## 3. 给 AI 的推荐流程

1. 用户确保「请求调试（Console/轨迹）」开启，在浏览器复现一次问题，从「真实上下文请求」弹窗导出 JSON，把文件路径交给 AI。
2. AI 先 `inspect <file>` 看轮次与每笔请求摘要，再按需 `--call N --messages` 或读 JSON 中 `turns[].calls[].request.body`、`response`、`tools`。
3. 定位问题后修改代码，用 `replay` 配真实 Key 反复尝试：换 `--replace-last-user` 输入、`--times` 看稳定性、`--tool-loop` 验证多轮工具；对照 `tmp/debug-replay/` 报告确认是否修好。

## 4. 验证

```bash
node --test tools/refactor/test-debug-trace.cjs tools/refactor/test-debug-trace-api.cjs tools/refactor/test-rp-debug-cli.cjs tools/refactor/test-model-request-debug.cjs
node tools/refactor/smoke.cjs
```

2026-12-25：上述 19 项 Node 测试通过（轨迹轮次/重试/独立请求分组、图片与密钥省略、流式思考/正文/工具调用入库、HTTP 失败、inspect/replay/tool-loop/缺密钥）。另用无头 Edge 验证 `index.html` 加载无报错、`ContextViewerModal` 调试条渲染、含图片切换与两条导出事件参数、导出内容不含密钥。真实模型 + 真实角色的一整轮端到端未自动跑（需用户 Key 与角色存档）。

## 5. 维护入口

| 文件 | 责任 |
| --- | --- |
| `assets/js/debug-trace.js` | 纯服务 `RPHubDebugTrace`：轮次/请求/工具记录、脱敏、摘要与导出组包 |
| `assets/js/api-utils.js` | 每笔 chat 请求开始/结束时写入轨迹；失败与重试独立成笔 |
| `assets/js/app/15-generate.js` | RP 轮次开始/结束，工具续写递归沿用同一轮 |
| `assets/js/app/25-wechat.js` | 微信回合开始/结束 |
| `assets/js/app/18-tools-ui.js` | 工具执行结果写入轨迹 |
| `assets/js/app/05-state-editing-export.js` | `debugTraceSummary` 响应式摘要与 `exportDebugTrace` 下载 |
| `assets/js/ui-components.js` / `index.html` / `assets/js/app.js` | 「真实上下文请求」弹窗调试条、脚本加载顺序与模板绑定 |
| `tools/debug/rp-debug.mjs` | `inspect` / `replay` 命令行工具 |
| `tools/refactor/test-debug-trace*.cjs`、`test-rp-debug-cli.cjs` | 轨迹服务、请求层集成与 CLI 回归 |
