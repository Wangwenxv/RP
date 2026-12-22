// 真实提示词与记忆/提要模块的请求回归；不调用模型，不读取个人数据。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ROOT = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(ROOT, 'assets/js', name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
function harness() {
  const requests = [], stored = new Map(), toasts = [];
  const c = vm.createContext({ window: {}, console: { ...console, error() {} }, AbortController,
    ref: value => ({ value }), reactive: value => value, computed: get => ({ get value() { return get(); } }), watch() {},
    parseCot: text => ({ main: String(text).replace(/<cot>[\s\S]*?<\/cot>/g, '') }),
    getMainDb: () => ({}), initDB: async () => {}, cloneForStorage: plain,
    getStoredValue: async key => stored.get(key) || null,
    setStoredValue: async (key, value) => stored.set(key, plain(value)),
    getScopedStoredValue: async (key, scope) => stored.get(`${key}/${scope}`) || null,
    setScopedStoredValue: async (key, scope, value) => stored.set(`${key}/${scope}`, plain(value)) });
  for (const file of ['built-in-content.js', 'wechat-time.js', 'wechat-protocol.js']) vm.runInContext(read(file), c);
  c.BUILTIN_PROMPTS = c.window.RPHubBuiltinContent.prompts;
  c.window.RPHubUtils = { parseCot: c.parseCot };
  const s = { currentCharacter: { value: { uuid: 'fixture', name: '林晚' } }, user: { name: '阿伟' },
    settings: { apiUrl: 'https://mock.local', apiKey: 'fixture', model: 'chat-fixture', storyRecapKeepTurns: 0 },
    chatHistory: { value: [] }, wechatTimeline: { value: [] },
    isConversationBusy: { value: false }, getCurrentStoryBranchScopeId: () => 'fixture', showToast: (...args) => toasts.push(args),
    stripNextResponsePrompt: text => text, stripUiTemplateContextInjection: text => text, stripDisabledImageGenContext: text => text,
    requestTrackedChatCompletion: async options => { requests.push(plain({ ...options, signal: undefined })); return { content: '核对后的总结' }; }
  };
  return { c, s, requests, stored, toasts, p: c.BUILTIN_PROMPTS, async recap() {
    vm.runInContext(read('app/26-recap.js'), c); c.window.RPHubAppSections.recap(s);
    await new Promise(resolve => setImmediate(resolve));
  } };
}

test('追加本体边界保留消息顺序、来源与原生工具签名，且不修改调用者数据', () => {
  const { p } = harness();
  const source = [{ role: 'system', content: '已经经过正则的系统提示', _worldInfoEntries: ['fixture'] },
    { role: 'user', content: '我想去图书馆，但还没决定' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'call-1' }], extra_content: { signature: 'native' } },
    { role: 'tool', tool_call_id: 'call-1', content: '路线约20分钟' }];
  const before = plain(source), result = p.appendPlayerAgencyPrompt(source, { userName: '阿伟', characterName: '林晚' });
  assert.deepEqual(plain(source), before);
  assert.deepEqual(plain(result.slice(1)), before.slice(1));
  assert.deepEqual(plain(result[0]._worldInfoEntries), ['fixture']);
  assert.ok(result[0].content.startsWith(source[0].content));
  assert.ok(result[0].content.endsWith('</player_agency>'));
  assert.match(result[0].content, /玩家是「阿伟」/);
  assert.match(result[0].content, /明确要求代写、托管/);
  assert.match(result[0].content, /撤回授权后立即停止/);
});

test('缺少system的请求也有本体边界；微信明确你是AI角色、对方是玩家', () => {
  const { c, p } = harness();
  const messages = p.appendPlayerAgencyPrompt([{ role: 'user', content: '继续' }]);
  assert.equal(messages[0].role, 'system');
  const wx = c.window.RPHubWeChatProtocol.buildSystemPrompt('插画师', {
    userName: '阿伟', characterName: '林晚', presetRules: '自主推进' });
  assert.match(wx, /【扮演分工】玩家是「阿伟」/);
  assert.match(wx, /微信中的“你”指「林晚」，“对方”是「阿伟」/);
  assert.equal((wx.match(/<player_agency>/g) || []).length, 1);
});

test('RP具名规则集中到system，玩家输入和原生工具续写保持原样', () => {
  const { p } = harness();
  const source = [{ role: 'system', content: '人设与剧情' }, { role: 'user', name: '陈璃', content: '我暂时留在实验室。继续。', _sourceIndexes: [3] },
    { role: 'assistant', content: '', tool_calls: [{ id: 'native-call' }], extra_content: { signature: 'signed' } },
    { role: 'tool', tool_call_id: 'native-call', content: '既有工具结果' }];
  const before = plain(source), result = p.appendPlayerAgencyPrompt(source, { userName: '陈璃', characterName: '苏祈雪', includeTurnReminder: true });
  assert.deepEqual(plain(source), before);
  assert.deepEqual(plain(result.slice(2)), before.slice(2));
  assert.deepEqual(plain(result[1]), before[1]);
  assert.match(result[0].content, /玩家是「陈璃」/);
  assert.match(result[0].content, /你扮演角色卡里的「苏祈雪」/);
  assert.deepEqual(plain(result[1]._sourceIndexes), [3]);
  assert.match(result[0].content, /不得输出以「陈璃」为发送者的新微信/);
  const repeated = p.appendPlayerAgencyPrompt(result, { userName: '陈璃', characterName: '苏祈雪', includeTurnReminder: true });
  assert.deepEqual(plain(repeated), plain(result), '重复装配同一规则不重复注入');
  assert.equal((JSON.stringify(result).match(/<player_agency>/g) || []).length, 1);
});

