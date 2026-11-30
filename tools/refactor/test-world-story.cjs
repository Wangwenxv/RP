const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./world-engine-harness.cjs');

const continueRp = { kind: 'rp', conversationId: 'rp-main', worldContinue: true };
const beat = (actorId, delayMinutes, text) => ({ title: text, actorId, delayMinutes, text });
const plan = { title: '校园展览', beats: [
    beat('suqixue', 0, '院系发布征集通知'),
    beat('qing', 30, '校内公告新增截止时间'),
    beat('suqixue', 10, '最终名单已公开')
] };
const configure = (h, plan) => h.update({}, [{ kind: 'story.arc_configured', actorId: 'player',
    access: { principals: [] }, payload: { plan } }]);
const story = h => h.context.window.RPHubWorldStory.state(h.snapshot);
const act = text => ({ decision: 'act', actions: [{ kind: 'act', text }], referencedEvidenceIds: [] });
const quiet = request => request.purpose === 'narrator' ? { content: '公告更新了。' } : { decision: 'silent', actions: [] };

test('空输入续演由 NPC 接手，同一时刻无玩家输入，且无需剧情计划', async () => {
    const h = await harness();
    const before = h.snapshot.storyTime;
    await h.run(continueRp, request => {
        if (request.purpose === 'narrator') {
            const packet = JSON.parse(request.messages.at(-1).content);
            assert.equal(packet.playerInput, '');
            assert.equal(packet.worldContinued, true);
            assert.equal(packet.acceptedEvents.length, 1);
            return { content: '他把资料收了起来。' };
        }
        assert.equal(request.purpose, 'actor');
        assert.match(JSON.stringify(request.messages), /玩家没有新增行动或回复/);
        return act('他把资料收了起来。');
    });
    assert.equal(h.snapshot.storyTime, before);
    assert.equal(h.snapshot.events.some(e => e.kind === 'player.input'), false);
    assert.equal(h.snapshot.events.filter(e => e.kind === 'narration.published').length, 1);
    await assert.rejects(h.run({ ...continueRp, kind: 'wechat', conversationId: 'group' }), /在 RP 中单独发起/);
    await assert.rejects(h.run({ ...continueRp, text: '我来了' }), /在 RP 中单独发起/);
});

test('到期事件只在玩家续演时出现，普通输入和拒绝保留原文，下一场显式推钟', async () => {
    const h = await harness();
    await configure(h, plan);
    await h.run({ kind: 'rp', conversationId: 'rp-main', actorIds: ['suqixue'], text: '我今晚不参加。' }, request => {
        assert.doesNotMatch(JSON.stringify(request.messages), /院系发布征集通知/);
        return quiet(request);
    });
    assert.equal(story(h).revealed.length, 0);
    await h.run(continueRp, request => {
        if (request.purpose === 'narrator') {
            const packet = JSON.parse(request.messages.at(-1).content);
            assert.equal(packet.acceptedEvents[0].payload.evidenceStatus, 'story_beat');
            assert.equal(packet.acceptedEvents[0].playerCharacterObserved, false);
        } else {
            assert.equal(request.actorId, 'suqixue');
            assert.match(JSON.stringify(request.messages), /院系发布征集通知/);
            assert.doesNotMatch(JSON.stringify(request.messages), /校内公告新增截止时间|最终名单已公开/);
        }
        return quiet(request);
    });
    await h.run(continueRp, request => {
        assert.doesNotMatch(JSON.stringify(request.messages), /院系发布征集通知|校内公告新增截止时间/);
        return quiet(request);
    });
    assert.equal(story(h).revealed.length, 1);
    assert.equal(h.snapshot.storyTime, '2026-05-12T17:00:00');
    await h.run({ ...continueRp, advanceToBeat: true }, quiet);
    assert.equal(h.snapshot.storyTime, '2026-05-12T17:30:00');
    assert.deepEqual(Array.from(story(h).revealed, e => e.actorId), ['suqixue', 'qing']);
    assert.deepEqual(Array.from(h.snapshot.events.filter(e => e.kind === 'player.input'), e => e.payload.text), ['我今晚不参加。']);
    const projections = h.context.window.RPHubWorldProjections;
    for (const e of story(h).revealed) {
        assert.equal(projections.hasObserved(h.snapshot, e.eventId, e.actorId), true);
        assert.equal(projections.hasObserved(h.snapshot, e.eventId, 'player'), false);
        assert.equal(projections.hasObserved(h.snapshot, e.eventId, 'linwan'), false);
    }
    await h.run({ ...continueRp, advanceToBeat: true }, quiet);
    assert.equal(h.snapshot.storyTime, '2026-05-12T17:40:00');
    assert.equal(story(h).revealed.length, 3);
    assert.equal(story(h).next, undefined);
    await assert.rejects(h.run({ ...continueRp, advanceToBeat: true }), /没有可推进的下一场/);
});

