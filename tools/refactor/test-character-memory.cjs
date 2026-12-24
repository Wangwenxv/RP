const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const directory = path.join(root, 'card/suqixue');
const markdown = fs.readFileSync(path.join(directory, 'sqx_memory.md'), 'utf8');
const context = vm.createContext({ window: {}, document: { baseURI: 'https://example.com/rp/index.html' }, URL, AbortSignal, console });
for (const file of ['built-in-content.js', 'core-utils.js', 'wechat-time.js', 'character-memory.js']) {
    vm.runInContext(read(`assets/js/${file}`), context, { filename: file });
}
const { RPHubCharacterMemory: memory, RPHubCardUtils: card, RPHubWeChatTime: clock } = context.window;
const at = date => clock.parse(`${date} 18:30`);
const events = memory.parse(markdown);
const select = (query, date = '2025-03-11', previous) => memory.select(events, query, at(date), previous);

test('按完整日期、月份、范围拆开原记忆，标题和原文分开保留', () => {
    assert.equal(events[0].label, '2012.09以前');
    assert.ok(events.some(event => event.label === '2022.04—2022.06'));
    assert.match(events.find(event => event.label === '2025.03.09').text, /操场看了音乐节/);
    const parsed = memory.parse('### 2024-02-29｜闰日\n补了一条\n\n2025.02.29\n无效日期');
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].title, '闰日');
});

test('按剧情日筛选近况，今天和昨天不会错位，推进后不拿开局日记冒充近况', () => {
    const opening = select('你最近干了什么？');
    assert.equal(opening.mode, 'recent');
    assert.equal(opening.events.length, 7);
    assert.equal(opening.events[0].label, '2025.03.04');
    assert.equal(opening.events.at(-1).label, '2025.03.10');
    assert.ok(opening.events.some(event => /音乐节/.test(event.text)));
    assert.equal(select('昨天吃了什么？').events[0].label, '2025.03.10');
    assert.equal(select('今天做了什么？', '2025-03-10').events[0].label, '2025.03.10');
    assert.equal(select('最近干了什么？', '2025-03-08').events.at(-1).label, '2025.03.07');
    assert.equal(select('最近干了什么？', '2025-03-19').events.length, 0);
    assert.equal(select('你记得3月9日发生了什么吗？', '2025-03-08').events.length, 0);
});

test('明确回忆问句召回原句，普通问句不自动翻旧日记，眼下提议保持日常对话', async () => {
    assert.equal(select('你还记得以前你帮我修链条那次吗？').events[0].label, '2019.05.09');
    assert.equal(select('生日那支钢笔是在哪儿拿到的？'), null);
    assert.equal(select('那把钢笔是不是在湖边送的？'), null);
    const remembered = await memory.lookup({ markdown }, '生日 钢笔 门缝', at('2025-03-11'));
    assert.ok(remembered.entries.some(entry => entry.date === '2023.12.16' && /门缝底下有个盒子/.test(entry.text)));
    assert.equal(select('你还记得那次吗？').events.length, 0);
    assert.equal(select('你还记得那次吗？', '2025-03-11', '我刚才说的是链条掉了。').events[0].label, '2019.05.09');
    assert.equal(select('想不想喝奶茶？'), null);
});

test('随口提到旧人不自动带入，明确问起才召回', async () => {
    assert.equal(select('昨天黄老师给我发消息了'), null);
    const asked = select('你还记得黄老师吗？');
    assert.equal(asked.mode, 'recall');
    assert.ok(asked.events.some(event => /黄老师/.test(event.text)));
    assert.equal(select('昨天有个老师给我发消息了'), null);
    const prompt = await memory.prompt({ markdown }, { query: '昨天黄老师给我发消息了', storyTime: at('2025-03-11') });
    assert.doesNotMatch(prompt, /班主任黄老师/);
    assert.match(prompt, /前七天/);
    const recalled = await memory.prompt({ markdown }, { query: '你还记得黄老师吗？', storyTime: at('2025-03-11') });
    assert.match(recalled, /班主任黄老师/);
});

