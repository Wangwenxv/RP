// 真实 Vue 页面、系统剪贴板与桌面/手机顶栏验证；不请求模型和媒体服务。
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const ROOT = path.resolve(__dirname, '../..'), OUTPUT = path.join(ROOT, 'tmp', 'wechat-transcript');
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const file = path.resolve(ROOT, '.' + (url === '/' ? '/index.html' : url));
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
let checks = 0;
const check = (name, ok) => { assert.ok(ok, name); checks++; console.log('PASS ' + name); };
(async () => {
  let browser;
  const errors = [], requests = [];
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const Renderer = function () {};
      Renderer.prototype.link = (href, title, text) => String(text || '');
      Renderer.prototype.html = token => String(typeof token === 'string' ? token : token?.text || '');
      window.marked = { use() {}, parse: text => String(text), Renderer };
      window.DOMPurify = { sanitize: text => String(text) };
      let value;
      Object.defineProperty(window, 'Vue', { configurable: true, get: () => value, set(v) {
        value = v; if (!v?.createApp || v.createApp.__transcriptTest) return;
        const mounted = v.onMounted;
        v.onMounted = (hook, ...args) => { const root = !v.getCurrentInstance()?.parent;
          return mounted(async (...args) => { await hook(...args); if (root) window.__TRANSCRIPT_READY__ = true; }, ...args); };
        const createApp = v.createApp;
        v.createApp = (...args) => { const app = createApp(...args), mount = app.mount;
          app.mount = (...args) => { const r = mount.apply(app, args); window.__APP_PROXY__ = r; return r; }; return app; };
        v.createApp.__transcriptTest = true;
      } });
    });
    await page.route('**/chat/completions', route => { requests.push(route.request().url()); return route.abort(); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__TRANSCRIPT_READY__, { timeout: 60000 });
    await page.evaluate(async () => {
      const r = window.__APP_PROXY__; r.showUserSetupModal = false; r.user.name = '王文叙';
      r.characters.push({ uuid: 'transcript-character', name: '杨德兵', description: '测试角色', first_mes: '你好', wechatEnabled: true });
      await r.selectCharacter(r.characters.length - 1, false, { silent: true }); await r.openWechat();
    });
    const select = page.getByRole('button', { name: '多选微信消息', exact: true });
    const bar = page.locator('.wx-selection-bar');
    const copySelected = bar.getByRole('button', { name: '复制所选消息' });
    const deleteSelected = bar.getByRole('button', { name: '删除所选消息' });
    const exitSelection = bar.getByRole('button', { name: '取消', exact: true });
    const readClipboard = async () => (await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
    const copyAll = async () => {
      await select.click();
      await bar.getByRole('button', { name: '全选', exact: true }).click();
      await copySelected.click();
      await page.waitForFunction(() => !window.__APP_PROXY__.isWechatCopying);
      await exitSelection.click();
      return readClipboard();
    };
    check('空会话显示多选按钮并禁用', await select.isVisible() && await select.isDisabled());
    await page.evaluate(() => {
      const r = window.__APP_PROXY__, T = window.RPHubWeChatTime;
      const msg = (id, role, type, content, time, extra = {}) => ({ id, role, type, content, channel: 'wechat', storyAt: T.parse(time), ...extra });
      r.wechatTimeline.push(msg('text-a', 'user', 'text', '再试最后一次看看', '2026-11-20 17:43:50'),
        msg('rp', 'user', 'text', '剧情背景不能复制', '2026-11-20 17:44:00', { channel: 'rp' }),
        msg('text-b', 'user', 'text', '真的，感觉就是这个问题了', '2026-11-20 17:44:01'),
        msg('image-a', 'assistant', 'image', '', '2026-11-20 17:45:28', { media: { descriptionOnly: true, caption: '桌面上的门户配置截图' } }),
        msg('voice-a', 'assistant', 'voice', '语音正文不能复制', '2026-11-23 11:55:15', { voice: { duration: 12.1 } }),
        msg('text-c', 'user', 'text', '第一行\n第二行', '2026-11-23 12:01:22'),
        msg('system-a', 'system', 'text', '系统提示不能复制', '2026-11-23 12:01:22'));
      // 可见消息仅两条，复制仍包含窗口外历史。
      r.wechatDisplayLimit = 2;
    });
    check('有记录后按钮可点', await select.isEnabled());
    const expected = '王文叙 11/20 下午5:43:50\n再试最后一次看看\n\n'
      + '王文叙 11/20 下午5:44:01\n真的，感觉就是这个问题了\n\n'
      + '杨德兵 11/20 下午5:45:28\n【image：桌面上的门户配置截图】\n\n'
      + '杨德兵 11/23 上午11:55:15\n【语音 13秒】\n\n'
      + '王文叙 11/23 下午12:01:22\n第一行\n第二行';
    const clipboard = await copyAll();
    check('全选写入系统剪贴板，逐字匹配格式且包括窗口外历史', clipboard === expected);
    check('排除 RP、系统提示、语音正文和资源链接', !/剧情背景不能复制|系统提示不能复制|语音正文不能复制|data:|blob:/.test(clipboard));
    check('未触发模型请求', requests.length === 0);
    // 展示全部少量测试消息，用于截图和单条复制回归。
    await page.evaluate(() => { window.__APP_PROXY__.wechatDisplayLimit = 80; });
    fs.mkdirSync(OUTPUT, { recursive: true });
    await page.screenshot({ path: path.join(OUTPUT, 'wechat-transcript-desktop.png'), animations: 'disabled' });
    const inBounds = () => page.evaluate(() => {
      const root = document.querySelector('.wx-root'), bar = root.querySelector('.wx-bar'), button = bar.querySelector('.wx-select-records');
      const buttons = [...bar.querySelectorAll('button')].map(el => el.getBoundingClientRect());
      const b = button.getBoundingClientRect(), left = bar.querySelector('.wx-bar-left').getBoundingClientRect();
      return b.width >= 30 && b.height >= 36 && buttons.every(r => r.left >= 0 && r.right <= innerWidth)
        && left.right <= b.left && bar.scrollWidth <= bar.clientWidth && root.scrollWidth <= innerWidth;
    });
    check('桌面顶栏按钮和姓名区域不重叠', await inBounds());
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => { window.__APP_PROXY__.currentCharacter.wechatPeerName = '杨德兵（很长的微信备注）'; });
      check(`${width}px 手机顶栏无溢出和重叠，多选入口可见`, await select.isVisible() && await inBounds());
      if (width === 390) await page.screenshot({ path: path.join(OUTPUT, 'wechat-transcript-mobile.png'), animations: 'disabled' });
    }
    await page.evaluate(() => { window.__APP_PROXY__.currentCharacter.wechatPeerName = '杨德兵'; });
    check('手机全选同样写入完整记录', await copyAll() === expected);
    const row = page.locator('.wx-row').filter({ hasText: '再试最后一次看看' });
    check('铅笔图标位于气泡左下方', await row.locator('.wx-tool-btn').evaluate(button => {
      const icon = button.querySelector('use'), bubble = button.closest('.wx-bubble').getBoundingClientRect(), rect = button.getBoundingClientRect();
      return icon.getAttribute('href') === '#wx-i-edit' && Math.abs(rect.left - bubble.left) < 2 && rect.top >= bubble.bottom - 5 && rect.height >= 24;
    }));
    await row.locator('.wx-tool-btn').click();
    await page.locator('.wx-msg-menu').getByRole('button', { name: '复制', exact: true }).click();
    check('单条复制仍只复制正文', await page.evaluate(() => navigator.clipboard.readText()) === '再试最后一次看看');
    const input = page.locator('.wx-composer textarea');
    await input.fill('草稿');
    await page.evaluate(() => { window.__APP_PROXY__.wechatDisplayLimit = 2; });
    await select.click();
    check('未勾选时复制和删除禁用', await copySelected.isDisabled() && await deleteSelected.isDisabled());
    const last = page.locator('.wx-row').filter({ hasText: '第一行' });
    await last.getByRole('checkbox').check();
    await page.getByRole('button', { name: '查看更早的消息' }).click();
    const image = page.locator('.wx-row').filter({ hasText: '桌面上的门户配置截图' });
    await image.click();
    check('加载更早消息保留勾选，点图片行只选中消息', await last.getByRole('checkbox').isChecked()
      && await image.getByRole('checkbox').isChecked() && !(await page.evaluate(() => window.__APP_PROXY__.wechatImagePreview)));
    await copySelected.click();
    await page.waitForFunction(() => !window.__APP_PROXY__.isWechatCopying);
    check('先点较新消息也按聊天顺序复制，保留图片文字占位', await readClipboard() === '杨德兵 11/20 下午5:45:28\n【image：桌面上的门户配置截图】\n\n王文叙 11/23 下午12:01:22\n第一行\n第二行');
    check('320px 多选栏和消息行无横向溢出', await page.evaluate(() => {
      const bar = document.querySelector('.wx-selection-bar'), scroll = document.querySelector('.wx-chat');
      return bar.scrollWidth <= bar.clientWidth && scroll.scrollWidth <= scroll.clientWidth;
    }));
    await page.screenshot({ path: path.join(OUTPUT, 'wechat-selection-mobile.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    check('退出多选后返回原输入栏并保留草稿', await bar.count() === 0 && await input.inputValue() === '草稿');
    await row.locator('.wx-tool-btn').click();
    await page.locator('.wx-msg-menu').getByRole('button', { name: '多选', exact: true }).click();
    check('小铅笔菜单可进入多选并勾选该条', await row.getByRole('checkbox').isChecked() && await bar.getByRole('status').textContent() === '已选 1 条');
    await exitSelection.click();
    // 真实浏览器降级并核对输入框焦点、光标和临时节点清理。
    await page.locator('.wx-composer textarea').fill('草稿');
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
      window.__FALLBACK_COPIES__ = [];
      const original = document.execCommand.bind(document);
      document.execCommand = command => { if (command === 'copy') window.__FALLBACK_COPIES__.push(document.activeElement.value); return original(command); };
      const input = document.querySelector('.wx-composer textarea'); input.focus(); input.setSelectionRange(1, 2);
    });
    const fallback = await page.evaluate(async () => {
      const before = document.querySelectorAll('textarea').length;
      await window.__APP_PROXY__.copyWechatTranscript();
      return { text: window.__FALLBACK_COPIES__.at(-1), cleaned: document.querySelectorAll('textarea').length === before,
        focused: document.activeElement.matches('.wx-composer textarea'), start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd };
    });
    assert.deepEqual(fallback, { text: expected, cleaned: true, focused: true, start: 1, end: 2 });
    check('降级复制逐字完整，移除临时节点并恢复草稿光标', true);

    await page.evaluate(async () => {
      const r = window.__APP_PROXY__, store = window.RPHubStorage;
      const scopeId = r.currentCharacter.uuid, id = 'doc-copy-delete';
      const doc = { id, scopeId, ownerId: scopeId, name: '删除附件.txt', bytes: 4, chunkCount: 1 };
      const recap = { coversThroughTurn: 0, coversWechatCount: 3, segments: [
        { fromTurn: 0, fromWechat: 0, coversThroughTurn: 0, coversWechatCount: 1, text: '保留的提要' },
        { fromTurn: 0, fromWechat: 1, coversThroughTurn: 0, coversWechatCount: 3, text: '涉及被删消息的提要' }
      ] };
      r.storyRecap = recap;
      await store.setScopedStoredValues(scopeId, { story_recap: recap });
      await store.setStoredValues([['wechat_document_index', [doc]], [`wechat_document_blob_${id}`, new Blob(['test'])],
        [`wechat_document_reader_${id}`, { summary: '阅读笔记' }], [`wechat_document_chunk_${id}_0`, { text: 'test' }]]);
      r.wechatTimeline.push({ id: 'file-to-delete', channel: 'wechat', type: 'document', role: 'assistant', document: doc });
    });
    await select.click();
    const toDelete = page.locator('.wx-row').filter({ hasText: '真的，感觉就是这个问题了' });
    const file = page.locator('.wx-row').filter({ hasText: '删除附件.txt' });
    await toDelete.getByRole('checkbox').check();
    await file.getByRole('checkbox').check();
    await deleteSelected.click();
    await page.getByText(/确定删除选中的 2 条微信消息/).waitFor();
    const confirmation = page.getByRole('heading', { name: '确认操作', exact: true }).locator('xpath=../..');
    await confirmation.getByRole('button', { name: '取消', exact: true }).click();
    check('取消删除保留选中记录与勾选', await toDelete.getByRole('checkbox').isChecked() && await file.getByRole('checkbox').isChecked());
    await deleteSelected.click();
    await confirmation.getByRole('button', { name: '确认', exact: true }).click();
    await page.waitForFunction(() => !window.__APP_PROXY__.isConversationClearing && !window.__APP_PROXY__.isWechatSelecting);
    const savedDeletion = await page.evaluate(async () => {
      const r = window.__APP_PROXY__, store = window.RPHubStorage, scope = r.currentCharacter.uuid;
      const timeline = await store.getScopedStoredValue('wechat_timeline', scope);
      const recap = await store.getScopedStoredValue('story_recap', scope);
      const documents = await store.getStoredValue('wechat_document_index');
      return { wechat: timeline.filter(item => item.channel === 'wechat').map(item => item.id),
        keepsMirror: timeline.some(item => item.id === 'rp' && item.channel === 'rp'), recap: recap.coversWechatCount,
        segments: recap.segments.length, documents: documents.length, hasBlob: !!await store.getStoredValue('wechat_document_blob_doc-copy-delete'),
        hasReader: !!await store.getStoredValue('wechat_document_reader_doc-copy-delete'), hasChunk: !!await store.getStoredValue('wechat_document_chunk_doc-copy-delete_0') };
    });
    assert.deepEqual(savedDeletion, { wechat: ['text-a', 'image-a', 'voice-a', 'text-c', 'system-a'], keepsMirror: true,
      recap: 1, segments: 1, documents: 0, hasBlob: false, hasReader: false, hasChunk: false });
    check('确认后只删除所选消息，落盘同步裁剪提要并回收文件', true);
    check('多选复制与删除均未请求模型', requests.length === 0);
    check('页面无 JavaScript 错误', errors.length === 0);
    console.log(`ALL PASS (${checks} checks); screenshots: ${OUTPUT}`);
  } catch (error) { console.error(error); process.exitCode = 1; }
  finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
})();
