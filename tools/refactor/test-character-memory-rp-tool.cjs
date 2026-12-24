const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const markdown = read('card/suqixue/sqx_memory.md');
const plain = value => JSON.parse(JSON.stringify(value));

function harness(characterMemory = { markdown }, overrides = {}) {
    const c = vm.createContext({ window: {}, console, DOMException, AbortController, URL, AbortSignal });
    for (const file of ['built-in-content.js', 'wechat-time.js', 'character-memory.js']) {
        vm.runInContext(read(`assets/js/${file}`), c);
    }
    const clock = c.window.RPHubWeChatTime;
    const s = {
        currentCharacter: { value: { uuid: 'char-a', name: '苏祈雪', characterMemory } },
        user: { name: '陈璃' },
        settings: {},
        conversationRevision: 0,
        isConversationClearing: { value: false },
        wechatClock: { value: { time: clock.parse('2025-03-11 18:30') } },
        getEnabledActiveTools: () => [],
        buildActiveToolDefinitions: () => [],
        parseNativeActiveToolCall: () => ({ oldParser: true }),
        shouldRequireActiveToolCall: tools => tools.length > 0,
        getActiveToolInvocationReminder: () => '旧提醒',
        buildActiveToolSystemPrompt: () => '',
        resetHistoryRetrievalBudget: () => {},
        clearStoryBranchTransientContext: () => {},
        ...overrides
    };
    vm.runInContext(read('assets/js/app/38-character-memory-tools.js'), c);
    c.window.RPHubAppSections.characterMemoryTools(s);
    const call = (name, args) => ({ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } });
    return {
        c, s, clock, p: c.window.RPHubBuiltinContent.prompts,
        call,
        search: (query, turn, signal) => s.executeCharacterMemoryTool(call('tool_search_character_memory', { query }), signal, turn)
    };
}

test('只有绑定角色记忆才暴露 RP 日记工具，定义复用微信工具 schema', () => {
    const off = harness(null);
    assert.equal(off.s.getEnabledActiveTools().length, 0);
    assert.deepEqual(plain(off.s.characterMemoryTools()), []);

    const h = harness();
    const tools = h.s.getEnabledActiveTools();
    assert.equal(tools.length, 1);
    assert.equal(tools[0].callName, 'tool_search_character_memory');
    assert.equal(tools[0].type, 'character_memory');
    assert.equal(tools[0].name, '查角色记忆');
    const defs = h.s.buildActiveToolDefinitions(tools);
    assert.equal(defs.length, 1);
    assert.equal(defs[0].function.name, 'tool_search_character_memory');
    assert.deepEqual(plain(defs[0]), plain(h.c.window.RPHubCharacterMemory.toolDefinition));
});

test('RP 解析器校验 query，非法参数显示错误，其他工具仍走旧解析器', () => {
    const h = harness();
    const tools = h.s.getEnabledActiveTools();
    const ok = h.s.parseNativeActiveToolCall(h.call('tool_search_character_memory', { query: '海边 粉紫球衣' }), tools);
    assert.equal(ok.query, '海边 粉紫球衣');
    assert.equal(ok.error, undefined);
    for (const [raw, pattern] of [
        ['{"query":""}', /2 到 180/],
        ['{"query":"a"}', /2 到 180/],
        ['{"query":"' + '长'.repeat(181) + '"}', /2 到 180/],
        ['{"query":"钥匙","reason":"查"}', /query 字符串/],
        ['{"query":"钥匙","extra":1}', /query 字符串/],
        ['{"query":', /JSON/]
    ]) {
        const bad = h.s.parseNativeActiveToolCall({ id: 'x', type: 'function', function: { name: 'tool_search_character_memory', arguments: raw } }, tools);
        assert.match(bad.error, pattern);
    }
    assert.equal(h.s.parseNativeActiveToolCall(h.call('tool_other', {}), tools).oldParser, true);
    assert.match(h.s.parseNativeActiveToolCall(h.call('tool_search_character_memory', { query: '钥匙' }), []).error, /未启用/);
});

