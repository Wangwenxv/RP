/**
 * RP-Hub 应用模块 02 · 用户人设、应用设置、API 提供商与模型槽位
 *
 * 拆分自原 assets/js/app.js 中 setup() 的第 526–893 行。
 * 本文件是一个 App 模块函数，在 app.js 的 setup() 里按序号依次调用。
 *
 * 约定：
 * - 模块内顶层的 const/let 就是原 setup() 的顶层声明，语义保持不变；
 * - 每个声明会镜像到共享上下文 __s（return 给模板用的也是它）；
 * - 跨模块引用统一写作 __s.<name>；可被重新赋值的变量直接驻留在 __s 上；
 * - 文件顶部的全局辅助（ref/computed、RPHubXxx、bootstrap 常量）由 app.js
 *   顶部与 7 个基础 JS 提供，经典 script 共享全局词法作用域，直接用即可。
 */
(function () {
    window.RPHubAppSections = window.RPHubAppSections || {};
    window.RPHubAppSections.stateSettings = function (__s) {
        const user = reactive({
            name: '请前往设置自定义你的名称',
            description: '',
            preferences: '',
            avatar: '',
            person: 'second', //记录人称偏好：second 或 third
        });
        __s.user = user;
        const replaceUserNamePlaceholder = (value) => String(value ?? '')
            .replace(/\{\{\s*user\s*\}\}/gi, () => String(user.name || '').trim());
        __s.replaceUserNamePlaceholder = replaceUserNamePlaceholder;
        // 提示词中同时解析双方身份；按本轮角色读取，不缓存上一个角色的名字。
        const replacePromptNamePlaceholders = (value) => replaceUserNamePlaceholder(value)
            .replace(/\{\{\s*char\s*\}\}/gi, (placeholder) => String(__s.currentCharacter?.value?.name || '').trim() || placeholder);
        __s.replacePromptNamePlaceholders = replacePromptNamePlaceholders;
        const buildUserInfoPrompt = () => BUILTIN_PROMPTS.buildUserInfoPrompt(user);
        __s.buildUserInfoPrompt = buildUserInfoPrompt;
        const getCurrentCharacterPrompt = () => BUILTIN_PROMPTS.buildCharacterPrompt(__s.currentCharacter.value);
        __s.getCurrentCharacterPrompt = getCurrentCharacterPrompt;
        const userProfiles = ref([]);
        __s.userProfiles = userProfiles;
        const activeProfileId = ref(null);
        __s.activeProfileId = activeProfileId;
        const showProfileDropdown = ref(false);
        __s.showProfileDropdown = showProfileDropdown;
        watch(user, (newVal) => {
            if (activeProfileId.value && userProfiles.value.length > 0) {
                const profileIndex = userProfiles.value.findIndex(p => p.uuid === activeProfileId.value);
                if (profileIndex !== -1) {
                    const currentProfile = userProfiles.value[profileIndex];
                    if (currentProfile.name !== newVal.name ||
                        currentProfile.description !== newVal.description ||
                        currentProfile.preferences !== newVal.preferences ||
                        currentProfile.avatar !== newVal.avatar ||
                        currentProfile.person !== newVal.person) {
                        userProfiles.value[profileIndex] = JSON.parse(JSON.stringify(newVal));
                        userProfiles.value[profileIndex].uuid = activeProfileId.value;
                    }
                }
            }
        }, { deep: true });
        const MAX_CONTEXT_SIZE = 1000000;
        __s.MAX_CONTEXT_SIZE = MAX_CONTEXT_SIZE;
        const settings = reactive({
            apiUrl: DEFAULT_API_CONFIG.apiUrl,
            apiKey: DEFAULT_API_CONFIG.apiKey,
            apiProviderId: DEFAULT_API_PROVIDER_ID,
            apiProviderKeys: {},
            customApiUrl: '',
            model: DEFAULT_API_CONFIG.qualityModel,
            contextSize: MAX_CONTEXT_SIZE,
            temperature: 1.0,
            reasoningEffort: '',
            stream: true,
            debugModelRequests: true,
            historyRetrievalEnabled: true,
            activeToolAggressiveness: 'adaptive',

            useCharacterBackground: true,
            immersiveMode: false,
            showLatestUsageBar: false,
            preventTruncation: false,
            styleFilterEnabled: true,
            uiTemplateEnabled: false,
            uiTemplateModel: '',
            uiTemplateAnalysisDepth: 4,
            uiTemplateInjectContext: false,
            uiTemplateMainModelAnalysis: true,
            fontFamily: 'modern',
            fontFamilyVersion: 4,
            fontSize: window.innerWidth > 768 ? 16 : 14,
            imageGenKey: '',
            wechatImageApi: { ...window.RPHubImageGeneration.DEFAULTS },
            wechatImagePreset: '',
            wechatImageProfiles: {},
            imageStyle: 'vertical',
            customImageArtists: '',
            imageModel: 'nai-diffusion-4-5-full',
            imageSize: '竖图',
            imageGenCount: 2,
            qualityModel: DEFAULT_API_CONFIG.qualityModel,
            balancedModel: DEFAULT_API_CONFIG.balancedModel,
            fastModel: DEFAULT_API_CONFIG.fastModel,
            visionModel: '',
            wechatVisionFollowsChat: true
        });
        __s.settings = settings;
        __s.wechatImageModels = ref([{ value: window.RPHubImageGeneration.DEFAULTS.model, label: window.RPHubImageGeneration.DEFAULTS.model }]);
        __s.wechatImageModelsLoading = ref(false);
        __s.wechatImageModelStatus = ref('');
        watch(() => settings.wechatImageApi.model, value => {
            if (value && !__s.wechatImageModels.value.some(option => option.value === value)) __s.wechatImageModels.value.push({ value, label: value });
        }, { immediate: true });
        __s.wechatImageProtocols = [{ value: 'openai-images', label: '自然语言 · Images API' },
            { value: 'chat-image', label: '自然语言 · Chat 生图' }, { value: 'sta1n-nai', label: '其他 · STA1N NAI 标签组' }];
        __s.wechatImageSizes = computed(() => settings.wechatImageApi.localService
            ? [{ value: 'auto', label: '自动画幅' }, { value: '768x768', label: '方图 768×768' },
                { value: '1024x1024', label: '方图 1024×1024' }, { value: '1024x768', label: '横图 1024×768' }, { value: '768x1024', label: '竖图 768×1024' }]
            : settings.wechatImageApi.protocol === 'sta1n-nai'
            ? [{ value: '1024x1024', label: '方图' }, { value: '1216x832', label: '横图' }, { value: '832x1216', label: '竖图' }]
            : [{ value: 'auto', label: '由模型决定' }, { value: '1024x1024', label: '方图 1024×1024' }, { value: '1536x1024', label: '横图 1536×1024' }, { value: '1024x1536', label: '竖图 1024×1536' }]);
        __s.imageReferenceModes = [{ value: 'none', label: '不支持参考图' }, { value: 'image_data_urls', label: 'JSON · image_data_urls（YeeMagine）' },
            { value: 'image_urls', label: 'JSON · image_urls（需服务支持 Data URL）' }, { value: 'multipart', label: '文件上传 · image[]（OpenAI）' }, { value: 'chat-content', label: 'Chat · image_url 内容块' }];
        __s.imageResponseFormats = [{ value: 'auto', label: '服务默认（不发送此参数）' }, { value: 'url', label: '图片 URL' }, { value: 'b64_json', label: 'Base64 图片' }];
        __s.imageReferenceEndpoints = [{ value: 'images/edits', label: '/images/edits' }, { value: 'images/generations', label: '/images/generations' }];
        __s.showImageCenterLora = computed(() => window.RPHubImageGeneration.usesImageCenter(settings.wechatImageApi));
        __s.imageServicePreset = computed(() => window.RPHubImageGeneration.selectedPreset(settings));
        const imageServicePresets = [{ id: 'local', label: '本机 Qwen 2.1 Turbo（试验）' },
            { id: 'yeelo', label: 'YeeMagine · gpt-image-2.6' }, { id: 'openai', label: 'OpenAI Images' }, { id: 'sta1n', label: 'STA1N NAI' }];
        __s.imageServicePresets = computed(() => __s.imageServicePreset.value === 'custom' || Object.hasOwn(settings.wechatImageProfiles || {}, 'custom')
            ? [...imageServicePresets, { id: 'custom', label: '自定义' }] : imageServicePresets);
        __s.localImageStudioUrl = computed(() => {
            const G = window.RPHubImageGeneration;
            const config = G.config(settings);
            if (!G.ready({ ...config, enabled: true }) || !config.localService) return '';
            return new URL('/studio', config.baseUrl).href;
        });
        __s.applyImageServicePreset = name => {
            if (!window.RPHubImageGeneration.selectPreset(settings, name)) return;
            const { model, localService, apiKey } = settings.wechatImageApi;
            __s.wechatImageModels.value = model ? [{ value: model, label: model }] : [];
            __s.wechatImageModelStatus.value = localService ? '可打开本机生图调试台查看任务与成图。'
                : apiKey ? '已恢复此服务的配置。' : '请填写此服务的 API Key。';
        };
        __s.loadWechatImageModels = async () => {
            if (__s.wechatImageModelsLoading.value) return;
            __s.wechatImageModelsLoading.value = true; __s.wechatImageModelStatus.value = '';
            const config = window.RPHubImageGeneration.config(settings);
            try {
                const ids = await window.RPHubImageGeneration.models(config);
                if (JSON.stringify(config) !== JSON.stringify(window.RPHubImageGeneration.config(settings))) return;
                __s.wechatImageModels.value = [...new Set([config.model, ...ids])].filter(Boolean).map(value => ({ value, label: value }));
                __s.wechatImageModelStatus.value = `已读取 ${ids.length} 个模型，请选择支持生图的模型；读取列表不会生成图片。`;
            } catch (e) {
                if (JSON.stringify(config) === JSON.stringify(window.RPHubImageGeneration.config(settings))) __s.wechatImageModelStatus.value = e.message;
            }
            finally { __s.wechatImageModelsLoading.value = false; }
        };
        const v5UnsupportedImageStyles = new Set(['r18', 'lolita25d', 'anime']);
        __s.v5UnsupportedImageStyles = v5UnsupportedImageStyles;
        const availableImageStyleOptions = computed(() => String(settings.wechatImageApi.model || '').split(':')[0] === 'nai-diffusion-5-full'
            ? imageStyleOptions.filter(option => !v5UnsupportedImageStyles.has(option.value))
            : imageStyleOptions);
        __s.availableImageStyleOptions = availableImageStyleOptions;
        const getImageModelName = (value) => (imageModelOptions.find(option => option.value === value)?.label
            || imageModelOptions[0].label).replace(/（[^）]*）$/, '');
        __s.getImageModelName = getImageModelName;
        const normalizeFontFamily = (value) => ['modern', 'serif', 'system'].includes(value) ? value : 'modern';
        __s.normalizeFontFamily = normalizeFontFamily;
        const normalizeFontSize = (value) => {
            const size = Number(value);
            return Number.isFinite(size) ? Math.max(12, Math.min(20, Math.round(size))) : 16;
        };
        __s.normalizeFontSize = normalizeFontSize;
        const applyFontFamily = (value) => {
            document.documentElement.dataset.appFont = normalizeFontFamily(value);
        };
        __s.applyFontFamily = applyFontFamily;
        watch(() => settings.fontFamily, applyFontFamily, { immediate: true });
        const showApiProviderSelector = ref(false);
        __s.showApiProviderSelector = showApiProviderSelector;
        const selectedApiProviderId = ref(DEFAULT_API_PROVIDER_ID);
        __s.selectedApiProviderId = selectedApiProviderId;
        const customApiProviderOption = {
            id: 'custom',
            name: '自定义',
            apiUrl: '',
            icon: ''
        };
        __s.customApiProviderOption = customApiProviderOption;
        const customApiProviderOptions = [customApiProviderOption];
        __s.customApiProviderOptions = customApiProviderOptions;
        const isCustomApiProviderId = (id) => id === 'custom';
        __s.isCustomApiProviderId = isCustomApiProviderId;
        const normalizeApiProviderUrl = (url) => String(url || '').replace(/\/+$/, '').toLowerCase();
        __s.normalizeApiProviderUrl = normalizeApiProviderUrl;
        const getApiProviderById = (id) => apiProviderOptions.find(provider => provider.id === id);
        __s.getApiProviderById = getApiProviderById;
        const getApiProviderByUrl = (url) => {
            const currentUrl = normalizeApiProviderUrl(url);
            return apiProviderOptions.find(provider => normalizeApiProviderUrl(provider.apiUrl) === currentUrl);
        };
        __s.getApiProviderByUrl = getApiProviderByUrl;
        const syncCurrentApiKeyToProvider = () => {
            const providerId = settings.apiProviderId || selectedApiProvider.value.id || DEFAULT_API_PROVIDER_ID;
            if (!settings.apiProviderKeys || typeof settings.apiProviderKeys !== 'object' || Array.isArray(settings.apiProviderKeys)) {
                settings.apiProviderKeys = {};
            }
            settings.apiProviderKeys[providerId] = settings.apiKey || '';
            if (isCustomApiProviderId(providerId)) {
                settings.customApiUrl = settings.apiUrl || '';
            }
        };
        __s.syncCurrentApiKeyToProvider = syncCurrentApiKeyToProvider;
        const normalizeApiProviderSettings = (savedSettings = settings) => {
            if (!settings.apiProviderKeys || typeof settings.apiProviderKeys !== 'object' || Array.isArray(settings.apiProviderKeys)) {
                settings.apiProviderKeys = {};
            }
            // 将旧的当前自定义2配置并入唯一的自定义入口。
            if (settings.apiProviderId === 'custom2') {
                settings.apiProviderId = 'custom';
                settings.customApiUrl = savedSettings.customApiUrl2 || settings.apiUrl || '';
                settings.apiProviderKeys.custom = settings.apiKey || settings.apiProviderKeys.custom2 || '';
            }
            delete settings.apiProviderKeys.custom2;
            [...apiProviderOptions, ...customApiProviderOptions].forEach(provider => {
                if (typeof settings.apiProviderKeys[provider.id] !== 'string') {
                    settings.apiProviderKeys[provider.id] = '';
                }
            });

            let provider = getApiProviderById(settings.apiProviderId);
            if (!provider && !isCustomApiProviderId(settings.apiProviderId)) {
                provider = getApiProviderByUrl(settings.apiUrl);
                settings.apiProviderId = provider?.id || DEFAULT_API_PROVIDER_ID;
            }
            if (isCustomApiProviderId(settings.apiProviderId)) {
                settings.customApiUrl = settings.customApiUrl || settings.apiUrl || '';
                settings.apiUrl = settings.customApiUrl;
            } else {
                provider = getApiProviderById(settings.apiProviderId) || getApiProviderById(DEFAULT_API_PROVIDER_ID);
                settings.apiProviderId = provider.id;
                settings.apiUrl = provider.apiUrl;
            }

            selectedApiProviderId.value = settings.apiProviderId;
            if (settings.apiKey && !settings.apiProviderKeys[settings.apiProviderId]) {
                settings.apiProviderKeys[settings.apiProviderId] = settings.apiKey;
            }
            settings.apiKey = settings.apiProviderKeys[settings.apiProviderId] || '';
        };
        __s.normalizeApiProviderSettings = normalizeApiProviderSettings;
        const selectedApiProvider = computed(() => {
            if (isCustomApiProviderId(settings.apiProviderId) || isCustomApiProviderId(selectedApiProviderId.value)) return customApiProviderOption;
            const selectedProvider = getApiProviderById(settings.apiProviderId) || getApiProviderById(selectedApiProviderId.value);
            if (selectedProvider) return selectedProvider;
            return getApiProviderByUrl(settings.apiUrl) || customApiProviderOption;
        });
        __s.selectedApiProvider = selectedApiProvider;
        const isCustomApiProvider = computed(() => isCustomApiProviderId(selectedApiProvider.value.id));
        __s.isCustomApiProvider = isCustomApiProvider;
        const selectApiProvider = (provider) => {
            syncCurrentApiKeyToProvider();
            selectedApiProviderId.value = provider.id;
            settings.apiProviderId = provider.id;
            settings.apiUrl = isCustomApiProviderId(provider.id)
                ? settings.customApiUrl || ''
                : provider.apiUrl;
            settings.apiKey = settings.apiProviderKeys[provider.id] || '';
            showApiProviderSelector.value = false;
        };
        __s.selectApiProvider = selectApiProvider;
        normalizeApiProviderSettings();
        watch(() => settings.apiKey, (newKey) => {
            if (!settings.apiProviderKeys || typeof settings.apiProviderKeys !== 'object' || Array.isArray(settings.apiProviderKeys)) {
                settings.apiProviderKeys = {};
            }
            const providerId = settings.apiProviderId || selectedApiProvider.value.id || DEFAULT_API_PROVIDER_ID;
            if (settings.apiProviderKeys[providerId] !== (newKey || '')) {
                settings.apiProviderKeys[providerId] = newKey || '';
            }
        });
        watch(() => settings.apiUrl, (newUrl) => {
            if (isCustomApiProviderId(settings.apiProviderId)) {
                settings.customApiUrl = newUrl || '';
            }
        });
        const syncSettingsToGenerator = () => {
            const iframe = document.querySelector('iframe[src*="character"]');
            if (iframe && iframe.contentWindow) {
                try {
                    const { wechatImageProfiles, ...generatorSettings } = settings;
                    const syncData = {
                        type: 'SYNC_SETTINGS',
                        settings: JSON.parse(JSON.stringify(generatorSettings))
                    };
                    iframe.contentWindow.postMessage(syncData, '*');
                } catch (e) {
                    console.error('Settings sync failed:', e);
                }
            }
        };
        __s.syncSettingsToGenerator = syncSettingsToGenerator;
        __s.workshopImportPending = false;
        __s.squareImportPending = false;
        const getSquareFrame = () => document.querySelector(`iframe[src="${__s.squareUrl.value}"]`);
        __s.getSquareFrame = getSquareFrame;

        // Each embedded page may only use its own message bridge.
        window.addEventListener('message', async (event) => {
            if (event.data?.type === 'RPH_FORUM_READY' || event.data?.type === 'RPH_FORUM_IMPORT_CARD') {
                const iframe = getSquareFrame();
                if (!iframe || event.source !== iframe.contentWindow || event.origin !== new URL(__s.squareUrl.value).origin) return;
                if (event.data.type === 'RPH_FORUM_READY') {
                    event.source.postMessage({ type: 'RPHUB_IMPORT_READY' }, event.origin);
                    return;
                }
                const { requestId, buffer } = event.data;
                if (typeof requestId !== 'string' || !/^[\w-]{1,80}$/.test(requestId)) return;
                const reply = (result) => event.source.postMessage({ type: 'RPHUB_IMPORT_RESULT', requestId, ...result }, event.origin);
                if (__s.squareImportPending) {
                    reply({ error: '上一张角色卡仍在导入，请稍后再试' });
                    return;
                }
                __s.squareImportPending = true;
                try {
                    if (!(buffer instanceof ArrayBuffer) || !buffer.byteLength || buffer.byteLength > 100 * 1024 * 1024) {
                        throw new Error('角色卡文件无效或超过 100 MB');
                    }
                    const { data } = cardUtils.parsePngCharacterData(buffer);
                    const source = data?.data || data;
                    if (!source || typeof source.name !== 'string' || !source.name.trim()) throw new Error('角色卡缺少有效名称');
                    const avatar = await cardUtils.blobToDataUrl(new Blob([buffer], { type: 'image/png' }));
                    const char = await __s.importCharacterData(data, avatar, { activate: false });
                    try {
                        const index = __s.characters.value.findIndex(item => item.uuid === char.uuid);
                        if (!await __s.selectCharacter(index, false, { silent: true })) throw new Error('切换未完成');
                    } catch (error) {
                        console.error('Square character switch failed:', error);
                        throw new Error('角色卡已导入，但自动切换未完成，请在角色库手动选择，无需重复导入');
                    }
                    reply({ name: char.name });
                } catch (error) {
                    console.error('Square import failed:', error);
                    reply({ error: error.message || '导入失败，请重试' });
                } finally {
                    __s.squareImportPending = false;
                }
                return;
            }

            if (event.data && event.data.type === 'WORKSHOP_READY') {
                if (event.source !== document.querySelector('iframe[src*="character/index.html"]')?.contentWindow) return;
                syncSettingsToGenerator();
            }

            if (event.data?.type === 'WORKSHOP_IMPORT_AND_PLAY') {
                const iframe = document.querySelector('iframe[src*="character/index.html"]');
                if (!iframe || event.source !== iframe.contentWindow || __s.workshopImportPending) return;
                __s.workshopImportPending = true;
                try {
                    if (!event.data.card?.data || typeof event.data.card.data.name !== 'string' || !event.data.card.data.name.trim()) {
                        throw new Error('角色卡缺少名称，请先完善角色卡');
                    }
                    const char = await __s.importCharacterData(event.data.card, event.data.avatar, { askImageGeneration: false });
                    if (__s.currentCharacter.value?.uuid !== char.uuid || __s.currentView.value !== 'chat') {
                        throw new Error('角色卡已导入，暂时未能进入对话，请从角色卡管理中打开');
                    }
                } catch (error) {
                    console.error('Workshop import failed:', error);
                    event.source.postMessage({ type: 'WORKSHOP_IMPORT_RESULT', error: error.message || '导入失败，请重试' }, '*');
                    __s.showToast(error.message || '导入失败，请重试', 'error');
                } finally {
                    __s.workshopImportPending = false;
                }
                return;
            }

            if (event.data?.type === 'REQUEST_RPHUB_API_SETTINGS') {
                const iframe = document.querySelector('iframe[src*="novel/index.html"]');
                if (event.source !== iframe?.contentWindow) return;

                const providers = [
                    ...apiProviderOptions.map(({ id, name, apiUrl, icon }) => ({ id, name, apiUrl, icon })),
                    ...customApiProviderOptions.map(({ id, name }) => ({
                        id,
                        name,
                        apiUrl: settings.customApiUrl || '',
                        icon: ''
                    }))
                ];
                event.source.postMessage({
                    type: 'RPHUB_API_SETTINGS',
                    requestId: event.data.requestId,
                    settings: {
                        apiProviderId: settings.apiProviderId,
                        apiProviderKeys: JSON.parse(JSON.stringify(settings.apiProviderKeys || {})),
                        apiKey: settings.apiKey,
                        customApiUrl: settings.customApiUrl
                    },
                    providers
                }, '*');
            }
        });
        watch(() => [settings.apiUrl, settings.apiKey, settings.model], ([, , newModel]) => {
            if (newModel !== settings.fastModel && newModel !== settings.balancedModel) {
                settings.qualityModel = newModel; // 确保 qualityModel 也同步更新
            }



            // Update currentModelMode based on the actual selected model
            if (newModel === settings.fastModel) {
                currentModelMode.value = 'fast';
            } else if (newModel === settings.balancedModel) {
                currentModelMode.value = 'balanced';
            } else {
                currentModelMode.value = 'quality';
            }

            syncSettingsToGenerator();
        }, { deep: true });

        // Watch image gen and model settings for sync
        watch(() => [settings.imageGenKey, settings.imageModel, settings.imageStyle, settings.customImageArtists, settings.imageGenCount, settings.qualityModel, settings.balancedModel, settings.fastModel, settings.uiTemplateModel, settings.fontFamily, settings.fontFamilyVersion], () => {
            syncSettingsToGenerator();
        });
        const currentModelMode = ref('quality');
        __s.currentModelMode = currentModelMode;
        const isGeminiModel = computed(() => /gemini/i.test(String(settings.model || '')));
        __s.isGeminiModel = isGeminiModel;
        const isTruncationEnabled = computed(() => isGeminiModel.value && settings.preventTruncation);
        __s.isTruncationEnabled = isTruncationEnabled;
        const reasoningEffortOptions = [
            { value: 'none', label: '关闭' },
            { value: 'low', label: '低（Low）' },
            { value: 'medium', label: '中（Medium）' },
            { value: 'high', label: '高（High）' },
            { value: 'max', label: '最高（Max）' },
            { value: '', label: '默认' }
        ];
        __s.reasoningEffortOptions = reasoningEffortOptions;
        const reasoningEffortSlider = computed({
            get: () => Math.max(0, reasoningEffortOptions.findIndex(option => option.value === settings.reasoningEffort)),
            set: index => { settings.reasoningEffort = reasoningEffortOptions[index]?.value || ''; }
        });
        __s.reasoningEffortSlider = reasoningEffortSlider;
        const reasoningEffortLabel = computed(() => reasoningEffortOptions[reasoningEffortSlider.value].label);
        __s.reasoningEffortLabel = reasoningEffortLabel;
        const chatModelSlots = computed(() => [
            { mode: 'quality', model: settings.qualityModel },
            { mode: 'balanced', model: settings.balancedModel },
            { mode: 'fast', model: settings.fastModel }
        ]);
        __s.chatModelSlots = chatModelSlots;

        // 聊天区模型下拉菜单：直接选用接口拉取的模型，不再依赖上面 3 个固定槽位。
        // 槽位数据仍保留（设置页的槽位选择、角色卡自定义模型还在读 quality/balanced/fast）。
        const chatModelMenuModels = computed(() => {
            const query = String(__s.chatModelMenuQuery.value || '').trim().toLowerCase();
            const tag = __s.chatModelMenuTag.value || 'all';
            return (__s.availableModels.value || [])
                .filter(model => {
                    const id = String(model?.id || '').toLowerCase();
                    if (!id) return false;
                    if (tag === 'other') {
                        if (popularModelFamilies.some(family => id.includes(family))) return false;
                    } else if (tag !== 'all' && !id.includes(tag)) {
                        return false;
                    }
                    return !query || id.includes(query);
                })
                .slice()
                .sort((a, b) => String(a.id).localeCompare(String(b.id)));
        });
        __s.chatModelMenuModels = chatModelMenuModels;
        const closeChatModelMenu = () => {
            __s.showChatModelMenu.value = false;
        };
        __s.closeChatModelMenu = closeChatModelMenu;
        const toggleChatModelMenu = () => {
            const next = !__s.showChatModelMenu.value;
            __s.showChatModelMenu.value = next;
            if (!next) return;
            __s.showChatModelSelector.value = false;
            __s.chatModelMenuQuery.value = '';
            __s.chatModelMenuTag.value = 'all';
            // 首次打开还没拉过列表时静默补一次，避免只看到空列表。
            if (!__s.availableModels.value.length && __s.settings.apiKey) {
                __s.fetchModels?.();
            }
        };
        __s.toggleChatModelMenu = toggleChatModelMenu;
        const selectChatModel = (modelId) => {
            if (!modelId) return;
            // 直接写 settings.model；settings.model 的 watch 会同步 qualityModel 与模型模式。
            __s.settings.model = modelId;
            __s.showChatModelMenu.value = false;
            __s.showChatModelSelector.value = false;
        };
        __s.selectChatModel = selectChatModel;
    };
})();
