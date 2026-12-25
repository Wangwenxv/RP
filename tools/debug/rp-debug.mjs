#!/usr/bin/env node
// 读取 RP-Hub 导出的调试轨迹 JSON：inspect 看一轮的全部请求/返回；replay 用真实 API 复跑或改最后一条用户消息再试。
// 凭据只从 --api-key 或环境变量 RP_DEBUG_API_KEY / RP_TEST_API_KEY 读取，不写入输出报告。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TRACE_FORMAT = 'rp-hub-debug-trace';
const USAGE = `RP-Hub 调试轨迹工具

用法：
  node tools/debug/rp-debug.mjs inspect <调试包.json> [选项]
  node tools/debug/rp-debug.mjs replay  <调试包.json> [选项]

inspect 选项：
  --turn <last|序号|turnId>     选择轮次，默认 last（1 起）
  --call <序号|last|callId|标签片段>  选择该轮中的请求，默认 1（RP 主回复）
  --messages                    打印所选请求的 messages 明细（默认只打印概览）
  --raw                         打印响应原始文本（可能很长）
  --json                        输出所选数据的 JSON，而不是文本概览

replay 选项：
  --turn <...> / --call <...>   选择要复跑的那笔请求（默认最后一轮的第 1 笔）
  --replace-last-user <文本|@文件>  替换最后一条 user 消息（保留图片等非文本部分）
  --append-user <文本|@文件>    在末尾追加一条 user 消息
  --model <id>                  覆盖模型
  --temperature <n>             覆盖温度
  --max-tokens <n>              覆盖 max_tokens
  --reasoning-effort <value>    覆盖 reasoning_effort（none/low/medium/high/max）
  --url <完整地址>              覆盖请求地址（默认用调试包里记录的地址）
  --base-url <根地址>           用根地址拼 /v1/chat/completions（支持带 /v1）
  --api-key <key>               覆盖密钥（也可用 RP_DEBUG_API_KEY / RP_TEST_API_KEY）
  --api-key-file <文件>         从文件读取密钥（首尾空白会去掉，避免把密钥写进命令历史）
  --stream                      按流式请求并解析 SSE（默认强制 stream:false，便于稳定对比）
  --times <n>                   连续复跑 n 次，默认 1
  --tool-loop                   响应含工具调用时，用调试包里记录的工具结果续写
  --max-tool-rounds <n>         工具续写轮数上限，默认 3
  --out <目录>                  报告输出目录，默认 tmp/debug-replay
  --timeout <ms>                单次请求超时，默认 180000
  --json                        只输出最终 JSON 报告

示例：
  node tools/debug/rp-debug.mjs inspect 苏祈雪-20261224.json
  node tools/debug/rp-debug.mjs inspect 苏祈雪-20261224.json --call 1 --messages
  RP_DEBUG_API_KEY=sk-xxx node tools/debug/rp-debug.mjs replay 苏祈雪-20261224.json --replace-last-user "我推开门" --times 3
  RP_DEBUG_API_KEY=sk-xxx node tools/debug/rp-debug.mjs replay 苏祈雪-20261224.json --tool-loop --model qwen3.7-plus
`;

function parseArgv(argv) {
    const args = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (token === '--') { args._.push(...argv.slice(i + 1)); break; }
        if (!token.startsWith('--')) { args._.push(token); continue; }
        const body = token.slice(2);
        const eq = body.indexOf('=');
        if (eq >= 0) { args[body.slice(0, eq)] = body.slice(eq + 1); continue; }
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) { args[body] = next; i++; }
        else args[body] = true;
    }
    return args;
}
const boolArg = (value) => value === true || value === 'true' || value === '1';
const clone = value => JSON.parse(JSON.stringify(value));
const fmtMs = (value) => {
    if (!Number.isFinite(value)) return '--';
    if (value < 1000) return `${Math.round(value)}ms`;
    return `${(value / 1000).toFixed(1)}s`;
};
const preview = (text, max = 120) => {
    const normalized = String(text ?? '').replace(/\s+/g, ' ').trim();
    return normalized.length > max ? normalized.slice(0, max) + '…' : normalized;
};
const contentText = (content) => {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part?.type === 'text' ? part.text || '' : '')).join('');
    return '';
};

