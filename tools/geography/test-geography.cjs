const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const ctx = vm.createContext({ window: {}, console });
for (const name of ['built-in-content.js', 'geography.js', 'world-data.js', 'core-utils.js', 'app/30-geography.js']) vm.runInContext(fs.readFileSync(path.join(root, 'assets/js', name), 'utf8'), ctx);
const G = ctx.window.RPHubGeography, W = ctx.window.RPHubWorlds['jiangnan-south-campus'];
const card = JSON.parse(fs.readFileSync(path.join(root, 'card/suqixue/苏祈雪v2.json'), 'utf8'));
const bindings = card.data.extensions.rp_hub_geography.bindings;
const json = v => JSON.parse(JSON.stringify(v));
const message = (role, content, id) => ({ role, content, id });
test('用户35分钟路线标定，与旧12分钟相区别；结果包含误差和来源', () => {
    const r = G.route(W, '十三栋', '实验楼A栋');
    assert.equal(r.status, 'ok'); assert.equal(r.duration.typicalMinutes, 35);
    assert.ok(r.duration.rangeMinutes[0] >= 25 && r.duration.rangeMinutes[1] <= 50);
    assert.equal(r.confidence, 'estimated'); assert.match(r.calibration, /用户.*35分钟/);
    assert.ok(r.via.includes('地下隧道教学区入口'));
});
test('骑车单独按可骑道路寻路；时间与找车成本分开说明', () => {
    const r = G.route(W, '13栋', '实验楼A区', { mode: 'bike' });
    assert.ok(r.duration.typicalMinutes < 35); assert.ok(r.warnings.some(n => n.includes('可用性未知')));
    assert.match(r.duration.includes, /找车/);
    assert.match(r.duration.includes, /下车推行/);
});
test('不能用直线跨水；两条独立通路都切断后才不可达', () => {
    const w = json(W); w.edges = w.edges.filter(e => !(e.from === 'tunnel-west' && e.to === 'tunnel-east'));
    // 地下隧道之外，北三路→图书馆→环湖南侧石桥是第二条真实存在的路，切了隧道应走绕行而不是报不可达。
    const detour = G.route(w, '13栋', '实验楼A区');
    assert.equal(detour.status, 'ok'); assert.ok(detour.duration.typicalMinutes > 35); assert.ok(detour.via.some(n => n.includes('图书馆')));
    w.edges = w.edges.filter(e => !(e.from.startsWith('lake-') && e.to.startsWith('lake-')));
    assert.equal(G.route(w, '13栋', '实验楼A区').status, 'unreachable');
    assert.equal(G.route(W, '语心湖', '实验楼A区').status, 'unreachable');
});
test('模糊实验楼、下沉广场、篮球场返回多个候选；唯一别名可解析', () => {
    for (const q of ['实验楼', '下沉广场', '篮球场']) assert.equal(G.resolve(W, q).status, 'ambiguous_place');
    assert.equal(G.resolve(W, 'B栋').place.id, 'teaching-B'); assert.equal(G.resolve(W, '不存在的商场').status, 'unknown_place');
});
test('剧情时间与跨日到达/门禁风险，不采用计算机现实时间', () => {
    const r = G.route(W, '实验楼A区', '13栋', { time: '23:20' });
    assert.ok(r.warnings.some(n => n.includes('00:00—06:00')));
    assert.ok(!G.route(W, '实验楼A区', '13栋', { time: '22:40' }).warnings.some(n => n.includes('00:00—06:00')));
    // 00:00—06:00 是封闭时段，凌晨到达仍要提示；6 点开门后不再提示。
    assert.ok(G.route(W, '实验楼A区', '13栋', { time: '02:40' }).warnings.some(n => n.includes('00:00—06:00')));
    assert.ok(!G.route(W, '实验楼A区', '13栋', { time: '07:00' }).warnings.some(n => n.includes('00:00—06:00')));
    assert.ok(G.route(W, '南苑13栋', '贝岗街口', { time: '23:10' }).warnings.some(n => n.includes('23:00—06:00')));
    assert.equal(G.route(W, '实验楼A区', '13栋', { time: '23:50' }).arrival[1].dayOffset, 1);
    assert.equal(G.route(W, '13栋', '实验楼A区', { time: '25:90' }).status, 'invalid_time');
});
test('雨天时间增大；未标定地图不发明米数', () => {
    assert.ok(G.route(W, '13栋', '实验楼A区', { weather: 'rain' }).duration.typicalMinutes > 35);
    const w = json(W); delete w.metersPerUnit;
    assert.equal(G.route(w, '13栋', '实验楼A区').status, 'uncalibrated');
});
test('地图验证拒绝非法负长度/端点/重复ID', () => {
    for (const mutate of [w => w.edges[0].meters = -2, w => w.edges[0].from = 'missing', w => w.places.push(w.places[0])]) { const w = json(W); mutate(w); assert.throws(() => G.validate(w)); }
});
test('共址零距离，室内上下楼没有冒充实测', () => {
    const r = G.route(W, '图书馆一楼', '图书馆四楼');
    assert.equal(r.duration.typicalMinutes, 0); assert.match(r.duration.includes, /不含楼内上下楼/);
});
test('宿舍是住址，不自动定位；我在/我到了才形成位置', () => {
    assert.equal(G.project(W, [], bindings).user.status, 'unknown');
    const s = G.project(W, [message('user', '我在13栋', 'u'), message('assistant', '我在实验楼A区', 'a')], bindings);
    assert.equal(s.user.placeId, 'dorm-13'); assert.equal(s.character.placeId, 'lab-A'); assert.equal(s.user.messageId, 'u');
    assert.equal(G.project(W, [message('user', '我在宿舍呢')], bindings).user.placeId, 'dorm-13');
    assert.equal(G.project(W, [message('user', '我在13栋，你能来吗？')], bindings).user.placeId, 'dorm-13');
});
test('计划/条件/疑问/引用/附件/思考/工具均不作为当前地点', () => {
    const base = [message('user', '我在13栋')];
    for (const content of ['我准备去实验楼A区', '我要去实验楼A区', '我到实验楼A区就找你', '我在实验楼A区吗？', '“我在实验楼A区”', '<think>我在实验楼A区</think>好的', '> 我在实验楼A区']) assert.equal(G.project(W, [...base, message('user', content)], bindings).user.placeId, 'dorm-13', content);
    for (const m of [{ role: 'tool', content: '我在实验楼A区' }, { role: 'user', type: 'document', content: '我在实验楼A区' }]) assert.equal(G.project(W, [...base, m], bindings).user.placeId, 'dorm-13');
});
test('离开/在途中/否认/时间跳跃使旧位置失效；未知实验楼需要澄清', () => {
    const base = [message('user', '我在13栋')];
    for (const content of ['我离开了13栋', '我在去实验楼的路上', '我不在13栋了', '第二天']) assert.ok(!G.project(W, [...base, message('user', content)], bindings).user.placeId, content);
    assert.equal(G.project(W, [message('assistant', '我在实验楼')], bindings).character.status, 'ambiguous_place');
});
test('明确角色全名到达可定位；/geo只能由人类设定，不是工具修改位置', () => {
    assert.equal(G.project(W, [message('assistant', '苏祈雪来到实验楼A区')], bindings).character.placeId, 'lab-A');
    assert.equal(G.project(W, [message('assistant', '苏祈雪来到实验楼A区'), message('assistant', '苏祈雪离开了实验楼A区')], bindings).character.status, 'in_transit');
    assert.equal(G.project(W, [message('user', '/geo character 实验楼A区')], bindings).character.placeId, 'lab-A');
    assert.equal(G.project(W, [message('assistant', '/geo user 13栋')], bindings).user.status, 'unknown');
});
test('实际工具查询只返回局部资料；公共世界无角色住址/旧私人经历', () => {
    const r = G.execute(W, { user: {}, character: {} }, { operation: 'place', query: '图书馆' });
    assert.equal(r.access.close, '24:00'); assert.ok(JSON.stringify(r).length < 3500);
    const publicText = JSON.stringify(W.districts); assert.ok(!publicText.includes('她第一次跟他出去住')); assert.ok(!publicText.includes('他的固定位置'));
    assert.equal(G.execute(W, { user: {}, character: {} }, { operation: 'route', from: 'user', to: 'character' }).status, 'needs_location');
    assert.throws(() => G.execute(W, {}, { operation: 'status', mutate: '13栋' }));
});
test('角色卡不重复地理世界书；导入导出保留世界绑定和现有条目', () => {
    assert.ok(!card.data.character_book.entries.some(e => e.comment.startsWith('地理·')));
    const U = ctx.window.RPHubCardUtils;
    const imported = U.parseImportedCharacterCard(card);
    assert.equal(imported.worldInfoEntries.length, card.data.character_book.entries.length);
    assert.equal(imported.geography.worldId, W.id);
    assert.equal(U.buildCharacterCardData({ ...imported, worldInfo: imported.worldInfoEntries }).data.extensions.rp_hub_geography.worldId, W.id);
});

