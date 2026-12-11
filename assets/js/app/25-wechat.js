/**
 * RP-Hub 应用模块 25 · 微信聊天子系统
 *
 * 目标：角色扮演（RP）↔ 拟真微信 双场景互通，共享角色记忆，按统一时间线无缝衔接。
 *
 * 核心设计（见 docs/ARCHITECTURE.md §7）：
 * - 统一时间线：每条消息写 { id, ts, channel: 'rp' | 'wechat', role, type, content }，
 *   存在角色作用域键 'wechat_timeline'（粒度跟随剧情分支，与 chat 一致）。
 * - 进微信：system prompt = 角色卡人设 + 世界书/预设 + RP 长期记忆；
 *   模型消息严格按时间线顺序还原——微信消息原样发，途中每段连续 RP 合并成一条
 *   「剧情背景」块插在原位，于是「RP → 微信 → RP → 微信」的时间顺序不会丢。
 * - 回 RP：把"最后一次 RP 之后"的微信段改写成第三人称剧情片段，附到最新用户消息末尾。
 * - 微信侧生成复用 requestTrackedChatCompletion（RP 当前模型）+ 微信 agent 的 JSON 分段协议
 *   与打字节奏；世界书与预设都按用户勾选的条目注入，RP 长期记忆一并带上，
 *   但不走 RP 的关键词扫描/正则/记忆抽取管线，避免互相污染。
 */
