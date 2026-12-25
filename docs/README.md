# RP-Hub 交接入口

这个目录按任务查阅。第一次接手时，先读 [工程约定](../AGENTS.md)，再看下面的项目概览。定位实现时，直接打开任务对应的专项文档和 [模块地图](./MODULES.md)。

## 项目概览

- **单卡 RP 与微信**共享角色、当前分支和剧情时间。RP 正文走 `12 → 15`，微信时间线和回合走 `25`，图片走共用媒体库。单卡 RP 和微信的图像工具分别在各自会话里解析图片 ID。
- **多角色世界**从应用导航进入，`35-world-session.js` 接独立世界存档。事件、分支和人物观察由世界模块维护，按人物可知信息编译上下文。
- **浏览器主应用**从根目录 `index.html` 启动，由 `assets/js/app.js` 注入共享状态和挂载 Vue。主库使用 IndexedDB。外部语音、生图与模型服务通过相应设置接入。脚本依赖与状态约定见 [架构交接](./ARCHITECTURE.md)。

## 按任务查阅

| 任务 | 主入口 | 需要细节时 |
| --- | --- | --- |
| 找文件、改界面或加载顺序 | [模块地图](./MODULES.md) | [架构与共享状态](./ARCHITECTURE.md#3-app-模块模式__s-约定) |
| 查看或改通用测试角色卡（沈娇） | [通用测试卡：沈娇](./shenjiao-test-card.md) | [人格评估模板](../card/Personality-Assessment/templates.md)、[卡片阅读器](./card-viewer.md) |
| 改 RP 正文、提示词、代控开关或提要 | [历史检索与请求调试](./history-retrieval-and-debug.md) | [玩家决定权与代控](./player-agency.md)、[镜头路由](./rp-scene-routing.md) |
| 导出本轮全部模型请求/返回给 AI，或真实 API 复跑 | [请求调试轨迹与真实复跑](./request-debug-trace.md) | [模型请求调试](./history-retrieval-and-debug.md) |
| 改单卡续写助手或续写上下文 | [单卡续写助手](./rp-world-narrative.md#单卡续写助手) | [多角色世界的续演与剧情走向](./Multi-Agent-Engineering/09-world-time-and-records.md#世界续演与剧情走向) |
| 改单卡微信回合、时间、发送归属或附件 | [微信与 RP 当前实现](./wechat-and-RP.md) | [剧情时间](./wechat-story-time.md)、[角色课表](./character-schedule.md)、[语音](./wechat-voice.md)、[长文档](./wechat-documents.md)、[消息编辑](./wechat-message-editing.md) |
| 改上传图片、描述、历史回看或照片认知 | [RP 上传图片](./rp-chat-images.md)、[微信图片上下文](./wechat-and-RP.md#5-本轮新图历史和按需查看) | [视觉工具](./wechat-visual-tools-handoff.md)、[图片连发](./wechat-image-batch-limit.md)、[外貌认知](./appearance-cognition.md) |
| 配置或改生图、参考图和本地推理 | [自然语言生图](./natural-language-image-generation.md) | [微信选参考图](./wechat-generation-references.md)、[本地生图工作台](./local-image-center.md)、[RP / RP-train / RP-image-center](./RP-RPTrain-RPImageCentre.md) |
| 改角色分支、导入导出、备份或清空 | [分支与整库备份](./full-backup.md) | [清空范围](./conversation-clear.md)、[微信记录复制](./wechat-chat-copy.md) |
| 改地图、路线耗时或角色位置 | [地图管理](./geography-map-manager.md)、[地理工具](./geography-tools-cost.md) | [地点检索](./geography-place-search.md)、[角色位置重放](./Multi-Agent-Engineering/17-wechat-location-replay.md) |
| 改多角色世界、群聊与观察隔离 | [多角色世界入口](./Multi-Agent-Engineering/README.md) | [基础存档与观察契约](./Multi-Agent-Engineering/06-implementation-status.md)、[世界微信生图](./Multi-Agent-Engineering/13-wechat-image-generation.md) |

## 维护文档

- 现有主题优先原地更新，过时的流程和限制一并修正。在原有段落记录变化、代码入口以及已经验证和仍待验证的内容。
- 新增独立主题、变更入口或影响多个子系统时，在上表补链接。定位代码的变化更新模块地图。小修只需更新相应主题。
- 旧设计与实测留作溯源。跨功能的历史摘要见 [历次交接归档](./handoff-history-2026-11.md)，微信历轮设计见 [微信迭代记录](./wechat-iteration-history.md)。遇到规则冲突，核对当前代码、测试及对应专项。
