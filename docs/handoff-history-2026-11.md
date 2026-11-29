# 2026 年 11 月交接摘要归档

这里保留原先散在架构、模块地图和微信交接开头的更新摘要，以及旧版微信架构说明。日期、配置与测试结果对应当时的工作树。当前入口见 [交接索引](./README.md)。

## 原架构更新摘要

> 2026-11-29 单卡 RP 跟随微信的视觉上下文策略。新图随玩家输入直接进入主模型，短描述存档，历史像素在本轮通过原生工具取回。见 [RP 上传图片交接](./rp-chat-images.md)。

> 2026-11-23 原单卡微信增加按需角色参考图工具与同模型请求优化，支持路径/URL参考，历史图片仍只保留描述；验证与维护入口见 [参考图核对与请求优化交接](./wechat-reference-routing.md)。

> 2026-11-23 原单卡微信新增完整聊天记录复制，入口在 `25` / `app.js` / 微信顶栏，沿用现有 Vue/CSS 和剧情钟；不修改存储协议。详见 [微信聊天记录复制交接](./wechat-chat-copy.md)。

> 2026-11-11 多角色世界已落地独立 `world_session` 路径：`world-model/store/projections` 保存版本化身份、事件和观察；`actor-context/runtime` 编译隔离资料并共用 API；`world-orchestrator/scene-narrator` 执行群聊顺序回复、有限告知及 RP 叙述。`35-world-session.js` 和 `world-components.js` 提供导航世界入口。旧单卡模式保留；当前多人通信以文本为范围。实际状态与测试见 [实施交接](./Multi-Agent-Engineering/06-implementation-status.md)。

> 世界服务加载在 `data-services.js` 后，组件加载在 `app.js` 前；setup 在 `historyRetrieval` 后调用 `worldSession`。新模式不调用旧微信镜像、旧总提要或未适配工具，`chatHistory` 不充当世界权威历史。主库新增 `world_session_v1:<sessionId>` 逻辑键；单键／多键同步事务入口在同一 IDB 事务比较 revision 和幂等记录。世界回档覆盖全部人物，更卡生成新存档副本，原卡／分支保留。世界包和整库备份校验事件来源及卡／地图哈希。