async function loadTrace(file) {
    if (!file) throw new Error('缺少调试包路径，运行 --help 查看用法');
    const raw = await fs.readFile(file, 'utf8');
    const data = JSON.parse(raw);
    if (data?.format !== TRACE_FORMAT) throw new Error(`不是 RP-Hub 调试轨迹文件（format=${data?.format ?? 'missing'}）`);
    if (!Array.isArray(data.turns) || !data.turns.length) throw new Error('调试包中没有轮次');
    return data;
}
function selectTurn(trace, spec) {
    const turns = trace.turns;
    if (!spec || spec === 'last') return turns[turns.length - 1];
    if (/^\d+$/.test(String(spec))) {
        const index = Number(spec);
        if (index >= 1 && index <= turns.length) return turns[index - 1];
        throw new Error(`轮次序号超出范围（1–${turns.length}）：${spec}`);
    }
    const found = turns.find(turn => turn.turnId === spec) || [...turns].reverse().find(turn => String(turn.turnId).includes(String(spec)));
    if (!found) throw new Error(`找不到轮次：${spec}`);
    return found;
}
function selectCall(turn, spec) {
    const calls = turn.calls || [];
    if (!calls.length) throw new Error('该轮没有模型请求记录');
    if (!spec) return calls[0];
    if (spec === 'last') return calls[calls.length - 1];
    if (/^\d+$/.test(String(spec))) {
        const index = Number(spec);
        if (index >= 1 && index <= calls.length) return calls[index - 1];
        throw new Error(`请求序号超出范围（1–${calls.length}）：${spec}`);
    }
    const found = calls.find(call => call.callId === spec)
        || calls.find(call => String(call.requestLabel || '').includes(String(spec)));
    if (!found) throw new Error(`找不到请求：${spec}`);
    return found;
}

function summarizeMessages(messages) {
    const counts = {};
    for (const message of Array.isArray(messages) ? messages : []) {
        const role = message?.role || 'unknown';
        counts[role] = (counts[role] || 0) + 1;
    }
    return Object.entries(counts).map(([role, count]) => `${role}×${count}`).join(' ') || '无';
}
function messageSummaryLine(message, index) {
    const role = message?.role || 'unknown';
    const name = message?.name ? `[${message.name}]` : '';
    const text = contentText(message?.content);
    const imageCount = Array.isArray(message?.content) ? message.content.filter(part => part?.type === 'image_url').length : 0;
    const toolCalls = (message?.tool_calls || []).map(call => call?.function?.name || call?.name || 'tool').join(',');
    const extras = [
        text ? `${text.length}字` : '',
        imageCount ? `图×${imageCount}` : '',
        toolCalls ? `tool_calls=[${toolCalls}]` : '',
        message?.tool_call_id ? `tool_call_id=${message.tool_call_id}` : ''
    ].filter(Boolean).join(' · ');
    return `  #${index + 1} ${role}${name} · ${extras || '空'}\n      ${preview(text, 180)}`;
}
function responseSummary(response) {
    if (!response) return '（无返回记录）';
    const usage = response.usage ? JSON.stringify(response.usage) : '无';
    const toolCalls = (response.toolCalls || []).map(call => ({
        id: call.id,
        name: call.name,
        argumentsPreview: preview(call.arguments, 120)
    }));
    return [
        `思考 ${String(response.reasoning || '').length} 字`,
        `正文 ${String(response.content || '').length} 字`,
        `finish=${response.finishReason ?? 'null'}`,
        `usage=${usage}`,
        response.toolCalls?.length ? `tool_calls=${JSON.stringify(toolCalls)}` : ''
    ].filter(Boolean).join(' · ');
}

