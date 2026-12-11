// 剧情钟与真实生成管线回归；计时器加速，API/存储替身，不请求真实服务。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ROOT = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(ROOT, 'assets/js', name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
function harness(response = { messages: [] }) {
  let scope = 'a', id = 0;
  const stored = new Map(), requests = [], watchers = [];
  const c = vm.createContext({ window: {}, console, AbortController,
    ref: value => ({ value }), reactive: value => value, computed: get => ({ get value() { return get(); } }),
    watch: (get, fn) => watchers.push({ get, fn }), nextTick: async () => {}, requestAnimationFrame: fn => fn(),
    document: { getElementById: () => null }, setTimeout: fn => setTimeout(fn, 0), clearTimeout,
    setInterval: () => 1, clearInterval() {}, generateUUID: () => `id-${++id}`,
    getMainDb: () => ({}), initDB: async () => {}, cloneForStorage: plain,
    getStoredValue: async key => stored.has(key) ? plain(stored.get(key)) : null,
    setStoredValue: async (key, data) => stored.set(key, plain(data)),
    getScopedStoredValue: async (key, branch) => plain(stored.get(`${key}/${branch}`) || []),
    setScopedStoredValue: async (key, branch, data) => stored.set(`${key}/${branch}`, plain(data)) });
  for (const name of ['built-in-content.js', 'wechat-time.js', 'wechat-protocol.js', 'app/25-wechat.js']) vm.runInContext(read(name), c);
  const s = { currentCharacter: { value: { uuid: 'char', name: '林晚', wechatEnabled: true, wechatSpeed: 'fast', wechatStickerRate: 'high' } },
    chatHistory: { value: [] }, classicMemories: { value: [] }, storyRecap: { value: null }, memorySettings: { enabled: false },
    activeStoryBranchId: { value: 'a' }, worldInfo: { value: [] }, presets: { value: [] }, user: { name: '我' },
    getCurrentStoryBranchScopeId: () => scope, settings: { apiUrl: 'https://mock.local', apiKey: 'fixture', model: 'mock' },
    buildUserInfoPrompt: () => '我', processRegex: text => text, showToast() {}, scrollChatToBottom: async () => {},
    buildConversationTurnSnapshot: () => ({ turns: [] }), getPostprocessedChatMessages: () => [],
    requestTrackedChatCompletion: async options => { requests.push(options); return { content: JSON.stringify(response) }; } };
  c.window.RPHubAppSections.wechat(s);
  const T = c.window.RPHubWeChatTime;
  return { s, T, c, requests, stored,
    async send(text) { s.wechatInput.value = text; await s.sendWechatMessage(); },
    pick(time) { s.wechatTimeDraft.value = time; s.applyWechatSendTime(); },
    async recap() { vm.runInContext(read('app/26-recap.js'), c); c.window.RPHubAppSections.recap(s); await new Promise(r => setTimeout(r, 0)); },
    async switchScope(value) { scope = value; s.activeStoryBranchId.value = value; watchers.at(-1).fn(); await s.ensureWechatTimelineLoaded(); } };
}
const countTimes = text => (text.match(/【发送时间：/g) || []).length;
test('自定义时间标签落库、编辑与删空可恢复，点击只选择下次发送时间', async () => {
  const h = harness(); await h.s.loadWechatTimeTags();
  assert.equal(h.s.wechatClockLabel.value, '2025-03-11 18:30:00');
  h.s.editWechatTimeTag(); h.s.wechatTimeTagDraft.minutes = 15; await h.s.saveWechatTimeTag();
  const tag = h.s.wechatTimeTags.value.at(-1);
  assert.equal(tag.label, '15 分钟后');
  h.s.advanceWechatSendTime(tag.minutes);
  assert.equal(h.s.wechatSendAt.value, '2025-03-11T18:45:00');
  assert.equal(h.s.wechatClockLabel.value, '2025-03-11 18:30:00');
  h.s.editWechatTimeTag(tag); h.s.wechatTimeTagDraft.minutes = 90; h.s.wechatTimeTagDraft.label = '冷静一下'; await h.s.saveWechatTimeTag();
  const fresh = harness(); fresh.stored.set('wechat_time_tags', plain(h.stored.get('wechat_time_tags'))); await fresh.s.loadWechatTimeTags();
  assert.equal(fresh.s.wechatTimeTags.value.at(-1).label, '冷静一下');
  assert.equal(fresh.s.wechatTimeTags.value.at(-1).minutes, 90);
  for (const item of [...fresh.s.wechatTimeTags.value]) await fresh.s.deleteWechatTimeTag(item);
  const empty = harness(); empty.stored.set('wechat_time_tags', plain(fresh.stored.get('wechat_time_tags'))); await empty.s.loadWechatTimeTags();
  assert.equal(empty.s.wechatTimeTags.value.length, 0, '主动删空后不能重新塞回默认标签');
});
test('分钟校验与保存失败保留原标签、编辑草稿和剧情钟', async () => {
  const h = harness(); await h.s.loadWechatTimeTags(); h.s.editWechatTimeTag();
  for (const minutes of ['', 0, -15, 1.5, 'abc', Infinity]) {
    h.s.wechatTimeTagDraft.minutes = minutes; await h.s.saveWechatTimeTag();
    assert.equal(h.s.wechatTimeTags.value.length, 4); assert.ok(h.s.wechatTimeTagError.value);
  }
  h.s.wechatTimeTagDraft.minutes = 20; h.s.wechatTimeTagDraft.label = '等一会';
  h.c.setStoredValue = async () => { throw new Error('写入失败'); };
  await h.s.saveWechatTimeTag();
  assert.equal(h.s.wechatTimeTags.value.length, 4); assert.equal(h.s.wechatTimeTagEditing.value, true);
  assert.equal(h.s.wechatTimeTagDraft.label, '等一会'); assert.equal(h.s.wechatClockLabel.value, '2025-03-11 18:30:00');
  assert.equal(h.s.wechatTimeTagsSaving.value, false); assert.match(h.s.wechatTimeTagError.value, /保存失败/);
});
test('严格日历、闰年与跨年，不使用浏览器时区解析剧情日期', () => {
  const { T } = harness();
  assert.equal(T.format(T.parse('2024-02-29T23:59:01'), true), '2024-02-29 23:59:01');
  for (const bad of ['2023-02-29T09:00', '2024-13-01T12:00', '2024-01-01T24:00', '2024-01-01T00:60', '0000-01-01T00:00', '明天', '2024-01-01T00:00Z']) assert.equal(T.parse(bad), null, bad);
  const start = T.parse('2023-12-31 23:30');
  assert.equal(T.format(T.resolve({ delayMinutes: 60 }, start)), '2024-01-01 00:30');
  assert.equal(T.resolve({}, start), start);
  assert.equal(T.resolve({ delayMinutes: -1 }, start), start);
  assert.equal(T.resolve({ sendAt: '2020-01-01 09:00' }, start), start);
  assert.equal(T.resolve({ delayMinutes: Infinity }, start), start);
  const midnight = T.parse('2023-12-31 23:59:59');
  assert.equal(T.format(T.resolve({ type: 'sticker' }, midnight, 'assistant'), true), '2024-01-01 00:00:00');
});
test('连发 40 条逐条记秒，仍为一个上下文消息并按分钟分组', async () => {
  const h = harness(); h.s.wechatBurstMode.value = true; h.pick('2023-08-01T18:00:00');
  for (let i = 1; i <= 40; i++) await h.send(String(i));
  assert.equal(h.s.wechatSendAt.value, '');
  assert.equal(new Set(h.s.wechatTimeline.value.map(m => m.storyAt)).size, 40);
  assert.equal(h.s.wechatDisplayItems.value.filter(m => m.kind === 'day').length, 2);
  await h.s.requestWechatReplyNow();
  const history = h.requests[0].messages.slice(1);
  assert.equal(history.length, 1);
  assert.equal(countTimes(history[0].content), 2);
  assert.ok(history[0].content.endsWith('\n39\n40'));
});
test('同角色跨一小时依旧合并，从实际发送的上一条算间隔', async () => {
  const h = harness(); h.s.wechatBurstMode.value = true; h.pick('2023-08-01T18:00:00');
  await h.send('1'); await h.send('2'); h.s.advanceWechatSendTime(60); await h.send('3'); await h.send('4');
  await h.s.requestWechatReplyNow();
  const history = h.requests[0].messages.slice(1);
  assert.equal(history.length, 1);
  assert.equal(countTimes(history[0].content), 2);
  assert.match(history[0].content, /18:00:00】\n1\n2\n【发送时间：2023-08-01 19:00:02｜距上一条 1小时】\n3\n4$/);
  assert.equal(h.s.wechatDisplayItems.value.filter(m => m.kind === 'day').length, 2);
});
test('模型延迟回复使用精确时间，后续连发和玩家回应增加各自的用时', async () => {
  const h = harness({ messages: [{ type: 'text', content: '2', delayMinutes: 60 }, { type: 'text', content: '3' }] });
  h.pick('2023-08-01T18:00:00'); await h.send('1');
  assert.deepEqual(plain(h.s.wechatTimeline.value.map(m => h.T.format(m.storyAt, true))),
    ['2023-08-01 18:00:00', '2023-08-01 19:00:00', '2023-08-01 19:00:02']);
  h.s.wechatBurstMode.value = true; await h.send('4'); await h.s.requestWechatReplyNow();
  const text = h.requests[1].messages.slice(1).map(m => m.content).join('\n');
  assert.equal(countTimes(text), 2);
  assert.equal(h.s.wechatTimeline.value.find(m => m.content === '4').storyAt, h.T.parse('2023-08-01 19:00:06'));
});
test('晚于当前的绝对时间优先，重复或倒退的模型时间采用自动计时', () => {
  const h = harness(), p = h.c.window.RPHubWeChatProtocol;
  const messages = p.parseReply(JSON.stringify({ messages: [{ type: 'text', content: '2', sendAt: '2023-08-01 19:00', delayMinutes: 120 }, { type: 'sticker', content: '🙂', delayMinutes: 5 }] }));
  h.pick('2023-08-01T18:00'); h.s.pushWechatItem({ channel: 'wechat', role: 'user', type: 'text', content: '1' });
  const timed = h.s.resolveWechatReplyTimes(messages);
  assert.deepEqual(plain(timed.map(m => h.T.format(m.storyAt))), ['2023-08-01 19:00', '2023-08-01 19:05']);
  assert.equal(p.parseReply('{"messages":[{"content":"嗯","delayMinutes":-60}]}')[0].delayMinutes, undefined);
  const base = h.T.parse('2023-08-01 18:00:00');
  for (const timing of [{ sendAt: '2023-08-01 17:59:59' }, { sendAt: '2023-08-01 18:00:00' }, { delayMinutes: 0 }]) {
    assert.equal(h.T.resolve({ type: 'text', content: '嗯', ...timing }, base, 'user'), base + 4000);
  }
  assert.equal(h.T.resolve({ type: 'sticker', delayMinutes: 0.01 }, base, 'user'), base + 1000);
  assert.equal(h.T.resolve({ type: 'image', storyAt: base - 1000, delayMinutes: 60 }, base, 'user'), base + 5000);
});
test('即时往返按反应和字数错开，复制记录保留每条消息的秒数', async () => {
  const h = harness({ messages: [
    { type: 'text', content: '在吃饭' },
    { type: 'text', content: '没看手机', sendAt: '2025-03-11 18:35:04' },
    { type: 'text', content: '怎么啦' }
  ] });
  h.pick('2025-03-11T18:35:00'); await h.send('不理我？');
  h.s.wechatBurstMode.value = true;
  await h.send('明天'); await h.send('体育课，上星期老师说，要举办羽毛球双打比赛');
  const timeline = h.s.wechatTimeline.value;
  assert.deepEqual(plain(timeline.map(m => h.T.format(m.storyAt, true).slice(-8))),
    ['18:35:00', '18:35:04', '18:35:06', '18:35:08', '18:35:12', '18:35:19']);
  assert.equal(h.s.wechatDisplayItems.value.filter(m => m.kind === 'day').length, 1);
  assert.match(h.s.buildWechatTranscriptText(), /下午6:35:04\n在吃饭\n\n林晚 3\/11 下午6:35:06\n没看手机/);
});
test('一次提交的文字和附件共用发送时间，单独发送的附件继续计时', async () => {
  const h = harness(); h.s.wechatBurstMode.value = true;
  await h.send('上一条');
  h.s.wechatPendingImage.value = 'data:image/png;base64,fixture';
  h.s.wechatPendingDocument = { value: { id: 'file1' } };
  h.s.takeWechatPendingDocument = () => {
    h.s.wechatPendingDocument.value = null;
    return { type: 'document', document: { id: 'file1' } };
  };
  await h.send('看这个');
  h.s.wechatPendingImage.value = 'data:image/png;base64,another';
  await h.send('');
  assert.deepEqual(plain(h.s.wechatTimeline.value.map(m => [m.type, h.T.format(m.storyAt, true).slice(-8)])),
    [['text', '18:30:00'], ['text', '18:30:02'], ['image', '18:30:02'], ['document', '18:30:02'], ['image', '18:30:05']]);
});
test('空回不推进剧情钟，后续一小时联系保留沉默间隔', async () => {
  const h = harness({ messages: [], silence: { reason: 'upset', awareness: 'read', summary: '还在赌气' } });
  h.pick('2023-08-01T18:00'); await h.send('1');
  const first = h.s.wechatTimeline.value[0];
  assert.equal(first.replySilence.storyAt, first.storyAt);
  h.s.advanceWechatSendTime(60); await h.send('你现在还生气吗');
  assert.ok(h.requests[1].messages.some(m => m.content.includes('距离上次沉默的剧情间隔：1小时')));
  assert.equal(h.s.wechatTimeline.value.length, 2);
});
test('手动选择不提前推进；取消后恢复自动计时，倒退到同一分钟也保留草稿', async () => {
  const h = harness(); h.s.wechatBurstMode.value = true; h.pick('2023-08-01T18:00'); await h.send('1');
  h.s.advanceWechatSendTime(60);
  assert.equal(h.s.wechatClockLabel.value, '2023-08-01 18:00:00');
  h.s.resetWechatSendTime(); await h.send('2');
  assert.equal(h.s.wechatClockLabel.value, '2023-08-01 18:00:02');
  h.s.wechatSendAt.value = '2023-08-01T18:00:01'; await h.send('保留草稿');
  assert.equal(h.s.wechatInput.value, '保留草稿'); assert.equal(h.s.wechatTimeline.value.length, 2);
  h.pick('2023-08-01T18:00:02'); await h.send('指定当前秒');
  assert.equal(h.s.wechatTimeline.value.at(-1).storyAt, h.T.parse('2023-08-01 18:00:02'));
});
test('RP 首行完整公历时间自动继承；无年份、架空历法与正文提及不猜测', async () => {
  const h = harness();
  assert.equal(h.T.format(h.T.rpTime('【2023年08月01日 07时】\n她拿起手机')), '2023-08-01 07:00');
  for (const text of ['【第1日 07时】', '【承和三年八月初七 辰时】', '她说：明天是2023-08-01 07:00', '【2023年02月29日 07时】']) assert.equal(h.T.rpTime(text), null);
  h.s.chatHistory.value.push({ id: 'rp1', role: 'assistant', content: '【2023年08月01日 07时】\n她醒了' });
  await h.s.openWechat(); h.s.wechatBurstMode.value = true; await h.send('早');
  assert.equal(h.s.wechatClockLabel.value, '2023-08-01 07:00:00');
  h.s.chatHistory.value.push({ id: 'rp2', role: 'assistant', content: '**【2023年08月01日 星期二 09时】**\n她下课了' });
  await h.s.recordRpMessages(); await h.send('下课了吗');
  assert.equal(h.s.wechatClockLabel.value, '2023-08-01 09:00:00');
});
test('RP 公历首行补正星期，保留日期、时刻、加粗、思考与后续正文', () => {
  const { T } = harness();
  const body = '\r\n\r\n她拿起手机。\r\n【2025年03月24日 12时】';
  const cases = [
    ['【2025年03月23日 11时】', '【2025年03月23日 星期日 11时】', '2025-03-23 11:00'],
    ['【2025年03月24日（周三）08时】', '【2025年03月24日 星期一 08时】', '2025-03-24 08:00'],
    ['【2024-02-29 23:59 星期五】', '【2024-02-29 星期四 23:59】', '2024-02-29 23:59'],
    ['<cot>【2030年01月01日 22时】</cot>\r\n**【2025年03月23日 11时36分】**  ',
      '<cot>【2030年01月01日 22时】</cot>\r\n**【2025年03月23日 星期日 11时36分】**  ', '2025-03-23 11:36']
  ];
  for (const [source, expected, time] of cases) {
    const result = T.addRpWeekday(source + body);
    assert.equal(result, expected + body);
    assert.equal(T.addRpWeekday(result), result);
    assert.equal(T.format(T.rpTime(result)), time);
  }
  for (const first of ['【2025年02月29日 11时】', '【2025年03月23日 24时】', '【第2日 07时】',
    '【03月23日 11时】', '【承和三年八月初七 辰时】', '【星历317年04月12日 19时】',
    '她说：“【2025年03月23日 11时】”', '<think>【2025年03月23日 11时】</think>', '```text']) {
    assert.equal(T.addRpWeekday(first + body), first + body);
  }
});
test('首次旧现实记录可重新锚定到剧情日期，旧 ts 不重写', async () => {
  const h = harness(), ts = Date.now();
  h.s.wechatTimeline.value.push({ id: 'legacy', ts, channel: 'wechat', role: 'user', type: 'text', content: '旧记录' });
  h.s.wechatBurstMode.value = true; h.pick('2023-08-01T18:00'); await h.send('新剧情');
  assert.equal(h.s.wechatClockLabel.value, '2023-08-01 18:00:00');
  assert.equal(h.s.wechatTimeline.value[0].ts, ts); assert.equal(h.s.wechatTimeline.value[0].storyAt, undefined);
});

