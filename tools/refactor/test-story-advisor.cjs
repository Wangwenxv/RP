const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../..');
const read = file => readFileSync(path.join(root, file), 'utf8');
const card = JSON.parse(read('card/suqixue/苏祈雪v4.json')).data;
const map = JSON.parse(read('worlds/jiangnan-south-campus.json'));
const ref = value => ({ value });
const runtime = vm.createContext({
    window: {}, console, AbortController,
    Vue: { ref, reactive: value => value, computed: get => ({ get value() { return get(); } }),
        watch() {}, onBeforeUnmount() {} }
});
for (const file of ['built-in-content.js', 'core-utils.js', 'data-services.js', 'geography.js', 'wechat-time.js', 'actor-runtime.js',
    'app/30-geography.js', 'app/37-story-advisor.js']) {
    vm.runInContext(read('assets/js/' + file), runtime, { filename: file });
}
const { RPHubAppSections: modules, RPHubWeChatTime: clock } = runtime.window;

const referenceOf = request => request.messages.find(message => String(message.content).startsWith('【设定与参考资料'))?.content || '';
const sectionOf = (text, marker) => {
    const start = text.indexOf(marker);
    if (start < 0) return '';
    const rest = text.slice(start + marker.length).replace(/^\n/, '');
    const next = rest.search(/\n【/);
    return next >= 0 ? rest.slice(0, next) : rest;
};
const geographyOf = request => {
    const raw = sectionOf(referenceOf(request), '【地图与位置】').trim();
    return raw ? JSON.parse(raw) : undefined;
};

function createAdvisor({ time = null, geography = true } = {}) {
    const storyAt = clock.parse(time);
    const requestLog = [];
    let scope = 'fixture';
    const s = {
        currentView: ref('chat'), currentCharacter: ref({ uuid: 'test-card', name: card.name,
            geography: geography ? card.extensions.rp_hub_geography : { enabled: false } }), currentStoryBranch: ref({ name: '当前分支' }),
        storyBranchSwitching: ref(false), switchingCharacterIndex: ref(-1), isConversationClearing: ref(false),
        isConversationBusy: ref(false), isWechatGenerating: ref(false), isRecapGenerating: ref(false),
        isSavingChatImages: ref(false), isPreparingChatImages: ref(false), conversationRevision: 0,
        chatHistory: ref(geography ? [
            { id: 'u1', role: 'user', content: '/geo user lab-A' },
            { id: 'a1', role: 'assistant', content: '苏祈雪在教学楼E栋。' }
        ] : []),
        wechatTimeline: ref([]), storyRecap: ref(null), user: { name: '玩家' },
        worldInfo: ref([...card.character_book.entries,
            { comment: '临时展览', keys: ['展览邀请'], scanDepth: 1, content: '展览周末举行。' },
            { comment: '旧门禁', constant: true, enabled: false, content: '废弃规则标记' }]),
        worldInfoSettings: { scanDepth: 2 },
        wechatClock: ref({ time: storyAt, established: clock.valid(storyAt) }),
        wechatClockStamp: ref(`${clock.format(storyAt)}（${clock.weekday(storyAt)}）`),
        settings: { model: 'fixture', apiUrl: 'https://example.test' },
        getCurrentStoryBranchScopeId: () => scope, getLoadedWechatScopeId: () => scope,
        getGeographyWorld: id => id === map.id ? map : null,
        ensureStoryRecapLoaded: async () => {}, ensureWechatTimelineLoaded: async () => {},
        cleanRpHistoryText: msg => msg.content,
        requestTrackedChatCompletion: async request => {
            requestLog.push(request);
            return { content: '门被推开时，浴室里的水声还在响。' };
        }
    };
    modules.geography(s);
    modules.storyAdvisor(s);
    s.openStoryAdvisor();
    const ask = async focus => {
        const total = requestLog.length;
        s.storyAdvisor.value.focus = focus;
        await s.runStoryAdvisor();
        assert.equal(s.storyAdvisor.value.error, '');
        assert.equal(s.storyAdvisor.value.turns.at(-1).text, '门被推开时，浴室里的水声还在响。');
        assert.equal(requestLog.length, total + 1);
        return requestLog.at(-1);
    };
    return { s, ask, requestLog, switchScope: key => { s.closeStoryAdvisor(); scope = key; s.openStoryAdvisor(); } };
}
const analyze = options => createAdvisor(options).ask(options?.focus || '');