test('所有内置场景都有用途关键词；旧地图无关键词仍兼容，非法关键词拒绝', () => {
    assert.ok(W.places.filter(p => p.kind !== 'junction').every(p => p.keywords?.length));
    const old = json(W); old.places.forEach(p => delete p.keywords); G.validate(old);
    assert.equal(G.search(old, '图书馆').results[0].id, 'library');
    for (const value of [false, ['x'.repeat(41)], Array(33).fill('词'), ['']]) {
        const invalid = json(W); invalid.places[0].keywords = value; assert.throws(() => G.validate(invalid), /关键词/);
    }
});

test('用途和自然说法搜索返回三处独立快递点、介绍与匹配原因，不拿又康替代', () => {
    const parcelIds = ['parcel-canteen-1', 'parcel-canteen-2', 'parcel-shiyuan'];
    for (const query of ['快递', '取快递', '拿包裹', '你知道哪里取快递吗']) {
        const r = G.execute(W, {}, { operation: 'search', query });
        assert.equal(r.status, 'ok'); assert.deepEqual(json(r.results.slice(0, 3).map(p => p.id)), parcelIds);
        assert.ok(!r.results.some(p => ['youkang', 'student-center'].includes(p.id)));
        assert.ok(r.results.slice(0, 3).every(p => p.scene && p.match.terms.length && p.access.note && !p.access.close));
    }
    assert.equal(G.resolve(W, '快递站').status, 'ambiguous_place');
    assert.equal(G.resolve(W, '一饭后快递站').place.id, parcelIds[0]);
    assert.equal(G.resolve(W, '洗衣液').status, 'unknown_place');
    for (const query of ['中通', '菜鸟', '中通的衣服到了在哪拿']) {
        const r = G.search(W, query);
        assert.deepEqual(json(r.results.slice(0, 2).map(p => p.id)), parcelIds.slice(0, 2));
        assert.ok(r.results.slice(0, 2).every(p => /摊位|小棚子/.test(p.scene) && /取件码|通知/.test(p.usage)));
    }
    assert.equal(G.project(W, [message('user', '我要去快递站')]).user.status, 'unknown');
    assert.equal(G.project(W, [message('user', '我在快递站')]).user.status, 'ambiguous_place');
});

