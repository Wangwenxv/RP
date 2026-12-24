// Real Vue / Edge / IndexedDB, fixture API only: RP exposes the diary search tool, calls it, and continues with the diary entry.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright-core');

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'tmp/character-memory-rp');
const requests = [];
const errors = [];
let browser, page, checks = 0;
const check = (label, value) => { assert.ok(value, label); checks += 1; console.log('PASS ' + label); };

const server = http.createServer((req, res) => {
  const name = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
  const file = path.resolve(ROOT, '.' + decodeURIComponent(name));
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.md': 'text/markdown' })[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('roleplay_hub_update_id', '99999'));
  await page.route('**/*', route => ['fetch', 'xhr'].includes(route.request().resourceType())
    && new URL(route.request().url()).hostname !== '127.0.0.1'
    ? route.fulfill({ contentType: 'application/json', body: '{"data":[],"quota":0}' }) : route.continue());
  await page.route('**/assets/js/app.js?*', route => route.fulfill({
    contentType: 'text/javascript',
    body: fs.readFileSync(path.join(ROOT, 'assets/js/app.js'), 'utf8')
      .replace('const __s = {};', 'const __s = window.__MEMORY_SCOPE__ = {};')
      .replace("app.mount('#app');", "window.__APP_PROXY__ = app.mount('#app');")
  }));
  await page.route('https://mock.local/**', async route => {
    const body = route.request().postDataJSON();
    if (!body) return route.fulfill({ contentType: 'application/json', body: '{"data":[]}' });
    requests.push(body);
    const toolResult = body.messages.find(message => message.role === 'tool');
    const message = toolResult
      ? { role: 'assistant', content: '她想起海边那次，风把头发吹得乱七八糟，自己还比了个耶。' }
      : {
          role: 'assistant', content: '',
          tool_calls: [{
            id: 'memory-rp-1', type: 'function',
            function: { name: 'tool_search_character_memory', arguments: JSON.stringify({ query: '粉紫色球衣 头发被风吹乱 伸手指向镜头' }) }
          }]
        };
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] })
    });
  });

  await page.goto(`http://127.0.0.1:${server.address().port}/index.html`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__MEMORY_SCOPE__?._initComplete && window.__APP_PROXY__);
  await page.locator('.entry-transition').waitFor({ state: 'hidden' });
  await page.evaluate(async () => {
    const s = window.__MEMORY_SCOPE__, app = window.__APP_PROXY__;
    app.showUserSetupModal = false;
    s.user.name = '陈璃';
    s.characters.value.push({
      uuid: 'memory-fixture', name: '苏祈雪', first_mes: '开场', wechatEnabled: true, wechatSpeed: 'fast',
      characterMemory: { src: 'card/suqixue/sqx_memory.md' }
    });
    await app.selectCharacter(0, false, { silent: true });
    await s.ensureStoryRecapLoaded();
    Object.assign(s.settings, { apiUrl: 'https://mock.local/v1', apiKey: 'fixture-secret', model: 'rp-test', stream: false, uiTemplateEnabled: false });
    s.presets.value = [];
    s.worldInfo.value = [];
    s.activeTools.value.forEach(tool => { tool.enabled = false; });
    s.chatHistory.value = [
      { id: 'u1', role: 'user', content: '刚才翻到一张照片。' },
      { id: 'a1', role: 'assistant', content: '她把书合上，凑过来看。' }
    ];
    s.replaceWechatTimeline([
      { channel: 'rp', rpIndex: 0, rpMsgId: 'u1' },
      { channel: 'rp', rpIndex: 1, rpMsgId: 'a1' }
    ]);
    await s.saveChatHistoryNow();
    app.userInput = '你还记得这张照片是哪次吗？'; 
    await app.sendMessage();
  });

  check('RP 请求向模型提供 tool_search_character_memory', requests.length === 2
    && requests[0].tools?.some(tool => tool.function.name === 'tool_search_character_memory'));
  const firstText = JSON.stringify(requests[0].messages);
  check('任务提醒与系统规则强调开场前重要记忆必须调用工具，并说明之后的互动是剧情原文',
    firstText.includes('工具提醒：重要记忆检索：角色在剧情开场前的经历（第一次、初吻、童年、旧约定、在一起多久等）只写在角色手写记忆 memory.md（2012.09以前 至 2025.03.10）')
    && firstText.includes('必须在回答前调用 tool_search_character_memory 核对')
    && firstText.includes('【角色重要记忆｜tool_search_character_memory】')
    && firstText.includes('前情提要和原文里最近提到的一次不代表第一次')
    && firstText.includes('手写记忆只写到 2025.03.10，此后的 RP/微信互动属于剧情原文'));
  check('模型调用后工具结果返回匹配到的日记条目', requests[1].messages.some(message => message.role === 'tool'
    && message.tool_call_id === 'memory-rp-1'
    && message.content.includes('2024.10.28') && /粉紫|海边|头发/.test(message.content)));
  check('工具续写继续原来的 RP 气泡并保留完整调用签名', await page.evaluate(() => {
    const s = window.__MEMORY_SCOPE__;
    const last = s.chatHistory.value.at(-1);
    return last?.role === 'assistant' && last.content.includes('她想起海边那次')
      && Array.isArray(last.toolCalls) && last.toolCalls.some(ui => ui.callName === 'tool_search_character_memory'
        && ui.status === 'done' && ui.resultCount === 1);
  }));
  check('页面无 JS 异常', errors.length === 0);
  await page.screenshot({ path: path.join(OUT, 'smoke.png') });
  console.log(`DONE ${checks}/${checks}`);
  await browser.close();
  server.close();
})().catch(async error => {
  console.error(error);
  if (browser) await browser.close();
  server.close();
  process.exit(1);
});
