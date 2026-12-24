const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ROOT = path.resolve(__dirname, '../..'), read = name => fs.readFileSync(path.join(ROOT, 'assets/js', name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
function harness() {
  let scopeId = 'branch-a', reads = 0;
  const c = vm.createContext({ window: {}, console, DOMException, AbortController,
    ref: value => ({ value }), computed: get => ({ get value() { return get(); } }), watch() {},
    getMainDb: () => true,
    getScopedStoredValue: async key => key === 'story_recap'
      ? { text: '旧提要（仅概要，缺少钥匙细节）', coversThroughTurn: 1, coversWechatCount: 0 } : null,
    stripUiTemplateUpdateBlock: text => text.replace(/<ui_template_updates>[\s\S]*?<\/ui_template_updates>/g, '') });
  for (const file of ['built-in-content.js', 'wechat-time.js', 'wechat-protocol.js', 'wechat-media.js', 'history-retrieval.js']) vm.runInContext(read(file), c);
  c.window.RPHubUtils = { parseCot: text => ({ main: text.replace(/<cot>[\s\S]*?<\/cot>/g, '') }) };
  const s = { settings: { historyRetrievalEnabled: true },
    currentCharacter: { value: { uuid: 'char-a', name: '苏祈雪', wechatEnabled: true } }, user: { name: '陈璃' },
    conversationRevision: 0, wechatMediaEpoch: 0, chatHistory: { value: [] }, wechatTimeline: { value: [] },
    storyRecap: { value: { text: '旧提要（仅概要，缺少钥匙细节）', coversThroughTurn: 1, coversWechatCount: 0 } },
    getCurrentStoryBranchScopeId: () => scopeId,
    getEnabledActiveTools: () => [], buildActiveToolDefinitions: () => [], parseNativeActiveToolCall: () => ({ oldParser: true }),
    shouldRequireActiveToolCall: tools => tools.length > 0, getActiveToolInvocationReminder: () => '旧工具提醒', buildActiveToolSystemPrompt: () => '',
    ensureWechatTimelineLoaded: async () => { reads++; }, yieldToUi: async () => {},
    stripDisabledImageGenContext: text => text, stripNextResponsePrompt: text => text, stripUiTemplateContextInjection: text => text,
    wechatImageRecordText: c.window.RPHubWeChatMedia.imageRecordText,
    createRpMirrorIndexLookup: () => item => item.rpMsgId
      ? s.chatHistory.value.findIndex(message => message.id === item.rpMsgId) : item.rpIndex,
    buildConversationTurnSnapshot: history => ({ turns: Array.from({ length: Math.ceil(history.length / 2) }, (_, index) => ({ turn: index + 1, sourceIndexes: [index * 2, index * 2 + 1] })) }) };
  for (const [file, section] of [['26-recap.js', 'recap'], ['34-history-retrieval.js', 'historyRetrieval']]) {
    vm.runInContext(read('app/' + file), c); c.window.RPHubAppSections[section](s);
  }
  s.storyRecap.value = { text: '旧提要（仅概要，缺少钥匙细节）', coversThroughTurn: 1, coversWechatCount: 0 };
  const call = (name, args) => ({ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } });
  return { c, s, call, reads: () => reads, scope: value => { scopeId = value; },
    search: (query, budget, signal) => s.executeHistoryRetrievalTool(call('tool_search_history', { query }), signal, budget),
    read: (args, budget, signal) => s.executeHistoryRetrievalTool(call('tool_read_history', args), signal, budget),
    day: (args, budget, signal) => s.executeHistoryRetrievalTool(call('tool_read_history_day', args), signal, budget) };
}
function seed(h) {
  h.s.chatHistory.value = [{ id: 'u1', role: 'user', content: '钥匙只是暂借，我没有答应留宿。' },
    { id: 'a1', role: 'assistant', content: '她把蓝色钥匙放到桌上，约好周五归还。' }];
  h.s.wechatTimeline.value = [{ channel: 'rp', rpIndex: 0, rpMsgId: 'u1' }, { channel: 'rp', rpIndex: 1, rpMsgId: 'a1' },
    { id: 'w1', channel: 'wechat', role: 'assistant', type: 'text', content: '钥匙周五晚上还就行。', storyAt: h.c.window.RPHubWeChatTime.parse('2025-03-11 22:50') }];
}
test('检索保存的完整原文，保留玩家否定、渠道、轮次及时间，不搜索生成的总结或重复镜像', async () => {
  const h = harness(); seed(h); const result = await h.search('钥匙');
  assert.equal(result.totalMatches, 3); assert.equal(result.results.length, 3);
  assert.ok(result.results.some(item => item.source === '玩家原输入' && /没有答应/.test(item.excerpt)));
  assert.ok(result.results.some(item => item.channel === 'wechat' && item.time === '2025-03-11 22:50'));
  assert.equal(new Set(result.results.map(item => item.recordId)).size, 3);
  assert.equal((await h.search('仅概要')).status, 'empty'); assert.equal(h.reads(), 2);
});
test('长正文尾部关键词仍可命中，字符起止精确，可按命中范围继续读回', async () => {
  const h = harness(); h.s.chatHistory.value = [{ id: 'long', role: 'assistant', content: '前文。'.repeat(2500) + '银色发夹放在第三层抽屉。' }];
  const found = await h.search('银色发夹'), hit = found.results[0];
  assert.ok(hit.startChar > 5000); assert.equal(hit.excerpt, h.s.chatHistory.value[0].content.slice(hit.startChar, hit.endChar));
  const result = await h.read({ recordId: hit.recordId, startChar: hit.startChar, length: 1800 });
  assert.match(result.text, /第三层抽屉/); assert.equal(result.totalChars, h.s.chatHistory.value[0].content.length);
});
test('缺失证据明确 empty，不断言从未发生；直接伪造原文ID无法读取', async () => {
  const h = harness(); seed(h); const result = await h.search('戒指');
  assert.equal(result.status, 'empty'); assert.match(result.notice, /不证明事情从未发生/);
  await assert.rejects(h.read({ recordId: 'rp:a1' }), /未由本轮搜索返回/);
});

test('Unicode前缀不改变命中字符位置，英文关键词忽略ASCII大小写', async () => {
  const h = harness(); h.s.chatHistory.value = [{ id: 'unicode', role: 'assistant', content: 'İ'.repeat(300) + 'KEY-731 放在抽屉。' }];
  const found = await h.search('key-731'), hit = found.results[0];
  assert.equal(hit.startChar, 200); assert.match(hit.excerpt, /KEY-731/);
  assert.equal(hit.excerpt, h.s.chatHistory.value[0].content.slice(hit.startChar, hit.endChar));
});
test('RP和微信都能按渠道检索；实际图片只取描述，文件只保留引用，COT和变量不回灌', async () => {
  const h = harness(); seed(h);
  h.s.chatHistory.value[1].content += '<cot>隐藏推测</cot><ui_template_updates>隐藏变量</ui_template_updates>';
  h.s.chatHistory.value[1].toolCalls = [{ resultText: '历史工具检查区独有文本' }];
  h.s.wechatTimeline.value.push({ id: 'p1', channel: 'wechat', role: 'assistant', type: 'image', content: '', media: { descriptionOnly: true, caption: '路灯下的台阶' } });
  h.s.wechatTimeline.value.push({ id: 'f1', channel: 'wechat', role: 'user', type: 'document', content: 'file-bytes-secret' });
  const r = await h.s.executeHistoryRetrievalTool(h.call('tool_search_history', { query: '钥匙', channel: 'rp' }));
  assert.ok(r.results.every(item => item.channel === 'rp')); assert.equal(r.totalMatches, 2);
  assert.equal((await h.search('隐藏推测 隐藏变量 file-bytes-secret 历史工具检查区独有文本')).status, 'empty');
  assert.match(JSON.stringify(await h.search('路灯')), /画面描述.*无实际像素/);
});
test('搜索后编辑或删除原文不能读取旧快照，新轮次没有上轮读取授权', async () => {
  const h = harness(); seed(h); await h.search('钥匙');
  h.s.chatHistory.value[1].content = '她已经收回钥匙。';
  await assert.rejects(h.read({ recordId: 'rp:a1' }), /原文已编辑/);
  h.s.resetHistoryRetrievalBudget(); await assert.rejects(h.read({ recordId: 'rp:u1' }), /未由本轮搜索返回/);
  h.s.resetHistoryRetrievalBudget(); await h.search('钥匙'); h.s.chatHistory.value = [];
  await assert.rejects(h.read({ recordId: 'rp:u1' }), /原文已编辑\/删除/);
  const other = harness(); seed(other); await other.search('钥匙'); const oldBudget = other.s.historyRetrievalBudget;
  other.s.clearStoryBranchTransientContext(); assert.equal(oldBudget.records.size, 0);
  await assert.rejects(other.read({ recordId: 'rp:u1' }), /未由本轮搜索返回/);
});
test('清空、切分支或同分支切走再切回时旧检索授权作废', async () => {
  for (const change of [h => h.s.conversationRevision++, h => h.scope('branch-b'), h => h.s.wechatMediaEpoch++, h => h.s.currentCharacter.value.uuid = 'char-b']) {
    const h = harness(); seed(h); await h.search('钥匙'); change(h);
    await assert.rejects(h.read({ recordId: 'rp:a1' }), error => error.name === 'AbortError');
  }
});
test('异步载入/搜索中途切分支或中止，不返回旧原文，也不授予ID', async () => {
  const h = harness(); seed(h); const budget = h.s.createHistoryRetrievalBudget();
  h.s.yieldToUi = async () => { h.scope('other'); };
  await assert.rejects(h.search('钥匙', budget), error => error.name === 'AbortError'); assert.equal(budget.records.size, 0);
  const other = harness(); seed(other); const controller = new AbortController(); controller.abort();
  await assert.rejects(other.search('钥匙', undefined, controller.signal), error => error.name === 'AbortError');
});
test('同轮重复参数仍拒绝且不授予原文ID；调用次数与结果字符不设上限', async () => {
  const h = harness(); seed(h);
  const budget = h.s.createHistoryRetrievalBudget();
  await h.search('钥匙', budget); await assert.rejects(h.search('钥匙', budget), /已经取得/);
  for (let i = 0; i < 8; i++) await h.search('不存在的词' + i, budget);
  assert.equal(budget.calls, 10);
  for (const query of ['周五', '留宿', '归还', '抽屉']) await h.search(query, budget);
  assert.equal(budget.calls, 14);
  budget.used = 500000;
  assert.equal((await h.search('周五', h.s.createHistoryRetrievalBudget())).status, 'ok');
  assert.equal((await h.search('留宿', h.s.createHistoryRetrievalBudget())).status, 'ok');
});
test('微信与RP都不限制原文检索次数和结果字符，提示明确只查开场后的原文', async () => {
  const h = harness(); seed(h); const budget = h.s.createHistoryRetrievalBudget(); budget.unlimitedCalls = true;
  for (let i = 0; i < 8; i++) await h.search('不存在的词' + i, budget);
  assert.equal(budget.calls, 8);
  for (const channel of ['wechat', 'rp']) {
    const prompt = h.s.buildHistoryRetrievalPrompt(channel);
    assert.match(prompt, /不限制检索\/读取次数与结果总字符/);
    assert.match(prompt, /只查剧情开场之后的 RP\/微信原文，开场以前的角色经历在角色手写记忆 memory\.md/);
    assert.doesNotMatch(prompt, /最多四次/);
  }
  budget.used = 500000;
  assert.equal((await h.search('钥匙', budget)).status, 'ok');
});
test('参数拒绝跨角色字段、非法渠道/范围和未知工具；关闭检索保留旧工具，按需工具不被强制调用', async () => {
  const h = harness(); seed(h); const tools = h.s.getEnabledActiveTools();
  assert.equal(tools.length, 3); assert.equal(h.s.shouldRequireActiveToolCall(tools), false);
  assert.equal(h.s.buildActiveToolDefinitions(tools).length, 3);
  assert.equal(h.s.parseNativeActiveToolCall(h.call('tool_other', {}), []).oldParser, true);
  for (const raw of [{ query: '钥匙', scopeId: 'other' }, { query: '钥匙', channel: 'other' }, { query: '' }])
    await assert.rejects(h.s.executeHistoryRetrievalTool(h.call('tool_search_history', raw), undefined, h.s.createHistoryRetrievalBudget()));
  h.s.settings.historyRetrievalEnabled = false; assert.equal(h.s.getEnabledActiveTools().length, 0);
  await assert.rejects(h.search('钥匙'), /已关闭/);
});
test('微信关闭后仍严格载入当前分支；读取失败不能把旧内存当成当前原文', async () => {
  const h = harness(); seed(h); h.s.currentCharacter.value.wechatEnabled = false;
  h.s.ensureWechatTimelineLoaded = async (force, strict) => { assert.equal(strict, true); throw new Error('磁盘读取失败'); };
  await assert.rejects(h.search('钥匙'), /磁盘读取失败/);
});

test('按日读取复用提要顺序和玩家回跳的日期归属；漏写时标按两端同日推定', async () => {
  const h = harness(), clock = h.c.window.RPHubWeChatTime;
  h.s.chatHistory.value = [
    { id: 'r1', role: 'assistant', content: '<cot>隐藏推测</cot>\n**【2025年03月23日 11时】**\n她把钥匙放在桌上。' },
    { id: 'u1', role: 'user', content: '我拿过那把钥匙。' },
    { id: 'r2', role: 'assistant', content: '她点了点头，然后打开抽屉。' },
    { id: 'r3', role: 'assistant', content: '【2025年03月23日 星期日 23时】\n她收好钥匙。' },
    { id: 'u2', role: 'user', content: '日期边界附近的剧情。' },
    { id: 'r4', role: 'assistant', content: '【2025.03.25】\n第三天上午。' }
  ];
  h.s.wechatTimeline.value = [
    { channel: 'rp', rpIndex: 5, rpMsgId: 'r1' },
    { channel: 'rp', rpIndex: 3, rpMsgId: 'removed-rp' },
    { id: 'w1', channel: 'wechat', role: 'assistant', type: 'text', content: '问了哪把钥匙', storyAt: clock.parse('2025-03-23 11:30:15') },
    { channel: 'rp', rpMsgId: 'r2' },
    { id: 'legacy', channel: 'wechat', role: 'user', type: 'text', content: '旧微信回应', ts: Date.UTC(2026, 11, 9) },
    { channel: 'rp', rpMsgId: 'r3' },
    { channel: 'rp', rpMsgId: 'u2' },
    { id: 'w2', channel: 'wechat', role: 'assistant', type: 'text', content: '午夜以后的消息', storyAt: clock.parse('2025-03-24 00:00:15') },
    { channel: 'rp', rpMsgId: 'r4' }
  ];
  const page = await h.day({ date: '2025.03.23' });
  assert.deepEqual(plain(page.results.map(record => record.recordId)), ['rp:r1', 'wechat:w1', 'rp:u1', 'rp:r2', 'wechat:legacy', 'rp:r3']);
  assert.equal(page.date, '2025-03-23'); assert.equal(page.undatedRecords, 1); assert.equal(page.nextCursor, null);
  assert.equal(page.results[1].time, '2025-03-23 11:30:15');
  for (const item of page.results.slice(2, 5)) {
    assert.equal(item.dateBasis, 'between_same_day_anchors'); assert.equal(item.time, undefined);
  }
  assert.doesNotMatch(JSON.stringify(page), /隐藏推测|日期边界附近|午夜以后|2026-12-09/);
  assert.equal(h.s.findRpOnHistoryDay('2025-03-23').target.index, 0);
  assert.deepEqual(plain(h.s.findRpOnHistoryDay('2025-03-24')), { hasWechat: true });
  assert.equal(h.s.findRpOnHistoryDay('2025-03-25').target.message.id, 'r4');
  assert.deepEqual(plain((await h.day({ date: '2025年3月23日', channel: 'wechat' })).results.map(item => item.recordId)), ['wechat:w1', 'wechat:legacy']);
  assert.equal((await h.day({ date: '2026-12-09' })).status, 'empty');
  assert.equal((await h.search('日期边界')).results[0].recordId, 'rp:u2');
});

test('相对日、现实时间和缺少另一侧时标的旧消息维持未定；日期页不会误读别日游标', async () => {
  const h = harness(), clock = h.c.window.RPHubWeChatTime;
  h.s.chatHistory.value = [
    { id: 'a1', role: 'assistant', content: '【2025年03月23日 11时】\n第一条。' },
    { id: 'a2', role: 'assistant', content: '【第2日 11时】\n相对日。' },
    { id: 'u1', role: 'user', content: '我从商店离开。' },
    { id: 'a3', role: 'assistant', content: '### **2025.03.23**\n回到当前日。' },
    { id: 'u2', role: 'user', content: '明天是 2025.03.24。' }
  ];
  h.s.wechatTimeline.value = [{ id: 'legacy', channel: 'wechat', role: 'user', type: 'text', content: '现实时间', ts: clock.parse('2025-03-23 10:00') }];
  const current = await h.day({ date: '2025-03-23' });
  assert.deepEqual(plain(current.results.map(record => record.recordId)), ['rp:a1', 'rp:a3']);
  assert.equal(current.undatedRecords, 4);
  await assert.rejects(h.day({ date: '2025-03-24', cursor: { recordId: 'rp:a1', startChar: 0 } }), /从当天首页/);
  await assert.rejects(h.day({ date: '2025-02-29' }), /完整有效/);
  await assert.rejects(h.day({ date: '2025-03-23', cursor: { recordId: 'rp:a1', startChar: 0, branch: 'b' } }), /原样传入/);
});

test('独立消息的倒叙按首行日期读取，同一条消息内部的日期保留在它的正文里', async () => {
  const h = harness();
  h.s.chatHistory.value = [
    { id: 'now', role: 'assistant', content: '【2025年03月23日 11时】\n她走进图书馆。' },
    { id: 'past', role: 'assistant', content: '**【2025年03月15日 09时】**\n那天她在这里借了书。' },
    { id: 'back', role: 'assistant', content: '【2025年03月23日 星期日 11时】\n她翻出借记卡。\n\n【2025年03月15日 10时】\n这是同一条回复里的补叙。' }
  ];
  const past = await h.day({ date: '2025.03.15' });
  assert.deepEqual(plain(past.results.map(record => record.recordId)), ['rp:past']);
  assert.equal(h.s.findRpOnHistoryDay('2025-03-15').target.index, 1);
  const now = await h.day({ date: '2025.03.23' });
  assert.deepEqual(plain(now.results.map(record => record.recordId)), ['rp:now', 'rp:back']);
  assert.match(now.results[1].text, /这是同一条回复里的补叙/);
});

test('日期页可连续读完长原文，不切断表情或跳过记录，并复用会话预算', async () => {
  const h = harness();
  const text = '【2025年03月23日 11时】\n' + '😺"\\\n'.repeat(640) + '末句藏在原文里。';
  h.s.chatHistory.value = [{ id: 'long', role: 'assistant', content: text },
    { id: 'next', role: 'assistant', content: '【2025年03月23日 12时】\n后续原文。' }];
  const pages = [], args = { date: '2025-03-23' };
  let cursor, pageCount = 0;
  do {
    assert.ok(++pageCount <= 12, '分页游标应走到原文结尾');
    const page = await h.day({ ...args, ...(cursor ? { cursor } : {}) }, h.s.createHistoryRetrievalBudget());
    assert.ok(JSON.stringify(page).length <= 3000);
    pages.push(...page.results); cursor = page.nextCursor;
  } while (cursor);
  assert.equal(pages.filter(part => part.recordId === 'rp:long').map(part => part.text).join(''), text);
  assert.ok(pages.length > 2);
  assert.ok(pages.every(part => !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(part.text)));
  assert.equal(pages.at(-1).recordId, 'rp:next');
  const budget = h.s.createHistoryRetrievalBudget(); budget.used = 500000;
  assert.equal((await h.day(args, budget)).status, 'ok');
  const outdated = h.s.createHistoryRetrievalBudget(); h.scope('branch-b');
  await assert.rejects(h.day(args, outdated), { name: 'AbortError' });
});