test('RP 检索返回真实日记候选，遵守剧情日边界和去重，且不设每轮次数上限', async () => {
    const h = harness();
    const found = await h.search('粉紫色球衣 头发被风吹乱 伸手指向镜头');
    assert.equal(found.status, 'ok');
    assert.ok(found.entries.length >= 1);
    assert.equal(found.entries[0].date, '2024.10.28');
    assert.match(found.entries[0].text, /粉紫|海边/);
    assert.match(found.notice, /检索候选/);

    const future = harness(null);
    future.s.currentCharacter.value.characterMemory = { markdown: `${markdown}\n2025.03.12\n线索：火星旅行\n\n零号火星任务记录。` };
    const none = await future.search('零号火星任务');
    assert.equal(none.status, 'empty');
    assert.deepEqual(plain(none.entries), []);

    const duplicate = await h.search('  粉紫色球衣   头发被风吹乱 伸手指向镜头 ');
    assert.equal(duplicate.status, 'duplicate');
    assert.match(duplicate.notice, /已查过/);
    for (const query of ['粉紫色球衣', '海边', '音乐节', '操场', '宿舍', '橘子', '奶茶', '下雨']) {
        assert.notEqual((await h.search(query)).status, 'duplicate', query);
    }
    h.s.resetHistoryRetrievalBudget();
    assert.equal((await h.search('粉紫色球衣')).status, 'ok');
    h.s.clearStoryBranchTransientContext();
    assert.equal((await h.search('粉紫色球衣')).status, 'ok');

    // 正确记忆（2024.09.05）能在常见问法下排到首位，不会被民宿等近期条目挤掉
    for (const query of ['第一次 民宿 发生', '第一次 发生关系 痛', '破处 第一次 痛', '初夜 酒店', '第一次 在一起 多久']) {
        const result = await harness().search(query);
        assert.equal(result.entries[0]?.date, '2024.09.05', `${query} => ${result.entries.map(e => e.date).join(',')}`);
    }
});

test('没有角色记忆或中途切换角色时拒绝/作废，不泄漏旧日记', async () => {
    const h = harness();
    const pending = h.s.executeCharacterMemoryTool(h.call('tool_search_character_memory', { query: '粉紫球衣' }), undefined, { queries: new Set(), calls: 0 });
    // lookup 内部会加载 markdown（同步解析后微任务完成），随后切换角色必须中止。
    h.s.currentCharacter.value.uuid = 'char-b';
    await assert.rejects(pending, error => error.name === 'AbortError');
    h.s.currentCharacter.value.characterMemory = null;
    await assert.rejects(h.search('粉紫球衣'), /没有可检索的手写记忆/);
    const controller = new AbortController();
    controller.abort();
    const h2 = harness();
    await assert.rejects(h2.search('粉紫球衣', undefined, controller.signal), error => error.name === 'AbortError');
});