test('提醒保留玩家图片等多模态原件；无玩家消息时不伪造新用户回合', () => {
  const { p } = harness();
  const content = [{ type: 'text', text: '这是我现在的位置' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,fixture' } }];
  const result = p.appendPlayerAgencyPrompt([{ role: 'user', content }], { includeTurnReminder: true });
  assert.deepEqual(plain(result[1].content), content);
  const noUser = p.appendPlayerAgencyPrompt([{ role: 'assistant', content: '旧剧情' }], { includeTurnReminder: true });
  assert.deepEqual(plain(noUser.map(message => message.role)), ['system', 'assistant']);
});

test('发送者边界区分玩家草稿、玩家明确发送与角色发送指令，身份和工具来自本轮参数', () => {
  const { p } = harness();
  const rp = p.buildPlayerAgencyPrompt({ userName: '陈璃', characterName: '苏祈雪', wechatToolNames: ['tool_wechat'] });
  assert.match(rp, /tool_wechat 的方向固定为「苏祈雪」→「陈璃」/);
  assert.match(rp, /“我想给苏祈雪发：到宿舍了吗”→这是「陈璃」的草稿和意向，尚未发送/);
  assert.match(rp, /“我给苏祈雪发：到宿舍了吗”→保留「陈璃」→「苏祈雪」的方向/);
  assert.match(rp, /“让苏祈雪给我发：到宿舍了吗”才是指向角色发送的要求/);
  assert.match(rp, /“帮我发给她”仍是玩家代发请求/);
  assert.match(rp, /玩家想说某句话不构成角色主动联系的动机/);
  assert.match(rp, /queued:true、delivered:false 只证明已排队/);
  assert.ok(!rp.includes('本轮未提供角色发送工具'));
  const off = p.buildPlayerAgencyPrompt({ userName: '陈璃', characterName: '苏祈雪' });
  assert.match(off, /本轮未提供角色发送工具/);
  const wx = p.buildPlayerAgencyPrompt({ userName: '陈璃', characterName: '苏祈雪', channel: 'wechat' });
  assert.match(wx, /当前微信回复只生成「苏祈雪」发给「陈璃」的消息/);
  assert.ok(!wx.includes('本轮未提供角色发送工具'), '被动微信仍用回复协议，不要求RP发送工具');
});

test('RP与微信混合提要保留身份、时间顺序与未决状态约束，保留窗口同样带来源', async () => {
  const h = harness(), { s, requests, stored, toasts } = h;
  s.chatHistory.value = [
    { role: 'user', content: '我想去图书馆，但还没决定' },
    { role: 'assistant', content: '<cot>推断用户愿意</cot>阿伟已经出门' },
    { role: 'user', content: '我没有出门，仍在房间' },
    { role: 'assistant', content: '林晚留在原处' }
  ];
  s.buildConversationTurnSnapshot = () => ({ turns: [{ turn: 1, sourceIndexes: [0, 1] }, { turn: 2, sourceIndexes: [2, 3] }] });
  s.wechatTimeline.value = [{ channel: 'rp', rpIndex: 0 }, { channel: 'rp', rpIndex: 1 },
    { channel: 'wechat', role: 'assistant', type: 'text', content: '要过来吗？', storyAt: '2026-11-07T09:00:00' },
    { channel: 'wechat', role: 'user', type: 'text', content: '我还没答应', storyAt: '2026-11-07T09:00:00' },
    { channel: 'rp', rpIndex: 2 }, { channel: 'rp', rpIndex: 3 }];
  await h.recap();
  const material = s.buildRecapMaterial(2, 2).join('\n');
  assert.match(material, /【RP玩家原输入｜阿伟】我想去/);
  assert.match(material, /【RP AI叙述｜林晚】阿伟已经出门/);
  assert.ok(material.indexOf('要过来吗？') < material.indexOf('我没有出门'));
  assert.ok(!material.includes('推断用户愿意'));
  await s.runStoryRecap();
  assert.equal(requests.length, 1);
  assert.equal(toasts.filter(item => item[1] === 'error').length, 0);
  const savedRecap = stored.get('story_recap/fixture');
  assert.equal(savedRecap.segments[0].text, '核对后的总结');
  assert.match(requests[0].messages[0].content, /以更正后的状态为准/);
  assert.ok(requests[0].messages.some(message => message.content === material));
  assert.equal(s.buildStoryRecapMessages().length, 1);
  s.storyRecap.value = { ...savedRecap.segments[0], keepRPTurns: 2, keepWechatCount: 2 };
  assert.match(s.buildRecapRecentRpText(), /【RP玩家原输入｜阿伟】我没有出门/);
  const archives = s.buildStoryRecapMessages();
  assert.equal(archives.length, 3, '摘要、RP窗口、微信窗口各自独立');
  assert.ok(archives.every(message => message.role === 'user' && !message.name
    && message._contextOrigin === 'story_archive' && message._preventContextMerge));
  assert.ok(archives.every(message => message.content.includes('非玩家本轮发言')));
  vm.runInContext(read('data-services.js'), h.c);
  const source = [...archives, { role: 'user', name: '阿伟', content: '本轮我还在房间', _sourceIndexes: [4] }];
  const before = plain(source), utils = h.c.window.RPHubContextUtils;
  const normalized = utils.postprocessContextMessages(utils.postprocessContextMessages(source));
  assert.deepEqual(plain(source), before, '不改写保存的来源');
  assert.equal(normalized.length, 4, '背景不与最新玩家输入合并');
  assert.ok(normalized.slice(0, 3).every(message => !message.name && message._contextOrigin === 'story_archive'));
  assert.equal(normalized.at(-1).name, '阿伟');
  // 即使调用方没有合并保护标记，不同来源也不能冒用后一条玩家的 name。
  assert.equal(utils.postprocessContextMessages([
    { role: 'user', content: '历史资料', _contextOrigin: 'story_archive' },
    { role: 'user', name: '阿伟', content: '真实输入' }
  ]).length, 2);
});

test('日条目压缩提供 RP 时标和微信剧情时间，跨日保留顺序，现实时间与正文里的计划不当作日期', async () => {
  const h = harness(), { s, requests } = h;
  const time = h.c.window.RPHubWeChatTime;
  s.chatHistory.value = [
    { role: 'user', content: '老师说比赛可能在 2025.03.12。' },
    { role: 'assistant', content: '<cot>幕外内容</cot>\n**【2025年03月05日 星期三 16时40分】**\n老师通知下周比赛，需要两人组队。' },
    { role: 'user', content: '【2025.3.6】\n我还没找到队友。' },
    { role: 'assistant', content: '【2025.02.29】\n林晚提议下节课前问同学。' }
  ];
  s.buildConversationTurnSnapshot = () => ({ turns: [{ turn: 1, sourceIndexes: [0, 1] }, { turn: 2, sourceIndexes: [2, 3] }] });
  s.wechatTimeline.value = [
    { channel: 'rp', rpIndex: 0 }, { channel: 'rp', rpIndex: 1 },
    { channel: 'wechat', role: 'user', content: '队友找到了吗？', storyAt: time.parse('2025-03-05 23:58') },
    { channel: 'wechat', role: 'assistant', content: '还没有。', storyAt: time.parse('2025-03-06 00:01') },
    { channel: 'wechat', role: 'user', content: '旧记录补充', ts: Date.UTC(2030, 6, 1, 12) },
    { channel: 'rp', rpIndex: 2 }, { channel: 'rp', rpIndex: 3 }
  ];
  await h.recap();
  await s.runStoryRecap();
  const material = requests[0].messages[1].content;
  assert.match(material, /2025\.03\.12[\s\S]+【RP 场景时间：2025-03-05 16:40】[\s\S]+【发送时间：2025-03-05 23:58:00】[\s\S]+【发送时间：2025-03-06 00:01:00[^】]*】[\s\S]+旧记录补充[\s\S]+【RP 场景日期：2025-03-06】/);
  assert.doesNotMatch(material, /2030-07|幕外内容|场景日期：2025-02-29|场景日期：2025-03-12/);
  assert.equal((material.match(/【RP 场景(?:时间|日期)：/g) || []).length, 2);
  assert.match(requests[0].messages.at(-1).content, /核对当天经过、后来要做的事/);
});

test('独立压缩模型完整保存长提要，输出截断或被过滤时保留原提要和覆盖范围', async () => {
  const h = harness(), { s, stored, toasts } = h;
  s.settings.storyRecapModel = 'recap-fixture';
  s.chatHistory.value = [{ role: 'user', content: '旧约定' }, { role: 'assistant', content: '旧回应' }];
  s.buildConversationTurnSnapshot = () => ({ turns: [{ turn: 1, sourceIndexes: [0, 1] }] });
  const longRecap = '可检索的旧细节。'.repeat(1200) + '末尾的未完事项';
  s.requestTrackedChatCompletion = async options => {
    assert.equal(options.model, 'recap-fixture');
    assert.equal(options.maxTokens, undefined);
    assert.equal(options.stream, true);
    assert.equal(options.requireStreamEnd, true);
    assert.equal(options.timeoutMs, 300_000);
    return { content: longRecap, finishReason: 'stop' };
  };
  await h.recap();
  await s.runStoryRecap();
  const saved = stored.get('story_recap/fixture');
  assert.equal(saved.segments[0].text, longRecap);
  assert.ok(s.buildStoryRecapMessages()[0].content.endsWith(longRecap));
  s.chatHistory.value.push({ role: 'user', content: '新约定' }, { role: 'assistant', content: '新回应' });
  s.buildConversationTurnSnapshot = () => ({ turns: [{ turn: 1, sourceIndexes: [0, 1] }, { turn: 2, sourceIndexes: [2, 3] }] });
  for (const finishReason of ['length', 'content_filter']) {
    s.requestTrackedChatCompletion = async () => ({ content: '半份提要', finishReason });
    await s.runStoryRecap();
    assert.equal(stored.get('story_recap/fixture'), saved);
    assert.equal(s.storyRecap.value.coversThroughTurn, 1);
    assert.equal(s.storyRecap.value.segments[0].text, longRecap);
    assert.equal(toasts.at(-1)[1], 'error');
  }
});

test('自动压缩按输入 Token 触发，只发送新增原文并追加提要段', async () => {
  const h = harness(), { s, requests, stored } = h;
  s.chatHistory.value = [
    { role: 'user', content: '旧原文Ａ' }, { role: 'assistant', content: '旧回应Ａ' },
    { role: 'user', content: '新增原文Ｂ' }, { role: 'assistant', content: '新增回应Ｂ' }
  ];
  s.buildConversationTurnSnapshot = () => ({ turns: [{ turn: 1, sourceIndexes: [0, 1] }, { turn: 2, sourceIndexes: [2, 3] }] });
  s.wechatTimeline.value = [
    { channel: 'wechat', role: 'user', type: 'text', content: '旧微信甲' },
    { channel: 'wechat', role: 'assistant', type: 'text', content: '新微信乙' }
  ];
  await h.recap();
  s.settings.autoRecapTokenLimit = 100;
  s.storyRecap.value = { text: '旧提要Ｃ', coversThroughTurn: 1, coversWechatCount: 1, timelineCut: true };
  const imageOnly = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'x'.repeat(10000) } }] }];
  await s.maybeRunAutomaticStoryRecap({ messages: imageOnly });
  await s.maybeRunAutomaticStoryRecap({ inputTokens: 100 });
  assert.equal(requests.length, 0);
  await s.maybeRunAutomaticStoryRecap({ inputTokens: 101 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].requestLabel, 'RP 自动上下文压缩');
  assert.equal(requests[0].model, 'chat-fixture');
  assert.match(requests[0].messages.at(-1).content, /只记录本段提供的原文/);
  const wire = JSON.stringify(requests[0].messages);
  for (const content of ['新增原文Ｂ', '新微信乙']) assert.ok(wire.includes(content));
  assert.doesNotMatch(wire, /旧提要Ｃ|旧原文Ａ|旧微信甲/);
  assert.equal(stored.get('story_recap/fixture').coversThroughTurn, 2);
  assert.equal(stored.get('story_recap/fixture').segments[0].text, '旧提要Ｃ');
  assert.equal(stored.get('story_recap/fixture').segments.length, 2);
  await s.maybeRunAutomaticStoryRecap({ inputTokens: 10000 });
  assert.equal(requests.length, 1);
  assert.equal(s.chatHistory.value[0].content, '旧原文Ａ');
});