test('剧情事件、失败重试、分叉、停用与世界包往返使用同一分支记录', async () => {
    const h = await harness();
    await configure(h, plan);
    const checkpoint = h.snapshot.events.at(-1).seq;
    await assert.rejects(h.run(continueRp, request => {
        if (request.purpose === 'narrator') throw new Error('旁白暂时失败');
        return act('苏祈雪记下公告。');
    }), /旁白暂时失败/);
    const failed = Object.values(h.snapshot.turns).at(-1);
    assert.equal(story(h).revealed.length, 1);
    await h.retry(failed.turnId, request => { assert.equal(request.purpose, 'narrator'); return quiet(request); });
    assert.equal(story(h).revealed.length, 1);
    assert.equal(h.snapshot.events.filter(e => e.kind === 'action.committed').length, 1);
    const { sessionId, branchId } = h.snapshot;
    const fork = await h.Store.fork({ sessionId, branchId, atSeq: checkpoint, name: '重来' });
    const WorldStory = h.context.window.RPHubWorldStory;
    assert.equal(WorldStory.state(fork).revealed.length, 0);
    const imported = await h.Store.importSession(await h.Store.exportSession(sessionId));
    assert.equal(WorldStory.state(imported).revealed.length, 0);
    assert.equal(WorldStory.state(await h.Store.load(imported.sessionId, branchId)).revealed.length, 1);
    await configure(h, null);
    assert.equal(story(h), null);
    assert.equal(h.snapshot.events.filter(e => e.payload.evidenceStatus === 'story_beat').length, 1);
});

test('世界包拒绝提前生效或未按指定人物范围授权的剧情事件', async () => {
    const h = await harness();
    await configure(h, { title: plan.title, beats: [plan.beats[1]] });
    await h.run({ ...continueRp, advanceToBeat: true }, quiet);
    const pkg = await h.Store.exportSession(h.snapshot.sessionId);
    const forged = pkg.session.branches.main.events.find(e => e.payload.evidenceStatus === 'story_beat');
    forged.access.principals.push('player');
    await assert.rejects(h.Store.importSession(pkg), /观察范围不一致/);
    forged.access.principals.pop();
    forged.storyTime = '2026-05-12T17:29:00';
    await assert.rejects(h.Store.importSession(pkg), /观察范围不一致/);
});

test('导演只取角色设定和近期 RP，返回可编辑草稿，错误人物不能成为知情者', async () => {
    const h = await harness();
    await h.run({ kind: 'wechat', conversationId: 'dm-player-qing', text: '仅私聊可见' });
    await h.run({ kind: 'rp', conversationId: 'rp-main', text: '在校园里逛了逛' }, quiet);
    const Story = h.context.window.RPHubWorldStory;
    const generated = await Story.propose({ snapshot: h.snapshot, modelRunner: request => {
        assert.equal(request.purpose, 'story-planner');
        assert.equal(request.tools, undefined);
        const packet = JSON.parse(request.messages.at(-1).content);
        assert.match(JSON.stringify(packet), /在校园里逛了逛|合成测试卡/);
        assert.doesNotMatch(JSON.stringify(packet), /仅私聊可见/);
        return { content: JSON.stringify(plan) };
    } });
    assert.deepEqual(plain(generated), plan);
    assert.equal(story(h), null);
    await assert.rejects(Story.propose({ snapshot: h.snapshot, modelRunner: () => ({ title: '错', beats: [beat('player', 0, '玩家参与')] }) }), /参与剧情的 NPC/);
});