test('关键词优先于背景提及，空查询和无结果明确返回；full按需补完整介绍', () => {
    const w = json(W); w.places.push({ id: 'background', name: '背景建筑', point: [0, 0], scene: '从窗户能看见快递点，但不办理取件。' });
    assert.ok(G.search(w, '快递').results.slice(0, 3).every(p => p.id.startsWith('parcel-')));
    assert.ok(!G.search(w, '快递', { metadataOnly: true }).results.some(p => p.id === 'background'));
    assert.equal(G.execute(W, {}, { operation: 'search' }).status, 'needs_query');
    const missing = G.execute(W, {}, { operation: 'search', query: '校园唱片店' });
    assert.equal(missing.status, 'not_found'); assert.equal(missing.results.length, 0); assert.match(missing.note, /不得.*代替/);
    const full = G.execute(W, {}, { operation: 'search', query: '取快递', detail: 'full' });
    assert.equal(full.results[0].scene, W.places.find(p => p.id === 'parcel-canteen-1').scene);
});

test('吃饭、文具、维修、打印、充值等用途能发现对应地点；场景服务不被合并成超市', () => {
    for (const [query, id] of [['吃饭', 'canteen-1'], ['买本子', 'stationery-dorm-4'], ['修手机', 'repair-shiyuan'], ['剪头发', 'haircut-dorm-6'], ['空调充值', 'utilities-recharge']]) {
        assert.equal(G.search(W, query).results[0].id, id);
    }
    assert.ok(G.search(W, '打印').results.some(p => p.id === 'print-dorm-2'));
    assert.equal(G.route(W, '3栋', '一饭后快递点').status, 'ok');
    const bike = G.route(W, '3栋', '一饭后快递点', { mode: 'bike' });
    assert.equal(bike.status, 'ok'); assert.match(bike.duration.includes, /推行/);
    assert.equal(G.route(W, '13栋', '实验楼A区').duration.typicalMinutes, 35);
});

