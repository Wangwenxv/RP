/**
 * RP-Hub 应用模块 38 · 角色手写日记按需检索（RP 侧工具适配）
 *
 * 与微信共用 window.RPHubCharacterMemory.toolDefinition / lookup：
 * - 只有当前角色绑定了角色记忆（characterMemory）时才向 RP 回合暴露 tool_search_character_memory。
 * - 每轮新用户输入重置去重；重复查询直接返回 duplicate，不设调用次数上限。
 * - 通过 getEnabledActiveTools / parseNativeActiveToolCall / buildActiveToolDefinitions 接入
 *   现有主动工具链，执行由 18-tools-ui 的 character_memory 分支调用。
 */
(function () {
    window.RPHubAppSections = window.RPHubAppSections || {};
    window.RPHubAppSections.characterMemoryTools = function (__s) {
        const memory = window.RPHubCharacterMemory;
        const definition = memory?.toolDefinition;
        const name = definition?.function?.name || 'tool_search_character_memory';
        const source = (character = __s.currentCharacter.value) => memory && character?.characterMemory
            && memory.normalize(character.characterMemory) ? character.characterMemory : null;
        __s.characterMemoryTools = () => definition && source() ? [definition] : [];

        const resetTurn = () => {
            __s.characterMemoryTurn = { queries: new Set(), calls: 0 };
            return __s.characterMemoryTurn;
        };
        __s.resetCharacterMemoryTurn = resetTurn;
        resetTurn();

        const resetHistory = __s.resetHistoryRetrievalBudget;
        __s.resetHistoryRetrievalBudget = () => {
            resetHistory?.();
            resetTurn();
        };
        const clearTransient = __s.clearStoryBranchTransientContext;
        __s.clearStoryBranchTransientContext = () => {
            clearTransient?.();
            resetTurn();
        };

        const parseQuery = raw => {
            let args;
            try {
                args = typeof raw === 'string' ? JSON.parse(raw) : raw;
            } catch (error) {
                throw new SyntaxError('工具参数不是完整有效的 JSON 对象');
            }
            const keys = args && typeof args === 'object' && !Array.isArray(args) ? Object.keys(args) : [];
            if (keys.length !== 1 || keys[0] !== 'query' || typeof args.query !== 'string') {
                throw new Error('日记检索需要一个 query 字符串');
            }
            const query = args.query.trim().replace(/\s+/g, ' ');
            if (query.length < 2 || query.length > 180) throw new Error('日记检索需要 2 到 180 字的具体线索');
            return query;
        };

        __s.executeCharacterMemoryTool = async (call, signal, turn = __s.characterMemoryTurn) => {
            const character = __s.currentCharacter.value;
            const memorySource = source(character);
            if (!memorySource) throw new Error('当前角色没有可检索的手写记忆');
            const characterId = character?.uuid;
            const assertActive = () => {
                if (signal?.aborted || __s.isConversationClearing?.value || __s.currentCharacter.value?.uuid !== characterId) {
                    throw new DOMException('会话已变化，旧检索作废', 'AbortError');
                }
            };
            assertActive();
            const query = parseQuery(call.function?.arguments);
            turn = turn || resetTurn();
            const key = query.toLowerCase();
            if (turn.queries.has(key)) {
                return { status: 'duplicate', query, entries: [], notice: '本轮已查过这些词，可用原结果或改用其他具体线索。' };
            }
            turn.queries.add(key);
            turn.calls += 1;
            const result = await memory.lookup(memorySource, query, __s.wechatClock?.value?.time);
            assertActive();
            return {
                ...result,
                query,
                notice: '条目只是检索候选。结合当前剧情和分支核对；查无可用记录只说明这次无法确认。'
            };
        };

        const enabled = __s.getEnabledActiveTools;
        __s.getEnabledActiveTools = () => [...__s.characterMemoryTools().map(def => ({
            id: def.function.name,
            callName: def.function.name,
            name: '查角色记忆',
            type: 'character_memory',
            enabled: true,
            description: def.function.description
        })), ...enabled()];

        const definitions = __s.buildActiveToolDefinitions;
        __s.buildActiveToolDefinitions = tools => [
            ...(tools.some(tool => tool.callName === name) ? [definition] : []),
            ...definitions(tools.filter(tool => tool.callName !== name))
        ];

        const parse = __s.parseNativeActiveToolCall;
        __s.parseNativeActiveToolCall = (call, tools) => {
            if (call.function.name !== name) return parse(call, tools);
            const tool = tools.find(item => item.callName === name);
            const result = { tool, callLabel: name, raw: call.function.arguments, reason: '', query: '' };
            try {
                if (!tool) throw new Error('角色日记工具未启用');
                result.query = parseQuery(call.function.arguments);
            } catch (error) {
                result.error = error.message;
            }
            return result;
        };

        const requireCall = __s.shouldRequireActiveToolCall;
        __s.shouldRequireActiveToolCall = tools => requireCall(tools.filter(tool => tool.callName !== name));

        const reminder = __s.getActiveToolInvocationReminder;
        __s.getActiveToolInvocationReminder = tools => {
            const others = tools.filter(tool => tool.callName !== name);
            if (others.length) return reminder(others);
            return tools.length
                ? '角色记忆按需检索：对方可能暗指过去、或对细节不确定时用 tool_search_character_memory 查；依据充分时直接继续，不强制调用。'
                : '';
        };

        const buildMemoryPrompt = range => {
            const from = String(range?.from || '').trim();
            const to = String(range?.to || '').trim();
            const span = [from, to].filter(Boolean).join(' 至 ');
            const scope = span ? `（${span}）` : '';
            const boundary = to
                ? `角色手写记忆 memory.md 只记录到 ${to}（剧情开场前的人生），此后的 RP/微信互动是剧情原文，不是手写记忆；前情提要和原文里最近提到的一次不代表第一次。`
                : '';
            return `【角色重要记忆｜tool_search_character_memory】角色在剧情开场以前的完整人生经历只写在角色手写记忆 memory.md${scope}：童年、家人、朋友、恋爱、初吻、第一次性经历、旧约定、去过的地方等都在里面。${boundary}玩家问起或暗指这些旧事（“第一次”“初吻”“小时候”“在一起多久”“以前”“还记得……”），或前情提要只提到较晚一次、与已知设定对不上时，必须先调用 tool_search_character_memory，用具体事件词＋地点/物件/感受/日期组合查询（例：“第一次 发生关系 痛 酒店”“初吻 湖边”“露营 看星星”）；查不到或缺结果就换同义词、去掉可能记错的地点再查，不要只凭前情提要推断，也不要把用 tool_search_history 搜到的较晚一次当作第一次。开场之后的互动原文才用历史原文工具。条目只是检索候选，结合当前剧情与分支核对；查无记录只说明这次未确认。`;
        };
        const prompt = __s.buildActiveToolSystemPrompt;
        __s.buildActiveToolSystemPrompt = tools => {
            const memoryTool = tools.find(tool => tool.callName === name);
            return [
                memoryTool ? buildMemoryPrompt(memoryTool.memoryRange) : '',
                tools.some(tool => tool.callName !== name) ? prompt(tools.filter(tool => tool.callName !== name)) : ''
            ].filter(Boolean).join('\n');
        };
    };
})();