test('普通消息带前七天的完整日记，过期后自然退场，精确回忆同一事件只带一次', async () => {
    const source = { markdown };
    const ordinary = await memory.prompt(source, { query: '下课啦', storyTime: at('2025-03-11') });
    for (let date = 4; date <= 10; date++) assert.match(ordinary, new RegExp(`2025-03-${String(date).padStart(2, '0')}`));
    for (const entry of events.filter(event => /^2025\.03\.(?:0[4-9]|10)$/.test(event.label))) assert.ok(ordinary.includes(entry.text), entry.label);
    assert.match(ordinary, /错过了早八/);
    assert.match(ordinary, /操场看了音乐节/);
    assert.doesNotMatch(ordinary, /黄老师|线索：|相关往事/);
    const earlier = await memory.prompt(source, { storyTime: at('2025-03-08') });
    assert.match(earlier, /2025-03-07/);
    assert.doesNotMatch(earlier, /音乐节|2025-03-0[89]/);
    const withToday = { markdown: `${markdown}\n2025.03.11\n测试：一条当天记录` };
    assert.doesNotMatch(await memory.prompt(withToday, { query: '下课啦', storyTime: at('2025-03-11') }), /一条当天记录/);
    assert.match(await memory.prompt(withToday, { query: '今天做了什么？', storyTime: at('2025-03-11') }), /一条当天记录/);
    assert.equal(await memory.prompt(source, { query: '下课啦', storyTime: at('2025-03-19') }), '');

    const recall = await memory.prompt(source, { query: '你还记得操场的音乐节吗？', storyTime: at('2025-03-11') });
    assert.equal((recall.match(/操场看了音乐节/g) || []).length, 1);
    assert.match(recall, /2025-03-10/);
    assert.doesNotMatch(recall, /无明确命中/);
    const yesterday = await memory.prompt(source, { query: '昨天吃了什么？', storyTime: at('2025-03-11') });
    assert.match(yesterday, /2025-03-10\]\n.*黄焖鸡/);
    assert.doesNotMatch(yesterday, /2025-03-0[4-9]|2025-03-11/);
});

test('每段日记都写了线索，线索不串段，明确回忆时才按线索召回', () => {
    const missing = events.filter(event => !event.cues?.length).map(event => event.label);
    assert.equal(missing.length, 0, `缺线索：${missing.join('、')}`);
    for (const event of events) {
        assert.ok(event.cues.length <= 12, `${event.label} 线索超过 12 条`);
        for (const cue of event.cues) assert.ok(cue.length >= 2 && cue.length <= 24, `${event.label} 线索长度越界：${cue}`);
        // 线索行不能漏进正文，也不能把“线索：”当内容读给模型
        assert.doesNotMatch(event.text, /线索\s*[：:]/);
    }
    assert.ok(events.filter(event => event.cues.includes('日本旅行')).length > 1);
    assert.equal(select('你还记得你爷爷的事吗？').events[0].label, '2023.05');
    // 日常句子里提到线索词不再自动翻出旧日记，旧记忆由工具检索按需带入
    assert.equal(select('你爷爷的事你还想说吗？'), null);
    assert.equal(select('我把车链子骑掉了'), null);
    assert.equal(select('你现在还写日记吗'), null);
    assert.equal(select('七个月了'), null);
});

test('v3 角色卡的链接可导入导出，其他角色没有默认记忆，上传可随卡保存', async () => {
    const raw = JSON.parse(fs.readFileSync(path.join(directory, '苏祈雪v3.json'), 'utf8'));
    const linked = card.parseImportedCharacterCard(raw);
    assert.equal(linked.characterMemory.src, 'card/suqixue/sqx_memory.md');
    assert.equal(card.parseImportedCharacterCard({ name: '苏祈雪' }).characterMemory, null);
    assert.equal(memory.normalize({ src: 'card/../private.md' }), null);
    assert.equal(memory.normalize({ src: 'https://example.com/card/file.md' }), null);
    const uploaded = { name: '日记.md', markdown };
    const roundTrip = card.parseImportedCharacterCard(card.buildCharacterCardData({ name: '苏祈雪', characterMemory: uploaded }));
    assert.equal(roundTrip.characterMemory.markdown, markdown.trim());
    const fetches = [];
    context.fetch = async url => { fetches.push(url.href); return { ok: true, text: async () => markdown }; };
    const recent = await memory.prompt(linked.characterMemory, { query: '这几天在忙什么？', storyTime: at('2025-03-11') });
    assert.match(recent, /操场看了音乐节/);
    assert.match(recent, /等有空带我去买奶茶/);
    assert.doesNotMatch(recent, /黄老师/);
    await memory.prompt(linked.characterMemory, { query: '还记得那天吗？', storyTime: at('2025-03-11') });
    assert.deepEqual(fetches, ['https://example.com/rp/card/suqixue/sqx_memory.md']);
});

