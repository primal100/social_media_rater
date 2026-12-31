(function () {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    DEFAULT_STATS,
    MESSAGE_TYPES,
    OPENAI_COMPAT_PRESETS,
    SUPPORTED_TAB_URLS
  } = globalThis.NanoX.constants;
  const {
    evaluateDecision,
    detectChromeInfo,
    buildSetupGuidance,
    formatTokenCount,
    formatUsd,
    isLocalhostUrl,
    isOpenAIDecisionModel
  } = globalThis.NanoX.scoring;

  let currentSettings = { ...DEFAULT_SETTINGS };

  const els = {
    enabled: document.getElementById('enabled'),
    enableX: document.getElementById('enableX'),
    enableFacebook: document.getElementById('enableFacebook'),
    apiProvider: document.getElementById('apiProvider'),
    providerGemini: document.getElementById('provider-gemini'),
    providerOpenaiDirect: document.getElementById('provider-openai-direct'),
    providerDeepseek: document.getElementById('provider-deepseek'),
    providerOpenai: document.getElementById('provider-openai'),
    geminiApiKey: document.getElementById('geminiApiKey'),
    toggleKeyBtn: document.getElementById('toggle-key-btn'),
    saveKeyBtn: document.getElementById('save-key-btn'),
    geminiModel: document.getElementById('geminiModel'),
    openaiDirectApiKey: document.getElementById('openaiDirectApiKey'),
    toggleOpenaiDirectKeyBtn: document.getElementById('toggle-openai-direct-key-btn'),
    saveOpenaiDirectBtn: document.getElementById('save-openai-direct-btn'),
    openaiDirectModel: document.getElementById('openaiDirectModel'),
    openaiReasoningRow: document.getElementById('openai-reasoning-row'),
    openaiReasoningEffort: document.getElementById('openaiReasoningEffort'),
    deepseekApiKey: document.getElementById('deepseekApiKey'),
    toggleDeepseekKeyBtn: document.getElementById('toggle-deepseek-key-btn'),
    saveDeepseekBtn: document.getElementById('save-deepseek-btn'),
    deepseekModel: document.getElementById('deepseekModel'),
    deepseekReasoningEffort: document.getElementById('deepseekReasoningEffort'),
    openaiPreset: document.getElementById('openaiPreset'),
    openaiBaseUrl: document.getElementById('openaiBaseUrl'),
    openaiModel: document.getElementById('openaiModel'),
    openaiApiKey: document.getElementById('openaiApiKey'),
    toggleOpenaiKeyBtn: document.getElementById('toggle-openai-key-btn'),
    saveOpenaiBtn: document.getElementById('save-openai-btn'),
    aiDetectorProvider: document.getElementById('aiDetectorProvider'),
    detectorAiornot: document.getElementById('detector-aiornot'),
    detectorPangram: document.getElementById('detector-pangram'),
    aiornotApiKey: document.getElementById('aiornotApiKey'),
    toggleAiornotKeyBtn: document.getElementById('toggle-aiornot-key-btn'),
    saveAiornotBtn: document.getElementById('save-aiornot-btn'),
    aiornotStatus: document.getElementById('aiornot-status'),
    openAiornotBtn: document.getElementById('open-aiornot-btn'),
    pangramApiKey: document.getElementById('pangramApiKey'),
    togglePangramKeyBtn: document.getElementById('toggle-pangram-key-btn'),
    savePangramBtn: document.getElementById('save-pangram-btn'),
    pangramStatus: document.getElementById('pangram-status'),
    openPangramBtn: document.getElementById('open-pangram-btn'),
    cacheEnabled: document.getElementById('cacheEnabled'),
    showBadges: document.getElementById('showBadges'),
    highlightPosts: document.getElementById('highlightPosts'),
    dimRepetitivePosts: document.getElementById('dimRepetitivePosts'),
    highlightThreshold: document.getElementById('highlightThreshold'),
    highlightThresholdVal: document.getElementById('highlightThresholdVal'),
    repetitivenessHighlightThreshold: document.getElementById('repetitivenessHighlightThreshold'),
    repetitivenessHighlightThresholdVal: document.getElementById('repetitivenessHighlightThresholdVal'),
    aiGeneratedHighlightThreshold: document.getElementById('aiGeneratedHighlightThreshold'),
    aiGeneratedHighlightThresholdVal: document.getElementById('aiGeneratedHighlightThresholdVal'),
    autoDismissEnabled: document.getElementById('autoDismissEnabled'),
    autoSettings: document.getElementById('auto-settings'),
    engagementFarmingThreshold: document.getElementById('engagementFarmingThreshold'),
    engagementFarmingThresholdVal: document.getElementById('engagementFarmingThresholdVal'),
    ragebaitThreshold: document.getElementById('ragebaitThreshold'),
    ragebaitThresholdVal: document.getElementById('ragebaitThresholdVal'),
    abusiveThreshold: document.getElementById('abusiveThreshold'),
    abusiveThresholdVal: document.getElementById('abusiveThresholdVal'),
    aiSlopThreshold: document.getElementById('aiSlopThreshold'),
    aiSlopThresholdVal: document.getElementById('aiSlopThresholdVal'),
    autoDismissDelayMs: document.getElementById('autoDismissDelayMs'),
    skipDetailFocalPost: document.getElementById('skipDetailFocalPost'),

    aiDot: document.getElementById('ai-dot'),
    aiStatusLabel: document.getElementById('ai-status-label'),
    aiDetail: document.getElementById('ai-detail'),
    setupGuide: document.getElementById('setup-guide'),
    setupHeadline: document.getElementById('setup-headline'),
    setupSteps: document.getElementById('setup-steps'),
    setupActions: document.getElementById('setup-actions'),

    statAnalyzed: document.getElementById('stat-analyzed'),
    statHighlighted: document.getElementById('stat-highlighted'),
    statDismissed: document.getElementById('stat-dismissed'),
    statApiRequests: document.getElementById('stat-api-requests'),
    statCacheHits: document.getElementById('stat-cache-hits'),
    statCachedEntries: document.getElementById('stat-cached-entries'),
    statTokens: document.getElementById('stat-tokens'),
    statAiornotRow: document.getElementById('stat-aiornot-row'),
    statAiornot: document.getElementById('stat-aiornot'),
    statPangramRow: document.getElementById('stat-pangram-row'),
    statPangram: document.getElementById('stat-pangram'),
    statCost: document.getElementById('stat-cost'),
    exportCacheBtn: document.getElementById('export-cache-btn'),
    clearCacheBtn: document.getElementById('clear-cache-btn'),

    testInput: document.getElementById('test-input'),
    testRunBtn: document.getElementById('test-run-btn'),
    testResult: document.getElementById('test-result'),

    rescanBtn: document.getElementById('rescan-btn'),
    resetStatsBtn: document.getElementById('reset-stats-btn')
  };

  function sendMessageAsync(message) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response || { ok: false, error: 'No response.' });
      });
    });
  }

  function getActiveModelLabel() {
    if (currentSettings.apiProvider === 'openai') {
      return `OpenAI (${currentSettings.openaiDirectModel || DEFAULT_SETTINGS.openaiDirectModel})`;
    }
    if (currentSettings.apiProvider === 'deepseek') {
      return `DeepSeek (${currentSettings.deepseekModel || DEFAULT_SETTINGS.deepseekModel})`;
    }
    if (currentSettings.apiProvider === 'openai_compatible') {
      return `OpenAI-Compatible (${currentSettings.openaiModel || 'custom'})`;
    }
    return `Gemini API (${currentSettings.geminiModel || DEFAULT_SETTINGS.geminiModel})`;
  }

  function updateProviderPanels(provider) {
    const p = provider || 'gemini';
    els.providerGemini.hidden = p !== 'gemini';
    els.providerOpenaiDirect.hidden = p !== 'openai';
    els.providerDeepseek.hidden = p !== 'deepseek';
    els.providerOpenai.hidden = p !== 'openai_compatible';
  }

  function syncPresetDropdownFromBaseUrl(baseUrl) {
    const clean = String(baseUrl || '').trim().replace(/\/+$/, '').toLowerCase();
    const match = OPENAI_COMPAT_PRESETS.find(
      (preset) => preset.baseUrl && preset.baseUrl.toLowerCase() === clean
    );
    els.openaiPreset.value = match ? match.id : 'custom';
  }

  function updateDetectorPanels(detectorProvider) {
    const p = detectorProvider || 'none';
    els.detectorAiornot.hidden = p !== 'aiornot';
    els.detectorPangram.hidden = p !== 'pangram';
  }

  function renderSettings(settings) {
    currentSettings = { ...DEFAULT_SETTINGS, ...settings };
    els.enabled.checked = Boolean(currentSettings.enabled);
    els.enableX.checked = Boolean(currentSettings.enableX);
    els.enableFacebook.checked = Boolean(currentSettings.enableFacebook);

    const provider = currentSettings.apiProvider || DEFAULT_SETTINGS.apiProvider;
    els.apiProvider.value = provider;
    updateProviderPanels(provider);

    els.geminiApiKey.value = currentSettings.geminiApiKey || '';
    els.geminiModel.value = currentSettings.geminiModel || DEFAULT_SETTINGS.geminiModel;
    els.openaiDirectApiKey.value = currentSettings.openaiDirectApiKey || '';
    els.openaiDirectModel.value =
      currentSettings.openaiDirectModel || DEFAULT_SETTINGS.openaiDirectModel;
    els.openaiReasoningEffort.value =
      currentSettings.openaiReasoningEffort || DEFAULT_SETTINGS.openaiReasoningEffort;
    els.openaiReasoningRow.hidden = isOpenAIDecisionModel(els.openaiDirectModel.value);
    els.deepseekApiKey.value = currentSettings.deepseekApiKey || '';
    els.deepseekModel.value = currentSettings.deepseekModel || DEFAULT_SETTINGS.deepseekModel;
    els.deepseekReasoningEffort.value =
      currentSettings.deepseekReasoningEffort || DEFAULT_SETTINGS.deepseekReasoningEffort;
    els.openaiBaseUrl.value = currentSettings.openaiBaseUrl || DEFAULT_SETTINGS.openaiBaseUrl;
    els.openaiModel.value = currentSettings.openaiModel || DEFAULT_SETTINGS.openaiModel;
    els.openaiApiKey.value = currentSettings.openaiApiKey || '';
    syncPresetDropdownFromBaseUrl(els.openaiBaseUrl.value);

    const detectorProvider =
      currentSettings.aiDetectorProvider ||
      (currentSettings.aiornotEnabled ? 'aiornot' : 'none');
    els.aiDetectorProvider.value = detectorProvider;
    updateDetectorPanels(detectorProvider);
    els.aiornotApiKey.value = currentSettings.aiornotApiKey || '';
    els.pangramApiKey.value = currentSettings.pangramApiKey || '';
    renderAiOrNotStatusText();
    renderPangramStatusText();

    els.cacheEnabled.checked = currentSettings.cacheEnabled !== false;
    els.showBadges.checked = Boolean(currentSettings.showBadges);
    els.highlightPosts.checked = Boolean(currentSettings.highlightPosts);
    els.dimRepetitivePosts.checked = Boolean(currentSettings.dimRepetitivePosts);

    els.highlightThreshold.value = currentSettings.highlightThreshold;
    els.highlightThresholdVal.textContent = currentSettings.highlightThreshold;

    els.repetitivenessHighlightThreshold.value = currentSettings.repetitivenessHighlightThreshold;
    els.repetitivenessHighlightThresholdVal.textContent =
      currentSettings.repetitivenessHighlightThreshold;

    els.aiGeneratedHighlightThreshold.value = currentSettings.aiGeneratedHighlightThreshold;
    els.aiGeneratedHighlightThresholdVal.textContent =
      currentSettings.aiGeneratedHighlightThreshold;

    els.autoDismissEnabled.checked = Boolean(currentSettings.autoDismissEnabled);
    els.autoSettings.classList.toggle('disabled', !currentSettings.autoDismissEnabled);

    els.engagementFarmingThreshold.value = currentSettings.engagementFarmingThreshold;
    els.engagementFarmingThresholdVal.textContent = currentSettings.engagementFarmingThreshold;

    els.ragebaitThreshold.value = currentSettings.ragebaitThreshold;
    els.ragebaitThresholdVal.textContent = currentSettings.ragebaitThreshold;

    els.abusiveThreshold.value = currentSettings.abusiveThreshold;
    els.abusiveThresholdVal.textContent = currentSettings.abusiveThreshold;

    els.aiSlopThreshold.value = currentSettings.aiSlopThreshold;
    els.aiSlopThresholdVal.textContent = currentSettings.aiSlopThreshold;

    els.autoDismissDelayMs.value = String(currentSettings.autoDismissDelayMs);
    els.skipDetailFocalPost.checked = Boolean(currentSettings.skipDetailFocalPost);
  }

  function renderStats(stats) {
    const s = { ...DEFAULT_STATS, ...(stats || {}) };
    els.statAnalyzed.textContent = String(s.analyzed || 0);
    els.statHighlighted.textContent = String(s.highlighted || 0);
    els.statDismissed.textContent = String(s.autoDismissed || 0);
    els.statApiRequests.textContent = String(s.apiRequests || 0);
    els.statCacheHits.textContent = String(s.cacheHits || 0);
    els.statCachedEntries.textContent = String(s.cachedEntries || 0);
    const cachedHint =
      (Number(s.cachedInputTokens) || 0) > 0
        ? ` (${formatTokenCount(s.cachedInputTokens)} cached)`
        : '';
    els.statTokens.textContent = `${formatTokenCount(s.inputTokens)} in${cachedHint} / ${formatTokenCount(s.outputTokens)} out`;
    const aiornotReqs = Number(s.aiornotRequests) || 0;
    const aiornotWords = Number(s.aiornotWords) || 0;
    const pangramReqs = Number(s.pangramRequests) || 0;
    const pangramWords = Number(s.pangramWords) || 0;
    const activeDetector =
      currentSettings.aiDetectorProvider ||
      (currentSettings.aiornotEnabled ? 'aiornot' : 'none');
    els.statAiornotRow.hidden = aiornotReqs === 0 && activeDetector !== 'aiornot';
    els.statAiornot.textContent = `${aiornotReqs} calls / ${formatTokenCount(aiornotWords)} words`;
    els.statPangramRow.hidden = pangramReqs === 0 && activeDetector !== 'pangram';
    els.statPangram.textContent = `${pangramReqs} calls / ${formatTokenCount(pangramWords)} words`;
    els.statCost.textContent = formatUsd(s.estimatedCostUsd);
  }

  function renderAiOrNotStatusText(overrideText, stateClass) {
    els.aiornotStatus.className = `hint aiornot-status${stateClass ? ' ' + stateClass : ''}`;
    if (overrideText) {
      els.aiornotStatus.textContent = overrideText;
      return;
    }
    const hasKey = Boolean((currentSettings.aiornotApiKey || '').trim());
    if (!hasKey) {
      els.aiornotStatus.textContent = 'Add your AI or Not API key and click Save.';
      els.aiornotStatus.classList.add('status-err');
    } else {
      els.aiornotStatus.textContent = 'Active for posts ≥ 250 chars';
      els.aiornotStatus.classList.add('status-ok');
    }
  }

  function renderPangramStatusText(overrideText, stateClass) {
    els.pangramStatus.className = `hint aiornot-status${stateClass ? ' ' + stateClass : ''}`;
    if (overrideText) {
      els.pangramStatus.textContent = overrideText;
      return;
    }
    const hasKey = Boolean((currentSettings.pangramApiKey || '').trim());
    if (!hasKey) {
      els.pangramStatus.textContent = 'Add your Pangram API key and click Save.';
      els.pangramStatus.classList.add('status-err');
    } else {
      els.pangramStatus.textContent = 'Active for posts ≥ 50 chars (pangram-4)';
      els.pangramStatus.classList.add('status-ok');
    }
  }

  async function savePartialSettings(partial) {
    currentSettings = { ...currentSettings, ...partial };
    els.autoSettings.classList.toggle('disabled', !currentSettings.autoDismissEnabled);
    await sendMessageAsync({
      type: MESSAGE_TYPES.UPDATE_SETTINGS,
      payload: partial
    });
  }

  async function openExternalOrChromePage(url, buttonEl) {
    try {
      await chrome.tabs.create({ url });
    } catch (_) {
      try {
        await navigator.clipboard.writeText(url);
        if (buttonEl) {
          const prev = buttonEl.textContent;
          buttonEl.textContent = 'Copied URL!';
          setTimeout(() => {
            buttonEl.textContent = prev;
          }, 1200);
        }
      } catch (_) {
        // Ignore clipboard errors
      }
    }
  }

  function renderSetupGuide(status) {
    const guidance = buildSetupGuidance(status, detectChromeInfo(navigator));
    if (!guidance) {
      els.setupGuide.hidden = true;
      return;
    }

    els.setupGuide.hidden = false;
    els.setupGuide.dataset.code = guidance.code;
    els.setupHeadline.textContent = guidance.headline;

    els.setupSteps.textContent = '';
    for (const step of guidance.steps) {
      const li = document.createElement('li');
      li.textContent = step;
      els.setupSteps.appendChild(li);
    }

    els.setupActions.textContent = '';
    for (const action of guidance.actions || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'setup-link-btn';
      btn.textContent = action.label;
      btn.title = `Open ${action.url}`;
      btn.addEventListener('click', () => openExternalOrChromePage(action.url, btn));
      els.setupActions.appendChild(btn);
    }
  }

  function renderAiStatus(status) {
    const state = status?.availability || 'unavailable';
    const provider = status?.apiProvider || currentSettings.apiProvider || 'gemini';
    const providerTitle =
      provider === 'openai'
        ? 'OpenAI API'
        : provider === 'deepseek'
          ? 'DeepSeek API'
          : provider === 'openai_compatible'
            ? 'OpenAI-Compatible API'
            : 'Gemini API';

    els.aiDot.className = `status-dot status-${state}`;
    els.aiDetail.textContent = status?.detail || '';

    if (state === 'available') {
      els.aiStatusLabel.textContent = `${providerTitle} Ready`;
    } else if (status?.missingApiKey) {
      els.aiStatusLabel.textContent = `${providerTitle} Setup Needed`;
    } else {
      els.aiStatusLabel.textContent = `${providerTitle} Error`;
    }

    renderSetupGuide(status);
  }

  async function refreshAiStatus(options = {}) {
    const resp = await sendMessageAsync({
      type: MESSAGE_TYPES.CHECK_AI_STATUS,
      payload: {
        verify: Boolean(options.verify),
        apiProvider: currentSettings.apiProvider || DEFAULT_SETTINGS.apiProvider,
        geminiModel: currentSettings.geminiModel || DEFAULT_SETTINGS.geminiModel,
        openaiDirectModel: currentSettings.openaiDirectModel || DEFAULT_SETTINGS.openaiDirectModel,
        deepseekModel: currentSettings.deepseekModel || DEFAULT_SETTINGS.deepseekModel,
        openaiBaseUrl: currentSettings.openaiBaseUrl || '',
        openaiModel: currentSettings.openaiModel || ''
      }
    });
    if (resp?.status) {
      renderAiStatus(resp.status);
      return resp.status;
    }
    const fallback = {
      availability: 'unavailable',
      activeEngine: 'gemini_api',
      preferredBackend: 'gemini_api',
      apiProvider: currentSettings.apiProvider || DEFAULT_SETTINGS.apiProvider,
      detail: resp?.error || 'Could not reach background service worker.'
    };
    renderAiStatus(fallback);
    return fallback;
  }

  async function ensureOriginPermission(rawUrl) {
    if (!chrome.permissions || typeof chrome.permissions.request !== 'function') {
      return true;
    }
    try {
      const parsed = new URL(String(rawUrl || '').trim());
      const originPattern = `${parsed.protocol}//${parsed.host}/*`;
      const already = await chrome.permissions.contains({ origins: [originPattern] });
      if (already) return true;
      return await chrome.permissions.request({ origins: [originPattern] });
    } catch (_) {
      return false;
    }
  }

  async function saveApiKeyAndVerify() {
    const trimmedKey = (els.geminiApiKey.value || '').trim();
    els.geminiApiKey.value = trimmedKey;
    els.saveKeyBtn.disabled = true;
    els.saveKeyBtn.textContent = trimmedKey ? 'Verifying…' : 'Saving…';

    try {
      await savePartialSettings({
        apiProvider: 'gemini',
        geminiApiKey: trimmedKey,
        geminiModel: els.geminiModel.value
      });
      const status = await refreshAiStatus({ verify: Boolean(trimmedKey) });
      if (status?.availability === 'available') {
        await rescanOpenFeedTabs();
      }
    } finally {
      els.saveKeyBtn.disabled = false;
      els.saveKeyBtn.textContent = 'Save';
    }
  }

  async function saveOpenAIDirectAndVerify() {
    const trimmedKey = (els.openaiDirectApiKey.value || '').trim();
    els.openaiDirectApiKey.value = trimmedKey;
    els.saveOpenaiDirectBtn.disabled = true;
    els.saveOpenaiDirectBtn.textContent = trimmedKey ? 'Verifying…' : 'Saving…';

    try {
      await savePartialSettings({
        apiProvider: 'openai',
        openaiDirectApiKey: trimmedKey,
        openaiDirectModel: els.openaiDirectModel.value,
        openaiReasoningEffort: els.openaiReasoningEffort.value
      });
      const status = await refreshAiStatus({ verify: Boolean(trimmedKey) });
      if (status?.availability === 'available') {
        await rescanOpenFeedTabs();
      }
    } finally {
      els.saveOpenaiDirectBtn.disabled = false;
      els.saveOpenaiDirectBtn.textContent = 'Save';
    }
  }

  async function saveDeepseekAndVerify() {
    const trimmedKey = (els.deepseekApiKey.value || '').trim();
    els.deepseekApiKey.value = trimmedKey;
    els.saveDeepseekBtn.disabled = true;
    els.saveDeepseekBtn.textContent = trimmedKey ? 'Verifying…' : 'Saving…';

    try {
      await savePartialSettings({
        apiProvider: 'deepseek',
        deepseekApiKey: trimmedKey,
        deepseekModel: els.deepseekModel.value,
        deepseekReasoningEffort: els.deepseekReasoningEffort.value
      });
      const status = await refreshAiStatus({ verify: Boolean(trimmedKey) });
      if (status?.availability === 'available') {
        await rescanOpenFeedTabs();
      }
    } finally {
      els.saveDeepseekBtn.disabled = false;
      els.saveDeepseekBtn.textContent = 'Save';
    }
  }

  async function saveOpenAIConfigAndVerify() {
    const baseUrl = (els.openaiBaseUrl.value || '').trim();
    const model = (els.openaiModel.value || '').trim();
    const apiKey = (els.openaiApiKey.value || '').trim();
    els.openaiBaseUrl.value = baseUrl;
    els.openaiModel.value = model;
    els.openaiApiKey.value = apiKey;

    els.saveOpenaiBtn.disabled = true;
    els.saveOpenaiBtn.textContent = 'Verifying…';

    try {
      await savePartialSettings({
        apiProvider: 'openai_compatible',
        openaiBaseUrl: baseUrl,
        openaiModel: model,
        openaiApiKey: apiKey
      });

      const canVerify = Boolean(baseUrl && model && (apiKey || isLocalhostUrl(baseUrl)));
      if (canVerify) {
        const granted = await ensureOriginPermission(baseUrl);
        if (!granted) {
          renderAiStatus({
            availability: 'unavailable',
            activeEngine: 'gemini_api',
            preferredBackend: 'gemini_api',
            apiProvider: 'openai_compatible',
            detail: `Host permission denied for ${baseUrl}. Click Save to allow access.`
          });
          return;
        }
      }

      const status = await refreshAiStatus({ verify: canVerify });
      if (status?.availability === 'available') {
        await rescanOpenFeedTabs();
      }
    } finally {
      els.saveOpenaiBtn.disabled = false;
      els.saveOpenaiBtn.textContent = 'Save';
    }
  }

  async function saveAiOrNotAndVerify() {
    const trimmedKey = (els.aiornotApiKey.value || '').trim();
    els.aiornotApiKey.value = trimmedKey;
    els.saveAiornotBtn.disabled = true;
    els.saveAiornotBtn.textContent = trimmedKey ? 'Verifying…' : 'Saving…';

    try {
      await savePartialSettings({
        aiDetectorProvider: 'aiornot',
        aiornotEnabled: true,
        aiornotApiKey: trimmedKey
      });

      if (!trimmedKey) {
        renderAiOrNotStatusText();
        return;
      }

      const verify = await sendMessageAsync({
        type: MESSAGE_TYPES.VERIFY_AI_DETECTOR,
        payload: { provider: 'aiornot', apiKey: trimmedKey }
      });

      if (verify?.ok) {
        renderAiOrNotStatusText('Verified — active for posts ≥ 250 chars', 'status-ok');
        await rescanOpenFeedTabs();
      } else {
        renderAiOrNotStatusText(verify?.detail || 'AI or Not verification failed.', 'status-err');
      }
    } finally {
      els.saveAiornotBtn.disabled = false;
      els.saveAiornotBtn.textContent = 'Save';
    }
  }

  async function savePangramAndVerify() {
    const trimmedKey = (els.pangramApiKey.value || '').trim();
    els.pangramApiKey.value = trimmedKey;
    els.savePangramBtn.disabled = true;
    els.savePangramBtn.textContent = trimmedKey ? 'Verifying…' : 'Saving…';

    try {
      await savePartialSettings({
        aiDetectorProvider: 'pangram',
        aiornotEnabled: false,
        pangramApiKey: trimmedKey
      });

      if (!trimmedKey) {
        renderPangramStatusText();
        return;
      }

      const verify = await sendMessageAsync({
        type: MESSAGE_TYPES.VERIFY_AI_DETECTOR,
        payload: { provider: 'pangram', apiKey: trimmedKey }
      });

      if (verify?.ok) {
        renderPangramStatusText('Verified — active for posts ≥ 50 chars', 'status-ok');
        await rescanOpenFeedTabs();
      } else {
        renderPangramStatusText(verify?.detail || 'Pangram verification failed.', 'status-err');
      }
    } finally {
      els.savePangramBtn.disabled = false;
      els.savePangramBtn.textContent = 'Save';
    }
  }

  async function rescanOpenFeedTabs() {
    try {
      const tabs = await chrome.tabs.query({
        url: [...SUPPORTED_TAB_URLS]
      });
      for (const tab of tabs) {
        if (tab.id !== undefined) {
          chrome.tabs.sendMessage(tab.id, { type: MESSAGE_TYPES.CLEAR_CACHE }).catch(() => {});
        }
      }
    } catch (_) {
      // Content scripts still react via storage.onChanged
    }
  }

  async function runTestBench() {
    const text = (els.testInput.value || '').trim();
    if (!text) return;

    els.testRunBtn.disabled = true;
    els.testRunBtn.textContent = 'Scoring…';
    els.testResult.hidden = false;
    els.testResult.textContent = `Running ${getActiveModelLabel()}…`;

    try {
      const resp = await sendMessageAsync({
        type: MESSAGE_TYPES.ANALYZE_POST,
        payload: {
          postId: 'test_' + Date.now(),
          author: '@sample_user',
          text,
          quotedText: '',
          hasMedia: false,
          feedSimilarity: 0
        }
      });

      if (!resp?.ok || !resp.scores) {
        els.testResult.textContent = `Error: ${resp?.error || 'Could not score sample post.'}`;
        return;
      }

      const s = resp.scores;
      const decision = evaluateDecision(s, currentSettings);
      const modelUsed = resp.model || currentSettings.geminiModel;
      const u = resp.usage || {};
      const sourceLabel = resp.cached ? 'local cache (0 tokens, $0.00)' : 'live API';
      const tokenSuffix = u.estimated ? ' [est.]' : '';
      const tokenLine = resp.cached
        ? `Tokens: 0 (cached; original used ${formatTokenCount(resp.cachedUsage?.inputTokens || 0)} in / ${formatTokenCount(resp.cachedUsage?.outputTokens || 0)} out)`
        : `Tokens: ${formatTokenCount(u.inputTokens || 0)} in / ${formatTokenCount(u.outputTokens || 0)} out${tokenSuffix} (${formatUsd(u.estimatedCostUsd || 0)} est.)`;
      let detectorLine = null;
      const det = resp.aiDetector || resp.aiornot;
      if (det && det.enabled) {
        const detName = det.providerLabel || 'AI or Not';
        if (det.used && det.ok) {
          const src = det.cached ? 'cached' : `${det.wordCount || 0} words`;
          detectorLine = `AI Detection: ${detName} (${det.score}%, ${det.verdict}, ${src})`;
        } else if (det.skippedReason === 'too_short') {
          detectorLine = `AI Detection: ${detName} skipped (${det.charCount}/${det.minChars} chars min)`;
        } else if (det.error) {
          detectorLine = `AI Detection: ${detName} error (${det.error})`;
        }
      }
      const lines = [
        `Model: ${modelUsed} (${sourceLabel})`,
        tokenLine,
        ...(detectorLine ? [detectorLine] : []),
        `Engagement Farming: ${s.engagement_farming}/100`,
        `Ragebait: ${s.ragebait}/100`,
        `Repetitiveness: ${s.repetitiveness}/100`,
        `Abusive: ${s.abusive ?? 0}/100`,
        `AI Slop: ${s.ai_slop ?? 0}/100`,
        `AI-Generated: ${s.ai_generated ?? 0}/100`,
        `Reason: ${s.reason}`,
        `Highlight: ${decision.shouldHighlight ? decision.primaryCategory : 'none'}`,
        `Auto-dismiss: ${decision.shouldAutoDismiss ? `YES (${decision.autoDismissReason})` : 'no'}`
      ];
      els.testResult.textContent = lines.join('\n');
      els.testResult.style.whiteSpace = 'pre-line';
    } finally {
      els.testRunBtn.disabled = false;
      els.testRunBtn.textContent = 'Score Post';
    }
  }

  function bindEvents() {
    els.enabled.addEventListener('change', () => {
      savePartialSettings({ enabled: els.enabled.checked });
    });
    els.enableX.addEventListener('change', () => {
      savePartialSettings({ enableX: els.enableX.checked });
    });
    els.enableFacebook.addEventListener('change', () => {
      savePartialSettings({ enableFacebook: els.enableFacebook.checked });
    });

    els.apiProvider.addEventListener('change', async () => {
      const nextProvider = els.apiProvider.value;
      updateProviderPanels(nextProvider);
      await savePartialSettings({ apiProvider: nextProvider });
      await refreshAiStatus();
      await rescanOpenFeedTabs();
    });

    els.toggleKeyBtn.addEventListener('click', () => {
      const showing = els.geminiApiKey.type === 'text';
      els.geminiApiKey.type = showing ? 'password' : 'text';
      els.toggleKeyBtn.textContent = showing ? 'Show' : 'Hide';
    });

    els.saveKeyBtn.addEventListener('click', saveApiKeyAndVerify);
    els.geminiApiKey.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveApiKeyAndVerify();
      }
    });

    els.geminiModel.addEventListener('change', async () => {
      await savePartialSettings({ geminiModel: els.geminiModel.value });
      await refreshAiStatus({ verify: Boolean(currentSettings.geminiApiKey?.trim()) });
      await rescanOpenFeedTabs();
    });

    els.toggleOpenaiDirectKeyBtn.addEventListener('click', () => {
      const showing = els.openaiDirectApiKey.type === 'text';
      els.openaiDirectApiKey.type = showing ? 'password' : 'text';
      els.toggleOpenaiDirectKeyBtn.textContent = showing ? 'Show' : 'Hide';
    });

    els.saveOpenaiDirectBtn.addEventListener('click', saveOpenAIDirectAndVerify);
    els.openaiDirectApiKey.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveOpenAIDirectAndVerify();
      }
    });

    els.openaiDirectModel.addEventListener('change', async () => {
      els.openaiReasoningRow.hidden = isOpenAIDecisionModel(els.openaiDirectModel.value);
      await savePartialSettings({ openaiDirectModel: els.openaiDirectModel.value });
      await refreshAiStatus({ verify: Boolean(currentSettings.openaiDirectApiKey?.trim()) });
      await rescanOpenFeedTabs();
    });

    els.openaiReasoningEffort.addEventListener('change', async () => {
      await savePartialSettings({ openaiReasoningEffort: els.openaiReasoningEffort.value });
      await rescanOpenFeedTabs();
    });

    els.toggleDeepseekKeyBtn.addEventListener('click', () => {
      const showing = els.deepseekApiKey.type === 'text';
      els.deepseekApiKey.type = showing ? 'password' : 'text';
      els.toggleDeepseekKeyBtn.textContent = showing ? 'Show' : 'Hide';
    });

    els.saveDeepseekBtn.addEventListener('click', saveDeepseekAndVerify);
    els.deepseekApiKey.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveDeepseekAndVerify();
      }
    });

    els.deepseekModel.addEventListener('change', async () => {
      await savePartialSettings({ deepseekModel: els.deepseekModel.value });
      await refreshAiStatus({ verify: Boolean(currentSettings.deepseekApiKey?.trim()) });
      await rescanOpenFeedTabs();
    });

    els.deepseekReasoningEffort.addEventListener('change', async () => {
      await savePartialSettings({
        deepseekReasoningEffort: els.deepseekReasoningEffort.value
      });
      await rescanOpenFeedTabs();
    });

    els.openaiPreset.addEventListener('change', () => {
      const preset = OPENAI_COMPAT_PRESETS.find((p) => p.id === els.openaiPreset.value);
      if (preset && preset.baseUrl) {
        els.openaiBaseUrl.value = preset.baseUrl;
        if (preset.model) {
          els.openaiModel.value = preset.model;
        }
      }
    });

    els.openaiBaseUrl.addEventListener('input', () => {
      syncPresetDropdownFromBaseUrl(els.openaiBaseUrl.value);
    });

    els.toggleOpenaiKeyBtn.addEventListener('click', () => {
      const showing = els.openaiApiKey.type === 'text';
      els.openaiApiKey.type = showing ? 'password' : 'text';
      els.toggleOpenaiKeyBtn.textContent = showing ? 'Show' : 'Hide';
    });

    els.saveOpenaiBtn.addEventListener('click', saveOpenAIConfigAndVerify);
    for (const inputEl of [els.openaiBaseUrl, els.openaiModel, els.openaiApiKey]) {
      inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          saveOpenAIConfigAndVerify();
        }
      });
    }

    els.cacheEnabled.addEventListener('change', () => {
      savePartialSettings({ cacheEnabled: els.cacheEnabled.checked });
    });

    els.aiDetectorProvider.addEventListener('change', async () => {
      const nextDetector = els.aiDetectorProvider.value;
      updateDetectorPanels(nextDetector);
      await savePartialSettings({
        aiDetectorProvider: nextDetector,
        aiornotEnabled: nextDetector === 'aiornot'
      });
      renderAiOrNotStatusText();
      renderPangramStatusText();
      await rescanOpenFeedTabs();
    });

    els.toggleAiornotKeyBtn.addEventListener('click', () => {
      const showing = els.aiornotApiKey.type === 'text';
      els.aiornotApiKey.type = showing ? 'password' : 'text';
      els.toggleAiornotKeyBtn.textContent = showing ? 'Show' : 'Hide';
    });

    els.saveAiornotBtn.addEventListener('click', saveAiOrNotAndVerify);
    els.aiornotApiKey.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        saveAiOrNotAndVerify();
      }
    });

    els.openAiornotBtn.addEventListener('click', () => {
      openExternalOrChromePage('https://www.aiornot.com/developers', els.openAiornotBtn);
    });

    els.togglePangramKeyBtn.addEventListener('click', () => {
      const showing = els.pangramApiKey.type === 'text';
      els.pangramApiKey.type = showing ? 'password' : 'text';
      els.togglePangramKeyBtn.textContent = showing ? 'Show' : 'Hide';
    });

    els.savePangramBtn.addEventListener('click', savePangramAndVerify);
    els.pangramApiKey.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        savePangramAndVerify();
      }
    });

    els.openPangramBtn.addEventListener('click', () => {
      openExternalOrChromePage('https://www.pangram.com/api', els.openPangramBtn);
    });

    els.exportCacheBtn.addEventListener('click', async () => {
      els.exportCacheBtn.disabled = true;
      const prev = els.exportCacheBtn.textContent;
      els.exportCacheBtn.textContent = 'Exporting…';
      try {
        const resp = await sendMessageAsync({ type: MESSAGE_TYPES.EXPORT_CACHE });
        if (!resp?.ok) {
          els.exportCacheBtn.textContent = 'Export Failed';
          return;
        }
        const blob = new Blob([JSON.stringify(resp, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const dateStamp = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = `feed-guard-cache-${dateStamp}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        els.exportCacheBtn.textContent = `Exported (${resp.count || 0})`;
      } finally {
        setTimeout(() => {
          els.exportCacheBtn.textContent = prev;
          els.exportCacheBtn.disabled = false;
        }, 1200);
      }
    });

    els.clearCacheBtn.addEventListener('click', async () => {
      els.clearCacheBtn.disabled = true;
      const prev = els.clearCacheBtn.textContent;
      els.clearCacheBtn.textContent = 'Clearing…';
      try {
        const resp = await sendMessageAsync({ type: MESSAGE_TYPES.CLEAR_PERSISTENT_CACHE });
        if (resp?.ok && resp.stats) {
          renderStats(resp.stats);
        }
        els.clearCacheBtn.textContent = 'Cleared!';
      } finally {
        setTimeout(() => {
          els.clearCacheBtn.textContent = prev;
          els.clearCacheBtn.disabled = false;
        }, 900);
      }
    });

    els.showBadges.addEventListener('change', () => {
      savePartialSettings({ showBadges: els.showBadges.checked });
    });
    els.highlightPosts.addEventListener('change', () => {
      savePartialSettings({ highlightPosts: els.highlightPosts.checked });
    });
    els.dimRepetitivePosts.addEventListener('change', () => {
      savePartialSettings({ dimRepetitivePosts: els.dimRepetitivePosts.checked });
    });
    els.autoDismissEnabled.addEventListener('change', () => {
      savePartialSettings({ autoDismissEnabled: els.autoDismissEnabled.checked });
    });
    els.skipDetailFocalPost.addEventListener('change', () => {
      savePartialSettings({ skipDetailFocalPost: els.skipDetailFocalPost.checked });
    });
    els.autoDismissDelayMs.addEventListener('change', () => {
      savePartialSettings({ autoDismissDelayMs: Number(els.autoDismissDelayMs.value) });
    });

    const sliderMap = [
      ['highlightThreshold', 'highlightThresholdVal'],
      ['repetitivenessHighlightThreshold', 'repetitivenessHighlightThresholdVal'],
      ['aiGeneratedHighlightThreshold', 'aiGeneratedHighlightThresholdVal'],
      ['engagementFarmingThreshold', 'engagementFarmingThresholdVal'],
      ['ragebaitThreshold', 'ragebaitThresholdVal'],
      ['abusiveThreshold', 'abusiveThresholdVal'],
      ['aiSlopThreshold', 'aiSlopThresholdVal']
    ];

    for (const [key, valKey] of sliderMap) {
      els[key].addEventListener('input', () => {
        els[valKey].textContent = els[key].value;
      });
      els[key].addEventListener('change', () => {
        savePartialSettings({ [key]: Number(els[key].value) });
      });
    }

    els.testRunBtn.addEventListener('click', runTestBench);

    els.rescanBtn.addEventListener('click', async () => {
      await rescanOpenFeedTabs();
      els.rescanBtn.textContent = 'Re-scanning…';
      setTimeout(() => {
        els.rescanBtn.textContent = 'Re-scan Feed Tabs';
      }, 900);
    });

    els.resetStatsBtn.addEventListener('click', async () => {
      const resp = await sendMessageAsync({ type: MESSAGE_TYPES.RESET_STATS });
      if (resp?.ok) renderStats(resp.stats);
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes.stats?.newValue) {
        renderStats(changes.stats.newValue);
      }
    });
  }

  async function init() {
    bindEvents();
    const [settingsResp, statsResp] = await Promise.all([
      sendMessageAsync({ type: MESSAGE_TYPES.GET_SETTINGS }),
      sendMessageAsync({ type: MESSAGE_TYPES.GET_STATS })
    ]);
    if (settingsResp?.ok) renderSettings(settingsResp.settings);
    if (statsResp?.ok) renderStats(statsResp.stats);
    await refreshAiStatus();
  }

  init();
})();