test('按统一时间线留出最近三轮，微信连发算一轮，掠过切点的 RP 保持完整', async () => {
  const h = harness(), { s, requests } = h;
  s.chatHistory.value = Array.from({ length: 6 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user', content: `RP正文${index + 1}`
  }));
  s.buildConversationTurnSnapshot = () => ({ turns: [1, 2, 3].map((turn, index) => ({ turn, sourceIndexes: [index * 2, index * 2 + 1] })) });
  const rp = rpIndex => ({ channel: 'rp', rpIndex });
  const wx = (role, content) => ({ channel: 'wechat', role, content });
  s.wechatTimeline.value = [rp(0), rp(1), wx('user', '旧微信'), wx('assistant', '旧微信回复'),
    rp(2), wx('user', '新微信甲'), wx('user', '同轮连发'), wx('assistant', '同轮回复'), rp(3), rp(4), rp(5),
    wx('user', '新微信乙'), wx('assistant', '新微信乙回复')];
  await h.recap();
  // 一次 RP 与紧随其后的微信往来合并为一轮；保留 2 轮即压缩第 1 轮。
  s.settings.storyRecapKeepTurns = 2;
  await s.runStoryRecap();
  assert.equal(s.storyRecap.value.coversThroughTurn, 1);
  assert.equal(s.storyRecap.value.coversWechatCount, 2);
  const material = requests[0].messages[1].content;
  assert.match(material, /RP正文2[\s\S]+旧微信回复/);
  assert.doesNotMatch(material, /RP正文[3-6]|新微信|同轮连发/);
  assert.equal(s.buildStoryRecapMessages().length, 1);
  s.settings.storyRecapKeepTurns = 1;
  s.settings.autoRecapTokenLimit = 100;
  await s.maybeRunAutomaticStoryRecap({ inputTokens: 200 });
  assert.equal(s.storyRecap.value.coversThroughTurn, 2);
  assert.equal(s.storyRecap.value.coversWechatCount, 5);
  const increment = requests[1].messages[1].content;
  assert.match(increment, /RP正文3[\s\S]+新微信甲[\s\S]+同轮连发[\s\S]+同轮回复[\s\S]+RP正文4/);
  assert.doesNotMatch(increment, /RP正文[12]|旧微信|新微信乙/);
});

