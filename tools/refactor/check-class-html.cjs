// 校验 card/suqixue/class.html 与角色卡「课表」条目是否逐格一致。
// 条目是真相，class.html 是手写的 review 视图，改一边忘另一边就会对不上。
// 用法：node tools/refactor/check-class-html.cjs
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const CARD = path.join(ROOT, 'card/suqixue/苏祈雪v4.json');
const PAGE = path.join(ROOT, 'card/suqixue/class.html');

const SLOTS = ['08:00', '10:00', '14:00', '16:00', '19:00'];
const DAYS = ['一', '二', '三', '四', '五'];

const card = JSON.parse(fs.readFileSync(CARD, 'utf8')).data;
const entry = card.character_book.entries.find(e => (e.comment || '').includes('课表'));
if (!entry) throw new Error('角色卡里找不到「课表」条目');

// 1) 条目 → (星期, 节次) → 课程
const herSec = entry.content.split('她的（大一·金融系）')[1].split('他的（大二·计算机）')[0];
const hisSec = entry.content.split('他的（大二·计算机）')[1].split('她的空档')[0];

function parse(sec) {
    const out = [];
    for (const line of sec.split('\n')) {
        const m = line.match(/^周([一二三四五])　(.+)$/);
        if (!m) continue;
        for (const part of m[2].split('｜')) {
            const c = part.trim().match(/^(\d{2}:\d{2})—\d{2}:\d{2} (.+?)　(.+)$/);
            if (c) out.push({ day: m[1], slot: c[1], course: c[2], room: c[3] });
        }
    }
    return out;
}

const her = parse(herSec);
const his = parse(hisSec);

// 2) html → 每格的色块数
const html = fs.readFileSync(PAGE, 'utf8');
const tbody = html.split('<tbody>')[1].split('</tbody>')[0];
const rows = [...tbody.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map(m => m[1]);
const cells = {};
rows.forEach((row, ri) => {
    const tds = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(m => m[1]);
    tds.slice(1).forEach((cell, ci) => {
        const day = DAYS[ci];
        if (!day) return; // 周六、周日是 rowspan=5 的“全天”
        cells[day + SLOTS[ri]] = {
            p: (cell.match(/class="ev2 p2"/g) || []).length,
            h: (cell.match(/class="ev2 h2"/g) || []).length,
            both: (cell.match(/class="ev2 both2"/g) || []).length,
            free: (cell.match(/class="free2"/g) || []).length
        };
    });
});

// 3) 逐格比对
let fail = 0;
const say = (...a) => console.log(...a);
for (const day of DAYS) {
    for (const slot of SLOTS) {
        const key = day + slot;
        const hers = her.filter(x => x.day === day && x.slot === slot);
        const hiss = his.filter(x => x.day === day && x.slot === slot);
        const co = hers.length && hiss.length && /体育/.test(hers[0].course);
        const exp = {
            p: co ? 0 : (hers.length ? 1 : 0),
            h: co ? 0 : (hiss.length ? 1 : 0),
            both: co ? 1 : 0,
            free: (!hers.length && !hiss.length) ? 1 : 0
        };
        const got = cells[key];
        if (!got) { say('✗ 缺格子', key); fail++; continue; }
        if (got.p !== exp.p || got.h !== exp.h || got.both !== exp.both || got.free !== exp.free) {
            say('✗ 不一致', key, '期望', JSON.stringify(exp), '实际', JSON.stringify(got));
            fail++;
        }
    }
}

// 4) 统计卡数字必须与条目一致
const cards = [...html.matchAll(/font-size:20px;font-weight:500">([^<]+)/g)].map(m => m[1].trim());
const want = [`${her.length} 段`, `${his.length} 段`, '1 节', '3 晚'];
cards.forEach((v, i) => {
    if (want[i] && v !== want[i]) { say('✗ 统计卡', i, '写的是', v, '应为', want[i]); fail++; }
});

say(`条目：她 ${her.length} 段 / 他 ${his.length} 段；html 统计卡：${cards.join(' | ')}`);
say(fail ? `❌ ${fail} 处不一致` : '✅ 25 个格子 + 4 张统计卡全部一致');
process.exit(fail ? 1 : 0);
