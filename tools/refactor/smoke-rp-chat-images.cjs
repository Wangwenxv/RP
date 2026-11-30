// RP upload and tool continuation through real Vue, Canvas and IndexedDB, using a fixture model.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const { chromium } = require('playwright-core');
const ROOT = path.resolve(__dirname, '../..');
const files = ['salad.jpg', 'cat.jpg'].map(name => path.join(ROOT, 'assets/images/wechat', name));
const requests = [], errors = [];
const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = path.resolve(ROOT, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname)));
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
    res.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' })[path.extname(file)] || 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
});
const parts = body => body.messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
const images = body => parts(body).filter(part => part.type === 'image_url').map(part => part.image_url.url);
const freshIds = body => parts(body).filter(part => part.type === 'text' && part.text.startsWith('【本轮新图 #'))
    .map(part => /#([\w-]+)｜/.exec(part.text)[1]);
const textPayload = body => body.messages.map(message => typeof message.content === 'string' ? message.content
    : message.content?.filter(part => part.type === 'text').map(part => part.text).join('\n')).join('\n');
const hasViewer = body => body.tools?.some(tool => tool.function.name === 'tool_view_image');

(async () => {
    let browser;
    try {
        await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
        browser = await chromium.launch({ channel: 'msedge', headless: true });
        const page = await browser.newPage();
        page.on('pageerror', error => errors.push(error.message));
        await page.addInitScript(() => localStorage.setItem('roleplay_hub_update_id', '99999'));
        await page.route('**/*', route => ['fetch', 'xhr'].includes(route.request().resourceType()) && new URL(route.request().url()).hostname !== '127.0.0.1'
            ? route.fulfill({ contentType: 'application/json', body: '{"data":[]}' }) : route.continue());
        await page.route('**/assets/js/app.js?*', route => route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(ROOT, 'assets/js/app.js'), 'utf8')
            .replace('const __s = {};', 'const __s = window.rpImageTest = {};') }));
        let stage = 'fresh', ids = [], legacyId;
        await page.route('https://rp-image-fixture.local/**', async route => {
            const body = route.request().postDataJSON();
            if (!body) return route.fulfill({ contentType: 'application/json', body: '{"data":[]}' });
            requests.push(body);
            let message = { role: 'assistant', content: '她接着说。' };
            if (stage === 'fresh') {
                ids = freshIds(body);
                const metadata = JSON.stringify([
                    { imageId: ids[0], caption: '一碗蔬菜沙拉。' },
                    { imageId: 'foreign-id', caption: '不属于当前回合。' },
                    { imageId: ids[1], caption: '一只黑白猫。' }
                ]);
                const chunks = ['她仔细看了两张图。\n', '<rp_image_', 'descriptions>' + metadata, '</rp_image_descriptions>'];
                const events = chunks.map(content => ({ delta: { content } })).concat({ delta: {}, finish_reason: 'stop' });
                const stream = events.map(choice => `data: ${JSON.stringify({ choices: [choice] })}\n\n`).join('') + 'data: [DONE]\n\n';
                return route.fulfill({ contentType: 'text/event-stream', body: stream });
            }
            if (stage === 'lookup' && !body.messages.some(item => item.role === 'tool')) {
                legacyId = /#(legacy-[\w-]+)｜旧图：桌面/.exec(textPayload(body))?.[1];
                message = { role: 'assistant', content: null,
                    tool_calls: [{ messageIds: [ids[1], legacyId, ids[1]] }, { messageId: ids[1] }, { messageId: 'other-branch-image' }].map((args, index) =>
                        ({ id: 'image-call-' + index, type: 'function', function: { name: 'tool_view_image',
                            arguments: JSON.stringify({ ...args, question: '核对细节' }) } })) };
            }
            if (stage === 'mixed') {
                message = body.messages.some(item => item.role === 'tool')
                    ? { role: 'assistant', content: '她托着下巴看图。<rp_image_descriptions>'
                        + JSON.stringify([{ imageId: freshIds(body)[0], caption: '桌上的蔬菜沙拉。' }]) + '</rp_image_descriptions>' }
                    : { role: 'assistant', content: null, tool_calls: [{ id: 'image-mixed', type: 'function', function: {
                        name: 'tool_view_image', arguments: JSON.stringify({ messageIds: [freshIds(body)[0], ids[1]], question: '请核对旧图' })
                    } }] };
            }
            if (stage === 'malformed') message.content = '她抬起头。<rp_image_descriptions>无效格式</rp_image_descriptions>';
            await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }] }) });
        });
        await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: 'load', timeout: 60000 });
        const ready = () => page.waitForFunction(() => window.rpImageTest?._initComplete);
        await ready();
        await page.evaluate(async () => {
            const s = window.rpImageTest;
            s.showUserSetupModal.value = false;
            s.user.name = '图片测试玩家';
            s.characters.value = [{ uuid: 'rp-image-fixture', name: '测试角色', first_mes: '开场。', wechatEnabled: true }];
            await s.selectCharacter(0, false, { silent: true });
            s.currentView.value = 'chat';
            Object.assign(s.settings, { model: 'fixture-multimodal', visionModel: '', apiUrl: 'https://rp-image-fixture.local/v1', apiKey: 'fixture', stream: true, uiTemplateEnabled: false });
            s.presets.value = [];
            s.worldInfo.value = [];
            s.activeTools.value.forEach(tool => { tool.enabled = false; });
            s.memorySettings.enabled = false;
        });
        const input = page.locator('input[type=file][accept="image/*"][multiple]').first();
        await input.setInputFiles(files);
        await page.waitForFunction(() => window.rpImageTest.pendingChatImages.value.length === 2 && !window.rpImageTest.isPreparingChatImages.value);
        assert.equal(requests.length, 0);
        const send = text => page.evaluate(async text => { const s = window.rpImageTest; s.userInput.value = text; await s.sendMessage(); }, text);
        await send('');
        assert.equal(requests.length, 1);
        assert.equal(requests[0].model, 'fixture-multimodal');
        assert.equal(ids.length, 2);
        assert.equal(images(requests[0]).length, 2);
        assert.ok(images(requests[0]).every(url => url.startsWith('data:image/')));
        assert.ok(!hasViewer(requests[0]));
        await page.waitForFunction(() => [...document.querySelectorAll('.has-user-images img')].filter(img => img.naturalWidth > 0).length === 2);
        const saved = await page.evaluate(async () => {
            const s = window.rpImageTest;
            const user = s.chatHistory.value.find(item => item.imageAttachments?.length);
            const imageAssets = await Promise.all(user.imageAttachments.map(image => s.readRpChatImageBlob(image.assetId)));
            return { attachments: user.imageAttachments, assistant: s.chatHistory.value.at(-1).content,
                mirrored: s.wechatTimeline.value.find(item => item.rpMsgId === user.id)?.content, imageAssets: imageAssets.every(blob => blob instanceof Blob && blob.size > 0),
                context: JSON.stringify(s.lastContextMessages.value) };
        });
        assert.deepEqual(saved.attachments.map(image => image.description), ['一碗蔬菜沙拉。', '一只黑白猫。']);
        assert.ok(saved.attachments.every(image => image.assetId && !image.dataUrl) && saved.imageAssets);
        assert.equal(saved.assistant.trim(), '她仔细看了两张图。');
        assert.match(saved.mirrored, /一只黑白猫/);
        assert.doesNotMatch(saved.context, /data:image\//);
        console.log('PASS selection is local, image-only first turn carries both images, SSE captions stay out of prose and pixels persist');

        stage = 'plain';
        await page.evaluate(() => { window.rpImageTest.settings.stream = false; });
        await send('继续现在的情节。');
        assert.equal(images(requests.at(-1)).length, 0);
        assert.match(textPayload(requests.at(-1)), new RegExp(`#${ids[1]}｜一只黑白猫`));
        assert.equal(requests.at(-1).tool_choice, 'auto');

        const oldDataUrl = images(requests[0])[0];
        await page.evaluate(dataUrl => {
            window.rpImageTest.chatHistory.value.unshift(
                { id: 'legacy-user', role: 'user', content: '', imageAttachments: [{ dataUrl, description: '旧图：桌面' }] },
                { id: 'legacy-reply', role: 'assistant', content: '收到旧照片。' });
        }, oldDataUrl);
        stage = 'lookup';
        const beforeLookup = requests.length;
        await send('核对老图中的细节。');
        const [initial, continued] = requests.slice(beforeLookup);
        assert.equal(requests.length, beforeLookup + 2);
        assert.ok(legacyId && hasViewer(initial));
        assert.equal(images(initial).length, 0);
        assert.deepEqual(images(continued), [images(requests[0])[1], oldDataUrl]);
        const toolIndex = continued.messages.findIndex(item => item.role === 'tool');
        const results = continued.messages.slice(toolIndex, toolIndex + 3).map(item => [item.tool_call_id, JSON.parse(item.content).status]);
        assert.deepEqual(results, [['image-call-0', 'ok'], ['image-call-1', 'ok'], ['image-call-2', 'error']]);
        assert.ok(Array.isArray(continued.messages[toolIndex + 3].content));
        stage = 'plain';
        await send('可以继续了。');
        assert.equal(images(requests.at(-1)).length, 0);
        assert.ok(!requests.at(-1).messages.some(item => item.role === 'tool'));
        console.log('PASS history is text by default, new and legacy pixels are available via a scoped, deduplicated native tool');

        stage = 'mixed';
        await input.setInputFiles(files[0]);
        await page.waitForFunction(() => window.rpImageTest.pendingChatImages.value.length === 1 && !window.rpImageTest.isPreparingChatImages.value);
        const beforeMixed = requests.length;
        await send('再看一张。');
        const [mixedInitial, mixedContinued] = requests.slice(beforeMixed);
        const newId = freshIds(mixedInitial)[0];
        assert.ok(newId && requests.length === beforeMixed + 2);
        assert.deepEqual(freshIds(mixedContinued), [newId]);
        assert.deepEqual(images(mixedContinued), [images(mixedInitial)[0], images(requests[0])[1]]);
        const updatedMirror = await page.evaluate(id => window.rpImageTest.wechatTimeline.value.find(item => item.content?.includes(id))?.content, newId);
        assert.match(updatedMirror, /桌上的蔬菜沙拉/);

        stage = 'malformed';
        await input.setInputFiles(files[0]);
        await page.waitForFunction(() => window.rpImageTest.pendingChatImages.value.length === 1 && !window.rpImageTest.isPreparingChatImages.value);
        await send('再补一张。');
        const undescribedId = freshIds(requests.at(-1))[0];
        stage = 'plain';
        await send('切回剧情。');
        assert.match(textPayload(requests.at(-1)), new RegExp(`#${undescribedId}｜画面尚无描述`));
        assert.doesNotMatch(textPayload(requests.at(-1)), /无效格式/);
        const composer = page.getByRole('textbox', { name: '输入消息', exact: true });
        await composer.focus();
        await page.keyboard.insertText('  **前段');
        const paste = dataUrl => composer.evaluate(async (editor, dataUrl) => {
            const data = new DataTransfer();
            const blob = await (await fetch(dataUrl)).blob();
            data.items.add(new File([blob], '剪贴板图片.png', { type: blob.type }));
            editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        }, dataUrl);
        await paste(oldDataUrl);
        await page.keyboard.insertText('中段**');
        await page.keyboard.press('Shift+Enter');
        const [chooser] = await Promise.all([
            page.waitForEvent('filechooser'), page.getByTitle(/^插入图片，也可以粘贴/).click()
        ]);
        await chooser.setFiles(files[1]);
        await page.keyboard.insertText('后段');
        await page.waitForFunction(() => !window.rpImageTest.isPreparingChatImages.value);
        assert.deepEqual(await composer.locator('.rp-image-tag-open').allTextContents(), ['剪贴板图片.png', 'cat.jpg']);
        const firstTag = composer.locator('.rp-image-tag-open').first();
        await firstTag.hover();
        await page.waitForFunction(() => document.querySelector('.rp-image-peek')?.naturalWidth > 0);
        await firstTag.click();
        const dialog = page.getByRole('dialog', { name: '图片预览' });
        await dialog.locator('img').waitFor();
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await dialog.getByRole('button', { name: '复制图片' }).click();
        await dialog.getByText('图片已复制', { exact: true }).waitFor();
        await page.waitForFunction(async () => (await navigator.clipboard.read()).some(item => item.types.includes('image/png')));
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        await composer.focus();
        await page.keyboard.press('Control+End');
        await paste(oldDataUrl);
        await page.waitForFunction(() => window.rpImageTest.pendingChatImages.value.length === 3
            && !window.rpImageTest.isPreparingChatImages.value);
        await composer.locator('.rp-image-tag-remove').last().click();
        assert.equal(await composer.locator('.rp-image-tag').count(), 2);
        await composer.press('Enter');
        await page.waitForFunction(() => !window.rpImageTest.isConversationBusy.value
            && window.rpImageTest.chatHistory.value.at(-1)?.role === 'assistant');
        const ordered = await page.evaluate(() => window.rpImageTest.chatHistory.value.findLast(message => message.role === 'user'));
        assert.equal(ordered.content, '**前段中段**\n后段');
        assert.deepEqual(ordered.imageAttachments.map(image => image.offset), [4, 9]);
        const sent = page.locator('.rp-inline-image-message').last();
        assert.deepEqual(await sent.locator('.rp-image-tag-open').allTextContents(), ['剪贴板图片.png', 'cat.jpg']);
        assert.equal(await sent.locator('strong .rp-image-tag-open').count(), 1);
        assert.match(await sent.textContent(), /前段剪贴板图片\.png中段\s*cat\.jpg后段/);
        const wire = requests.at(-1).messages.find(message => Array.isArray(message.content) && images({ messages: [message] }).length === 2).content;
        const imageIndexes = wire.flatMap((part, index) => part.type === 'image_url' ? [index] : []);
        assert.match(wire.slice(0, imageIndexes[0]).map(part => part.text).join(''), /前段/);
        assert.match(wire.slice(imageIndexes[0] + 1, imageIndexes[1]).map(part => part.text).join(''), /中段/);
        assert.match(wire.slice(imageIndexes[1] + 1).map(part => part.text).join(''), /后段/);
        assert.doesNotMatch(textPayload(requests.at(-1)), /[\uE000\uE001]/);
        console.log('PASS inline paste and file selection preserve caret order, hover, PNG clipboard copy, removal, Markdown and model content order');

        await page.evaluate(async () => {
            const s = window.rpImageTest;
            await s.saveCharactersNow();
            await s.saveData();
        });
        await page.reload();
        await ready();
        await page.evaluate(() => { const s = window.rpImageTest; s.showUserSetupModal.value = false; s.currentView.value = 'chat'; });
        await page.waitForFunction(() => [...document.querySelectorAll('.has-user-images img')].some(img => img.src.startsWith('blob:') && img.naturalWidth > 0));
        await page.locator('.rp-inline-image-message .rp-image-tag-open').nth(1).click();
        await dialog.locator('img').waitFor();
        const restored = await page.evaluate(() => window.rpImageTest.chatHistory.value.flatMap(item => item.imageAttachments || []));
        assert.ok(restored.some(image => image.id === newId && image.description === '桌上的蔬菜沙拉。'));
        assert.deepEqual(errors, []);
        console.log('PASS malformed captions are hidden, missing metadata can be looked up, and reload restores pixels without page errors');
    } catch (error) {
        console.error(error, errors);
        process.exitCode = 1;
    } finally {
        await browser?.close();
        server.close();
    }
})();
