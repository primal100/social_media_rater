importScripts('shared/constants.js', 'shared/scoring.js');

(function () {
  'use strict';

  const {
    GEMINI_API_BASE_URL,
    DEFAULT_SETTINGS,
    DEFAULT_STATS,
    MESSAGE_TYPES,
    GEMINI_RESPONSE_SCHEMA,
    SYSTEM_PROMPT,
    FEW_SHOT_PROMPTS
  } = globalThis.NanoX.constants;
  const {
    buildGeminiRequestBody,
    extractGeminiResponseText,
    parseModelResponse
  } = globalThis.NanoX.scoring;

  const MAX_CONCURRENT_REQUESTS = 3;
  let activeRequests = 0;
  const requestQueue = [];

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function enqueueGeminiTask(fn) {
    return new Promise((resolve, reject) => {
      const run = () => {
        activeRequests += 1;
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(() => {
            activeRequests -= 1;
            const next = requestQueue.shift();
            if (next) next();
          });
      };

      if (activeRequests < MAX_CONCURRENT_REQUESTS) {
        run();
      } else {
        requestQueue.push(run);
      }
    });
  }

  async function ensureDefaults() {
    const stored = await chrome.storage.local.get(['settings', 'stats']);
    const updates = {};
    if (!stored.settings) {
      updates.settings = { ...DEFAULT_SETTINGS };
    } else {
      updates.settings = {
        ...DEFAULT_SETTINGS,
        ...stored.settings,
        modelBackend: 'gemini_api'
      };
    }
    if (!stored.stats) {
      updates.stats = { ...DEFAULT_STATS };
    } else {
      updates.stats = { ...DEFAULT_STATS, ...stored.stats };
    }
    await chrome.storage.local.set(updates);
    const availability = updates.settings.geminiApiKey?.trim() ? 'available' : 'unavailable';
    await refreshActionBadge(updates.settings, updates.stats, availability);
  }

  async function getSettings() {
    const { settings } = await chrome.storage.local.get('settings');
    return {
      ...DEFAULT_SETTINGS,
      ...(settings || {}),
      modelBackend: 'gemini_api'
    };
  }

  async function getStats() {
    const { stats } = await chrome.storage.local.get('stats');
    return { ...DEFAULT_STATS, ...(stats || {}) };
  }

  async function refreshActionBadge(settings, stats, aiAvailability) {
    try {
      const s = settings || (await getSettings());
      const st = stats || (await getStats());
      const availability =
        aiAvailability || (s.geminiApiKey && s.geminiApiKey.trim() ? 'available' : 'unavailable');

      if (!s.enabled) {
        await chrome.action.setBadgeText({ text: 'OFF' });
        await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
        return;
      }

      if (availability === 'unavailable') {
        await chrome.action.setBadgeText({ text: 'KEY' });
        await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
        return;
      }

      const dismissed = Number(st.autoDismissed || 0);
      if (dismissed > 0) {
        await chrome.action.setBadgeText({ text: dismissed > 99 ? '99+' : String(dismissed) });
        await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
      } else {
        await chrome.action.setBadgeText({ text: '' });
      }
    } catch (_) {
      // Badge API can fail transiently during worker shutdown
    }
  }

  function resolveGeminiConfig(settings, payload) {
    const apiKey = String(payload?.geminiApiKey ?? settings.geminiApiKey ?? '').trim();
    const model = String(
      payload?.geminiModel || settings.geminiModel || DEFAULT_SETTINGS.geminiModel
    ).trim();
    return { apiKey, model };
  }

  async function parseApiError(response) {
    let apiMessage = '';
    try {
      const json = await response.json();
      apiMessage = json?.error?.message || '';
    } catch (_) {
      try {
        apiMessage = (await response.text()).slice(0, 180);
      } catch (_) {
        // Ignore body read error
      }
    }

    if (response.status === 400 && /api key/i.test(apiMessage)) {
      return 'Invalid Gemini API key. Check your key in the popup.';
    }
    if (response.status === 401 || response.status === 403) {
      return apiMessage
        ? `Gemini API auth error (${response.status}): ${apiMessage}`
        : `Gemini API key rejected (${response.status}). Check your key in the popup.`;
    }
    if (response.status === 404) {
      return apiMessage
        ? `Gemini model not found: ${apiMessage}`
        : 'Selected Gemini model was not found. Try switching models in the popup.';
    }
    if (response.status === 429) {
      return 'Gemini API rate limit reached (HTTP 429).';
    }
    return apiMessage
      ? `Gemini API error (${response.status}): ${apiMessage}`
      : `Gemini API request failed (HTTP ${response.status}).`;
  }

  async function checkGeminiStatus(settings, options = {}) {
    const { apiKey, model } = resolveGeminiConfig(settings, options);

    if (!apiKey) {
      return {
        availability: 'unavailable',
        activeEngine: 'gemini_api',
        preferredBackend: 'gemini_api',
        missingApiKey: true,
        model,
        detail: 'Add your Gemini API key in the popup to score posts.'
      };
    }

    if (options.verify) {
      try {
        const url = `${GEMINI_API_BASE_URL}/${encodeURIComponent(model)}`;
        const resp = await fetch(url, {
          method: 'GET',
          headers: {
            'x-goog-api-key': apiKey
          }
        });
        if (!resp.ok) {
          const errMsg = await parseApiError(resp);
          return {
            availability: 'unavailable',
            activeEngine: 'gemini_api',
            preferredBackend: 'gemini_api',
            missingApiKey: false,
            model,
            detail: errMsg
          };
        }
      } catch (err) {
        return {
          availability: 'unavailable',
          activeEngine: 'gemini_api',
          preferredBackend: 'gemini_api',
          missingApiKey: false,
          model,
          detail: `Could not reach Gemini API: ${err?.message || String(err)}`
        };
      }
    }

    return {
      availability: 'available',
      activeEngine: 'gemini_api',
      preferredBackend: 'gemini_api',
      missingApiKey: false,
      model,
      detail: `Gemini API (${model}) is ready. Local on-device models are currently turned off.`
    };
  }

  async function callGeminiAnalyze(postPayload, settings) {
    const { apiKey, model } = resolveGeminiConfig(settings, postPayload);
    if (!apiKey) {
      throw new Error('Missing Gemini API key. Open the Nano Feed Guard popup to add your key.');
    }

    const url = `${GEMINI_API_BASE_URL}/${encodeURIComponent(model)}:generateContent`;
    const body = buildGeminiRequestBody(
      postPayload,
      SYSTEM_PROMPT,
      FEW_SHOT_PROMPTS,
      GEMINI_RESPONSE_SCHEMA
    );

    const maxAttempts = 2;
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(body)
      });

      if (resp.ok) {
        const data = await resp.json();
        const rawText = extractGeminiResponseText(data);
        const scores = parseModelResponse(rawText, postPayload.feedSimilarity || 0);
        return {
          ok: true,
          scores,
          model
        };
      }

      const errMsg = await parseApiError(resp);
      lastError = new Error(errMsg);

      if ((resp.status === 429 || resp.status === 503) && attempt < maxAttempts) {
        await sleep(1200 * attempt);
        continue;
      }
      throw lastError;
    }

    throw lastError || new Error('Gemini API request failed.');
  }

  chrome.runtime.onInstalled.addListener(() => {
    ensureDefaults();
  });

  chrome.runtime.onStartup.addListener(() => {
    ensureDefaults();
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target === 'offscreen') {
      return false;
    }

    (async () => {
      try {
        switch (message.type) {
          case MESSAGE_TYPES.CHECK_AI_STATUS: {
            const currentSettings = await getSettings();
            const status = await checkGeminiStatus(currentSettings, message.payload || {});
            await refreshActionBadge(currentSettings, null, status.availability);
            sendResponse({ ok: true, status });
            break;
          }

          case MESSAGE_TYPES.ANALYZE_POST: {
            const currentSettings = await getSettings();
            const payload = message.payload || {};
            const result = await enqueueGeminiTask(() =>
              callGeminiAnalyze(payload, currentSettings)
            );
            sendResponse(result);
            break;
          }

          case MESSAGE_TYPES.RESET_SESSION: {
            sendResponse({ ok: true });
            break;
          }

          case MESSAGE_TYPES.GET_SETTINGS: {
            const settings = await getSettings();
            sendResponse({ ok: true, settings });
            break;
          }

          case MESSAGE_TYPES.UPDATE_SETTINGS: {
            const current = await getSettings();
            const merged = {
              ...current,
              ...(message.payload || {}),
              modelBackend: 'gemini_api'
            };
            await chrome.storage.local.set({ settings: merged });
            await refreshActionBadge(merged, null);
            sendResponse({ ok: true, settings: merged });
            break;
          }

          case MESSAGE_TYPES.GET_STATS: {
            const stats = await getStats();
            sendResponse({ ok: true, stats });
            break;
          }

          case MESSAGE_TYPES.INCREMENT_STAT: {
            const current = await getStats();
            const deltas = message.payload || {};
            const next = { ...current };
            for (const [key, value] of Object.entries(deltas)) {
              if (key in DEFAULT_STATS && Number.isFinite(Number(value))) {
                next[key] = Math.max(0, (next[key] || 0) + Number(value));
              }
            }
            await chrome.storage.local.set({ stats: next });
            await refreshActionBadge(null, next);
            sendResponse({ ok: true, stats: next });
            break;
          }

          case MESSAGE_TYPES.RESET_STATS: {
            const stats = { ...DEFAULT_STATS };
            await chrome.storage.local.set({ stats });
            await refreshActionBadge(null, stats);
            sendResponse({ ok: true, stats });
            break;
          }

          default:
            sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
        }
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();

    return true;
  });
})();