test('江拾中文开场在首次RP请求和微信中共用16:15，粗粒度后续时间不倒退', async () => {
  const h = harness();
  const card = JSON.parse(fs.readFileSync(path.join(ROOT, 'card/jiangshi/江拾.json'), 'utf8'));
  h.s.chatHistory.value.push({ id: 'opening', role: 'assistant', content: card.data.first_mes });
  assert.equal(h.s.wechatClockLabel.value, '2025-11-30 16:15:00');
  assert.match(h.s.buildRpStoryClockPrompt(), /2025-11-30 16:15/);
  assert.match(h.s.buildRpStoryClockPrompt(), /正文首行写完整公历时标【YYYY年MM月DD日 星期几 HH时MM分】/);
  await h.s.openWechat(); h.s.wechatBurstMode.value = true; await h.send('门口旁边就有饮水机');
  assert.equal(h.T.format(h.s.wechatTimeline.value.at(-1).storyAt), '2025-11-30 16:15');
  h.s.chatHistory.value.push({ id: 'later', role: 'assistant', content: '【十一月末 16时】\n她仍在门口。' });
  await h.s.recordRpMessages();
  assert.equal(h.s.wechatClockLabel.value, '2025-11-30 16:15:00');
  const start = h.T.parse('2025-11-30 16:15');
  assert.equal(h.T.format(h.T.rpTime('下午五点半，她拿起手机。', start)), '2025-11-30 17:30');
  assert.equal(h.T.format(h.T.rpTime('【第2日 07时】', start, start)), '2025-12-01 07:00');
  for (const text of ['她说：下午五点见', '明天下午五点见', '【承和三年八月初七 辰时】']) assert.equal(h.T.rpTime(text, start), null);
});
test('落库、重新打开和分支切换恢复各自剧情钟，待发送选择不串分支', async () => {
  const h = harness(); await h.s.openWechat(); h.s.wechatBurstMode.value = true; h.pick('2023-08-01T18:00'); await h.send('A');
  await h.s.closeWechat(); await h.s.openWechat();
  assert.equal(h.s.wechatClockLabel.value, '2023-08-01 18:00:00'); h.s.advanceWechatSendTime(60);
  await h.switchScope('b'); assert.equal(h.s.wechatSendAt.value, ''); h.pick('2025-01-01T09:00'); await h.send('B');
  await h.s.saveWechatTimelineNow(); await h.switchScope('a');
  assert.equal(h.s.wechatClockLabel.value, '2023-08-01 18:00:00');
  assert.equal(h.stored.get('wechat_timeline/b')[0].storyAt, h.T.parse('2025-01-01 09:00'));
});
test('RP 回灌、摘要素材和摘要保留窗口使用同样的合并时间标记', async () => {
  const h = harness(); await h.recap(); h.s.wechatBurstMode.value = true; h.pick('2023-08-01T18:00');
  await h.send('1'); await h.send('2'); h.s.advanceWechatSendTime(60); await h.send('3'); await h.send('4');
  const rp = h.s.appendWechatDigestToMessages([]).map(m => m.content).join('\n');
  assert.equal(countTimes(rp), 2); assert.ok(rp.includes('距上一条 1小时'));
  assert.equal(countTimes(h.s.buildRecapMaterial(0, 4).join('\n')), 2);
  h.s.storyRecap.value = { text: '此前聊天', coversThroughTurn: 0, coversWechatCount: 4, keepRPTurns: 0, keepWechatCount: 2 };
  const recent = h.s.buildRecapRecentWechatText();
  assert.equal(countTimes(recent), 1); assert.ok(recent.includes('19:00:02')); assert.ok(!recent.includes('18:00:00'));
});
test('同一分钟内的混合媒体连发仅开头一个时间头，首次多模态内容也有时间', async () => {
  const h = harness(); h.s.wechatBurstMode.value = true; h.pick('2023-08-01T18:00');
  h.s.wechatDocumentRecordText = () => '[文件] 笔记.txt';
  h.s.pushWechatItem({ channel: 'wechat', role: 'user', type: 'image', content: 'data:image/png;base64,fixture' });
  h.s.pushWechatItem({ channel: 'wechat', role: 'user', type: 'document', content: '' });
  h.s.pushWechatItem({ channel: 'wechat', role: 'user', type: 'sticker', content: '🙂' });
  await h.s.requestWechatReplyNow();
  const history = h.requests[0].messages.slice(1);
  assert.equal(countTimes(JSON.stringify(history)), 1); assert.equal(history.length, 2);
  assert.equal(history[0].content[0].type, 'text'); assert.equal(history[0].content[1].type, 'image_url');
});
