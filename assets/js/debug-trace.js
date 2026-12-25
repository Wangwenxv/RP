// 结构化请求轨迹：把每轮 RP/微信/独立调用的真实请求体、思考/正文/工具调用与工具执行结果
// 收集成可导出给 AI 调试的 JSON。纯服务，不依赖 Vue/存储；未加载时应答为无操作。
(function () {
    const FORMAT = 'rp-hub-debug-trace';
    const VERSION = 1;
    const MAX_TURNS = 12;
    const MAX_CALLS_PER_TURN = 40;
    const MAX_TOOLS_PER_TURN = 80;
    const MAX_RAW_CHARS = 200000;
    const MAX_TOOL_RESULT_CHARS = 400000;
    const MAX_PREVIEW_CHARS = 160;

    const turns = [];
    const turnById = new Map();
    const callById = new Map();
    const listeners = new Set();
    let turnSequence = 0;
    let callSequence = 0;
    let activeTurnId = null;

    const now = () => Date.now();
    const emit = () => {
        for (const listener of listeners) {
            try { listener(); } catch (_) { /* UI refreshers must never affect capture. */ }
        }
    };
    const safeClone = (value) => {
        if (value === undefined) return undefined;
        try { return JSON.parse(JSON.stringify(value)); }
        catch (_) { return typeof value === 'string' ? value : String(value); }
    };
    const truncateText = (text, max = MAX_RAW_CHARS) => {
        if (typeof text !== 'string' || text.length <= max) return text;
        return text.slice(0, max) + `\n...[已截断，原长 ${text.length} 字符]`;
    };
    const sanitizeUrl = (url) => {
        const raw = String(url || '');
        if (!raw) return '';
        try {
            const parsed = new URL(raw);
            parsed.username = '';
            parsed.password = '';
            parsed.search = '';
            parsed.hash = '';
            return parsed.toString();
        } catch (_) {
            return raw.split('?')[0];
        }
    };
    const DATA_URL = /^data:([^;,]+)?(;base64)?,/i;
    const omitDataUrl = (value) => {
        const match = DATA_URL.exec(value);
        const mime = match?.[1] || 'unknown';
        const encoding = match?.[2] ? 'base64' : 'url-encoded';
        return `data:${mime};${encoding},<已省略 ${value.length} 字符>`;
    };
    const sanitizeContent = (content, includeImages) => {
        if (!Array.isArray(content)) return content;
        return content.map((part) => {
            if (!part || typeof part !== 'object') return part;
            if (part.type !== 'image_url' || includeImages) return part;
            const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
            if (typeof url !== 'string' || !DATA_URL.test(url)) return part;
            return {
                ...part,
                image_url: {
                    ...(part.image_url && typeof part.image_url === 'object' ? part.image_url : {}),
                    url: omitDataUrl(url),
                    _omitted: true
                }
            };
        });
    };
    const sanitizeMessages = (messages, includeImages) => {
        if (!Array.isArray(messages)) return messages;
        return messages.map((message) => {
            if (!message || typeof message !== 'object') return message;
            if (!Array.isArray(message.content) || includeImages) return message;
            return { ...message, content: sanitizeContent(message.content, false) };
        });
    };
    const countTextChars = (messages) => {
        if (!Array.isArray(messages)) return 0;
        return messages.reduce((sum, message) => {
            if (typeof message?.content === 'string') return sum + message.content.length;
            if (Array.isArray(message?.content)) {
                return sum + message.content.reduce((partSum, part) => partSum
                    + (part?.type === 'text' ? String(part.text || '').length : 0), 0);
            }
            return sum;
        }, 0);
    };
    const countImages = (messages) => {
        if (!Array.isArray(messages)) return 0;
        return messages.reduce((sum, message) => sum
            + (Array.isArray(message?.content) ? message.content.filter(part => part?.type === 'image_url').length : 0), 0);
    };
    const lastUserPreview = (messages) => {
        if (!Array.isArray(messages)) return null;
        for (let index = messages.length - 1; index >= 0; index--) {
            const message = messages[index];
            if (message?.role !== 'user') continue;
            const text = typeof message.content === 'string'
                ? message.content
                : (Array.isArray(message.content)
                    ? message.content.filter(part => part?.type === 'text').map(part => part.text || '').join('\n')
                    : '');
            const trimmed = String(text || '').trim();
            return {
                name: message.name || null,
                characters: trimmed.length,
                preview: trimmed.slice(0, MAX_PREVIEW_CHARS)
            };
        }
        return null;
    };
    const trimTurns = () => {
        while (turns.length > MAX_TURNS) {
            const removed = turns.shift();
            if (turnById.get(removed.turnId) === removed) turnById.delete(removed.turnId);
            for (const call of removed.calls) callById.delete(call.callId);
            if (activeTurnId === removed.turnId) activeTurnId = null;
        }
    };
    const pruneTurnContent = (turn) => {
        if (turn.calls.length > MAX_CALLS_PER_TURN) turn.calls = turn.calls.slice(-MAX_CALLS_PER_TURN);
        if (turn.tools.length > MAX_TOOLS_PER_TURN) turn.tools = turn.tools.slice(-MAX_TOOLS_PER_TURN);
    };
    const createTurn = (kind = 'standalone', meta = {}) => {
        const turn = {
            turnId: `turn-${now()}-${++turnSequence}`,
            sequence: turnSequence,
            kind,
            label: meta.label || kind,
            startedAt: now(),
            endedAt: null,
            status: 'in_progress',
            calls: [],
            tools: [],
            meta: safeClone(meta)
        };
        turns.push(turn);
        turnById.set(turn.turnId, turn);
        trimTurns();
        return turn;
    };

    const beginTurn = (kind = 'rp', meta = {}) => {
        const turn = createTurn(kind, meta);
        activeTurnId = turn.turnId;
        emit();
        return turn.turnId;
    };
    const finishTurn = (turnId, status = 'completed') => {
        const turn = turnId ? turnById.get(turnId) : null;
        if (turn) {
            turn.endedAt = now();
            turn.status = status;
            if (turn.startedAt) turn.durationMs = turn.endedAt - turn.startedAt;
        }
        if (!turnId || activeTurnId === turnId) activeTurnId = null;
        emit();
    };
    const getActiveTurnId = () => activeTurnId;

    const resolveTurn = (turnId, fallbackKind, fallbackMeta) => {
        if (turnId && turnById.has(turnId)) return turnById.get(turnId);
        if (activeTurnId && turnById.has(activeTurnId)) return turnById.get(activeTurnId);
        if (fallbackKind === 'standalone') {
            const last = turns[turns.length - 1];
            const label = fallbackMeta?.label || fallbackKind;
            // 独立请求（如前情提要重试）短时间内同标签归到同一轮，避免重试散成多轮。
            if (last && last.kind === 'standalone' && last.label === label && !last.endedAt
                && now() - last.startedAt < 10 * 60 * 1000) return last;
        }
        return createTurn(fallbackKind, fallbackMeta);
    };

    const startCall = ({ options = {}, body, attempt = 1 } = {}) => {
        if (!options.logRequest || !body || !Array.isArray(body.messages)) return null;
        try {
            const requestLabel = options.requestType || options.requestLabel || 'chat';
            const turn = resolveTurn(options.debugTurnId, 'standalone', { label: requestLabel });
            const call = {
                callId: options.requestDebugId || `call-${now()}-${++callSequence}`,
                sequence: ++callSequence,
                turnId: turn.turnId,
                requestLabel,
                requestType: options.requestType || null,
                attempt,
                url: sanitizeUrl(options.url),
                startedAt: now(),
                endedAt: null,
                durationMs: null,
                status: 'in_progress',
                error: null,
                request: {
                    model: body.model || null,
                    stream: !!body.stream,
                    temperature: body.temperature,
                    maxTokens: body.max_tokens ?? null,
                    reasoningEffort: body.reasoning_effort || null,
                    toolChoice: body.tool_choice ?? null,
                    parallelToolCalls: body.parallel_tool_calls ?? null,
                    toolNames: (body.tools || []).map(tool => tool?.function?.name).filter(Boolean),
                    messageCount: body.messages.length,
                    messageChars: countTextChars(body.messages),
                    imageCount: countImages(body.messages),
                    lastUser: lastUserPreview(body.messages),
                    body: safeClone(body)
                },
                response: null
            };
            turn.calls.push(call);
            callById.set(call.callId, call);
            pruneTurnContent(turn);
            emit();
            return {
                callId: call.callId,
                finish: (payload = {}) => {
                    try {
                        const target = callById.get(call.callId) || call;
                        const { result, failure, rawResponse, streamResponse, rawToolCalls,
                            receivedEventStream, payloadCount, firstPayloadMs, firstReasoningMs, endedAt } = payload;
                        const finishedAt = endedAt || now();
                        target.endedAt = finishedAt;
                        target.durationMs = finishedAt - target.startedAt;
                        if (failure) {
                            target.status = failure.name === 'AbortError' ? 'aborted' : 'failed';
                            target.error = { name: failure.name || 'Error', message: String(failure.message || failure) };
                        } else {
                            target.status = 'completed';
                            target.error = null;
                        }
                        const raw = typeof rawResponse === 'string' && rawResponse
                            ? rawResponse
                            : (streamResponse ? JSON.stringify(streamResponse) : '');
                        target.response = {
                            content: result?.content ?? '',
                            reasoning: result?.reasoning ?? '',
                            toolCalls: (Array.isArray(rawToolCalls) ? rawToolCalls : (result?.toolCalls || [])).map((call, index) => ({
                                index,
                                id: call?.id || '',
                                name: call?.function?.name || call?.name || '',
                                arguments: call?.function?.arguments ?? call?.arguments ?? ''
                            })),
                            finishReason: result?.finishReason ?? null,
                            usage: safeClone(result?.usage) ?? null,
                            isStream: !!result?.isStream,
                            receivedEventStream: !!receivedEventStream,
                            payloadCount: payloadCount || 0,
                            firstPayloadMs: firstPayloadMs ?? null,
                            firstReasoningMs: firstReasoningMs ?? null,
                            raw: truncateText(raw)
                        };
                        emit();
                    } catch (_) { /* Trace completion must never affect a request result. */ }
                }
            };
        } catch (_) {
            return null;
        }
    };

    const recordTool = (entry = {}) => {
        try {
            const turn = resolveTurn(entry.turnId, 'standalone', { label: `工具 ${entry.name || ''}`.trim() });
            const resultText = (() => {
                if (entry.result === undefined) return '';
                try { return JSON.stringify(entry.result); } catch (_) { return String(entry.result); }
            })();
            const record = {
                toolCallId: entry.toolCallId || '',
                name: entry.name || '',
                args: safeClone(entry.args),
                status: entry.status || (entry.error ? 'error' : 'ok'),
                error: entry.error || null,
                durationMs: Number.isFinite(entry.durationMs) ? entry.durationMs : null,
                imagePartsCount: entry.imagePartsCount || 0,
                resultCharacters: resultText.length,
                result: resultText.length > MAX_TOOL_RESULT_CHARS
                    ? { _truncated: true, preview: resultText.slice(0, MAX_TOOL_RESULT_CHARS) }
                    : safeClone(entry.result)
            };
            turn.tools.push(record);
            pruneTurnContent(turn);
            emit();
        } catch (_) { /* Tool trace failure must never break tool execution. */ }
    };

    const toolCallSummary = (toolCalls) => (Array.isArray(toolCalls) ? toolCalls : []).map(call => ({
        id: call.id || '',
        name: call.name || '',
        argumentsCharacters: String(call.arguments || '').length,
        argumentsPreview: String(call.arguments || '').slice(0, MAX_PREVIEW_CHARS)
    }));

    const summarizeCall = (call, index) => ({
        index,
        callId: call.callId,
        requestLabel: call.requestLabel,
        attempt: call.attempt,
        model: call.request?.model || null,
        status: call.status,
        durationMs: call.durationMs,
        messageCount: call.request?.messageCount ?? 0,
        messageChars: call.request?.messageChars ?? 0,
        imageCount: call.request?.imageCount ?? 0,
        toolNames: call.request?.toolNames || [],
        stream: !!call.request?.stream,
        temperature: call.request?.temperature ?? null,
        lastUser: call.request?.lastUser || null,
        response: call.response ? {
            contentCharacters: String(call.response.content || '').length,
            reasoningCharacters: String(call.response.reasoning || '').length,
            toolCalls: toolCallSummary(call.response.toolCalls),
            finishReason: call.response.finishReason,
            usage: call.response.usage,
            rawCharacters: String(call.response.raw || '').length
        } : null,
        error: call.error
    });

    const summarizeTurn = (turn) => {
        const endedAt = turn.endedAt || (turn.calls.length ? Math.max(...turn.calls.map(call => call.endedAt || call.startedAt)) : turn.startedAt);
        const failed = turn.calls.some(call => call.status === 'failed' || call.status === 'aborted');
        return {
            turnId: turn.turnId,
            kind: turn.kind,
            label: turn.label,
            status: turn.status === 'in_progress' && !failed && turn.calls.every(call => call.endedAt) && turn.calls.length
                ? 'completed' : (turn.status === 'in_progress' && failed ? 'failed' : turn.status),
            startedAt: turn.startedAt,
            endedAt: turn.endedAt || endedAt,
            durationMs: (turn.endedAt || endedAt) - turn.startedAt,
            callCount: turn.calls.length,
            toolCount: turn.tools.length,
            calls: turn.calls.map(summarizeCall),
            tools: turn.tools.map(tool => ({
                toolCallId: tool.toolCallId,
                name: tool.name,
                args: tool.args,
                status: tool.status,
                error: tool.error,
                durationMs: tool.durationMs,
                resultCharacters: tool.resultCharacters
            }))
        };
    };

    const selectTurns = ({ scope = 'last', turnId = null, turnsCount = 5, turnIds = null } = {}) => {
        if (Array.isArray(turnIds) && turnIds.length) {
            return turns.filter(turn => turnIds.includes(turn.turnId));
        }
        if (turnId) {
            const found = turnById.get(turnId);
            return found ? [found] : [];
        }
        if (scope === 'all') return [...turns];
        if (scope === 'recent') return turns.slice(-Math.max(1, Math.min(MAX_TURNS, Number(turnsCount) || 5)));
        return turns.length ? [turns[turns.length - 1]] : [];
    };

    const buildExport = ({ scope = 'last', turnId = null, turnsCount = 5, turnIds = null, includeImages = false } = {}) => {
        const selected = selectTurns({ scope, turnId, turnsCount, turnIds });
        const summaries = selected.map(summarizeTurn);
        const exportedTurns = selected.map((turn) => {
            const summary = summarizeTurn(turn);
            return {
                ...summary,
                calls: turn.calls.map((call, index) => ({
                    index: index + 1,
                    callId: call.callId,
                    requestLabel: call.requestLabel,
                    requestType: call.requestType,
                    attempt: call.attempt,
                    url: call.url,
                    startedAt: call.startedAt,
                    endedAt: call.endedAt,
                    durationMs: call.durationMs,
                    status: call.status,
                    error: call.error,
                    request: {
                        ...call.request,
                        body: call.request?.body ? {
                            ...call.request.body,
                            messages: sanitizeMessages(call.request.body.messages, includeImages)
                        } : null
                    },
                    response: call.response ? safeClone(call.response) : null
                })),
                tools: safeClone(turn.tools)
            };
        });
        return {
            format: FORMAT,
            version: VERSION,
            exportedAt: new Date().toISOString(),
            includesImages: !!includeImages,
            notes: [
                '包含实际发送到 /v1/chat/completions 的完整请求体（messages/tools/参数）与模型返回（思考、正文、工具调用、用量）。',
                '不包含 API Key、Authorization 或请求头；URL 已去掉查询参数。',
                includeImages ? '本次导出含图片 Base64 原数据，注意体积与隐私。' : '图片 Base64 默认已省略，仅保留占位；用「含图片」导出可保留原数据。'
            ],
            summary: {
                turnCount: summaries.length,
                turns: summaries
            },
            turns: exportedTurns
        };
    };

    const summary = () => {
        const latest = turns.length ? summarizeTurn(turns[turns.length - 1]) : null;
        return {
            turnCount: turns.length,
            latestTurn: latest
        };
    };
    const getTurns = () => turns.slice();
    const getLatestTurn = () => (turns.length ? turns[turns.length - 1] : null);
    const subscribe = (listener) => {
        if (typeof listener !== 'function') return () => {};
        listeners.add(listener);
        return () => listeners.delete(listener);
    };
    const clear = () => {
        turns.length = 0;
        turnById.clear();
        callById.clear();
        activeTurnId = null;
        emit();
    };

    window.RPHubDebugTrace = Object.freeze({
        FORMAT,
        VERSION,
        beginTurn,
        finishTurn,
        getActiveTurnId,
        startCall,
        recordTool,
        buildExport,
        summary,
        getTurns,
        getLatestTurn,
        subscribe,
        clear,
        sanitizeUrl,
        sanitizeMessages
    });
})();