test('截图微信连发取件问题与RP都自动提供真实候选；不冒充当前位置或读取别人的记忆', () => {
    for (const channel of ['rp', 'wechat']) {
        const h = adapter();
        const contents = ['对啦，上次的衣服到啦', '填的你的名字，你去快递站找一下', '知道哪里取快递吗'];
        if (channel === 'wechat') h.s.wechatTimeline.value = contents.map((content, i) => ({ channel, ...message('user', content, 'p' + i) }));
        else h.s.chatHistory.value = [message('user', contents.join('\n'))];
        const before = json(h.status()), r = preparedPrompt(h.s.buildGeographyPrompt());
        assert.deepEqual(json(r.everyday.candidates.map(p => p.id)), ['parcel-canteen-1', 'parcel-canteen-2', 'parcel-shiyuan']);
        assert.ok(r.everyday.candidates.every(p => p.scene && !p.costs));
        assert.equal(r.everyday.origin.status, 'needs_location'); h.s.resetGeographyBudget(); assert.deepEqual(json(h.status()), before);
        assert.ok(!r.everyday.candidates.some(p => p.id === 'youkang'));
    }
    const h = adapter(); h.s.currentCharacter.value.geography.placeMemories['parcel-canteen-1'] = '她曾在这里取过一本书。';
    const r = h.s.executeGeographyTool({ id: 'search', function: { name: 'tool_geo', arguments: '{"operation":"search","query":"取快递"}' } });
    assert.equal(r.results[0].characterContext, '她曾在这里取过一本书。'); assert.ok(!r.results[1].characterContext);
});

test('动态关键词自动预取覆盖本图新地点；下一批普通回复不重放，别的世界不借江大资料', () => {
    const h = adapter(), custom = json(W);
    custom.places.find(p => p.id === 'stationery-dorm-4').keywords.push('装订论文');
    h.s.getGeographyWorld = () => custom;
    h.s.wechatTimeline.value = [{ channel: 'wechat', ...message('user', '你知道哪里装订论文吗') }];
    const r = preparedPrompt(h.s.buildGeographyPrompt());
    assert.equal(r.placeSearch.results[0].id, 'stationery-dorm-4'); assert.ok(r.placeSearch.results[0].match.terms.includes('装订论文'));
    h.s.wechatTimeline.value.push({ channel: 'wechat', ...message('assistant', '先问一下店家') }, { channel: 'wechat', ...message('user', '谢谢啦') });
    assert.ok(!h.s.buildGeographyPrompt().includes('本轮地理速查'));
    const other = { version: 1, id: 'other', places: [{ id: 'home', name: '家', point: [0, 0] }], edges: [] };
    assert.equal(G.search(other, '取快递').status, 'not_found');
    const generic = adapter(); generic.s.chatHistory.value = [message('user', '谢谢啦')];
    assert.ok(!generic.s.buildGeographyPrompt().includes('又康'));
});
function adapter() {
    let scope = 'a', loaded = 'a';
    const s = { currentCharacter: { value: { geography: json(card.data.extensions.rp_hub_geography) } }, chatHistory: { value: [] }, wechatTimeline: { value: [] }, getCurrentStoryBranchScopeId: () => scope, getLoadedWechatScopeId: () => loaded,
        getEnabledActiveTools: () => [], buildActiveToolDefinitions: () => [], parseNativeActiveToolCall: () => ({}), shouldRequireActiveToolCall: () => false, getActiveToolInvocationReminder: () => '' };
    ctx.window.RPHubAppSections.geography(s);
    return { s, switchScope() { scope = 'b'; }, setLoaded() { loaded = scope; }, status() { return s.executeGeographyTool({ function: { name: 'tool_geo', arguments: '{"operation":"status"}' } }).locations; } };
}

test('楼名加房号仅定位所属建筑；精确房间条目优先，问句与计划不设位置', () => {
    for (const query of ['B栋401', 'B栋 401教室', 'B栋-401室']) {
        const hit = G.resolve(W, query); assert.equal(hit.place.id, 'teaching-B'); assert.equal(hit.subLocation.room, '401');
    }
    const state = G.project(W, [message('user', '我在B栋401'), message('user', '你在图书馆吗？')]);
    assert.equal(state.user.placeId, 'teaching-B'); assert.equal(state.user.subLocation.room, '401'); assert.equal(state.character.status, 'unknown');
    assert.equal(G.project(W, [message('user', '我要去B栋401')]).user.status, 'unknown');
    assert.equal(G.project(W, [message('user', '我在B栋401吗？')]).user.status, 'unknown');
    assert.equal(G.resolve(W, '陌生B栋401').status, 'unknown_place');
    const w = json(W); w.places.push({ id: 'room-b401', name: 'B栋401', point: [100, 100], kind: 'room' });
    assert.equal(G.resolve(w, 'B栋401').place.id, 'room-b401');
    assert.ok(G.route(W, 'B栋401', '图书馆').warnings.some(s => s.includes('楼内')));
});

