const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const context = vm.createContext({ window: { RPHubBuiltinContent: {} } });
vm.runInContext(readFileSync(path.join(__dirname, '../../assets/js/core-utils.js'), 'utf8'), context);
const { getApiProviders, normalizeApiProviderSettings } = context.window.RPHubConfig;

test('custom slots keep independent endpoints and keys after normalization or reload', () => {
    const settings = {
        apiProviderId: 'custom3',
        customApiUrls: { custom: 'https://one.invalid/v1', custom2: 'https://two.invalid/v1', custom3: 'https://three.invalid/v1' },
        apiProviderKeys: { custom: 'one', custom2: 'two', custom3: 'three' }
    };
    const normalized = normalizeApiProviderSettings(settings);
    assert.equal(normalized.apiUrl, settings.customApiUrls.custom3);
    assert.equal(normalized.apiKey, 'three');
    assert.deepEqual({ ...normalized.customApiUrls }, settings.customApiUrls);
    assert.equal(normalized.apiProviderKeys.custom2, 'two');
    assert.equal(normalized.apiProviderKeys.custom, 'one');
    assert.deepEqual(normalizeApiProviderSettings(normalized), normalized);
    assert.deepEqual(Array.from(getApiProviders(normalized), option => option.id), ['sta1n', 'deepseek', 'custom', 'custom2', 'custom3']);
});

test('old custom URL fields and legacy active values recover into their own slots', () => {
    const settings = normalizeApiProviderSettings({
        apiProviderId: 'custom2',
        customApiUrl: 'https://one.invalid/v1',
        customApiUrl2: 'https://old-two.invalid/v1',
        apiProviderKeys: { custom: 'one' },
        apiKey: 'two'
    });
    assert.equal(settings.apiProviderId, 'custom2');
    assert.equal(settings.apiUrl, 'https://old-two.invalid/v1');
    assert.equal(settings.apiProviderKeys.custom, 'one');
    assert.equal(settings.apiKey, 'two');
    const withoutId = normalizeApiProviderSettings({ apiUrl: 'https://other.invalid/v1', apiKey: 'legacy' });
    assert.equal(withoutId.apiProviderId, 'custom');
    assert.equal(withoutId.customApiUrls.custom, withoutId.apiUrl);
    assert.equal(withoutId.apiProviderKeys.custom, 'legacy');
});

test('retired presets migrate configured credentials while keeping existing custom slots', () => {
    const old = {
        apiProviderId: 'openrouter',
        apiUrl: 'https://openrouter.ai/api/v1',
        apiKey: 'router',
        customApiUrl: 'https://existing.invalid/v1',
        apiProviderKeys: { custom: 'original', siliconflow: 'flow' }
    };
    const migrated = normalizeApiProviderSettings(old);
    assert.equal(migrated.apiProviderId, 'custom2');
    assert.deepEqual({ ...migrated.customApiUrls }, {
        custom: 'https://existing.invalid/v1', custom2: 'https://openrouter.ai/api/v1', custom3: 'https://api.siliconflow.cn/v1'
    });
    assert.equal(migrated.apiKey, 'router');
    assert.equal(migrated.apiProviderKeys.custom3, 'flow');
    assert.equal(migrated.apiProviderKeys.custom, 'original');
    assert.ok(!Object.hasOwn(migrated.apiProviderKeys, 'openrouter'));
    assert.deepEqual(normalizeApiProviderSettings(migrated), migrated);

    const occupied = normalizeApiProviderSettings({ ...old, customApiUrl2: 'https://second.invalid/v1' });
    assert.equal(occupied.apiProviderId, 'custom3');
    assert.equal(occupied.apiKey, 'router');
    assert.equal(occupied.customApiUrls.custom2, 'https://second.invalid/v1');
    assert.equal(occupied.apiProviderKeys.custom2, '');
});

test('restoring addresses without keys does not create or carry credentials', () => {
    const settings = normalizeApiProviderSettings({
        apiProviderId: 'siliconflow',
        apiUrl: 'https://api.siliconflow.cn/v1',
        customApiUrl: 'https://one.invalid/v1'
    });
    assert.equal(settings.apiProviderId, 'custom3');
    assert.equal(settings.apiKey, '');
    assert.equal(settings.customApiUrls.custom2, '');
    assert.equal(settings.customApiUrls.custom3, 'https://api.siliconflow.cn/v1');
    assert.ok(Object.values(settings.apiProviderKeys).every(key => !key));
});