function inspectTrace(trace, file, args) {
    if (boolArg(args.json)) {
        const selectedTurn = selectTurn(trace, args.turn);
        const selectedCall = args.call !== undefined ? selectCall(selectedTurn, args.call) : null;
        const output = selectedCall
            ? { file, turn: selectedTurn, call: selectedCall }
            : { file, turn: selectedTurn };
        console.log(JSON.stringify(output, null, 2));
        return;
    }
    const lines = [];
    lines.push(`调试包: ${file}`);
    lines.push(`导出时间: ${trace.exportedAt || '未知'} · 轮次数: ${trace.summary?.turnCount ?? trace.turns.length} · 含图片: ${trace.includesImages ? '是' : '否'}`);
    if (trace.notes?.length) trace.notes.forEach(note => lines.push(`提示: ${note}`));
    const onlyCall = args.call !== undefined;
    const selectedTurn = selectTurn(trace, args.turn);
    if (trace.turns.length > 1) {
        lines.push('');
        lines.push(`轮次目录（${trace.turns.length}）：`);
        trace.turns.forEach((turn, index) => {
            const marker = turn === selectedTurn ? '  ← 当前查看' : '';
            lines.push(`  ${index + 1}. ${turn.kind || 'rp'} · ${turn.label || ''} · ${turn.status || 'unknown'} · ${fmtMs(turn.durationMs)} · 请求 ${turn.calls?.length || 0} 笔 · 工具 ${turn.tools?.length || 0} 次${marker}`);
        });
    }
    const displayTurns = [selectedTurn];
    for (const turn of displayTurns) {
        const turnIndex = trace.turns.indexOf(turn) + 1;
        lines.push('');
        lines.push(`=== 轮次 ${turnIndex}/${trace.turns.length} · ${turn.kind || 'rp'} · ${turn.label || ''} · ${turn.status || 'unknown'} · 耗时 ${fmtMs(turn.durationMs)} · 请求 ${turn.calls?.length || 0} 笔 · 工具 ${turn.tools?.length || 0} 次 ===`);
        lines.push(`开始于: ${turn.startedAt ? new Date(turn.startedAt).toISOString() : '未知'} · turnId=${turn.turnId}`);
        const calls = onlyCall ? [selectCall(turn, args.call)] : (turn.calls || []);
        for (const call of calls) {
            const callIndex = (turn.calls || []).indexOf(call) + 1;
            lines.push('');
            lines.push(`  [请求 #${callIndex}] ${call.requestLabel || call.requestType || 'chat'} · 尝试${call.attempt || 1} · 模型 ${call.request?.body?.model || call.request?.model || '未知'} · ${call.status} · ${fmtMs(call.durationMs)}`);
            if (call.error) lines.push(`    错误: ${call.error.name}: ${call.error.message}`);
            const body = call.request?.body;
            if (body) {
                const params = [
                    `stream=${!!body.stream}`,
                    `temperature=${body.temperature ?? '默认'}`,
                    body.max_tokens ? `max_tokens=${body.max_tokens}` : '',
                    body.reasoning_effort ? `reasoning_effort=${body.reasoning_effort}` : '',
                    body.tool_choice ? `tool_choice=${JSON.stringify(body.tool_choice)}` : ''
                ].filter(Boolean).join(' · ');
                const toolNames = (body.tools || []).map(tool => tool?.function?.name).filter(Boolean);
                const imageCount = (body.messages || []).reduce((sum, message) => sum + (Array.isArray(message?.content) ? message.content.filter(part => part?.type === 'image_url').length : 0), 0);
                const textChars = (body.messages || []).reduce((sum, message) => sum + contentText(message?.content).length, 0);
                lines.push(`    参数: ${params}`);
                lines.push(`    请求: ${(body.messages || []).length} 条消息（${summarizeMessages(body.messages)}）· ${textChars} 字 · 图片 ${imageCount} · 工具 [${toolNames.join(', ')}]`);
                if (call.request?.lastUser) {
                    lines.push(`    最后用户输入: ${call.request.lastUser.name || ''}（${call.request.lastUser.characters}字）: ${preview(call.request.lastUser.preview, 200)}`);
                }
                if (call.url) lines.push(`    地址: ${call.url}`);
            }
            if (call.response) {
                lines.push(`    返回: ${responseSummary(call.response)}`);
                if (call.response.reasoning) {
                    lines.push('    --- 思考 ---');
                    lines.push(String(call.response.reasoning).split('\n').map(line => '    ' + line).join('\n'));
                }
                if (call.response.content) {
                    lines.push('    --- 正文 ---');
                    lines.push(String(call.response.content).split('\n').map(line => '    ' + line).join('\n'));
                }
                if (call.response.toolCalls?.length) {
                    lines.push('    --- 工具调用 ---');
                    for (const toolCall of call.response.toolCalls) {
                        lines.push(`    - ${toolCall.name}(${toolCall.arguments}) [id=${toolCall.id}]`);
                    }
                }
                if (boolArg(args.raw) && call.response.raw) {
                    lines.push('    --- 原始响应 ---');
                    lines.push(String(call.response.raw).split('\n').map(line => '    ' + line).join('\n'));
                }
            }
            if (boolArg(args.messages) && body?.messages) {
                lines.push('    --- messages 明细 ---');
                body.messages.forEach((message, index) => {
                    lines.push(messageSummaryLine(message, index));
                    if (message?.content) {
                        const text = contentText(message.content);
                        if (text) lines.push(text.split('\n').map(line => '      ' + line).join('\n'));
                        if (Array.isArray(message.content)) {
                            for (const part of message.content) {
                                if (part?.type === 'image_url') {
                                    const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
                                    lines.push(`      [image_url] ${preview(url, 120)}`);
                                }
                            }
                        }
                    }
                });
            }
        }
        if (!onlyCall && turn.tools?.length) {
            lines.push('');
            lines.push('  --- 工具执行 ---');
            for (const tool of turn.tools) {
                const resultText = tool.result === undefined ? '' : JSON.stringify(tool.result);
                lines.push(`  - ${tool.name} · ${tool.status} · ${fmtMs(tool.durationMs)} · args=${preview(JSON.stringify(tool.args), 160)} · 结果 ${resultText.length} 字符${tool.error ? ` · 错误=${tool.error}` : ''}`);
            }
        }
    }
    if (!onlyCall && !args.turn) {
        lines.push('');
        lines.push(`（共 ${trace.turns.length} 轮，当前详看最后一轮；用 --turn 序号 切换轮次，--call 序号 选择请求，--messages 查看完整上下文，--json 输出原始数据。）`);
    }
    console.log(lines.join('\n'));
}