test('苏祈雪 v4 的周三共同课表、局面和玩家意图进入同一请求', async () => {
    const request = await analyze({ time: '2025-03-12 15:45', focus: '周三羽毛球和展览邀请' });
    const reference = referenceOf(request);
    assert.match(reference, /剧情时间：2025-03-12 15:45（周三）/);
    assert.equal(request.messages.at(-1).content, '周三羽毛球和展览邀请');
    assert.equal((reference.match(/^周三.*16:00—17:45 大学体育（羽毛球）/gm) || []).length, 2);
    assert.match(reference, /\[临时展览\]\n展览周末举行。/);
    assert.doesNotMatch(reference, /废弃规则标记/);
    const geography = geographyOf(request);
    assert.equal(geography.locations.user.placeId, 'lab-A');
    assert.equal(geography.locations.character.placeId, 'teaching-E');
    assert.ok(geography.routes.some(route => route.actor === 'character' && route.to.includes('羽毛球场') && route.walk.minutes));
});

test('主校门、侧门、宿舍三套规则独立，返宿路线估算能标出跨日门禁', async () => {
    const request = await analyze({ time: '2025-03-12 23:55', focus: '晚上还要不要出西侧小门去贝岗' });
    const geography = geographyOf(request);
    assert.match(geography.entrances.find(place => place.name === '主校门').scene, /00:00—06:00 进出要登记学号/);
    assert.equal(geography.accessRules.find(rule => rule.places.includes('贝岗街口')).close, '23:00');
    assert.match(geography.accessRules.find(rule => rule.places.includes('南苑13栋')).restriction, /00:00—06:00.*登记、扣分/);
    const home = geography.routes.find(route => route.actor === 'user' && route.to === '南苑13栋');
    assert.equal(home.walk.arrival.at(-1).dayOffset, 1);
    assert.ok(home.walk.warnings.some(warning => warning.includes('00:00—06:00')));
});

