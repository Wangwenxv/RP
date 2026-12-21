/**
 * RP-Hub 应用模块 26 · 前情提要（上下文压缩）
 *
 * 设计见 docs/ARCHITECTURE.md §8。长期记忆是「每轮一份缩写」，和 RP/微信原文混排时会
 * 「弄没」（旧的被粗暴丢弃）或「多一份」（原文 + 摘要重复）。这里引入 agent 式的上下文
 * 每次只压缩最后一个保留段的末尾到新切点之间的原文，旧提要按段独立保留。
 * 删除一段时恢复该段原文，删除末段时下次压缩的起点随之回退。
 *
 * - 原文不销毁：chatHistory 与 wechat_timeline 原样保留，只是不再进上下文，前情提要代表它们。
 * - 覆盖范围用前缀计数表达：coversThroughTurn（覆盖到第几轮 RP）+ coversWechatCount（覆盖多少条微信）。
 *   旧存档的 keepRPTurns / keepWechatCount 仅用于读取原先的保留窗口，重建后采用新切点。
 * - RP 侧：recap 作为独立 message 注入，被覆盖的老轮次（及其 per-turn 记忆）从上下文剔除。
 * - 微信侧：recap 作为对话记录首条注入（不进 system），被覆盖的旧 RP 块与微信老段剔除；记忆只注入
 *   未被覆盖的轮次。
 * - 压缩素材的顺序：按统一时间线 wechat_timeline 交错（RP1→微信1→RP2→微信2→RP3），不是
 *   「先全部 RP 再全部微信」——否则微信段会被判成发生在最后一轮之后。
 */