(function () {
    window.RPHubAppSections = window.RPHubAppSections || {};
    window.RPHubAppSections.wechat = function (__s) {
        const wxProtocol = window.RPHubWeChatProtocol;
        const wxTime = window.RPHubWeChatTime;

        // ---- 打字速度档位（停顿 = 基线 + 字数×每字耗时 + 抖动，偶尔走神多停）----
        const WECHAT_SPEEDS = {
            fast: { read: [260, 520], base: 260, perChar: 40, cap: 1600 },
            normal: { read: [600, 1300], base: 520, perChar: 85, cap: 2600 },
            slow: { read: [1100, 2200], base: 900, perChar: 140, cap: 4200 }
        };
        const WECHAT_HISTORY_LIMIT = 30;
        // RP 段回放预算：一段 roleplay 最多回放进微信上下文多少条消息。
        // 段数不单独限——最终统一按 WECHAT_HISTORY_LIMIT 裁消息条数。
        // 每条消息不截断（保留完整原文；截断会把用户名、台词切一半）。
        const WECHAT_RP_SEGMENT_MESSAGES = 16;
        const WECHAT_MEMORY_LIMIT = 10;
        const WECHAT_TIMELINE_KEY = 'wechat_timeline';
        const WECHAT_TIME_TAGS_KEY = 'wechat_time_tags';
        const DEFAULT_WECHAT_TIME_TAGS = [
            { id: 'time-5', minutes: 5, label: '5 分钟后' },
            { id: 'time-30', minutes: 30, label: '30 分钟后' },
            { id: 'time-60', minutes: 60, label: '1 小时后' },
            { id: 'time-1440', minutes: 1440, label: '1 天后' }
        ];
        // 表情包库是全局的（用户自己的收藏，所有角色共用），非角色作用域。
        const WECHAT_STICKERS_KEY = 'wechat_stickers';
        // 目录注入上限：库再大也只把前 N 条塞进 system prompt，剩下的只影响手动发送。
        const WECHAT_STICKER_CATALOG_LIMIT = 50;
        const WECHAT_STICKER_DESC_LIMIT = 15;
        // 开源表情包商店（getActivity/EmojiPackage，Apache-2.0）——静态清单见 emoji-catalog.js
        const WECHAT_STICKER_ACTIVE_CAT = '__all__';
        const WECHAT_STICKER_NAME_LIMIT = 24;

        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const rand = (a, b) => a + Math.random() * (b - a);
        /** 微信侧的「按名字勾选」字段（世界书条目名 / 预设名）统一去空去重。 */
        const normalizeTrimmedList = (value) => [...new Set(
            (Array.isArray(value) ? value : []).map(item => String(item || '').trim()).filter(Boolean)
        )];

        // ---- 状态 ----
        const showWechatPanel = ref(false);
        __s.showWechatPanel = showWechatPanel;
        const showWechatSettings = ref(false);
        __s.showWechatSettings = showWechatSettings;
        const wechatTimeline = ref([]);
        __s.wechatTimeline = wechatTimeline;
        const wechatDisplayLimit = ref(80);
        __s.wechatDisplayLimit = wechatDisplayLimit;
        const wechatInput = ref('');
        __s.wechatInput = wechatInput;
        const wechatSendAt = ref('');
        __s.wechatSendAt = wechatSendAt;
        const showWechatTimePicker = ref(false);
        __s.showWechatTimePicker = showWechatTimePicker;
        const wechatTimeDraft = ref('');
        __s.wechatTimeDraft = wechatTimeDraft;
        const wechatTimeError = ref('');
        __s.wechatTimeError = wechatTimeError;
        const wechatTimeTags = ref(DEFAULT_WECHAT_TIME_TAGS.map(tag => ({ ...tag })));
        __s.wechatTimeTags = wechatTimeTags;
        const wechatTimeTagsLoaded = ref(false);
        __s.wechatTimeTagsLoaded = wechatTimeTagsLoaded;
        const wechatTimeTagsSaving = ref(false);
        __s.wechatTimeTagsSaving = wechatTimeTagsSaving;
        const wechatTimeTagsManaging = ref(false);
        __s.wechatTimeTagsManaging = wechatTimeTagsManaging;
        const wechatTimeTagEditing = ref(false);
        __s.wechatTimeTagEditing = wechatTimeTagEditing;
        const wechatTimeTagDraft = reactive({ id: '', minutes: '', label: '' });
        __s.wechatTimeTagDraft = wechatTimeTagDraft;
        const wechatTimeTagError = ref('');
        __s.wechatTimeTagError = wechatTimeTagError;
        const validTagMinutes = value => Number.isSafeInteger(value) && value > 0 && Number.isSafeInteger(value * 60000);
        let timeTagsLoadPromise = null;
        const loadWechatTimeTags = () => {
            if (wechatTimeTagsLoaded.value) return Promise.resolve(true);
            if (timeTagsLoadPromise) return timeTagsLoadPromise;
            timeTagsLoadPromise = (async () => {
                try {
                    if (!getMainDb()) await initDB();
                    const saved = await getStoredValue(WECHAT_TIME_TAGS_KEY);
                    if (Array.isArray(saved)) {
                        const ids = new Set();
                        wechatTimeTags.value = saved.filter(tag => tag && validTagMinutes(tag.minutes)).map(tag => {
                            let id = String(tag.id || '').trim() || generateUUID();
                            if (ids.has(id)) id = generateUUID();
                            ids.add(id);
                            return { id, minutes: tag.minutes, label: String(tag.label || '').trim().slice(0, 24) || `${tag.minutes} 分钟后` };
                        });
                    }
                    wechatTimeTagsLoaded.value = true;
                    return true;
                } catch (error) {
                    __s.showToast('快捷时间标签读取失败，请重新打开时间选择重试', 'warning');
                    return false;
                } finally { timeTagsLoadPromise = null; }
            })();
            return timeTagsLoadPromise;
        };
        __s.loadWechatTimeTags = loadWechatTimeTags;
        const cancelWechatTimeTagEdit = () => {
            wechatTimeTagEditing.value = false;
            Object.assign(wechatTimeTagDraft, { id: '', minutes: '', label: '' });
            wechatTimeTagError.value = '';
        };
        __s.cancelWechatTimeTagEdit = cancelWechatTimeTagEdit;
        const editWechatTimeTag = tag => {
            if (wechatTimeTagsSaving.value || !wechatTimeTagsLoaded.value) return;
            wechatTimeTagsManaging.value = true;
            Object.assign(wechatTimeTagDraft, { id: tag?.id || '', minutes: tag?.minutes ?? '', label: tag?.label || '' });
            wechatTimeTagError.value = '';
            wechatTimeTagEditing.value = true;
            nextTick(() => document.getElementById('wechat-time-tag-minutes')?.focus());
        };
        __s.editWechatTimeTag = editWechatTimeTag;
        const toggleWechatTimeTagManager = () => {
            if (wechatTimeTagsSaving.value) return;
            wechatTimeTagsManaging.value = !wechatTimeTagsManaging.value;
            cancelWechatTimeTagEdit();
        };
        __s.toggleWechatTimeTagManager = toggleWechatTimeTagManager;
        const saveWechatTimeTags = async tags => {
            if (wechatTimeTagsSaving.value || !wechatTimeTagsLoaded.value) return false;
            wechatTimeTagsSaving.value = true;
            wechatTimeTagError.value = '';
            try {
                await setStoredValue(WECHAT_TIME_TAGS_KEY, cloneForStorage(tags), { clone: false });
                wechatTimeTags.value = tags;
                return true;
            } catch (error) {
                wechatTimeTagError.value = '标签保存失败，请重试';
                return false;
            } finally { wechatTimeTagsSaving.value = false; }
        };
        const saveWechatTimeTag = async () => {
            if (wechatTimeTagsSaving.value) return;
            const minutes = Number(wechatTimeTagDraft.minutes);
            if (!validTagMinutes(minutes)) { wechatTimeTagError.value = '请填写大于 0 的整数分钟数'; return; }
            const tag = { id: wechatTimeTagDraft.id || generateUUID(), minutes,
                label: String(wechatTimeTagDraft.label || '').trim().slice(0, 24) || `${minutes} 分钟后` };
            const tags = wechatTimeTags.value.map(item => item.id === tag.id ? tag : { ...item });
            if (!tags.some(item => item.id === tag.id)) tags.push(tag);
            if (await saveWechatTimeTags(tags)) cancelWechatTimeTagEdit();
        };
        __s.saveWechatTimeTag = saveWechatTimeTag;
        const deleteWechatTimeTag = async tag => {
            if (!tag || wechatTimeTagsSaving.value) return;
            if (await saveWechatTimeTags(wechatTimeTags.value.filter(item => item.id !== tag.id))) {
                if (wechatTimeTagDraft.id === tag.id) cancelWechatTimeTagEdit();
            }
        };
        __s.deleteWechatTimeTag = deleteWechatTimeTag;
        // 尚未设定剧情时间时使用固定起点，后续完全依赖分支时间线。
        const initialWechatTime = wxTime.parse('2025-03-11 18:30:00');
        __s.resolveBranchStoryClock = timeline => wxTime.anchor(timeline, initialWechatTime);
        const wechatClock = computed(() => wxTime.anchor(wechatTimeline.value.length ? wechatTimeline.value
            : (__s.chatHistory.value || []).map(m => ({ ...m, channel: 'rp' })), initialWechatTime));
        __s.wechatClock = wechatClock;
        const wechatClockLabel = computed(() => wxTime.format(wechatClock.value.time, true));
        __s.wechatClockLabel = wechatClockLabel;
        // 课表以分钟为单位，提示里的时钟附上星期。
        const wechatClockStamp = computed(() => {
            const time = wechatClock.value.time;
            const weekday = wxTime.weekday(time);
            const label = wxTime.format(time);
            return weekday ? `${label}（${weekday}）` : label;
        });
        __s.wechatClockStamp = wechatClockStamp;
        __s.buildRpStoryClockPrompt = () => (__s.currentCharacter.value?.characterMemory
            || (__s.currentCharacter.value?.wechatEnabled && wechatClock.value.established))
            ? `【当前剧情钟】${wechatClockStamp.value}。RP与微信共用此时刻，按它和课表判断她此刻在做什么；微信发送时计入短暂的反应和打字时间，打开微信和请求耗时不推进剧情。若本轮确实推进时间，在正文首行写完整公历时标【YYYY年MM月DD日 星期几 HH时MM分】，日期、星期和时刻与实际发生的剧情一致；不要无故跳时或倒退。` : '';
        const wechatSendTimeLabel = computed(() => wechatSendAt.value
            ? `${wxTime.format(wxTime.parse(wechatSendAt.value), true)} 发送` : '自动计时');
        __s.wechatSendTimeLabel = wechatSendTimeLabel;
        const resetWechatSendTime = () => { wechatSendAt.value = ''; wechatTimeError.value = ''; showWechatTimePicker.value = false; };
        __s.resetWechatSendTime = resetWechatSendTime;
        const validateWechatSendTime = () => {
            if (!wechatSendAt.value) return true;
            const time = wxTime.parse(wechatSendAt.value);
            if (time === null || (wechatClock.value.established && time < wechatClock.value.time)) {
                __s.showToast('发送时间不能早于当前剧情时间，请重新选择', 'warning');
                return false;
            }
            return true;
        };
        __s.validateWechatSendTime = validateWechatSendTime;
        const openWechatTimePicker = () => {
            if (isWechatGenerating.value) return;
            wechatTimeDraft.value = wechatSendAt.value || wxTime.format(wechatClock.value.time, true).replace(' ', 'T');
            wechatTimeError.value = '';
            wechatTimeTagsManaging.value = false;
            cancelWechatTimeTagEdit();
            showWechatTimePicker.value = true;
            loadWechatTimeTags();
            nextTick(() => document.getElementById('wechat-send-time')?.focus());
        };
        __s.openWechatTimePicker = openWechatTimePicker;
        const applyWechatSendTime = () => {
            if (isWechatGenerating.value) return;
            const time = wxTime.parse(wechatTimeDraft.value);
            if (time === null) { wechatTimeError.value = '请选择完整、有效的日期和时间'; return; }
            if (wechatClock.value.established && time < wechatClock.value.time) {
                wechatTimeError.value = '不能早于当前剧情时间'; return;
            }
            wechatSendAt.value = wxTime.format(time, true).replace(' ', 'T');
            showWechatTimePicker.value = false;
            wechatTimeError.value = '';
        };
        __s.applyWechatSendTime = applyWechatSendTime;
        const advanceWechatSendTime = minutes => {
            if (isWechatGenerating.value) return;
            if (!validTagMinutes(minutes)) { wechatTimeError.value = '请填写大于 0 的整数分钟数'; return; }
            wechatTimeDraft.value = wxTime.format(wechatClock.value.time + minutes * 60000, true).replace(' ', 'T');
            applyWechatSendTime();
        };
        __s.advanceWechatSendTime = advanceWechatSendTime;
        const wechatSpeakerAt = time => {
            const last = wechatTimeline.value.findLast(item => item.channel === 'wechat' && ['user', 'assistant'].includes(item.role));
            return wxTime.itemTime(last) === time ? last?.role : undefined;
        };
        const resolveWechatReplyTimes = messages => {
            let previous = wechatClock.value.time;
            let previousRole = wechatSpeakerAt(previous);
            return messages.map(message => {
                previous = wxTime.resolve(message, previous, previousRole);
                previousRole = 'assistant';
                return { ...message, storyAt: previous };
            });
        };
        __s.resolveWechatReplyTimes = resolveWechatReplyTimes;
        const wechatPendingImage = ref(null);
        __s.wechatPendingImage = wechatPendingImage;
        const showWechatStickers = ref(false);
        __s.showWechatStickers = showWechatStickers;
        const showStickerManager = ref(false);
        __s.showStickerManager = showStickerManager;
        const showStickerStore = ref(false);
        __s.showStickerStore = showStickerStore;
        // 连发模式：发送/表情包只落成气泡、不立刻请求回复，攒够了自己点「让对方回复」
        const wechatBurstMode = ref(false);
        __s.wechatBurstMode = wechatBurstMode;
        const wechatStickers = ref([]);
        __s.wechatStickers = wechatStickers;
        const stickerDraft = reactive({ id: '', name: '', description: '', image: '' });
        __s.stickerDraft = stickerDraft;
        const stickerStoreActiveCat = ref(WECHAT_STICKER_ACTIVE_CAT);
        __s.stickerStoreActiveCat = stickerStoreActiveCat;
        const stickerStorePicked = ref([]);
        __s.stickerStorePicked = stickerStorePicked;
        const stickerStoreImporting = ref(false);
        __s.stickerStoreImporting = stickerStoreImporting;
        const isWechatGenerating = ref(false);
        __s.isWechatGenerating = isWechatGenerating;
        const wechatTyping = ref(false);
        __s.wechatTyping = wechatTyping;
        const wechatStatusText = ref('');
        __s.wechatStatusText = wechatStatusText;
        // Transient system activity, separate from character typing and the timeline.
        const wechatActivity = ref(null);
        __s.wechatActivity = wechatActivity;
        let activityTimer = null, activityReporter = null;
        const clearWechatActivity = () => {
            if (activityTimer !== null) clearInterval(activityTimer);
            activityTimer = null;
            activityReporter = null;
            wechatActivity.value = null;
        };
        const startWechatActivity = signal => {
            clearWechatActivity();
            const targetScope = wechatScopeId(), epoch = __s.wechatMediaEpoch, startedAt = Date.now();
            const report = (update = {}) => {
                if (activityReporter !== report || signal.aborted || wechatScopeId() !== targetScope || epoch !== __s.wechatMediaEpoch) return;
                const { modelRequest, toolCall, ...fields } = update;
                const previous = wechatActivity.value || { modelRequests: 0, toolCalls: 0 };
                const scroll = document.getElementById('wechat-chat-scroll');
                const keepBottom = Object.keys(fields).length && scroll && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 48;
                wechatActivity.value = { ...previous, ...fields,
                    modelRequests: previous.modelRequests + (modelRequest ? 1 : 0),
                    toolCalls: previous.toolCalls + (toolCall ? 1 : 0),
                    seconds: Math.floor((Date.now() - startedAt) / 1000) };
                if (keepBottom) nextTick(() => {
                    if (activityReporter === report && !signal.aborted) scrollWechatToBottom();
                });
            };
            activityReporter = report;
            report({ title: '正在准备回复', detail: '系统处理中，可随时停止', completed: null, total: null });
            activityTimer = setInterval(() => report(), 1000);
            return report;
        };
        // 单条消息的编辑/删除（对齐 RP 消息的编辑体验）：editingId 是正在编辑的消息 id，
        // menu 是气泡「···」弹出的操作菜单（固定定位，避免被滚动容器裁掉）。
        const wechatEditingId = ref('');
        __s.wechatEditingId = wechatEditingId;
        const wechatEditDraft = ref('');
        __s.wechatEditDraft = wechatEditDraft;
        const wechatMenu = reactive({ open: false, id: '', left: 0, top: 0 });
        __s.wechatMenu = wechatMenu;
        const wechatSettingsDraft = reactive({
            peerName: '',
            relation: '',
            scene: '',
            persona: '',
            imageIdentityPrompt: '', imageIdentityDescription: '', imageIdentityNegative: '', imageIdentityEnabled: true,
            imageReferences: [],
            speed: 'normal',
            worldInfoComments: [],
            presetNames: [],
            stickerRate: wxProtocol.DEFAULT_STICKER_TIER
        });
        __s.wechatSettingsDraft = wechatSettingsDraft;
        __s.wechatAbortController = null;
        __s.wechatStatusTimer = null;
        // 本轮 RP 里由主动工具（tool_wechat）攒下、还没发出去的微信消息。
        __s.pendingActiveWechatMessages = [];

        const wechatPeerName = computed(() => {
            const char = __s.currentCharacter.value;
            if (!char) return '微信';
            return String(char.wechatPeerName || '').trim() || char.name || '微信';
        });
        __s.wechatPeerName = wechatPeerName;
        const wechatAvatar = computed(() => __s.currentCharacter.value?.avatar || '');
        __s.wechatAvatar = wechatAvatar;
        // 用户头像：25 号模块在 app.js 之前求值，__s.user 那时还没赋值，
        // 所以必须惰性 computed（直接写 __s.user?.avatar 会在初始化时炸）。
        const wechatUserAvatar = computed(() => __s.user?.avatar || '');
        __s.wechatUserAvatar = wechatUserAvatar;

        // ---- 主动发微信：开关错配时的可见提示 ----
        //
        // 工具说明只有在「工具开启 + 当前角色开启微信」同时成立时才进 RP 请求；任一边没开，
        // 该工具都会被静默过滤掉，用户只会看到「功能没反应」。这里把两种错配在聊天页显式说出来。
        const wechatActiveToolNoticeDismissed = ref(false);
        __s.wechatActiveToolNoticeDismissed = wechatActiveToolNoticeDismissed;
        const dismissWechatActiveToolNotice = () => { wechatActiveToolNoticeDismissed.value = true; };
        __s.dismissWechatActiveToolNotice = dismissWechatActiveToolNotice;

        const wechatActiveToolNotice = computed(() => {
            if (wechatActiveToolNoticeDismissed.value) return null;
            const char = __s.currentCharacter.value;
            if (!char) return null;
            // 直接读 activeTools，不走 normalizeActiveTools()——后者会回写 activeTools.value，
            // 在 computed 里产生副作用。
            const tool = __s.activeTools.value.find(item => __s.isWechatActiveTool(item));
            if (!tool) return null;
            const toolOn = tool.enabled !== false;
            if (toolOn && !char.wechatEnabled) {
                return { kind: 'char-off', actionLabel: '去开启', text: '「主动发微信」已打开，但当前角色未开启微信，该工具不会触发。' };
            }
            if (!toolOn && char.wechatEnabled) {
                return { kind: 'tool-off', actionLabel: '去打开', text: '想让角色主动在微信里找你？到「工具」里打开「主动发微信」。' };
            }
            return null;
        });
        __s.wechatActiveToolNotice = wechatActiveToolNotice;

        const goFixWechatActiveTool = () => {
            const notice = wechatActiveToolNotice.value;
            if (!notice) return;
            if (notice.kind === 'char-off') __s.editCharacter(__s.currentCharacterIndex.value);
            else __s.currentView.value = 'tools';
        };
        __s.goFixWechatActiveTool = goFixWechatActiveTool;

        /** 表情包条目归一化：补齐字段、裁剪描述长度。 */
        const normalizeSticker = (raw) => {
            const item = raw && typeof raw === 'object' ? raw : {};
            return {
                id: String(item.id || '').trim() || generateUUID(),
                name: String(item.name || '').trim(),
                description: String(item.description || '').trim().slice(0, WECHAT_STICKER_DESC_LIMIT),
                image: String(item.image || ''),
                createdAt: Number.isFinite(item.createdAt) ? item.createdAt : Date.now()
            };
        };
        __s.normalizeSticker = normalizeSticker;

        /** name → image，渲染时按名字贴图。同名时后写入的覆盖前者（保存时已去重）。 */
        const stickerImageMap = computed(() => {
            const map = new Map();
            for (const sticker of wechatStickers.value) {
                if (sticker?.name && sticker?.image) map.set(sticker.name, sticker.image);
            }
            return map;
        });
        __s.stickerImageMap = stickerImageMap;

        /** 命中库则返回图片 dataURL，否则返回 null（调用方回退当文本渲染）。 */
        const stickerImageOf = (content) => stickerImageMap.value.get(String(content || '').trim()) || null;
        __s.stickerImageOf = stickerImageOf;

        const wechatScopeId = () => __s.getCurrentStoryBranchScopeId();
        const wechatSpeedKey = () => {
            const speed = __s.currentCharacter.value?.wechatSpeed;
            return WECHAT_SPEEDS[speed] ? speed : 'normal';
        };
        const wechatSpeedConfig = () => WECHAT_SPEEDS[wechatSpeedKey()] || WECHAT_SPEEDS.normal;

        // ---- 持久化（角色作用域 / 剧情分支）----
        const saveWechatTimelineNow = async (scopeId = wechatScopeId(), timeline = wechatTimeline.value) => {
            if (__s.isConversationClearing?.value) return false;
            const revision = __s.conversationRevision;
            if (!scopeId) return false;
            if (!getMainDb()) await initDB();
            if (revision !== __s.conversationRevision) return false;
            await setScopedStoredValue(WECHAT_TIMELINE_KEY, scopeId, cloneForStorage(timeline), { clone: false });
            return true;
        };
        __s.saveWechatTimelineNow = saveWechatTimelineNow;

        const loadWechatTimeline = async (scopeId = wechatScopeId(), strict = false) => {
            if (!scopeId) return [];
            try {
                const saved = await getScopedStoredValue(WECHAT_TIMELINE_KEY, scopeId);
                return Array.isArray(saved) ? saved.filter(item => item && typeof item === 'object') : [];
            } catch (error) {
                if (strict) throw error;
                console.error('读取微信时间线失败:', error);
                return [];
            }
        };
        __s.loadWechatTimeline = loadWechatTimeline;

        let wechatSaveTimer = null;
        const scheduleWechatSave = () => {
            if (__s.isConversationClearing?.value) return;
            clearTimeout(wechatSaveTimer);
            const scopeId = wechatScopeId();
            const timeline = wechatTimeline.value;
            wechatSaveTimer = setTimeout(() => {
                wechatSaveTimer = null;
                saveWechatTimelineNow(scopeId, timeline).catch((error) => console.error('保存微信时间线失败:', error));
            }, 300);
        };
        __s.scheduleWechatSave = scheduleWechatSave;
        __s.flushPendingWechatSave = async () => {
            clearTimeout(wechatSaveTimer);
            wechatSaveTimer = null;
            const scope = wechatScopeId();
            if (scope && __s.getLoadedWechatScopeId?.() === scope) await saveWechatTimelineNow(scope, wechatTimeline.value);
        };

        // ---- 表情包库持久化（全局，不随角色/分支）----
        __s.cancelPendingWechatSave = () => { clearTimeout(wechatSaveTimer); wechatSaveTimer = null; };
        const loadWechatStickers = async () => {
            try {
                const saved = await getStoredValue(WECHAT_STICKERS_KEY);
                wechatStickers.value = Array.isArray(saved) ? saved.map(normalizeSticker) : [];
            } catch (error) {
                console.error('读取表情包库失败:', error);
                wechatStickers.value = [];
            }
        };
        __s.loadWechatStickers = loadWechatStickers;

        const saveWechatStickers = async () => {
            try {
                if (!getMainDb()) await initDB();
                await setStoredValue(WECHAT_STICKERS_KEY, cloneForStorage(wechatStickers.value), { clone: false });
            } catch (error) {
                console.error('保存表情包库失败:', error);
                __s.showToast('表情包保存失败，请稍后重试', 'error');
            }
        };
        __s.saveWechatStickers = saveWechatStickers;

        // ---- 时间线写入 ----
        const pushWechatItem = (item) => {
            let storyAt = item.storyAt;
            if (item.channel === 'wechat' && ['user', 'assistant'].includes(item.role) && !wxTime.valid(storyAt)) {
                const current = wechatClock.value.time;
                if (item.role === 'user' && wechatSendAt.value) {
                    if (!validateWechatSendTime()) return null;
                    storyAt = wxTime.parse(wechatSendAt.value);
                    resetWechatSendTime();
                } else storyAt = wxTime.resolve(item, current, wechatSpeakerAt(current));
            }
            const record = {
                id: generateUUID(),
                ts: Date.now(),
                ...item,
                ...(wxTime.valid(storyAt) ? { storyAt } : {})
            };
            wechatTimeline.value.push(record);
            return record;
        };
        __s.pushWechatItem = pushWechatItem;

        let recordedRpCount = 0;
        const loadedWechatScopeId = ref(null);
        __s.getLoadedWechatScopeId = () => loadedWechatScopeId.value;
        const resetRpRecordCursor = () => {
            recordedRpCount = 0;
            wechatTimeline.value.forEach((item) => {
                if (item.channel === 'rp' && Number.isFinite(item.rpIndex)) {
                    recordedRpCount = Math.max(recordedRpCount, item.rpIndex + 1);
                }
            });
        };
        __s.resetRpRecordCursor = resetRpRecordCursor;

        /** 确保内存里的时间线对应当前角色/分支；切换后首次调用会从 DB 重新载入。 */
        const ensureWechatTimelineLoaded = async (force = false, strict = false) => {
            const scope = wechatScopeId();
            if (!force && loadedWechatScopeId.value === scope) return;
            const revision = __s.conversationRevision;
            const timeline = await loadWechatTimeline(scope, strict);
            if (scope !== wechatScopeId() || revision !== __s.conversationRevision) return;
            wechatTimeline.value = timeline;
            loadedWechatScopeId.value = scope;
            resetRpRecordCursor();
        };
        __s.ensureWechatTimelineLoaded = ensureWechatTimelineLoaded;
        __s.replaceWechatTimeline = (timeline, scope = wechatScopeId()) => {
            __s.cancelPendingWechatSave();
            endWechatSelection();
            wechatTimeline.value = timeline;
            loadedWechatScopeId.value = scope;
            resetRpRecordCursor();
        };
        const rpTimelineText = message => {
            const content = String(message.content || '').trim();
            return message.role === 'user' ? (__s.appendMessageImageDescriptions?.(message, content) ?? content) : content;
        };

        const createRpMirrorIndexLookup = () => {
            const history = __s.chatHistory.value;
            const indexes = new Map(history.flatMap((message, index) => message?.id ? [[message.id, index]] : []));
            return item => {
                if (item.rpMsgId) return indexes.get(item.rpMsgId);
                const index = item.rpIndex;
                const message = history[index];
                if (!Number.isInteger(index) || !message || (item.role && item.role !== message.role)) return;
                if (typeof item.content !== 'string' || item.content === message.content || item.content === rpTimelineText(message)) return index;
            };
        };
        __s.createRpMirrorIndexLookup = createRpMirrorIndexLookup;

        __s.getWechatRpMergeBoundaries = () => {
            const boundaries = new Set();
            const resolveIndex = createRpMirrorIndexLookup();
            let anchor = -1;
            for (const item of wechatTimeline.value) {
                if (item.channel === 'rp') anchor = Math.max(anchor, resolveIndex(item) ?? -1);
                else if (item.channel === 'wechat' && item.role !== 'system' && anchor >= 0) boundaries.add(anchor);
            }
            return boundaries;
        };

        /**
         * 把 RP 侧新产生的消息镜像进统一时间线（channel='rp'）。
         * 在 RP 生成结束时调用；只追加 rpIndex >= 上次记录位的新消息，保证时间顺序。
         * 历史回退/分支切换导致游标越界时自动重建，避免漏记。
         */
        const recordRpMessages = async (force = false, captionedIndexes, { throughMessageId } = {}) => {
            const char = __s.currentCharacter.value;
            if (!char || (!force && !char.wechatEnabled && !char.characterMemory)) return;
            const scope = wechatScopeId();
            const revision = __s.conversationRevision;
            await ensureWechatTimelineLoaded();
            if (scope !== wechatScopeId() || revision !== __s.conversationRevision) return;
            const history = __s.chatHistory.value;
            const end = throughMessageId ? history.findIndex(message => message?.id === throughMessageId) + 1 : history.length;
            if (throughMessageId && (!end || wechatTimeline.value.some(item => item.channel === 'rp' && item.rpMsgId === throughMessageId))) return;
            let captionChanged = false;
            if (captionedIndexes?.size) {
                for (const item of wechatTimeline.value) {
                    if (item.channel !== 'rp' || item.role !== 'user' || !captionedIndexes.has(item.rpIndex)) continue;
                    const message = history[item.rpIndex];
                    if (!message || message.role !== 'user' || (item.rpMsgId && item.rpMsgId !== message.id)) continue;
                    const content = rpTimelineText(message);
                    if (item.content === content) continue;
                    item.content = content;
                    captionChanged = true;
                }
            }
            if (recordedRpCount > history.length) resetRpRecordCursor();
            const first = throughMessageId ? Math.min(recordedRpCount, end - 1) : recordedRpCount;
            for (let index = first; index < end; index++) {
                const message = history[index];
                if (!message || !['user', 'assistant'].includes(message.role)) continue;
                const content = rpTimelineText(message);
                if (!content) continue;
                wechatTimeline.value.push({
                    id: generateUUID(),
                    ts: Date.now() + index,
                    channel: 'rp',
                    rpIndex: index,
                    rpMsgId: message.id || null,
                    role: message.role === 'user' ? 'user' : 'assistant',
                    type: 'text',
                    content
                });
            }
            if (first < end) {
                recordedRpCount = Math.max(recordedRpCount, end);
                scheduleWechatSave();
            } else if (captionChanged) scheduleWechatSave();
        };
        __s.recordRpMessages = recordRpMessages;

        /**
         * 把时间线里的 RP 镜像与当前 chatHistory 对齐，是进微信前的权威同步。
         *
         * recordRpMessages 只在游标之后追加，且靠「最大 rpIndex+1」重设游标；一旦重新生成
         * 让被删的消息换了新 id，游标会整段跳过它，那段剧情再也补不回微信块（用户看到的
         * 「从微信回 RP 后剧情块丢失」）。这里对活跃 RP 消息做一次完整同步：
         * - 编辑过的（id 命中）就地更新内容与角色；
         * - 新增的（重新生成的新 id）按它相对相邻镜像的顺序，插回原来的时间槽；
         * - 被删的（目录里找不到 id）连同镜像一并丢弃。
         * 微信消息是真人敲的、改动风险高，一律原样保留。
         */
        const reconcileRpTimeline = () => {
            const history = __s.chatHistory.value;
            const active = [];
            history.forEach((message, index) => {
                if (!message || !['user', 'assistant'].includes(message.role)) return;
                if (!message.id) message.id = generateUUID(); // 无 id 的就地补一个，免得对账时被当成已删
                active.push({ message, index });
            });
            if (!active.length) {
                const retained = wechatTimeline.value.filter(item => item.channel !== 'rp');
                const changed = retained.length !== wechatTimeline.value.length;
                if (changed) wechatTimeline.value = retained;
                return changed;
            }

            const original = wechatTimeline.value;
            const wechatItems = original.filter((item) => item.channel === 'wechat');
            // 每个现有镜像的「时间槽」= 它前面有几条微信消息
            const anchorOf = new Map();
            let seen = 0;
            for (const item of original) {
                if (item.channel === 'wechat') seen++;
                else if (item.channel === 'rp') anchorOf.set(item, seen);
            }
            const byId = new Map();
            const byIndex = new Map();
            for (const item of original) {
                if (item.channel !== 'rp') continue;
                if (item.rpMsgId) byId.set(item.rpMsgId, item);
                if (Number.isFinite(item.rpIndex)) byIndex.set(item.rpIndex, item);
            }

            // 每条活跃消息的槽位：先按 rpMsgId 命中；id 对不上（重新生成换了 id）就按
            // rpIndex 兜底认领原位置，认领后把 id 刷成新的。都没有则视为新增。
            let changed = false;
            const claimed = new Set();
            const resolved = active.map((entry) => {
                let existing = byId.get(entry.message.id) || null;
                if (!existing) {
                    const candidate = byIndex.get(entry.index);
                    if (candidate && !claimed.has(candidate)) existing = candidate;
                }
                if (existing) {
                    claimed.add(existing);
                    if (existing.rpMsgId !== entry.message.id) {
                        existing.rpMsgId = entry.message.id;
                        changed = true;
                    }
                }
                return { entry, existing, anchor: existing ? anchorOf.get(existing) : null };
            });
            let prevAnchor = null;
            for (const r of resolved) {
                if (r.existing) prevAnchor = r.anchor;
                else r.anchor = prevAnchor;
            }
            let nextAnchor = 0;
            for (let i = resolved.length - 1; i >= 0; i--) {
                if (resolved[i].anchor === null) resolved[i].anchor = nextAnchor;
                else nextAnchor = resolved[i].anchor;
            }

            const slots = new Map();
            for (const r of resolved) {
                const content = rpTimelineText(r.entry.message);
                const role = r.entry.message.role === 'user' ? 'user' : 'assistant';
                let item = r.existing;
                if (item) {
                    if (item.content !== content || item.role !== role || item.rpIndex !== r.entry.index) {
                        item.content = content;
                        item.role = role;
                        item.rpIndex = r.entry.index;
                        changed = true;
                    }
                } else {
                    item = {
                        id: generateUUID(),
                        ts: 0,
                        channel: 'rp',
                        rpIndex: r.entry.index,
                        rpMsgId: r.entry.message.id,
                        role,
                        type: 'text',
                        content,
                        _isNew: true
                    };
                    changed = true;
                }
                if (!slots.has(r.anchor)) slots.set(r.anchor, []);
                slots.get(r.anchor).push(item);
            }

            // 按槽交错回微信消息之间，还原「RP → 微信 → RP」的顺序
            const rebuilt = [];
            for (let k = 0; k <= wechatItems.length; k++) {
                for (const item of (slots.get(k) || [])) rebuilt.push(item);
                if (k < wechatItems.length) rebuilt.push(wechatItems[k]);
            }

            // 新插入的 RP 项 ts 取「紧接着前一条 +1」，避免比后面的微信消息还新——
            // 回 RP 的剧情摘要按 ts 找「最后一段 RP 之后」的微信消息，ts 错位会让摘要丢失。
            let prevTs = null;
            for (let i = 0; i < rebuilt.length; i++) {
                const item = rebuilt[i];
                if (item._isNew) {
                    if (prevTs !== null) item.ts = prevTs + 1;
                    else {
                        const next = rebuilt.slice(i + 1).find((x) => Number.isFinite(x.ts));
                        item.ts = next ? next.ts - 1 : Date.now() + i;
                    }
                    delete item._isNew;
                }
                if (Number.isFinite(item.ts)) prevTs = item.ts;
            }

            if (rebuilt.length !== original.length) changed = true;
            for (let i = 0; i < rebuilt.length && !changed; i++) {
                if (rebuilt[i] !== original[i]) changed = true;
            }
            if (!changed) return false;
            wechatTimeline.value = rebuilt;
            return true;
        };
        __s.reconcileRpTimeline = reconcileRpTimeline;

        /**
         * 一段连续的 RP 时间线 → 一条「剧情背景」消息。
         * 用 user 角色 + 明显标题，与项目里中途插世界书的既有做法一致
         * （injectContextMessages 也是 user + [标题] 的前缀形式）。
         *
         * 正文先走一遍 RP 的 processRegex（与 15-generate.js 生成时同参）：它会
         * replaceUserNamePlaceholder 把 {{user}} 等占位符解析掉，再跑用户自定义正则
         * （如遗留的「Auto Replace {{user}}」），免得原始占位符漏进微信上下文。
         * 正文不截断——截断会把用户名、台词切成半截。最后用 stripThinking 去掉
         * <thinking> 块：RP 正文里常见，带进微信是噪音。
         */
        const buildWechatRpBlock = (items, preserveRecapTail = false) => {
            const char = __s.currentCharacter.value || {};
            const who = String(char.name || '').trim() || '你';
            const lines = [];
            for (const item of items) {
                if (item.role !== 'user' && item.role !== 'assistant') continue;
                const processed = __s.processRegex(item.content, { isPrompt: true, role: item.role }) || '';
                const body = wxProtocol.stripThinking(processed);
                const text = (preserveRecapTail ? body : body.replace(/\s+/g, ' ')).trim();
                if (!text) continue;
                const source = item.role === 'user'
                    ? `【RP玩家原输入｜${__s.user.name || '用户'}】`
                    : `【RP叙述｜非${who}的微信发言】`;
                lines.push(`${source}${text}`);
            }
            if (!lines.length) return '';
            const kept = preserveRecapTail ? lines : lines.slice(-WECHAT_RP_SEGMENT_MESSAGES);
            const omitted = lines.length - kept.length;
            return [
                '【roleplay 剧情｜以下是叙述资料，可能包含多场景；不是微信消息，也不等于角色亲历】',
                `RP叙述中的第二人称“你”指玩家「${__s.user.name || '用户'}」，角色台词按说话人判定。只继承${who}实际参与的处境与有来源的认知；其他场景、他人内心与玩家未传达的行动不自动成为${who}知道的事。`,
                omitted > 0 ? `（这段更早的 ${omitted} 条已省略）` : '',
                ...kept
            ].filter(Boolean).join('\n');
        };

        /**
         * 组装「完整角色卡」文本，与 RP 侧一致地作为人设前提注入。
         * RP 侧角色卡 = [Character] + Name + Personality + mes_example；这里对齐，
         * 并优先使用角色编辑器里的「微信人设」覆盖（若填了）。
         */
        const buildWechatCharacterCard = () => {
            const char = __s.currentCharacter.value || {};
            const override = String(char.wechatPersona || '').trim();
            if (override) return override;
            const parts = [];
            if (char.name) parts.push(`Name: ${char.name}`);
            if (String(char.description || '').trim()) parts.push(`Description: ${String(char.description).trim()}`);
            if (String(char.personality || '').trim()) parts.push(`Personality: ${String(char.personality).trim()}`);
            if (String(char.mes_example || '').trim()) parts.push(`示例对话:\n${String(char.mes_example).trim()}`);
            return parts.join('\n');
        };
        __s.buildWechatCharacterCard = buildWechatCharacterCard;

        /**
         * 微信侧世界书：缺省选中所有可用条目，选中即全量注入。
         * 不像 RP 那样扫关键词触发 —— 微信是短对话，没有足够正文去扫，且用户要的是
         * 「我挑哪几条设定，微信就按哪几条理解」。
         * 条目没有稳定 id（normalizeWorldInfoEntry 不生成），所以按 comment 认领，
         * 与项目里按 comment 找「自动生图」条目的既有做法一致。
         */
        const WECHAT_WORLD_INFO_PREVIEW_LEN = 60;
        const wechatWorldInfoOptions = computed(() => __s.worldInfo.value.map((entry, index) => {
            const comment = String(entry?.comment || '').trim();
            return {
                index,
                comment,
                preview: String(entry?.content || '').trim().replace(/\s+/g, ' ').slice(0, WECHAT_WORLD_INFO_PREVIEW_LEN),
                enabled: entry?.enabled !== false,
                constant: entry?.constant === true,
                // 没名字的条目无从认领，抽屉里只展示不可选。
                selectable: !!comment
            };
        }));
        __s.wechatWorldInfoOptions = wechatWorldInfoOptions;

        const allWechatWorldInfoComments = () => normalizeTrimmedList(wechatWorldInfoOptions.value
            .filter(option => option.enabled && option.selectable).map(option => option.comment));
        const selectedWechatWorldInfoComments = () => {
            const saved = __s.currentCharacter.value?.wechatWorldInfoComments;
            return new Set(Array.isArray(saved) ? normalizeTrimmedList(saved) : allWechatWorldInfoComments());
        };

        /** 格式与 RP 侧 joinContent 一致：`[条目名]\n正文`，按 order 升序（同 RP 组内排序）。 */
        const buildWechatWorldInfo = () => {
            const selected = selectedWechatWorldInfoComments();
            if (!selected.size) return '';
            return __s.worldInfo.value
                .filter(entry => entry?.enabled !== false
                    && String(entry?.content || '').trim()
                    && selected.has(String(entry?.comment || '').trim()))
                .slice()
                .sort((a, b) => (a.order || 0) - (b.order || 0))
                .map(entry => `[${String(entry.comment).trim()}]\n${String(entry.content).trim()}`)
                .join('\n\n');
        };

        const wechatStickerTier = () => wxProtocol.normalizeStickerTier(
            __s.currentCharacter.value?.wechatStickerRate
        );

        /**
         * 微信侧预设：只列「带微信版文案」的预设，注入时也用 wechatContent 而非 content。
         * 同一个预设因此有两套写法：RP 用正文版，微信短气泡用微信版。
         * - 纯 RP 正文规则（破限/时间戳/剧情面板/文风…）没有微信版，抽屉里不展示，省得误点。
         * - 勾选只看微信这一侧，不跟随预设的启用开关：否则想用微信版就得把 RP 版一起打开，
         *   反而污染 RP。
         */
        const WECHAT_PRESET_PREVIEW_LEN = 60;
        const wechatPresetOptions = computed(() => __s.presets.value
            .map(preset => __s.normalizePreset(preset))
            .map((preset, index) => ({
                index,
                name: String(preset.name || '').trim(),
                preview: preset.wechatContent.trim().replace(/\s+/g, ' ').slice(0, WECHAT_PRESET_PREVIEW_LEN)
            }))
            .filter(option => option.name && option.preview));
        __s.wechatPresetOptions = wechatPresetOptions;

        const allWechatPresetNames = () => normalizeTrimmedList(wechatPresetOptions.value.map(option => option.name));
        const selectedWechatPresetNames = () => {
            const saved = __s.currentCharacter.value?.wechatPresetNames;
            return new Set(Array.isArray(saved) ? normalizeTrimmedList(saved) : allWechatPresetNames());
        };
        __s.selectAllWechatWorldInfo = () => { wechatSettingsDraft.worldInfoComments = allWechatWorldInfoComments(); };
        __s.selectAllWechatPresets = () => { wechatSettingsDraft.presetNames = allWechatPresetNames(); };

        const selectedWechatPresets = () => {
            const selected = selectedWechatPresetNames();
            if (!selected.size) return [];
            return __s.presets.value
                .map(preset => __s.normalizePreset(preset))
                .filter(preset => preset.wechatContent.trim()
                    && selected.has(String(preset.name || '').trim()));
        };

        /** system 角色的预设（破限、人格内核、防神化…）合成一段，进 system prompt。 */
        const buildWechatPresetRules = () => selectedWechatPresets()
            .filter(preset => preset.role === 'system')
            .map(preset => preset.wechatContent.trim())
            .join('\n\n---\n\n');

        /**
         * user / assistant 角色的预设是「预注入轮次」（破限预注入那几条）：
         * 它们靠伪造一轮问答给模型定调，必须作为真实消息插在 system 和聊天记录之间。
         * 混进 system 提示词里就失去这个作用了。
         */
        const buildWechatPresetMessages = () => selectedWechatPresets()
            .filter(preset => preset.role !== 'system')
            .map(preset => ({ role: preset.role, content: preset.wechatContent.trim() }));

        /**
         * RP 长期记忆（classicMemories）：RP 侧用它替换掉被压缩的旧轮次。
         * 微信侧只拿得到最近若干轮的近况摘要，更早的剧情就靠这段兜底。
         */
        const buildWechatMemory = () => {
            if (!__s.memorySettings?.enabled || __s.storyRecap?.value?.timelineCut) return '';
            // 被前情提要覆盖的轮次不再重复注入这份逐轮记忆（提要已代表那段内容）
            const recapTurnCount = Number(__s.storyRecap?.value?.coversThroughTurn) || 0;
            const memories = (__s.classicMemories?.value || [])
                .filter(memory => memory?.enabled !== false && String(memory?.summary || '').trim())
                .filter(memory => Number(memory.turnEnd ?? memory.turn) > recapTurnCount);
            if (!memories.length) return '';
            return memories.slice(-WECHAT_MEMORY_LIMIT).map((memory) => {
                const start = Number(memory.turnStart ?? memory.turn);
                const end = Number(memory.turnEnd ?? memory.turn);
                const label = Number.isFinite(start) && Number.isFinite(end) && end > start
                    ? `第 ${start}–${end} 轮`
                    : (Number.isFinite(start) ? `第 ${start} 轮` : '');
                const summary = String(memory.summary).trim();
                return label ? `【${label}】${summary}` : summary;
            }).join('\n');
        };

        /**
         * 组装「可用表情包目录」注入 system prompt（docs/ARCHITECTURE.md §9.4）。
         * 只带 name + description——模型全程看不到图，靠描述挑名字，前端按名字贴图。
         * 库为空时返回空串：不注入，模型退回 PROTOCOL 里的 emoji 模式（零配置默认不变）。
         */
        const buildWechatStickerCatalog = () => {
            const all = wechatStickers.value.filter(sticker => sticker?.name);
            if (!all.length) return '';
            const list = all.slice(0, WECHAT_STICKER_CATALOG_LIMIT);
            const lines = list.map((sticker) => `- ${sticker.name}｜${sticker.description || '通用'}`);
            if (all.length > list.length) {
                console.warn(`表情包库共 ${all.length} 条，目录只注入前 ${list.length} 条`);
            }
            return [
                '【表情包库】',
                '你可以发送下列表情包，sticker 的 content 只能从下面这些名字里选（原样照抄，不要改动）：',
                ...lines
            ].join('\n');
        };
        __s.buildWechatStickerCatalog = buildWechatStickerCatalog;

        const buildWechatSystemPrompt = (mediaPrompt = '') => {
            const char = __s.currentCharacter.value || {};
            return wxProtocol.buildSystemPrompt(buildWechatCharacterCard(), {
                characterName: String(char.wechatPeerName || '').trim() || char.name || '',
                userName: __s.user.name,
                presetRules: buildWechatPresetRules(),
                worldInfo: buildWechatWorldInfo(),
                userInfo: __s.buildUserInfoPrompt(),
                relation: String(char.wechatRelation || '').trim(),
                scene: String(char.wechatScene || '').trim(),
                storyClock: `【当前剧情钟】${wechatClockStamp.value}。本轮回复以此为基准，按它和课表判断她此刻是否在上课、能不能回。`,
                stickerRule: wxProtocol.stickerRuleFor(wechatStickerTier()),
                stickerCatalog: buildWechatStickerCatalog(),
                mediaPrompt: [mediaPrompt, __s.buildWechatDocumentPrompt?.(), __s.buildGeographyPrompt?.('wechat'), __s.buildHistoryRetrievalPrompt?.('wechat')].filter(Boolean).join('\n'),
                positionPrompt: __s.buildCharacterPositionPrompt?.('wechat'),
                voicePrompt: __s.buildWechatVoicePrompt?.(),
                extraRules: `【跨场景连续性】微信是同一段 roleplay 剧情中人物的通信渠道。`
                    + `继承已建立的称呼、关系、默契，也继承最新已发生剧情中的处境、行动、身体状态、手机/通信条件和情绪。`
                    + `打开微信面板或收到消息不会让人物离开原场景、解除限制或自动读到消息；不要重来一遍自我介绍。`,
                memory: buildWechatMemory()
            });
        };
        __s.buildWechatSystemPrompt = buildWechatSystemPrompt;

        /**
         * 只保留最后一个 RP 剧情块（**无前情提要时**的兜底）。
         * 记忆启用但还没手动压缩时沿用旧做法：更早的交给【长期记忆】。
         * 一旦有了前情提要，改由 recap 覆盖范围精确裁剪（见 buildWechatModelMessages）。
         */
        const dropEarlierRpBlocks = (entries) => {
            let lastRpIndex = -1;
            entries.forEach((entry, index) => { if (entry.rp) lastRpIndex = index; });
            if (lastRpIndex === -1) return entries;
            return entries.filter((entry, index) => !entry.rp || index === lastRpIndex);
        };

        /**
         * 前情提要的覆盖边界：被覆盖的 RP 消息最大 chatHistory 索引 + 微信消息条数。
         * 压缩只压最老的内容，所以覆盖点必然是两条流的前缀。
         */
        const recapCoverage = () => {
            const recap = __s.storyRecap?.value;
            if (!recap) return null;
            const snapshot = __s.buildConversationTurnSnapshot(__s.chatHistory.value, { includeSystem: false });
            const coveredTurns = (snapshot.turns || []).slice(0, Math.max(0, Number(recap.coversThroughTurn) || 0));
            let rpMaxIndex = -1;
            coveredTurns.forEach(turnInfo => {
                (turnInfo.sourceIndexes || turnInfo.messageIndexes || []).forEach(index => { rpMaxIndex = Math.max(rpMaxIndex, index); });
            });
            return { rpMaxIndex, wxCount: Math.max(0, Number(recap.coversWechatCount) || 0) };
        };
        __s.recapCoverageRange = recapCoverage;

        // 从真实时间线统计，不能把连发的每个气泡或模型失败算成一次沉默。
        const buildWechatSilenceState = () => {
            let count = 0;
            let readCount = 0;
            let noticedCount = 0;
            let last = null;
            for (const item of wechatTimeline.value) {
                if (item.channel !== 'wechat') continue;
                if (item.role === 'assistant') { count = 0; readCount = 0; noticedCount = 0; last = null; }
                else if (item.role === 'user' && item.replyDecision === 'silent') {
                    count++; last = item;
                    const { awareness } = wxProtocol.normalizeSilence(item.replySilence);
                    if (awareness === 'read') readCount++;
                    else if (awareness === 'noticed') noticedCount++;
                }
            }
            return last ? {
                role: 'user', _preventContextMerge: true,
                content: `【此前连续沉默｜内部行为状态，不是微信消息】\n你此前连续 ${count} 轮未发送消息，本轮尚未计入。`
                    + `其中已看到内容后未回 ${readCount} 轮，只感知提示 ${noticedCount} 轮，其余未感知或未知，不能全算成故意不理。`
                    + `最近一次${wxProtocol.describeSilence(last.replySilence)}。`
                    + `距离上次沉默的剧情间隔：${wxTime.elapsed(Math.max(0, wechatClock.value.time - (last.replySilence?.storyAt ?? wxTime.itemTime(last) ?? wechatClock.value.time)))}。`
                    + '这些是过去的记录，当前处境按最新剧情重新判断。'
            } : null;
        };
        __s.buildWechatSilenceState = buildWechatSilenceState;

        /**
         * 微信历史 → 模型消息。严格按统一时间线的顺序走：
         * 微信消息原样发出，途中每一段连续 RP 合并成一条剧情背景块，插在它原本的时间位置。
         *
         * 这样「RP → 微信 → RP → 微信」交替时，模型看到的是完整的时间顺序，
         * 而不是把 RP 全堆进 system 提示词、微信消息单独排成一条线——
         * 后者会让模型分不清某段 RP 是在这轮微信之前还是之后。
         *
         * 再叠两条压缩，避免来回切换几次就把消息额度吃满：
         * - 相邻同角色气泡合并：整段历史都合并（含最近一轮），发出去的是一轮一条，
         *   而不是 assistant 拆成 4 条分别发。跨轮因 user/assistant 交替天然分开。
         * - 有前情提要时，被 recap 覆盖的旧 RP 块与旧微信段一律剔除（内容已进提要）；
         *   没有提要、但记忆开着时，退回「只留最近一段 RP 块」的旧做法。
         */
        const buildWechatModelMessages = () => {
            const entries = [];
            const segmented = __s.buildSegmentedRecapContext?.();
            const coverage = segmented ? null : recapCoverage();
            const preserveRecapTail = __s.storyRecap?.value?.timelineCut === true;
            let rpBuffer = [];
            let wxSeen = 0;
            let silentCount = 0;
            const flushRp = () => {
                if (!rpBuffer.length) return;
                const block = buildWechatRpBlock(rpBuffer, preserveRecapTail);
                const maxRpIndex = rpBuffer.reduce((max, item) =>
                    Number.isFinite(item.rpIndex) ? Math.max(max, item.rpIndex) : max, -1);
                rpBuffer = [];
                if (block) entries.push({ message: { role: 'user', content: block }, mergeable: false, rp: true, maxRpIndex });
            };

            const history = segmented ? segmented.entries.map(entry => {
                if (entry.summary) return entry;
                if (entry.item) return entry.item;
                const message = __s.chatHistory.value[entry.index];
                return { channel: 'rp', role: message.role, content: rpTimelineText(message), rpIndex: entry.index };
            }) : wechatTimeline.value;
            for (const item of history) {
                if (item.summary) {
                    flushRp();
                    const { role, content } = item.summary;
                    entries.push({ message: { role, content }, mergeable: false, rp: false });
                    continue;
                }
                if (item.channel === 'rp') {
                    if (preserveRecapTail && coverage && item.rpIndex <= coverage.rpMaxIndex) continue;
                    rpBuffer.push(item);
                    continue;
                }
                if (item.channel !== 'wechat') continue;
                flushRp();
                if (item.role !== 'user' && item.role !== 'assistant') continue;
                wxSeen += 1;
                const firstEntry = entries.length;
                if (item.role === 'assistant') silentCount = 0;
                if (item.type === 'image' && __s.wechatImageRecordText) {
                    entries.push({ message: { role: item.role, content: __s.wechatImageRecordText(item) }, mergeable: true, wxSeen });
                } else if (item.type === 'image' && item.role === 'user') {
                    const parts = [];
                    if (item.content) parts.push({ type: 'image_url', image_url: { url: item.content } });
                    // content 是数组，拼不了，也就不参与合并
                    entries.push({ message: { role: 'user', content: parts.length ? parts : '(图片)' }, mergeable: false, wxSeen });
                } else if (item.type === 'document') {
                    entries.push({ message: { role: item.role, content: __s.wechatDocumentRecordText?.(item) || '[文件]' }, mergeable: true, wxSeen });
                } else if (item.type === 'voice') {
                    entries.push({ message: { role: item.role, content: __s.wechatVoiceRecordText?.(item) || `[语音] ${item.content}` }, mergeable: true, wxSeen });
                } else if (item.type === 'sticker') {
                    // 标成 [表情 名字]：名字本身可能是句话（如「安排-被安排的明明白白」），
                    // 不标的话模型会把它当普通文字读、进而幻觉。与 RP 方向 buildWechatRpSegment 一致。
                    const name = String(item.content || '').trim();
                    entries.push({ message: { role: item.role, content: name ? `[表情 ${name}]` : '[表情]' }, mergeable: true, wxSeen });
                } else {
                    const text = String(item.content || '').trim();
                    if (text) entries.push({ message: { role: item.role, content: text }, mergeable: true, wxSeen });
                }
                for (let i = firstEntry; i < entries.length; i++) entries[i].storyAt = wxTime.itemTime(item);
                if (item.role === 'user' && item.replyDecision === 'silent') {
                    silentCount++;
                    entries.push({
                        message: { role: 'assistant', _preventContextMerge: true,
                            content: `【未发送消息的行为记录｜未发送给对方】\n这一轮你没有发微信，这是连续第 ${silentCount} 次。`
                                + wxProtocol.describeSilence(item.replySilence) + '。不要把这条内部记录当成发过的消息。' },
                        mergeable: false, wxSeen
                    });
                }
            }
            // 时间线以 RP 收尾时（刚 RP 完还没发微信），这段同样是当前对话的背景
            flushRp();

            let kept;
            if (coverage) {
                // 前情提要覆盖到的旧内容（RP 块、微信段）不再注入，提要已代表它们
                kept = entries.filter(entry => entry.rp
                    ? (preserveRecapTail || (coverage.rpMaxIndex >= 0 && entry.maxRpIndex > coverage.rpMaxIndex))
                    : !(Number.isFinite(entry.wxSeen) && entry.wxSeen <= coverage.wxCount));
            } else if (segmented) {
                kept = entries;
            } else {
                const memoryCoversHistory = __s.memorySettings?.enabled === true
                    && (__s.classicMemories?.value || []).length > 0;
                kept = memoryCoversHistory ? dropEarlierRpBlocks(entries) : entries;
            }

            const merged = [];
            kept.forEach((entry) => {
                const previous = merged[merged.length - 1];
                if (entry.mergeable && previous?.mergeable
                    && previous.message.role === entry.message.role) {
                    previous.chunks.push({ content: entry.message.content, storyAt: entry.storyAt });
                    return;
                }
                merged.push({ message: { ...entry.message }, mergeable: entry.mergeable, rp: entry.rp === true,
                    chunks: [{ content: entry.message.content, storyAt: entry.storyAt }] });
            });

            let windowEntries = preserveRecapTail ? merged : merged.slice(-WECHAT_HISTORY_LIMIT);
            // 最近未被摘要覆盖的 RP 块承载当前处境，不能因微信记录较长就被挤掉。
            // 留在其原始时间顺序的位置；仍占 30 条预算，不重复注入已压缩的旧块。
            const latestRp = [...merged].reverse().find(entry => entry.rp);
            if (latestRp && !windowEntries.includes(latestRp)) {
                windowEntries = [latestRp, ...windowEntries.slice(-(WECHAT_HISTORY_LIMIT - 1))];
            }
            const clock = { time: null };
            const head = windowEntries.map(entry => {
                if (entry.rp) clock.time = null;
                const chunks = entry.chunks.map(chunk => wxTime.annotate(chunk.content, chunk.storyAt, clock));
                return { ...entry.message, content: chunks.length === 1 ? chunks[0] : chunks.join('\n') };
            });
            // 即使历史窗口或前情提要裁掉早先的逐轮标记，也保留当前连续次数与最后归因。
            const silenceState = buildWechatSilenceState();
            if (silenceState) head.unshift(silenceState);
            // 前情提要夹在 system 与未覆盖对话之间。旧存档在提要后附带原来的保留窗口。
            const recapMessages = segmented ? [] : (__s.buildStoryRecapMessages?.() || []);
            if (recapMessages.length) {
                // 微信链路直接提交这些背景，内部来源/合并标记不属于 API 消息字段。
                head.unshift(...recapMessages.map(({ role, content }) => ({ role, content })));
            }
            return head;
        };

        // ---- 回 RP：微信段按时间位置插回对话 ----
        //
        // docs/wechat-and-RP.md 里 RP 侧上下文必须还原「RP1→微信1→RP2→微信2」的时间交错，
        // 而不是把所有微信拍成一段挪到最前或最后（那样顺序错位、跨段全缺）。做法：
        // 时间线里每一段连续微信压成一条「微信聊天记录」背景块（**段内**多条拍平成一处，
        // 这是刻意设计——降低请求条数，用户视角仍是分块），再按这段微信紧邻的那条 RP 消息
        // （镜像的 rpIndex = chatHistory 索引）插回它在对话里的原始位置。
        const buildWechatRpSegment = (items) => {
            if (!items.length) return null;
            const char = __s.currentCharacter.value;
            const who = String(char?.wechatPeerName || '').trim() || char?.name || '对方';
            // 玩家用名字（__s.user.name），不用「你」：这段插回 RP 上下文后，「你」= 主角 = 这个角色，
            // 玩家发言标成「你」会跟角色撞车，模型分不清谁说的。与 §8 摘要、{{user}} 替换口径一致。
            const playerName = String(__s.user?.name || '').trim() || '对方';
            const clock = { time: null };
            const lines = items.map((item) => {
                const name = item.role === 'user' ? playerName : who;
                const text = item.type === 'document' ? (__s.wechatDocumentRecordText?.(item) || '[文件]') : item.type === 'image' ? (__s.wechatImageRecordText?.(item) || '[图片]') : item.type === 'voice' ? (__s.wechatVoiceRecordText?.(item) || `[语音] ${item.content}`) : item.type === 'sticker' ? `[表情 ${item.content}]` : item.content;
                const silent = item.role === 'user' && item.replyDecision === 'silent';
                return wxTime.annotate(`${name}：${text}`, wxTime.itemTime(item), clock) + (silent
                    ? `\n【未发送消息的行为记录】${who}此轮未发微信；${wxProtocol.describeSilence(item.replySilence)}。这是内部状态，不是微信正文。` : '');
            });
            return {
                role: 'user',
                content: `【微信聊天记录｜以下是双方微信往来与内部行为背景，不是 roleplay 正文】\n`
                    + '模型收到这些记录，不等于人物当时读过全部内容。感知记录为未读或未感知时，不能把对应正文当成人物已知，也不能把未回解释为故意不理；只有后续剧情确实查看手机或获知内容后，才能据此回应。\n'
                    + '未发送行为中的原因描述的是当时状态，不能覆盖后来被叫醒、获救等明确剧情变化；对方只知道消息未获回复，不自动知道角色未回的内在原因。\n'
                    + `${playerName}与${who}的微信往来及未发送行为：\n`
                    + lines.join('\n'),
                _sourceIndexes: [],
                _preventContextMerge: true
            };
        };

        /**
         * 在 RP 上下文组装之后调用：按时间位置把每一段微信插进 messages。
         * - 锚点 = 这段微信之前最近一条 RP 镜像的 rpIndex（= chatHistory 索引）；
         *   插入位在「最后一条源索引 ≤ 锚点」的消息之后。
         * - 已被前情提要覆盖的微信段（coversWechatCount 前缀）跳过——那段内容已进提要。
         * - 首条有效 RP 镜像前的微信落在首条 RP 正文前。
         */
        const appendWechatDigestToMessages = (messages, segmented) => {
            if (segmented) {
                const additions = [];
                let items = [], start = 0;
                const flush = () => {
                    if (items.length) additions.push({ order: start, message: buildWechatRpSegment(items) });
                    items = [];
                };
                segmented.entries.forEach((entry, order) => {
                    if (entry.item) {
                        if (!items.length) start = order;
                        items.push(entry.item);
                    } else {
                        flush();
                        if (entry.summary) additions.push({ order, message: entry.summary });
                    }
                });
                flush();
                const result = [];
                let next = 0;
                for (const message of messages) {
                    const order = segmented.rpOrder.get(message._sourceIndexes?.[0]);
                    while (next < additions.length && additions[next].order < order) result.push(additions[next++].message);
                    result.push(message);
                }
                return result.concat(additions.slice(next).map(entry => entry.message));
            }
            const char = __s.currentCharacter.value;
            const preserveRecapTail = __s.storyRecap?.value?.timelineCut === true;
            if (!char?.wechatEnabled && !preserveRecapTail) return messages;
            const coveredWx = (__s.recapCoverageRange?.() || {}).wxCount || 0;
            const segments = [];
            let buffer = [];
            let lastRpIndex = -1;
            const resolveIndex = createRpMirrorIndexLookup();
            let wxSeen = 0;
            const flush = () => {
                if (buffer.length) segments.push({ items: buffer, anchor: lastRpIndex });
                buffer = [];
            };
            for (const item of wechatTimeline.value) {
                if (item.channel === 'wechat') {
                    if (item.role === 'system') continue;
                    wxSeen += 1;
                    if (wxSeen <= coveredWx) continue;
                    buffer.push(item);
                } else if (item.channel === 'rp') {
                    flush();
                    lastRpIndex = Math.max(lastRpIndex, resolveIndex(item) ?? -1);
                }
            }
            flush();
            if (!segments.length) return messages;

            const pending = segments
                .map(seg => ({ anchor: seg.anchor, block: buildWechatRpSegment(seg.items) }))
                .filter(entry => entry.block);

            const result = [];
            for (const message of messages) {
                const sources = (Array.isArray(message._sourceIndexes) ? message._sourceIndexes : [])
                    .filter(Number.isFinite);
                if (sources.length) {
                    const minSource = Math.min(...sources);
                    // 锚点 < 本条最小源索引 → 这段微信应落在本条之前（即上一条之后）
                    for (let i = 0; i < pending.length;) {
                        if (Number.isFinite(pending[i].anchor) && pending[i].anchor < minSource) {
                            result.push(pending[i].block);
                            pending.splice(i, 1);
                        } else i++;
                    }
                }
                result.push(message);
            }
            for (const entry of pending) result.push(entry.block);
            return result;
        };
        __s.appendWechatDigestToMessages = appendWechatDigestToMessages;

        // ---- 打字节奏 ----
        const typingDuration = (message) => {
            const cfg = wechatSpeedConfig();
            if (message.type === 'sticker') return rand(350, 900);
            const base = cfg.base + String(message.content || '').length * cfg.perChar;
            const drift = Math.random() < 0.12 ? rand(300, 900) : 0;
            return Math.min(base, cfg.cap) + drift;
        };

        const startWechatStatusTicker = () => {
            const startedAt = Date.now();
            const render = () => {
                const seconds = Math.round((Date.now() - startedAt) / 1000);
                wechatStatusText.value = seconds >= 3 ? `对方正在输入… 已等待 ${seconds} 秒` : '对方正在输入…';
            };
            render();
            __s.wechatStatusTimer = setInterval(render, 1000);
        };
        const stopWechatStatusTicker = () => {
            if (__s.wechatStatusTimer) {
                clearInterval(__s.wechatStatusTimer);
                __s.wechatStatusTimer = null;
            }
        };

        // ---- 打开 / 关闭 ----
        const openWechat = async () => {
            if (__s.isConversationClearing?.value) return;
            const char = __s.currentCharacter.value;
            if (!char) {
                __s.showToast('请先选择一个角色', 'warning');
                return;
            }
            if (!char.wechatEnabled) {
                __s.showToast('该角色未开启微信，可在角色编辑里打开', 'info');
                return;
            }
            stopWechatGeneration();
            __s.invalidateWechatMedia?.();
            const openingScope = wechatScopeId();
            const openingEpoch = __s.wechatMediaEpoch;
            if (loadedWechatScopeId.value === openingScope) await saveWechatTimelineNow(openingScope, wechatTimeline.value);
            const loaded = await loadWechatTimeline(openingScope);
            if (wechatScopeId() !== openingScope || openingEpoch !== __s.wechatMediaEpoch) return;
            wechatTimeline.value = loaded;
            wechatDisplayLimit.value = 80;
            loadedWechatScopeId.value = wechatScopeId();
            resetRpRecordCursor();
            // 把已有的 RP 历史补进时间线，保证进微信就有前情。
            await recordRpMessages();
            if (wechatScopeId() !== openingScope || openingEpoch !== __s.wechatMediaEpoch) return;
            // 已镜像的 RP 消息可能被编辑/删除过，重新对齐，免得发出去还是旧文案。
            if (reconcileRpTimeline()) {
                resetRpRecordCursor();
                scheduleWechatSave();
            }
            wechatInput.value = '';
            resetWechatSendTime();
            removeWechatPendingImage();
            wechatStatusText.value = '';
            cancelWechatEdit();
            closeWechatMessageMenu();
            endWechatSelection();
            showWechatPanel.value = true;
            try { await __s.loadWechatMediaTasks?.(); }
            catch (error) { if (error.name === 'AbortError') return; throw error; }
            __s.loadVisibleWechatImages?.();
            await nextTick();
            scrollWechatToBottom();
        };
        __s.openWechat = openWechat;

        const closeWechat = async () => {
            if (__s.isConversationClearing?.value) return;
            clearWechatActivity();
            if (isWechatGenerating.value) {
                __s.wechatAbortController?.abort();
            }
            showWechatPanel.value = false;
            showWechatSettings.value = false;
            resetWechatSendTime();
            showWechatStickers.value = false;
            showStickerManager.value = false;
            showStickerStore.value = false;
            cancelWechatEdit();
            closeWechatMessageMenu();
            endWechatSelection();
            __s.invalidateWechatMedia?.();
            wechatTyping.value = false;
            wechatStatusText.value = '';
            stopWechatStatusTicker();
            try {
                await saveWechatTimelineNow();
            } catch (error) {
                console.error('保存微信时间线失败:', error);
            }
            await __s.scrollChatToBottom();
        };
        __s.closeWechat = closeWechat;

        const scrollWechatToBottom = () => {
            const el = document.getElementById('wechat-chat-scroll');
            if (el) requestAnimationFrame(() => {
                if (!activeWechatSelection.value) el.scrollTop = el.scrollHeight;
            });
        };
        __s.scrollWechatToBottom = scrollWechatToBottom;

        /**
         * 最近一次对方回复或主动空回之后、自己（user）还没交给模型处理了几条。
         * 连发模式下用它提示「你攒了 N 条，还没让对方回」。只在微信消息里数，RP 镜像不算。
         * replyDecision='silent' 是用户消息上的元数据，不添加空白 assistant 消息。
         */
        const wechatUnansweredCount = computed(() => {
            return window.RPHubWeChatProtocol.countUnanswered(wechatTimeline.value
                .filter(item => item.channel === 'wechat')
                .map(item => ({ isUser: item.role === 'user', isReply: item.role === 'assistant',
                    settled: item.role === 'user' && item.replyDecision === 'silent' })));
        });
        __s.wechatUnansweredCount = wechatUnansweredCount;

        // ---- 设置面板（写回角色字段）----
        const openWechatSettings = () => {
            const char = __s.currentCharacter.value || {};
            wechatSettingsDraft.peerName = char.wechatPeerName || char.name || '';
            wechatSettingsDraft.relation = char.wechatRelation || '';
            wechatSettingsDraft.scene = char.wechatScene || '';
            wechatSettingsDraft.persona = char.wechatPersona || char.personality || char.description || '';
            wechatSettingsDraft.speed = WECHAT_SPEEDS[char.wechatSpeed] ? char.wechatSpeed : 'normal';
            wechatSettingsDraft.worldInfoComments = [...selectedWechatWorldInfoComments()];
            wechatSettingsDraft.presetNames = [...selectedWechatPresetNames()];
            wechatSettingsDraft.stickerRate = wxProtocol.normalizeStickerTier(char.wechatStickerRate);
            wechatSettingsDraft.imageSearchEnabled = char.wechatImageSearchEnabled === true;
            wechatSettingsDraft.imageGenerationEnabled = char.wechatImageGenerationEnabled !== false;
            const identity = window.RPHubCardUtils?.normalizeImageIdentity(Object.hasOwn(char, 'imageIdentity')
                ? char.imageIdentity : char.extensions?.rp_hub_image_identity);
            wechatSettingsDraft.imageIdentityPrompt = identity?.prompt || '';
            wechatSettingsDraft.imageIdentityDescription = identity?.description || '';
            wechatSettingsDraft.imageIdentityNegative = identity?.negative || '';
            wechatSettingsDraft.imageIdentityEnabled = identity?.enabled !== false;
            wechatSettingsDraft.imageReferences = window.RPHubCardUtils.normalizeImageReferences(window.RPHubImageGeneration.referencesOf(char));
            __s.openWechatVoiceSettings?.();
            showWechatSettings.value = true;
        };
        __s.openWechatSettings = openWechatSettings;

        const saveWechatSettings = async () => {
            const char = __s.currentCharacter.value;
            if (!char) return;
            if (String(wechatSettingsDraft.imageIdentityPrompt || '').trim().length > 900) { __s.showToast('固定外貌提示词不能超过900字符', 'warning'); return; }
            if (__s.saveWechatVoiceSettings && !__s.saveWechatVoiceSettings()) return;
            char.wechatPeerName = String(wechatSettingsDraft.peerName || '').trim();
            char.wechatRelation = String(wechatSettingsDraft.relation || '').trim();
            char.wechatScene = String(wechatSettingsDraft.scene || '').trim();
            char.wechatPersona = String(wechatSettingsDraft.persona || '');
            char.wechatSpeed = WECHAT_SPEEDS[wechatSettingsDraft.speed] ? wechatSettingsDraft.speed : 'normal';
            const saveSelection = (key, draft, defaults) => {
                const selected = normalizeTrimmedList(draft);
                if (Array.isArray(char[key]) || selected.length !== defaults.length
                    || selected.some(name => !defaults.includes(name))) char[key] = selected;
            };
            saveSelection('wechatWorldInfoComments', wechatSettingsDraft.worldInfoComments, allWechatWorldInfoComments());
            saveSelection('wechatPresetNames', wechatSettingsDraft.presetNames, allWechatPresetNames());
            char.wechatStickerRate = wxProtocol.normalizeStickerTier(wechatSettingsDraft.stickerRate);
            char.wechatImageSearchEnabled = wechatSettingsDraft.imageSearchEnabled === true;
            char.wechatImageGenerationEnabled = wechatSettingsDraft.imageGenerationEnabled === true;
            char.imageIdentity = window.RPHubCardUtils?.normalizeImageIdentity({ prompt: wechatSettingsDraft.imageIdentityPrompt,
                description: wechatSettingsDraft.imageIdentityDescription, negative: wechatSettingsDraft.imageIdentityNegative,
                enabled: wechatSettingsDraft.imageIdentityEnabled }) || null;
            char.imageReferences = window.RPHubCardUtils.normalizeImageReferences(wechatSettingsDraft.imageReferences);
            showWechatSettings.value = false;
            try {
                await __s.saveCharactersNow();
                __s.showToast('微信设置已保存', 'success');
            } catch (error) {
                console.error('保存微信设置失败:', error);
                __s.showToast('保存失败，请稍后重试', 'error');
            }
        };
        __s.saveWechatSettings = saveWechatSettings;

        // ---- 单条消息：编辑 / 复制 / 删除 ----
        //
        // 微信消息是「已经发出去的那句话」，改动会同时影响三处消费者：气泡、下一轮请求、
        // 以及 RP 回灌摘要。它们都从 wechat_timeline 现算，所以这里只改时间线里的那一条：
        // - 编辑：只开放文字消息（图片/表情没有可改的文本）。改完清掉该条的「空回」标记，
        //   让这条重新算进未回复条数，用户可以主动要求对方回应。
        // - 删除：整条移出时间线；改删落在提要覆盖范围内会使提要作废。
        // - 生成中不允许改动：这一轮的请求体、播放队列和落库都以当时的时间线为准。
        const findWechatMessage = (messageId) => wechatTimeline.value.find(
            (item) => item.channel === 'wechat' && item.id === String(messageId || '')
        ) || null;
        __s.findWechatMessage = findWechatMessage;

        const canEditWechatMessage = (item) => !!item && item.type === 'text' && item.role !== 'system';
        __s.canEditWechatMessage = canEditWechatMessage;

        const wechatMenuTarget = computed(() => (wechatMenu.open ? findWechatMessage(wechatMenu.id) : null));
        __s.wechatMenuTarget = wechatMenuTarget;

        const wechatMenuStyle = computed(() => ({
            left: `${wechatMenu.left}px`,
            top: `${wechatMenu.top}px`
        }));
        __s.wechatMenuStyle = wechatMenuStyle;

        const closeWechatMessageMenu = () => {
            wechatMenu.open = false;
            wechatMenu.id = '';
        };
        __s.closeWechatMessageMenu = closeWechatMessageMenu;

        /** 菜单贴着气泡下方的铅笔按钮弹，并按视口夹住。 */
        const openWechatMessageMenu = (item, event) => {
            if (!item?.id || activeWechatSelection.value || __s.isConversationClearing?.value) return;
            if (wechatMenu.open && wechatMenu.id === item.id) { closeWechatMessageMenu(); return; }
            const rect = event?.currentTarget?.getBoundingClientRect?.();
            const menuWidth = 132;
            const menuHeight = (canEditWechatMessage(item) ? 4 : 2) * 40 + 12;
            const vw = window.innerWidth || 360;
            const vh = window.innerHeight || 640;
            const left = Math.max(8, Math.min(rect?.left ?? 8, vw - menuWidth - 8));
            let top = rect ? rect.bottom + 4 : 8;
            if (rect && top + menuHeight > vh - 8) top = rect.top - menuHeight - 4;
            top = Math.max(8, Math.min(top, vh - menuHeight - 8));
            wechatMenu.left = Math.round(left);
            wechatMenu.top = Math.round(top);
            wechatMenu.id = item.id;
            wechatMenu.open = true;
        };
        __s.openWechatMessageMenu = openWechatMessageMenu;

        /** 编辑框随内容长高，最长到视口 42%，再长就内部滚动。 */
        const autoResizeWechatEdit = (event) => {
            const el = event?.target || document.querySelector('.wx-root .wx-edit-input');
            if (!el) return;
            el.style.height = 'auto';
            el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.42))}px`;
        };
        __s.autoResizeWechatEdit = autoResizeWechatEdit;

        const cancelWechatEdit = () => {
            wechatEditingId.value = '';
            wechatEditDraft.value = '';
        };
        __s.cancelWechatEdit = cancelWechatEdit;

        const startWechatEdit = async (messageId) => {
            if (activeWechatSelection.value || __s.isConversationClearing?.value) return;
            if (isWechatGenerating.value) {
                __s.showToast('对方正在回复，等这条发完再改', 'info');
                return;
            }
            const item = findWechatMessage(messageId);
            if (!canEditWechatMessage(item)) return;
            closeWechatMessageMenu();
            wechatEditingId.value = item.id;
            wechatEditDraft.value = String(item.content || '');
            await nextTick();
            const el = document.querySelector('.wx-root .wx-edit-input');
            if (!el) return;
            autoResizeWechatEdit({ target: el });
            el.focus();
            try { el.setSelectionRange(el.value.length, el.value.length); } catch (_) { /* 部分浏览器不支持 */ }
        };
        __s.startWechatEdit = startWechatEdit;

        const wechatMessageIndex = id => wechatTimeline.value
            .filter(entry => entry.channel === 'wechat' && entry.role !== 'system').findIndex(entry => entry.id === id);

        const saveWechatEdit = async (messageId) => {
            if (isWechatGenerating.value || __s.isConversationClearing?.value) return;
            const id = String(messageId || wechatEditingId.value || '');
            if (!id) return;
            const item = findWechatMessage(id);
            if (!item) { cancelWechatEdit(); return; }
            const nextContent = String(wechatEditDraft.value || '').trim();
            if (!nextContent) {
                __s.showToast('消息不能为空，不想留可以删除这一条', 'warning');
                return;
            }
            if (nextContent === String(item.content || '').trim()) {
                cancelWechatEdit();
                __s.showToast('消息未改动', 'success');
                return;
            }
            const scope = wechatScopeId();
            item.content = nextContent;
            item.editedAt = Date.now();
            // 改过的用户消息不再是「原来那句话」：作废当时的空回结论，让它重新算作待回复。
            if (item.role === 'user') {
                delete item.replyDecision;
                delete item.replySilence;
            }
            cancelWechatEdit();
            try {
                await __s.invalidateStoryRecapAfterWechatChange?.(wechatMessageIndex(id));
                if (scope !== wechatScopeId()) return;
                await saveWechatTimelineNow(scope);
            } catch (error) {
                console.error('保存微信消息修改失败:', error);
                __s.showToast('修改保存失败，请稍后重试', 'error');
                return;
            }
            __s.showToast('消息已修改', 'success');
        };
        __s.saveWechatEdit = saveWechatEdit;

        // 多选引用当前时间线的原记录，旧消息缺 ID 时也可以参与。
        const isTranscriptMessage = item => item.channel === 'wechat' && (item.role === 'user' || item.role === 'assistant');
        const wechatTranscriptMessages = computed(() => wechatTimeline.value.filter(isTranscriptMessage));
        const wechatSelection = ref(null);
        const isWechatCopying = ref(false);
        __s.isWechatCopying = isWechatCopying;
        const activeWechatSelection = computed(() => {
            const selection = wechatSelection.value;
            return selection && selection.scope === wechatScopeId() && selection.scope === loadedWechatScopeId.value ? selection : null;
        });
        const selectedWechatMessages = computed(() => {
            const rows = activeWechatSelection.value?.rows;
            return rows?.size ? wechatTranscriptMessages.value.filter(item => rows.has(item)) : [];
        });
        const isWechatSelectionBusy = computed(() => isWechatCopying.value || !!__s.isConversationClearing?.value);
        const wechatSelectionAll = computed(() => selectedWechatMessages.value.length > 0
            && selectedWechatMessages.value.length === wechatTranscriptMessages.value.length);
        __s.hasWechatTranscriptMessages = computed(() => wechatTranscriptMessages.value.length > 0);
        __s.isWechatSelecting = computed(() => !!activeWechatSelection.value);
        __s.isWechatSelectionBusy = isWechatSelectionBusy;
        __s.wechatSelectedCount = computed(() => selectedWechatMessages.value.length);
        __s.wechatSelectionAll = wechatSelectionAll;
        __s.isWechatMessageSelected = item => activeWechatSelection.value?.rows.has(item) ?? false;

        const endWechatSelection = () => { wechatSelection.value = null; };
        __s.endWechatSelection = () => {
            if (!activeWechatSelection.value || isWechatSelectionBusy.value) return;
            endWechatSelection();
            nextTick(() => document.querySelector('.wx-select-records')?.focus({ preventScroll: true }));
        };
        __s.startWechatSelection = (item = null) => {
            if (isWechatSelectionBusy.value || activeWechatSelection.value) return;
            const scope = wechatScopeId();
            if (!scope || loadedWechatScopeId.value !== scope) {
                __s.showToast('聊天记录正在加载，请稍后重试', 'info');
                return;
            }
            if (!wechatTranscriptMessages.value.length) return;
            if (wechatEditingId.value) {
                __s.showToast('请先保存或取消正在编辑的消息', 'info');
                return;
            }
            closeWechatMessageMenu();
            wechatSelection.value = { scope, rows: new Set(wechatTranscriptMessages.value.includes(item) ? [item] : []) };
            nextTick(() => {
                const focus = document.querySelector('.wx-message-check input:checked') || document.querySelector('.wx-selection-bar button');
                focus?.focus({ preventScroll: true });
            });
        };
        __s.toggleWechatSelection = item => {
            const rows = activeWechatSelection.value?.rows;
            if (!rows || isWechatSelectionBusy.value || !wechatTranscriptMessages.value.includes(item)) return;
            if (rows.has(item)) rows.delete(item);
            else rows.add(item);
        };
        __s.toggleAllWechatSelection = () => {
            const selection = activeWechatSelection.value;
            if (!selection || isWechatSelectionBusy.value) return;
            selection.rows = new Set(wechatSelectionAll.value ? [] : wechatTranscriptMessages.value);
        };

        const wechatCopyBody = item => {
            if (item.type === 'image') {
                const caption = String(item.media?.caption || '').trim();
                return caption ? `【image：${caption}】` : '【image】';
            }
            if (item.type === 'voice') {
                const duration = item.voice?.duration;
                return typeof duration === 'number' && Number.isFinite(duration) && duration > 0
                    ? `【语音 ${Math.ceil(duration)}秒】` : '【语音】';
            }
            if (item.type === 'sticker') return `【表情：${String(item.content || '').trim() || '表情'}】`;
            if (item.type === 'document') return `【文件：${String(item.document?.name || '').trim() || '文件'}】`;
            return String(item.content || '');
        };
        const wechatCopyTime = item => {
            const time = wxTime.itemTime(item);
            if (!wxTime.valid(time)) return '';
            // storyAt 用 UTC 字段编码虚构日历，不能再次按本机时区换算。
            const date = new Date(time), hour = date.getUTCHours();
            const pad = value => String(value).padStart(2, '0');
            return `${date.getUTCMonth() + 1}/${date.getUTCDate()} ${hour < 12 ? '上午' : '下午'}${hour % 12 || 12}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
        };
        const buildWechatTranscriptText = (records = wechatTranscriptMessages.value) => records
            .map(item => {
                const name = item.role === 'user' ? String(__s.user?.name || '').trim() || '我' : wechatPeerName.value;
                const time = wechatCopyTime(item);
                return `${name}${time ? ' ' + time : ''}\n${wechatCopyBody(item)}`;
            }).join('\n\n');
        __s.buildWechatTranscriptText = buildWechatTranscriptText;

        const writeWechatClipboard = async text => {
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(text);
                    return;
                }
            } catch (_) { /* 本地文件、普通 HTTP 或权限限制下使用浏览器复制兜底。 */ }
            const active = document.activeElement;
            const selection = window.getSelection();
            const ranges = [];
            for (let i = 0; selection && i < selection.rangeCount; i++) ranges.push(selection.getRangeAt(i).cloneRange());
            const inputSelection = active && typeof active.selectionStart === 'number'
                ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
            const textarea = document.createElement('textarea');
            textarea.value = text;
            textarea.readOnly = true;
            textarea.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
            document.body.appendChild(textarea);
            try {
                textarea.focus({ preventScroll: true });
                textarea.select();
                if (!document.execCommand('copy')) throw new Error('浏览器未允许复制');
            } finally {
                textarea.remove();
                active?.focus?.({ preventScroll: true });
                if (selection) {
                    selection.removeAllRanges();
                    ranges.forEach(range => selection.addRange(range));
                }
                if (inputSelection) active.setSelectionRange(...inputSelection);
            }
        };
        const copyWechatRecords = async (selectedOnly = false) => {
            if (isWechatSelectionBusy.value) return;
            if (loadedWechatScopeId.value !== wechatScopeId()) {
                __s.showToast('聊天记录正在加载，请稍后重试', 'info');
                return;
            }
            const records = selectedOnly ? selectedWechatMessages.value : wechatTranscriptMessages.value;
            if (!records.length) {
                __s.showToast(selectedOnly ? '请先勾选要复制的消息' : '暂无可复制的聊天记录', 'info');
                return;
            }
            const text = buildWechatTranscriptText(records);
            closeWechatMessageMenu();
            isWechatCopying.value = true;
            try {
                await writeWechatClipboard(text);
                __s.showToast(selectedOnly ? `已复制 ${records.length} 条消息` : '聊天记录已复制', 'success');
            } catch (error) {
                console.error('复制微信聊天记录失败:', error);
                __s.showToast('复制失败，请重试', 'error');
            } finally { isWechatCopying.value = false; }
        };
        __s.copyWechatTranscript = () => copyWechatRecords();
        __s.copyWechatSelection = () => copyWechatRecords(true);

        const copyWechatMessageText = async (item) => {
            const text = String(item?.content || '');
            if (!text) return;
            closeWechatMessageMenu();
            try {
                await writeWechatClipboard(text);
                __s.showToast('已复制', 'success');
            } catch (error) {
                console.error('复制微信消息失败:', error);
                __s.showToast('复制失败', 'error');
            }
        };
        __s.copyWechatMessageText = copyWechatMessageText;

        const deleteWechatMessage = (target) => {
            if (__s.isConversationClearing?.value) return;
            const id = String((typeof target === 'string' ? target : target?.id) || '');
            const item = findWechatMessage(id);
            if (!item) return;
            if (isWechatGenerating.value) {
                __s.showToast('对方正在回复，等这条发完再删', 'info');
                return;
            }
            closeWechatMessageMenu();
            const prompt = item.type === 'image'
                ? '确定删除这张图片消息吗？聊天记录和后续上下文里都不会再有它（相册里的原图保留）。'
                : '确定删除这条消息吗？聊天记录和后续上下文里都不会再有它。';
            if (item.type === 'document' && __s.removeWechatDocument) return __s.removeWechatDocument(item);
            const scope = wechatScopeId();
            __s.confirmAction(prompt, async () => {
                const indexInWechat = wechatMessageIndex(id);
                if (isWechatGenerating.value || scope !== wechatScopeId() || indexInWechat < 0) return;
                wechatTimeline.value = wechatTimeline.value.filter(
                    (entry) => !(entry.channel === 'wechat' && entry.id === id)
                );
                if (wechatEditingId.value === id) cancelWechatEdit();
                try {
                    await __s.invalidateStoryRecapAfterWechatChange?.(indexInWechat);
                    if (scope !== wechatScopeId()) return;
                    await saveWechatTimelineNow(scope);
                } catch (error) {
                    console.error('删除微信消息失败:', error);
                    __s.showToast('删除保存失败，请稍后重试', 'error');
                    return;
                }
                // 被删的若是图片，顺手释放它的 object URL（原图仍在资源库里）。
                __s.loadVisibleWechatImages?.();
                __s.showToast('消息已删除', 'success');
            });
        };
        __s.deleteWechatMessage = deleteWechatMessage;

        const wechatSelectionDeleteBusy = computed(() => isWechatSelectionBusy.value || isWechatGenerating.value
            || __s.isConversationBusy?.value || __s.isRecapGenerating?.value || __s.recapMutationPending?.value
            || __s.isWechatMediaPreparing?.value || __s.isWechatDocumentPreparing?.value || __s.fullBackupBusy?.value
            || __s.storyBranchSwitching?.value || (__s.switchingCharacterIndex?.value ?? -1) >= 0);
        __s.canDeleteWechatSelection = computed(() => selectedWechatMessages.value.length > 0 && !wechatSelectionDeleteBusy.value);
        __s.deleteWechatSelection = () => {
            if (!__s.canDeleteWechatSelection.value) return;
            const selection = activeWechatSelection.value;
            const records = new Set(selectedWechatMessages.value);
            const revision = __s.conversationRevision;
            const containsFiles = [...records].some(item => item.type === 'document' && item.document?.id);
            const prompt = `确定删除选中的 ${records.size} 条微信消息吗？${containsFiles ? '没有其他消息引用的文件原文和阅读笔记也会移除。' : ''}`;
            __s.confirmAction(prompt, async () => {
                const current = selectedWechatMessages.value;
                if (activeWechatSelection.value !== selection || revision !== __s.conversationRevision
                    || current.length !== records.size || !current.every(item => records.has(item))) {
                    __s.showToast('所选消息已变化，请重新确认', 'info');
                    return;
                }
                if (wechatSelectionDeleteBusy.value) {
                    __s.showToast('请等当前操作完成后再删除', 'info');
                    return;
                }
                const scope = selection.scope;
                const firstRemoved = wechatTimeline.value.filter(item => item.channel === 'wechat' && item.role !== 'system')
                    .findIndex(item => records.has(item));
                const remaining = wechatTimeline.value.filter(item => !records.has(item));
                const pendingSave = wechatSaveTimer !== null;
                __s.isConversationClearing.value = true;
                __s.conversationRevision++;
                __s.cancelPendingWechatSave();
                let committed = false;
                try {
                    const savedRecap = await getScopedStoredValue('story_recap', scope);
                    if (scope !== wechatScopeId() || scope !== loadedWechatScopeId.value) throw new Error('分支已切换');
                    const remainingRecap = __s.trimStoryRecap(savedRecap, Infinity, firstRemoved);
                    const updates = { [WECHAT_TIMELINE_KEY]: remaining };
                    if (remainingRecap !== savedRecap) updates.story_recap = remainingRecap;
                    await window.RPHubStorage.setScopedStoredValues(scope, updates);
                    committed = true;
                    if (scope === wechatScopeId() && scope === loadedWechatScopeId.value) {
                        __s.replaceWechatTimeline(remaining, scope);
                        if (remainingRecap !== savedRecap) __s.replaceStoryRecap(remainingRecap, scope);
                        __s.loadVisibleWechatImages?.();
                    }
                    const keptFiles = new Set(remaining.map(item => item.document?.id).filter(Boolean));
                    const removedFiles = [...records].filter(item => item.type === 'document' && item.document?.id && !keptFiles.has(item.document.id));
                    if (removedFiles.length) await __s.deleteWechatDocumentsForMessages?.(removedFiles, scope);
                    __s.showToast(`已删除 ${records.size} 条消息`, 'success');
                } catch (error) {
                    console.error('删除所选微信消息失败:', error);
                    __s.showToast(committed ? `已删除 ${records.size} 条消息，部分附件清理未完成` : '删除失败，所选消息已保留，请重试', committed ? 'warning' : 'error');
                } finally {
                    __s.isConversationClearing.value = false;
                    if (!committed && pendingSave && scope === wechatScopeId()) scheduleWechatSave();
                }
            });
        };

        const clearWechatTimeline = () => {
            return __s.openConversationClear('wechat');
        };
        __s.clearWechatTimeline = clearWechatTimeline;

        // ---- 图片 ----
        let pendingWechatImageSource = null;
        const stageWechatImage = async file => {
            const epoch = __s.wechatMediaEpoch;
            const image = window.RPHubWeChatMedia ? await window.RPHubWeChatMedia.rasterize(file) : null;
            const dataUrl = image ? await window.RPHubWeChatMedia.blobToDataURL(image.blob) : await compressImage(await fileToDataURL(file), 1024, 0.82);
            if (epoch !== __s.wechatMediaEpoch) return;
            pendingWechatImageSource = { file, dataUrl };
            wechatPendingImage.value = dataUrl;
        };

        const handleWechatImageSelection = async (event) => {
            const file = event?.target?.files?.[0];
            if (event?.target) event.target.value = '';
            if (!file) return;
            if (!file.type.startsWith('image/') && !/\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(file.name || '')) {
                __s.showToast('只能发送图片文件', 'warning');
                return;
            }
            try {
                await stageWechatImage(file);
            } catch (error) {
                __s.showToast(`图片处理失败：${error.message}`, 'error');
            }
        };
        __s.handleWechatImageSelection = handleWechatImageSelection;

        const removeWechatPendingImage = () => {
            pendingWechatImageSource = null;
            wechatPendingImage.value = null;
        };
        __s.removeWechatPendingImage = removeWechatPendingImage;

        const fileToDataURL = (file) => new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error('读取图片失败'));
            reader.readAsDataURL(file);
        });

        // ---- 剪贴板粘贴图片 / 头像上传 ----
        /** 微信输入框粘贴：从剪贴板里捞出图片文件，走和 📎 同一条压缩链路。 */
        const handleWechatPaste = async (event) => {
            const items = event?.clipboardData?.items;
            if (!items) return;
            const file = [...items]
                .find(item => item.type && item.type.startsWith('image/'))
                ?.getAsFile();
            if (!file) return; // 纯文字粘贴交给 textarea 原生行为
            event.preventDefault();
            try {
                await stageWechatImage(file);
            } catch (error) {
                __s.showToast(`图片处理失败：${error.message}`, 'error');
            }
        };
        __s.handleWechatPaste = handleWechatPaste;

        /**
         * 头像上传（微信内点击头像触发，靠 <label> 包隐藏 input 弹出选择器）。
         * which 为 'user' 改自己头像（__s.user，走 saveData），否则改当前角色头像。
         */
        const handleWechatAvatarSelection = async (which, event) => {
            const file = event?.target?.files?.[0];
            if (event?.target) event.target.value = '';
            if (!file) return;
            if (!file.type.startsWith('image/')) {
                __s.showToast('只能上传图片文件', 'warning');
                return;
            }
            try {
                const dataUrl = await compressImage(await fileToDataURL(file), 200, 0.7);
                if (which === 'user') {
                    __s.user.avatar = dataUrl;
                    await __s.saveData({ saveMemories: false, saveCharacters: false });
                } else {
                    const char = __s.currentCharacter.value;
                    if (!char) return;
                    char.avatar = dataUrl;
                    await __s.saveCharactersNow();
                }
                __s.showToast('头像已更新', 'success');
            } catch (error) {
                __s.showToast(`头像处理失败：${error.message}`, 'error');
            }
        };
        __s.handleWechatAvatarSelection = handleWechatAvatarSelection;

        // ---- 表情包库 CRUD ----
        const openWechatStickers = () => {
            showStickerStore.value = false;
            showWechatStickers.value = true;
        };
        __s.openWechatStickers = openWechatStickers;

        const openStickerManager = () => {
            resetStickerDraft();
            showWechatStickers.value = false;
            showWechatSettings.value = false;
            showStickerStore.value = false;
            showStickerManager.value = true;
        };
        __s.openStickerManager = openStickerManager;

        const resetStickerDraft = () => {
            stickerDraft.id = '';
            stickerDraft.name = '';
            stickerDraft.description = '';
            stickerDraft.image = '';
        };
        __s.resetStickerDraft = resetStickerDraft;

        const editSticker = (sticker) => {
            stickerDraft.id = sticker.id;
            stickerDraft.name = sticker.name;
            stickerDraft.description = sticker.description || '';
            stickerDraft.image = sticker.image;
        };
        __s.editSticker = editSticker;

        const handleStickerImageSelection = async (event) => {
            const file = event?.target?.files?.[0];
            if (event?.target) event.target.value = '';
            if (!file) return;
            if (!file.type.startsWith('image/')) {
                __s.showToast('只能上传图片文件', 'warning');
                return;
            }
            try {
                const dataUrl = await fileToDataURL(file);
                stickerDraft.image = await compressImage(dataUrl, 1024, 0.82);
            } catch (error) {
                __s.showToast(`图片处理失败：${error.message}`, 'error');
            }
        };
        __s.handleStickerImageSelection = handleStickerImageSelection;

        /** 保存（新增或改名）：name 必须唯一——重名会让「名字→图」映射二义，直接拒绝。 */
        const saveSticker = async () => {
            const name = String(stickerDraft.name || '').trim();
            if (!name) {
                __s.showToast('请填写表情包名字', 'warning');
                return;
            }
            if (!stickerDraft.image) {
                __s.showToast('请先上传表情包图片', 'warning');
                return;
            }
            const duplicate = wechatStickers.value.find(
                sticker => sticker.name === name && sticker.id !== stickerDraft.id
            );
            if (duplicate) {
                __s.showToast(`已有叫「${name}」的表情包，换个名字`, 'warning');
                return;
            }
            const existing = stickerDraft.id
                ? wechatStickers.value.find(sticker => sticker.id === stickerDraft.id)
                : null;
            if (existing) {
                existing.name = name;
                existing.description = String(stickerDraft.description || '').trim().slice(0, WECHAT_STICKER_DESC_LIMIT);
                existing.image = stickerDraft.image;
            } else {
                wechatStickers.value.push(normalizeSticker({
                    name,
                    description: stickerDraft.description,
                    image: stickerDraft.image
                }));
            }
            resetStickerDraft();
            await saveWechatStickers();
            __s.showToast('已保存', 'success');
        };
        __s.saveSticker = saveSticker;

        const deleteSticker = (sticker) => {
            __s.confirmAction(`确定删除表情包「${sticker.name}」吗？历史记录里发过的会回退成文本。`, async () => {
                wechatStickers.value = wechatStickers.value.filter(item => item.id !== sticker.id);
                if (stickerDraft.id === sticker.id) resetStickerDraft();
                await saveWechatStickers();
                __s.showToast('已删除', 'success');
            });
        };
        __s.deleteSticker = deleteSticker;

        /**
         * 用户发一个表情包：写进时间线的 type=sticker + content=名字，
         * 与模型发的那条走同一个渲染路径（§9.6「双方都能发」）。
         */
        const sendWechatSticker = async (sticker) => {
            if (!sticker?.name) return;
            if (!__s.currentCharacter.value) {
                __s.showToast('请先选择一个角色', 'warning');
                return;
            }
            if (isWechatGenerating.value) return;
            if (!pushWechatItem({ channel: 'wechat', role: 'user', type: 'sticker', content: sticker.name })) return;
            scheduleWechatSave();
            showWechatStickers.value = false;
            scrollWechatToBottom();
            if (wechatBurstMode.value) return;
            await runWechatGeneration();
        };
        __s.sendWechatSticker = sendWechatSticker;

        // ---- 开源表情包商店（CDN 清单 → 导入本地库）----
        const stickerStoreKey = (cat, file) => `${cat} ${file}`;
        const stickerStorePickName = (file) => String(file || '').replace(/\.[^.]+$/, '').trim();
        /** 有意义的文件名当「适用场景」；QQ图片xxx 这类无意义名退回分类名。 */
        const stickerStorePickDesc = (cat, name) => {
            const meaningful = name && /[一-龥A-Za-z]/.test(name)
                && !/^(QQ图片|IMG[_-]?\d|DSC[_-]?\d|\d{6,})/i.test(name);
            return (meaningful ? name : cat).slice(0, WECHAT_STICKER_DESC_LIMIT);
        };
        /** 导入后的库内名字：分类前缀保证唯一，同时把「这是什么」带进名字。 */
        const stickerStoreItemName = (cat, file) =>
            `${cat}-${stickerStorePickName(file)}`.slice(0, WECHAT_STICKER_NAME_LIMIT);

        const stickerStoreFileUrl = (cat, file, useFallback = false) => {
            const catalog = window.RPHubEmojiCatalog || {};
            const base = (useFallback ? catalog.fallbackBase : catalog.base) || catalog.base || '';
            if (!base) return '';
            return `${base}/${[cat, file].map(encodeURIComponent).join('/')}`;
        };
        __s.stickerStoreFileUrl = stickerStoreFileUrl;

        /**
         * 跨域图片 → dataURL。必须 crossOrigin='anonymous'（CDN 已给 ACAO:*），
         * 否则 canvas 被污染、toDataURL 抛 SecurityError。失败返回 null 由调用方回退存 URL。
         */
        const remoteImageToDataURL = (url, maxWidth, quality) => new Promise((resolve) => {
            const image = new Image();
            image.crossOrigin = 'anonymous';
            image.onload = () => {
                try {
                    const w = image.naturalWidth || image.width;
                    const h = image.naturalHeight || image.height;
                    const scale = Math.min(1, maxWidth / w);
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.max(1, Math.round(w * scale));
                    canvas.height = Math.max(1, Math.round(h * scale));
                    const ctx = canvas.getContext('2d');
                    ctx.fillStyle = '#FFFFFF';
                    ctx.fillRect(0, 0, canvas.width, canvas.height);
                    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
                    resolve(canvas.toDataURL('image/jpeg', quality));
                } catch (_) {
                    resolve(null);
                }
            };
            image.onerror = () => resolve(null);
            image.src = url;
        });
        __s.remoteImageToDataURL = remoteImageToDataURL;

        const stickerStoreCatalog = computed(() => window.RPHubEmojiCatalog || null);
        __s.stickerStoreCatalog = stickerStoreCatalog;

        /** 分类列表（含「全部」）。用于商店顶部筛选。 */
        const stickerStoreCategories = computed(() => {
            const catalog = stickerStoreCatalog.value;
            if (!catalog) return [];
            const total = catalog.categories.reduce((sum, cat) => sum + cat.files.length, 0);
            return [
                { name: WECHAT_STICKER_ACTIVE_CAT, label: `全部 ${total}` },
                ...catalog.categories.map(cat => ({ name: cat.name, label: `${cat.name} ${cat.files.length}` }))
            ];
        });
        __s.stickerStoreCategories = stickerStoreCategories;

        /** 当前筛选下要展示的条目（带 key / 加载状态）。 */
        const stickerStoreVisible = computed(() => {
            const catalog = stickerStoreCatalog.value;
            if (!catalog) return [];
            const active = stickerStoreActiveCat.value;
            const cats = active === WECHAT_STICKER_ACTIVE_CAT
                ? catalog.categories
                : catalog.categories.filter(cat => cat.name === active);
            const out = [];
            for (const cat of cats) {
                for (const file of cat.files) {
                    out.push({ key: stickerStoreKey(cat.name, file), cat: cat.name, file });
                }
            }
            return out;
        });
        __s.stickerStoreVisible = stickerStoreVisible;

        /** 已在库里的条目（按库内名字判重），用于商店里标「已加入」。 */
        const stickerStoreLoadedNames = computed(() =>
            new Set(wechatStickers.value.map(sticker => sticker.name)));
        __s.stickerStoreLoadedNames = stickerStoreLoadedNames;
        const stickerStoreItemState = (cat, file) =>
            stickerStoreLoadedNames.value.has(stickerStoreItemName(cat, file)) ? 'loaded' : 'new';
        __s.stickerStoreItemState = stickerStoreItemState;

        const stickerStoreIsPicked = (key) => stickerStorePicked.value.includes(key);
        __s.stickerStoreIsPicked = stickerStoreIsPicked;
        const toggleStickerStorePick = (key) => {
            const next = stickerStorePicked.value.slice();
            const i = next.indexOf(key);
            if (i >= 0) next.splice(i, 1);
            else next.push(key);
            stickerStorePicked.value = next;
        };
        __s.toggleStickerStorePick = toggleStickerStorePick;

        /** 选中/取消「当前筛选下」的整类未导入项。 */
        const toggleStickerStorePickAll = () => {
            const visible = stickerStoreVisible.value;
            const allPicked = visible.length > 0 && visible.every(item => stickerStoreIsPicked(item.key));
            stickerStorePicked.value = allPicked ? [] : visible.map(item => item.key);
        };
        __s.toggleStickerStorePickAll = toggleStickerStorePickAll;

        const openStickerStore = () => {
            showWechatStickers.value = false;
            showStickerManager.value = false;
            showWechatSettings.value = false;
            // 默认停在第一个分类，而不是「全部」——全部有 2000+ 张，一次铺开会很重
            stickerStoreActiveCat.value = window.RPHubEmojiCatalog?.categories?.[0]?.name
                || WECHAT_STICKER_ACTIVE_CAT;
            stickerStorePicked.value = [];
            showStickerStore.value = true;
        };
        __s.openStickerStore = openStickerStore;
        const closeStickerStore = () => { showStickerStore.value = false; };
        __s.closeStickerStore = closeStickerStore;
        const setStickerStoreCat = (name) => { stickerStoreActiveCat.value = name; };
        __s.setStickerStoreCat = setStickerStoreCat;

        /**
         * 导入一批：静态图压缩存本地 dataURL（离线可用），动图 GIF 保留动画、直接存 CDN 引用。
         * 跨域压缩失败时退到备用 CDN 的 URL 引用；同名（已导入过）跳过。
         */
        const importStickerStoreItems = async (items) => {
            if (!items.length || stickerStoreImporting.value) return;
            stickerStoreImporting.value = true;
            let added = 0, dup = 0, failed = 0;
            try {
                for (const { cat, file } of items) {
                    const name = stickerStoreItemName(cat, file);
                    if (wechatStickers.value.some(sticker => sticker.name === name)) { dup++; continue; }
                    const isGif = /\.gif$/i.test(file);
                    let image = '';
                    if (isGif) {
                        image = stickerStoreFileUrl(cat, file);
                    } else {
                        image = await remoteImageToDataURL(stickerStoreFileUrl(cat, file), 1024, 0.82)
                            || stickerStoreFileUrl(cat, file, true);
                    }
                    if (!image) { failed++; continue; }
                    wechatStickers.value.push(normalizeSticker({
                        name,
                        description: stickerStorePickDesc(cat, stickerStorePickName(file)),
                        image
                    }));
                    added++;
                }
                if (added) await saveWechatStickers();
            } finally {
                stickerStoreImporting.value = false;
            }
            const parts = [`导入 ${added} 个`];
            if (dup) parts.push(`跳过重复 ${dup}`);
            if (failed) parts.push(`失败 ${failed}`);
            __s.showToast(parts.join('，'), added ? 'success' : 'info');
            if (added) stickerStorePicked.value = [];
        };
        __s.importStickerStoreItems = importStickerStoreItems;

        const importStickerStorePicked = () =>
            importStickerStoreItems(stickerStoreVisible.value.filter(item => stickerStoreIsPicked(item.key)));
        __s.importStickerStorePicked = importStickerStorePicked;

        /** 一键导入本类全部：已导入的会按名字跳过。 */
        const importStickerStoreCategory = () => {
            const items = stickerStoreVisible.value.map(({ cat, file }) => ({ cat, file }));
            importStickerStoreItems(items);
        };
        __s.importStickerStoreCategory = importStickerStoreCategory;

        // ---- 生成 ----
        const characterMemoryTool = {
            type: 'function',
            function: {
                name: 'tool_search_character_memory',
                description: '按具体关键词查当前角色的手写日记。暗示、类比、旧照片或熟悉的人和事可能指向过去，当前上下文不足以确认、且这会影响回复时，先查再判断。用具体的人、地点、物件、衣着、动作、原话或日期组合查询。',
                parameters: { type: 'object', properties: { query: { type: 'string', minLength: 2, maxLength: 180 } }, required: ['query'], additionalProperties: false }
            }
        };
        const characterMemoryRule = '【回想自己的经历】理解本轮话语和附件在当下的用途。动物、梗图或单纯的画面类比可直接结合上下文理解。若对方可能借熟悉的人、照片、随口一句话或眼下的处境暗指过去，且手头证据不足，先用 tool_search_character_memory 按具体线索查，再决定是否记得。无需等对方说出“记得”或直接提出查询。人物照片先沿用已有归属或完成必要的身份核对。认出自己以后，若拍摄经历可能关系到话里的意思，先核对日记。比较当时和现在的起因、说过的话、动作和结果，判断相似之处。候选只代表可能相关。查无足够依据时，保留不确定或自然问一句。工具和结果只供内部回想。';
        const rememberedReplyRule = '【接住对方话里的意思】如果对方借旧事或旧照片来比眼下，且你已认出他指的是哪次，最终发出的至少一条微信要接住他在比的那件事。可以接他的梗、说两次像在哪，或者反驳他比得不对。用一处与眼下有关的真实往事细节，让对方听得出你接的是他的话。说到日记里的地点、在场者和动作时，以“那次”“上回”的口吻说。眼下只用当前剧情支持的地点、在场者和动作；对方猜测你在哪里或在做什么时，先当作待回答的猜测。照片看起来怎样可以顺带说。只聊画面时按画面聊，候选对不上时保留不确定。台词用你平常的说话方式。';
        const implicitRecallRule = '【含蓄提及往事】对方的试探、反问或玩笑可以指向那次经历。这句话里的猜测仍未确认。回复中每一项声称今天已发生的事，都要能在当前剧情中找到依据。若你掌握的细节只出现在日记里，就把它说成上次发生的事。眼下情况仍不清楚时，可以接住往事或问对方现在想做什么。';

        const requestWechatReply = async (signal, report) => {
            const model = __s.settings.model;
            const epoch = __s.wechatMediaEpoch;
            const scope = __s.getCurrentStoryBranchScopeId();
            const characterId = __s.currentCharacter.value?.uuid;
            const revision = __s.conversationRevision;
            const assertRequest = () => { if (signal.aborted || epoch !== __s.wechatMediaEpoch
                || scope !== __s.getCurrentStoryBranchScopeId() || characterId !== __s.currentCharacter.value?.uuid
                || revision !== __s.conversationRevision) throw new DOMException('请求已取消', 'AbortError'); };
            await __s.ensureStoryRecapLoaded?.();
            assertRequest();
            const descriptionIds = new Set((__s.getWechatFreshImages?.() || []).filter(item => !item.media?.caption).map(item => item.id));
            const mediaContext = __s.resolveWechatMediaContext?.();
            const mediaPrompt = __s.buildWechatMediaPrompt ? await __s.buildWechatMediaPrompt(mediaContext) : '';
            assertRequest();
            let messages = [
                { role: 'system', content: buildWechatSystemPrompt(mediaPrompt) },
                ...buildWechatPresetMessages(), ...buildWechatModelMessages()
            ];
            const characterMemory = __s.currentCharacter.value?.characterMemory;
            const diary = characterMemory && window.RPHubCharacterMemory;
            const storyTime = wechatClock.value.time;
            const memoryPhotos = new Set();
            const memoryQueries = new Set();
            let hasDiaryEvidence = false;
            let implicitRecall = false;
            if (diary) {
                const pending = __s.getWechatPendingPlayerMessages();
                const playerText = pending.filter(item => item.type === 'text').map(item => String(item.content || ''));
                const photos = [...(mediaContext?.freshImages || []), ...(__s.getWechatFollowupImages?.() || [])];
                const prior = wechatTimeline.value.findLast(item => item.channel === 'wechat' && item.role === 'user' && item.type === 'text' && !pending.includes(item));
                const [memoryContext, matchedPhotos] = await Promise.all([
                    diary.contextForTurn(characterMemory, {
                        query: pending.some(item => item.type !== 'text') ? playerText.join('\n') : playerText.at(-1) || '',
                        previous: playerText.at(-2) || String(prior?.content || ''),
                        storyTime
                    }),
                    diary.matchPhotos(characterMemory, photos, storyTime)
                ]);
                assertRequest();
                messages.splice(1, 0, { role: 'system', content: [memoryContext.content, characterMemoryRule].filter(Boolean).join('\n') });
                hasDiaryEvidence = memoryContext.hasRelevantEntries || matchedPhotos.length > 0;
                implicitRecall = memoryContext.implicitRecall;
                if (matchedPhotos.length) {
                    matchedPhotos.forEach(photo => memoryPhotos.add(photo.imageId));
                    messages.push({ role: 'system', content: '【本轮照片对应的角色日记】下列图片按原文件内容匹配到已记录的拍摄经历。用 imageId 对照本轮照片，按原话与当前情境自然承接。\n' + JSON.stringify(matchedPhotos) });
                }
            }
            const searchCharacterMemory = async call => {
                const args = JSON.parse(call.function.arguments);
                if (!args || Array.isArray(args) || Object.keys(args).length !== 1 || typeof args.query !== 'string') throw new Error('日记检索需要一个 query 字符串');
                const query = args.query.trim().replace(/\s+/g, ' ');
                if (query.length < 2 || query.length > 180) throw new Error('日记检索需要 2 到 180 字的具体线索');
                const key = query.toLowerCase();
                if (memoryQueries.has(key)) return { status: 'duplicate', notice: '本轮已查过这些词，可用原结果或改用其他具体线索。' };
                memoryQueries.add(key);
                const result = await diary.lookup(characterMemory, query, storyTime);
                if (result.entries.length) hasDiaryEvidence = true;
                return { ...result, notice: '条目只是检索候选。结合当前分支和画面核对；查无可用记录只说明这次无法确认。' };
            };
            const referenceBudget = __s.createWechatReferenceBudget?.();
            if (referenceBudget) {
                referenceBudget.chatModel = model;
                referenceBudget.visionModel = __s.resolveWechatVisionModel?.() || model;
            }
            if (__s.buildWechatVisualMessages) messages = await __s.buildWechatVisualMessages(messages, signal, referenceBudget);
            assertRequest();
            if (__s.checkWechatVisualContext) messages = await __s.checkWechatVisualContext(messages, signal, referenceBudget, report);
            assertRequest();
            const initialIdentityPrompt = __s.buildWechatIdentityDecisionPrompt?.(referenceBudget);
            if (initialIdentityPrompt) messages.push({ role: 'system', content: initialIdentityPrompt });
            const documentTools = __s.wechatDocumentTools?.() || [];
            const historyTools = __s.historyRetrievalTools?.() || [];
            const historyBudget = __s.createHistoryRetrievalBudget?.();
            if (historyBudget) historyBudget.unlimitedCalls = true;
            let tools = [...(__s.wechatImageTools?.(mediaContext) || []), ...documentTools, ...(__s.geographyTools?.('wechat') || []), ...historyTools, ...(diary ? [characterMemoryTool] : [])];
            let result;
            let sendingInfo = null;
            let replyCorrections = 0;
            let positionDecision = null;
            const documentBudget = { used: 0 };
            const geographyBudget = __s.createGeographyBudget?.();
            if (geographyBudget) geographyBudget.unlimitedCalls = true;
            // Continue until the model replies or the user stops the request.
            // Tool payload validation and conversation cancellation still apply.
            for (let round = 0; ; round++) {
                assertRequest();
                report({ title: round ? '正在整理回复' : '正在等待模型回复',
                    detail: round ? '模型正在生成最终回复' : '模型正在处理本轮消息', completed: null, total: null, modelRequest: true });
                const replyMessages = hasDiaryEvidence && !replyCorrections
                    ? [...messages, { role: 'system', content: implicitRecall ? rememberedReplyRule + '\n' + implicitRecallRule : rememberedReplyRule }] : messages;
                result = await __s.requestTrackedChatCompletion({ model, messages: replyMessages, requestLabel: replyCorrections ? '微信回复修正' : round > 0 ? '微信工具续写' : '微信回复', ...(tools.length ? { tools, parallelTools: true } : {}), temperature: 0.95, stream: true, signal }, 'chat');
                assertRequest();
                if (['length', 'content_filter'].includes(result?.finishReason)) break;
                if (!result?.toolCalls?.length) {
                    const reply = wxProtocol.parseReplyResult(String(result?.content || ''));
                    let positionError = null;
                    try {
                        if (__s.getChatGeographyWorld?.()) {
                            const parsed = wxProtocol.extractJSON(wxProtocol.stripThinking(String(result?.content || '')));
                            if (!parsed || Array.isArray(parsed) || !Array.isArray(parsed.messages) || !reply.silent && !reply.messages.length) throw new Error('需要包含messages数组的完整回复JSON');
                        }
                        positionDecision = __s.readWechatPositionDecision?.(String(result?.content || ''), geographyBudget, wechatClock.value.time) || null;
                    }
                    catch (error) { positionError = error; }
                    const imageCorrection = __s.wechatImageReplyCorrection?.(reply.messages);
                    if (!positionError && !imageCorrection) break;
                    if (replyCorrections++) throw new Error(positionError ? `自身场景未能确认：${positionError.message}` : '模型仍未使用已开启的微信生图格式，本轮未发送；可以重试');
                    report({ notice: positionError ? `正在完善角色自身场景：${positionError.message}` : '正在修正图片请求格式，尚未调用生图服务' });
                    tools = [];
                    const correction = [imageCorrection, positionError && `刚才的回复尚未发送。本轮内部position无效：${positionError.message}。${__s.buildCharacterPositionPrompt('wechat')}`,
                        '资料查询已结束，直接输出修正后的完整JSON，不再调用工具。',
                        __s.buildWechatIdentityDecisionPrompt?.(referenceBudget),
                        '这次只修正JSON结构和已指出的字段错误，保留原消息意图、审美选择与逐图归属，不重新编造身份或关系。'].filter(Boolean).join('\n');
                    messages.push({ role: 'assistant', content: result.content || '' }, { role: 'system', content: correction });
                    continue;
                }
                const names = result.toolCalls.map(call => call.function?.name);
                if (names.some(name => !tools.some(tool => tool.function.name === name))) throw new Error('模型调用了本轮未提供的微信工具');
                messages.push(result.assistantMessage || { role: 'assistant', content: result.content || '', tool_calls: result.toolCalls });
                // Updates and reads run in model order so subsequent status queries see the committed location.
                const geographyResults = new Map();
                for (const call of result.toolCalls.filter(call => call.function.name === 'tool_geo')) {
                    assertRequest();
                    try { geographyResults.set(call.id, { content: JSON.stringify(await __s.executeGeographyTool(call, geographyBudget, { channel: 'wechat', storyAt: wechatClock.value.time })) }); }
                    catch (error) { if (error.name === 'AbortError') throw error; geographyResults.set(call.id, { content: `地理处理失败：${error.message}。未取得资料，不得编造，应澄清。` }); }
                }
                const attachments = [];
                for (const call of result.toolCalls) {
                    let viewed;
                    if (call.function.name === characterMemoryTool.function.name) {
                        report({ title: '正在回想角色日记', detail: '核对本轮提到的经历', completed: null, total: null, toolCall: true });
                        try { viewed = await searchCharacterMemory(call); }
                        catch (error) { viewed = { status: 'error', notice: error.message }; }
                        assertRequest();
                        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(viewed) });
                        continue;
                    }
                    const loading = call.function.name === 'tool_load_image_sending';
                    const reading = documentTools.some(tool => tool.function.name === call.function.name);
                    const recalling = historyTools.some(tool => tool.function.name === call.function.name);
                    const title = { tool_list_documents: '正在查找历史文件', tool_search_document: '正在搜索文档',
                        tool_read_document: '正在读取原文', tool_document_reader: '正在准备长文阅读',
                        tool_load_image_sending: '正在加载图片素材', tool_view_image: '正在查看历史图片', tool_view_character_reference: '正在核对角色参考图', tool_geo: '正在查询地点与路程',
                        tool_search_history: '正在检索历史原文', tool_read_history: '正在核对历史原文', tool_read_history_day: '正在按日期读取原文' }[call.function.name];
                    report({ title, detail: '工具处理中', completed: null, total: null, toolCall: true });
                    try { viewed = call.function.name === 'tool_view_character_reference' ? await __s.executeWechatReferenceTool(call, signal, referenceBudget, report) : recalling ? { content: JSON.stringify(await __s.executeHistoryRetrievalTool(call, signal, historyBudget)) } : call.function.name === 'tool_geo' ? geographyResults.get(call.id) : reading ? await __s.executeWechatDocumentTool(call, signal, documentBudget, report) : loading ? await __s.loadWechatImageSending(call, signal, sendingInfo) : await __s.executeWechatImageTool(call, signal, report, referenceBudget);
                        if (loading && !sendingInfo) sendingInfo = viewed; }
                    catch (error) { if (error.name === 'AbortError') throw error; assertRequest(); report({ notice: recalling ? '本次原文核实失败，正在等待模型处理' : call.function.name === 'tool_geo' ? '地理查询失败，正在等待模型处理' : reading ? '本次文件处理失败；已保存的阅读进度保留' : '本次图片工具失败，正在等待模型处理' }); viewed = { content: recalling ? `原文核实失败：${error.message}。本次没有取得依据，保持不确定，不虚构旧事细节。` : call.function.name === 'tool_geo' ? `地理查询失败：${error.message}。未取得路程/地点资料，不得编造，应澄清。` : reading
                        ? `文件阅读失败：${error.message}。没有取得此次资料，不得假装读过；已成功的阅读进度保留，可以重试。`
                        : loading
                        ? `发图能力加载失败：${error.message}。没有取得可用素材目录，不得编造资源 ID。可以只发文字或按原决策空回。`
                        : `查看失败：${error.message}。没有成功查看像素，不得假装看过或猜测细节。` }; }
                    assertRequest();
                    messages.push({ role: 'tool', tool_call_id: call.id, content: viewed.content });
                    if (viewed.attachment) attachments.push(viewed.attachment);
                }
                messages.push(...attachments);
                if (diary) {
                    const observations = [...(referenceBudget?.identityDecisions || [])].filter(([id, observation]) =>
                        !memoryPhotos.has(id) && observation.identity === '本人' && observation.memoryCues?.trim());
                    if (observations.length) {
                        const candidates = await Promise.all(observations.map(async ([imageId, observation]) => ({
                            imageId, query: observation.memoryCues, ...await diary.lookup(characterMemory, observation.memoryCues, storyTime)
                        })));
                        assertRequest();
                        observations.forEach(([id]) => memoryPhotos.add(id));
                        if (candidates.some(candidate => candidate.entries.length)) hasDiaryEvidence = true;
                        messages.push({ role: 'system', content: '【按照片线索找到的日记候选】按 imageId 对照画面。只有细节和上下文确实吻合才当作同一次经历。没有匹配或需要更多依据时，可以换更具体的线索查日记。\n' + JSON.stringify(candidates) });
                    }
                }
                const identityPrompt = __s.buildWechatIdentityDecisionPrompt?.(referenceBudget);
                if (identityPrompt) messages.push({ role: 'system', content: identityPrompt });
            }
            const raw = String(result?.content || '').trim();
            if (!raw) throw new Error('模型返回了空内容');
            if (result?.finishReason === 'length') throw new Error('模型回复被截断，请重试');
            if (result?.finishReason === 'content_filter') throw new Error('模型回复被 API 拦截');
            const reply = wxProtocol.parseReplyResult(raw);
            __s.rememberWechatImageDescriptions?.(raw, descriptionIds);
            if (reply.silent) return { ...reply, position: positionDecision };
            if (!reply.messages.length) throw new Error('未能从回复中解析出任何消息');
            // 提示词之外再硬裁一道：模型无视档位刷表情时，这里兜底。
            return { messages: wxProtocol.applyStickerPolicy(reply.messages, wechatStickerTier()), silent: false, position: positionDecision, referenceBudget };
        };

        const playWechatReply = async (messages, signal, scopeId, positionDecision) => {
            const epoch = __s.wechatMediaEpoch;
            let positionOwner = null;
            stopWechatStatusTicker();
            for (let index = 0; index < messages.length; index++) {
                if (signal?.aborted || wechatScopeId() !== scopeId || epoch !== __s.wechatMediaEpoch) return;
                const message = messages[index];
                if (index > 0) {
                    await sleep(rand(160, 420));
                    wechatTyping.value = true;
                    wechatStatusText.value = '对方正在输入…';
                    scrollWechatToBottom();
                }
                wechatStatusText.value = message.type === 'voice' ? '对方正在录音…' : '对方正在输入…';
                await sleep(typingDuration(message));
                if (signal?.aborted || wechatScopeId() !== scopeId || epoch !== __s.wechatMediaEpoch) return;
                wechatTyping.value = false;
                wechatStatusText.value = '';
                const itemId = message._mediaTaskId ? `wx-${message._mediaTaskId}-${message._mediaTaskIndex}` : null;
                if (!itemId || !wechatTimeline.value.some(item => item.id === itemId)) {
                    const current = wechatClock.value.time;
                    const record = pushWechatItem({ ...(itemId ? { id: itemId } : {}), channel: 'wechat', role: 'assistant',
                        storyAt: wxTime.resolve(message, current, wechatSpeakerAt(current)), type: message.type, content: message.content || '', ...(message.media ? { media: message.media } : {}), ...(message.voice ? { voice: message.voice } : {}) });
                    if (positionDecision && record) {
                        if (!positionOwner) {
                            positionOwner = record.id;
                            record.geographyPosition = { worldId: __s.getChatGeographyWorld().id, decision: positionDecision, storyAt: record.storyAt, sourceContent: record.content };
                        } else record.geographyPositionRef = positionOwner;
                    }
                }
                if (message._mediaTaskId) {
                    await saveWechatTimelineNow(scopeId);
                    await __s.markWechatMediaMessageSent?.(message);
                }
                __s.loadVisibleWechatImages?.();
                scheduleWechatSave();
                scrollWechatToBottom();
                if (index < messages.length - 1) await sleep(rand(220, 560));
            }
        };
        __s.playWechatReply = playWechatReply;

        /**
         * 生成一轮微信回复（纯生成 + 播放，不负责把触发消息写进时间线）。
         * 发文字/发图/发表情包共用：调用方先把触发的消息 push 进时间线，再调这里。
         */
        const runWechatGeneration = async () => {
            if (__s.isConversationClearing?.value) return;
            if (isWechatGenerating.value) return;
            if (!__s.currentCharacter.value) {
                __s.showToast('请先选择一个角色', 'warning');
                return;
            }
            if (!__s.settings.apiUrl || !__s.settings.apiKey || !__s.settings.model) {
                __s.showToast('请先在设置里填写 API 地址、Key 和模型', 'warning');
                return;
            }

            isWechatGenerating.value = true;
            const controller = new AbortController();
            __s.wechatAbortController = controller;
            const signal = controller.signal;
            const scopeId = wechatScopeId();
            const timeline = wechatTimeline.value;
            // 本轮实际处理到的用户消息。空回只标记它，失败/中止不能吞掉待处理消息。
            const lastUserItem = [...timeline].reverse().find(item => item.channel === 'wechat' && item.role === 'user');
            const cfg = wechatSpeedConfig();
            const report = startWechatActivity(signal);

            // 模型决策不等于人物已读/正在打字；确认有消息要发之后才显示输入状态。
            wechatTyping.value = false;
            wechatStatusText.value = '';
            try {
                await sleep(rand(cfg.read[0], cfg.read[1]));
                if (signal.aborted || wechatScopeId() !== scopeId) return;
                scrollWechatToBottom();
                const reply = await requestWechatReply(signal, report);
                if (signal.aborted || wechatScopeId() !== scopeId) return;
                stopWechatStatusTicker();
                if (reply.silent) {
                    if (lastUserItem) {
                        if (reply.position) lastUserItem.geographyReplyPosition = { worldId: __s.getChatGeographyWorld().id, decision: reply.position, storyAt: wechatClock.value.time, sourceContent: lastUserItem.content };
                        lastUserItem.replyDecision = 'silent';
                        lastUserItem.replySilence = { ...wxProtocol.normalizeSilence(reply.silence), decidedAt: Date.now(), storyAt: wechatClock.value.time };
                    }
                    return;
                }
                report({ title: '正在准备发送内容', detail: '模型回复已返回', completed: null, total: null });
                const timedMessages = resolveWechatReplyTimes(reply.messages);
                const prepared = __s.prepareWechatReplyMedia ? await __s.prepareWechatReplyMedia(timedMessages, signal, undefined, reply.referenceBudget) : timedMessages;
                if (signal.aborted || wechatScopeId() !== scopeId) return;
                clearWechatActivity();
                wechatTyping.value = true;
                startWechatStatusTicker();
                scrollWechatToBottom();
                await playWechatReply(prepared, signal, scopeId, reply.position);
            } catch (error) {
                if (!signal.aborted && wechatScopeId() === scopeId && error?.name !== 'AbortError') {
                    __s.showToast(`发送失败：${error?.message || error}`, 'error', 4000);
                }
            } finally {
                // 停止后可能已开始新请求，旧请求的收尾不能清掉新请求的状态。
                if (__s.wechatAbortController === controller) {
                    clearWechatActivity();
                    wechatTyping.value = false;
                    wechatStatusText.value = '';
                    stopWechatStatusTicker();
                    isWechatGenerating.value = false;
                    __s.wechatAbortController = null;
                    await saveWechatTimelineNow(scopeId, wechatScopeId() === scopeId ? wechatTimeline.value : timeline).catch(() => {});
                }
            }
        };
        __s.runWechatGeneration = runWechatGeneration;

        const sendWechatMessage = async () => {
            if (__s.isConversationClearing?.value) return;
            const text = String(wechatInput.value || '').trim();
            const image = wechatPendingImage.value;
            const pendingDocument = __s.wechatPendingDocument?.value;
            if ((!text && !image && !pendingDocument) || isWechatGenerating.value || __s.isWechatMediaPreparing?.value || __s.isWechatDocumentPreparing?.value) return;
            if (!validateWechatSendTime()) return;

            let imageItem;
            if (image && __s.prepareWechatUploadedImage) {
                try { imageItem = await __s.prepareWechatUploadedImage(image, pendingWechatImageSource?.dataUrl === image ? pendingWechatImageSource.file : undefined); }
                catch (error) { if (error.name !== 'AbortError') __s.showToast(`图片保存失败：${error.message}`, 'warning'); return; }
            }
            if (!validateWechatSendTime()) return;

            wechatInput.value = '';
            removeWechatPendingImage();

            const items = [];
            if (text) items.push({ type: 'text', content: text });
            if (image) items.push(imageItem || { type: 'image', content: image });
            if (pendingDocument) items.push(__s.takeWechatPendingDocument());
            let storyAt;
            for (const item of items) {
                const sent = pushWechatItem({ channel: 'wechat', role: 'user', ...item, storyAt });
                if (!sent) return;
                storyAt = sent.storyAt;
            }
            __s.loadVisibleWechatImages?.();
            scheduleWechatSave();
            scrollWechatToBottom();

            // 连发模式：只落成气泡，攒到你点「让对方回复」再发请求
            if (wechatBurstMode.value) return;
            await runWechatGeneration();
        };
        __s.sendWechatMessage = sendWechatMessage;

        /**
         * 连发模式下，把攒着的发言一次性交给对方回应。
         * 没攒任何东西就不触发（避免空请求）。
         */
        const requestWechatReplyNow = async () => {
            if (isWechatGenerating.value || !wechatUnansweredCount.value) return;
            await runWechatGeneration();
        };
        __s.requestWechatReplyNow = requestWechatReplyNow;

        const stopWechatGeneration = () => {
            __s.wechatAbortController?.abort();
            clearWechatActivity();
            stopWechatStatusTicker();
            wechatTyping.value = false;
            wechatStatusText.value = '';
            isWechatGenerating.value = false;
            __s.wechatAbortController = null;
        };
        __s.stopWechatGeneration = stopWechatGeneration;

        // ---- RP 主动发起微信（主动工具 tool_wechat）----
        //
        // 时序：模型在 RP 回合里调用 tool_wechat（工具执行阶段）→ 这里先把消息攒进队列，
        // 因为此时 RP 正文还没生成完，面板不能提前弹；整轮 RP 结束后由 15-generate 调用
        // flushActiveWechatMessages：复用 openWechat 对齐时间线并弹出面板，再按打字节奏发出。
        __s.normalizeActiveWechatImage = raw => {
            if (!window.RPHubWeChatMedia) throw new Error('微信图片模块尚未加载');
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)
                || Object.keys(raw).some(key => !['mode', 'description', 'assetId', 'usage', 'template', 'text', 'subject', 'tone', 'decorations', 'prompt', 'selfPortrait', 'referenceIds', 'generationReferences', 'scene'].includes(key))) {
                throw new Error('图片参数不能包含发送者、消息列表或未知字段');
            }
            const image = window.RPHubWeChatMedia.normalizeIntent(raw);
            if (!['describe', 'album', 'draw', 'generate'].includes(image.mode)) throw new Error('RP 主动图片不支持此来源');
            if (image.mode === 'generate' && (__s.currentCharacter.value?.wechatImageGenerationEnabled === false
                || !window.RPHubImageGeneration?.ready(window.RPHubImageGeneration.config(__s.settings)))) throw new Error('请先配置并开启微信生图');
            if (image.mode === 'describe' && __s.isWechatImageGenerationReady?.()) throw new Error('微信生图已开启，请使用 image:{mode:"generate",prompt:"具体英文画面",description:"中文说明"}，不能用描述卡片替代');
            window.RPHubImageGeneration?.assertIdentityIntent(image, __s.currentCharacter.value, window.RPHubImageGeneration.config(__s.settings));
            window.RPHubImageGeneration?.assertSceneIntent(image, window.RPHubImageGeneration.config(__s.settings));
            return image;
        };
        const deliverActiveWechatMessage = (content, rawImage = null, sendAt) => {
            const image = rawImage ? __s.normalizeActiveWechatImage(rawImage) : null;
            const text = String(content || '').trim();
            if (image ? text : !text) throw new Error('微信文字与图片必须二选一，消息内容不能空');
            if (__s.pendingActiveWechatMessages.length) throw new Error('本轮已发起微信联系，等待玩家回应；不能继续自问自答或补发下一轮消息');
            // 主动联系不是被动微信的多气泡回复：不接受嵌套消息列表或发送者字段。
            if (!image) wxProtocol.normalizeActiveText(text);
            if (sendAt !== undefined && !wxTime.valid(wxTime.parse(sendAt))) throw new Error('微信发送时间无效');
            const message = image ? { type: 'image_request', media: image, ...(sendAt ? { sendAt } : {}) }
                : sendAt ? { type: 'text', content: text, sendAt } : text;
            __s.pendingActiveWechatMessages.push(message);
            return { queued: true, delivered: false, awaitingPlayer: true,
                sender: { role: 'assistant', characterId: __s.currentCharacter.value?.uuid, name: __s.currentCharacter.value?.name },
                recipient: { role: 'user', name: __s.user.name },
                content: text, ...(image ? { image } : {}) };
        };
        __s.deliverActiveWechatMessage = deliverActiveWechatMessage;
        __s.applyNarratedWechatHandoff = message => {
            if (!message?.content || __s.pendingActiveWechatMessages.length || !__s.currentCharacter.value?.wechatEnabled) return false;
            const tool = __s.getEnabledActiveTools?.().find(t => __s.isWechatActiveTool?.(t));
            if (!tool) return false;
            const send = wxProtocol.narratedSend(message.content, __s.currentCharacter.value.name, __s.user.name);
            if (!send) return false;
            try { wxProtocol.normalizeActiveText(send.content); } catch (_) { return false; }
            const result = deliverActiveWechatMessage(send.content);
            message.content = send.narration;
            if (!Array.isArray(message.toolCalls)) message.toolCalls = [];
            message.toolCalls.push({ id: generateUUID(), toolId: tool.id, toolType: tool.type, name: tool.name,
                callName: tool.callName, baseCallName: tool.callName, status: 'done', isOpen: false,
                raw: JSON.stringify({ content: send.content }), query: send.content, reason: '正文已明确发送，程序衔接微信并交给玩家',
                origin: 'narrative_handoff', resultCount: 1, resultText: JSON.stringify(result), error: '' });
            return true;
        };

        /** 逐条按打字节奏发出主动发起的微信消息，复用被动回复一致的表情档位与节奏。 */
        const playActiveWechatMessages = async (contents) => {
            if (!contents.length) return;
            const tier = wechatStickerTier();
            // 一次主动联系只发送一个气泡，换行仍属于同一条；emoji 归一化为表情。
            const parsed = [];
            for (const raw of contents) {
                if (raw && typeof raw === 'object') { parsed.push(...wxProtocol.normalizeMessages([raw])); continue; }
                const text = String(raw || '').trim();
                if (text) parsed.push(...wxProtocol.normalizeMessages([{ type: 'text', content: text }]));
            }
            const messages = wxProtocol.applyStickerPolicy(parsed, tier);
            if (messages.length > 1 || messages.some(message => message.type === 'voice_request')) throw new Error('RP 主动微信每轮只发送一条文字或图片');
            if (!messages.length) return;
            const controller = new AbortController();
            __s.wechatAbortController = controller;
            const signal = controller.signal;
            const scopeId = wechatScopeId();
            const timeline = wechatTimeline.value;
            isWechatGenerating.value = true;
            try {
                const timed = resolveWechatReplyTimes(messages);
                const prepared = __s.prepareWechatReplyMedia ? await __s.prepareWechatReplyMedia(timed, signal) : timed;
                if (signal.aborted || wechatScopeId() !== scopeId) return;
                wechatTyping.value = true;
                wechatStatusText.value = '对方正在输入…';
                await playWechatReply(prepared, signal, scopeId);
            } finally {
                if (__s.wechatAbortController === controller) {
                    __s.wechatAbortController = null;
                    wechatTyping.value = false;
                    wechatStatusText.value = '';
                    isWechatGenerating.value = false;
                }
                await saveWechatTimelineNow(scopeId, timeline).catch(() => {});
            }
        };

        /**
         * 整轮 RP（含工具续写）结束后调用：把队列里的微信消息补进时间线并弹出面板。
         * 弹面板复用 openWechat —— 它内含载入/补齐 RP 历史/对账，保证 RP 与微信两条流
         * 对齐后才播放，消息落点不会错。
         */
        const flushActiveWechatMessages = async () => {
            const pending = __s.pendingActiveWechatMessages.splice(0, __s.pendingActiveWechatMessages.length);
            if (!pending.length) return;
            await openWechat();
            if (!showWechatPanel.value) return;
            await playActiveWechatMessages(pending);
        };
        __s.flushActiveWechatMessages = flushActiveWechatMessages;

        // ---- 展示用：日期分隔 + 时间 ----
        const formatWechatDayLabel = ts => wxTime.format(ts);
        const wechatDisplayItems = computed(() => {
            const items = [];
            let lastTs = null;
            const visible = wechatTimeline.value.filter(item => item.channel === 'wechat').slice(-wechatDisplayLimit.value);
            for (const item of visible) {
                if (item.channel !== 'wechat') continue;
                if (item.role === 'system') {
                    items.push({ kind: 'system', id: item.id, content: item.content });
                    continue;
                }
                const time = wxTime.itemTime(item);
                const newGroup = wxTime.valid(item.storyAt) ? !wxTime.sameMinute(time, lastTs)
                    : lastTs === null || Math.abs(time - lastTs) >= 5 * 60000
                        || wxTime.format(time).slice(0, 10) !== wxTime.format(lastTs).slice(0, 10);
                if (time !== null && newGroup) {
                    items.push({ kind: 'day', id: `day-${item.id}`, label: formatWechatDayLabel(time) });
                }
                lastTs = time;
                items.push({
                    kind: 'message',
                    id: item.id,
                    source: item,
                    role: item.role,
                    type: item.type,
                    content: item.content,
                    timeLabel: wxTime.format(time, true),
                    media: item.media,
                    voice: item.voice,
                    document: item.document,
                    imageUrl: item.type === 'image' ? (item.media?.assetId ? __s.wechatMediaUrls?.[item.media.assetId] || '' : item.content) : '',
                    // 命中表情包库则带上图，前端据此渲染成图；未命中为 null，回退文本。
                    stickerImage: item.type === 'sticker' ? item.stickerImage || stickerImageOf(item.content) : null
                });
            }
            return items;
        });
        __s.wechatDisplayItems = wechatDisplayItems;

        // ---- 角色切换 / 分支切换时重载 ----
        //
        // 内存里的时间线属于切走前的 scope，必须一并作废：面板关着时 appendWechatDigestToMessages
        // 仍会读它，不作废就会把上一个角色（或上一条分支）的微信记录带进当前 RP 上下文。
        const invalidateWechatTimelineScope = () => {
            endWechatSelection();
            resetWechatSendTime();
            stopWechatGeneration();
            __s.invalidateWechatMedia?.();
            loadedWechatScopeId.value = null;
            if (!showWechatPanel.value) wechatTimeline.value = [];
        };
        watch(() => showWechatPanel.value, open => { if (!open) endWechatSelection(); });
        watch(() => __s.currentCharacter.value?.uuid, () => {
            // 换了角色，之前的「不再提示」不再适用（不同角色可能想开也可能不想开）。
            wechatActiveToolNoticeDismissed.value = false;
            invalidateWechatTimelineScope();
            if (showWechatPanel.value) openWechat();
        });
        watch(() => __s.activeStoryBranchId.value, () => {
            invalidateWechatTimelineScope();
            if (showWechatPanel.value) openWechat();
        });
    };
})();