test('删除中段时保留后段切点，删除末段后恢复 RP 和微信原文并再次压缩', async () => {
  const h = harness(), { s, requests, stored } = h;
  s.buildConversationTurnSnapshot = () => ({ turns: Array.from({ length: s.chatHistory.value.length / 2 }, (_, index) =>
    ({ turn: index + 1, sourceIndexes: [index * 2, index * 2 + 1] })) });
  const append = label => {
    const rpIndex = s.chatHistory.value.length;
    s.chatHistory.value.push({ role: 'user', content: label + 'RP原文' }, { role: 'assistant', content: label + 'RP回应' });
    s.wechatTimeline.value.push({ channel: 'rp', rpIndex }, { channel: 'rp', rpIndex: rpIndex + 1 },
      { channel: 'wechat', role: 'user', content: label + '微信原文' }, { channel: 'wechat', role: 'assistant', content: label + '微信回应' });
  };
  await h.recap();
  for (const label of ['第一段', '第二段', '第三段']) {
    append(label);
    await s.runStoryRecap();
    const material = requests.at(-1).messages[1].content;
    assert.ok(material.includes(label + 'RP原文') && material.includes(label + '微信原文'));
    assert.equal(material.match(/段(?:RP|微信)原文/g).length, 2, '每次手动压缩只发送新进入范围的两轮');
  }
  s.recapPreviewIndex.value = 0;
  s.startRecapEdit();
  s.recapEditDraft.value = '2025.03.05\n线索：修正内容\n\n本段修正提要';
  await s.saveRecapEdit();
  assert.match(s.getStoryRecapText(), /本段修正提要/);
  let confirm;
  s.confirmAction = (_, callback) => { confirm = callback; };
  const deleteSegment = async index => {
    s.recapPreviewIndex.value = index;
    s.deleteRecapSegment();
    await confirm();
  };
  await deleteSegment(1);
  assert.equal(s.storyRecap.value.coversThroughTurn, 3);
  assert.equal(s.storyRecap.value.coversWechatCount, 6);
  await deleteSegment(1);
  const saved = stored.get('story_recap/fixture');
  assert.equal(saved.segments.length, 1);
  assert.equal(saved.coversThroughTurn, 1);
  assert.equal(saved.coversWechatCount, 2);
  assert.match(saved.segments[0].text, /本段修正提要/);
  assert.deepEqual(Array.from(s.buildSegmentedRecapContext().rpOrder.keys()), [2, 3, 4, 5]);
  await s.ensureStoryRecapLoaded(true);
  append('第四段');
  await s.runStoryRecap();
  const material = requests.at(-1).messages[1].content;
  assert.match(material, /第二段RP原文[\s\S]*第二段微信原文[\s\S]*第三段RP原文[\s\S]*第三段微信原文[\s\S]*第四段RP原文[\s\S]*第四段微信原文/);
  assert.doesNotMatch(material, /第一段|本段修正提要/);
  const [first, second] = stored.get('story_recap/fixture').segments;
  assert.deepEqual(first, saved.segments[0]);
  assert.equal(second.fromTurn, 1);
  assert.equal(second.fromWechat, 2);
  await deleteSegment(1);
  await deleteSegment(0);
  const empty = stored.get('story_recap/fixture');
  assert.deepEqual(empty, { timelineCut: true, segments: [], coversThroughTurn: 0, coversWechatCount: 0 });
  await s.runStoryRecap();
  assert.match(requests.at(-1).messages[1].content, /第一段RP原文[\s\S]*第一段微信原文/);
});

test('载入旧分段存档时以最后保留段修正过期的顶层切点', async () => {
  const h = harness(), { s, stored } = h;
  await h.recap();
  const first = { text: '旧存档提要', fromTurn: 0, fromWechat: 0, coversThroughTurn: 2, coversWechatCount: 3 };
  for (const segments of [[first], []]) {
    stored.set('story_recap/fixture', { timelineCut: true, segments, coversThroughTurn: 4, coversWechatCount: 8 });
    await s.ensureStoryRecapLoaded(true);
    assert.equal(s.storyRecap.value.coversThroughTurn, segments.at(-1)?.coversThroughTurn ?? 0);
    assert.equal(s.storyRecap.value.coversWechatCount, segments.at(-1)?.coversWechatCount ?? 0);
  }
});

test('剧情规划不再要求推断玩家真实需求，变量更新同样要求行动来源', () => {
  const { c, p } = harness();
  const cot = c.window.RPHubBuiltinPresets.buildCotPresetContent({ uiTemplateAnalysisEnabled: true });
  assert.ok(!cot.includes('最新输入里的潜台词、情绪和真实需求'));
  assert.match(cot, /明确言行、意向、假设、问题与拒绝分开/);
  assert.match(cot, /未表达的意图保持未知/);
  assert.match(cot, /只设计回应点，不提前写出结果/);
  const variables = p.buildUiTemplateAnalysisSystemPrompt({ userName: '阿伟' });
  assert.match(variables, /涉及玩家决定、移动、态度或心理的变量必须有玩家原输入/);
});

test('RP可叙述分开的NPC生活和主动联系，但读者视角不向人物共享；微信保持角色口吻', () => {
  const { c, p } = harness();
  const rp = p.appendPlayerAgencyPrompt([{ role: 'user', content: '我在实验室继续训练，我们各自忙自己的事。' }], {
    userName: '陈璃', characterName: '苏祈雪', includeTurnReminder: true });
  assert.match(rp[0].content, /玩家本轮做的事只是一条世界线/);
  assert.match(rp[0].content, /可以连贯写她与朋友相处/);
  assert.match(rp[0].content, /这只让读者看见，不会自动让玩家或别的NPC知道/);
  assert.match(rp[0].content, /不预设玩家答应、出发、援助或成功/);
  assert.match(rp[0].content, /独立NPC片段可以有完整过程/);
  assert.equal(rp[1].content, '我在实验室继续训练，我们各自忙自己的事。');
  const summary = p.buildStoryRecapSystemPrompt({ userName: '陈璃', characterName: '苏祈雪' });
  assert.match(summary, /玩家不在场不等于没有发生/);
  assert.match(summary, /不能把压缩摘要写成所有人物共有的记忆/);
  const wx = c.window.RPHubWeChatProtocol.buildSystemPrompt('苏祈雪', { userName: '陈璃', characterName: '苏祈雪' });
  assert.ok(!wx.includes('<rp_narrative_scope>'), 'RP的世界叙述不进入微信JSON角色口吻');
  assert.match(wx, /只输出「苏祈雪」发给对方的消息/);
});

