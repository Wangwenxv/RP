const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.resolve(__dirname, '../../assets/js/debug-trace.js'), 'utf8');
function harness() {
  const c = vm.createContext({ window: {}, URL, console });
  vm.runInContext(source, c);
  return c.window.RPHubDebugTrace;
}
const chatOptions = (extra = {}) => ({
  logRequest: true, logResponse: true, url: 'https://user:secret@api.example.com/v1/chat/completions?key=abc', apiKey: 'fixture-secret',
  requestType: 'RP 主回复', requestDebugId: extra.requestDebugId || 'request-1', ...extra
});
const chatBody = () => ({
  model: 'mock-model', temperature: 1, stream: true, messages: [
    { role: 'system', content: '系统提示' },
    { role: 'user', content: [{ type: 'text', text: '看看这张图' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }
  ], tools: [{ type: 'function', function: { name: 'tool_geo', parameters: {} } }]
});
const okResult = (extra = {}) => ({
  content: '正文', reasoning: '思考', toolCalls: [], finishReason: 'stop', usage: { prompt_tokens: 10, completion_tokens: 5 }, isStream: true, ...extra
});

test('按轮次记录请求/返回，导出省略图片与密钥且保留事件快照', () => {
  const trace = harness();
  let changes = 0;
  trace.subscribe(() => { changes++; });
  const turnId = trace.beginTurn('rp', { label: 'RP 回合' });
  const options = chatOptions();
  const body = chatBody();
  const handle = trace.startCall({ options, body });
  assert.ok(handle);
  // 请求开后就编辑原对象，不影响已采集快照。
  body.messages[0].content = '后来改的';
  handle.finish({ result: okResult(), rawResponse: '{"raw":"body"}', rawToolCalls: [], receivedEventStream: true, payloadCount: 2, firstPayloadMs: 50, firstReasoningMs: 80 });
  trace.recordTool({ toolCallId: 'call-x', name: 'tool_geo', args: { query: '图书馆' }, status: 'ok', result: { results: ['a'] }, durationMs: 12 });
  trace.finishTurn(turnId, 'completed');
  assert.ok(changes >= 4);

  const exported = trace.buildExport({ scope: 'last' });
  assert.equal(exported.format, 'rp-hub-debug-trace');
  assert.equal(exported.includesImages, false);
  assert.equal(exported.turns.length, 1);
  const turn = exported.turns[0];
  assert.equal(turn.kind, 'rp');
  assert.equal(turn.status, 'completed');
  assert.equal(turn.calls.length, 1);
  const call = turn.calls[0];
  assert.equal(call.requestLabel, 'RP 主回复');
  assert.equal(call.url, 'https://api.example.com/v1/chat/completions');
  assert.equal(call.request.body.messages[0].content, '系统提示');
  const imagePart = call.request.body.messages[1].content[1];
  assert.match(imagePart.image_url.url, /<已省略 \d+ 字符>/);
  assert.equal(imagePart.image_url._omitted, true);
  assert.equal(call.response.content, '正文');
  assert.equal(call.response.reasoning, '思考');
  assert.equal(call.response.usage.prompt_tokens, 10);
  assert.equal(call.response.raw, '{"raw":"body"}');
  assert.equal(turn.tools.length, 1);
  assert.equal(turn.tools[0].name, 'tool_geo');
  assert.equal(exported.summary.turns[0].calls[0].response.reasoningCharacters, 2);
  const json = JSON.stringify(exported);
  assert.ok(!json.includes('fixture-secret'));
  assert.ok(!json.includes('secret@'));

  const withImages = trace.buildExport({ scope: 'last', includeImages: true });
  assert.equal(withImages.turns[0].calls[0].request.body.messages[1].content[1].image_url.url, 'data:image/png;base64,AAAA');
});

test('工具续写沿用当前轮次；独立请求各成一轮；失败与重试分别记录', () => {
  const trace = harness();
  const turnId = trace.beginTurn('rp', { label: 'RP 回合' });
  trace.startCall({ options: chatOptions({ requestDebugId: 'call-1', requestType: 'RP 主回复' }), body: chatBody() }).finish({ result: okResult({ toolCalls: [{ id: 't1', function: { name: 'tool_geo', arguments: '{}' } }] }) });
  trace.finishTurn(turnId, 'completed');
  // 没有活动轮次时自动创建独立轮，并保留两次尝试。
  const first = trace.startCall({ options: chatOptions({ requestDebugId: 'call-2', requestType: 'RP/微信前情提要' }), body: chatBody() });
  first.finish({ failure: Object.assign(new Error('空回'), { name: 'Error' }) });
  const second = trace.startCall({ options: chatOptions({ requestDebugId: 'call-3', requestType: 'RP/微信前情提要' }), body: chatBody() });
  second.finish({ result: okResult() });
  const exported = trace.buildExport({ scope: 'all' });
  assert.equal(exported.turns.length, 2);
  assert.equal(exported.turns[0].calls.length, 1);
  assert.equal(exported.turns[1].calls.length, 2);
  assert.equal(exported.turns[1].calls[0].status, 'failed');
  assert.equal(exported.turns[1].calls[0].error.message, '空回');
  assert.equal(exported.turns[1].calls[1].status, 'completed');
  assert.equal(exported.turns[1].calls[0].requestLabel, 'RP/微信前情提要');
  assert.equal(exported.turns[1].calls[0].attempt, 1);
  assert.equal(exported.turns[1].calls[1].attempt, 1);
});

test('关闭请求调试时不记录；最近轮次保留上限可配置范围内', () => {
  const trace = harness();
  assert.equal(trace.startCall({ options: chatOptions({ logRequest: false }), body: chatBody() }), null);
  assert.equal(trace.summary().turnCount, 0);
  for (let i = 0; i < 15; i++) {
    const id = trace.beginTurn('rp', { label: `轮 ${i}` });
    trace.startCall({ options: chatOptions({ requestDebugId: `req-${i}` }), body: chatBody() }).finish({ result: okResult() });
    trace.finishTurn(id, 'completed');
  }
  assert.equal(trace.summary().turnCount, 12);
  assert.match(trace.getLatestTurn().label, /轮 14$/);
  assert.equal(trace.buildExport({ scope: 'recent', turnsCount: 5 }).turns.length, 5);
  assert.equal(trace.summary().latestTurn.callCount, 1);
});
