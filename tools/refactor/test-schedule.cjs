// 课表与剧情钟回归：星期推算、世界书条目、教室落点、时段冲突。
// 用法：node --test tools/refactor/test-schedule.cjs
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', '..');
global.window = {};
eval(fs.readFileSync(path.join(root, 'assets/js/wechat-time.js'), 'utf8'));
const T = window.RPHubWeChatTime;

const card = JSON.parse(fs.readFileSync(path.join(root, 'card/suqixue/苏祈雪v4.json'), 'utf8')).data;
const world = JSON.parse(fs.readFileSync(path.join(root, 'worlds/jiangnan-south-campus.json'), 'utf8'));
const entry = card.character_book.entries.find(e => e.comment.startsWith('课表'));

const ROOM = [
    [/^(?:教学楼)?(?:C栋|C区)/, 'teaching-C'],
    [/^(?:教学楼)?(?:D栋|D区)/, 'teaching-D'],
    [/^(?:教学楼)?(?:E栋|E区)/, 'teaching-E'],
    [/^(?:教学楼)?(?:G栋|G区)/, 'teaching-G'],
    [/^实验楼A区/, 'lab-A'],
    [/^实验楼B区/, 'lab-B'],
    [/^体育馆/, 'gym'],
    [/^假草场/, 'turf']
];
const placeId = room => (ROOM.find(([re]) => re.test(room)) || [])[1];

// 把「周一　08:00—09:45 高等数学A　教学楼C栋201｜…」拆成 {day, start, end, course, room}
function parseTable(text) {
    const rows = [];
    for (const line of text.split('\n')) {
        const m = line.match(/^周([一二三四五六日])　(.+)$/);
        if (!m) continue;
        for (const part of m[2].split('｜')) {
            const cell = part.trim().match(/^(\d{2}:\d{2})—(\d{2}:\d{2}) (.+?)　(.+)$/);
            if (cell) rows.push({ day: m[1], start: cell[1], end: cell[2], course: cell[3], room: cell[4] });
        }
    }
    return rows;
}

test('星期推算只读剧情钟，不读系统时钟', () => {
    assert.equal(T.weekday(T.parse('2025-03-11 18:30:00')), '周二');
    assert.equal(T.weekday(T.parse('2025-03-14 15:00:00')), '周五');
    assert.equal(T.weekday(T.parse('2025-06-28 09:00:00')), '周六');
    assert.equal(T.weekday(T.parse('2025-12-25 08:00:00')), '周四');
    assert.equal(T.weekday(null), '');
    assert.equal(T.weekday(NaN), '');
});

test('首行时间戳还原后能推出星期（RP 与微信共用同一格）', () => {
    const at = T.rpTime('【2025年03月13日 10时】', null, null);
    assert.equal(T.weekday(at), '周四');
    const ref = T.parse('2025-03-11 08:00:00');
    assert.equal(T.weekday(T.rpTime('【第5日 19时】', ref, ref)), '周六');
});

test('课表是世界书常驻条目，且排在既有条目之后', () => {
    assert.ok(entry, '缺少课表条目');
    assert.equal(entry.constant, true);
    assert.equal(entry.enabled, true);
    assert.equal(entry.scope, 'character');
    assert.ok(entry.order >= 100);
    assert.equal(card.character_book.entries.at(-1).comment, '课表·默认日程（她的与他的）', '课表必须排在世界书最后一条');
});

test('两套课表都排进了标准节次，无同日同时段冲突', () => {
    const rows = parseTable(entry.content);
    const split = rows.findIndex(r => r.course === '计算机组成原理');
    assert.ok(split > 0, '找不到两套课表的分界');
    const her = rows.slice(0, split);
    const his = rows.slice(split);
    const slots = ['08:00', '10:00', '14:00', '16:00', '19:00'];
    const minutes = (s) => +s.slice(0, 2) * 60 + +s.slice(3);
    for (const set of [her, his]) {
        const seen = new Set();
        for (const row of set) {
            assert.ok(slots.includes(row.start), `非标准节次：${row.day} ${row.start}`);
            assert.equal(minutes(row.end) - minutes(row.start), 105, `每段应为 105 分钟：${row.day} ${row.course}`);
            const key = row.day + row.start;
            assert.ok(!seen.has(key), `同日同时段重复：${key}`);
            seen.add(key);
        }
    }
    assert.equal(her.length, 14, '她的门次数');
    assert.equal(his.length, 11, '他的门次数');
    assert.equal(her.length * 2, 28, '她的周学时');
});