test('微信本次连发同时预取B栋和图书馆简介，不把图书馆问句变成角色位置', () => {
    const h = adapter(); h.s.wechatTimeline.value = ['8点左右', '多穿衣服了没', '你在图书馆吗？', '我在B栋401'].map((content, i) => ({ channel: 'wechat', ...message('user', content, 'w' + i) }));
    const prompt = h.s.buildGeographyPrompt(); const result = JSON.parse(prompt.split('）：').at(-1).trim());
    assert.deepEqual(json(result.mentionedPlaces.map(p => p.id)), ['teaching-B', 'library']);
    assert.equal(result.mentionedPlaces[1].function, '借阅与自习'); assert.equal(result.mentionedPlaces[1].access.close, '24:00');
    assert.equal(result.locations.user.placeId, 'teaching-B'); assert.equal(result.locations.character.status, 'unknown');
    assert.ok(!prompt.includes('【空间性格】')); assert.ok(prompt.length < 6000);
    h.s.wechatTimeline.value.push({ channel: 'wechat', ...message('assistant', '我不在图书馆'), }, { channel: 'wechat', ...message('user', '谢谢啦') });
    assert.ok(!h.s.buildGeographyPrompt().includes('本轮地理速查'));
    h.s.wechatTimeline.value.push({ channel: 'wechat', role: 'user', type: 'image', content: 'attachment' });
    assert.ok(!h.s.buildGeographyPrompt().includes('本轮地理速查'));
});

const preparedPrompt = prompt => JSON.parse(prompt.split('\n').find(line => line.startsWith('本轮地理速查')).split('）：').at(-1));

test('又康可独立定位、按用途搜索，并沿活动中心同址路网计算', () => {
    assert.equal(G.resolve(W, '又康').place.id, 'youkang');
    assert.equal(G.resolve(W, '又康超市').place.id, 'youkang');
    for (const query of ['日用品', '洗衣液', '牙膏']) assert.equal(G.execute(W, {}, { operation: 'search', query }).results[0].id, 'youkang');
    assert.equal(G.route(W, '3栋', '又康').duration.typicalMinutes, G.route(W, '3栋', '活动中心').duration.typicalMinutes);
    assert.ok(G.route(W, '3栋', '又康').warnings.some(n => /店内.*排队/.test(n)));
    assert.deepEqual(json(G.execute(W, {}, { operation: 'search', query: '跑步' }).results.slice(0, 2).map(p => p.id)), ['turf', 'stadium']);
});

test('无地点名的日用品抱怨预取候选；住址与用户位置不冒充角色当前位置', () => {
    const h = adapter(); h.s.chatHistory.value = [message('user', '我在13栋', 'u1'), message('user', '洗衣液又用完了...')];
    const before = json(h.status()), prompt = h.s.buildGeographyPrompt(), r = preparedPrompt(prompt);
    assert.equal(r.everyday.possibleNeeds[0].id, 'daily-supplies');
    assert.match(r.everyday.possibleNeeds[0].label, /可能.*抱怨/);
    assert.equal(r.everyday.candidates[0].id, 'youkang'); assert.equal(r.everyday.origin.status, 'needs_location');
    assert.ok(!r.everyday.candidates[0].costs); h.s.resetGeographyBudget(); assert.deepEqual(json(h.status()), before);
    assert.match(prompt, /顺路必须有既定行程依据/); assert.match(prompt, /库存、临时占用未知/);
    assert.ok(!r.reach); assert.ok(prompt.length < 2200);
});

test('跑步默认候选假草；实际往返成本与当前角色的短记忆进入预取', () => {
    const h = adapter(); h.s.currentCharacter.value.geography.placeMemories.turf = '她喜欢傍晚去假草慢跑。'.repeat(30);
    h.s.chatHistory.value = [message('user', '我在13栋'), message('assistant', '我在3栋'), message('user', '陪我去跑步')];
    const prompt = h.s.buildGeographyPrompt(), r = preparedPrompt(prompt);
    assert.deepEqual(json(r.everyday.candidates.map(p => p.id)), ['turf', 'stadium']);
    const p = r.everyday.candidates[0]; assert.equal(r.everyday.origin.name, '北苑3栋');
    assert.equal(p.costs.walk.oneWay, 36); assert.equal(p.costs.walk.roundTrip, 72);
    assert.equal(p.costs.bike.oneWay, 16); assert.equal(p.costs.bike.roundTrip, 32);
    assert.equal(p.costs.walk.confidence, 'estimated'); assert.ok(p.characterContext.length <= 140);
    assert.match(r.everyday.candidates[1].usage, /校运会.*田径队/); assert.ok(prompt.length < 3600);
    h.s.chatHistory.value.push(message('user', '陪我去真草场跑步'));
    assert.equal(preparedPrompt(h.s.buildGeographyPrompt()).places.to.id, 'stadium');
    assert.match(h.s.buildGeographyPrompt(), /明确指定的地点优先/);
    h.s.currentCharacter.value.geography.placeMemories = {};
    assert.ok(!preparedPrompt(h.s.buildGeographyPrompt()).everyday.candidates.some(p => p.characterContext));
    h.s.chatHistory.value.push(message('assistant', '先把作业做完吧'), message('user', '谢谢啦'));
    assert.ok(!h.s.buildGeographyPrompt().includes('本轮地理速查')); assert.ok(!h.s.buildGeographyPrompt().includes('possibleNeeds'));
});