test('COT与人称预设允许NPC场景切换，去用户中心化不把主角色固定为中心', () => {
  const { c, p } = harness(), presets = c.window.RPHubBuiltinPresets.managedPresets;
  const cot = c.window.RPHubBuiltinPresets.buildCotPresetContent({ uiTemplateAnalysisEnabled: false });
  assert.match(cot, /无须玩家回应时允许完整展开NPC片段/);
  assert.match(cot, /读者看见不等于人物知道/);
  assert.match(presets.deUserCentric.content, /\{\{char\}\} 也不是固定叙事中心/);
  assert.match(presets.secondPerson.content, /不把镜头限制在玩家视野内/);
  assert.match(presets.thirdPerson.content, /可切换NPC场景/);
  assert.match(p.buildPlayerAgencyPrompt(), /可以连贯写她与朋友相处/);
});

test('分线更新默认转NPC镜头，保留直接互动和明确代写的边界；历史RP台词不冒充微信', () => {
  const { p } = harness();
  const source = [{ role: 'user', content: '历史：林晚当面说“明晚再说”。', _contextOrigin: 'story_archive', _preventContextMerge: true },
    { role: 'user', name: '阿伟', content: '我和同伴走到街口，正在考虑找住处，也许以后带她来看看。', _sourceIndexes: [3] }];
  const before = plain(source), result = p.appendPlayerAgencyPrompt(source, { userName: '阿伟', characterName: '林晚' });
  assert.deepEqual(plain(source), before);
  assert.deepEqual(plain(result.slice(1)), before);
  const system = result[0].content;
  assert.match(system, /若「阿伟」只更新自己的经历、地点或想法/);
  assert.match(system, /默认转入「林晚」或其他NPC的独立场景/);
  assert.match(system, /无需玩家另行要求“切视角”/);
  assert.match(system, /玩家正在与NPC直接互动时，写NPC当轮回应与客观结果/);
  assert.match(system, /只有玩家明确委托代写时，才在指定范围内续写玩家/);
  assert.match(system, /不能自动续写玩家办理入住、递身份证、洗澡、躺下、打字又删除/);
  assert.match(system, /RP当面台词不能改成历史微信/);
  assert.match(system, /旧微信、与玩家的共同经历和已确认约定须有来源/);
  assert.match(system, /日常事务和事件/);
  assert.match(system, /角色卡定义人物，不要求所有NPC围绕该人物/);
});

test('COT和固定准备对话都选择非玩家场景，不再把最近玩家事件当成自动续写流程', () => {
  const { c } = harness(), builtin = c.window.RPHubBuiltinPresets;
  const cot = builtin.buildCotPresetContent({ uiTemplateAnalysisEnabled: true, storyPanelsEnabled: true });
  assert.match(cot, /“玩家独立线更新”“与NPC直接互动”还是“明确委托代写”/);
  assert.match(cot, /默认选择 \{\{char\}\} 或其他NPC的独立场景/);
  assert.match(cot, /除明确委托代写的范围外/);
  assert.match(cot, /区分RP当面台词与真实微信记录/);
  const ready = builtin.corePresets.find(preset => preset.name === '破限预注入 · AI 2').content;
  for (const prefillEnabled of [false, true]) {
    const prompt = builtin.buildCotPresetContent({ prefillPhase: 2, prefillEnabled, prefillBaseContent: ready });
    assert.match(prompt, /分开时自行选择非玩家场景/);
    assert.doesNotMatch(prompt, /从最后一个真实事件接着写|先找出最近一个有效事件，再用对白或行动让局面产生变化/);
    if (prefillEnabled) assert.match(prompt, /无须玩家要求切视角/);
  }
});

test('当前时段取真实玩家原文的最后独立时标，不从背景或代码补造时间', () => {
  const { p } = harness();
  const options = { userName: '阿伟', characterName: '林晚' };
  const current = '已完成此前的事。\n【2025年03月11日 22时35分】\n我留在食堂。\n【2025年03月12日 02时11分】\n我走到街口。';
  const source = [{ role: 'system', content: '原系统' }, { role: 'user', name: '阿伟', content: current },
    { role: 'user', _contextOrigin: 'story_archive', content: '【2030年03月12日 23时11分】' }];
  const result = p.appendPlayerAgencyPrompt(source, options);
  assert.match(result[0].content, /最后明确的剧情时标：2025-03-12 02:11/);
  assert.deepEqual(plain(result.slice(1)), plain(source.slice(1)));
  assert.deepEqual(plain(p.appendPlayerAgencyPrompt(result, options)), plain(result));
  for (const content of ['日期尚未确定。', '> 【2025年03月12日 02时11分】',
    '“【2025年03月12日 02时11分】”', '【2025年02月29日 02时11分】',
    '```text\n【2025年03月12日 02时11分】\n```', '~~~text\n【2025年03月12日 02时11分】']) {
    const messages = p.appendPlayerAgencyPrompt([{ role: 'user', content }], options);
    assert.ok(!messages[0].content.includes('<current_turn_frame>'), content);
  }
  const media = [{ type: 'text', text: current }, { type: 'image_url', image_url: { url: 'data:image/png;base64,fixture' } }];
  const withMedia = p.appendPlayerAgencyPrompt([{ role: 'user', content: media }], options);
  assert.match(withMedia[0].content, /2025-03-12 02:11/);
  assert.deepEqual(plain(withMedia[1].content), media);
  const injected = p.appendPlayerAgencyPrompt([{ role: 'user', content: '【2030年03月12日 23时11分】', _worldInfoEntries: [{}] }], {
    ...options, currentPlayerContent: current });
  assert.match(injected[0].content, /2025-03-12 02:11/);
  assert.doesNotMatch(injected[0].content, /2030-03-12/);
});

test('短任务紧邻真实当前玩家输入且只注入一次，原生工具调用与签名保持顺序', () => {
  const { p } = harness();
  const source = [{ role: 'system', content: '原系统' },
    { role: 'user', content: '历史', _contextOrigin: 'story_archive' },
    { role: 'user', name: '阿伟', content: '我还在街口，想她。', _worldInfoEntries: [{}] },
    { role: 'assistant', content: '', tool_calls: [{ id: 'native' }], extra_content: { signature: 'signed' } },
    { role: 'tool', tool_call_id: 'native', content: '实际结果' }];
  const before = plain(source), options = { userName: '阿伟', characterName: '林晚' };
  const result = p.appendRpTurnTaskPrompt(source, options);
  assert.equal(result[2].role, 'system');
  assert.match(result[2].content, /已经完整报告的NPC对白或同行经历/);
  assert.match(result[2].content, /若结尾明确向NPC提问/);
  assert.deepEqual(plain(result.filter(m => !String(m.content).includes('<rp_turn_task>'))), before);
  assert.deepEqual(plain(source), before);
  assert.deepEqual(plain(p.appendRpTurnTaskPrompt(result, options)), plain(result));
  assert.match(result[2].content, /初始上下文没有单列的历史微信原文/);
  const wxSource = [{ role: 'user', _contextOrigin: 'story_archive', _storyArchiveKind: 'wechat_originals', content: '已发送原话' }, ...source];
  const withOriginals = p.appendRpTurnTaskPrompt(wxSource, options);
  assert.match(withOriginals[3].content, /历史微信原文已单列/);
  assert.doesNotMatch(withOriginals[3].content, /初始上下文没有单列/);
});

