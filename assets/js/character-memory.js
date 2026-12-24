/** 角色随卡回忆。每轮只把选中的记忆作为设定资料交给模型。 */
(function () {
    const day = 86400000;
    const maxSize = 160000;
    const recentDays = 7;
    const toolDefinition = {
        type: 'function',
        function: {
            name: 'tool_search_character_memory',
            description: '按具体关键词查当前角色的手写日记（剧情开场前的角色手写记忆 memory.md）：包含童年、家人、朋友、恋爱、初吻、第一次性经历、旧约定、去过的地方等。玩家问起或暗指这些旧事，或前情提要/历史原文只有较晚的一次、缺少更早记录时，必须先调用本工具，用事件本身＋地点/物件/感受/日期等具体关键词查（例：第一次 发生关系 痛 酒店）。本工具只查 memory.md；剧情开场后的 RP/微信互动原文才用历史原文工具。',
            parameters: { type: 'object', properties: { query: { type: 'string', minLength: 2, maxLength: 180 } }, required: ['query'], additionalProperties: false }
        }
    };
    const datePattern = '(\\d{4})[.-](\\d{1,2})(?:[.-](\\d{1,2}))?';
    const heading = new RegExp(`^(?:#{1,6}\\s+)?(${datePattern})(?:\\s*([—–~～至])\\s*(${datePattern})|(以前))?(?:\\s*[｜|：:]\\s*(.+))?\\s*$`);
    const recentQuestion = /今天|昨天|前天|最近|近来|这(?:两|几)天|这一周|这周|本周|上周|近况/;
    const recallQuestion = /记得|想得起来|想起|回忆|忘了|之前|以前|当年|小时候|那次|那会儿|当时|上次|发生过/;
    const recentAction = /干(?:嘛|啥|了什么|什么)|做(?:了什么|了啥|什么|了些)|忙|过得|还好吗|怎么样|怎样|(?:都|有)(?:什么|哪些)(?:事|安排)|有啥|吃(?:了|的)?什么|去哪|有(?:什么)?新鲜事|说说|聊聊|近况/;
    const dateMention = /(?:\d{4}\s*年|\d{1,2}\s*[月.-]\s*\d{1,2})/;
    const currentChoice = /想不想|要不要|可不可以|能不能|方不方便|有没有空|明天|后天/;
    const lastOuting = /上次.{0,8}(?:一起|见面).{0,8}(?:去哪|做了什么|干了什么)/;
    const linkedMemories = new Map();
    const photoIndexes = new Map();
    const photoIndexPath = /^card\/(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_. -]+\.photos\.json$/iu;
    const diaryDate = /^\d{4}\.\d{2}\.\d{2}$/;
    const sha256 = /^[a-f0-9]{64}$/;

    const normalizeMemoryTime = value => typeof value === 'string'
        ? value.replace(/\s+/g, ' ').trim().slice(0, 60) : '';

    function normalize(source) {
        if (!source || typeof source !== 'object') return null;
        const memoryTime = normalizeMemoryTime(source.memoryTime);
        const timeField = memoryTime ? { memoryTime } : {};
        const markdown = typeof source.markdown === 'string' ? source.markdown.trim() : '';
        if (markdown && markdown.length <= maxSize) {
            return { markdown, ...(typeof source.name === 'string' ? { name: source.name.slice(0, 120) } : {}), ...timeField };
        }
        // 链接随卡分发，只允许项目 card/ 下的相对 Markdown 路径。
        const src = typeof source.src === 'string' ? source.src.trim() : '';
        return src.length <= 240 && /^card\/(?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_. -]+\.md$/iu.test(src) ? { src, ...timeField } : null;
    }

    const dateText = (year, month, date) => `${year}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}`;

    function parseDate(year, month, date, end = false) {
        const time = window.RPHubWeChatTime.parse(`${dateText(year, month, date || 1)} 00:00`);
        if (time === null || date || !end) return time;
        const last = new Date(time);
        last.setUTCMonth(last.getUTCMonth() + 1, 0);
        return last.getTime();
    }

    function parse(markdown) {
        const events = [];
        let event = null;
        let lines = [];
        function finish() {
            const text = lines.join('\n').trim();
            if (event && text) events.push({ ...event, text });
            lines = [];
        }
        for (const line of String(markdown || '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
            const match = heading.exec(line.trim());
            if (!match) {
                if (!event) continue;
                const cues = !event.cues && !lines.some(text => text.trim()) && /^线索\s*[：:]\s*(.+)$/.exec(line.trim());
                if (cues) event.cues = cues[1].split(/[、,，|｜]/).map(cue => cue.trim().toLowerCase())
                    .filter(cue => cue.length >= 2 && cue.length <= 24).slice(0, 12);
                else lines.push(line);
                continue;
            }
            finish();
            const [, label, year, month, date, separator, endLabel, endYear, endMonth, endDate, before, title = ''] = match;
            const start = parseDate(year, month, date);
            const end = before ? (start === null ? null : start - day)
                : separator ? parseDate(endYear, endMonth, endDate, true) : parseDate(year, month, date, true);
            event = start !== null && end !== null && (before || end >= start)
                ? { label: `${label}${before || (endLabel ? `—${endLabel}` : '')}`, title, end, date: !before && !separator && date ? start : null }
                : null;
        }
        finish();
        return events;
    }

    function loadLinked(src) {
        if (!linkedMemories.has(src)) {
            const load = (async () => {
                try {
                    const response = await fetch(new URL(src, document.baseURI), {
                        cache: 'no-cache', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(3500)
                    });
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    const markdown = await response.text();
                    if (markdown.length > maxSize) throw new Error('内容过长');
                    const memory = readMarkdown(markdown);
                    if (!memory.events.length) throw new Error('找不到有内容的日期段落');
                    return memory;
                } catch (error) {
                    console.warn(`角色记忆读取失败 (${src}): ${error.message}`);
                    return { events: [] };
                }
            })();
            linkedMemories.set(src, load);
        }
        return linkedMemories.get(src);
    }

    function readMarkdown(markdown) {
        const index = /^\s*<!-- rp-hub-photo-index: ([^\r\n]+) -->/.exec(markdown)?.[1];
        return { events: parse(markdown), photoIndex: photoIndexPath.test(index || '') ? index : '' };
    }

    async function load(source) {
        const binding = normalize(source);
        if (!binding) return { events: [] };
        return binding.src ? loadLinked(binding.src) : readMarkdown(binding.markdown);
    }

    function loadPhotoIndex(src) {
        if (!photoIndexes.has(src)) {
            const request = (async () => {
                try {
                    const response = await fetch(new URL(src, document.baseURI), {
                        cache: 'no-cache', mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(3500)
                    });
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    const value = await response.json();
                    return new Map(Object.entries(value).filter(([digest, date]) => sha256.test(digest) && typeof date === 'string' && diaryDate.test(date)));
                } catch (error) {
                    console.warn(`角色日记照片索引读取失败 (${src}): ${error.message}`);
                    photoIndexes.delete(src);
                    return new Map();
                }
            })();
            photoIndexes.set(src, request);
        }
        return photoIndexes.get(src);
    }

    const previousSevenDays = today => [today - recentDays * day, today - day];
    const eventsDuring = (events, [start, end]) => events.filter(event => event.date !== null && event.date >= start && event.date <= end)
        .sort((first, second) => first.date - second.date);

    function recentRange(query, today) {
        if (lastOuting.test(query)) return previousSevenDays(today);
        if (!recentQuestion.test(query) || !recentAction.test(query)) return null;
        if (/前天/.test(query)) return [today - 2 * day, today - 2 * day];
        if (/昨天/.test(query)) return [today - day, today - day];
        if (/今天/.test(query)) return [today, today];
        if (/这两天/.test(query)) return [today - day, today];
        if (/上周|这周|本周/.test(query)) {
            const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * day;
            return /上周/.test(query) ? [monday - 7 * day, monday - day] : [monday, today];
        }
        return previousSevenDays(today);
    }

    function segments(query) {
        const topic = query.toLowerCase().slice(0, 350)
            .replace(/这张照片|那张照片|这张图|那张图|你还记得|还记得|记不记得|你记得|我记得|记得|你知道|想起|回忆|之前|以前|当年|时候|那一次|那次|当时|上次|那天|什么|是不是|有没有|吗|你说|跟我|说说|一下|到底|怎么|为什么|多久了|多久|多长时间|什么时候|几岁|多大|哪年|哪一天|在哪儿|在哪里|哪个|那件事|关于|就是|来着|我们俩|我们|那[支本辆把封个件]|的事|借我|给我|我给|你给/g, ' ');
        const chunks = topic.match(/[\p{Script=Han}]+|[\p{L}\d]{2,}/gu) || [];
        const terms = new Set();
        for (const chunk of chunks) {
            if (!/^\p{Script=Han}+$/u.test(chunk)) { terms.add(chunk); continue; }
            for (let size = 2; size <= Math.min(5, chunk.length); size++) {
                for (let index = 0; index <= chunk.length - size; index++) terms.add(chunk.slice(index, index + size));
            }
        }
        return [...terms].filter(term => !/^(那是|那会|好像|记不|是你|是我|我俩|去过|发生|还去|那回|有件|有点|知道|记忆|当时|小孩)$/.test(term));
    }

    // 手写记忆里的同义说法（民宿≈酒店、破处≈第一次）会一起参与匹配。
    const synonymGroups = [
        ['民宿', '酒店', '宾馆', '旅馆', '客栈', '房间'],
        ['做爱', '发生关系', '性关系', '性行为'],
        ['破处', '初夜', '第一次'],
        ['初吻', '接吻', '亲吻']
    ];
    const expandTerms = terms => {
        const out = new Set(terms);
        for (const group of synonymGroups) {
            if (group.some(term => out.has(term))) group.forEach(term => out.add(term));
        }
        return [...out];
    };

    function search(events, query, terms = segments(query), includeCues = false) {
        if (includeCues) terms = expandTerms(terms);
        const haystacks = events.map(event => [event.label, event.title, event.text, ...(includeCues ? event.cues || [] : [])].join('\n').toLowerCase());
        const lowerQuery = query.toLowerCase();
        const weighted = terms.map(term => {
            const hits = haystacks.filter(text => text.includes(term)).length;
            return { term, hits, score: hits ? (term.length - 1) ** 2 / Math.sqrt(hits) : 0 };
        }).filter(term => term.score > 0);
        const date = query.match(/(?:(\d{4})\s*[年.-]\s*)?(\d{1,2})\s*[月.-]\s*(\d{1,2})(?:\s*[日号]|\b)/);
        return events.map((event, index) => {
            const hits = weighted.filter(({ term }) => haystacks[index].includes(term));
            const eventDate = event.date === null ? null : new Date(event.date);
            const dated = date && eventDate && (!date[1] || eventDate.getUTCFullYear() === Number(date[1]))
                && eventDate.getUTCMonth() + 1 === Number(date[2]) && eventDate.getUTCDate() === Number(date[3]);
            // Nested fragments such as 印花 and 色印花 are one piece of evidence.
            const distinctHits = includeCues ? hits.filter(hit => !hits.some(other => other.term !== hit.term && other.term.includes(hit.term))) : hits;
            const cueHits = includeCues ? [...new Set((event.cues || []).filter(cue =>
                lowerQuery.includes(cue) || terms.some(term => term.length >= 2 && cue.includes(term))
            ))] : [];
            const score = distinctHits.reduce((sum, hit) => sum + hit.score, dated ? 14 : 0)
                + cueHits.reduce((sum, cue) => sum + Math.min(3, cue.length - 1), 0);
            const strong = dated || cueHits.length || distinctHits.some(hit => hit.score >= 1 || hit.hits <= 2) || distinctHits.length >= 3;
            const distinctive = includeCues && distinctHits.some(({ term, hits: count }) => count <= 2 && (
                term.length >= 5 || term.length >= 3 && distinctHits.some(other =>
                    other.hits <= 3 && [...term].every(char => !other.term.includes(char)))
            ));
            return { event, score: strong ? score : 0, distinctive };
        }).filter(result => result.score > 0).sort((a, b) => b.score - a.score || b.event.end - a.event.end);
    }

    function select(events, query, storyTime, previous = '') {
        if (!query.trim() || !window.RPHubWeChatTime.valid(storyTime)) return null;
        const today = Math.floor(storyTime / day) * day;
        const available = events.filter(event => event.end <= today);
        const range = recentRange(query, today);
        if (range) return { mode: 'recent', events: eventsDuring(available, range) };

        const text = query.toLowerCase();
        const cues = available.filter(event => event.cues?.some(cue => text.includes(cue))).slice(0, 3);
        const asksRecall = recallQuestion.test(query);
        const focus = asksRecall || dateMention.test(query);
        if (!focus || currentChoice.test(query) && !asksRecall) return null;
        // 普通日常消息只随前七天窗口带入，不自动翻旧日记；窗口外的往事改由模型按需调用
        // tool_search_character_memory，只有玩家明确回忆（记得/之前/那次…）或提到日期时才直接带入。
        const terms = segments(query);
        let results = search(available, query, terms);
        if (!results.length && !terms.length && asksRecall && previous && /那(?:次|天|件事|个|回)|之前说的/.test(query)) results = search(available, previous);
        const best = results[0]?.score || 0;
        if (!best && !asksRecall) return cues.length ? { mode: 'cue', events: cues } : null;
        const matches = results.filter(result => result.score >= best * 0.64).map(result => result.event);
        return { mode: 'recall', events: [...new Set([...matches.slice(0, 1), ...cues, ...matches])].slice(0, 3) };
    }

    function clip(text, limit) {
        if (text.length <= limit) return text;
        const prefix = text.slice(0, limit - 1);
        const boundary = Math.max(prefix.lastIndexOf('。'), prefix.lastIndexOf('！'), prefix.lastIndexOf('？'), prefix.lastIndexOf('\n'));
        return `${(boundary >= limit / 2 ? prefix.slice(0, boundary + 1) : prefix).trimEnd()}…`;
    }

    const excerpt = event => ({ date: event.label, ...(event.title ? { title: event.title } : {}), text: clip(event.text, 650) });

    async function lookup(source, query, storyTime) {
        if (!window.RPHubWeChatTime.valid(storyTime)) return { status: 'unavailable', entries: [] };
        const { events } = await load(source);
        if (!events.length) return { status: 'unavailable', entries: [] };
        const available = events.filter(event => event.end <= Math.floor(storyTime / day) * day);
        const matches = search(available, query, undefined, true);
        const best = matches[0]?.score || 0;
        const entries = matches.filter(match => match.score >= best * 0.64).slice(0, 3).map(match => excerpt(match.event));
        return { status: entries.length ? 'ok' : 'empty', entries };
    }

    async function matchPhotos(source, photos, storyTime) {
        const candidates = photos.filter(photo => sha256.test(photo.media?.sourceDigest || ''));
        if (!candidates.length || !window.RPHubWeChatTime.valid(storyTime)) return [];
        const { events, photoIndex } = await load(source);
        if (!photoIndex) return [];
        const index = await loadPhotoIndex(photoIndex);
        const today = Math.floor(storyTime / day) * day;
        return candidates.flatMap(photo => {
            const date = index.get(photo.media.sourceDigest);
            const event = date && events.find(event => event.label === date && event.end <= today);
            return event ? [{ imageId: photo.id, entry: excerpt(event) }] : [];
        });
    }

    async function contextForTurn(source, { query = '', previous = '', storyTime }) {
        const empty = { content: '', hasRelevantEntries: false, implicitRecall: false };
        if (!window.RPHubWeChatTime.valid(storyTime)) return empty;
        const { events } = await load(source);
        if (!events.length) return empty;
        const today = Math.floor(storyTime / day) * day;
        const selection = select(events, query, storyTime, previous);
        const explicitRecent = selection?.mode === 'recent';
        const recent = explicitRecent ? selection.events : eventsDuring(events, previousSevenDays(today));
        const focused = explicitRecent ? [] : (selection?.events || []).filter(event => !recent.includes(event));
        if (!recent.length && !selection) return empty;

        const parts = ['【角色记忆】按需自然带出；相对日期按条目日期理解，约定仍是约定，以当前分支为准。'];
        if (recent.length) {
            parts.push(explicitRecent ? '所问日期' : '前七天', ...recent.map(event => {
                const date = window.RPHubWeChatTime.format(event.date).slice(0, 10);
                return `[${date}${event.title ? `｜${event.title}` : ''}]\n${event.text}`;
            }));
        } else if (explicitRecent) {
            parts.push('所问日期无手写记录，结合当前存档回答。');
        }
        if (focused.length) {
            parts.push(selection.mode === 'cue' ? '提到的往事（新消息是现在才听到的）'
                : selection.mode === 'implicit' ? '可能暗指的往事（只说明当时发生过什么）' : '相关往事');
            for (const event of focused) parts.push(`[${event.label}${event.title ? `｜${event.title}` : ''}] ${clip(event.text, 650)}`);
        } else if (selection?.mode === 'recall' && !selection.events.length) {
            parts.push('这次文字预查没有明确命中。结合本轮画面、上下文和可用检索取得更多线索，再决定是否需要向对方确认。');
        }
        return {
            content: parts.join('\n'),
            hasRelevantEntries: !explicitRecent && !!selection?.events.length,
            implicitRecall: selection?.mode === 'implicit'
        };
    }

    // 手写记忆自身的时间范围：日记文件最早一条 → 记忆截止时间（memoryTime，留空取日记最后一条）。
    // 之后从开场衔接的 RP/微信互动属于剧情原文，由历史原文工具检索，不在这份文件里。
    async function toolRange(source) {
        const binding = normalize(source);
        if (!binding) return null;
        const { events } = await load(binding);
        const from = events[0]?.label || '';
        const to = binding.memoryTime || events.at(-1)?.label || '';
        if (!from && !to) return null;
        return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
    }

    const prompt = async (source, options) => (await contextForTurn(source, options)).content;
    window.RPHubCharacterMemory = Object.freeze({ normalize, parse, select, prompt, contextForTurn, lookup, matchPhotos, toolRange, maxSize, toolDefinition });
})();