test('地图被关闭且剧情时间未知时，省略地图和时间，仍能读取两人默认日程', async () => {
    const request = await analyze({ geography: false });
    const reference = referenceOf(request);
    assert.equal(geographyOf(request), undefined);
    assert.doesNotMatch(reference, /剧情时间：/);
    assert.match(sectionOf(reference, '【世界书】'), /^\[课表/);
});

test('追问会带旧续写记录，正文编辑后只带当前事实，面板仍可回看历史', async () => {
    const { s, ask } = createAdvisor();
    await ask('怎么接下去？');
    s.closeStoryAdvisor();
    s.openStoryAdvisor();
    const followup = await ask('展开第二条');
    assert.match(referenceOf(followup), /记录1｜作者要求：怎么接下去？/);
    s.chatHistory.value[1].content = '新的原文事实';
    const afterEdit = await ask('现在怎么接？');
    assert.doesNotMatch(referenceOf(afterEdit), /【此前的续写记录/);
    assert.ok(afterEdit.messages.some(message => message.content.includes('【未压缩原文·既有正文】\n新的原文事实')));
    assert.equal(s.storyAdvisor.value.turns.length, 3);
});

test('材料选择与本轮假设生效，停用条目会从下一轮移除', async () => {
    const { s, ask } = createAdvisor();
    await s.toggleStoryAdvisorPicker();
    s.storyAdvisorSearch.value = '林晚';
    const target = s.storyAdvisorOptions.value.find(item => item.label.includes('林晚师姐'));
    assert.ok(target);
    s.toggleStoryAdvisorSource(target.id);
    s.storyAdvisor.value.sources.worldInfo = false;
    s.storyAdvisor.value.sources.rp = false;
    s.storyAdvisor.value.assumptions = '本轮假设林晚在附近';
    const picked = await ask('看她能否参与');
    const reference = referenceOf(picked);
    assert.match(reference, new RegExp(`【${target.label}】`));
    assert.match(reference, /【本轮假设】\n本轮假设林晚在附近/);
    assert.doesNotMatch(reference, /【世界书】/);
    assert.ok(!picked.messages.some(message => message.content.includes('【未压缩原文')));
    s.worldInfo.value = JSON.parse(JSON.stringify(s.worldInfo.value));
    const reloaded = await ask('重新进入后的选材');
    assert.match(referenceOf(reloaded), new RegExp(`【${target.label}】`));
    s.worldInfo.value.find(entry => entry.comment === target.label).enabled = false;
    const excluded = await ask('继续');
    assert.doesNotMatch(referenceOf(excluded), /【本轮假设】|【此前的续写记录|【手动补充素材】/);
});

test('切去其他类型角色或分支时隔离世界书、地图、对话与假设', async () => {
    const { s, ask, switchScope } = createAdvisor();
    await ask('苏祈雪当前情况');
    s.storyAdvisor.value.assumptions = '主线私有假设';
    switchScope('second-branch');
    assert.equal(s.storyAdvisor.value.turns.length, 0);
    switchScope('fixture');
    assert.equal(s.storyAdvisor.value.assumptions, '主线私有假设');
    assert.equal(s.storyAdvisor.value.turns.length, 1);
    s.currentCharacter.value = { uuid: 'second-card', name: '领航员' };
    s.chatHistory.value = [{ id: 'ship', role: 'assistant', content: '航船已出港。' }];
    s.worldInfo.value = [{ comment: '人物关系·水手', keys: ['舵手'], content: '洛蕾是船上的舵手。' }];
    switchScope('second-card');
    const other = await ask('有哪些 NPC 能接戏？');
    const reference = referenceOf(other);
    assert.doesNotMatch(reference, /【地图与位置】/);
    assert.doesNotMatch(reference, /【此前的续写记录/);
    assert.doesNotMatch(reference, /【本轮假设】/);
    assert.match(reference, /\[人物关系·水手\]\n洛蕾是船上的舵手。/);
    assert.ok(other.messages.some(message => message.content.includes('【未压缩原文·既有正文】\n航船已出港。')));
    assert.doesNotMatch(other.messages.map(message => message.content).join('\n'), /苏祈雪|羽毛球|主线私有假设/);
});

test('续写助手使用分条上下文：身份预设、设定、提要、未压缩原文、强约束与作者请求', async () => {
    const { ask } = createAdvisor();
    const request = await ask('');
    assert.equal(request.messages.at(-1).content, '请承接当前剧情的落点，自然续写一段。');
    assert.equal(request.messages[0].role, 'system');
    assert.match(request.messages[0].content, /你是「续写助手」/);
    assert.match(request.messages[0].content, /NSFW/);
    assert.match(request.messages[0].content, /不审查/);
    assert.match(request.messages[0].content, /不要把资料里的第二人称/);
    assert.ok(request.messages[1].content.startsWith('【设定与参考资料｜背景素材，不是本轮请求】'));
    const task = request.messages.at(-2);
    assert.equal(task.role, 'system');
    assert.match(task.content, /<continuation_task>/);
    assert.match(task.content, /结尾必须严格停在/);
    assert.match(task.content, /不得自由发挥/);
    assert.match(task.content, /重点写/);
    assert.match(task.content, /只输出续写正文/);
    assert.match(task.content, /正文第一行单独输出当前剧情时间戳/);
    assert.match(task.content, /【2025年03月25日 星期二 23时20分】/);
    assert.match(task.content, /精确到分钟/);
    assert.match(task.content, /只写到小时/);
    assert.match(task.content, /经过了多少分钟/);
    assert.match(task.content, /不无故跳时或倒退/);
    assert.equal(request.requestLabel, '续写助手');
    assert.ok(!request.messages.some(message => /^\{"branch"/.test(String(message.content))), '不再发送整块 JSON 素材');
    const second = await ask('你续写一下：陆还是去洗澡了，苏敲了敲门。');
    assert.equal(second.messages.at(-1).content, '你续写一下：陆还是去洗澡了，苏敲了敲门。');
    assert.match(referenceOf(second), /作者要求：请承接当前剧情的落点，自然续写一段。/);
});

test('前情提要可多条全部带入，被覆盖旧轮次不重复进入未压缩上下文', async () => {
    const { s, ask } = createAdvisor();
    s.chatHistory.value = [
        { id: 'u1', role: 'user', content: '旧轮玩家' },
        { id: 'a1', role: 'assistant', content: '旧轮正文' },
        { id: 'u2', role: 'user', content: '新轮玩家' },
        { id: 'a2', role: 'assistant', content: '新轮正文' }
    ];
    s.buildConversationTurnSnapshot = () => ({ turns: [
        { turn: 1, sourceIndexes: [0, 1] }, { turn: 2, sourceIndexes: [2, 3] }
    ] });
    s.storyRecap.value = { segments: [
        { text: '第一段提要', coversThroughTurn: 1, coversWechatCount: 0 },
        { text: '第二段提要', coversThroughTurn: 2, coversWechatCount: 0 }
    ] };
    s.buildStoryRecapMessages = () => [
        { role: 'user', content: '【前情提要｜程序整理的历史摘要，非玩家本轮发言；人物是否知情按实际来源区分】\n第一段提要' },
        { role: 'user', content: '【前情提要｜程序整理的历史摘要，非玩家本轮发言；人物是否知情按实际来源区分】\n第二段提要' }
    ];
    const request = await ask('续写一下：接下来');
    assert.equal(request.messages.filter(message => message.content.startsWith('【前情提要')).length, 2);
    assert.equal(request.messages.filter(message => message.content.includes('【未压缩原文')).length, 0);
    s.storyRecap.value = { segments: [{ text: '第一段提要', coversThroughTurn: 1, coversWechatCount: 0 }], coversThroughTurn: 1 };
    s.buildStoryRecapMessages = () => [{ role: 'user', content: '【前情提要｜程序整理的历史摘要，非玩家本轮发言；人物是否知情按实际来源区分】\n第一段提要' }];
    const next = await ask('续写一下：再接下来');
    const history = next.messages.filter(message => message.content.includes('【未压缩原文'));
    assert.equal(history.length, 2);
    assert.match(history[0].content, /新轮玩家/);
    assert.match(history[1].content, /新轮正文/);
});

test('续写结果剥离思考与代码围栏，空回复报错且不写入会话', async () => {
    const { s, requestLog } = createAdvisor();
    s.storyAdvisor.value.focus = '润色一下：她站在门口。';
    s.requestTrackedChatCompletion = async request => {
        requestLog.push(request);
        return { content: '<cot>先列提纲</cot>\n```\n热汽漫出来，她扶着门框没有退。\n```' };
    };
    await s.runStoryAdvisor();
    assert.equal(s.storyAdvisor.value.error, '');
    assert.equal(s.storyAdvisor.value.turns.at(-1).text, '热汽漫出来，她扶着门框没有退。');
    assert.equal(s.storyAdvisor.value.turns.at(-1).reasoning, '先列提纲');
    s.storyAdvisor.value.focus = '再写一段';
    s.requestTrackedChatCompletion = async () => ({ content: '   ' });
    await s.runStoryAdvisor();
    assert.equal(s.storyAdvisor.value.error, '模型没有返回续写内容，请重试');
    assert.equal(s.storyAdvisor.value.turns.length, 1);
});

test('续写首行时间戳自动补正星期，并保留到分钟的时刻', async () => {
    const { s } = createAdvisor();
    s.storyAdvisor.value.focus = '续写一下：他推门进来。';
    s.requestTrackedChatCompletion = async () => ({ content: '【2025年03月25日 23时20分】\n\n他推门进来，把手里的袋子放在桌上。' });
    await s.runStoryAdvisor();
    assert.equal(s.storyAdvisor.value.error, '');
    assert.equal(s.storyAdvisor.value.turns.at(-1).text, '【2025年03月25日 星期二 23时20分】\n\n他推门进来，把手里的袋子放在桌上。');
    s.storyAdvisor.value.focus = '续写一下：她抬头。';
    s.requestTrackedChatCompletion = async () => ({ content: '【2025年03月25日 星期二 23时20分】\n\n她抬头。' });
    await s.runStoryAdvisor();
    assert.equal(s.storyAdvisor.value.turns.at(-1).text, '【2025年03月25日 星期二 23时20分】\n\n她抬头。');
    s.storyAdvisor.value.focus = '续写一下：清晨。';
    s.requestTrackedChatCompletion = async () => ({ content: '【2025年03月26日 07时】\n\n天亮了。' });
    await s.runStoryAdvisor();
    assert.equal(s.storyAdvisor.value.turns.at(-1).text, '【2025年03月26日 星期三 07时】\n\n天亮了。');
});

test('续写请求走流式输出，思考与正文实时写入草稿，完成后落入会话', async () => {
    const { s } = createAdvisor();
    const seen = {};
    s.storyAdvisor.value.focus = '你续写一下：苏打开了浴室门。';
    s.requestTrackedChatCompletion = async (request, type) => {
        Object.assign(seen, { stream: request.stream, type, label: request.requestLabel });
        request.onDelta({ reasoning: '先想一下两人的距离。', content: '' });
        seen.d1 = JSON.parse(JSON.stringify(s.storyAdvisor.value.draft));
        request.onDelta({ reasoning: '', content: '<think>她其实' });
        request.onDelta({ reasoning: '', content: '很想他。</think>\n\n水汽涌出来。' });
        seen.d2 = JSON.parse(JSON.stringify(s.storyAdvisor.value.draft));
        return { content: '<think>先想一下两人的距离。\n\n她其实很想他。</think>\n\n水汽涌出来。', reasoning: '' };
    };
    await s.runStoryAdvisor();
    assert.equal(seen.stream, true);
    assert.equal(seen.type, 'story_advisor');
    assert.equal(seen.label, '续写助手');
    assert.equal(seen.d1.reasoning, '先想一下两人的距离。');
    assert.equal(seen.d1.text, '');
    assert.equal(seen.d2.reasoning, '先想一下两人的距离。\n\n她其实很想他。');
    assert.equal(seen.d2.text, '水汽涌出来。');
    assert.equal(s.storyAdvisor.value.draft, null);
    const turn = s.storyAdvisor.value.turns.at(-1);
    assert.equal(turn.text, '水汽涌出来。');
    assert.equal(turn.reasoning, '先想一下两人的距离。\n\n她其实很想他。');
});

test('续写助手读取完整前情提要、角色资料与玩家资料，不截断长提要', async () => {
    const { s, ask } = createAdvisor();
    const longRecap = '第1天'.repeat(1500) + '末尾标记';
    s.getStoryRecapText = () => longRecap;
    s.user = { name: '陆清淮', description: '玩家设定', preferences: '偏好', person: 'second' };
    Object.assign(s.currentCharacter.value, {
        description: '角色描述', personality: '清冷又黏人', scenario: '宿舍场景',
        first_mes: '开场白文本', mes_example: '示例对白'
    });
    for (let i = 0; i < 30; i++) s.chatHistory.value.push({ id: 'm' + i, role: i % 2 ? 'assistant' : 'user', content: '第' + i + '条 ' + '长'.repeat(1200) });
    const request = await ask('续写一下：测试');
    const reference = referenceOf(request);
    assert.match(reference, /玩家：陆清淮/);
    assert.match(reference, /玩家描述：玩家设定/);
    assert.match(reference, /玩家偏好：偏好/);
    assert.match(reference, /人称偏好：第二人称/);
    assert.match(reference, /角色描述：角色描述/);
    assert.match(reference, /人物性格：清冷又黏人/);
    assert.match(reference, /示例对白（写法参考）：示例对白/);
    assert.match(reference, /开场白（语气参考）：开场白文本/);
    const recapMessages = request.messages.filter(message => message.content.includes('【前情提要'));
    assert.equal(recapMessages.length, 1);
    assert.ok(recapMessages[0].content.includes(longRecap));
    const historyMessages = request.messages.filter(message => message.content.includes('【未压缩原文'));
    assert.equal(historyMessages.length, 32);
    assert.ok(historyMessages.some(message => message.content.includes('第29条')));
});

test('重新回复沿用原请求与假设，不复用同一请求的旧稿，也不清空输入框', async () => {
    const { s, ask, requestLog } = createAdvisor();
    await ask('你续写一下：苏打开了浴室门。');
    const originalTurn = s.storyAdvisor.value.turns.at(-1);
    s.storyAdvisor.value.focus = '正在输入的新提纲';
    s.storyAdvisor.value.assumptions = '新假设';
    const before = requestLog.length;
    await s.rerollStoryAdvisorTurn(originalTurn);
    assert.equal(requestLog.length, before + 1);
    const rerollRequest = requestLog.at(-1);
    assert.equal(rerollRequest.messages.at(-1).content, '你续写一下：苏打开了浴室门。');
    const reference = referenceOf(rerollRequest);
    assert.doesNotMatch(reference, /【本轮假设】|【此前的续写记录/);
    const turns = s.storyAdvisor.value.turns;
    assert.equal(turns.length, 2);
    assert.equal(turns.at(-1).focus, originalTurn.focus);
    assert.equal(turns.at(-1).reroll, true);
    assert.equal(s.storyAdvisor.value.focus, '正在输入的新提纲');
    assert.equal(s.storyAdvisor.value.assumptions, '新假设');
});
