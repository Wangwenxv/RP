/**
 * RP-Hub 应用模块 26 · 前情提要（上下文压缩）
 *
 * 设计见 docs/ARCHITECTURE.md §8。长期记忆是「每轮一份缩写」，和 RP/微信原文混排时会
 * 「弄没」（旧的被粗暴丢弃）或「多一份」（原文 + 摘要重复）。这里引入 agent 式的上下文
 * 压缩：用户从聊天快捷面板点「压缩上下文」，把**当前全部** RP 轮次 + 微信时间线（连同更早的
 * 旧提要）交给模型，压成一份第三人称「前情提要」。
 *
 * - 原文不销毁：chatHistory 与 wechat_timeline 原样保留，只是不再进上下文，前情提要代表它们。
 * - 覆盖范围用前缀计数表达：coversThroughTurn（覆盖到第几轮 RP）+ coversWechatCount（覆盖多少条微信）。
 *   压缩即全量，所以这两个计数恒等于「压缩那一刻」的全部内容。
 * - 保留窗口：摘要有损耗，除摘要外再各发一条最近 RP 原文、一条最近微信原文（独立 user 消息，不揉在
 *   摘要里）。最近这段原文能让模型接得上当下语气与细节，用户也没有「割裂感」。保留条数
 *   keepRPTurns / keepWechatCount 用户可调，存进 recap 对象（见下）。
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
        // 保留条数设置与 recap 同库不同 scope：跨分支共享，改一次即对以后所有压缩生效。
        const RECAP_KEEP_SETTINGS_KEY = 'story_recap_keep_settings';
        const RECAP_KEEP_RP_TURNS_DEFAULT = 3;
        const RECAP_KEEP_RP_TURNS_MIN = 0;
        const RECAP_KEEP_RP_TURNS_MAX = 10;
        const RECAP_KEEP_WECHAT_COUNT_DEFAULT = 6;
        const RECAP_KEEP_WECHAT_COUNT_MIN = 0;
        const RECAP_KEEP_WECHAT_COUNT_MAX = 30;
        const recapScopeId = () => __s.getCurrentStoryBranchScopeId();

        const clampInt = (value, min, max, fallback) => {
            const number = Math.floor(Number(value));
            if (!Number.isFinite(number)) return fallback;
            return Math.min(max, Math.max(min, number));
        };

        const storyRecap = ref(null);
        __s.storyRecap = storyRecap;
        let loadedRecapScopeId = null;
        let recapWorkEpoch = 0;
        let recapController = null;
        __s.cancelStoryRecapWork = () => {
            recapWorkEpoch++;
            recapController?.abort();
            recapController = null;
            isRecapGenerating.value = false;
        };
        __s.replaceStoryRecap = (value, scope = recapScopeId()) => {
            __s.cancelStoryRecapWork();
            loadedRecapScopeId = scope;
            storyRecap.value = value;
        };
        const isRecapGenerating = ref(false);
        __s.isRecapGenerating = isRecapGenerating;

        const normalizeRecap = (value) => {
            if (!value || typeof value !== 'object') return null;
            const text = String(value.text || '').trim();
            if (!text) return null;
            return {
                text,
                coversThroughTurn: Math.max(0, Number(value.coversThroughTurn) || 0),
                coversWechatCount: Math.max(0, Number(value.coversWechatCount) || 0),
                keepRPTurns: clampInt(value.keepRPTurns, RECAP_KEEP_RP_TURNS_MIN, RECAP_KEEP_RP_TURNS_MAX, RECAP_KEEP_RP_TURNS_DEFAULT),
                keepWechatCount: clampInt(value.keepWechatCount, RECAP_KEEP_WECHAT_COUNT_MIN, RECAP_KEEP_WECHAT_COUNT_MAX, RECAP_KEEP_WECHAT_COUNT_DEFAULT),
                createdAt: Number(value.createdAt) || 0
            };
        };

        // 快捷面板上的保留条数选择（跨分支），未载入前用默认值。
        const recapKeepSettings = reactive({
            rpTurns: RECAP_KEEP_RP_TURNS_DEFAULT,
            wechatCount: RECAP_KEEP_WECHAT_COUNT_DEFAULT
        });
        __s.recapKeepSettings = recapKeepSettings;
        let loadedKeepSettings = false;

        const ensureRecapKeepSettingsLoaded = async () => {
            if (loadedKeepSettings) return;
            loadedKeepSettings = true;
            try {
                if (!getMainDb()) await initDB();
                const stored = await getStoredValue(RECAP_KEEP_SETTINGS_KEY);
                if (stored && typeof stored === 'object') {
                    recapKeepSettings.rpTurns = clampInt(stored.rpTurns, RECAP_KEEP_RP_TURNS_MIN, RECAP_KEEP_RP_TURNS_MAX, RECAP_KEEP_RP_TURNS_DEFAULT);
                    recapKeepSettings.wechatCount = clampInt(stored.wechatCount, RECAP_KEEP_WECHAT_COUNT_MIN, RECAP_KEEP_WECHAT_COUNT_MAX, RECAP_KEEP_WECHAT_COUNT_DEFAULT);
                }
            } catch (error) {
                console.error('读取保留条数设置失败:', error);
            }
        };
        __s.ensureRecapKeepSettingsLoaded = ensureRecapKeepSettingsLoaded;

        /** 面板上改保留条数：立即落盘，供**下一次**压缩使用（已生成的提要沿用当时的值）。 */
        const setRecapKeepSettings = async (patch = {}) => {
            if (patch.rpTurns !== undefined) {
                recapKeepSettings.rpTurns = clampInt(patch.rpTurns, RECAP_KEEP_RP_TURNS_MIN, RECAP_KEEP_RP_TURNS_MAX, RECAP_KEEP_RP_TURNS_DEFAULT);
            }
            if (patch.wechatCount !== undefined) {
                recapKeepSettings.wechatCount = clampInt(patch.wechatCount, RECAP_KEEP_WECHAT_COUNT_MIN, RECAP_KEEP_WECHAT_COUNT_MAX, RECAP_KEEP_WECHAT_COUNT_DEFAULT);
            }
            try {
                if (!getMainDb()) await initDB();
                await setStoredValue(RECAP_KEEP_SETTINGS_KEY, {
                    rpTurns: recapKeepSettings.rpTurns,
                    wechatCount: recapKeepSettings.wechatCount
                });
            } catch (error) {
                console.error('保存保留条数设置失败:', error);
            }
        };
        __s.setRecapKeepSettings = setRecapKeepSettings;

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
                await ensureRecapKeepSettingsLoaded();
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

        const countWechatMessages = () => (__s.wechatTimeline?.value || [])
            .filter(item => item.channel === 'wechat' && item.role !== 'system').length;

        // 自由文本提要可能转述被编辑或删除的微信，修改覆盖范围内的消息时整份作废。
        __s.invalidateStoryRecapAfterWechatChange = async (indexInWechat) => {
            if (indexInWechat < 0) return;
            const scope = recapScopeId();
            __s.cancelStoryRecapWork();
            if (loadedRecapScopeId !== scope) await ensureStoryRecapLoaded();
            if (scope !== recapScopeId() || indexInWechat >= (storyRecap.value?.coversWechatCount || 0)) return;
            __s.replaceStoryRecap(null, scope);
            await saveStoryRecapNow(null, scope);
        };
        __s.invalidateStoryRecapAfterRpChange = async (turn) => {
            if (!Number.isInteger(turn) || turn < 1) return;
            const scope = recapScopeId();
            if (isRecapGenerating.value) __s.cancelStoryRecapWork();
            if (loadedRecapScopeId !== scope) await ensureStoryRecapLoaded();
            if (scope !== recapScopeId() || turn > (storyRecap.value?.coversThroughTurn || 0)) return;
            __s.replaceStoryRecap(null, scope);
            try { await saveStoryRecapNow(null, scope); }
            catch (error) {
                console.error('清理失效的 RP 前情提要失败:', error);
                __s.showToast('旧提要清理未保存，请重新压缩上下文', 'warning');
            }
        };

        /**
         * 压缩覆盖范围：**全部** RP 轮次 + 全部微信消息。
         * 覆盖点仍是「压缩那一刻的全部内容」；摘要下面另按 keepRPTurns/keepWechatCount 贴回最新原文，
         * 但那是注入层的保留窗口，不改覆盖计数。之后只追加新内容。
         */
        const computeRecapCoverage = () => {
            const turns = (__s.buildConversationTurnSnapshot(__s.chatHistory.value, { includeSystem: false }).turns || []).length;
            const wechatTotal = countWechatMessages();
            const prev = storyRecap.value;
            return {
                turns,
                wechatTotal,
                coversThroughTurn: turns,
                coversWechatCount: wechatTotal,
                // UI 用：相比上次压缩是否有新增内容（多了才值得再点）
                hasNewContent: turns > (prev?.coversThroughTurn || 0)
                    || wechatTotal > (prev?.coversWechatCount || 0)
            };
        };
        __s.computeRecapCoverage = computeRecapCoverage;

        /** 单条微信消息 → 转述素材行。 */
        const formatRecapWechatLine = (item, characterName, clock) => {
            const name = item.role === 'user' ? __s.user.name : characterName;
            const text = item.type === 'document' ? (__s.wechatDocumentRecordText?.(item) || '[文件]') : item.type === 'image' ? (__s.wechatImageRecordText?.(item) || '[图片]') : item.type === 'voice' ? (__s.wechatVoiceRecordText?.(item) || `[语音] ${item.content}`) : item.type === 'sticker' ? `[表情 ${item.content}]` : item.content;
            const silent = item.role === 'user' && item.replyDecision === 'silent';
            const timed = window.RPHubWeChatTime.annotate(`${name}：${text}`, window.RPHubWeChatTime.itemTime(item), clock);
            return timed + (silent
                ? `\n【未发送消息的行为记录】${characterName}此轮未发微信；${window.RPHubWeChatProtocol.describeSilence(item.replySilence)}。这是内部状态，不是微信正文。` : '');
        };
        __s.formatRecapWechatLine = formatRecapWechatLine;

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
                    ).replace(/\s+/g, ' ').trim();
                    const text = message.role === 'user'
                        ? (__s.appendMessageImageDescriptions?.(message, cleaned) ?? cleaned)
                        : cleaned;
                    if (text) {
                        const source = message.role === 'user'
                            ? `【RP玩家原输入｜${__s.user.name || '用户'}】`
                            : `【RP AI叙述｜${__s.currentCharacter.value?.name || '角色'}】`;
                        entries.push({ index, turn: turnInfo.turn, text: `${source}${text}` });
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
        const buildRecapMaterial = (coversThroughTurn, coversWechatCount, { fromTurn = 0, fromWechat = 0 } = {}) => {
            const rpEntries = collectRecapRpEntries(coversThroughTurn, fromTurn);
            const byIndex = new Map(rpEntries.map(entry => [entry.index, entry]));
            const lines = [];
            const emittedIndexes = new Set();
            const emittedTurns = new Set();
            const emitRp = (index) => {
                const entry = byIndex.get(index);
                if (!entry || emittedIndexes.has(index)) return;
                emittedIndexes.add(index);
                const prefix = emittedTurns.has(entry.turn) ? '' : `【第 ${entry.turn} 轮】`;
                emittedTurns.add(entry.turn);
                lines.push(`${prefix}${entry.text}`);
            };

            const characterName = String(__s.currentCharacter.value?.wechatPeerName || '').trim()
                || __s.currentCharacter.value?.name || '角色';
            let wxSeen = 0;
            const clock = { time: null };
            for (const item of (__s.wechatTimeline?.value || [])) {
                if (item.channel === 'rp') { emitRp(item.rpIndex); clock.time = null; continue; }
                if (item.channel !== 'wechat' || item.role === 'system') continue;
                if (wxSeen >= coversWechatCount) continue;
                wxSeen += 1;
                if (wxSeen <= fromWechat) continue;
                lines.push(formatRecapWechatLine(item, characterName, clock));
            }
            // 时间线里没有镜像的 RP 正文（微信未启用 / 镜像缺失）按原文顺序补在末尾
            rpEntries.forEach((entry) => emitRp(entry.index));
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
         * 注入用：前情提要「背景消息」序列。无提要时返回空数组。
         * 摘要、最近 RP 原文、最近微信原文各自成**独立的 user 消息**——原来揉成一条 content 会糊在一起，
         * 模型分不清哪段是摘要、哪段是 RP、哪段是微信（用户也会以为「没带微信」）。每条都带
         * `_preventContextMerge`，避免被相邻同 role 消息合并回去。
         */
        const buildStoryRecapMessages = () => {
            const text = String(storyRecap.value?.text || '').trim();
            if (!text) return [];
            const messages = [{
                role: 'user',
                content: `【前情提要｜程序整理的历史摘要，非玩家本轮发言；人物是否知情按实际来源区分】\n${text}`,
                _contextOrigin: 'story_archive',
                _storyArchiveKind: 'summary',
                _sourceIndexes: [],
                _preventContextMerge: true
            }];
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

        /** 手动重读全部原文，自动只合并上次提要和此后新增的内容。 */
        const runStoryRecap = async ({ automatic = false, signal } = {}) => {
            if (isRecapGenerating.value || signal?.aborted || __s.isConversationClearing?.value) return;
            const scope = recapScopeId();
            const epoch = recapWorkEpoch;
            const revision = __s.conversationRevision;
            const isCurrent = () => scope === recapScopeId() && epoch === recapWorkEpoch
                && revision === __s.conversationRevision && !__s.isConversationClearing?.value;
            const controller = new AbortController();
            const abort = () => controller.abort();
            signal?.addEventListener('abort', abort, { once: true });
            recapController = controller;
            isRecapGenerating.value = true;
            try {
                await ensureStoryRecapLoaded();
                await ensureRecapKeepSettingsLoaded();
                // 微信时间线只在打开微信面板时载入；在记忆页直接点压缩时它可能还是空的，
                // 那样素材里就没有微信对话（用户看到的「压缩没带微信记忆」）。先确保载入。
                if (__s.ensureWechatTimelineLoaded) await __s.ensureWechatTimelineLoaded();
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
                const coverage = computeRecapCoverage();
                const previous = storyRecap.value;
                if (automatic) {
                    const canCompact = coverage.turns - recapKeepSettings.rpTurns
                        > Math.max(0, (previous?.coversThroughTurn || 0) - (previous?.keepRPTurns || 0))
                        || coverage.wechatTotal - recapKeepSettings.wechatCount
                        > Math.max(0, (previous?.coversWechatCount || 0) - (previous?.keepWechatCount || 0));
                    if (!coverage.hasNewContent || !canCompact) return;
                }
                if (coverage.coversThroughTurn <= 0 && coverage.coversWechatCount <= 0) {
                    __s.showToast('没有可压缩的内容（先多聊几轮）', 'info');
                    return;
                }
                const material = buildRecapMaterial(coverage.coversThroughTurn, coverage.coversWechatCount, automatic ? {
                    fromTurn: previous?.coversThroughTurn || 0,
                    fromWechat: previous?.coversWechatCount || 0
                } : {});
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
                const prevText = automatic ? String(previous?.text || '').trim() : '';
                if (prevText) requestMessages.push({ role: 'user', content: `【已有前情提要】\n${prevText}` });
                requestMessages.push({ role: 'user', content: material.join('\n') });
                requestMessages.push({ role: 'user', content: automatic && prevText
                    ? '把已有提要和新增记录合并成一份完整的前情提要。保留旧提要中仍然成立的事实，并按新增记录明确更正变化。'
                    : '把以上内容压缩成一份完整的前情提要正文。' });
                const text = await __s.requestClassicMemoryCompletion(requestMessages, controller.signal,
                    automatic ? 'RP 自动上下文压缩' : 'RP/微信前情提要');
                if (!isCurrent() || controller.signal.aborted) return;
                const next = normalizeRecap({
                    text,
                    coversThroughTurn: coverage.coversThroughTurn,
                    coversWechatCount: coverage.coversWechatCount,
                    keepRPTurns: recapKeepSettings.rpTurns,
                    keepWechatCount: recapKeepSettings.wechatCount,
                    createdAt: Date.now()
                });
                if (!await saveStoryRecapNow(next, scope) || !isCurrent() || controller.signal.aborted) return;
                storyRecap.value = next;
                const keepNote = next.keepRPTurns || next.keepWechatCount
                    ? `，保留最近 ${next.keepRPTurns} 轮 RP + ${next.keepWechatCount} 条微信原文`
                    : '';
                __s.showToast(`已压缩 ${coverage.coversThroughTurn} 轮 RP + ${coverage.coversWechatCount} 条微信为前情提要${keepNote}`, 'success');
            } catch (error) {
                if (!isCurrent() || controller.signal.aborted) return;
                console.error('生成前情提要失败:', error);
                __s.showToast(`压缩失败：${error.message}`, 'error');
            } finally {
                signal?.removeEventListener('abort', abort);
                if (recapController === controller) {
                    recapController = null;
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
                || !String(__s.memorySettings.classicModel || '').trim()) return;
            const size = inputTokens ?? (messages.reduce((total, message) => {
                const { content, ...metadata } = message;
                const text = Array.isArray(content) ? content.map(part => part.type === 'text' ? part.text : '').join('') : content;
                return total + 4 + estimateTokens(text) + estimateTokens(JSON.stringify(metadata));
            }, 0) + estimateTokens(JSON.stringify(tools || [])));
            if (size > limit) return runStoryRecap({ automatic: true, signal });
        };

        const clearStoryRecap = () => {
            __s.confirmAction('确定要删除前情提要吗？被它覆盖的旧剧情会重新以原文进入上下文。', async () => {
                await clearStoryRecapSilently();
                __s.showToast('前情提要已删除', 'success');
            });
        };
        __s.clearStoryRecap = clearStoryRecap;

        /** 静默清除（供「清空聊天记录」联动，不再弹确认框）。 */
        const clearStoryRecapSilently = async () => {
            __s.replaceStoryRecap(null);
            await saveStoryRecapNow(null);
        };
        __s.clearStoryRecapSilently = clearStoryRecapSilently;

        // 切角色/分支时重载
        const recapLoadingKey = computed(() => `${__s.currentCharacter.value?.uuid || ''}::${recapScopeId()}`);
        watch(recapLoadingKey, () => { ensureStoryRecapLoaded(true).catch(() => {}); });
        ensureStoryRecapLoaded().catch(() => {});
        // 保留条数设置跨分支共享，无论有无作用域都先载入，面板才不会一直显示默认值
        ensureRecapKeepSettingsLoaded().catch(() => {});
    };
})();