(function () {
    window.RPHubAppSections = window.RPHubAppSections || {};
    window.RPHubAppSections.recap = function (__s) {
        const STORY_RECAP_KEY = 'story_recap';
        const wxTime = window.RPHubWeChatTime;
        const recapScopeId = () => __s.getCurrentStoryBranchScopeId();

        const storyRecap = ref(null);
        const isRecapGenerating = ref(false);
        const recapPhase = ref('');
        const recapStreamText = ref('');
        const recapStreamReasoning = ref('');
        const recapPreviewDialog = ref(null);
        const recapPreviewOpen = ref(false);
        const recapPreviewError = ref('');
        const recapPreviewIndex = ref(0);
        const recapEditDraft = ref(null);
        const recapMutationPending = ref(false);
        const recapDateJumpPending = ref(false);
        const recapDateJumpStatus = ref('');
        let recapDateJumpEpoch = 0;
        const resetRecapDateJump = () => {
            recapDateJumpEpoch++;
            recapDateJumpPending.value = false;
            recapDateJumpStatus.value = '';
        };
        watch(recapPreviewIndex, resetRecapDateJump);
        const segmentsOf = recap => Array.isArray(recap?.segments) ? recap.segments
            : recap?.text ? [{ ...recap, fromTurn: 0, fromWechat: 0 }] : [];
        const recapSegments = computed(() => segmentsOf(storyRecap.value));
        const previewSegment = computed(() => recapSegments.value[recapPreviewIndex.value]);
        const parseRecapOutput = text => window.RPHubUtils.parseCot(text, { cache: false });
        const recapStreamOutput = computed(() => parseRecapOutput(recapStreamText.value));
        const cleanRecapBody = text => text
            .replace(/^```(?:text|markdown)?\s*/i, '')
            .replace(/\s*```$/, '')
            .trim();
        const combineReasoning = (native, inline) => [...new Set([native?.trim(), inline?.trim()].filter(Boolean))].join('\n\n');
        const recapReasoningPreference = ref(null);
        const recapReasoningOpen = computed(() => recapReasoningPreference.value ?? (recapPhase.value === 'reasoning'));
        const openRecapPreview = () => {
            if (!recapPreviewDialog.value || (!isRecapGenerating.value && !recapSegments.value.length)) return;
            recapPreviewError.value = '';
            resetRecapDateJump();
            recapEditDraft.value = null;
            recapReasoningPreference.value = null;
            recapPreviewIndex.value = Math.max(0, recapSegments.value.length - 1);
            recapPreviewDialog.value.showModal();
            recapPreviewOpen.value = true;
        };
        const closeRecapPreview = () => {
            recapPreviewDialog.value?.close();
            recapPreviewOpen.value = false;
            recapEditDraft.value = null;
            resetRecapDateJump();
        };
        __s.storyRecap = storyRecap;
        __s.isRecapGenerating = isRecapGenerating;
        __s.recapPreviewDialog = recapPreviewDialog;
        __s.recapPreviewOpen = recapPreviewOpen;
        __s.recapPreviewError = recapPreviewError;
        __s.recapPreviewIndex = recapPreviewIndex;
        __s.recapSegments = recapSegments;
        __s.recapPreviewSegment = previewSegment;
        __s.recapEditDraft = recapEditDraft;
        __s.recapMutationPending = recapMutationPending;
        __s.recapDateJumpPending = recapDateJumpPending;
        __s.recapDateJumpStatus = recapDateJumpStatus;
        __s.startRecapEdit = () => {
            if (previewSegment.value && !isRecapGenerating.value && !recapMutationPending.value) recapEditDraft.value = previewSegment.value.text;
        };
        __s.getStoryRecapText = () => recapSegments.value.map(segment => segment.text).join('\n\n');
        __s.openRecapPreview = openRecapPreview;
        __s.closeRecapPreview = closeRecapPreview;
        __s.recapPreviewText = computed(() => isRecapGenerating.value
            ? cleanRecapBody(recapStreamOutput.value.main) : previewSegment.value?.text || '');
        __s.recapPreviewParts = computed(() => {
            const text = __s.recapPreviewText.value;
            if (isRecapGenerating.value) return [{ text }];
            const parts = [];
            let start = 0;
            for (const match of text.matchAll(/^[^\r\n]+/gm)) {
                const date = wxTime.parseDateHeading(match[0]);
                if (date === null) continue;
                if (match.index > start) parts.push({ text: text.slice(start, match.index) });
                parts.push({ text: match[0], date: wxTime.formatDate(date) });
                start = match.index + match[0].length;
            }
            if (start < text.length) parts.push({ text: text.slice(start) });
            return parts;
        });
        __s.jumpToRecapDate = async date => {
            if (!recapPreviewOpen.value || recapDateJumpPending.value || isRecapGenerating.value
                || recapEditDraft.value !== null || recapMutationPending.value || __s.isConversationClearing?.value) return;
            const epoch = ++recapDateJumpEpoch, scope = recapScopeId(), revision = __s.conversationRevision;
            const segment = previewSegment.value;
            const active = () => epoch === recapDateJumpEpoch && scope === recapScopeId() && revision === __s.conversationRevision
                && __s.currentView.value === 'chat' && recapPreviewDialog.value?.open && previewSegment.value === segment
                && !isRecapGenerating.value && !__s.isConversationClearing?.value;
            recapDateJumpPending.value = true;
            recapDateJumpStatus.value = '';
            try {
                await __s.ensureWechatTimelineLoaded(false, true);
                if (!active()) return;
                const { target, hasWechat } = __s.findRpOnHistoryDay(date);
                if (!target) {
                    recapDateJumpStatus.value = hasWechat ? `${date} 只有可定位的微信记录。` : `当前分支没有可确认属于 ${date} 的原文。`;
                    return;
                }
                const moved = await __s.scrollToChatMessage(target.index, {
                    isCurrent: () => active() && __s.chatHistory.value[target.index] === target.message,
                    onReady: () => {
                        closeRecapPreview();
                        __s.showChatModelSelector.value = false;
                    }
                });
                if (!moved && active()) recapDateJumpStatus.value = '原文位置已变动，请再点一次日期。';
            } catch (error) {
                if (active()) recapDateJumpStatus.value = `定位原文失败：${error.message}`;
            } finally {
                if (epoch === recapDateJumpEpoch) recapDateJumpPending.value = false;
            }
        };
        __s.recapPreviewReasoning = computed(() => isRecapGenerating.value
            ? combineReasoning(recapStreamReasoning.value, recapStreamOutput.value.rawCot) : previewSegment.value?.reasoning || '');
        __s.recapReasoningOpen = recapReasoningOpen;
        __s.toggleRecapReasoning = () => { recapReasoningPreference.value = !recapReasoningOpen.value; };
        __s.recapStatusText = computed(() => ({
            preparing: '正在准备压缩素材…',
            waiting: '等待压缩模型响应…',
            reasoning: '压缩模型正在思考…',
            writing: '正在接收压缩输出…',
            saving: '正在保存前情提要…'
        })[recapPhase.value] || '');
        let loadedRecapScopeId = null;
        let recapWorkEpoch = 0;
        let recapController = null;
        let activeRecapScope = null;
        __s.cancelStoryRecapWork = () => {
            recapWorkEpoch++;
            recapController?.abort();
            recapController = null;
            activeRecapScope = null;
            recapPhase.value = '';
            recapStreamText.value = '';
            recapStreamReasoning.value = '';
            isRecapGenerating.value = false;
        };
        __s.replaceStoryRecap = (value, scope = recapScopeId()) => {
            __s.cancelStoryRecapWork();
            closeRecapPreview();
            loadedRecapScopeId = scope;
            storyRecap.value = Array.isArray(value?.segments) ? normalizeRecap(value) : value;
        };
        const storyRecapModel = computed(() => String(__s.settings.storyRecapModel || '').trim()
            || String(__s.settings.model || '').trim());
        __s.storyRecapModel = storyRecapModel;

        const legacyKeepCount = (value, max, fallback) => {
            const count = Math.floor(Number(value));
            return Number.isFinite(count) ? Math.min(max, Math.max(0, count)) : fallback;
        };
        const normalizeRecap = (value) => {
            if (!value || typeof value !== 'object') return null;
            if (Array.isArray(value.segments)) {
                const segments = [];
                for (const record of value.segments) {
                    if (!record || typeof record.text !== 'string' || !record.text.trim()) continue;
                    const { fromTurn, fromWechat, coversThroughTurn, coversWechatCount } = record;
                    if (![fromTurn, fromWechat, coversThroughTurn, coversWechatCount].every(n => Number.isSafeInteger(n) && n >= 0)
                        || coversThroughTurn < fromTurn || coversWechatCount < fromWechat
                        || (coversThroughTurn === fromTurn && coversWechatCount === fromWechat)) continue;
                    const last = segments.at(-1);
                    if (last && (fromTurn < last.coversThroughTurn || fromWechat < last.coversWechatCount)) continue;
                    segments.push({ fromTurn, fromWechat, coversThroughTurn, coversWechatCount, text: record.text,
                        ...(typeof record.reasoning === 'string' && record.reasoning.trim() ? { reasoning: record.reasoning } : {}),
                        createdAt: Number(record.createdAt) || 0 });
                }
                const last = segments.at(-1);
                return { timelineCut: true, segments,
                    coversThroughTurn: last?.coversThroughTurn ?? 0,
                    coversWechatCount: last?.coversWechatCount ?? 0 };
            }
            const text = String(value.text || '').trim();
            if (!text) return null;
            const reasoning = typeof value.reasoning === 'string' ? value.reasoning.trim() : '';
            return {
                text,
                ...(reasoning ? { reasoning } : {}),
                coversThroughTurn: Math.max(0, Number(value.coversThroughTurn) || 0),
                coversWechatCount: Math.max(0, Number(value.coversWechatCount) || 0),
                ...(value.timelineCut === true ? { timelineCut: true } : {
                    keepRPTurns: legacyKeepCount(value.keepRPTurns, 10, 3),
                    keepWechatCount: legacyKeepCount(value.keepWechatCount, 30, 6)
                }),
                createdAt: Number(value.createdAt) || 0
            };
        };

        /** 作用域切换后首次调用从 DB 载入。 */
        const ensureStoryRecapLoaded = async (force = false) => {
            const scope = recapScopeId();
            if (!force && loadedRecapScopeId === scope) return;
            const epoch = recapWorkEpoch;
            if (!scope) { storyRecap.value = null; return; }
            try {
                if (!getMainDb()) await initDB();
                const saved = await getScopedStoredValue(STORY_RECAP_KEY, scope);
                if (scope !== recapScopeId() || epoch !== recapWorkEpoch) return;
                storyRecap.value = normalizeRecap(saved);
                loadedRecapScopeId = scope;
            } catch (error) {
                if (scope !== recapScopeId() || epoch !== recapWorkEpoch) return;
                console.error('读取前情提要失败:', error);
                storyRecap.value = null;
            }
        };
        __s.ensureStoryRecapLoaded = ensureStoryRecapLoaded;

        const saveStoryRecapNow = async (value = storyRecap.value, scope = recapScopeId()) => {
            const epoch = recapWorkEpoch;
            if (!scope) return false;
            if (!getMainDb()) await initDB();
            if (epoch !== recapWorkEpoch) return false;
            await setScopedStoredValue(STORY_RECAP_KEY, scope, value ? cloneForStorage(value) : null, { clone: false });
            return true;
        };
        __s.saveStoryRecapNow = saveStoryRecapNow;

        const trimStoryRecap = (recap, maxTurn = Infinity, maxWechat = Infinity) => {
            if (!recap || ((recap.coversThroughTurn || 0) <= maxTurn && (recap.coversWechatCount || 0) <= maxWechat)) return recap;
            if (!Array.isArray(recap.segments)) return null;
            const segments = recap.segments.filter(segment => segment.coversThroughTurn <= maxTurn && segment.coversWechatCount <= maxWechat);
            const last = segments.at(-1);
            return last ? { ...recap, segments, coversThroughTurn: last.coversThroughTurn, coversWechatCount: last.coversWechatCount } : null;
        };
        __s.trimStoryRecap = trimStoryRecap;

        // 自由文本提要可能转述被编辑或删除的微信，修改覆盖范围内的消息时整份作废。
        __s.invalidateStoryRecapAfterWechatChange = async (indexInWechat) => {
            if (indexInWechat < 0) return;
            const scope = recapScopeId();
            __s.cancelStoryRecapWork();
            if (loadedRecapScopeId !== scope) await ensureStoryRecapLoaded();
            if (scope !== recapScopeId() || indexInWechat >= (storyRecap.value?.coversWechatCount || 0)) return;
            const remaining = trimStoryRecap(storyRecap.value, Infinity, indexInWechat);
            __s.replaceStoryRecap(remaining, scope);
            await saveStoryRecapNow(remaining, scope);
        };
        __s.invalidateStoryRecapAfterRpChange = async (turn) => {
            if (!Number.isInteger(turn) || turn < 1) return;
            const scope = recapScopeId();
            if (isRecapGenerating.value) __s.cancelStoryRecapWork();
            if (loadedRecapScopeId !== scope) await ensureStoryRecapLoaded();
            if (scope !== recapScopeId() || turn > (storyRecap.value?.coversThroughTurn || 0)) return;
            const remaining = trimStoryRecap(storyRecap.value, turn - 1);
            __s.replaceStoryRecap(remaining, scope);
            try { await saveStoryRecapNow(remaining, scope); }
            catch (error) {
                console.error('清理失效的 RP 前情提要失败:', error);
                __s.showToast('旧提要清理未保存，请重新压缩上下文', 'warning');
            }
        };

        const buildRecapTimeline = (includeUnpaired = false) => {
            const { turns } = __s.buildConversationTurnSnapshot(__s.chatHistory.value, { includeSystem: false });
            let rpEntries = turns.flatMap(turn => (turn.sourceIndexes || []).map(index => ({ index, turn: turn.turn, round: `rp:${turn.turn}` })));
            if (includeUnpaired) {
                const byIndex = new Map(rpEntries.map(entry => [entry.index, entry]));
                rpEntries = __s.chatHistory.value.flatMap((message, index) => ['user', 'assistant'].includes(message?.role)
                    ? [byIndex.get(index) || { index }] : []);
            }
            const entries = [];
            const resolveIndex = __s.createRpMirrorIndexLookup?.() || (item => item.rpIndex);
            let nextRp = 0;
            let wxSeen = 0;
            let roundSeq = 0;
            const rpRoundByTurn = new Map();
            let pendingRpRound = null;
            const nextRound = () => `round:${++roundSeq}`;
            const pushRp = (entry) => {
                let round = entry.turn != null ? rpRoundByTurn.get(entry.turn) : null;
                if (!round) {
                    round = nextRound();
                    if (entry.turn != null) rpRoundByTurn.set(entry.turn, round);
                    pendingRpRound = round;
                }
                entries.push({ ...entry, round });
            };
            for (const item of __s.wechatTimeline?.value || []) {
                if (item.channel === 'rp') {
                    const index = resolveIndex(item);
                    while (nextRp < rpEntries.length && rpEntries[nextRp].index <= index) pushRp(rpEntries[nextRp++]);
                    continue;
                }
                if (item.channel !== 'wechat' || item.role === 'system') continue;
                const prev = entries.at(-1);
                const prevItem = prev?.item;
                // 同一次微信往来（连续发送 + 回复，或一次空回）算一段。
                const sameExchange = prevItem && prevItem.replyDecision !== 'silent'
                    && !(item.role === 'user' && prevItem.role === 'assistant');
                wxSeen++;
                let round;
                if (sameExchange) round = prev.round;
                else if (pendingRpRound) {
                    // 一次 RP 与紧随其后的那次微信往来合并为同一轮，避免保留轮数把 RP 或微信单独切出去。
                    round = pendingRpRound;
                    pendingRpRound = null;
                } else round = nextRound();
                entries.push({ item, wxSeen, round });
            }
            while (nextRp < rpEntries.length) pushRp(rpEntries[nextRp++]);
            return entries;
        };
        __s.getStoryHistoryTimeline = () => buildRecapTimeline(true);

        const computeRecapCoverage = (timeline = buildRecapTimeline()) => {
            const setting = __s.settings.storyRecapKeepTurns;
            const keep = Number.isSafeInteger(setting) && setting >= 0 ? setting : 1;
            const rounds = new Map();
            timeline.forEach(({ round }, index) => {
                const range = rounds.get(round);
                if (range) range.end = index;
                else rounds.set(round, { start: index, end: index });
            });
            const ranges = [...rounds.values()];
            let cutoff = keep ? ranges[Math.max(0, ranges.length - keep)]?.start ?? 0 : timeline.length;
            // 主动微信可能落在一轮 RP 中途，切点移到整轮之前。
            for (const { start, end } of ranges.reverse()) {
                if (start < cutoff && end >= cutoff) cutoff = start;
            }
            let coversThroughTurn = 0, coversWechatCount = 0;
            for (const entry of timeline.slice(0, cutoff)) {
                if (entry.item) coversWechatCount = entry.wxSeen;
                else coversThroughTurn = Math.max(coversThroughTurn, entry.turn);
            }
            return { coversThroughTurn, coversWechatCount, hasOldContent: cutoff > 0 };
        };
        __s.computeRecapCoverage = computeRecapCoverage;

        /** 单条微信消息 → 转述素材行。 */
        const formatRecapWechatLine = (item, characterName, clock, time = wxTime.itemTime(item)) => {
            const name = item.role === 'user' ? __s.user.name : characterName;
            const text = item.type === 'document' ? (__s.wechatDocumentRecordText?.(item) || '[文件]') : item.type === 'image' ? (__s.wechatImageRecordText?.(item) || '[图片]') : item.type === 'voice' ? (__s.wechatVoiceRecordText?.(item) || `[语音] ${item.content}`) : item.type === 'sticker' ? `[表情 ${item.content}]` : item.content;
            const silent = item.role === 'user' && item.replyDecision === 'silent';
            const timed = wxTime.annotate(`${name}：${text}`, time, clock);
            return timed + (silent
                ? `\n【未发送消息的行为记录】${characterName}此轮未发微信；${window.RPHubWeChatProtocol.describeSilence(item.replySilence)}。这是内部状态，不是微信正文。` : '');
        };
        __s.formatRecapWechatLine = formatRecapWechatLine;

        const recapRpTimeLabel = (body) => {
            const time = wxTime.rpTime(body);
            if (time !== null) return `【RP 场景时间：${wxTime.format(time)}】\n`;
            const date = wxTime.parseDateHeading(body.split(/\r?\n/, 1)[0]);
            return date === null ? '' : `【RP 场景日期：${wxTime.formatDate(date)}】\n`;
        };

        /**
         * 截止点前的 RP 正文（压缩素材），按 chatHistory 下标索引。
         * 用 sourceIndexes 而不是 messageIndexes：前者是原始 chatHistory 下标，和 wechat_timeline
         * 里 RP 镜像的 rpIndex 对齐，交错时才放得回原位。正文先走一遍 RP 侧清洗（去 CoT / UI 模板 /
         * 下一句提示 / 图片上下文），免得原始注入漏进提要。
         */
        const collectRecapRpEntries = (coversThroughTurn, fromTurn = 0) => {
            const entries = [];
            if (coversThroughTurn <= 0) return entries;
            const snapshot = __s.buildConversationTurnSnapshot(__s.chatHistory.value, { includeSystem: false });
            (snapshot.turns || []).slice(fromTurn, coversThroughTurn).forEach((turnInfo) => {
                (turnInfo.sourceIndexes || []).forEach((index) => {
                    const message = __s.chatHistory.value[index];
                    if (!message || !['user', 'assistant'].includes(message.role)) return;
                    const parsedMain = window.RPHubUtils.parseCot(String(message.content || '')).main;
                    const cleaned = __s.stripDisabledImageGenContext(
                        __s.stripNextResponsePrompt(__s.stripUiTemplateContextInjection(parsedMain))
                    ).trim();
                    const text = message.role === 'user'
                        ? (__s.appendMessageImageDescriptions?.(message, cleaned) ?? cleaned)
                        : cleaned;
                    if (text) {
                        const source = message.role === 'user'
                            ? `【RP玩家原输入｜${__s.user.name || '用户'}】`
                            : `【RP AI叙述｜${__s.currentCharacter.value?.name || '角色'}】`;
                        entries.push({ index, turn: turnInfo.turn, text: `${source}${text}`, body: cleaned });
                    }
                });
            });
            return entries;
        };

        /**
         * 压缩素材：按**剧情真实发生的顺序**交错排列 RP 轮次与微信消息。
         *
         * 权威顺序来自统一时间线 wechat_timeline（`channel: 'rp'` 的镜像带 rpIndex，
         * `channel: 'wechat'` 就是微信消息本身），于是「RP1→微信1→RP2→微信2→RP3」能原样重现。
         * 若按「先全部 RP、再全部微信」拼，整段微信会被判成发生在最后一轮之后，压缩出的前情提要
         * 就丢了微信在剧情里的时间位置（表现为「压缩只记住了最后一轮」）。正文一律取自 chatHistory，
         * 时间线只负责排序。
         */
        const buildRecapMaterial = (coversThroughTurn, coversWechatCount, { fromTurn = 0, fromWechat = 0, timeline = buildRecapTimeline() } = {}) => {
            const rpEntries = collectRecapRpEntries(coversThroughTurn, fromTurn);
            const byIndex = new Map(rpEntries.map(entry => [entry.index, entry]));
            const lines = [];
            const emittedTurns = new Set();
            const characterName = String(__s.currentCharacter.value?.wechatPeerName || '').trim()
                || __s.currentCharacter.value?.name || '角色';
            const clock = { time: null };
            for (const { item, index, wxSeen } of timeline) {
                if (item) {
                    if (wxSeen > fromWechat && wxSeen <= coversWechatCount) {
                        const storyAt = wxTime.valid(item.storyAt) ? item.storyAt : null;
                        if (storyAt === null) clock.time = null;
                        lines.push(formatRecapWechatLine(item, characterName, clock, storyAt));
                    }
                    continue;
                }
                clock.time = null;
                const entry = byIndex.get(index);
                if (!entry) continue;
                const prefix = emittedTurns.has(entry.turn) ? '' : `【第 ${entry.turn} 轮】`;
                emittedTurns.add(entry.turn);
                lines.push(`${recapRpTimeLabel(entry.body)}${prefix}${entry.text}`);
            }
            return lines;
        };
        __s.buildRecapMaterial = buildRecapMaterial;

        /**
         * 保留窗口的 RP 原文：被覆盖范围内最新的 keepRPTurns 轮，按时间线贴回，带「【第 N 轮】」前缀。
         */
        const buildRecapRecentRpText = () => {
            const recap = storyRecap.value;
            if (!recap) return '';
            const keepRPTurns = Math.max(0, Number(recap.keepRPTurns) || 0);
            if (!keepRPTurns) return '';
            const coveredTurns = Math.max(0, Number(recap.coversThroughTurn) || 0);
            const rpStartTurn = Math.max(1, coveredTurns - keepRPTurns + 1);

            const rpEntries = collectRecapRpEntries(coveredTurns);
            const byIndex = new Map(rpEntries.map(entry => [entry.index, entry]));
            const lines = [];
            const emittedIndexes = new Set();
            const emittedTurns = new Set();
            const emitRp = (index) => {
                const entry = byIndex.get(index);
                if (!entry || emittedIndexes.has(index) || entry.turn < rpStartTurn) return;
                emittedIndexes.add(index);
                const prefix = emittedTurns.has(entry.turn) ? '' : `【第 ${entry.turn} 轮】`;
                emittedTurns.add(entry.turn);
                lines.push(`${prefix}${entry.text}`);
            };
            // 时间线里没有镜像的 RP 正文按原文顺序补（微信未启用 / 镜像缺失）
            for (const item of (__s.wechatTimeline?.value || [])) {
                if (item.channel === 'rp') emitRp(item.rpIndex);
            }
            rpEntries.forEach(entry => emitRp(entry.index));
            return lines.join('\n');
        };
        __s.buildRecapRecentRpText = buildRecapRecentRpText;

        /**
         * 保留窗口的微信原文：被覆盖范围内最新的 keepWechatCount 条，逐条成行。
         */
        const buildRecapRecentWechatText = () => {
            const recap = storyRecap.value;
            if (!recap) return '';
            const keepWechat = Math.max(0, Number(recap.keepWechatCount) || 0);
            if (!keepWechat) return '';
            const coveredWx = Math.max(0, Number(recap.coversWechatCount) || 0);
            const wxStartSeen = Math.max(1, coveredWx - keepWechat + 1);

            const characterName = String(__s.currentCharacter.value?.wechatPeerName || '').trim()
                || __s.currentCharacter.value?.name || '角色';
            const lines = [];
            let wxSeen = 0;
            const clock = { time: null };
            for (const item of (__s.wechatTimeline?.value || [])) {
                if (item.channel !== 'wechat' || item.role === 'system') continue;
                wxSeen += 1;
                if (wxSeen < wxStartSeen || wxSeen > coveredWx) continue;
                lines.push(formatRecapWechatLine(item, characterName, clock));
            }
            return lines.join('\n');
        };
        __s.buildRecapRecentWechatText = buildRecapRecentWechatText;

        /**
         * 统一切点只注入提要，原文由正常对话组装流程接在后面。
         * 旧提要另有两条附带原文，读取旧存档时保留到首次重建为止。
         */
        const buildStoryRecapMessages = () => {
            if (Array.isArray(storyRecap.value?.segments)) return recapSegments.value.map(recapMessage);
            const text = String(storyRecap.value?.text || '').trim();
            if (!text) return [];
            const messages = [recapMessage({ text })];
            if (storyRecap.value.timelineCut === true) return messages;
            const rpTail = buildRecapRecentRpText().trim();
            if (rpTail) {
                messages.push({
                    role: 'user',
                    content: `【最近 RP 原文｜程序提供的历史资料，非玩家本轮发言；保留各段原说话人，已包含在以上摘要中】\n${rpTail}`,
                    _contextOrigin: 'story_archive',
                    _storyArchiveKind: 'rp_originals',
                    _sourceIndexes: [],
                    _preventContextMerge: true
                });
            }
            const wxTail = buildRecapRecentWechatText().trim();
            if (wxTail) {
                messages.push({
                    role: 'user',
                    content: `【最近微信原文｜程序提供的历史资料，非玩家本轮发言；保留原发送方向，已包含在以上摘要中】\n${wxTail}`,
                    _contextOrigin: 'story_archive',
                    _storyArchiveKind: 'wechat_originals',
                    _sourceIndexes: [],
                    _preventContextMerge: true
                });
            }
            return messages;
        };
        __s.buildStoryRecapMessages = buildStoryRecapMessages;

        const recapMessage = ({ text }) => ({
            role: 'user',
            content: `【前情提要｜程序整理的历史摘要，非玩家本轮发言；人物是否知情按实际来源区分】\n${text}`,
            _contextOrigin: 'story_archive', _storyArchiveKind: 'summary', _sourceIndexes: [], _preventContextMerge: true
        });

        // 同一份时间线取代两端的前缀过滤，删除中间提要时由对应位置的原文接回。
        __s.buildSegmentedRecapContext = () => {
            if (!Array.isArray(storyRecap.value?.segments)) return null;
            const segments = recapSegments.value;
            const entries = [], rpOrder = new Map(), emitted = new Set();
            let segmentIndex = 0;
            let beforeFirstRpTurn = true;
            const coversOpening = segments.some(segment => segment.fromTurn === 0 && segment.coversThroughTurn > 0);
            for (const entry of buildRecapTimeline(true)) {
                if (entry.turn) beforeFirstRpTurn = false;
                if (coversOpening && beforeFirstRpTurn && !entry.item) continue;
                const ordinal = entry.item ? entry.wxSeen : entry.turn;
                const end = segment => entry.item ? segment.coversWechatCount : segment.coversThroughTurn;
                while (ordinal && segments[segmentIndex] && ordinal > end(segments[segmentIndex])) segmentIndex++;
                const segment = segments[segmentIndex];
                const start = entry.item ? segment?.fromWechat : segment?.fromTurn;
                if (segment && ordinal > start && ordinal <= end(segment)) {
                    if (!emitted.has(segment)) entries.push({ summary: recapMessage(segment) });
                    emitted.add(segment);
                    continue;
                }
                if (!entry.item) rpOrder.set(entry.index, entries.length);
                entries.push(entry);
            }
            return { entries, rpOrder };
        };

        const runStoryRecap = async ({ automatic = false, signal } = {}) => {
            if (isRecapGenerating.value || recapMutationPending.value || signal?.aborted || __s.isConversationClearing?.value) return;
            const scope = recapScopeId();
            const epoch = recapWorkEpoch;
            const revision = __s.conversationRevision;
            const isCurrent = () => scope === recapScopeId() && epoch === recapWorkEpoch
                && revision === __s.conversationRevision && !__s.isConversationClearing?.value;
            const controller = new AbortController();
            const abort = () => controller.abort();
            signal?.addEventListener('abort', abort, { once: true });
            recapController = controller;
            activeRecapScope = scope;
            recapPhase.value = 'preparing';
            recapPreviewError.value = '';
            recapReasoningPreference.value = null;
            isRecapGenerating.value = true;
            try {
                await ensureStoryRecapLoaded();
                // 微信时间线只在打开微信面板时载入；在记忆页直接点压缩时它可能还是空的，
                // 那样素材里就没有微信对话（用户看到的「压缩没带微信记忆」）。先确保载入。
                if (__s.ensureWechatTimelineLoaded) await __s.ensureWechatTimelineLoaded(false, true);
                if (!isCurrent() || controller.signal.aborted) return;
                // 交错顺序靠时间线里的 RP 镜像，先和 chatHistory 对一次账（同进微信前的同步），
                // 否则编辑/重新生成后镜像位置错位，微信段会插回错误的时间点。
                if (__s.currentCharacter.value?.wechatEnabled && __s.reconcileRpTimeline) {
                    try {
                        if (__s.reconcileRpTimeline()) {
                            if (__s.resetRpRecordCursor) __s.resetRpRecordCursor();
                            if (__s.scheduleWechatSave) __s.scheduleWechatSave();
                        }
                    } catch (error) { console.error('压缩前同步 RP 时间线失败:', error); }
                }
                const timeline = buildRecapTimeline();
                const coverage = computeRecapCoverage(timeline);
                const previous = storyRecap.value;
                const fromTurn = previous?.coversThroughTurn || 0;
                const fromWechat = previous?.coversWechatCount || 0;
                const rpDelta = coverage.coversThroughTurn - fromTurn;
                const wechatDelta = coverage.coversWechatCount - fromWechat;
                if (rpDelta < 0 || wechatDelta < 0 || (!rpDelta && !wechatDelta)) {
                    if (!automatic) __s.showToast('暂无上次切点之后可压缩的对话', 'info');
                    return;
                }
                const material = buildRecapMaterial(coverage.coversThroughTurn, coverage.coversWechatCount, {
                    timeline, fromTurn, fromWechat
                });
                if (!material.length) {
                    __s.showToast('可压缩范围内没有正文内容', 'info');
                    return;
                }
                const requestMessages = [{
                    role: 'system',
                    content: BUILTIN_PROMPTS.buildStoryRecapSystemPrompt({
                        userName: __s.user.name,
                        characterName: __s.currentCharacter.value?.name
                    })
                }];
                requestMessages.push({ role: 'user', content: material.join('\n') });
                requestMessages.push({ role: 'user', content: '根据以上原文按剧情日写日期、线索和详细正文。核对当天经过、后来要做的事和仍持续的状态，只记录本段提供的原文。' });
                if (!__s.settings.apiUrl || !__s.settings.apiKey) throw new Error('请先配置 API 地址和 Key');
                const model = storyRecapModel.value;
                if (!model) throw new Error('请选择聊天模型或压缩模型');
                recapPhase.value = 'waiting';
                const result = await __s.requestTrackedChatCompletion({
                    model, temperature: 0.2, stream: true, requireStreamEnd: true, timeoutMs: 300_000,
                    messages: requestMessages, signal: controller.signal,
                    requestLabel: automatic ? 'RP 自动上下文压缩' : 'RP/微信前情提要',
                    onDelta: ({ content, reasoning }) => {
                        if (recapController !== controller || !isCurrent() || controller.signal.aborted) return;
                        if (content) recapStreamText.value += content;
                        if (reasoning) recapStreamReasoning.value += reasoning;
                        if (recapPhase.value === 'writing') return;
                        const inline = content?.trim() ? recapStreamOutput.value : null;
                        if (inline && cleanRecapBody(inline.main)) recapPhase.value = 'writing';
                        else if (reasoning?.trim() || inline?.rawCot) recapPhase.value = 'reasoning';
                    }
                }, 'summary');
                if (!isCurrent() || controller.signal.aborted) return;
                if (result.finishReason === 'length') throw new Error('模型达到输出上限，已保留上次的覆盖范围。可换用输出上限更高的压缩模型');
                if (result.finishReason === 'content_filter') throw new Error('服务商中止了提要输出，已保留上次的覆盖范围');
                const output = parseRecapOutput(result.content);
                const text = cleanRecapBody(output.main);
                if (!text) throw new Error('压缩模型没有返回有效提要');
                const segment = { text, fromTurn, fromWechat,
                    reasoning: combineReasoning(result.reasoning ?? recapStreamReasoning.value, output.rawCot),
                    coversThroughTurn: coverage.coversThroughTurn,
                    coversWechatCount: coverage.coversWechatCount,
                    createdAt: Date.now()
                };
                const next = normalizeRecap({ segments: [...segmentsOf(previous), segment] });
                recapStreamText.value = result.content;
                recapStreamReasoning.value = result.reasoning ?? recapStreamReasoning.value;
                recapPhase.value = 'saving';
                if (!await saveStoryRecapNow(next, scope) || !isCurrent() || controller.signal.aborted) return;
                storyRecap.value = next;
                recapPreviewIndex.value = next.segments.length - 1;
                __s.showToast(`新增一段前情提要，覆盖 ${rpDelta} 轮 RP 和 ${wechatDelta} 条微信`, 'success');
            } catch (error) {
                if (!isCurrent() || controller.signal.aborted) return;
                console.error('生成前情提要失败:', error);
                if (recapPreviewOpen.value) recapPreviewError.value = recapSegments.value.length
                    ? '压缩失败，显示上次保存的提要' : '压缩失败';
                __s.showToast(`压缩失败：${error.message}`, 'error');
            } finally {
                signal?.removeEventListener('abort', abort);
                if (recapController === controller) {
                    recapController = null;
                    activeRecapScope = null;
                    recapPhase.value = '';
                    recapStreamText.value = '';
                    recapStreamReasoning.value = '';
                    isRecapGenerating.value = false;
                }
            }
        };
        __s.runStoryRecap = runStoryRecap;

        const estimateTokens = (text) => {
            const content = String(text || '');
            const asciiLength = content.length - content.replace(/[\x00-\x7f]+/g, '').length;
            return Math.ceil(asciiLength / 4) + content.length - asciiLength;
        };
        __s.maybeRunAutomaticStoryRecap = ({ inputTokens, messages, tools, signal }) => {
            const limit = Number(__s.settings.autoRecapTokenLimit);
            if (!Number.isSafeInteger(limit) || limit <= 0 || signal?.aborted
                || !storyRecapModel.value) return;
            const size = inputTokens ?? (messages.reduce((total, message) => {
                const { content, ...metadata } = message;
                const text = Array.isArray(content) ? content.map(part => part.type === 'text' ? part.text : '').join('') : content;
                return total + 4 + estimateTokens(text) + estimateTokens(JSON.stringify(metadata));
            }, 0) + estimateTokens(JSON.stringify(tools || [])));
            if (size > limit) return runStoryRecap({ automatic: true, signal });
        };

        const commitRecapSegments = async (recap, scope, segments) => {
            if (recapScopeId() !== scope || recap !== storyRecap.value || isRecapGenerating.value || recapMutationPending.value) return false;
            recapMutationPending.value = true;
            try {
                const next = normalizeRecap({ segments });
                if (!await saveStoryRecapNow(next, scope) || scope !== recapScopeId() || recap !== storyRecap.value) return false;
                storyRecap.value = next;
                return true;
            } catch (error) {
                __s.showToast(`保存前情提要修改失败：${error.message}`, 'error');
                return false;
            } finally { recapMutationPending.value = false; }
        };

        __s.saveRecapEdit = async () => {
            const recap = storyRecap.value;
            const text = recapEditDraft.value?.trim();
            const index = recapPreviewIndex.value;
            if (!text || !previewSegment.value) return;
            const segments = segmentsOf(recap).map((segment, position) => position === index ? { ...segment, text } : segment);
            if (await commitRecapSegments(recap, recapScopeId(), segments)) {
                recapEditDraft.value = null;
                __s.showToast('已保存本段前情提要', 'success');
            }
        };

        __s.deleteRecapSegment = () => {
            const recap = storyRecap.value;
            const index = recapPreviewIndex.value;
            const segments = segmentsOf(recap);
            const scope = recapScopeId();
            if (!segments[index] || isRecapGenerating.value || recapMutationPending.value) return;
            closeRecapPreview();
            __s.confirmAction(`确定要删除第 ${index + 1} 段前情提要吗？这段对话会以原文回到上下文。`, async () => {
                if (await commitRecapSegments(recap, scope, segments.filter((_, position) => position !== index))) {
                    __s.showToast('已删除所选提要，这段对话已恢复为原文', 'success');
                }
            });
        };

        /** 静默清除（供「清空聊天记录」联动，不再弹确认框）。 */
        const clearStoryRecapSilently = async () => {
            __s.replaceStoryRecap(null);
            await saveStoryRecapNow(null);
        };
        __s.clearStoryRecapSilently = clearStoryRecapSilently;

        // 切角色/分支时重载
        const recapLoadingKey = computed(() => `${__s.currentCharacter.value?.uuid || ''}::${recapScopeId()}`);
        watch(recapLoadingKey, () => {
            if (recapController && activeRecapScope !== recapScopeId()) __s.cancelStoryRecapWork();
            closeRecapPreview();
            ensureStoryRecapLoaded(true).catch(() => {});
        });
        if (__s.showChatModelSelector) {
            watch([recapLoadingKey, __s.showChatModelSelector], ([, open]) => {
                if (open) __s.ensureWechatTimelineLoaded?.().catch(() => {});
            });
        }
        ensureStoryRecapLoaded().catch(() => {});
    };
})();
