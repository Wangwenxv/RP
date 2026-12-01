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
            const idea = { title: '之后再约', next: '可关注各自安排。', basis: '已知课程和门禁。', choice: '是否发消息。' };
            return { content: JSON.stringify({ situation: '目前各自在忙。', directions: [idea, { ...idea, title: '留在原场景' }] }) };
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
        assert.equal(s.storyAdvisor.value.turns.at(-1).advice.directions[0].basis, '已知课程和门禁。');
        assert.equal(requestLog.length, total + 1);
        return JSON.parse(requestLog.at(-1).messages[1].content);
    };
    return { s, ask, switchScope: key => { s.closeStoryAdvisor(); scope = key; s.openStoryAdvisor(); } };
}
const analyze = options => createAdvisor(options).ask(options?.focus || '');

test('苏祈雪 v4 的周三共同课表、局面和玩家意图进入同一请求', async () => {
    const input = await analyze({ time: '2025-03-12 15:45', focus: '周三羽毛球和展览邀请' });
    assert.equal(input.storyTime, '2025-03-12 15:45（周三）');
    assert.equal(input.focus, '周三羽毛球和展览邀请');
    const schedule = input.worldInfo.find(entry => entry.title.startsWith('课表')).content;
    assert.equal(schedule.split('\n').filter(line => /^周三.*16:00—17:45 大学体育（羽毛球）/.test(line)).length, 2);
    assert.ok(input.worldInfo.some(entry => entry.title === '临时展览'));
    assert.ok(!input.worldInfo.some(entry => entry.content.includes('废弃规则标记')));
    assert.equal(input.geography.locations.user.placeId, 'lab-A');
    assert.equal(input.geography.locations.character.placeId, 'teaching-E');
    assert.ok(input.geography.routes.some(route => route.actor === 'character' && route.to.includes('羽毛球场') && route.walk.minutes));
});

test('主校门、侧门、宿舍三套规则独立，返宿路线估算能标出跨日门禁', async () => {
    const { geography } = await analyze({ time: '2025-03-12 23:55', focus: '晚上还要不要出西侧小门去贝岗' });
    assert.match(geography.entrances.find(place => place.name === '主校门').scene, /00:00—06:00 进出要登记学号/);
    assert.equal(geography.accessRules.find(rule => rule.places.includes('贝岗街口')).close, '23:00');
    assert.match(geography.accessRules.find(rule => rule.places.includes('南苑13栋')).restriction, /00:00—06:00.*登记、扣分/);
    const home = geography.routes.find(route => route.actor === 'user' && route.to === '南苑13栋');
    assert.equal(home.walk.arrival.at(-1).dayOffset, 1);
    assert.ok(home.walk.warnings.some(warning => warning.includes('00:00—06:00')));
});

test('地图被关闭且剧情时间未知时，省略地图和时间，仍能读取两人默认日程', async () => {
    const input = await analyze({ geography: false });
    assert.equal(input.geography, undefined);
    assert.equal(input.storyTime, undefined);
    assert.ok(input.worldInfo[0].title.startsWith('课表'));
});

test('追问会带旧讨论，正文编辑后只带当前事实，面板仍可回看历史', async () => {
    const { s, ask } = createAdvisor();
    await ask('怎么接下去？');
    s.closeStoryAdvisor();
    s.openStoryAdvisor();
    const followup = await ask('展开第二条');
    assert.equal(followup.discussion[0].focus, '怎么接下去？');
    s.chatHistory.value[1].content = '新的原文事实';
    const afterEdit = await ask('现在怎么接？');
    assert.equal(afterEdit.discussion.length, 0);
    assert.equal(afterEdit.recentRp.at(-1).text, '新的原文事实');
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
    assert.equal(picked.selectedSources[0].label, target.label);
    assert.equal(picked.assumptions, '本轮假设林晚在附近');
    assert.equal(picked.worldInfo.length + picked.recentRp.length, 0);
    s.worldInfo.value = JSON.parse(JSON.stringify(s.worldInfo.value));
    const reloaded = await ask('重新进入后的选材');
    assert.equal(reloaded.selectedSources[0].label, target.label);
    s.worldInfo.value.find(entry => entry.comment === target.label).enabled = false;
    const excluded = await ask('继续');
    assert.equal(excluded.assumptions, '');
    assert.equal(excluded.selectedSources.length + excluded.discussion.length, 0);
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
    assert.equal(other.geography, undefined);
    assert.equal(other.discussion.length, 0);
    assert.equal(other.assumptions, '');
    assert.equal(other.worldInfo[0].title, '人物关系·水手');
    assert.equal(other.recentRp[0].text, '航船已出港。');
    assert.doesNotMatch(JSON.stringify(other), /苏祈雪|羽毛球|主线私有假设/);
});