test('明确提及地点的自动预取也带私人记忆；微信连发合并两类需求且遵守brief预算', () => {
    const h = adapter(); h.s.chatHistory.value = [message('user', '你在图书馆吗？')];
    assert.match(preparedPrompt(h.s.buildGeographyPrompt()).mentionedPlaces[0].characterContext, /她下午在四楼/);
    h.s.chatHistory.value = [];
    h.s.wechatTimeline.value = [message('assistant', '我在3栋'), message('user', '洗衣液又用完了'), message('user', '陪我去跑步')].map(m => ({ ...m, channel: 'wechat' }));
    const r = preparedPrompt(h.s.buildGeographyPrompt());
    assert.deepEqual(json(r.everyday.possibleNeeds.map(n => n.id)), ['daily-supplies', 'running']);
    assert.equal(r.everyday.candidates.length, 3); assert.ok(JSON.stringify(r).length < 6000);
    h.s.wechatTimeline.value.push({ channel: 'wechat', ...message('assistant', '晚点再说') }, { channel: 'wechat', role: 'user', type: 'image', content: 'attachment' });
    assert.ok(!h.s.buildGeographyPrompt().includes('possibleNeeds'));
});

test('新生活资料保持世界隔离；复杂本轮不会挤掉已有位置与路线', () => {
    const w = json(W); delete w.everyday;
    assert.equal(G.everydayContext(w, {}, '陪我去跑步'), null);
    assert.equal(G.needs(W, '谢谢啦').length, 0);
    const h = adapter(); h.s.chatHistory.value = [message('user', '我在13栋'), message('assistant', '我在3栋'), message('user', '洗衣液用完了，陪我去跑步，然后去图书馆和B栋、一饭、13栋')];
    const r = preparedPrompt(h.s.buildGeographyPrompt());
    assert.equal(r.status, 'ok'); assert.ok(r.routes.walk.duration); assert.equal(r.locations.character.placeId, 'dorm-3');
    assert.ok(r.everyday.candidates.length <= 3); assert.ok(JSON.stringify(r).length <= 6000);
    for (const mutate of [w => w.everyday.needs[0].places.push('missing'), w => w.everyday.needs[0].terms = ['x'.repeat(41)], w => w.places[0].services = [false], w => w.places[0].usage = 'x'.repeat(181)]) {
        const invalid = json(W); mutate(invalid); assert.throws(() => G.validate(invalid));
    }
});

test('往返沿两个方向分别寻路，单行路不能简单乘二或编造返回时间', () => {
    const w = { version: 1, id: 'one-way', places: ['home', 'shop', 'bridge'].map((id, i) => ({ id, name: id, point: [i, 0] })),
        edges: [['home', 'shop', 75], ['shop', 'bridge', 150], ['bridge', 'home', 150]].map(([from, to, meters]) => ({ id: from + to, from, to, meters, provenance: 'measured', modes: ['walk'], oneWay: true })),
        everyday: { knowledge: [], needs: [{ id: 'buy', label: '买东西', terms: ['买东西'], places: ['shop'] }] } };
    G.validate(w);
    const cost = () => G.everydayContext(w, { character: { placeId: 'home' } }, '买东西').candidates[0].costs;
    assert.equal(cost().walk.oneWay, 1); assert.equal(cost().walk.roundTrip, 5); assert.equal(cost().bike.status, 'unreachable');
    w.edges.pop(); assert.equal(cost().walk.returnStatus, 'unreachable'); assert.equal(cost().walk.roundTrip, undefined);
});

