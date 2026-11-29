// 课表进真实请求：剧情钟带星期、课表条目进微信 system、RP 与微信读同一格。
// 用法：node tools/refactor/smoke-schedule-clock.cjs
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const ROOT = path.resolve(__dirname, '../..');
const card = JSON.parse(fs.readFileSync(path.join(ROOT, 'card/suqixue/苏祈雪v4.json'), 'utf8')).data;
const entry = card.character_book.entries.find(e => e.comment.startsWith('课表'));
const requests = [], errors = [];
let checks = 0;
const check = (label, value) => { assert.ok(value, label); checks++; console.log('PASS ' + label); };
const server = http.createServer((req, res) => {
  const file = path.resolve(ROOT, '.' + decodeURIComponent(req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0]));
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.marked = { use() {}, parse: text => String(text) }; window.DOMPurify = { sanitize: text => String(text) };
      let value;
      Object.defineProperty(window, 'Vue', { configurable: true, get: () => value, set(v) {
        value = v; if (!v?.createApp || v.createApp.__scheduleTest) return;
        const mounted = v.onMounted;
        v.onMounted = (hook, ...args) => { const root = !v.getCurrentInstance()?.parent; return mounted(async (...args) => { await hook(...args); if (root) window.__READY__ = true; }, ...args); };
        const createApp = v.createApp;
        v.createApp = (...args) => { const app = createApp(...args), mount = app.mount; app.mount = (...args) => { const r = mount.apply(app, args); window.__APP__ = r; return r; }; return app; };
        v.createApp.__scheduleTest = true;
      } });
    });
    await page.route('**/models', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"data":[{"id":"mock"}]}' }));
    await page.route('**/chat/completions', async route => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"messages":[]}' }, finish_reason: 'stop' }] }) });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__READY__, { timeout: 60000 });

    await page.evaluate(payload => {
      const r = window.__APP__;
      r.showUserSetupModal = false; r.user.name = '我';
      r.settings.apiUrl = 'https://mock.local/v1'; r.settings.apiKey = 'fixture'; r.settings.model = 'mock';
      r.characters.push({ uuid: 'schedule-character', name: '苏祈雪', description: '金融系大一', first_mes: '你好',
        wechatEnabled: true, wechatSpeed: 'fast', wechatWorldInfoComments: [payload.entry.comment] });
      return r.selectCharacter(r.characters.length - 1, false, { silent: true });
    }, { entry });
    await page.evaluate(payload => { window.__APP__.worldInfo.push(payload.entry); }, { entry });
    await page.evaluate(() => window.__APP__.openWechat());

    check('默认剧情钟带星期', await page.evaluate(() => window.__APP__.wechatClockStamp === '2025-03-11 18:30（周二）'));

    await page.waitForFunction(() => window.__APP__.wechatClockStamp, { timeout: 30000 });
    await page.evaluate(() => { const r = window.__APP__; r.wechatBurstMode = true; r.wechatInput = '你在上课吗'; });
    await page.waitForFunction(() => window.__APP__.wechatInput === '你在上课吗', { timeout: 10000 });
    await page.evaluate(() => window.__APP__.sendWechatMessage());
    await page.waitForFunction(() => window.__APP__.wechatUnansweredCount > 0, { timeout: 30000 });
    const requestPromise = page.waitForRequest('**/chat/completions', { timeout: 60000 });
    await page.evaluate(() => window.__APP__.requestWechatReplyNow());
    const body = JSON.parse((await requestPromise).postData() || '{}');

    const systemTexts = (body.messages || []).filter(m => m.role === 'system').map(m => String(m.content)).join('\n');
    check('微信 system 里时钟带星期', /【当前剧情钟】2025-03-11 18:30（周二）/.test(systemTexts));
    check('课表条目进入微信请求', systemTexts.includes('[课表·默认日程（她的与她的）]') || systemTexts.includes('[课表·默认日程（她的与他的）]'));
    check('课表内容完整进入请求（含她的与他的）', systemTexts.includes('高等数学A') && systemTexts.includes('计算机组成原理') && systemTexts.includes('中国现当代文学'));

    // 推进到周日上午：无课
    await page.evaluate(() => { window.__APP__.wechatTimeline.push({ id: 'probe', channel: 'wechat', role: 'user', content: '周日', storyAt: window.RPHubWeChatTime.parse('2025-03-16 10:00:00') }); });
    check('推进到周日仍按同一格算星期', await page.evaluate(() => window.__APP__.wechatClockStamp.endsWith('（周日）')));

    check('Vue 页面无运行时异常', errors.length === 0);
    console.log(`${checks} checks passed`);
  } catch (error) {
    console.error('FAIL', error.message);
    if (errors.length) console.error('页面异常：', errors.join(' | '));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
    server.close();
  }
})();
