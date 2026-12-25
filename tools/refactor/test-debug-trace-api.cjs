const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const traceSource = fs.readFileSync(path.resolve(__dirname, '../../assets/js/debug-trace.js'), 'utf8');
const apiSource = fs.readFileSync(path.resolve(__dirname, '../../assets/js/api-utils.js'), 'utf8');

function harness(respond) {
  const requests = [];
  const logs = [];
  const c = vm.createContext({
    window: {
      RPHubUtils: {
        extractApiErrorMessage: data => data?.error?.message,
        formatApiErrorMessage: status => 'HTTP ' + status,
        getApiUsagePayload: data => data?.usage
      },
      RPHubCardUtils: {
        extractNativeReasoning: value => value?.reasoning_content || value?.reasoning || '',
        isNativeReasoningPart: () => false
      }
    },
    AbortController, setTimeout, clearTimeout, setInterval, clearInterval, TextDecoder, URL,
    console: { info: (...args) => logs.push(args) },
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      const response = await respond?.(requests.length);
      if (response instanceof Response) return response;
      return new Response(JSON.stringify(response || { choices: [{ message: { content: '好的' }, finish_reason: 'stop' }] }), { headers: { 'Content-Type': 'application/json' } });
    }
  });
  vm.runInContext(traceSource, c);
  vm.runInContext(apiSource, c);
  return { c, api: c.window.RPHubApiClient, trace: c.window.RPHubDebugTrace, requests, logs };
}
const options = (extra = {}) => ({
  url: 'https://mock.local/v1/chat/completions', apiKey: 'fixture-secret', model: 'mock-model',
  temperature: 0.7, logRequest: true, requestType: 'RP 主回复',
  messages: [{ role: 'system', content: '系统' }, { role: 'user', content: '你好' }], ...extra
});
function sse(events, done = true) {
  const bytes = new TextEncoder().encode(events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('') + (done ? 'data: [DONE]\r\n\r\n' : ''));
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += 9) controller.enqueue(bytes.slice(i, i + 9));
    controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
}

test('请求层把真实请求体和流式思考/正文/工具调用写入轨迹，不含密钥与图片原数据', async () => {
  const h = harness(() => sse([
    { choices: [{ delta: { role: 'assistant', reasoning_content: '先看看' } }] },
    { choices: [{ delta: { reasoning_content: '地图。', tool_calls: [{ index: 0, id: 'geo-1', type: 'function', function: { name: 'tool_geo', arguments: '{"query":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"图书馆"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 12, completion_tokens: 3 } }
  ]));
  const turnId = h.trace.beginTurn('rp', { label: 'RP 回合' });
  const result = await h.api.requestChatCompletion({ ...options(), stream: true, debugTurnId: turnId });
  h.trace.finishTurn(turnId, 'completed');
  assert.equal(result.reasoning, '先看看地图。');
  assert.deepEqual(JSON.parse(JSON.stringify(result.toolCalls.map(call => call.function.name))), ['tool_geo']);
  const exported = h.trace.buildExport({ scope: 'last' });
  const call = exported.turns[0].calls[0];
  assert.equal(call.requestLabel, 'RP 主回复');
  assert.equal(call.status, 'completed');
  assert.equal(call.request.body.model, 'mock-model');
  assert.deepEqual(JSON.parse(JSON.stringify(call.request.body.messages)), h.requests[0].body.messages);
  assert.equal(call.request.body.tools, undefined);
  assert.equal(call.response.reasoning, '先看看地图。');
  assert.equal(call.response.finishReason, 'tool_calls');
  assert.equal(call.response.usage.prompt_tokens, 12);
  assert.equal(call.response.toolCalls[0].name, 'tool_geo');
  assert.equal(call.response.toolCalls[0].arguments, '{"query":"图书馆"}');
  assert.ok(!JSON.stringify(exported).includes('fixture-secret'));
});

test('HTTP 失败写入失败状态与错误；关闭 logRequest 不记录；重试分笔记录', async () => {
  const failing = harness(() => ({ error: { message: '额度不足' } }));
  await assert.rejects(failing.api.requestChatCompletion(options()), /额度不足/);
  const failedCall = failing.trace.buildExport({ scope: 'last' }).turns[0].calls[0];
  assert.equal(failedCall.status, 'failed');
  assert.match(failedCall.error.message, /额度不足/);

  const off = harness();
  await off.api.requestChatCompletion(options({ logRequest: false }));
  assert.equal(off.trace.summary().turnCount, 0);

  const retried = harness(count => ({ choices: [{ message: { content: count === 1 ? '' : '成功' }, finish_reason: 'stop' }] }));
  await retried.api.requestChatCompletion(options({ replyInTool: true }));
  const calls = retried.trace.buildExport({ scope: 'last' }).turns[0].calls;
  assert.equal(calls.length, 2);
  assert.equal(calls[0].attempt, 1);
  assert.equal(calls[1].attempt, 2);
  assert.equal(calls[1].status, 'completed');
});