test('春季学期课表：有晚课、有选修、没有秋季课的错位', () => {
    const rows = parseTable(entry.content);
    const her = rows.slice(0, rows.findIndex(r => r.course === '计算机组成原理'));
    const evening = her.filter(r => r.start === '19:00');
    assert.equal(evening.length, 2, '晚课应有两天');
    assert.ok(evening.some(r => /选修/.test(r.course)), '缺一门选修');
    assert.ok(evening.some(r => /中国近现代史纲要/.test(r.course)), '缺春季思政（史纲）');
    assert.ok(!her.some(r => /思想道德与法治/.test(r.course)), '大一上课程不应出现在春季表里');
    // 早八只能落在周一、周三、周五
    const early = her.filter(r => r.start === '08:00').map(r => r.day).sort();
    assert.deepEqual(early, ['一', '三', '五'].sort(), '早八日子应为周一/三/五');
});

test('课表里的每间教室都能落到地图地点，不造平行地名', () => {
    const known = new Set(world.places.map(p => p.id));
    for (const row of parseTable(entry.content)) {
        const id = placeId(row.room);
        assert.ok(id, `教室无法解析：${row.day} ${row.time} ${row.room}`);
        assert.ok(known.has(id), `地图里没有地点：${id}`);
    }
});

test('卡里不再保留无依据的经历与自相矛盾的年龄', () => {
    assert.ok(!/十三岁/.test(card.personality), '仍有十三岁');
    assert.ok(!/通识写作/.test(card.personality), '仍有通识写作经历');
    assert.ok(!/坏了”三次/.test(card.personality), '仍有收音机坏了三次');
    assert.ok(/偷偷投过两次稿/.test(card.personality), '写作动机不应误删');
});

test('体育课两人同班，且他已退队不再有集训', () => {
    const rows = parseTable(entry.content);
    const pe = rows.filter(r => /大学体育/.test(r.course));
    assert.equal(pe.length, 2, '应该只有两节体育课（她一节、他一节）');
    assert.deepEqual(pe.map(r => r.day + r.start).sort(), ['三16:00', '三16:00'], '两人的体育应排在同一节');
    for (const r of pe) {
        assert.ok(/体育馆/.test(r.room), '体育应在体育馆（羽毛球）');
        assert.ok(/羽毛球|体育/.test(r.course));
    }
    const halo = card.character_book.entries[6].content;
    assert.ok(!/ACM 集训队队长/.test(halo), '光环条目仍是“队长”');
    assert.ok(/退了队/.test(halo), '光环条目应写明已退队');
    assert.ok(!/19:00—21:30/.test(entry.content), '课表条目不应再有集训时段');
    assert.ok(!/集训，一周一次/.test(entry.content), '课表条目不应再把集训写成固定安排');
});

test('15 分钟转场：走不到的段落必须写明骑车', () => {
    const byId = new Map(world.places.map(p => [p.id, p]));
    const scale = world.metersPerUnit || 1;
    const rows = parseTable(entry.content);
    const split = rows.findIndex(r => r.course === '计算机组成原理');
    const groups = [rows.slice(0, split), rows.slice(split)];
    const toMin = (s) => +s.slice(0, 2) * 60 + +s.slice(3);
    let checked = 0;
    for (const set of groups) {
        const days = {};
        for (const r of set) (days[r.day] = days[r.day] || []).push(r);
        for (const day of Object.keys(days)) {
            const list = days[day].sort((a, b) => toMin(a.start) - toMin(b.start));
            for (let i = 1; i < list.length; i++) {
                const prev = list[i - 1], cur = list[i];
                const gap = toMin(cur.start) - toMin(prev.end);
                if (gap > 30) continue;
                const a = byId.get(placeId(prev.room)), b = byId.get(placeId(cur.room));
                if (!a || !b) continue;
                const meters = Math.hypot(b.point[0] - a.point[0], b.point[1] - a.point[1]) * scale;
                if (meters > 1000) {
                    checked++;
                    assert.ok(/骑车|单车/.test(entry.content), `周${day} ${prev.course}→${cur.course} 相距 ${Math.round(meters)} 米，只有 ${gap} 分钟，条目里必须写明骑车`);
                }
            }
        }
    }
    assert.ok(checked > 0, '应至少有一处需要骑车的转场');
});