test('照片代词不会误召回其他照片，具体视觉线索可搜线索栏和正文', async () => {
    assert.equal(select('记得，这张照片吗？').events.length, 0);
    const result = await memory.lookup({ markdown }, '粉紫色球衣 头发被风吹乱 伸手指向镜头', at('2025-03-11'));
    assert.equal(result.entries[0].date, '2024.10.28');
    assert.match(result.entries[0].text, /看都看完了/);
    const recompressed = await memory.lookup({ markdown }, '蓝天白云背景、粉色印花短袖T恤、右手比剪刀手伸向镜头、风吹乱的长发', at('2025-03-11'));
    assert.equal(recompressed.entries[0].date, '2024.10.28');
    assert.equal((await memory.lookup({ markdown }, '这张照片', at('2025-03-11'))).status, 'empty');
});

test('口语暗指旧事不再自动预查，旧记忆只在按需检索时返回', async () => {
    const query = '你又打算一个人坐靠门那把小凳子，等我自己找过去啊';
    assert.equal(select(query), null);
    const inContext = await memory.contextForTurn({ markdown }, { query, storyTime: at('2025-03-11') });
    assert.equal(inContext.hasRelevantEntries, false);
    assert.equal(inContext.implicitRecall, false);
    assert.doesNotMatch(inContext.content, /2024\.11\.30/);
    assert.match(inContext.content, /前七天/);
    const retrieved = await memory.lookup({ markdown }, query, at('2025-03-11'));
    assert.equal(retrieved.entries[0].date, '2024.11.30');
    assert.equal(select(query, '2024-11-29'), null);
});

test('剧情到 3 月 25 日后，日常消息不再默认带出 3.03–3.10 的旧日记', async () => {
    const late = at('2025-03-25');
    for (const query of ['我回宿舍了', '我买了橘子回来', '下雨了', '刚才去操场走了两圈', '你吃了吗？', '今天下雨了吗？', '外面风大不大？', '你回宿舍了吗？']) {
        assert.equal(select(query, '2025-03-25'), null, query);
        const ctx = await memory.contextForTurn({ markdown }, { query, storyTime: late });
        assert.equal(ctx.content, '', query);
    }
    // 玩家明确回忆或提到日期时仍直接带回对应往事；工具检索随时可用
    assert.match(await memory.prompt({ markdown }, { query: '你还记得音乐节吗？', storyTime: late }), /2025\.03\.09/);
    assert.match(await memory.prompt({ markdown }, { query: '2024 年 10 月 28 日发生了什么？', storyTime: late }), /2024\.10\.28/);
    const searched = await memory.lookup({ markdown }, '粉紫色球衣 头发被风吹乱', late);
    assert.equal(searched.entries[0].date, '2024.10.28');
});

test('照片按原始字节匹配日记，改名不影响匹配，未来日期不提供', async () => {
    const index = read('card/suqixue/sqx_memory.photos.json');
    const bytes = fs.readFileSync(path.join(directory, 'sqx_loar/2024-10-28_海边_粉色球衣.jpg'));
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(Object.keys(JSON.parse(index)).length, 44);
    context.fetch = async url => {
        assert.equal(url.pathname, '/rp/card/suqixue/sqx_memory.photos.json');
        return { ok: true, json: async () => JSON.parse(index) };
    };
    const photos = [{ id: 'renamed', media: { sourceDigest: digest } }, { id: 'different', media: { sourceDigest: '0'.repeat(64) } }];
    const found = await memory.matchPhotos({ markdown }, photos, at('2025-03-11'));
    assert.equal(found.length, 1);
    assert.equal(found[0].imageId, 'renamed');
    assert.equal(found[0].entry.date, '2024.10.28');
    assert.equal((await memory.matchPhotos({ markdown }, photos, at('2024-10-27'))).length, 0);
});
