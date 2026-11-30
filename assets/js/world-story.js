// Optional story outlines belong to the author. Only a revealed event enters character evidence.
(function () {
    const M = () => window.RPHubWorldModel;
    const activeActors = snapshot => snapshot.definition.actors.filter(a => a.actorId !== snapshot.definition.playerActorId
        && a.enabled !== false && a.card);
    const newBeat = actorId => ({ title: '', actorId, delayMinutes: 0, text: '' });

    function normalizePlan(plan, definition, { requireActive = false } = {}) {
        const cleanText = (value, max, label) => {
            if (typeof value !== 'string' || !value.trim() || value.trim().length > max) M().fail(`${label}须为 1–${max} 字`);
            return value.trim();
        };
        if (!Array.isArray(plan?.beats) || !plan.beats.length || plan.beats.length > 6) M().fail('一条剧情需要 1–6 个事件');
        const title = cleanText(plan.title, 60, '剧情名称');
        const beats = plan.beats.map((beat, i) => {
            const actor = definition.actors.find(a => a.actorId === beat?.actorId && a.actorId !== definition.playerActorId);
            if (!actor || (requireActive && (!actor.card || actor.enabled === false))) M().fail(`事件 ${i + 1} 需要一位参与剧情的 NPC 先得知`);
            if (!Number.isSafeInteger(beat.delayMinutes) || beat.delayMinutes < 0 || beat.delayMinutes > 43200) M().fail(`事件 ${i + 1} 的间隔须为 0–43200 分钟`);
            return { title: cleanText(beat.title, 60, `事件 ${i + 1} 的名称`), actorId: actor.actorId,
                delayMinutes: beat.delayMinutes, text: cleanText(beat.text, 420, `事件 ${i + 1} 的内容`) };
        });
        return { title, beats };
    }

    function state(snapshot) {
        const entry = snapshot?.events.findLast(e => e.kind === 'story.arc_configured');
        const plan = entry?.payload.plan;
        if (!plan) return null;
        const revealed = snapshot.events.filter(e => e.kind === 'world.fact_asserted' && e.payload.evidenceStatus === 'story_beat'
            && e.payload.storyArcId === entry.eventId);
        const next = plan.beats[revealed.length];
        const baseTime = M().storyTimeNumber(revealed.at(-1)?.storyTime || entry.storyTime);
        const due = next && new Date(baseTime + next.delayMinutes * 60000).toISOString().slice(0, 19);
        return { plan, arcId: entry.eventId, revealed, next, due: Number.isFinite(M().storyTimeNumber(due)) ? due : null,
            nextActorActive: !!next && activeActors(snapshot).some(a => a.actorId === next.actorId) };
    }

    function beatAt(snapshot, storyTime) {
        const current = state(snapshot);
        if (!current?.due || !current.nextActorActive || !(M().storyTimeNumber(storyTime) >= M().storyTimeNumber(current.due))) return null;
        return { actorId: current.next.actorId, title: current.next.title, text: current.next.text, arcId: current.arcId };
    }

    function validateEvent(event, snapshot) {
        const { payload, access, actorId } = event;
        if (event.kind === 'story.arc_configured') {
            if (actorId !== snapshot.definition.playerActorId || access.principals.length) M().fail('剧情大纲只供作者编辑');
            if (payload.plan !== null) normalizePlan(payload.plan, snapshot.definition);
            return;
        }
        // Replaying history in a revised world may encounter an NPC since disabled.
        const current = state(snapshot);
        const next = current?.next;
        if (!next || !current.due || snapshot.conversations.find(c => c.conversationId === event.conversationId)?.kind !== 'rp'
            || M().storyTimeNumber(event.storyTime) < M().storyTimeNumber(current.due) || payload.storyArcId !== current.arcId
            || payload.text !== next.text || payload.title !== next.title || actorId !== next.actorId
            || access.principals.length !== 1 || access.principals[0] !== actorId || !event.causedBy?.includes(current.arcId)) {
            M().fail('剧情事件与当前分支的大纲、时间或观察范围不一致');
        }
    }

    function demo(snapshot) {
        const actor = activeActors(snapshot).find(a => M().cardData(a.card).name === '苏祈雪');
        if (!actor) return null;
        const { actorId, name } = actor;
        return { title: '照片该怎么用', beats: [
            { title: '一则征集', actorId, delayMinutes: 0,
                text: `${name}看见院里公开征集校园生活照片。征集说明只写了“入选照片将用于校园宣传”，没说照片会放在哪里，也没说之后能不能撤下。` },
            { title: '补充说明', actorId, delayMinutes: 30,
                text: `院里更新了征集说明，${name}看见新规则：作品可用背影或校园实景，第二天公开展示入选作品，提交前可以问清署名和撤回方式。` },
            { title: '展示名单', actorId, delayMinutes: 1440,
                text: `${name}得知院里的校园照片展已经公布展示名单。公告只提示名单可以查阅，正文没有列出入选人。` }
        ] };
    }

    async function propose({ snapshot, apiConfig, signal, modelRunner }) {
        const Runtime = window.RPHubActorRuntime;
        const actors = activeActors(snapshot).slice(0, 12).map(actor => {
            const card = M().cardData(actor.card);
            const entries = card.character_book?.entries || card.worldInfo || [];
            return { actorId: actor.actorId, name: actor.name, profile: String(actor.publicProfile || '').slice(0, 500),
                card: [card.description, card.personality].filter(Boolean).join('\n').slice(0, 3600),
                worldBook: (Array.isArray(entries) ? entries : []).filter(e => e.constant && e.enabled !== false && !e.disable)
                    .map(e => String(e.content || '').slice(0, 320)).join('\n').slice(0, 2400) };
        });
        if (!actors.length) M().fail('请先添加参与剧情的 NPC');
        const messages = [{ role: 'system', content: '你给玩家拟一条可编辑的世界 RP 剧情草稿。以世界设定、人物处境和近期 RP 正文为素材，安排 2–3 个依次出现的外部事件。可以创作与设定相容的新机会，把它们当未来事件。\n' +
            '每项是一位 NPC 首先获知的客观变化，写明其可信的知情渠道。间隔从上一事件发生算起，第一项从启用大纲算起。' +
            '任何事件都应允许玩家拒绝、旁观或继续自己的剧情。不能决定玩家或 NPC 是否参与、答应、移动、发言或成功，不能编造历史私聊和已经完成的行动。\n' +
            '只返回 JSON 对象 {"title":"剧情名称","beats":[{"title":"事件名称","actorId":"提供的人物ID","delayMinutes":0,"text":"这一刻该 NPC 得知的事实"}]}。' },
        { role: 'user', content: JSON.stringify({ storyTime: snapshot.storyTime, world: snapshot.definition.name,
            publicLore: String(snapshot.definition.publicLore || '').slice(0, 2400), actors,
            recentRp: snapshot.events.filter(e => e.kind === 'narration.published' || (e.kind === 'player.input' && e.payload.channel === 'rp'))
                .slice(-5).map(e => ({ type: e.kind, text: M().eventText(e).slice(-1200) })) }) }];
        const result = await Runtime.request({ purpose: 'story-planner', messages, apiConfig, signal, modelRunner,
            budget: { callsUsed: 0, maxCalls: 1 } });
        return normalizePlan(Runtime.parseJson(result?.content ?? result), snapshot.definition, { requireActive: true });
    }

    window.RPHubWorldStory = Object.freeze({ activeActors, newBeat, normalizePlan, state, beatAt, validateEvent, demo, propose });
})();