test('RP 提醒与系统提示按实际暴露追加日记检索规则，且不强迫强制策略调用该工具', () => {
    const h = harness(undefined, { buildActiveToolSystemPrompt: tools => tools.length ? `<active_tools>${tools.map(tool => tool.callName).join(',')}</active_tools>` : '' });
    const tools = h.s.getEnabledActiveTools();
    assert.equal(h.s.shouldRequireActiveToolCall(tools), false);
    assert.equal(h.s.shouldRequireActiveToolCall([...tools, { callName: 'tool_wechat', type: 'wechat_message' }]), true);
    assert.match(h.s.getActiveToolInvocationReminder(tools), /tool_search_character_memory/);
    assert.equal(h.s.getActiveToolInvocationReminder([]), '');

    tools[0].memoryRange = { from: '2012.09以前', to: '2025.03.10' };
    const prompt = h.s.buildActiveToolSystemPrompt(tools);
    assert.match(prompt, /【角色重要记忆｜tool_search_character_memory】角色在剧情开场以前的完整人生经历只写在角色手写记忆 memory\.md（2012\.09以前 至 2025\.03\.10）/);
    assert.match(prompt, /角色手写记忆 memory\.md 只记录到 2025\.03\.10（剧情开场前的人生），此后的 RP\/微信互动是剧情原文，不是手写记忆；前情提要和原文里最近提到的一次不代表第一次/);
    assert.match(prompt, /必须先调用 tool_search_character_memory/);
    assert.match(prompt, /也不要把用 tool_search_history 搜到的较晚一次当作第一次/);
    assert.doesNotMatch(prompt, /<active_tools>/, '记忆工具不混入普通主动工具清单');
    const mixed = h.s.buildActiveToolSystemPrompt([...tools, { callName: 'tool_grep', type: 'keyword_dialogue' }]);
    assert.match(mixed, /<active_tools>tool_grep<\/active_tools>/);
    assert.match(mixed, /【角色重要记忆｜tool_search_character_memory】/);
    assert.ok(mixed.indexOf('【角色重要记忆') < mixed.indexOf('<active_tools>'), '记忆规则排在其他主动工具之前');
    assert.equal(h.s.buildActiveToolSystemPrompt([]), '');

    const withoutRange = h.s.buildActiveToolSystemPrompt([{ callName: 'tool_search_character_memory', type: 'character_memory', memoryRange: null }]);
    assert.match(withoutRange, /【角色重要记忆｜tool_search_character_memory】角色在剧情开场以前的完整人生经历只写在角色手写记忆 memory\.md：/);

    const withMemory = h.p.buildRpTurnTaskPrompt({
        userName: '陈璃', characterName: '苏祈雪', memoryToolNames: ['tool_search_character_memory'],
        memoryTimeRange: { from: '2012.09以前', to: '2025.03.10' }
    });
    assert.match(withMemory, /工具提醒：重要记忆检索：角色在剧情开场前的经历（第一次、初吻、童年、旧约定、在一起多久等）只写在角色手写记忆 memory\.md（2012\.09以前 至 2025\.03\.10），涉及这些旧事或前情提要与设定对不上时，必须在回答前调用 tool_search_character_memory 核对；前情提要和原文只有开场之后的记录，最近一次不代表第一次/);
    assert.match(withMemory, /手写记忆只写到 2025\.03\.10，此后的 RP\/微信互动属于剧情原文，回顾原文用历史原文工具；需要给玩家发送消息时记得调用 tool_wechat/);
    const fallbackMemory = h.p.buildRpTurnTaskPrompt({ userName: '陈璃', characterName: '苏祈雪', memoryToolNames: ['tool_search_character_memory'] });
    assert.match(fallbackMemory, /重要记忆检索：角色过去的重要经历只写在角色手写记忆 memory\.md，涉及这些旧事时必须在回答前调用 tool_search_character_memory 核对/);
    const withoutMemory = h.p.buildRpTurnTaskPrompt({ userName: '陈璃', characterName: '苏祈雪' });
    assert.doesNotMatch(withoutMemory, /tool_search_character_memory/);
    assert.doesNotMatch(withoutMemory, /重要记忆检索/);
    assert.match(withoutMemory, /需要回顾历史原文时记得调用 tool_search_history/);
});

test('记忆截止时间随记忆对象保存，toolRange 取日记最早条目至配置截止（默认最后一条），不随剧情时间推进', async () => {
    const h = harness();
    const memory = h.c.window.RPHubCharacterMemory;
    const saved = memory.normalize({ src: 'card/suqixue/sqx_memory.md', memoryTime: '  2025.03.01  ' });
    assert.equal(saved.memoryTime, '2025.03.01');
    assert.equal(memory.normalize({ markdown, memoryTime: 42 }).memoryTime, undefined);
    assert.equal(memory.normalize({ markdown, memoryTime: '   ' }).memoryTime, undefined);
    assert.deepEqual(plain(await memory.toolRange({ markdown })), { from: '2012.09以前', to: '2025.03.10' });
    const overridden = await memory.toolRange({ markdown, memoryTime: '2025.03.01' });
    assert.deepEqual(plain(overridden), { from: '2012.09以前', to: '2025.03.01' });
    // 剧情推进到 3 月 25 日也不拉长手写记忆范围；之后的互动属于原文
    h.s.wechatClock.value.time = h.clock.parse('2025-03-25 19:00');
    assert.deepEqual(plain(await memory.toolRange({ markdown })), { from: '2012.09以前', to: '2025.03.10' });
    assert.equal(await memory.toolRange({ markdown: '无日期段落' }), null);
    assert.deepEqual(plain(await memory.toolRange({ markdown: '无日期段落', memoryTime: '2025.03.01' })), { to: '2025.03.01' });
});

test('微信共用的工具定义仍与旧文案一致，避免两端口径漂移', () => {
    const h = harness();
    const def = h.c.window.RPHubCharacterMemory.toolDefinition;
    assert.equal(def.type, 'function');
    assert.equal(def.function.name, 'tool_search_character_memory');
    assert.match(def.function.description, /按具体关键词查当前角色的手写日记/);
    assert.deepEqual(plain(def.function.parameters.required), ['query']);
    assert.equal(def.function.parameters.properties.query.minLength, 2);
    assert.equal(def.function.parameters.properties.query.maxLength, 180);
    assert.ok(!read('assets/js/app/25-wechat.js').includes("name: 'tool_search_character_memory'"));
});
