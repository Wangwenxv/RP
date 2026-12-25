# App 模块地图（assets/js/app/）

项目入口见 [交接索引](./README.md)。按下表定位 App 模块，按 [脚本和共享状态约定](./ARCHITECTURE.md#3-app-模块模式__s-约定) 修改接线。模块编号对应文件名，实际初始化次序以 `assets/js/app.js` 的 `setup()` 为准。原拆分与更新摘要见 [交接归档](./handoff-history-2026-11.md)。

| # | 文件 | 职责 |
| --- | --- | --- |
| 01 | `01-state-app-shell.js` | 全局 UI 状态：弹窗可见性、生成/接收中标志、Toast、DOM 模板引用、移动端视口适配、导航开关、API 状态灯 |
| 02 | `02-state-settings.js` | 用户人设、`settings`、字体、API 提供商选择与归一化、模型模式/推理强度、聊天模型槽位（数据层，设置页在用）、聊天区模型下拉菜单（`chatModelMenuModels` / `selectChatModel`） |
| 03 | `03-state-chat.js` | 角色列表、`chatHistory`、渲染窗口、预设与文风过滤、会话轮次快照、正则/世界书/UI 模板列表 |
| 04 | `04-state-memory-tools.js` | 主动工具定义与归一化（含侵略性设置归一化）、各类设置弹窗开关（旧记忆状态已移除） |
| 05 | `05-state-editing-export.js` | 编辑器草稿（角色/预设/模板/正则/世界书/工具）、剧情分支视图状态、token 用量与存储统计接线、导出弹窗、内嵌页（生成器/广场/小说）、拖拽排序 |
| 06 | `06-persistence.js` | 聊天记录防抖保存与失败重试、`saveData` 总落盘、`loadData` 启动加载 |
| 07 | `07-image-gen-autosave.js` | 自动生图开关与任务、生成图重抽/补水合、生图正则同步、`debounce` 与自动保存 |
| 08 | `08-scoped-uitemplate.js` | `currentCharacter`、角色作用域资源合成（正则/UI 模板）、UI 模板运行时（状态重建、上下文注入、更新应用） |
| 09 | `09-chat-display-branch.js` | 收藏与角色过滤、聊天渲染窗口与滚动锚点、指定 RP 楼层回跳、剧情分支路线图与拖拽、模型标签过滤 |
| 10 | `10-methods-core.js` | `showToast`、确认框、正则管线 `processRegex`、Markdown 渲染与消息布局判断 |
| 11 | `11-methods-models.js` | 模型选择器、连接状态检查、停止生成与中断安全处理 |
| 12 | `12-methods-chat-send.js` | 聊天图片附件（选择、保存、描述、按需查看）、`sendMessage` 入口、滚到底部、清空对话 |
| 13 | `13-methods-message-ops.js` | 全屏、复制/编辑/删除/重新生成消息、UI 模板更新运行（`updateUiTemplatesFromChat`）、会话后台工作取消（`abortConversationBackgroundWork`） |
| 14 | `14-tools-runtime.js` | 主动工具定义装配与系统提示词、思考链包裹、下一回复提示注入 |
| 15 | `15-generate.js` | **主生成管线 `generateResponse`**（上下文组装 → 流式请求 → 工具调用循环 → 后处理），全应用最大单函数 |
| 17 | `17-retrieval-web-tools.js` | 关键词检索工具、Tavily 联网搜索/抓取、随机数工具、原生工具调用解析 |
| 18 | `18-tools-ui.js` | 工具调用 UI 组件生成、状态机、思考摘要折叠、时间线构建 |
| 20 | `20-character-crud.js` | 角色/UI 模板增删改、角色删除与批量删除、特殊规则（`enforceSpecialRules`） |
| 21 | `21-character-lifecycle.js` | 初始会话创建、角色切换（`selectCharacter`）、剧情分支持久化与切换、头像上传 |
| 22 | `22-character-io.js` | 世界书归一化/导入导出、角色卡/聊天记录/PNG 导出、预设增删改 |
| 23 | `23-lifecycle.js` | 启动 watcher、`onMounted` 初始化全流程、`onBeforeUnmount` 清理（无导出成员，纯副作用） |
| 24 | `24-late-helpers.js` | 流式正文截断 `processMainContent`、用户人设切换 |
| 25 | `25-wechat.js` | **微信子系统**：统一时间线、进出微信、上下文、空回、工具续写、回复播放、单条消息编辑/删除与作用域防护 |
| 26 | `26-recap.js` | RP/微信交错前情提要、覆盖边界、保留原文、预览日期与回跳 |
| 27 | `27-wechat-media.js` | 图片提示与按需目录、相册、实际图片与描述卡片、新图视觉输入、查看工具、图片任务 |
| 28 | `28-wechat-voice.js` | BreezeBlue 设置/目录、语音合成、单一播放器与作用域校验；批次复用 `27`，详见 [语音交接](./wechat-voice.md) |
| 29 | `29-wechat-documents.js` | 文本附件、scope 校验、list/search/read 工具、隔离读者续读、预览下载与资源回收；新增附件拖入/输入框适配，详见 [文档交接](./wechat-documents.md)、[grep 检索交接](./wechat-document-search.md) 与 [界面交接](./wechat-layout-and-drop.md) |
| 30 | `30-geography.js` | 单卡 RP 与微信的场景位置、地图预取和工具适配，给续写助手提供位置、开放限制和路线估算 |
| 31 | `31-map-library.js` | 地图库、内置地图副本、地图包导入导出 |
| 32 | `32-full-backup.js` | 整库备份导出、导入预览和恢复 |
| 33 | `33-conversation-clear.js` | RP/微信本段或全部清空、派生数据事务与晚到请求隔离 |
| 34 | `34-history-retrieval.js` | RP/微信原文搜索与按日读取、剧情日期归属、当前分支来源、临时预算与原生工具包装 |
| 35 | `35-world-session.js` | 多角色世界创建、存档、会话、状态、分支、RP 续演与剧情草稿 |
| 36 | `36-chat-map.js` | 聊天地图抽屉、角色位置与玩家位置入口 |
| 37 | `37-story-advisor.js` | 单卡 RP 续写助手（原剧情助手）：按角色与分支维护页面内会话，选取素材，把用户提纲润色续写为纯文本正文 |
| 38 | `38-character-memory-tools.js` | 角色手写日记（记忆文件）的 RP 按需检索工具适配：暴露/解析/执行 `tool_search_character_memory`、每轮去重（不限次数）、优先暴露并强调开场前旧事必须查记忆、按记忆文件范围（最早条目 至 `memoryTime` 记忆截止时间）生成检索提示，与微信共享 `character-memory.js` 中的工具定义 |

> 微信的当前协议和维护入口见 [实现交接](./wechat-and-RP.md)。`wechat-media.js` 是独立资源服务，不属于 app 模块；图片二进制不进入历史文本。

## 速查：我要改 X，去哪个文件？

- **发送/回复流程**：入口 `12` → 主管线 `15` → 后处理 `13`/`10`
- **上下文组装（角色卡/世界书/前情提要如何进 prompt）**：`15`（装配）+ `08`（UI 模板注入）+ `26`（前情提要）+ `data-services.js`（`RPHubContextUtils`）
- **聊天记录保存**：`06`（`scheduleChatHistorySave` / `saveChatHistoryNow`）
- **角色切换时发生了什么**：`21`（`selectCharacter`：停当前工作 → 保存旧角色 → 加载聊天/分支 → 应用角色作用域资源）
- **剧情分支**：状态 `05`、视图与拖拽 `09`、持久化与切换 `21`
- **上下文压缩（前情提要）**：`26`（时间线/分段/保留轮数/预览回跳）；旧逐轮记忆、向量召回与补录已整体移除
- **角色代控开关**：`ui-components.js`（角色编辑器「代控」页）+ `20`（新建/保存归一化）+ `built-in-content.js`（`normalizePlayerAgencyControls` / `adaptPresetForAgency` / 各提示词按开关分支）+ `15`（重建 COT、传入请求、传入本轮任务与微信工具）+ `14`（主动微信提醒）+ `30`（地理/位置提示）+ `25`（微信请求）
- **主动工具**：状态 `04`、定义装配 `14`、联网/关键词/随机数 `17`、UI 时间线 `18`、与主管线的衔接 `15`
- **角色记忆（手写日记）**：读取与匹配 `character-memory.js`（前七天自动窗口 + 明确回忆/日期直接召回，旧记忆改由工具按需检索；`memoryTime`（手写记忆截止时间）与 `toolRange` 决定检索手写记忆的范围（之后互动属剧情原文））；手写记忆检索支持同义词与线索命中、2024.09.05 线索已补全；RP 工具适配 `38`、微信调用 `25`、RP 预查/任务提醒 `15`/`built-in-content.js`；RP 主动工具与历史原文工具不设每轮调用次数上限。见 [角色日记与前七天记忆](./history-retrieval-and-debug.md#6-角色日记与前七天记忆)
- **自动生图**：`07`
- **RP 上传图片与回看**：`12`（附件与像素）+ `15`（视觉输入）+ `14/17/18`（查看工具）。见 [RP 上传图片](./rp-chat-images.md)。
- **UI 模板（面板/变量）**：运行时 `08`、更新执行 `13`、工具函数 `data-services.js`（`RPHubUiTemplateUtils`）
- **API 请求/密钥/提供商**：`02`（槽位切换）+ `core-utils.js`（主应用与小说共用的提供商和迁移）+ `api-utils.js`（请求实现）。见 [API 设置](./ARCHITECTURE.md#41-主-api-提供商)。
- **请求前 messages 调试 / 压缩后原文核实**：`api-utils/05`（日志）+ `debug-trace.js`（按轮次记录请求/返回与工具执行，`15/25/18` 接线）+ `history-retrieval.js/34`（搜索与执行）+ `15/18/25`（续写）；见 [调试与原文检索交接](./history-retrieval-and-debug.md) 与 [请求调试轨迹](./request-debug-trace.md)。CLI 复跑见 `tools/debug/rp-debug.mjs`。
- **微信子系统**：状态/时间线/生成 `25` + 协议 `wechat-protocol.js` + UI/样式 `index.html` 的 `.wx-root` / `wechat.css`；
  角色开关字段在 `20`-crud 归一化、编辑器开关在 `ui-components.js`；RP 侧衔接注入在 `15`（`appendWechatDigestToMessages`）。
- **微信消息编辑、复制和删除**：`25`（单条操作和多选）+ `26`（修正提要覆盖计数）+ `29`（删除文件资源）
  + `index.html` 的 `.wx-msg-menu` / `.wx-selection-bar` + `wechat.css`。[消息编辑交接](./wechat-message-editing.md) · [记录复制交接](./wechat-chat-copy.md)
- **微信文档阅读**：`29`（上传/工具/隔离读者）+ `wechat-documents.js`（分块/资源库/按字符定位）+ `25`（消息与工具续写）；说明见 [长文档交接](./wechat-documents.md)。
- **附件检索语法/排序**：`wechat-document-search.js`（`parseQuery`/`scan`，纯函数）+ `29` 的工具层格式化；改语法、上限或打分先看 [grep 检索交接](./wechat-document-search.md)。
- **微信工具等待状态**：`25`（`wechatActivity`/计时/请求次数/清理）+ `29`（读者批次与成功进度）+ `27`（识图次数）+ `index.html`/`wechat.css`（输入区状态卡）；附件找回与 RP 工具边界见 [状态交接](./wechat-tool-activity.md)。
- **移动端键盘/视口**：`01`
- **启动初始化顺序**：`23`（`onMounted`：`loadData` → 恢复上次角色 → `fetchModels` → 状态检查 → 视口监听 → 全局点击收起）

## bootstrap 全局常量（app.js 顶部，原 setup 前 29 行）

`cardUtils`、`fontFamilyOptions` 等 12 个 UI 选项、`ACTIVE_TOOL_*` 常量族、`getDefaultActiveToolDefinitions`。
它们是文件顶层 `const`，全体模块可直接裸引用。

## 地理试点（2026-11-06）

后续多调用与context/batch组合查询在`api-utils`、`30`、`15`、`25`接线，默认brief并提供本轮本地速查。当前预算与协议见[地理工具与费用](./geography-tools-cost.md)。

`30-geography.js`（`geography`）接入RP/微信共享地图与工具；`geography.js`负责别名、道路寻路与位置证据重放；`worlds/*.json`是共享资料源，`world-data.js`是生成的浏览器注册表。RP挂点`15/18`，微信挂点`25`，卡扩展往返`core-utils/22`。使用、地图替换及待校准限制见[地理交接](./geography-pilot.md)。

`world-story.js` 从世界分支事件推导剧情进度并编译导演草稿。空输入 RP 由 `world-orchestrator.js` 选择首个出场 NPC 和到期事件，交 `scene-narrator.js` 组织正文。见 [世界续演与剧情走向](./Multi-Agent-Engineering/09-world-time-and-records.md#世界续演与剧情走向)。

v2（同日）在引擎侧增加`compass`/`relation`/`reachability`，`briefState`改为`(state, world)`并输出`zone`/`point`/`relation`，`contextInfo`带`reach`；适配层据`world.landmarks`现算"从这里出发到各处"的分钟表。角色卡只管能力声明与"她对距离的反应"，不再存分钟数。详见[位置、距离表与卡片剥离](./geography-v2-positions.md)。

## RP 真实验证与来源（2026-11-08）

`15-generate.js` 在真实玩家输入前插短任务，并把玩家原文交给剧情时标解析。`26-recap.js` 的临时 `_storyArchiveKind` 经过 `data-services.js` 标准化及 `15` 内部映射保留，到 API 字段白名单时剔除。`tools/refactor/live-rp-eval.mjs` 提供隔离真实请求复跑，不落真实微信记录。详见 [真实验证交接](./rp-live-evaluation.md)。

## 新增功能的落点建议

1. 优先加入职责最近的模块。若需要新增 `NN-feature.js`，在 `index.html` 加载脚本，并按依赖关系在 `app.js` 的 `setup()` 调用模块。
2. 新状态：`const x = ref(...)` + `__s.x = x;`；新函数同理。
3. 模板要用？在 app.js 的 `return` 里补 `x: __s.x`。
4. 会被重新赋值的 `let`：直接写 `__s.x = init;`，不要本地镜像。
