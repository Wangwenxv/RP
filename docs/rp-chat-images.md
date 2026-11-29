# 单卡 RP 上传图片与历史查看交接

更新于 2026-11-29。

此前在 RP 聊天区选择图片后，客户端逐张把图交给 `settings.visionModel`。识图完成才允许发送。RP 主模型收到的是识图文字，实际画面只留在聊天存档和界面里。

## 当前请求链路

| 时机 | 模型收到的内容 |
| --- | --- |
| 选图 | 浏览器在本地解码、缩放、预览。此时没有模型请求。单次最多三张、每张最多 20 MiB，长边缩放至最多 1600 像素，解码像素数受共用媒体模块限制。 |
| 本轮发送 | RP 当前主模型收到玩家文字和每张新图的 `image_url` 内容块，支持只发图片。发送的是整幅缩放后的画面。 |
| 正文完成 | 模型可在正文末尾追加内部 `<rp_image_descriptions>[{"imageId":"…","caption":"…"}]</rp_image_descriptions>`。客户端按本轮图片 ID 回写最多 120 字的描述，流式和非流式回复都隐藏这段资料。 |
| 后续普通回合 | 历史输入只带 `[RP 图片 #ID｜短描述]`。模型省略或写坏描述时保留 ID 和「画面尚无描述」，仍可查看实际像素。逐轮记忆、前情提要、历史检索和 RP 同步到微信的记录也使用文字。 |
| 需要历史细节 | RP 模型调用 `tool_view_image`，续写请求带回选中历史图的实际画面。新的独立回合重新组装上下文，工具取回的图片及结果随本轮结束释放。 |

在 RP 聊天顶部选择支持多模态 `image_url` 的聊天模型。历史查看还需要接口支持原生函数调用以及续写中携带图片。设置中的独立识图模型用于微信的相关配置，RP 上传走当前所选主模型。重生成本轮回复会重新发送当前待回复的玩家图片。同轮工具续写也保留已经附上的新图和已取回旧图，因此服务商可能在续写请求再次计入图片用量。

此处覆盖单卡 RP 输入区上传的图片。正文插图的生成和重试见 [RP 生图交接](./rp-image-generation.md)。微信图片及角色参考图入口见 [微信交接](./wechat-and-RP.md)。

## 工具与存储

- `tool_view_image({messageId, question})` 取一张，也可传 `messageIds` 取一至三张。ID 来自 RP 图片记录，可带开头的 `#`。工具按当前角色和分支里的玩家附件解析 ID。批次含未知 ID 或缺失原件时报告错误。工具是按需提供的，沿用 RP 原有的工具续写上限。同轮已附的新图或已查看的旧图复用，重复 ID 不重复附图。
- 工具结果先按模型返回的调用 ID 逐项配对，再追加带来源标签的视觉内容。历史图是程序取回的过去资料。上下文查看器以文字占位展示像素，打开「实际 messages」调试时完整 HTTP 请求快照仍包含图片数据，分享调试信息时可使用数量摘要。
- 新记录的 `imageAttachments[]` 保存 `{id, assetId, description}`。图片和缩略图复用 IndexedDB 媒体库的 `wechat_media_blob_*` 和 `wechat_media_thumb_*`；气泡重新读资源并在卸载时回收显示 URL。旧 `{dataUrl, description}` 记录仍可显示和按需查看，历史图 ID 由已有数据稳定派生，旧存档无需重写。
- 角色的所有分支聊天 JSONL v2 随包保存附件，导入时重映射 `assetId`，模型使用的图片 ID 保持稳定。完整备份随共用媒体库一起保存。分支或角色切换、停止、清空过程中，过时的请求和工具读取作废。
- 已压缩的 RP 原文可能退出主请求。启用历史原文检索后，模型可先在当前分支按短描述或上下文找回图片 ID，再调用查看工具。参见 [历史检索交接](./history-retrieval-and-debug.md)。

## 维护与验证

| 入口 | 职责 |
| --- | --- |
| `app/12-methods-chat-send.js` | 选图和保存、附件预览、图片记录格式、本轮像素缓存、描述解析与历史查图 |
| `app/15-generate.js` | 在文字上下文组装后附加视觉内容，隐藏并回写描述，保留工具续写的本轮图片 |
| `app/14-tools-runtime.js`、`17-retrieval-web-tools.js`、`18-tools-ui.js` | 暴露原生 schema、校验参数、配对工具结果并附上像素 |
| `app/25-wechat.js`、`26-recap.js`、`branch-chat-utils.js` | 时间线和提要只接收描述，分支导出与导入携带可回看的附件 |

```powershell
node tools/refactor/smoke-rp-chat-images.cjs
node tools/refactor/smoke-history-retrieval.cjs
node --test tools/refactor/test-rp-image-generation.cjs tools/refactor/test-wechat-media.cjs tools/refactor/test-story-branch-wechat.cjs tools/refactor/test-full-backup.cjs tools/refactor/test-model-request-debug.cjs tools/refactor/test-player-agency.cjs tools/refactor/test-history-retrieval.cjs
```

浏览器验收用隔离的 Edge、真实文件选择、Canvas 和 IndexedDB，模型响应使用 fixture。覆盖纯图片首轮、描述写回和隐藏、普通下一轮无像素、批量回看及非法 ID、同轮新旧图共存、旧存档和刷新恢复。分支附件往返另有 Node 回归。实际供应商对多模态和工具兼容性、模型对画面的理解与描述质量仍需在所选接口验证。
