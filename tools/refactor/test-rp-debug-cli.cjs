const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const CLI = path.resolve(__dirname, '../debug/rp-debug.mjs');
const ROOT = path.resolve(__dirname, '../..');

function fixture(port = 18000) {
  const body = {
    model: 'mock-model', temperature: 1, stream: true,
    messages: [
      { role: 'system', content: '系统提示' },
      { role: 'user', name: '陆清淮', content: '原来的输入' }
    ],
    tools: [{ type: 'function', function: { name: 'tool_geo', parameters: { type: 'object', properties: {} } } }]
  };
  const call = {
    index: 1, callId: 'request-1', requestLabel: 'RP 主回复', requestType: 'RP 主回复', attempt: 1,
    url: `http://127.0.0.1:${port}/v1/chat/completions`,
    startedAt: 1000, endedAt: 5000, durationMs: 4000, status: 'completed', error: null,
    request: { model: 'mock-model', stream: true, temperature: 1, toolNames: ['tool_geo'], messageCount: 2, messageChars: 10, imageCount: 0, body },
    response: {
      content: '旧正文', reasoning: '旧思考', toolCalls: [], finishReason: 'stop',
      usage: { prompt_tokens: 10, completion_tokens: 5 }, raw: '{"ok":true}'
    }
  };
  return {
    format: 'rp-hub-debug-trace', version: 1, exportedAt: '2026-12-24T00:00:00.000Z', includesImages: false, notes: [],
    summary: { turnCount: 1, turns: [{ turnId: 'turn-1', kind: 'rp', label: 'RP 回合', status: 'completed', callCount: 1, toolCount: 0, calls: [call] }] },
    turns: [{
      turnId: 'turn-1', kind: 'rp', label: 'RP 回合', status: 'completed',
      startedAt: 1000, endedAt: 5000, durationMs: 4000, callCount: 1, toolCount: 0,
      calls: [call], tools: []
    }]
  };
}

test('inspect 输出轮次、请求概览、思考正文与工具调用，--messages 展开上下文', async () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'tmp', 'debug-cli-'));
  try {
    const file = path.join(dir, 'trace.json');
    fs.writeFileSync(file, JSON.stringify(fixture()));
    const { stdout } = await run(process.execPath, [CLI, 'inspect', file], { cwd: ROOT });
    assert.match(stdout, /轮次 1\/1 · rp · RP 回合 · completed/);
    assert.match(stdout, /\[请求 #1\] RP 主回复/);
    assert.match(stdout, /旧思考/);
    assert.match(stdout, /旧正文/);
    assert.match(stdout, /2 条消息（system×1 user×1）/);
    const detailed = await run(process.execPath, [CLI, 'inspect', file, '--call', '1', '--messages'], { cwd: ROOT });
    assert.match(detailed.stdout, /#1 system · 4字/);
    assert.match(detailed.stdout, /原来的输入/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay 用真实 HTTP 复跑、替换最后用户消息并保存报告，密钥不落盘', async () => {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      const lastUser = [...body.messages].reverse().find(message => message.role === 'user');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', reasoning_content: '复跑思考', content: `收到：${lastUser.content}` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 8, completion_tokens: 4 }
      }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(ROOT, 'tmp', 'debug-cli-'));
  try {
    const file = path.join(dir, 'trace.json');
    fs.writeFileSync(file, JSON.stringify(fixture(port)));
    const outDir = path.join(dir, 'out');
    const { stdout } = await run(process.execPath, [
      CLI, 'replay', file, '--replace-last-user', '新的输入', '--times', '2', '--out', outDir
    ], { cwd: ROOT, env: { ...process.env, RP_DEBUG_API_KEY: 'fixture-secret' } });
    assert.match(stdout, /已替换最后一条用户消息: 新的输入/);
    assert.match(stdout, /收到：新的输入/);
    assert.match(stdout, /复跑思考/);
    assert.equal((stdout.match(/报告已保存/g) || []).length, 2);
    const reports = fs.readdirSync(outDir).filter(name => name.endsWith('.json'));
    assert.equal(reports.length, 2);
    const report = JSON.parse(fs.readFileSync(path.join(outDir, reports[0]), 'utf8'));
    assert.equal(report.requestBody.messages.at(-1).content, '新的输入');
    assert.equal(report.final.content, '收到：新的输入');
    assert.equal(report.final.reasoning, '复跑思考');
    assert.ok(!JSON.stringify(report).includes('fixture-secret'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    server.close();
  }
});

test('replay 支持工具续写（用记录的工具结果）与缺密钥报错', async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      calls++;
      const body = JSON.parse(raw);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (calls === 1) {
        res.end(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: 'geo-1', type: 'function', function: { name: 'tool_geo', arguments: '{"query":"图书馆"}' } }] }, finish_reason: 'tool_calls' }] }));
      } else {
        const toolMessage = body.messages.find(message => message.role === 'tool');
        res.end(JSON.stringify({ choices: [{ message: { content: `工具结果：${toolMessage?.content || ''}` }, finish_reason: 'stop' }] }));
      }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const dir = fs.mkdtempSync(path.join(ROOT, 'tmp', 'debug-cli-'));
  try {
    const trace = fixture(port);
    trace.turns[0].tools = [{ toolCallId: 'geo-1', name: 'tool_geo', args: { query: '图书馆' }, status: 'ok', result: { results: [{ name: '江南大学图书馆' }] }, durationMs: 8 }];
    const file = path.join(dir, 'trace.json');
    fs.writeFileSync(file, JSON.stringify(trace));
    const { stdout } = await run(process.execPath, [
      CLI, 'replay', file, '--tool-loop', '--max-tool-rounds', '2', '--out', path.join(dir, 'out')
    ], { cwd: ROOT, env: { ...process.env, RP_DEBUG_API_KEY: 'fixture-secret' } });
    assert.equal(calls, 2);
    assert.match(stdout, /tool_geo\(recorded\)/);
    assert.match(stdout, /江南大学图书馆/);
    await assert.rejects(run(process.execPath, [CLI, 'replay', file], {
      cwd: ROOT, env: { ...process.env, RP_DEBUG_API_KEY: '', RP_TEST_API_KEY: '' }
    }), /缺少 API Key/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    server.close();
  }
});
