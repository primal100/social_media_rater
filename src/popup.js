(function () {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    DEFAULT_STATS,
    MESSAGE_TYPES,
    DECISION_MODEL_QUESTIONS,
    SUPPORTED_TAB_URLS
  } = globalThis.NanoX.constants;
  const { evaluateDecision, detectChromeInfo, buildSetupGuidance } = globalThis.NanoX.scoring;

  let currentSettings = { ...DEFAULT_SETTINGS };
  let lastAiStatus = null;

  const els = {
    enabled: document.getElementById('enabled'),
    enableX: document.getElementById('enableX'),
    enableFacebook: document.getElementById('enableFacebook'),
    modelBackend: document.getElementById('modelBackend'),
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
    initAiBtn: document.getElementById('init-ai-btn'),
    progressWrap: document.getElementById('download-progress-wrap'),
    progressFill: document.getElementById('download-progress-fill'),
    progressText: document.getElementById('download-progress-text'),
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
    els.modelBackend.value = currentSettings.modelBackend || 'auto';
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

  function engineDisplayName(engine) {
    if (engine === 'decision_model') return 'DecisionModel';
    if (engine === 'prompt_api') return 'Prompt API (Nano)';
    return 'On-device AI';
  }

  async function openChromePage(url, buttonEl) {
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
      btn.addEventListener('click', () => openChromePage(action.url, btn));
      els.setupActions.appendChild(btn);
    }
  }

  function renderAiStatus(status) {
    lastAiStatus = status || null;
    const state = status?.availability || 'unavailable';
    const engineName = engineDisplayName(status?.activeEngine);
    els.aiDot.className = `status-dot status-${state}`;
    els.aiDetail.textContent = status?.detail || '';

    if (state === 'available') {
      els.aiStatusLabel.textContent = `${engineName} Ready`;
      els.initAiBtn.hidden = true;
      els.progressWrap.hidden = true;
    } else if (state === 'downloadable') {
      els.aiStatusLabel.textContent = `${engineName} Download Needed`;
      els.initAiBtn.hidden = false;
      els.initAiBtn.disabled = false;
      els.initAiBtn.textContent = 'Download Model';
    } else if (state === 'downloading') {
      els.aiStatusLabel.textContent = `Downloading ${engineName}…`;
      els.initAiBtn.hidden = false;
      els.initAiBtn.disabled = false;
      els.initAiBtn.textContent = 'Resume / Check';
    } else {
      els.aiStatusLabel.textContent = `${engineName} Unavailable`;
      els.initAiBtn.hidden = true;
      els.progressWrap.hidden = true;
    }

    renderSetupGuide(status);
  }

  async function refreshAiStatus() {
    const resp = await sendMessageAsync({
      type: MESSAGE_TYPES.CHECK_AI_STATUS,
      payload: { modelBackend: currentSettings.modelBackend || 'auto' }
    });
    if (resp?.status) {
      renderAiStatus(resp.status);
    } else {
      renderAiStatus({
        availability: 'unavailable',
        activeEngine: 'none',
        detail: resp?.error || 'Could not reach offscreen AI engine.'
      });
    }
  }

  function getPopupDecisionModelApi() {
    return typeof globalThis.DecisionModel !== 'undefined' ? globalThis.DecisionModel : null;
  }

  function getPopupLanguageModelApi() {
    if (typeof globalThis.LanguageModel !== 'undefined') {
      return globalThis.LanguageModel;
    }
    if (globalThis.ai && globalThis.ai.languageModel) {
      return globalThis.ai.languageModel;
    }
    return null;
  }

  // Directly invokes DecisionModel.create() or LanguageModel.create() on button click
  // so Chrome receives the required user gesture for on-device weight download.
  async function initializeAiFromUserGesture() {
    const targetEngine =
      lastAiStatus?.activeEngine && lastAiStatus.activeEngine !== 'none'
        ? lastAiStatus.activeEngine
        : currentSettings.modelBackend === 'prompt_api'
          ? 'prompt_api'
          : 'decision_model';

    const dmApi = getPopupDecisionModelApi();
    const lmApi = getPopupLanguageModelApi();

    const useDecisionModel = targetEngine === 'decision_model' && Boolean(dmApi);
    if (!useDecisionModel && !lmApi) {
      renderAiStatus({
        availability: 'unavailable',
        activeEngine: 'none',
        detail: 'Neither DecisionModel nor LanguageModel is exposed in this Chrome build.'
      });
      return;
    }

    els.initAiBtn.disabled = true;
    els.initAiBtn.textContent = 'Downloading…';
    els.progressWrap.hidden = false;
    els.progressFill.style.width = '5%';
    els.progressText.textContent = '0%';

    const monitor = (m) => {
      m.addEventListener('downloadprogress', (e) => {
        const pct = Math.min(100, Math.max(0, Math.round((e.loaded || 0) * 100)));
        els.progressFill.style.width = `${pct}%`;
        els.progressText.textContent = `${pct}%`;
      });
    };

    try {
      let session;
      if (useDecisionModel) {
        try {
          session = await dmApi.create({
            questions: DECISION_MODEL_QUESTIONS,
            expectedInputs: [{ type: 'text', languages: ['en'] }],
            monitor
          });
        } catch (_) {
          session = await dmApi.create({
            questions: DECISION_MODEL_QUESTIONS,
            monitor
          });
        }
      } else {
        session = await lmApi.create({ monitor });
      }

      if (session && typeof session.destroy === 'function') {
        session.destroy();
      }

      els.progressFill.style.width = '100%';
      els.progressText.textContent = '100%';

      await sendMessageAsync({ type: MESSAGE_TYPES.RESET_SESSION });
      await refreshAiStatus();
      await rescanOpenFeedTabs();
    } catch (err) {
      els.aiDetail.textContent = `Initialization failed: ${err?.message || String(err)}`;
      els.initAiBtn.disabled = false;
      els.initAiBtn.textContent = 'Retry Download';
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
    els.testResult.textContent = 'Running Gemini Nano on-device…';

    try {
      const resp = await sendMessageAsync({
        type: MESSAGE_TYPES.ANALYZE_POST,
        payload: {
          postId: 'test_' + Date.now(),
          author: '@sample_user',
          text,
          quotedText: '',
          hasMedia: false,
          feedSimilarity: 0,
          modelBackend: currentSettings.modelBackend || 'auto'
        }
      });

      if (!resp?.ok || !resp.scores) {
        els.testResult.textContent = `Error: ${resp?.error || 'Could not score sample post.'}`;
        return;
      }

      const s = resp.scores;
      const decision = evaluateDecision(s, currentSettings);
      const engineUsed = resp.model === 'decision-model' ? 'DecisionModel' : 'Prompt API (Gemini Nano)';
      const lines = [
        `Engine: ${engineUsed}`,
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
    els.modelBackend.addEventListener('change', async () => {
      await savePartialSettings({ modelBackend: els.modelBackend.value });
      await sendMessageAsync({ type: MESSAGE_TYPES.RESET_SESSION });
      await refreshAiStatus();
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

    els.initAiBtn.addEventListener('click', initializeAiFromUserGesture);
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
