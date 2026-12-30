(function () {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    DEFAULT_STATS,
    MESSAGE_TYPES,
    SUPPORTED_TAB_URLS
  } = globalThis.NanoX.constants;
  const { evaluateDecision, detectChromeInfo, buildSetupGuidance } = globalThis.NanoX.scoring;

  let currentSettings = { ...DEFAULT_SETTINGS };

  const els = {
    enabled: document.getElementById('enabled'),
    enableX: document.getElementById('enableX'),
    enableFacebook: document.getElementById('enableFacebook'),
    geminiApiKey: document.getElementById('geminiApiKey'),
    toggleKeyBtn: document.getElementById('toggle-key-btn'),
    saveKeyBtn: document.getElementById('save-key-btn'),
    geminiModel: document.getElementById('geminiModel'),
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

  function renderSettings(settings) {
    currentSettings = { ...DEFAULT_SETTINGS, ...settings };
    els.enabled.checked = Boolean(currentSettings.enabled);
    els.enableX.checked = Boolean(currentSettings.enableX);
    els.enableFacebook.checked = Boolean(currentSettings.enableFacebook);
    els.geminiApiKey.value = currentSettings.geminiApiKey || '';
    els.geminiModel.value = currentSettings.geminiModel || DEFAULT_SETTINGS.geminiModel;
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
    els.aiDot.className = `status-dot status-${state}`;
    els.aiDetail.textContent = status?.detail || '';

    if (state === 'available') {
      els.aiStatusLabel.textContent = 'Gemini API Ready';
    } else if (status?.missingApiKey) {
      els.aiStatusLabel.textContent = 'Gemini API Key Needed';
    } else {
      els.aiStatusLabel.textContent = 'Gemini API Error';
    }

    renderSetupGuide(status);
  }

  async function refreshAiStatus(options = {}) {
    const resp = await sendMessageAsync({
      type: MESSAGE_TYPES.CHECK_AI_STATUS,
      payload: {
        verify: Boolean(options.verify),
        geminiModel: currentSettings.geminiModel || DEFAULT_SETTINGS.geminiModel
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
      detail: resp?.error || 'Could not reach background service worker.'
    };
    renderAiStatus(fallback);
    return fallback;
  }

  async function saveApiKeyAndVerify() {
    const trimmedKey = (els.geminiApiKey.value || '').trim();
    els.geminiApiKey.value = trimmedKey;
    els.saveKeyBtn.disabled = true;
    els.saveKeyBtn.textContent = trimmedKey ? 'Verifying…' : 'Saving…';

    try {
      await savePartialSettings({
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
    els.testResult.textContent = `Running Gemini API (${currentSettings.geminiModel})…`;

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
      const lines = [
        `Model: ${modelUsed} (Gemini API)`,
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