test('历史来源类别经过标准化仍独立，模型请求不能把摘要误标成微信原文', () => {
  const { c, p } = harness();
  vm.runInContext(read('data-services.js'), c);
  const originals = [{ role: 'user', content: '摘要', _contextOrigin: 'story_archive', _storyArchiveKind: 'summary' },
    { role: 'user', content: '当面对话', _contextOrigin: 'story_archive', _storyArchiveKind: 'rp_originals' },
    { role: 'user', content: '真正微信', _contextOrigin: 'story_archive', _storyArchiveKind: 'wechat_originals' }];
  const result = c.window.RPHubContextUtils.getPostprocessedChatMessages(originals);
  assert.equal(result.length, 3);
  assert.deepEqual(plain(result.map(message => message._storyArchiveKind)), ['summary', 'rp_originals', 'wechat_originals']);
  const request = p.appendRpTurnTaskPrompt([...result, { role: 'user', name: '阿伟', content: '继续' }], { userName: '阿伟' });
  assert.match(request.find(message => message.role === 'system').content, /历史微信原文已单列/);
  const summaryOnly = p.appendRpTurnTaskPrompt([...result.slice(0, 2), { role: 'user', content: '微信二字不构成历史证据。继续。' }]);
  assert.match(summaryOnly.find(message => message.role === 'system').content, /初始上下文没有单列的历史微信原文/);
});

test('输出开关只生成短协议，不复制文风或玩家规则，关闭全部开关时不注入空块', () => {
  const { p } = harness();
  assert.equal(p.buildResponseProtocolPrompt(), '');
  const protocol = p.buildResponseProtocolPrompt({ cotEnabled: true, useThinkingTag: true,
    autoImageGenEnabled: true, imageGenCount: 3, uiTemplateEnabled: true, storyPanelsEnabled: true,
    replyInTool: true, writingStylePrompt: '不应复制的文风正文' });
  assert.match(protocol, /<thinking><\/thinking>/);
  assert.match(protocol, /插入3张图片/);
  assert.match(protocol, /当前变量JSON/);
  assert.match(protocol, /剧情面板/);
  assert.match(protocol, /output_reply/);
  assert.doesNotMatch(protocol, /不应复制|<next_response>|<player_turn_boundary>|<player_agency>/);
  const original = [{ role: 'user', name: '阿伟', content: '我还在房间', _sourceIndexes: [0] },
    { role: 'assistant', content: '', tool_calls: [{ id: 'signed' }], extra_content: { signature: 'native' } },
    { role: 'tool', tool_call_id: 'signed', content: '真实工具结果' }];
  const before = plain(original), once = p.appendSystemPrompt(original, protocol);
  assert.deepEqual(plain(original), before);
  assert.deepEqual(plain(once.slice(1)), before);
  assert.deepEqual(plain(p.appendSystemPrompt(once, protocol)), plain(once));
  const systems = [{ role: 'system', content: '地理资料' }, { role: 'system', content: '主系统预设', _worldInfoEntries: ['main'] }, ...original];
  const centralized = p.appendSystemPrompt(systems, protocol);
  assert.deepEqual(plain(centralized[0]), plain(systems[0]));
  assert.ok(centralized[1].content.startsWith('主系统预设'));
  assert.match(centralized[1].content, /<response_protocol>/);
  assert.deepEqual(plain(centralized[1]._worldInfoEntries), ['main']);
  assert.deepEqual(plain(centralized.slice(2)), plain(original));
});

