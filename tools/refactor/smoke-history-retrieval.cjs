// Real Vue / Edge / IndexedDB, fixture API only: compressed history, request logs, search/read and clearing.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const { chromium } = require('playwright-core');
const ROOT = path.resolve(__dirname, '../..'), OUT = path.join(ROOT, 'tmp/history-retrieval');
const recapDateAndCues = '2025.03.11\n线索：钥匙、雨伞、周五归还\n\n';
const dailyRecap = recapDateAndCues + '钥匙与雨伞借用事件的概要。';
const requests = [], logs = [], logJobs = [], errors = []; let browser, page, stage = 'rp', checks = 0;
let interruptRecap = false;
let progressResponse;
const recapEvent = choice => `data: ${JSON.stringify({ choices: [choice] })}\n\n`;
const check = (label, value) => { assert.ok(value, label); checks++; console.log('PASS ' + label); };
const unpack = result => Array.isArray(result.results) && result.results[0]?.status ? result.results[0] : result;
const server = http.createServer((req, res) => {
  const name = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0], file = path.resolve(ROOT, '.' + decodeURIComponent(name));
  if (name === '/recap-progress/v1/chat/completions' && req.method === 'POST') {
    req.resume();
    progressResponse = res;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).flushHeaders();
    return;
  }
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404).end(); return; }
  res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[path.extname(file)] || 'application/octet-stream'); fs.createReadStream(file).pipe(res);
});
(async () => {
  fs.mkdirSync(OUT, { recursive: true }); await new Promise(done => server.listen(0, '127.0.0.1', done));
  browser = await chromium.launch({ channel: 'msedge', headless: true }); page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'info' && message.text().startsWith('[模型请求]')) logJobs.push(message.args()[1].jsonValue().then(value => logs.push(value))); });
  await page.addInitScript(() => localStorage.setItem('roleplay_hub_update_id', '99999'));
  await page.route('**/*', route => ['fetch', 'xhr'].includes(route.request().resourceType()) && new URL(route.request().url()).hostname !== '127.0.0.1'
    ? route.fulfill({ contentType: 'application/json', body: '{"data":[],"quota":0}' }) : route.continue());
  await page.route('**/assets/js/app.js?*', route => route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(ROOT, 'assets/js/app.js'), 'utf8')
    .replace('const __s = {};', 'const __s = window.__HISTORY_SCOPE__ = {};').replace("app.mount('#app');", "window.__APP_PROXY__ = app.mount('#app');") }));
  await page.route('https://mock.local/**', async route => {
    const body = route.request().postDataJSON(); if (!body) return route.fulfill({ contentType: 'application/json', body: '{"data":[]}' });
    requests.push(body);
    if (route.request().url().endsWith('/embeddings')) throw new Error('本地关键词检索不应请求向量');
    const toolResults = body.messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
    const values = toolResults.map(unpack), found = values.find(result => Array.isArray(result.results) && result.results.some(hit => hit.recordId));
    const read = values.find(result => typeof result.text === 'string' && result.recordId);
    let message = { role: 'assistant', content: '继续此刻的剧情。' };
    const call = (name, args) => ({ role: 'assistant', content: '', tool_calls: [{ id: `history-${requests.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
    if (body.messages[0]?.content.includes('上下文压缩器') && body.stream) {
      const start = recapEvent({ delta: { content: recapDateAndCues + '钥匙与雨伞' } });
      const end = recapEvent({ delta: { content: '借用事件的概要。' }, finish_reason: 'stop' }) + 'data: [DONE]\n\n';
      return route.fulfill({ contentType: 'text/event-stream', body: start + (interruptRecap ? '' : end) });
    }
    if (body.model === 'summary-test') message.content = '钥匙与雨伞借用事件的概要。';
    else if (['rp', 'wechat'].includes(stage)) {
      if (!found) message = call('tool_search_history', { query: stage === 'rp' ? '钥匙' : '雨伞', channel: stage === 'rp' ? 'rp' : 'wechat' });
      else if (!read) {
        const hit = found.results.find(hit => stage === 'rp' ? hit.recordId === 'rp:a1' : hit.role === 'user');
        assert.ok(hit, '真实原文命中'); message = call('tool_read_history', { recordId: hit.recordId, startChar: hit.startChar, length: 1800 });
      } else message.content = stage === 'rp' ? '她核对了借用记录，钥匙编号是 K731。' : '{"messages":[{"type":"text","content":"只是借伞，我记得。"}]}';
    } else if (stage === 'day-rp' || stage === 'day-wechat') {
      const page = values.findLast(result => result.date === '2025-03-23');
      if (!page || page.nextCursor) message = call('tool_read_history_day', { date: '2025.03.23',
        channel: stage === 'day-wechat' ? 'wechat' : 'all', ...(page?.nextCursor ? { cursor: page.nextCursor } : {}) });
      else message.content = stage === 'day-wechat' ? '{"messages":[{"type":"text","content":"我核对了那天的微信原话。"}]}' : '她核对了当天的原始记录。';
    } else if (stage === 'wechat-clear') message.content = '{"messages":[{"type":"text","content":"新的对话。"}]}';
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }) });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__HISTORY_SCOPE__?._initComplete && window.__APP_PROXY__);
  await page.locator('.entry-transition').waitFor({ state: 'hidden' });
  await page.evaluate(async () => {
    const s = window.__HISTORY_SCOPE__, app = window.__APP_PROXY__;
    app.showUserSetupModal = false; s.user.name = '陈璃';
    s.characters.value.push({ uuid: 'history-fixture', name: '苏祈雪', first_mes: '开场', wechatEnabled: true, wechatSpeed: 'fast' });
    await app.selectCharacter(0, false, { silent: true });
    await s.ensureStoryRecapLoaded();
    Object.assign(s.settings, { apiUrl: 'https://mock.local/v1', apiKey: 'fixture-secret', model: 'rp-test', stream: false, uiTemplateEnabled: false });
    Object.assign(s.memorySettings, { enabled: true, mode: 'classic', classicModel: 'summary-test', summaryKeepFloors: 4 });
    s.presets.value = []; s.worldInfo.value = []; s.activeTools.value.forEach(tool => { tool.enabled = false; });
    s.startAutomaticMemoryPatrol = async () => {};
    s.chatHistory.value = [{ id: 'u1', role: 'user', content: '钥匙只是借用，我没有答应留宿。' }, { id: 'a1', role: 'assistant', content: '蓝色钥匙的编号是 K731，原约定周五晚上归还。' },
      { id: 'u2', role: 'user', content: '我去做别的事。' }, { id: 'a2', role: 'assistant', content: '她留在宿舍。' }];
    s.classicMemories.value = [{ id: 'm1', turn: 1, classicMemory: true, summary: 'MEMORY_SHORT 发生钥匙借用', sourceUserIds: ['u1'], sourceAssistantIds: ['a1'] }];
    s.replaceWechatTimeline([{ channel: 'rp', rpIndex: 0, rpMsgId: 'u1' }, { channel: 'rp', rpIndex: 1, rpMsgId: 'a1' },
      { id: 'w1', channel: 'wechat', role: 'assistant', type: 'text', content: '雨伞可以借我吗，周日还给你。' },
      { id: 'w2', channel: 'wechat', role: 'user', type: 'text', content: '只是借雨伞，我没有答应去你家。' },
      { channel: 'rp', rpIndex: 2, rpMsgId: 'u2' }, { channel: 'rp', rpIndex: 3, rpMsgId: 'a2' }]);
    s.replaceStoryRecap({ text: 'RECAP_SHORT 钥匙和雨伞的借用概要，细节未保留。', coversThroughTurn: 2, coversWechatCount: 2, keepRPTurns: 0, keepWechatCount: 0 });
    await s.saveWechatTimelineNow(); await s.saveStoryRecapNow();
    app.userInput = '那把钥匙的具体编号是什么？'; await app.sendMessage();
  });
  check('主模型首请求只带提要，未偷偷全量回灌被压缩细节', JSON.stringify(requests[0].messages).includes('RECAP_SHORT') && !JSON.stringify(requests[0].messages).includes('K731'));
  check('RP提要是无玩家姓名的程序资料，最新玩家输入仍具名', requests[0].messages.some(message => message.content.includes('【前情提要｜') && !Object.hasOwn(message, 'name') && message.content.includes('非玩家本轮发言'))
    && requests[0].messages.findLast(message => message.role === 'user').name === '陈璃');
  check('未开普通主动工具也有按需搜索/读取能力，未强迫模型调用', requests[0].tools.some(tool => tool.function.name === 'tool_search_history') && requests[0].tool_choice !== 'required');
  check('RP完整调用链：搜索→读回原文→回复，原生调用签名成对保留', requests.length === 3 && requests[2].messages.some(message => message.role === 'tool' && message.content.includes('K731')));
  check('玩家否定以原输入来源返回，不被摘要变成答应', JSON.stringify(requests[1].messages).includes('没有答应留宿') && JSON.stringify(requests[1].messages).includes('玩家原输入'));
  await Promise.all(logJobs); check('每个实际请求均有Console固定快照，messages与HTTP请求一致且无请求密钥', logs.length === requests.length && logs.every((log, index) => JSON.stringify(log.messages) === JSON.stringify(requests[index].messages)) && !JSON.stringify(logs).includes('fixture-secret'));
  stage = 'plain';
  await page.evaluate(async () => { const app = window.__APP_PROXY__; app.userInput = '继续当前的事情'; await app.sendMessage(); });
  check('新RP回合不重放上轮检索结果', !requests.at(-1).messages.some(message => message.role === 'tool'));
  await page.evaluate(async () => {
    const s = window.__HISTORY_SCOPE__, app = window.__APP_PROXY__, load = s.ensureStoryRecapLoaded;
    s.replaceStoryRecap(null, 'pending-fixture');
    s.ensureStoryRecapLoaded = async (...args) => { await new Promise(done => setTimeout(done, 80)); return load(...args); };
    try { app.userInput = '刚切回剧情，继续当前事情'; await app.sendMessage(); }
    finally { s.ensureStoryRecapLoaded = load; }
  });
  check('提要读取尚未结束时RP先等待，再组装压缩覆盖范围', JSON.stringify(requests.at(-1).messages).includes('RECAP_SHORT') && !JSON.stringify(requests.at(-1).messages).includes('原约定周五晚上归还'));
  const beforeCancelled = requests.length;
  await page.evaluate(async () => {
    const s = window.__HISTORY_SCOPE__, app = window.__APP_PROXY__, load = s.ensureStoryRecapLoaded;
    s.ensureStoryRecapLoaded = async () => { app.stopGeneration(); await new Promise(done => setTimeout(done, 30)); };
    try { app.userInput = '载入途中停止的输入'; await app.sendMessage(); }
    finally { s.ensureStoryRecapLoaded = load; }
  });
  check('载入提要途中停止不会发送请求，生成状态与计时器清理', requests.length === beforeCancelled && await page.evaluate(() => !window.__APP_PROXY__.isGenerating && !window.__HISTORY_SCOPE__.waitTimer));
  stage = 'wechat'; const beforeWechat = requests.length;
  await page.evaluate(async () => {
    const app = window.__APP_PROXY__, s = window.__HISTORY_SCOPE__, load = s.ensureStoryRecapLoaded;
    await app.openWechat(); s.replaceStoryRecap(null, 'pending-wechat-fixture');
    s.ensureStoryRecapLoaded = async (...args) => { await new Promise(done => setTimeout(done, 80)); return load(...args); };
    try { app.wechatInput = '之前借雨伞时，我有没有答应去你家？'; await app.sendWechatMessage(); }
    finally { s.ensureStoryRecapLoaded = load; }
  });
  check('微信也先等提要载入，再剔除已压缩原文并组装请求', JSON.stringify(requests[beforeWechat].messages).includes('RECAP_SHORT') && !JSON.stringify(requests[beforeWechat].messages).includes('雨伞可以借我吗，周日还给你'));
  check('微信提要不冠玩家姓名，也不发送内部来源标记', requests[beforeWechat].messages.some(message => message.content.includes('【前情提要｜') && !Object.hasOwn(message, 'name')
    && !Object.hasOwn(message, '_contextOrigin') && !Object.hasOwn(message, '_preventContextMerge')));
  check('微信也可从压缩前原文核对，三个请求完成后正常发气泡', requests.length === beforeWechat + 3 && requests.at(-1).messages.some(message => message.role === 'tool' && message.content.includes('没有答应去你家')) && await page.evaluate(() => window.__APP_PROXY__.wechatTimeline.at(-1).content === '只是借伞，我记得。'));
  await page.evaluate(async () => {
    const app = window.__APP_PROXY__;
    await app.closeWechat(); app.currentView = 'chat'; app.showChatModelSelector = true;
    app.availableModels = [{ id: 'recap-test', object: 'model' }];
  });
  const panel = page.locator('#chat-quick-panel');
  const keepTurns = panel.getByRole('spinbutton', { name: '保留最近对话轮数（RP 和微信合计）' });
  await keepTurns.fill('2');
  const recapPicker = panel.getByRole('button', { name: '选择压缩模型' });
  check('旧设置默认跟随聊天模型', await recapPicker.textContent().then(value => value.includes('跟随当前聊天模型')));
  await recapPicker.click();
  await page.getByRole('dialog', { name: '选择模型' }).getByRole('button', { name: 'recap-test', exact: true }).click();
  await page.waitForFunction(async () => (await window.RPHubStorage.getStoredValue('settings'))?.storyRecapModel === 'recap-test');
  check('压缩模型独立保存，聊天和记忆模型保留各自选择', await page.evaluate(() => {
    const app = window.__APP_PROXY__;
    return app.settings.model === 'rp-test' && app.memorySettings.classicModel === 'summary-test';
  }));
  const beforeRecap = requests.length;
  await page.evaluate(() => window.__HISTORY_SCOPE__.replaceStoryRecap(null));
  await panel.getByRole('button', { name: /压缩上下文/ }).click();
  await page.waitForFunction(() => !window.__APP_PROXY__.isRecapGenerating);
  const summary = requests.at(-1); check('快捷面板使用独立模型流式压缩，素材含编号和否定条件', requests.length === beforeRecap + 1 && summary.model === 'recap-test' && summary.stream === true && !Object.hasOwn(summary, 'max_tokens') && JSON.stringify(summary.messages).includes('K731') && JSON.stringify(summary.messages).includes('没有答应留宿') && !JSON.stringify(summary.messages).includes('MEMORY_SHORT'));
  await Promise.all(logJobs); check('前情提要请求也有相同messages调试快照', JSON.stringify(logs.at(-1).messages) === JSON.stringify(summary.messages));
  const completed = await page.evaluate(() => window.RPHubStorage.getScopedStoredValue('story_recap', 'history-fixture'));
  await page.evaluate(() => { window.__APP_PROXY__.settings.storyRecapKeepTurns = 0; });
  interruptRecap = true;
  await page.evaluate(() => window.__APP_PROXY__.runStoryRecap());
  interruptRecap = false;
  check('流式提要完整保存日期、线索和正文，断流时保留原提要和切点', completed?.segments[0]?.text === dailyRecap
    && JSON.stringify(await page.evaluate(() => window.RPHubStorage.getScopedStoredValue('story_recap', 'history-fixture'))) === JSON.stringify(completed));

  const previousApiUrl = await page.evaluate(() => {
    const settings = window.__APP_PROXY__.settings;
    const previous = settings.apiUrl;
    settings.apiUrl = `${location.origin}/recap-progress`;
    return previous;
  });
  const attached = page.waitForResponse('**/recap-progress/v1/chat/completions');
  await panel.getByRole('button', { name: /压缩上下文/ }).click();
  await attached;
  const recapStatus = page.locator('#story-recap-status');
  await panel.getByRole('button', { name: '查看压缩输出' }).click();
  const preview = page.getByRole('dialog', { name: '前情提要' });
  check('已保存一段后再次压缩，快捷面板在首包前仍可打开实时预览', await preview.getByText('等待压缩模型响应… · 预览').isVisible());
  const nativeReasoning = '原生推理探针';
  const inlineReasoning = '行内推理探针';
  progressResponse.write(recapEvent({ delta: { reasoning_content: nativeReasoning } }));
  await preview.getByText('压缩模型正在思考… · 预览').waitFor();
  const thinking = preview.getByRole('button', { name: 'Thinking' });
  const reasoningPane = preview.locator('#story-recap-reasoning');
  check('原生推理实时显示在 Thinking 卡片，正文仍在等待', await preview.getByText('等待提要正文…').isVisible()
    && await reasoningPane.isVisible() && await reasoningPane.textContent() === nativeReasoning);
  const partial = recapDateAndCues + '钥匙与雨伞';
  progressResponse.write(recapEvent({ delta: { content: `<think>${inlineReasoning}</think>` + partial } }));
  await preview.getByText('正在接收压缩输出… · 预览').waitFor();
  const previewBody = preview.locator('[data-recap-body]');
  check('开始输出正文时自动折叠 Thinking，正文完整保留换行', await previewBody.textContent() === partial
    && await thinking.getAttribute('aria-expanded') === 'false');
  await thinking.click();
  const combinedReasoning = `${nativeReasoning}\n\n${inlineReasoning}`;
  check('展开可看原生和行内推理', await reasoningPane.isVisible() && await reasoningPane.textContent() === combinedReasoning);
  await page.setViewportSize({ width: 390, height: 844 });
  const previewBox = await preview.boundingBox();
  check('手机上预览不超出视口', previewBox.x >= 0 && previewBox.x + previewBox.width <= 390);
  await page.screenshot({ path: path.join(OUT, 'recap-live-preview.png'), animations: 'disabled' });
  progressResponse.end(recapEvent({ delta: { content: '借用事件的概要。' }, finish_reason: 'stop' }) + 'data: [DONE]\n\n');
  await recapStatus.waitFor({ state: 'hidden' });
  check('压缩完成后同一窗口展示已保存提要', await previewBody.textContent() === dailyRecap && await preview.getByText(/本段覆盖/).isVisible());
  check('思考独立落盘，RP 和微信共用的提要消息仅有正文', await page.evaluate(async ({ reasoning, scope }) => {
    const storedRecap = await window.RPHubStorage.getScopedStoredValue('story_recap', scope);
    return storedRecap.segments.at(-1).reasoning === reasoning && !window.__HISTORY_SCOPE__.buildStoryRecapMessages()
      .some(message => message.content.includes('推理探针'));
  }, { reasoning: combinedReasoning, scope: 'history-fixture' }));
  await preview.getByRole('button', { name: '关闭前情提要' }).press('Escape');
  await preview.waitFor({ state: 'hidden' });
  await panel.getByRole('button', { name: '关闭快捷面板' }).click();
  const interrupted = page.waitForResponse('**/recap-progress/v1/chat/completions');
  await page.evaluate(() => {
    const app = window.__APP_PROXY__;
    app.chatHistory.push({ id: 'interrupt-user', role: 'user', content: '故障测试新输入' }, { id: 'interrupt-assistant', role: 'assistant', content: '故障测试新回复' });
    void app.runStoryRecap();
  });
  await interrupted;
  check('关掉快捷面板仍能在 RP 输入区看到压缩进度', await recapStatus.getByText('等待压缩模型响应…').isVisible());
  await recapStatus.getByRole('button', { name: '查看压缩输出' }).click();
  progressResponse.write(recapEvent({ delta: { content: '<think>本次未完成的推理' } }));
  await preview.getByText('压缩模型正在思考… · 预览').waitFor();
  check('仅返回行内思考时也能流式查看', await reasoningPane.textContent() === '本次未完成的推理');
  progressResponse.write(recapEvent({ delta: { content: '</think>本次未完成的提要' } }));
  await preview.getByText('正在接收压缩输出… · 预览').waitFor();
  progressResponse.end();
  await preview.getByText('压缩失败，显示上次保存的提要').waitFor();
  check('预览中断后回到旧提要并明确提示失败', await previewBody.textContent() === dailyRecap);
  await preview.getByRole('button', { name: '关闭前情提要' }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(async apiUrl => {
    const app = window.__APP_PROXY__; app.settings.apiUrl = apiUrl;
    await window.__HISTORY_SCOPE__.ensureStoryRecapLoaded(true);
    app.showChatModelSelector = true;
  }, previousApiUrl);
  await panel.getByRole('button', { name: '查看前情提要' }).click();
  check('快捷面板可以单独打开已保存的前情提要', await previewBody.textContent() === dailyRecap);
  await thinking.click();
  check('重新载入后仍可展开查看上次完整思考', await reasoningPane.textContent() === combinedReasoning);
  await preview.getByRole('button', { name: '关闭前情提要' }).click();
  await panel.getByRole('button', { name: '恢复跟随' }).click();
  await page.waitForFunction(() => window.__APP_PROXY__.settings.storyRecapModel === '');
  check('恢复跟随切回当前聊天模型', await recapPicker.getAttribute('title') === 'rp-test');
  const debugToggle = page.getByRole('checkbox', { name: '模型请求调试' });
  await debugToggle.locator('..').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, 'debug-desktop.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 }); await debugToggle.locator('..').scrollIntoViewIfNeeded();
  check('请求调试开关沿用原快捷面板，在手机视口内', await debugToggle.locator('..').evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }));
  await recapPicker.scrollIntoViewIfNeeded();
  const modelRow = await recapPicker.boundingBox(), keepRow = await keepTurns.boundingBox();
  check('手机快捷面板的压缩模型与轮数输入在视口内', [modelRow, keepRow].every(box => box && box.x >= 0 && box.x + box.width <= 390));
  await page.screenshot({ path: path.join(OUT, 'debug-mobile.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => { window.__APP_PROXY__.showChatModelSelector = false; });
  await page.evaluate(() => { const app = window.__APP_PROXY__; app.currentView = 'memory'; app.showMemorySettings = true; });
  const toggle = page.getByRole('checkbox', { name: '压缩后原文检索' }); await toggle.waitFor({ state: 'attached' });
  await toggle.locator('..').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(OUT, 'desktop.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 }); await toggle.locator('..').scrollIntoViewIfNeeded();
  check('原记忆设置里的开关在手机视口内', await toggle.locator('..').evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }));
  await page.screenshot({ path: path.join(OUT, 'mobile.png'), animations: 'disabled' });
  stage = 'plain'; const beforeLogs = logs.length;
  await page.evaluate(async () => { const s = window.__HISTORY_SCOPE__, app = window.__APP_PROXY__; s.settings.debugModelRequests = false; s.settings.historyRetrievalEnabled = false; app.currentView = 'chat'; app.userInput = '关闭调试后的新请求'; await app.sendMessage(); });
  await Promise.all(logJobs); check('关闭两个开关后不记录请求、也不下发原文检索工具', logs.length === beforeLogs && !requests.at(-1).tools?.some(tool => tool.function.name.includes('_history')));

  const beforeMixed = requests.length;
  await page.evaluate(async () => {
    const s = window.__HISTORY_SCOPE__, app = window.__APP_PROXY__;
    s.settings.storyRecapKeepTurns = 3;
    s.replaceStoryRecap(null);
    s.memorySettings.summaryKeepFloors = 0;
    s.chatHistory.value = [{ id: 'old-u', role: 'user', content: '旧剧情探针' }, { id: 'old-a', role: 'assistant', content: '旧回复探针' },
      { id: 'new-u', role: 'user', content: '保留剧情原文' }, { id: 'new-a', role: 'assistant', content: '保留RP角色原话' }];
    s.classicMemories.value = [{ id: 'tail-memory', turn: 2, classicMemory: true, summary: 'TAIL_INSTEAD', sourceUserIds: ['new-u'], sourceAssistantIds: ['new-a'] }];
    s.replaceWechatTimeline([
      { channel: 'rp', rpIndex: 0, rpMsgId: 'old-u' }, { channel: 'rp', rpIndex: 1, rpMsgId: 'old-a' },
      { id: 'retained-w1', channel: 'wechat', role: 'user', type: 'text', content: '保留第一段微信' },
      { id: 'retained-a1', channel: 'wechat', role: 'assistant', type: 'text', content: '保留第一段微信回复' },
      { channel: 'rp', rpIndex: 2, rpMsgId: 'new-u' }, { channel: 'rp', rpIndex: 3, rpMsgId: 'new-a' },
      { id: 'retained-w2', channel: 'wechat', role: 'user', type: 'text', content: '保留第二段微信' },
      { id: 'retained-a2', channel: 'wechat', role: 'assistant', type: 'text', content: '保留第二段微信回复' }
    ]);
    await app.runStoryRecap();
    app.userInput = '原文保留之后的RP'; await app.sendMessage();
  });
  const [mixedRecap, mixedRp] = requests.slice(beforeMixed);
  check('统一切点只把旧剧情交给压缩模型', /旧剧情探针/.test(JSON.stringify(mixedRecap.messages)) && !/保留第|保留剧情原文/.test(JSON.stringify(mixedRecap.messages)));
  const followsRetainedTimeline = request => {
    const text = request.messages.map(message => message.content).join('\n');
    return text.includes(dailyRecap)
      && /【前情提要｜[\s\S]*保留第一段微信[\s\S]*保留RP角色原话[\s\S]*保留第二段微信/.test(text)
      && !/旧剧情探针|TAIL_INSTEAD/.test(text) && text.split('保留RP角色原话').length === 2;
  };
  check('RP 请求按提要 → 微信 → RP → 微信注入，近期原话只出现一次', followsRetainedTimeline(mixedRp));
  stage = 'wechat-clear'; const beforeMixedWechat = requests.length;
  await page.evaluate(async () => { const app = window.__APP_PROXY__; await app.openWechat(); app.wechatInput = '原文保留之后的微信'; await app.sendWechatMessage(); });
  check('微信请求按同一时间线注入提要与未压缩原文', followsRetainedTimeline(requests[beforeMixedWechat]));

  const { jsonl, fileName } = await page.evaluate(async () => {
    const s = window.__HISTORY_SCOPE__, app = window.__APP_PROXY__;
    await app.closeWechat();
    s.settings.autoRecapTokenLimit = 50000;
    const createUrl = URL.createObjectURL;
    let exportedBlob, fileName;
    URL.createObjectURL = blob => { exportedBlob = blob; return createUrl.call(URL, blob); };
    const captureDownload = event => {
      if (!event.target.download?.endsWith('.jsonl')) return;
      event.preventDefault();
      fileName = event.target.download;
    };
    document.addEventListener('click', captureDownload, true);
    try { await s.exportCharacterChat(s.currentCharacterIndex.value); }
    finally {
      URL.createObjectURL = createUrl;
      document.removeEventListener('click', captureDownload, true);
    }
    return { jsonl: await exportedBlob.text(), fileName };
  });
  const [manifest, branch] = jsonl.trim().split('\n').map(line => JSON.parse(line));
  check('单角色 JSONL 同时保存已压缩原文、提要与切点', fileName.endsWith('_全部分支_chat.jsonl') && manifest.version === 2
    && branch.storyRecap?.timelineCut === true && branch.storyRecap.coversThroughTurn === 1
    && branch.messages.some(message => message.content === '旧剧情探针'));
  await page.evaluate(async ({ jsonl, fileName }) => {
    const s = window.__HISTORY_SCOPE__, app = window.__APP_PROXY__;
    s.settings.autoRecapTokenLimit = 0;
    s.characters.value.push({ uuid: 'history-import-fixture', name: '苏祈雪迁移', first_mes: '开场', wechatEnabled: true, wechatSpeed: 'fast' });
    await app.selectCharacter(s.characters.value.length - 1, false, { silent: true });
    s.importCharacter({ target: { files: [new File([jsonl], fileName)] } });
  }, { jsonl, fileName });
  await page.waitForFunction(() => window.__APP_PROXY__.storyRecap?.timelineCut === true && !window.__APP_PROXY__.isConversationClearing);
  const restored = await page.evaluate(async () => ({
    recap: await window.RPHubStorage.getScopedStoredValue('story_recap', 'history-import-fixture'),
    auto: window.__APP_PROXY__.settings.autoRecapTokenLimit
  }));
  check('导入另一角色后恢复同一份前情提要，自动阈值使用导入环境的设置', JSON.stringify(restored.recap) === JSON.stringify(branch.storyRecap) && restored.auto === 0);
  stage = 'plain'; const beforeRestored = requests.length;
  await page.evaluate(async () => { const app = window.__APP_PROXY__; app.userInput = '导入后继续RP'; await app.sendMessage(); });
  check('导入后的首个 RP 请求立即使用原切点', followsRetainedTimeline(requests[beforeRestored]));
  const beforeAuto = requests.length;
  await page.evaluate(async () => {
    const app = window.__APP_PROXY__; app.settings.autoRecapTokenLimit = 1;
    app.userInput = '导入后触发增量压缩'; await app.sendMessage();
  });
  const automatic = requests.slice(beforeAuto).find(request => request.messages[0].content.includes('上下文压缩器'));
  check('重新开启自动压缩后，从导入切点追加独立流式提要', automatic?.stream === true
    && !automatic.messages.some(message => /钥匙与雨伞借用事件的概要|旧剧情探针/.test(message.content))
    && await page.evaluate(() => window.__APP_PROXY__.storyRecap.segments.length === 2));

  await page.evaluate(async () => {
    const app = window.__APP_PROXY__;
    app.settings.autoRecapTokenLimit = 0; app.settings.storyRecapKeepTurns = 0;
    await app.runStoryRecap(); app.showChatModelSelector = true;
  });
  await panel.getByRole('button', { name: '查看前情提要' }).click();
  const segmentPicker = preview.getByRole('combobox', { name: '提要段落' });
  await segmentPicker.selectOption('0');
  await preview.getByRole('button', { name: '编辑本段' }).click();
  const corrected = '2025.03.11\n线索：修正后的约定\n\n第一段修正提要';
  await preview.getByRole('textbox', { name: '编辑本段提要' }).fill(corrected);
  await preview.getByRole('button', { name: '保存修改' }).click();
  await preview.getByText('第一段修正提要', { exact: false }).waitFor();
  check('可逐段编辑并保留另外两段', await previewBody.textContent() === corrected
    && await page.evaluate(() => window.__APP_PROXY__.storyRecap.segments.length === 3));
  await segmentPicker.selectOption('1');
  await preview.getByRole('button', { name: '删除本段' }).click();
  await page.getByRole('button', { name: '确认', exact: true }).click();
  await page.waitForFunction(() => window.__APP_PROXY__.storyRecap.segments.length === 2);
  const gapRp = requests.length;
  await page.evaluate(async () => { const app = window.__APP_PROXY__; app.showChatModelSelector = false; app.userInput = '删除第二段后继续 RP'; await app.sendMessage(); });
  const gapOrder = request => {
    const content = request.messages.map(message => message.content).join('\n');
    return /第一段修正提要[\s\S]*保留第一段微信[\s\S]*保留RP角色原话[\s\S]*钥匙与雨伞借用事件的概要/.test(content)
      && !content.includes('旧剧情探针');
  };
  check('删除中间一段后 RP 按原顺序带入修正提要、恢复原文及后段提要', gapOrder(requests[gapRp]));
  stage = 'wechat-clear'; const gapWx = requests.length;
  await page.evaluate(async () => { const app = window.__APP_PROXY__; await app.openWechat(); app.wechatInput = '删除第二段后继续微信'; await app.sendWechatMessage(); await app.closeWechat(); });
  check('微信也按同一顺序恢复被删提要的原文', gapOrder(requests[gapWx]));

  await page.evaluate(() => { window.__APP_PROXY__.showChatModelSelector = true; });
  await panel.getByRole('button', { name: '查看前情提要' }).click();
  await segmentPicker.selectOption('1');
  await preview.getByRole('button', { name: '删除本段' }).click();
  await page.getByRole('button', { name: '确认', exact: true }).click();
  await page.waitForFunction(() => window.__APP_PROXY__.storyRecap.segments.length === 1);
  const afterTailDeletion = await page.evaluate(async () => {
    const s = window.__HISTORY_SCOPE__;
    await s.ensureStoryRecapLoaded(true);
    return s.storyRecap.value;
  });
  check('删除最新段后重载，提要切点回到第一段末尾', afterTailDeletion.segments[0].text === corrected
    && afterTailDeletion.coversThroughTurn === 1 && afterTailDeletion.coversWechatCount === 0);
  stage = 'plain'; const restoredTailRp = requests.length;
  await page.evaluate(async () => {
    const app = window.__APP_PROXY__;
    app.showChatModelSelector = false;
    app.userInput = '删除末段后继续RP';
    await app.sendMessage();
    await app.runStoryRecap();
  });
  const [tailRp, recompression] = requests.slice(restoredTailRp);
  const restoredOrder = /保留第一段微信[\s\S]*保留RP角色原话[\s\S]*导入后触发增量压缩[\s\S]*删除第二段后继续 RP[\s\S]*删除第二段后继续微信[\s\S]*删除末段后继续RP/;
  const tailRpContent = tailRp.messages.map(message => message.content).join('\n');
  check('删除最新提要后继续 RP，恢复的原文和新增对话保留时间线顺序', tailRpContent.includes(corrected)
    && restoredOrder.test(tailRpContent) && !tailRpContent.includes(dailyRecap));
  const recapMaterial = recompression.messages[1].content;
  check('再次压缩纳入恢复的 RP 和微信以及新增原文，第一段提要继续保留', restoredOrder.test(recapMaterial)
    && !recapMaterial.includes(corrected) && !recapMaterial.includes('旧剧情探针')
    && await page.evaluate(text => {
      const { segments } = window.__APP_PROXY__.storyRecap;
      return segments.length === 2 && segments[0].text === text && segments[1].fromTurn === 1 && segments[1].fromWechat === 0;
    }, corrected));

  await page.evaluate(async () => { const app = window.__APP_PROXY__; app.settings.autoRecapTokenLimit = 0; app.settings.historyRetrievalEnabled = true; await app.clearChat(); });
  await page.getByRole('button', { name: /清空全部 RP/ }).click(); await page.waitForFunction(() => !window.__APP_PROXY__.showConversationClear);
  stage = 'wechat-clear';
  await page.evaluate(async () => { const app = window.__APP_PROXY__; await app.openWechat(); app.wechatInput = '清空后的新话题'; await app.sendWechatMessage(); });
  check('清空后无旧原文/摘要，也不再下发无历史的检索工具', !/K731|RECAP_SHORT|没有答应留宿|MEMORY_SHORT/.test(JSON.stringify(requests.at(-1))) && !requests.at(-1).tools?.some(tool => tool.function.name.includes('_history')));

  stage = 'plain';
  for (const legacy of [false, true]) {
    const countBeforeLocation = requests.length;
    const location = await page.evaluate(async legacy => {
      const s = window.__HISTORY_SCOPE__, app = window.__APP_PROXY__;
      await app.closeWechat();
      const world = window.RPHubWorlds['jiangnan-south-campus'];
      s.currentCharacter.value.geography = { enabled: true, worldId: world.id };
      const placeId = world.places.find(place => place.kind !== 'junction').id;
      const rp = (id, role, content) => ({ id, role, content });
      s.chatHistory.value = [rp('geo-old-u', 'user', '不应重复的旧 RP'), rp('geo-old-a', 'assistant', '旧回复'),
        rp('geo-rp1', 'user', '地理顺序 RP1')];
      if (!legacy) s.chatHistory.value.push(rp('geo-rp1-a', 'assistant', '地理顺序 RP1 回复'));
      const before = s.chatHistory.value.map((message, rpIndex) => ({ channel: 'rp', rpIndex, rpMsgId: message.id, content: message.content }));
      if (!legacy) before.push({ channel: 'rp', rpIndex: 5, rpMsgId: '已丢弃的旧RP镜像', content: '过期镜像' });
      s.replaceWechatTimeline([...before,
        { channel: 'wechat', role: 'user', type: 'text', id: 'geo-wx1', content: '地理顺序微信1' },
        { channel: 'wechat', role: 'assistant', type: 'text', id: 'geo-wx1-a', content: '地理顺序微信1 回复' }]);
      const recap = { text: '地理顺序前情提要', coversThroughTurn: 1, coversWechatCount: 0 };
      s.replaceStoryRecap(legacy ? { ...recap, timelineCut: true, keepRPTurns: 0, keepWechatCount: 0 }
        : { ...recap, segments: [{ ...recap, fromTurn: 0, fromWechat: 0 }] });
      await app.setPlayerMapLocation(placeId);
      const savedTimeline = await window.RPHubStorage.getScopedStoredValue('wechat_timeline', s.getCurrentStoryBranchScopeId());
      const messageId = s.chatHistory.value.at(-1).id;
      const mirroredInPlace = savedTimeline.findIndex(item => item.rpMsgId === messageId) > savedTimeline.findIndex(item => item.id === 'geo-wx1-a');
      if (legacy) {
        s.settings.storyRecapKeepTurns = 20;
        await s.runStoryRecap(); // 对账后没有新的可压缩内容，地图设定仍应留在微信之后。
      }
      app.userInput = '地理顺序 RP2'; await app.sendMessage();
      return { placeId, mirroredInPlace };
    }, legacy);
    const order = requests[countBeforeLocation].messages.filter(message => message.role !== 'system').map(message => String(message.content));
    const positions = ['地理顺序前情提要', '地理顺序 RP1', '地理顺序微信1', `/geo user ${location.placeId}`, '地理顺序 RP2']
      .map(marker => order.findIndex(content => content.includes(marker)));
    check(`${legacy ? '旧版提要的相邻用户消息' : '分段提要与过期镜像'}：微信在地图设定和 RP2 之前`, location.mirroredInPlace
      && positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1])));
  }
  const longDay = '她把柜台上的东西按顺序记在纸上。'.repeat(128) + '最后确认柜台后的原话。';
  const datedRecap = '**2025.03.23**\n线索：白色封条\n\n当天后半段。\n\n2025.03.24\n仅微信。\n\n2025.03.26\n日期不明。\n\n2025.02.29\n无效日期。';
  const dayStartIndex = await page.evaluate(({ datedRecap, longDay }) => {
    const s = window.__HISTORY_SCOPE__;
    Object.assign(s.settings, { historyRetrievalEnabled: true, autoRecapTokenLimit: 0 });
    s.memorySettings.enabled = false;
    s.currentCharacter.value.geography = { enabled: false };
    const row = (id, role, content) => ({ id, role, content, isSelf: role === 'user' });
    const repeatedTurns = (count, label, date) => Array.from({ length: count }, (_, index) => [
      row(`${label}-u-${index}`, 'user', '玩家原话 ' + index),
      row(`${label}-a-${index}`, 'assistant', `【2025年03月${date}日 11时】\n${label}剧情原文 ${index}。`)
    ]).flat();
    const earlier = repeatedTurns(6, '更早', '22'), later = repeatedTurns(36, '近期', '25');
    s.chatHistory.value = [...earlier, row('day-transition', 'user', '日期交界的原话。'),
      row('day-first', 'assistant', '**【2025年03月23日 11时】**\n细节：原文里的白色封条。'),
      row('day-user', 'user', '玩家接着说封条不能拆。'),
      row('day-later', 'assistant', '【2025年03月23日 星期日 17时】\n' + longDay), ...later];
    const mirrors = s.chatHistory.value.map((row, rpIndex) => ({ channel: 'rp', rpIndex, rpMsgId: row.id }));
    const wx = (id, date, content) => ({ id, channel: 'wechat', role: 'assistant', type: 'text', content, storyAt: window.RPHubWeChatTime.parse(date) });
    s.replaceWechatTimeline([...mirrors.slice(0, 14), wx('day-wx', '2025-03-23 15:20', '当天下午她发来微信。'),
      ...mirrors.slice(14, 16), wx('day-tomorrow', '2025-03-24 00:10', '第二天只有微信。'), ...mirrors.slice(16)]);
    s.replaceStoryRecap({ segments: [
      { fromTurn: 0, fromWechat: 0, coversThroughTurn: 7, coversWechatCount: 1, text: '2025.03.23\n线索：柜台\n\n当天上半段。' },
      { fromTurn: 7, fromWechat: 1, coversThroughTurn: 44, coversWechatCount: 2, text: datedRecap }
    ] });
    s.resetChatRenderWindow();
    s.showChatModelSelector.value = true;
    return 13;
  }, { datedRecap, longDay });
  const firstOfDay = page.locator(`[data-chat-index="${dayStartIndex}"]`);
  check('当天第一条 RP 在长历史的初始渲染窗口之外', await firstOfDay.count() === 0);
  await panel.getByRole('button', { name: '查看前情提要' }).click();
  check('提要保留原文换行，只有有效的独立日期成为按钮', await previewBody.textContent() === datedRecap
    && await previewBody.getByRole('button').count() === 3);
  await preview.getByRole('button', { name: '跳到 2025-03-24 的 RP 原文' }).click();
  await preview.getByRole('status').filter({ hasText: '只有可定位的微信记录' }).waitFor();
  await preview.getByRole('button', { name: '跳到 2025-03-26 的 RP 原文' }).click();
  await preview.getByRole('status').filter({ hasText: '没有可确认' }).waitFor();
  check('只含微信或日期无法确认时在预览内提示并保留窗口', await preview.isVisible() && await firstOfDay.count() === 0);
  await preview.getByRole('button', { name: '跳到 2025-03-23 的 RP 原文' }).press('Enter');
  await preview.waitFor({ state: 'hidden' });
  check('手机上从第二段重复日期用键盘回跳，加载旧楼层并定位当日第一条 RP', await firstOfDay.evaluate(row => {
    const scroll = row.closest('.rp-chat-scroll');
    const inset = parseFloat(getComputedStyle(scroll).paddingTop);
    return row.textContent.includes('原文里的白色封条') && document.activeElement === row
      && Math.abs(row.getBoundingClientRect().top - scroll.getBoundingClientRect().top - inset) < 4;
  }));

  stage = 'day-rp';
  const beforeDay = requests.length;
  await page.evaluate(async () => { const app = window.__APP_PROXY__; app.userInput = '查一下 2025.03.23 当天的原始记录'; await app.sendMessage(); });
  const rpRequests = requests.slice(beforeDay);
  const dayPages = rpRequests.at(-1).messages.filter(message => message.role === 'tool').map(message => unpack(JSON.parse(message.content)));
  const dayResults = dayPages.flatMap(page => page.results);
  check('RP 真实工具续写按日期直接分页，跨提要段还原 RP 与微信交错原文', rpRequests.length >= 3
    && rpRequests[0].tools.some(tool => tool.function.name === 'tool_read_history_day')
    && rpRequests[0].messages.some(message => message.role === 'system' && message.content.includes('直接用 tool_read_history_day'))
    && !JSON.stringify(rpRequests[0].messages).includes('原文里的白色封条')
    && [...new Set(dayResults.map(record => record.recordId))].join() === 'rp:day-first,wechat:day-wx,rp:day-user,rp:day-later'
    && dayResults.some(record => record.recordId === 'rp:day-user' && record.dateBasis === 'between_same_day_anchors')
    && dayResults.filter(record => record.recordId === 'rp:day-later').map(record => record.text).join('').endsWith(longDay)
    && dayPages.at(-1).nextCursor === null);
  stage = 'day-wechat';
  const beforeDayWechat = requests.length;
  await page.evaluate(async () => {
    const app = window.__APP_PROXY__; await app.openWechat(); app.wechatInput = '3月23日下午你在微信怎么说的？';
    await app.sendWechatMessage();
  });
  const dayWechat = requests.at(-1).messages.filter(message => message.role === 'tool').map(message => unpack(JSON.parse(message.content))).at(-1);
  check('微信实际工具调用也可按天读取，渠道筛选只返回当天微信', requests.length === beforeDayWechat + 2
    && requests[beforeDayWechat].tools.some(tool => tool.function.name === 'tool_read_history_day')
    && dayWechat?.results.length === 1 && dayWechat.results[0].recordId === 'wechat:day-wx');
  check('0 JavaScript异常', errors.length === 0); console.log(`${checks}/${checks} passed`);
})().catch(async error => { console.error(error); console.error({ errors, requestCount: requests.length }); fs.writeFileSync(path.join(OUT, 'requests.json'), JSON.stringify(requests, null, 2)); if (page) await page.screenshot({ path: path.join(OUT, 'failure.png') }); process.exitCode = 1; })
  .finally(async () => { progressResponse?.destroy(); await browser?.close(); server.close(); });