test('同条多个地点预取与长别名去重，不超过四个；RP也读取本轮多个提及地点', () => {
    assert.deepEqual(json(G.mentions(W, '图书馆和B栋')), ['图书馆', 'B栋']);
    assert.ok(G.mentions(W, '图书馆一楼通宵自习室').length <= 1);
    assert.ok(G.mentions(W, 'B栋 图书馆 13栋 3栋 一饭 二饭 实验楼A区').length <= 4);
    const h = adapter(); h.s.chatHistory.value = [message('assistant', '好'), message('user', '你在图书馆吗？我在B栋401')];
    const result = JSON.parse(h.s.buildGeographyPrompt().split('）：').at(-1).trim());
    assert.equal(result.mentionedPlaces.length, 2); assert.equal(result.locations.character.status, 'unknown');
});
test('微信和RP按镜像锚点重放，后续RP不能被较早微信位置覆盖', () => {
    const h = adapter(), s = h.s;
    s.chatHistory.value = [message('user', '我在13栋', 'r1'), message('user', '我在图书馆', 'r2')];
    s.wechatTimeline.value = [{ channel: 'rp', rpMsgId: 'r1' }, { channel: 'wechat', ...message('user', '我在3栋', 'w1') }, { channel: 'rp', rpMsgId: 'r2' }];
    assert.equal(h.status().user.placeId, 'library');
    s.chatHistory.value[1].content = '我在二饭'; assert.equal(h.status().user.placeId, 'canteen-2');
    s.chatHistory.value.pop(); assert.equal(h.status().user.placeId, 'dorm-3');
});
test('分支切换不继承旧微信位置；重新载入/无地图角色不会出现工具', () => {
    const h = adapter(); h.s.wechatTimeline.value = [{ channel: 'wechat', ...message('user', '我在13栋') }];
    assert.equal(h.status().user.placeId, 'dorm-13');
    h.switchScope(); assert.equal(h.status().user.status, 'unknown');
    h.s.currentCharacter.value = {}; assert.equal(h.s.geographyTools().length, 0); assert.equal(h.s.getEnabledActiveTools().length, 0);
});
test('两边已确认时自动注入35分钟约束；个人地点记忆只由本角色读取', () => {
    const h = adapter(); h.s.chatHistory.value = [message('user', '我在13栋'), message('assistant', '我在实验楼A区')];
    assert.match(h.s.buildGeographyPrompt(), /typicalMinutes":35/);
    const r = h.s.executeGeographyTool({ function: { name: 'tool_geo', arguments: '{"operation":"place","query":"图书馆"}' } });
    assert.match(r.characterContext, /她下午在四楼/);
    assert.equal(h.s.getEnabledActiveTools()[0].callName, 'tool_geo'); assert.equal(h.s.buildActiveToolDefinitions(h.s.getEnabledActiveTools())[0].function.name, 'tool_geo');
});
test('context一次返回风采园功能、位置、步行与骑车时间，默认只给片区与坐标，不传区域长文', () => {
    const locations = G.project(W, [message('user', '我在风采园，你在哪里？'), message('assistant', '我在实验楼A区')], bindings);
    const r = G.execute(W, locations, { operation: 'context', query: '风采园' });
    assert.equal(r.status, 'ok'); assert.equal(r.places.to.id, 'canteen-3');
    assert.match(r.places.to.function, /食堂/); assert.match(r.places.to.scene, /南苑西南/);
    assert.equal(r.locations.character.placeId, 'lab-A'); assert.equal(r.routes.walk.status, 'ok'); assert.equal(r.routes.bike.status, 'ok');
    assert.ok(r.routes.bike.duration.typicalMinutes < r.routes.walk.duration.typicalMinutes);
    assert.equal(r.locations.user.zone, '生活区'); assert.equal(r.locations.user.point.length, 2);
    assert.equal(r.locations.relation.userToCharacter.bearing, '东北方'); assert.ok(r.locations.relation.userToCharacter.straightMeters > 0);
    assert.ok(r.reach.rows.length > 0); assert.ok(r.reach.rows.every(row => Number.isFinite(row.walk)));
    assert.ok(JSON.stringify(r).length < 3000); assert.ok(!JSON.stringify(r).includes('coordinateSystem')); assert.ok(!JSON.stringify(r).includes('district'));
});
test('一方位置未知时，速查给出从已确认一方到常去地点的分钟表', () => {
    const locations = G.project(W, [message('user', '我在13栋，你能来吗？')], bindings);
    const r = G.execute(W, locations, { operation: 'context', query: '13栋' });
    assert.equal(r.status, 'needs_location'); assert.equal(r.reach.from, '南苑13栋');
    assert.equal(r.reach.rows.find(x => x.name === '实验楼A区').walk, 35);
    assert.ok(!r.reach.rows.some(x => x.name === '南苑13栋'));
    assert.equal(G.execute(W, { user: {}, character: {} }, { operation: 'context' }).reach, undefined);
});
test('batch一次取多个独立查询，保留未知地点结果，并拒绝嵌套/超额/非法参数', () => {
    const r = G.execute(W, {}, { operation: 'batch', requests: [{ operation: 'place', query: '风采园' }, { operation: 'route', from: '13栋', to: '实验楼A区' }, { operation: 'place', query: '不存在' }] });
    assert.equal(r.results.length, 3); assert.equal(r.results[1].result.duration.typicalMinutes, 35); assert.equal(r.results[2].result.status, 'unknown_place');
    for (const requests of [[], Array(5).fill({ operation: 'status' }), [{ operation: 'batch', requests: [{ operation: 'status' }] }], [{ operation: 'status', mutate: '13栋' }]]) assert.throws(() => G.execute(W, {}, { operation: 'batch', requests }));
});
test('full按需返回坐标与丰富背景；brief返回预算内的行动事实', () => {
    const brief = G.execute(W, {}, { operation: 'place', query: '风采园' });
    const full = G.execute(W, {}, { operation: 'place', query: '风采园', detail: 'full' });
    assert.ok(!brief.coordinates); assert.equal(full.coordinates.point.length, 2); assert.ok(full.district.length > 300);
    const r = G.boundResult({ status: 'ok', scene: '背景'.repeat(6000), duration: { typicalMinutes: 35 }, access: { close: '23:00' }, warnings: ['门禁'] });
    assert.equal(r.duration.typicalMinutes, 35); assert.equal(r.access.close, '23:00'); assert.equal(r.warnings[0], '门禁'); assert.ok(JSON.stringify(r).length < 6000);
});
test('明确地理问题预取无需模型查询；普通确认不注入区域资料，预取不修改位置', () => {
    const h = adapter(); h.s.chatHistory.value = [message('assistant', '我在实验楼A区'), message('user', '我在风采园，你在哪里？')];
    const p = h.s.buildGeographyPrompt(); assert.match(p, /本轮地理速查/); assert.match(p, /南苑西南/); assert.match(p, /"bike"/);
    h.s.chatHistory.value.push(message('user', '谢谢啦')); assert.ok(!h.s.buildGeographyPrompt().includes('本轮地理速查'));
    assert.equal(h.status().user.placeId, 'canteen-3');
});
test('同轮重复查询引用已有结果，参数键序不同也去重；下一轮预算重置', () => {
    const h = adapter();
    const call = (id, args) => ({ id, function: { name: 'tool_geo', arguments: JSON.stringify(args) } });
    assert.equal(h.s.executeGeographyTool(call('first', { operation: 'place', query: '风采园' })).id, 'canteen-3');
    const duplicate = h.s.executeGeographyTool(call('second', { query: '风采园', operation: 'place' }));
    assert.equal(duplicate.status, 'already_returned'); assert.equal(duplicate.referenceCallId, 'first');
    h.s.resetGeographyBudget(); assert.equal(h.s.executeGeographyTool(call('third', { operation: 'place', query: '风采园' })).status, 'ok');
});
test('同轮4次调用与12000字符成功资料预算；scope变化不会引用旧查询', () => {
    const h = adapter(); const call = { id: 'a', function: { name: 'tool_geo', arguments: '{"operation":"status"}' } };
    h.s.geographyToolBudget.used = 11999; assert.equal(h.s.executeGeographyTool(call).status, 'budget_exhausted');
    h.s.resetGeographyBudget(); assert.equal(h.s.executeGeographyTool(call).status, 'ok'); h.switchScope(); assert.equal(h.s.executeGeographyTool(call).status, 'ok');
    h.s.executeGeographyTool(call); h.s.executeGeographyTool(call); assert.equal(h.s.executeGeographyTool(call).status, 'budget_exhausted');
});
test('微信地理调用可超过四次，重复查询复用与字符预算继续生效', () => {
    const h = adapter(), budget = h.s.createGeographyBudget(); budget.unlimitedCalls = true;
    const call = { id: 'first', function: { name: 'tool_geo', arguments: '{"operation":"status"}' } };
    assert.equal(h.s.executeGeographyTool(call, budget, { channel: 'wechat' }).status, 'ok');
    for (let i = 0; i < 9; i++) assert.equal(h.s.executeGeographyTool({ ...call, id: 'repeat-' + i }, budget, { channel: 'wechat' }).status, 'already_returned');
    assert.equal(budget.calls, 10);
    budget.seen.clear(); budget.used = 12000;
    assert.equal(h.s.executeGeographyTool(call, budget, { channel: 'wechat' }).status, 'budget_exhausted');
});