test('实际工具运行时把输出协议追加到system，保留玩家图文、历史档案和工具签名', () => {
  const { s, c } = harness();
  Object.assign(s, { isAutoImageGenEnabled: { value: true }, isTruncationEnabled: { value: true },
    isStoryPanelsEnabled: { value: true }, isUiTemplateAnalysisEnabled: () => true });
  s.settings.imageGenCount = 4;
  vm.runInContext(read('image-generation.js'), c);
  vm.runInContext(read('app/14-tools-runtime.js'), c); c.window.RPHubAppSections.toolsRuntime(s);
  const source = [{ role: 'system', content: '唯一文风规则', _worldInfoEntries: ['fixture'] },
    { role: 'user', content: '档案资料', _contextOrigin: 'story_archive', _preventContextMerge: true },
    { role: 'user', content: [{ type: 'text', text: '玩家原话' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,fixture' } }] },
    { role: 'assistant', tool_calls: [{ id: 'native' }], extra_content: { signature: 'signed' }, content: '' }];
  const before = plain(source), result = s.appendResponseProtocolPrompt(source, { cotEnabled: true, useThinkingTag: false });
  assert.deepEqual(plain(source), before);
  assert.deepEqual(plain(result.slice(1)), before.slice(1));
  assert.match(result[0].content, /<cot><\/cot>/);
  assert.match(result[0].content, /output_reply/);
  assert.equal((result[0].content.match(/唯一文风规则/g) || []).length, 1);
  assert.deepEqual(plain(s.appendResponseProtocolPrompt(result, { cotEnabled: true })), plain(result));
});

test('代控开关默认允许主角色和NPC、不替玩家，并归一化缺失或异常值', () => {
  const { p } = harness();
  assert.deepEqual(plain(p.normalizePlayerAgencyControls()), { mainCharacter: true, user: false, npc: true });
  assert.deepEqual(plain(p.normalizePlayerAgencyControls({ mainCharacter: false, user: true, npc: false })),
    { mainCharacter: false, user: true, npc: false });
  assert.deepEqual(plain(p.normalizePlayerAgencyControls({ mainCharacter: 'no', user: 'yes', npc: 0 })),
    { mainCharacter: true, user: false, npc: true });
});

test('默认提示词直接陈述扮演分工，不替玩家做决定，也不出现开关元说明', () => {
  const { p } = harness();
  const prompt = p.buildPlayerAgencyPrompt({ userName: '阿伟', characterName: '林晚' });
  assert.match(prompt, /【扮演分工】玩家是「阿伟」。你扮演角色卡里的「林晚」，也扮演故事中出现的其他人物。/);
  assert.match(prompt, /「林晚」的台词、行动、选择和心理由你描写。/);
  assert.match(prompt, /其他非玩家角色（NPC）的台词、行动、选择和心理也由你描写/);
  assert.match(prompt, /不要替「阿伟」说话、做决定、行动或描写心理。/);
  assert.doesNotMatch(prompt, /控制已开启|控制已关闭|代控已开启|代控已关闭|主角色代控|NPC代控|玩家控制权/);
  assert.doesNotMatch(prompt, /以这里的扮演分工为准/);
});

test('关闭主角色代控或NPC代控时改为只承接既定言行', () => {
  const { p } = harness();
  const noMain = p.buildPlayerAgencyPrompt({ userName: '阿伟', characterName: '林晚',
    agencyControls: { mainCharacter: false, user: false, npc: true } });
  assert.match(noMain, /不要替「林晚」做决定、行动、说话或描写心理/);
  assert.match(noMain, /你扮演故事中出现的其他人物；角色卡里的「林晚」不由你决定、行动、说话或描写心理。/);
  assert.doesNotMatch(noMain, /你扮演角色卡里的「林晚」/);
  assert.doesNotMatch(noMain, /正文默认转入「林晚」/);
  assert.doesNotMatch(noMain, /角色自然需要联系玩家时/);
  assert.match(noMain, /以这里的扮演分工为准/);

  const noNpc = p.buildPlayerAgencyPrompt({ userName: '阿伟', characterName: '林晚',
    agencyControls: { mainCharacter: true, user: false, npc: false } });
  assert.match(noNpc, /你扮演角色卡里的「林晚」。/);
  assert.doesNotMatch(noNpc, /也扮演故事中出现的其他人物/);
  assert.match(noNpc, /不要替其他NPC做决定、行动、说话或描写心理/);
  assert.match(noNpc, /其他角色只承接已经写明的言行及其客观结果，不替他们新增决定或行动。/);
  assert.match(noNpc, /叙述者只描写已经明确发生的NPC行为和客观结果/);
  assert.doesNotMatch(noNpc, /其他NPC的独立场景/);
  assert.doesNotMatch(noNpc, /与朋友相处/);
  assert.match(noNpc, /以这里的扮演分工为准/);
});

test('允许替玩家补写时移除禁代写规则，任务说明和微信也按同一开关生成', () => {
  const { c, p } = harness();
  const allow = { mainCharacter: true, user: true, npc: true };
  const prompt = p.buildPlayerAgencyPrompt({ userName: '阿伟', characterName: '林晚', agencyControls: allow });
  assert.match(prompt, /本卡允许你在需要时替「阿伟」补写台词、决定、动作和心理/);
  assert.doesNotMatch(prompt, /不要替「阿伟」说话/);
  assert.doesNotMatch(prompt, /玩家明确要求代写、托管/);
  assert.match(prompt, /不要伪造「阿伟」已发送的微信/);
  assert.match(prompt, /以这里的扮演分工为准/);
  assert.doesNotMatch(prompt, /停在玩家决定点优先于/);

  const task = p.buildRpTurnTaskPrompt({ userName: '阿伟', characterName: '林晚', agencyControls: allow });
  assert.match(task, /你可以按剧情自然补写「阿伟」的后续/);
  assert.doesNotMatch(task, /若结尾明确向NPC提问/);

  const defaultTask = p.buildRpTurnTaskPrompt({ userName: '阿伟', characterName: '林晚' });
  assert.match(defaultTask, /若结尾明确向NPC提问或实施需要反馈的动作/);

  const wx = c.window.RPHubWeChatProtocol.buildSystemPrompt('人设', {
    userName: '阿伟', characterName: '林晚', agencyControls: allow });
  assert.match(wx, /玩家「阿伟」的消息由对方自己发出；本轮只输出「林晚」发给对方的消息，不替「阿伟」补写发送、回复或已读状态。/);
  assert.doesNotMatch(wx, /本卡允许你在需要时替「阿伟」补写/);
  assert.doesNotMatch(wx, /不要替「阿伟」说话/);
});

test('本轮任务和叙事范围随主角色/NPC/玩家代控及微信工具可用性统一分支', () => {
  const { p } = harness();
  const base = { userName: '阿伟', characterName: '林晚', wechatToolNames: ['tool_wechat'] };
  const noNpc = p.buildRpTurnTaskPrompt({ ...base, agencyControls: { mainCharacter: true, user: false, npc: false } });
  assert.match(noNpc, /仍等待「林晚」回应的互动/);
  assert.match(noNpc, /只写「林晚」当前回应和客观结果/);
  assert.match(noNpc, /也不要新增其他NPC的决定、台词或行动/);
  assert.doesNotMatch(noNpc, /只写NPC当前回应/);
  assert.doesNotMatch(noNpc, /可以写NPC此刻的新事情/);
  assert.match(noNpc, /可以写「林晚」此刻的新事情/);

  const noMain = p.buildRpTurnTaskPrompt({ ...base, agencyControls: { mainCharacter: false, user: false, npc: true } });
  assert.match(noMain, /仍等待其他NPC回应的互动/);
  assert.match(noMain, /不要替「林晚」或「阿伟」做决定、行动、说话或描写心理/);
  assert.match(noMain, /只写该NPC当前回应和客观结果/);
  assert.match(noMain, /不替「林晚」新增回应/);
  assert.doesNotMatch(noMain, /角色决定新发微信时/);
  assert.doesNotMatch(noMain, /角色可以自主发起联系/);
  assert.match(noMain, /其他NPC可以有自己的事务，但不能用微信工具向玩家发送新消息/);

  const none = p.buildRpTurnTaskPrompt({ ...base, agencyControls: { mainCharacter: false, user: false, npc: false } });
  assert.match(none, /本轮不替任何角色做决定、行动、说话或描写心理/);
  assert.doesNotMatch(none, /可以写NPC此刻的新事情|可以写其他NPC此刻的新事情/);
  assert.doesNotMatch(none, /原生调用一次后结束/);

  const noTool = p.buildRpTurnTaskPrompt({ userName: '阿伟', characterName: '林晚' });
  assert.match(noTool, /本轮没有提供主动微信工具/);
  assert.doesNotMatch(noTool, /原生调用一次后结束/);
  assert.match(noTool, /角色可以产生联系动机，但本轮没有主动微信工具/);

  const scope = p.buildRpNarrativeScopePrompt({ userName: '阿伟', characterName: '林晚',
    agencyControls: { mainCharacter: true, user: false, npc: false }, wechatToolNames: [] });
  assert.match(scope, /正文默认转入「林晚」的独立场景/);
  assert.doesNotMatch(scope, /其他NPC的独立场景|与朋友相处/);
  assert.match(scope, /本轮未提供角色主动发送微信的工具/);
  assert.doesNotMatch(scope, /使用本轮实际提供的微信工具/);

  const scopeMainOff = p.buildRpNarrativeScopePrompt({ userName: '阿伟', characterName: '林晚',
    agencyControls: { mainCharacter: false, user: false, npc: true }, wechatToolNames: ['tool_wechat'] });
  assert.match(scopeMainOff, /正文默认转入其他NPC的独立场景/);
  assert.doesNotMatch(scopeMainOff, /默认转入「林晚」/);
  assert.doesNotMatch(scopeMainOff, /角色自然需要联系玩家时/);
  assert.doesNotMatch(scopeMainOff, /可按设定自然推进「林晚」的日常事务/);

  const allowScope = p.buildRpNarrativeScopePrompt({ userName: '阿伟', characterName: '林晚',
    agencyControls: { mainCharacter: true, user: true, npc: true }, wechatToolNames: [] });
  assert.match(allowScope, /不要凭空补写「阿伟」已读\/已回复的微信记录/);
  assert.ok(!allowScope.includes('${player}'), '允许替玩家补写时不再残留未解析的占位符');
  assert.doesNotMatch(allowScope, /需要玩家真实回应时停在可回应的位置/);
});

test('预设与COT按代控开关改写冲突句，默认配置保持原文', () => {
  const { c, p } = harness(), presets = c.window.RPHubBuiltinPresets;
  const deUser = presets.managedPresets.deUserCentric.content;
  const core = presets.corePresets.find(preset => preset.name === '破限').content;
  const allow = { mainCharacter: true, user: true, npc: true };
  assert.equal(p.adaptPresetForAgency(deUser, { mainCharacter: true, user: false, npc: true }), deUser);
  const adaptedUser = p.adaptPresetForAgency(deUser, allow);
  assert.doesNotMatch(adaptedUser, /不替 \{\{user\}\} 抢话|不授权新增 \{\{user\}\} 的决定|最新输入不是续写玩家后续流程的授权/);
  const adaptedCore = p.adaptPresetForAgency(core, allow);
  assert.doesNotMatch(adaptedCore, /不得为其新增未明确的决定、发言、后续行动或内心想法/);

  const noNpc = p.adaptPresetForAgency(deUser, { mainCharacter: true, user: false, npc: false });
  assert.doesNotMatch(noNpc, /正文默认接到 \{\{char\}\} 或其他NPC的生活与事务/);
  assert.doesNotMatch(noNpc, /与朋友相处/);
  const noMain = p.adaptPresetForAgency(deUser, { mainCharacter: false, user: false, npc: true });
  assert.doesNotMatch(noMain, /默认接到 \{\{char\}\} 的生活与事务/);
  assert.doesNotMatch(noMain, /镜头可以跟随她的朋友、其他NPC/);

  const defaultCot = presets.buildCotPresetContent({ uiTemplateAnalysisEnabled: false });
  assert.match(defaultCot, /默认选择 \{\{char\}\} 或其他NPC的独立场景/);
  assert.match(defaultCot, /确认正文的主要新行动来自NPC/);
  const npcOffCot = presets.buildCotPresetContent({ uiTemplateAnalysisEnabled: false,
    agencyControls: { mainCharacter: true, user: false, npc: false } });
  assert.match(npcOffCot, /默认选择 \{\{char\}\} 的独立场景/);
  assert.doesNotMatch(npcOffCot, /其他NPC的独立场景/);
  assert.match(npcOffCot, /确认正文的新行动只来自可扮演角色（\{\{char\}\}）/);
  const mainOffCot = presets.buildCotPresetContent({ uiTemplateAnalysisEnabled: false,
    agencyControls: { mainCharacter: false, user: false, npc: true } });
  assert.match(mainOffCot, /默认选择其他NPC的独立场景/);
  assert.match(mainOffCot, /不替 \{\{char\}\} 新增回应/);
  const allowCot = presets.buildCotPresetContent({ uiTemplateAnalysisEnabled: false, agencyControls: allow });
  assert.match(allowCot, /可按上面的扮演分工补写 \{\{user\}\} 合理的后续/);
  assert.doesNotMatch(allowCot, /玩家线仅承接已写事实/);
});

test('前情提要默认保留一轮，一次RP和紧随其后的微信合并计轮', async () => {
  const h = harness(), { s, requests } = h;
  s.settings.storyRecapKeepTurns = 1;
  const setTurns = count => {
    s.chatHistory.value = Array.from({ length: count * 2 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user', content: `RP${Math.floor(index / 2) + 1}`
    }));
    s.buildConversationTurnSnapshot = () => ({ turns: Array.from({ length: count }, (_, index) => ({ turn: index + 1, sourceIndexes: [index * 2, index * 2 + 1] })) });
  };
  setTurns(2);
  const timeline = [];
  const appendTurn = n => {
    timeline.push({ channel: 'rp', rpIndex: (n - 1) * 2 }, { channel: 'rp', rpIndex: (n - 1) * 2 + 1 },
      { channel: 'wechat', role: 'user', content: `WX${n}问` }, { channel: 'wechat', role: 'assistant', content: `WX${n}答` });
  };
  appendTurn(1); appendTurn(2);
  s.wechatTimeline.value = timeline;
  await h.recap();
  await s.runStoryRecap();
  assert.equal(s.storyRecap.value.coversThroughTurn, 1);
  assert.equal(s.storyRecap.value.coversWechatCount, 2);
  let material = requests.at(-1).messages[1].content;
  assert.match(material, /RP1[\s\S]+WX1问[\s\S]+WX1答/);
  assert.doesNotMatch(material, /RP2|WX2/);

  setTurns(4);
  appendTurn(3); appendTurn(4);
  s.wechatTimeline.value = timeline;
  await s.runStoryRecap();
  assert.equal(s.storyRecap.value.coversThroughTurn, 3);
  assert.equal(s.storyRecap.value.coversWechatCount, 6);
  material = requests.at(-1).messages[1].content;
  assert.match(material, /RP2[\s\S]+WX2问[\s\S]+WX2答[\s\S]+RP3[\s\S]+WX3问[\s\S]+WX3答/);
  assert.doesNotMatch(material, /RP1|WX1|RP4|WX4/);
  assert.equal(s.buildStoryRecapMessages().length, 2, '两次压缩各留一段提要，保留轮次未被压入');
  const segments = s.storyRecap.value.segments;
  assert.equal(segments[0].coversThroughTurn, 1);
  assert.equal(segments[1].fromTurn, 1);
  assert.equal(segments[1].coversThroughTurn, 3);
});