> 2026-11-11 修复此前交接提及但工作树缺失的全分支 JSONL v2 导出：补 `branch-chat-utils.js` 与 `22` 接线、多键原子写入、微信图片缓存重载。v1 兼容；详情仍见 [分支聊天导出交接](./full-backup.md#单角色全部分支聊天-jsonl)。

> 2026-11-09 单角色全部分支聊天修复：JSONL v2 包含 RP、微信时间线及被引用附件；原 v1 兼容，导入原子写入并刷新当前作用域缓存。见 [分支聊天导出交接](./full-backup.md#单角色全部分支聊天-jsonl)。

> 2026-11-08 地点用途检索：全部内置场景补keywords，原图快递聚集区及生活服务独立建点；RP/微信请求前本地召回，tool_geo search返回候选简介与匹配原因。地图编辑、包往返和内置新版副本接线见 [地点检索交接](./geography-place-search.md)。

> 2026-11-08 NPC镜头选择：配对Qwen返回暴露玩家生活流程代写与RP台词冒充微信。本体/COT/准备对话区分玩家线更新、直接互动和明确代写；分线默认转NPC，personality/世界书保留。见 [NPC镜头交接](./rp-scene-routing.md)。

> 2026-11-08 请求规则去重：文风不再重复进入最新user；本体/工具规则集中system，输出开关改为短协议；角色背景独立且全文保留，相同system预设仅发送副本去重。见 [请求去重交接](./request-prompt-dedup.md)。

> 2026-11-08 实际请求审计：前情提要与混合原文不再默认冠玩家 name，程序资料保持独立来源；提示词解析双方姓名占位符。体积证据、修复和精简建议见 [messages 审计交接](./request-context-audit.md)。

> 2026-11-08 微信发送者归属：system、实际工具 schema 与最终玩家提醒使用具名「本体角色 → 玩家」方向，区分玩家草稿/玩家已发/指定角色发送；卡片资料注明来源，工具回执由程序标注双方身份。见 [发送归属交接](./wechat-sender-ownership.md)。

> 2026-11-08 请求调试与原文检索：每次聊天模型发送前可输出实际 messages；RP/微信按需关键词搜索并读取压缩前原文。增强记忆排除提要覆盖旧轮次，两个渠道先等待本作用域提要加载。见 [调试与原文检索交接](./history-retrieval-and-debug.md)。

> 2026-11-08 离线图片分享：RP 主动工具新增 `image`，微信图片新增 `describe` 模式；准确素材展示真实图片，复杂或缺图画面用描述卡片。消息历史、RP 回灌与提要保留画面及配文/像素边界，仍每轮一次主动交接。见 [离线图片与描述交接](./wechat-described-images.md)。

> 2026-11-08 统一清空：RP/微信垃圾桶共用「清空本段」与「清空全部 RP + 微信」，同步重置正文、镜像、记忆、提要和待发送任务，增加事务写入与晚到请求防护。沿用原 UI。见 [清空功能交接](./conversation-clear.md)。

> 2026-11-07 主动微信增加程序交接：`25` 同轮只接收一次纯文本角色消息，`18` 成功后结束自动工具续写，`15` 保留已完成回合的总结调度；四调用与下一轮回复场景通过。见 [微信玩家交接](./wechat-player-handoff.md)。

> 2026-11-07 世界自主叙事：RP 允许分开后的 NPC 完整独立活动、有限叙述者视角与自然主动联系；玩家选择仍留给玩家。微信回灌区分玩家原输入与多场景旁白，三类压缩保留人物知情来源。见 [世界自主叙事交接](./rp-world-narrative.md)。

> 2026-11-07 陈璃代发样例进一步修正：移除DeepSeek最低700字、每轮实际进展要求和普通历史最近两轮旧分析回灌；RP最终玩家消息增加具名提醒，明确玩家微信/打字发送/已读不可补造。苏祈雪卡的双人示例增加条件边界，移除每几轮强制甜度指标。见 [玩家决定权交接](./player-agency.md)。

> 2026-11-07 玩家决定权：RP/微信/工具续写统一追加本体防代写约束；COT 不再把潜台词推断当作玩家决定，逐轮总结、二次压缩和提要增加来源核对，UI与地理建议同样保留玩家选择。见 [玩家决定权交接](./player-agency.md)。

> 2026-11-07 完整备份：设置新增导出/导入全部内容，所有角色/分支、RP/微信、附件原件、记忆、地图、小说与工坊草稿进入 `.rphub`；导入校验、预览、回退包和主库事务恢复由 32 模块负责。工坊改用共用存储并只读迁移旧库。见 [完整备份交接](./full-backup.md)。

> 2026-11-07 记忆故障降级：基础总结与可选向量索引解耦，向量失败不再阻断二次压缩或总结重试；原设置页新增错误详情、60 秒冷却与重试入口，召回查询等待限 15 秒。报错边界与验证见 [记忆总结与向量召回交接](./memory-recall-fallback.md)。

> 2026-11-06 微信剧情时间：玩家可选下次发送日期或相对间隔，连发默认同一时刻；模型可用 sendAt / delayMinutes 推进回复时间。合并上下文只在首条和时间变化处标记，RP 回灌与前情提要同步保留。见 [微信剧情时间交接](./wechat-story-time.md)。

> 2026-11-06轻量生活需求预取：无地名的日用品/跑步消息可本地准备候选与往返成本；又康独立建点，假草为日常跑步默认候选，真草用途按用户确认修正。自动预取带当前角色短地点记忆，地图包保留everyday/services/usage。见[校园生活需求交接](./geography-everyday.md)。

> 2026-11-06只读地图目录：地图列表新增“浏览地点”，支持现有原图点选、地点/介绍搜索、片区筛选和完整地点/片区背景；没有改变地理数据或聊天上下文。另生成[江大完整地点目录](./jiangnan-campus-catalog.md)，见[可视化目录交接](./geography-atlas.md)。

> 2026-11-06地点场景预取补齐：微信本次连发的多个提及地点一起提供短简介，支持B栋401归属B栋并保留房号证据；图书馆问句仍不构成角色定位。没有工具图标可能因为本地预取已满足需求。见[地点简介预取与楼内房号交接](./geography-scene-prefetch.md)。

> 2026-11-06地理v2：位置证据补片区/图示坐标/八方位直线距离，context新增`reach`可达性分钟表（按`world.landmarks`现算，锚点优先取角色），提示词强制"移动先有分钟数"；角色卡地理条目改为纯能力声明+她对距离的反应，删掉卡内分钟断言。地图包白名单补`landmarks`与`districts[].label`，否则导出后距离表静默消失。西侧道路更正为北三路并补3条边。见[位置、距离表与卡片剥离](./geography-v2-positions.md)。

> 2026-11-06地图管理补齐：导航与角色编辑新增地理环境入口，31模块持久化共享地图库，地图包包含原图/地点/道路/文化且兼容file协议；RP/微信只取本轮局部资料。角色保存等待数据库落盘。setup尾部更新25→27→28→29→30→31→26。见[地图管理与便携地图包交接](./geography-map-manager.md)。

> 2026-11-06地理工具后续优化：API层对RP/微信开放业务多调用，地理context/batch一次取齐；明确地理问题本地预取短资料，普通下一轮不重放结果。默认brief、每轮去重/资料预算；output_reply存在时保留单工具协议保护。见[组合查询与费用交接](./geography-tools-cost.md)。本项目按用户确认保持原风格，不属于CWUI。

> 2026-11-06 地理试点：新增共享世界 `worlds/jiangnan-south-campus.json`、纯计算 `geography.js` 和模块 `30-geography.js`。RP/微信共用 `tool_geo`，沿道路计算时间、按需读取局部文化，位置从当前分支证据重放。苏祈雪旧地理世界书迁出，13栋到实验楼A区按用户确认约35分钟标定；使用和估算边界见 [江大南校区地理能力交接](./geography-pilot.md)。setup尾部为25→27→28→29→30→26。

> 2026-11-04 工具等待提示：`25-wechat.js` 新增瞬态 `wechatActivity`，`29`/`27` 报告读者进度和识图请求；输入区独立显示，不进入角色时间线或记忆。RP `tool_grep` 仍查剧情文本，尚不能读微信附件原文/像素；见 [附件找回与工具等待提示](./wechat-tool-activity.md)。

> 2026-11-04 文档附件扩展：新增独立资源服务 `wechat-documents.js`、检索引擎 `wechat-document-search.js` 与 app 模块 `29-wechat-documents.js`。setup 尾部顺序为 25 → 27 → 28 → 29 → 26；文本原文独立分块，微信/RP/前情提要只带引用。检索支持 grep 式语法（`+必含 / -排除 / "短语" / ~邻近 / /正则/`）并按字符位置读回原文。完整设计与维护入口见 [微信长文档阅读交接](./wechat-documents.md) 与 [grep 式检索交接](./wechat-document-search.md)。

> 新人第一读。本文说明整体架构、文件职责、数据流与扩展挂点。
> 模块级地图见 [MODULES.md](./MODULES.md)；本次 app.js 拆分的过程与工具见 [tools/refactor/README.md](../tools/refactor/README.md)。
> 微信当前协议、图片资源和验证以 [微信与 RP 实现交接](./wechat-and-RP.md) 为准；下文保留架构演进说明。
> 2026-11-03 语音扩展：新增独立 `wechat-voice.js`、app 模块 `28-wechat-voice.js` 和可选 Node 转发服务。setup 尾部顺序为 25 → 27 → 28 → 26，详细方案与启动见 [微信语音交接](./wechat-voice.md)。

## 原模块地图更新摘要

> 2026-11-29 单卡 RP 上传图片首轮直接进入当前主模型，历史只回放图片 ID 和短描述，`tool_view_image` 按需读像素。入口在 `12/15`，工具经 `14/17/18` 续写，附件进入共用媒体库。见 [RP 上传图片交接](./rp-chat-images.md)。

> 2026-11-29 剧情钟带星期：`wechat-time.js` 新增 `weekday()`，`25` 的 `wechatClockStamp` 在【当前剧情钟】后加「（周二）」，RP 与微信共用；配合苏祈雪卡第 16 条常驻世界书「课表·默认日程」判断她何时在上课。微信侧需在设置里勾选该条目。见 [角色课表与剧情钟星期](./character-schedule.md)。

> 2026-11-23 `25-wechat.js` 新增 `buildWechatTranscriptText`、`copyWechatTranscript` 和剪贴板兼容逻辑，顶栏可复制当前角色/分支完整微信历史。格式、媒体占位和验证见 [微信聊天记录复制交接](./wechat-chat-copy.md)。

> 2026-11-11 新增 `35-world-session.js`（`worldSession`）：独立世界创建／会话／群聊／状态／分支／更卡／导入导出及恢复界面，在 `historyRetrieval` 后初始化。纯世界服务分别位于 `world-model.js`、`world-store.js`、`world-projections.js`、`actor-context.js`、`actor-runtime.js`、`world-orchestrator.js`、`scene-narrator.js`；组件是 `world-components.js`，样式 `assets/css/world.css`。按人物观察过滤，不复用旧单卡历史。见 [多角色世界实际实施交接](./Multi-Agent-Engineering/06-implementation-status.md)。

> 2026-11-09 `22` 的全部分支聊天升级到 JSONL v2；`branch-chat-utils.js` 保存微信及附件，`data-services` 支持多作用域原子写入，`25/27/wechat-media` 支持导入后时间线/图片缓存重载与携带表情图片。见 [分支聊天导出交接](./full-backup.md#单角色全部分支聊天-jsonl)。

> 2026-11-08 `30`新增本轮用途关键词召回和search地点记忆，`31`新增创建内置新版副本；地理引擎与地图编辑/浏览共用search，字段校验及包往返保留keywords。见 [地点用途检索与快递聚集区](./geography-place-search.md)。

> 2026-11-08 `built-in-content` 明确NPC默认镜头、玩家终点与RP/微信来源；`23` 原动态预设入口接入新COT/准备文案。56项专项与Qwen参数假API回归通过。见 [NPC镜头交接](./rp-scene-routing.md)。

> 2026-11-08 `built-in-content/14/15` 集中system规则，移除最新user重复提醒，发送副本精确去重；personality/世界书及固定示例保留。见 [请求去重交接](./request-prompt-dedup.md)。

> 2026-11-08 `26/15/data-services` 区分程序历史资料与玩家发言，`25` 剔除档案内部字段；`02/10` 解析提示词双方姓名。见 [实际 messages 审计交接](./request-context-audit.md)。

> 2026-11-08 `built-in-content/14/15` 补齐发送者归属和卡片资料来源，`25` 回执具名 sender/recipient，压缩与检索保留玩家草稿方向。见 [发送归属交接](./wechat-sender-ownership.md)。

> 2026-11-08 新增 `34-history-retrieval.js`（`historyRetrieval`），setup 在 `conversationClear` 后包装 RP/微信工具。`api-utils/05` 提供请求前 messages 日志，`15/16` 协调提要加载与增强记忆覆盖；见 [调试与原文检索交接](./history-retrieval-and-debug.md)。

> 2026-11-08 `wechat-media.js` / `27` 新增描述型图片与缺图兜底，`14/17/18/25` 接入 RP 主动图片，`15` 提供本地目录说明；卡片沿用微信 UI，历史共用图片记录格式。见 [离线图片与描述交接](./wechat-described-images.md)。

> 2026-11-08 新增 `33-conversation-clear.js`（`conversationClear`），setup 在 `fullBackup` 后调用。RP/微信清空入口、本段边界与 scoped 批量事务由它统一负责；详见 [清空功能交接](./conversation-clear.md)。

> 2026-11-07 `25` 限制主动微信同轮一次、不展开 JSON 列表；`18` 成功联系后结束自动续写，`15` 将交接视为完成回合。工具参数与共享提示同步，见 [微信玩家交接](./wechat-player-handoff.md)。

> 2026-11-07 `built-in-content.js` 新增 RP 世界叙事共享规则；`25` 区分 RP 玩家输入与旁白，微信协议防止跨场景认知泄漏，`26` 提要改为叙述背景。逐轮总结、二次压缩及提要同步保留人物知情来源。见 [世界自主叙事交接](./rp-world-narrative.md)。

> 2026-11-07 `15` 删除DeepSeek最少700字注入与普通历史最近两轮旧分析回灌，并启用最终玩家提醒；本体/文风/COT/活人感允许短回复等待，`16`总结规则补微信发送与已读来源核对，苏祈雪卡移除强制甜度指标。见 [玩家决定权交接](./player-agency.md)。

> 2026-11-07 `15` 在请求组装末尾追加玩家决定权约束，`25`/微信协议共用；`16` 给总结提供玩家来源核对，`26` 标明RP玩家输入与AI叙述，`30` 限定地理建议不能代玩家行动。提示词与回归入口见 [玩家决定权交接](./player-agency.md)。

> 2026-11-07 新增 `32-full-backup.js`（`fullBackup`），整库快照与原子恢复在 `data-services.js`，文件与二进制校验在 `backup-utils.js`；设置页沿用原 UI 新增整库备份。setup 末尾 `26 → 32`，工坊存储同步接入主库。见 [完整备份交接](./full-backup.md)。

> 2026-11-07 `16` 新增向量故障状态/冷却/查询超时与响应校验，`19` 将可选索引故障和总结、二次压缩分开处理；`index.html` 沿用原 UI 展示故障详情与重试。见 [记忆总结与向量召回交接](./memory-recall-fallback.md)。

> 2026-11-06 微信剧情时间：玩家可选下次发送日期或相对间隔，连发默认同一时刻；模型可用 sendAt / delayMinutes 推进回复时间。合并上下文只在首条和时间变化处标记，RP 回灌与前情提要同步保留。见 [微信剧情时间交接](./wechat-story-time.md)。

> 30地理适配新增轻量生活需求预取，复用RP/微信本轮文本，不额外调用意图模型；geography.js提供needs/everydayContext及按用途搜索，地图包保留新资料。见[生活需求预取交接](./geography-everyday.md)。

> 地图库的只读浏览界面新增`map-atlas.js`组件，`map-components.js`增加“浏览地点”入口；读取31模块当前地图库记录，不改地图或模型提示。见[地点可视化交接](./geography-atlas.md)。

> 30地理适配的后续修复：微信连发读取当前未回复的一批文本，最多4地点短资料预取；引擎识别已知地点＋房号，不把询问/计划作为到达。见[场景预取交接](./geography-scene-prefetch.md)。

> 2026-11-06新增31号共享地图库管理：地图管理入口、角色绑定、原图与标注/路网自包含包、IndexedDB持久化，接入30地理适配；原图资源按需加载，RP/微信按需取得局部结果。setup末段为25→27→28→29→30→31→26。详见[地图管理与便携地图包交接](./geography-map-manager.md)。

> 01~24 号模块由原 `app.js` 的 `setup()`（661 条顶层语句、662 个声明）机械拆分而来，行为与原文件完全一致；
> 25 号为微信、26 号为前情提要、27 号为图片、28 号为语音、29 号为文档。setup 末段按 25 → 27 → 28 → 29 → 26 初始化。
> 每个文件头部注释标明了它来自原文件的哪几行。加载顺序 = 文件序号 = 原声明顺序。
> 约定见 [ARCHITECTURE.md](./ARCHITECTURE.md) §3（`__s` 共享上下文）。

## 原微信交接更新摘要

> 2026-11-29 单卡 RP 上传图也采用首轮实际画面、历史短描述和按需查看。RP 与微信各自按当前分支所属渠道解析图 ID。见 [RP 上传图片交接](./rp-chat-images.md)。

> 2026-11-24 后续已解除微信工具次数、4/8轮续写与两张参考限制；保留按需参考工具，历史图支持 `messageIds` 批量查看。独立核对保留，普通下一轮不重放临时像素；原因、开销与真实测试见 [视觉工具交接](./wechat-visual-tools-handoff.md)。

> 2026-11-24 已移除玩家连发图片的四张数量限制，整批新图、旧图追问与描述写回均覆盖第五张及后续图片；使用、边界和验证见 [图片批次交接](./wechat-image-batch-limit.md)。

> 2026-11-23 原单卡微信新增按需批量角色参考核对，同聊天模型时省去工具内部识图请求；参考图支持路径/URL。历史仍只发送短描述。验证、费用边界与资源迁移见 [参考图核对交接](./wechat-reference-routing.md)。

> 2026-11-23 微信顶栏新增「复制记录」，按姓名、剧情日期时间和正文复制当前分支完整微信历史，图片用已存描述、语音仅保留秒数，支持浏览器剪贴板降级。范围与维护入口见 [聊天记录复制交接](./wechat-chat-copy.md)。

> 2026-11-08 发送归属：玩家草稿、玩家明确发送和指定角色发送分别处理；本体角色工具具名且单向，system 与回复/压缩规则保留原说话人。见 [发送归属交接](./wechat-sender-ownership.md)。

> 2026-11-08 压缩后原文核实：RP 与微信共用可选 `tool_search_history/tool_read_history`，按本轮关键词找回当前分支原文，结果不跨轮重放。快捷面板可打印每次请求的实际 messages，见 [调试与原文检索交接](./history-retrieval-and-debug.md)。

> 2026-11-08 图片能力补齐：RP 主动 `tool_wechat` 支持独立 `image` 参数，复杂画面/无匹配素材可使用 `describe` 描述卡片；被动微信同样支持，失败可用请求内描述兜底。仍一次主动联系后等待玩家，详见 [离线图片与描述交接](./wechat-described-images.md)。

> 2026-11-08 RP/微信统一清空：原垃圾桶新增本段/全部范围菜单，清掉旧时间线 RP 镜像和提要残留，阻止晚到请求复活旧剧情。范围与代码入口见 [清空功能交接](./conversation-clear.md)。

> 2026-11-07 主动微信回合交接：每个 RP 回合只接受一次纯文本角色联系，不解析嵌套消息列表；成功后不自动续写，交给玩家回应。被动微信分段与其他工具续写继续使用原协议。见 [微信玩家交接](./wechat-player-handoff.md)。

> 2026-11-07 RP 角色可自然主动联系玩家；微信回灌不再把整段旁白标成“你（角色）”，明确多场景来源与人物知情边界。角色消息仍通过实际工具发送，玩家回答、行动与已读不代写。见 [世界自主叙事交接](./rp-world-narrative.md)。

> 2026-11-07 RP 与微信都强制注入玩家决定权边界，微信明确“你”是AI角色、“对方”是玩家；当前拒绝/更正优先于旧AI叙述和记忆，意向不自动变成行动。见 [玩家决定权与防代写交接](./player-agency.md)。

> 2026-11-07 设置页新增整库备份，可一并导出/恢复所有角色/分支的微信时间线、图片/语音/文档原件、阅读笔记、RP、记忆、地图及设置。旧聊天 JSONL 导出仍只用于 RP 文本。见 [完整备份与恢复交接](./full-backup.md)。

> 2026-11-06 微信剧情时间：玩家可选下次发送日期或相对间隔，连发默认同一时刻；模型可用 sendAt / delayMinutes 推进回复时间。合并上下文只在首条和时间变化处标记，RP 回灌与前情提要同步保留。见 [微信剧情时间交接](./wechat-story-time.md)。

> 2026-11-04 新增微信工具实时系统状态：阅读批次/百分比、用时、模型请求与工具次数。已核对微信附件可按需找回，但 RP 正文回合尚未接入这些资源工具；详见 [附件找回与等待提示交接](./wechat-tool-activity.md)。

> 2026-11-04 界面迭代：原生 Vue/CSS 优化桌面与手机微信布局，支持拖入附件，统一 SVG 图标和文件预览；见 [界面与拖入附件交接](./wechat-layout-and-drop.md)。

> 2026-11-04 新增文本附件、grep 式全文检索（`+必含/-排除/"短语"/~邻近//正则/`、多附件一次搜索、按字符位置读回）、原文翻页与隔离读者续读。文档字节/分块/读者笔记独立存储，聊天历史仅保存引用；设计、用法与验证见 [微信长文档阅读交接](./wechat-documents.md) 与 [grep 式检索交接](./wechat-document-search.md)。setup 尾部顺序为 25 → 27 → 28 → 29 → 26。

> 更新：2026-11-02。本文只描述当前实现与维护入口。
> 方案与取舍见 [微信图片回复方案](./wechat-image-plan.md)；原有迭代细节见 [历史记录](./wechat-iteration-history.md)；全项目结构见 [ARCHITECTURE.md](./ARCHITECTURE.md)。
> 2026-11-03 新增：微信气泡可以像 RP 消息一样单条编辑 / 复制 / 删除，见 [单条消息编辑交接](./wechat-message-editing.md)。
> 2026-11-03 新增：BreezeBlue 语音留言、混排、播放与本机/Cloudflare 跨域转发，见 [语音接入交接](./wechat-voice.md)。本文原有“图片批次”机制已扩展为图片/语音共用；主动工具的图片扩展见上方 2026-11-08 更新，主动语音尚未接入。

## 微信生成与主动工具的早期架构说明

### 7.4 微信侧生成

复用 `requestTrackedChatCompletion`（RP 当前 `settings` 的 URL/Key/模型）+ 微信 agent 的
JSON 分段协议与打字节奏：逐条 `typingDuration`（基线 + 字数×每字耗时 + 抖动，12% 走神）、
每条之间重起「对方正在输入…」、等待期状态栏跑计时器。

微信不执行完整 RP 生成管线。用户手选世界书按微信设置注入；图片能力复用 RP 世界书的关键词匹配器，按本轮文字加载发送说明，普通轮保留轻量工具入口。回复决策先检查能力、意愿和自然收尾，图片能力不强制接话。

新图经独立图片模块限制长边 ≤1600，字节以 Blob 保存，本轮作为 `image_url` 输入；历史只回放短描述，细节按需调用工具查看。具体触发范围、预算和兼容边界见 [实现交接 §5–6](./wechat-and-RP.md#5-本轮新图历史和按需查看)。

### 7.5 RP 主动发起微信（`tool_wechat` 主动工具）

角色可以在 roleplay 里**主动**把你拉进微信：模型在 RP 回合中通过原生 function call 调用
`tool_wechat`，工具参数 `content` 就是角色要发的那条微信；整轮 RP 回完后微信面板自动弹出，
消息按打字节奏发出。它复用既有主动工具链路（开关 / 提示词注入 / 工具 UI 时间线 / 多轮续写循环），
不新增一套并行机制。

挂点（按数据流）：

- 定义：`built-in-content.js` 的 `activeTools.types.wechat = 'wechat_message'` + `defaults` 里的
  `tool_wechat`（`enabled: false`，无 `resultCount`）；`app.js` 的 `ACTIVE_TOOL_WECHAT_TYPE`。
- 归一化：`04-state-memory-tools.js` 的 `normalizeActiveTool` 把 wechat 与 random 同列——
  走 `{ ...fallback, enabled }` 直通，不套返回条数迁移。
- 暴露条件：`14-tools-runtime.js` 的 `getEnabledActiveTools()` 里，wechat 工具**仅当当前角色
  `wechatEnabled`** 才进模型工具表；未开微信的角色看不到这个工具，也不会被「强制」策略逼着调用。
  参数 schema：`{ content: string(必填), reason?: string }`，与检索工具的 query 分支并列。
- 解析：`17-retrieval-web-tools.js` 的 `parseNativeActiveToolCall` 新增 wechat 分支
  （只认 `content` / `reason`，`content` 非空）。
- 执行：`18-tools-ui.js` 的 `handleActiveToolCallFromAssistant` 里 wechat 分支调用
  `deliverActiveWechatMessage(content)`，把消息**攒进队列**并回一条 tool 结果；同时给出
  工具 UI 分组名「主动发微信」、动作文案「发起微信」。
- 弹出与发送：`25-wechat.js` 的 `deliverActiveWechatMessage` / `playActiveWechatMessages` /
  `flushActiveWechatMessages`。队列 `__s.pendingActiveWechatMessages` 属于**本轮 RP**：
  `15-generate.js` 在 depth 0 开始时清空，在整轮（含工具续写）结束、且非中止/非失败的收尾处
  调 `flushActiveWechatMessages()`——它复用 `openWechat()` 载入/补齐/对账时间线并弹出面板，
  再逐条按 `typingDuration` 发出（表情分档与被动回复一致）。

面板**延迟到 RP 回复结束才弹**：工具执行发生在 RP 正文生成之前，此时弹面板会打断正文；
延迟后「先说 RP、回完自动弹微信」的观感才自然。中止或生成失败则丢弃队列，不弹面板。

**两道开关必须同时成立**（工具开关 + 角色 `wechatEnabled`），任一边没开该工具都被静默过滤。
静默正是问题所在——用户只会看到「开了没反应」。所以：

- `built-in-content.js` 的 `buildActiveToolSystemPrompt` 按本轮**实际启用的工具类型**裁剪说明：
  只开微信工具时不下发「检索工具的 query 填…」「检索未命中…」「对话片段和网页…」这些检索专用
  规则，反之亦然；工具清单本身始终列全。避免模型把微信消息当检索来理解。
- `25-wechat.js` 的 `wechatActiveToolNotice`（computed）在聊天页给一条可见提示，覆盖两种错配：
  工具开但角色未开微信（「去开启」→ 打开角色编辑器）、角色开了微信但工具没开（「去打开」→ 跳工具页）。
  两边一致时不提示；可关闭，切换角色后重置。模板在 `index.html` 聊天页头部下方（`.wx-tool-notice`）。

### 7.6 验证

`tools/refactor/smoke-wechat.cjs`（无头 Edge，`node tools/refactor/smoke-wechat.cjs`）覆盖：
协议解析、建角色开微聊、入口按钮显隐、覆盖层渲染、分段气泡（含表情）、气泡全量合并、
IndexedDB 持久化回读、角色间时间线隔离、编辑/重新生成后的镜像对账、
`{{user}}` 占位符解析与长文不截断、**RP 主动发起微信**（模型返回 tool_wechat → 消息进时间线 +
面板自动弹出 + 工具面板开关控制）、以及**双向衔接**（黑盒拦截真实请求体，验证进微信带 RP 摘要、
回 RP 注入微信聊天记录块且保留原文，含「微信1→RP1→微信2→RP2」两段微信都进 RP2 背景）、
角色编辑器开关。`tools/refactor/shot-wechat.cjs` 生成覆盖层截图。