function readTextArg(value) {
    if (typeof value !== 'string') return Promise.resolve('');
    if (value.startsWith('@')) return fs.readFile(path.resolve(value.slice(1)), 'utf8');
    return Promise.resolve(value);
}
function replaceLastUserMessage(messages, text) {
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index];
        if (message?.role !== 'user') continue;
        if (typeof message.content === 'string') {
            message.content = text;
        } else if (Array.isArray(message.content)) {
            const nonText = message.content.filter(part => part?.type !== 'text');
            message.content = [{ type: 'text', text }, ...nonText];
        } else {
            message.content = text;
        }
        return index;
    }
    messages.push({ role: 'user', content: text });
    return messages.length - 1;
}
function resolveEndpoint(args, call) {
    if (args.url) return String(args.url);
    if (args['base-url']) {
        const base = String(args['base-url']).replace(/\/+$/, '');
        if (/\/chat\/completions$/i.test(base)) return base;
        return /\/v1$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`;
    }
    if (call.url) return call.url;
    throw new Error('调试包里没有请求地址，请用 --url 或 --base-url 指定');
}
function parseMessageContent(value) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
        return value.map(part => typeof part === 'string' ? part : (part?.type === 'text' ? part.text || '' : '')).join('');
    }
    return value == null ? '' : String(value);
}
function parseNonStreamPayload(data) {
    const choice = data?.choices?.[0] || {};
    const message = choice.message || {};
    const reasoning = message.reasoning_content ?? message.reasoning ?? message.thinking ?? '';
    return {
        content: parseMessageContent(message.content),
        reasoning: typeof reasoning === 'string' ? reasoning : parseMessageContent(reasoning),
        toolCalls: (message.tool_calls || []).map(call => ({
            id: call.id || '',
            name: call.function?.name || call.name || '',
            arguments: call.function?.arguments ?? call.arguments ?? ''
        })),
        finishReason: choice.finish_reason ?? null,
        usage: data?.usage ?? null,
        raw: data
    };
}
function parseSsePayload(rawText) {
    const result = { content: '', reasoning: '', toolCalls: [], finishReason: null, usage: null, raw: null };
    const calls = new Map();
    let buffer = '';
    const handlePayload = (payload) => {
        if (!payload || payload.trim() === '[DONE]') return;
        let data;
        try { data = JSON.parse(payload); } catch (_) { return; }
        if (data.usage) result.usage = data.usage;
        const choice = data.choices?.[0] || {};
        if (choice.finish_reason) result.finishReason = choice.finish_reason;
        const delta = choice.delta || choice.message || {};
        if (delta.content != null) result.content += parseMessageContent(delta.content);
        const reasoning = delta.reasoning_content ?? delta.reasoning ?? delta.thinking ?? '';
        if (reasoning) result.reasoning += typeof reasoning === 'string' ? reasoning : parseMessageContent(reasoning);
        (delta.tool_calls || []).forEach((part, position) => {
            const index = part.index ?? position;
            let call = calls.get(index);
            if (!call) { call = { id: '', name: '', arguments: '' }; calls.set(index, call); }
            if (part.id) call.id = part.id;
            if (part.function?.name) call.name += part.function.name;
            if (part.function?.arguments) call.arguments += part.function.arguments;
        });
    };
    const dispatch = () => {
        if (!buffer.trim()) return false;
        const done = buffer.trim() === '[DONE]';
        handlePayload(buffer);
        buffer = '';
        return done;
    };
    for (const line of rawText.split(/\r?\n/)) {
        if (!line.trim()) { if (dispatch()) break; continue; }
        if (line.startsWith('data:')) buffer += (buffer ? '\n' : '') + line.slice(5).replace(/^ /, '');
    }
    dispatch();
    result.toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
    result.raw = rawText;
    return result;
}
async function sendChat({ url, apiKey, body, timeoutMs }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify(body),
            signal: controller.signal
        });
        const rawText = await response.text();
        if (!response.ok) throw new Error(`HTTP ${response.status}: ${rawText.slice(0, 1200)}`);
        const contentType = response.headers.get('content-type') || '';
        const parsed = (contentType.includes('text/event-stream') || /^\s*data:/.test(rawText)) && !/^\s*\{/.test(rawText)
            ? parseSsePayload(rawText)
            : parseNonStreamPayload(JSON.parse(rawText));
        return { ...parsed, status: response.status, elapsedMs: Date.now() - startedAt };
    } catch (error) {
        if (error.name === 'AbortError') throw new Error(`请求超时（${timeoutMs}ms）`);
        throw error;
    } finally {
        clearTimeout(timer);
    }
}
function findRecordedToolResult(turn, toolCall) {
    const records = Array.isArray(turn.tools) ? turn.tools : [];
    let match = records.find(record => record.toolCallId && record.toolCallId === toolCall.id && record.name === toolCall.name);
    if (!match) {
        let parsedArgs;
        try { parsedArgs = JSON.parse(toolCall.arguments); } catch (_) { parsedArgs = undefined; }
        match = records.find(record => record.name === toolCall.name
            && parsedArgs !== undefined && JSON.stringify(record.args) === JSON.stringify(parsedArgs));
        if (!match) match = records.find(record => record.name === toolCall.name);
    }
    if (!match) return null;
    if (match.result && typeof match.result === 'object' && match.result._truncated) return match.result;
    return match.result ?? { status: 'unavailable', reason: '记录中没有工具结果' };
}

function printReplayRun(run) {
    const lines = [];
    lines.push(`--- 第 ${run.run} 次复跑 ---`);
    if (run.error) {
        lines.push(`  失败：${run.error}`);
        return lines.join('\n');
    }
    const final = run.final || {};
    lines.push(`  耗时 ${fmtMs(run.elapsedMs)} · finish=${final.finishReason ?? 'null'} · usage=${final.usage ? JSON.stringify(final.usage) : '无'} · 轮数=${run.rounds.length}`);
    for (const round of run.rounds) {
        lines.push(`  [第 ${round.round + 1} 轮请求] 消息 ${round.requestMessages} 条 · ${fmtMs(round.elapsedMs)}`);
        if (round.toolResults?.length) {
            lines.push(`    工具结果: ${round.toolResults.map(item => `${item.name}(${item.source})`).join(', ')}`);
        }
    }
    if (final.reasoning) {
        lines.push('  [思考]');
        lines.push(String(final.reasoning).split('\n').map(line => '    ' + line).join('\n'));
    }
    if (final.content) {
        lines.push('  [正文]');
        lines.push(String(final.content).split('\n').map(line => '    ' + line).join('\n'));
    }
    const replyRound = run.rounds.find(round => round.replyContent);
    if (replyRound && replyRound.replyContent !== final.content) {
        lines.push('  [output_reply 正文]');
        lines.push(String(replyRound.replyContent).split('\n').map(line => '    ' + line).join('\n'));
    }
    if (final.toolCalls?.length) {
        lines.push('  [工具调用]');
        for (const toolCall of final.toolCalls) {
            lines.push(`    - ${toolCall.name}(${preview(toolCall.arguments, 600)}) [id=${toolCall.id}]`);
        }
    }
    return lines.join('\n');
}

async function replayTrace(trace, file, args) {
    const turn = selectTurn(trace, args.turn);
    const call = selectCall(turn, args.call);
    if (!call.request?.body) throw new Error('所选请求没有保存完整请求体（可能来自旧版调试包或仅摘要导出）');
    let apiKey = args['api-key'] || process.env.RP_DEBUG_API_KEY || process.env.RP_TEST_API_KEY;
    if (!apiKey && args['api-key-file']) {
        apiKey = (await fs.readFile(path.resolve(String(args['api-key-file'])), 'utf8')).trim();
    }
    if (!apiKey) throw new Error('缺少 API Key：请设置环境变量 RP_DEBUG_API_KEY（或 RP_TEST_API_KEY），或传 --api-key / --api-key-file');
    const url = resolveEndpoint(args, call);
    const timeoutMs = Number(args.timeout) || 180000;
    const bodyBase = clone(call.request.body);
    if (args.model) bodyBase.model = String(args.model);
    if (args.temperature !== undefined) bodyBase.temperature = Number(args.temperature);
    if (args['max-tokens'] !== undefined) bodyBase.max_tokens = Number(args['max-tokens']);
    if (args['reasoning-effort'] !== undefined) bodyBase.reasoning_effort = String(args['reasoning-effort']);
    if (args['replace-last-user'] !== undefined) {
        const text = await readTextArg(args['replace-last-user']);
        replaceLastUserMessage(bodyBase.messages, text);
    }
    if (args['append-user'] !== undefined) {
        const text = await readTextArg(args['append-user']);
        bodyBase.messages.push({ role: 'user', content: text });
    }
    bodyBase.stream = boolArg(args.stream);
    if (bodyBase.stream) bodyBase.stream_options = { include_usage: true };
    else delete bodyBase.stream_options;

    const times = Math.max(1, Math.min(20, Number(args.times) || 1));
    const maxToolRounds = boolArg(args['tool-loop']) ? Math.max(0, Number(args['max-tool-rounds'] ?? 3)) : 0;
    const outDir = path.resolve(args.out || 'tmp/debug-replay');
    await fs.mkdir(outDir, { recursive: true });
    const reports = [];
    if (!boolArg(args.json)) {
        console.log(`复跑 ${path.basename(file)} · 轮次 ${trace.turns.indexOf(turn) + 1}/${trace.turns.length} · 请求 ${(turn.calls || []).indexOf(call) + 1}/${(turn.calls || []).length} · ${call.requestLabel || 'chat'}`);
        console.log(`模型: ${bodyBase.model} · 地址: ${url} · 消息: ${bodyBase.messages.length} 条 · 流式: ${bodyBase.stream} · 次数: ${times}${maxToolRounds ? ` · 工具续写≤${maxToolRounds}` : ''}`);
        if (args['replace-last-user'] !== undefined) console.log(`已替换最后一条用户消息: ${preview(await readTextArg(args['replace-last-user']), 200)}`);
        if (args['append-user'] !== undefined) console.log(`已追加用户消息: ${preview(await readTextArg(args['append-user']), 200)}`);
    }
    for (let runIndex = 1; runIndex <= times; runIndex++) {
        const body = clone(bodyBase);
        const rounds = [];
        let final = null;
        let error = null;
        const runStartedAt = Date.now();
        try {
            for (let round = 0; round <= maxToolRounds; round++) {
                const response = await sendChat({ url, apiKey, body, timeoutMs });
                const roundRecord = {
                    round,
                    requestMessages: body.messages.length,
                    elapsedMs: response.elapsedMs,
                    response: { ...response, raw: undefined }
                };
                rounds.push(roundRecord);
                final = response;
                const toolCalls = response.toolCalls || [];
                const replyCall = toolCalls.find(callItem => callItem.name === 'output_reply');
                if (replyCall) {
                    try {
                        const parsedArgs = JSON.parse(replyCall.arguments || '{}');
                        if (typeof parsedArgs.content === 'string') roundRecord.replyContent = parsedArgs.content;
                    } catch (_) { /* Report raw tool call when output_reply arguments are malformed. */ }
                }
                const businessCalls = toolCalls.filter(callItem => callItem.name !== 'output_reply');
                if (!maxToolRounds || !businessCalls.length || round === maxToolRounds) break;
                body.messages.push({
                    role: 'assistant',
                    content: response.content || null,
                    tool_calls: toolCalls.map(callItem => ({
                        id: callItem.id,
                        type: 'function',
                        function: { name: callItem.name, arguments: callItem.arguments }
                    }))
                });
                for (const toolCall of businessCalls) {
                    const recorded = findRecordedToolResult(turn, toolCall);
                    const toolContent = recorded === null
                        ? JSON.stringify({ status: 'unavailable', reason: '复跑未找到该工具调用的记录结果' })
                        : JSON.stringify(recorded);
                    body.messages.push({ role: 'tool', tool_call_id: toolCall.id, content: toolContent });
                    roundRecord.toolResults = [...(roundRecord.toolResults || []), {
                        toolCallId: toolCall.id,
                        name: toolCall.name,
                        source: recorded === null ? 'unavailable' : 'recorded'
                    }];
                }
            }
        } catch (runError) {
            error = String(runError?.message || runError);
            if (apiKey) error = error.split(apiKey).join('[REDACTED]');
        }
        const report = {
            format: 'rp-hub-debug-replay',
            version: 1,
            sourceTrace: path.resolve(file),
            turnId: turn.turnId,
            callId: call.callId,
            requestLabel: call.requestLabel,
            model: bodyBase.model,
            url: apiKey ? url.split(apiKey).join('[REDACTED]') : url,
            run: runIndex,
            ranAt: new Date().toISOString(),
            requestBody: bodyBase,
            rounds,
            final: final ? { ...final, raw: undefined } : null,
            error,
            elapsedMs: Date.now() - runStartedAt
        };
        const safeLabel = String(call.requestLabel || 'chat').replace(/[\\/:*?"<>|\s]+/g, '_');
        const reportPath = path.join(outDir, `${call.callId || 'call'}-${safeLabel}-run${runIndex}.json`);
        await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
        report.reportPath = reportPath;
        reports.push(report);
        if (!boolArg(args.json)) {
            console.log(printReplayRun({ run: runIndex, rounds, final, error, elapsedMs: report.elapsedMs }));
            console.log(`  报告已保存: ${reportPath}`);
        }
    }
    if (boolArg(args.json)) console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
    if (reports.some(report => report.error)) process.exitCode = 1;
}

async function main() {
    const args = parseArgv(process.argv.slice(2));
    if (boolArg(args.help) || args._.length === 0) { console.log(USAGE); return; }
    const [command, file] = args._;
    if (command === 'inspect') {
        const trace = await loadTrace(file);
        inspectTrace(trace, file, args);
        return;
    }
    if (command === 'replay') {
        const trace = await loadTrace(file);
        await replayTrace(trace, file, args);
        return;
    }
    throw new Error(`未知命令：${command}\n\n${USAGE}`);
}
main().catch(error => {
    console.error(`错误：${error?.message || error}`);
    process.exitCode = 1;
});
