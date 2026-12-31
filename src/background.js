if (
  typeof importScripts === 'function' &&
  (!globalThis.NanoX || !globalThis.NanoX.constants || !globalThis.NanoX.scoring)
) {
  importScripts('shared/constants.js', 'shared/scoring.js');
}

(function () {
  'use strict';

  const {
    GEMINI_API_BASE_URL,
    GEMINI_DECISIONS_API_URL,
    OPENAI_API_BASE_URL,
    OPENAI_DECISIONS_API_URL,
    DEEPSEEK_API_BASE_URL,
    AIORNOT_TEXT_API_URL,
    AIORNOT_MIN_TEXT_CHARS,
    AIORNOT_PRICE_PER_MILLION_WORDS,
    PANGRAM_API_BASE_URL,
    PANGRAM_MODEL,
    PANGRAM_MIN_TEXT_CHARS,
    PANGRAM_PRICE_PER_100_WORDS,
    AI_DETECTOR_PROVIDERS,
    API_PROVIDERS,
    GEMINI_MODELS,
    OPENAI_MODELS,
    OPENAI_REASONING_LEVELS,
    DEEPSEEK_MODELS,
    DEEPSEEK_REASONING_LEVELS,
    GEMINI_MODEL_PRICING,
    DEFAULT_SETTINGS,
    DEFAULT_STATS,
    MESSAGE_TYPES,
    GEMINI_RESPONSE_SCHEMA,
    SYSTEM_PROMPT,
    FEW_SHOT_PROMPTS,
    DECISION_MODEL_QUESTIONS
  } = globalThis.NanoX.constants;
  const {
    isGeminiDecisionModel,
    isOpenAIDecisionModel,
    buildCacheKey,
    extractGeminiUsage,
    normalizeOpenAIBaseUrl,
    buildOpenAIChatCompletionsUrl,
    buildOpenAIModelsUrl,
    isLocalhostUrl,
    buildOpenAIChatRequestBody,
    extractOpenAIResponseText,
    buildOpenAIDecisionRequestBody,
    parseOpenAIDecisionResponse,
    buildAiOrNotCacheKey,
    parseAiOrNotResponse,
    buildPangramCacheKey,
    parsePangramResponse,
    applyFeedSimilarityToScores,
    buildGeminiDecisionRequestBody,
    parseGeminiDecisionResponse,
    buildGeminiRequestBody,
    extractGeminiResponseText,
    parseModelResponse
  } = globalThis.NanoX.scoring;

  const MAX_CONCURRENT_REQUESTS = 6;
  const CACHE_DB_NAME = 'FeedGuardCache';
  const CACHE_DB_VERSION = 1;
  const CACHE_STORE_NAME = 'api_cache';
  const MAX_PERSISTENT_CACHE_ENTRIES = 5000;

  let activeRequests = 0;
  const requestQueue = [];
  let statsQueue = Promise.resolve();
  let cacheDbPromise = null;

  function openCacheDb() {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (cacheDbPromise) return cacheDbPromise;
    cacheDbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
            const store = db.createObjectStore(CACHE_STORE_NAME, { keyPath: 'cacheKey' });
            store.createIndex('lastHitAt', 'lastHitAt', { unique: false });
            store.createIndex('createdAt', 'createdAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          cacheDbPromise = null;
          resolve(null);
        };
      } catch (_) {
        cacheDbPromise = null;
        resolve(null);
      }
    });
    return cacheDbPromise;
  }

  async function cacheGet(cacheKey) {
    const db = await openCacheDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
        const req = tx.objectStore(CACHE_STORE_NAME).get(cacheKey);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function cacheCount() {
    const db = await openCacheDb();
    if (!db) return 0;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
        const req = tx.objectStore(CACHE_STORE_NAME).count();
        req.onsuccess = () => resolve(Number(req.result) || 0);
        req.onerror = () => resolve(0);
      } catch (_) {
        resolve(0);
      }
    });
  }

  async function cachePruneIfNeeded(db) {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        const store = tx.objectStore(CACHE_STORE_NAME);
        const countReq = store.count();
        countReq.onsuccess = () => {
          const total = Number(countReq.result) || 0;
          const excess = total - MAX_PERSISTENT_CACHE_ENTRIES;
          if (excess <= 0) {
            resolve(total);
            return;
          }
          let deleted = 0;
          const idx = store.index('lastHitAt');
          const cursorReq = idx.openCursor();
          cursorReq.onsuccess = (e) => {
            const cursor = e.target.result;
            if (cursor && deleted < excess) {
              cursor.delete();
              deleted += 1;
              cursor.continue();
            }
          };
          tx.oncomplete = () => resolve(Math.max(0, total - deleted));
          tx.onerror = () => resolve(total);
        };
        countReq.onerror = () => resolve(0);
      } catch (_) {
        resolve(0);
      }
    });
  }

  async function cachePut(entry) {
    const db = await openCacheDb();
    if (!db) return 0;
    const saved = await new Promise((resolve) => {
      try {
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        tx.objectStore(CACHE_STORE_NAME).put(entry);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch (_) {
        resolve(false);
      }
    });
    if (!saved) return cacheCount();
    return cachePruneIfNeeded(db);
  }

  async function cacheGetAll() {
    const db = await openCacheDb();
    if (!db) return [];
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(CACHE_STORE_NAME, 'readonly');
        const req = tx.objectStore(CACHE_STORE_NAME).getAll();
        req.onsuccess = () => {
          const items = Array.isArray(req.result) ? req.result : [];
          items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          resolve(items);
        };
        req.onerror = () => resolve([]);
      } catch (_) {
        resolve([]);
      }
    });
  }

  async function cacheClearAll() {
    const db = await openCacheDb();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
        tx.objectStore(CACHE_STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  }

  function updateStatsAtomic(mutator) {
    const op = statsQueue.then(async () => {
      const current = await getStats();
      const next = await mutator(current);
      await chrome.storage.local.set({ stats: next });
      await refreshActionBadge(null, next);
      return next;
    });
    statsQueue = op.catch(() => {});
    return op;
  }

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

  const VALID_API_PROVIDERS = new Set(API_PROVIDERS.map((p) => p.id));
  const VALID_AI_DETECTORS = new Set(AI_DETECTOR_PROVIDERS.map((p) => p.id));
  const VALID_GEMINI_MODEL_IDS = new Set(GEMINI_MODELS.map((m) => m.id));
  const VALID_OPENAI_MODEL_IDS = new Set(OPENAI_MODELS.map((m) => m.id));
  const VALID_OPENAI_REASONING = new Set(OPENAI_REASONING_LEVELS.map((r) => r.id));
  const VALID_DEEPSEEK_MODEL_IDS = new Set(DEEPSEEK_MODELS.map((m) => m.id));
  const VALID_DEEPSEEK_REASONING = new Set(DEEPSEEK_REASONING_LEVELS.map((r) => r.id));

  function sanitizeApiProvider(provider) {
    const id = String(provider || '').trim();
    return VALID_API_PROVIDERS.has(id) ? id : DEFAULT_SETTINGS.apiProvider;
  }

  function sanitizeAiDetectorProvider(provider, legacyAiornotEnabled) {
    const id = String(provider || '').trim();
    if (VALID_AI_DETECTORS.has(id)) return id;
    return legacyAiornotEnabled ? 'aiornot' : DEFAULT_SETTINGS.aiDetectorProvider;
  }

  function sanitizeGeminiModel(modelId) {
    const id = String(modelId || '').trim();
    return VALID_GEMINI_MODEL_IDS.has(id) ? id : DEFAULT_SETTINGS.geminiModel;
  }

  function sanitizeOpenAIModel(modelId) {
    const id = String(modelId || '').trim();
    return VALID_OPENAI_MODEL_IDS.has(id) ? id : DEFAULT_SETTINGS.openaiDirectModel;
  }

  function sanitizeOpenAIReasoning(level) {
    const id = String(level || '').trim().toLowerCase();
    return VALID_OPENAI_REASONING.has(id) ? id : DEFAULT_SETTINGS.openaiReasoningEffort;
  }

  function sanitizeDeepSeekModel(modelId) {
    const id = String(modelId || '').trim();
    return VALID_DEEPSEEK_MODEL_IDS.has(id) ? id : DEFAULT_SETTINGS.deepseekModel;
  }

  function sanitizeDeepSeekReasoning(level) {
    const id = String(level || '').trim().toLowerCase();
    return VALID_DEEPSEEK_REASONING.has(id) ? id : DEFAULT_SETTINGS.deepseekReasoningEffort;
  }

  function hasConfiguredProviderCredentials(settings) {
    const cfg = resolveProviderConfig(settings, {});
    if (cfg.provider === 'openai_compatible') {
      if (!cfg.baseUrl || !cfg.model) return false;
      return Boolean(cfg.apiKey || isLocalhostUrl(cfg.baseUrl));
    }
    return Boolean(cfg.apiKey);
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
        apiProvider: sanitizeApiProvider(stored.settings.apiProvider),
        aiDetectorProvider: sanitizeAiDetectorProvider(
          stored.settings.aiDetectorProvider,
          stored.settings.aiornotEnabled
        ),
        geminiModel: sanitizeGeminiModel(stored.settings.geminiModel),
        openaiDirectModel: sanitizeOpenAIModel(stored.settings.openaiDirectModel),
        openaiReasoningEffort: sanitizeOpenAIReasoning(stored.settings.openaiReasoningEffort),
        deepseekModel: sanitizeDeepSeekModel(stored.settings.deepseekModel),
        deepseekReasoningEffort: sanitizeDeepSeekReasoning(stored.settings.deepseekReasoningEffort),
        modelBackend: 'gemini_api'
      };
      updates.settings.aiornotEnabled = updates.settings.aiDetectorProvider === 'aiornot';
    }
    if (!stored.stats) {
      updates.stats = { ...DEFAULT_STATS };
    } else {
      updates.stats = { ...DEFAULT_STATS, ...stored.stats };
    }
    updates.stats.cachedEntries = await cacheCount();
    await chrome.storage.local.set(updates);
    const availability = hasConfiguredProviderCredentials(updates.settings)
      ? 'available'
      : 'unavailable';
    await refreshActionBadge(updates.settings, updates.stats, availability);
  }

  async function getSettings() {
    const { settings } = await chrome.storage.local.get('settings');
    const aiDetectorProvider = sanitizeAiDetectorProvider(
      settings?.aiDetectorProvider,
      settings?.aiornotEnabled
    );
    return {
      ...DEFAULT_SETTINGS,
      ...(settings || {}),
      apiProvider: sanitizeApiProvider(settings?.apiProvider),
      aiDetectorProvider,
      aiornotEnabled: aiDetectorProvider === 'aiornot',
      geminiModel: sanitizeGeminiModel(settings?.geminiModel),
      openaiDirectModel: sanitizeOpenAIModel(settings?.openaiDirectModel),
      openaiReasoningEffort: sanitizeOpenAIReasoning(settings?.openaiReasoningEffort),
      deepseekModel: sanitizeDeepSeekModel(settings?.deepseekModel),
      deepseekReasoningEffort: sanitizeDeepSeekReasoning(settings?.deepseekReasoningEffort),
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
        aiAvailability || (hasConfiguredProviderCredentials(s) ? 'available' : 'unavailable');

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

  function resolveProviderConfig(settings, payload) {
    const provider = sanitizeApiProvider(payload?.apiProvider || settings.apiProvider);

    if (provider === 'openai') {
      const model = sanitizeOpenAIModel(
        payload?.openaiDirectModel ||
          settings.openaiDirectModel ||
          DEFAULT_SETTINGS.openaiDirectModel
      );
      const isDecision = isOpenAIDecisionModel(model);
      return {
        provider: 'openai',
        providerLabel: isDecision ? 'OpenAI Decisions API' : 'OpenAI API',
        apiKey: String(payload?.openaiDirectApiKey ?? settings.openaiDirectApiKey ?? '').trim(),
        model,
        reasoningEffort: isDecision
          ? ''
          : sanitizeOpenAIReasoning(
              payload?.openaiReasoningEffort ||
                settings.openaiReasoningEffort ||
                DEFAULT_SETTINGS.openaiReasoningEffort
            ),
        reasoningStyle: isDecision ? '' : 'openai',
        baseUrl: OPENAI_API_BASE_URL
      };
    }

    if (provider === 'deepseek') {
      return {
        provider: 'deepseek',
        providerLabel: 'DeepSeek API',
        apiKey: String(payload?.deepseekApiKey ?? settings.deepseekApiKey ?? '').trim(),
        model: sanitizeDeepSeekModel(
          payload?.deepseekModel || settings.deepseekModel || DEFAULT_SETTINGS.deepseekModel
        ),
        reasoningEffort: sanitizeDeepSeekReasoning(
          payload?.deepseekReasoningEffort ||
            settings.deepseekReasoningEffort ||
            DEFAULT_SETTINGS.deepseekReasoningEffort
        ),
        reasoningStyle: 'deepseek',
        baseUrl: DEEPSEEK_API_BASE_URL
      };
    }

    if (provider === 'openai_compatible') {
      return {
        provider: 'openai_compatible',
        providerLabel: 'OpenAI-Compatible API',
        apiKey: String(payload?.openaiApiKey ?? settings.openaiApiKey ?? '').trim(),
        model: String(
          payload?.openaiModel ?? settings.openaiModel ?? DEFAULT_SETTINGS.openaiModel
        ).trim(),
        baseUrl: normalizeOpenAIBaseUrl(
          payload?.openaiBaseUrl ?? settings.openaiBaseUrl ?? DEFAULT_SETTINGS.openaiBaseUrl
        )
      };
    }

    return {
      provider: 'gemini',
      providerLabel: 'Gemini API',
      apiKey: String(payload?.geminiApiKey ?? settings.geminiApiKey ?? '').trim(),
      model: sanitizeGeminiModel(
        payload?.geminiModel || settings.geminiModel || DEFAULT_SETTINGS.geminiModel
      ),
      baseUrl: GEMINI_API_BASE_URL
    };
  }

  async function parseApiError(response, providerLabel = 'API') {
    let apiMessage = '';
    try {
      const rawText = (await response.text()).trim();
      if (rawText) {
        try {
          const json = JSON.parse(rawText);
          if (typeof json?.error === 'string') {
            apiMessage = json.error;
          } else if (json?.error?.message) {
            apiMessage = json.error.message;
          } else if (typeof json?.detail === 'string') {
            apiMessage = json.detail;
          } else if (Array.isArray(json?.detail) && json.detail.length > 0) {
            apiMessage = json.detail
              .map((item) => (typeof item === 'string' ? item : item?.msg || JSON.stringify(item)))
              .join('; ');
          } else if (json?.detail && typeof json.detail === 'object') {
            apiMessage = json.detail.message || json.detail.msg || JSON.stringify(json.detail);
          } else if (typeof json?.message === 'string') {
            apiMessage = json.message;
          } else if (typeof json?.msg === 'string') {
            apiMessage = json.msg;
          }
        } catch (_) {
          // Non-JSON response body; fall through to rawText below
        }
        if (!apiMessage) {
          apiMessage = rawText.slice(0, 220);
        }
      }
    } catch (_) {
      // Ignore body read error
    }

    if (response.status === 400 && /api key/i.test(apiMessage)) {
      return `Invalid ${providerLabel} key. Check your key in the popup.`;
    }
    if (response.status === 401 || response.status === 403) {
      return apiMessage
        ? `${providerLabel} auth error (${response.status}): ${apiMessage}`
        : `${providerLabel} key rejected (${response.status}). Check your key in the popup.`;
    }
    if (response.status === 404) {
      return apiMessage
        ? `${providerLabel} model or endpoint not found: ${apiMessage}`
        : `Selected ${providerLabel} model or endpoint was not found.`;
    }
    if (response.status === 429) {
      return `${providerLabel} rate limit reached (HTTP 429).`;
    }
    return apiMessage
      ? `${providerLabel} error (${response.status}): ${apiMessage}`
      : `${providerLabel} request failed (HTTP ${response.status}).`;
  }

  async function checkGeminiStatus(settings, options = {}) {
    const cfg = resolveProviderConfig(settings, options);
    const { provider, providerLabel, apiKey, model, baseUrl } = cfg;

    if (provider === 'openai_compatible') {
      if (!baseUrl) {
        return {
          availability: 'unavailable',
          activeEngine: 'gemini_api',
          preferredBackend: 'gemini_api',
          apiProvider: provider,
          missingApiKey: true,
          model,
          detail: 'Enter an OpenAI-compatible Base URL in the popup.'
        };
      }
      if (!model) {
        return {
          availability: 'unavailable',
          activeEngine: 'gemini_api',
          preferredBackend: 'gemini_api',
          apiProvider: provider,
          missingApiKey: true,
          model,
          detail: 'Enter a Model ID in the popup.'
        };
      }
      if (!apiKey && !isLocalhostUrl(baseUrl)) {
        return {
          availability: 'unavailable',
          activeEngine: 'gemini_api',
          preferredBackend: 'gemini_api',
          apiProvider: provider,
          missingApiKey: true,
          model,
          detail: 'Add your API key in the popup (only optional for localhost).'
        };
      }
    } else if (!apiKey) {
      return {
        availability: 'unavailable',
        activeEngine: 'gemini_api',
        preferredBackend: 'gemini_api',
        apiProvider: provider,
        missingApiKey: true,
        model,
        detail: `Add your ${providerLabel} key in the popup to score posts.`
      };
    }

    if (options.verify) {
      try {
        let resp;
        if (provider === 'gemini') {
          if (isGeminiDecisionModel(model)) {
            resp = await fetch(GEMINI_DECISIONS_API_URL, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey
              },
              body: JSON.stringify({
                model,
                input: 'ping',
                questions: {
                  ok: {
                    type: 'noul',
                    instructions: 'Is this text non-empty?'
                  }
                }
              })
            });
          } else {
            const url = `${GEMINI_API_BASE_URL}/${encodeURIComponent(model)}`;
            resp = await fetch(url, {
              method: 'GET',
              headers: {
                'x-goog-api-key': apiKey
              }
            });
          }
        } else if (provider === 'openai' && isOpenAIDecisionModel(model)) {
          resp = await fetch(OPENAI_DECISIONS_API_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`
            },
            body: JSON.stringify({
              model,
              input: 'ping',
              questions: [
                {
                  type: 'predicate',
                  name: 'ok',
                  instructions: 'Is this text non-empty?'
                }
              ]
            })
          });
        } else {
          // OpenAI Chat, DeepSeek, or OpenAI-compatible verification via GET /models (fallback to minimal chat ping if 404/405)
          const headers = {};
          if (apiKey) {
            headers.Authorization = `Bearer ${apiKey}`;
          }
          const modelsUrl = buildOpenAIModelsUrl(baseUrl);
          resp = await fetch(modelsUrl, { method: 'GET', headers });
          if (resp.status === 404 || resp.status === 405) {
            const chatUrl = buildOpenAIChatCompletionsUrl(baseUrl);
            resp = await fetch(chatUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...headers
              },
              body: JSON.stringify({
                model,
                messages: [{ role: 'user', content: 'Reply OK.' }],
                max_tokens: 4
              })
            });
          }
        }

        if (!resp.ok) {
          const errMsg = await parseApiError(resp, providerLabel);
          return {
            availability: 'unavailable',
            activeEngine: 'gemini_api',
            preferredBackend: 'gemini_api',
            apiProvider: provider,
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
          apiProvider: provider,
          missingApiKey: false,
          model,
          detail: `Could not reach ${providerLabel}: ${err?.message || String(err)}`
        };
      }
    }

    const modeLabel =
      provider === 'gemini'
        ? isGeminiDecisionModel(model)
          ? 'Gemini Decisions API'
          : 'Gemini API'
        : providerLabel;

    return {
      availability: 'available',
      activeEngine: 'gemini_api',
      preferredBackend: 'gemini_api',
      apiProvider: provider,
      missingApiKey: false,
      model,
      detail: `${modeLabel} (${model}) is ready.`
    };
  }

  async function tryServeFromCache(postPayload, settings) {
    if (settings.cacheEnabled === false || postPayload?.bypassCache) {
      return null;
    }
    const { provider, model, reasoningEffort } = resolveProviderConfig(settings, postPayload);
    const cacheKey = buildCacheKey(postPayload, model, provider, reasoningEffort);
    const cached = await cacheGet(cacheKey);
    if (!cached || !cached.scores) {
      return null;
    }

    const now = Date.now();
    cachePut({
      ...cached,
      lastHitAt: now,
      hitCount: (Number(cached.hitCount) || 0) + 1
    }).catch(() => {});

    await updateStatsAtomic((current) => ({
      ...current,
      cacheHits: (Number(current.cacheHits) || 0) + 1
    }));

    const scores = applyFeedSimilarityToScores(cached.scores, postPayload.feedSimilarity || 0);
    return {
      ok: true,
      scores,
      model: cached.model || model,
      provider: cached.provider || provider,
      cached: true,
      usage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0
      },
      cachedUsage: cached.usage || null
    };
  }

  async function callGeminiAnalyze(postPayload, settings) {
    const cfg = resolveProviderConfig(settings, postPayload);
    const { provider, providerLabel, apiKey, model, baseUrl, reasoningEffort, reasoningStyle } = cfg;

    if (provider === 'openai_compatible') {
      if (!baseUrl || !model) {
        throw new Error('Configure your OpenAI-compatible Base URL and Model ID in the Feed Guard popup.');
      }
      if (!apiKey && !isLocalhostUrl(baseUrl)) {
        throw new Error('Missing API key. Open the Feed Guard popup to add your key.');
      }
    } else if (!apiKey) {
      throw new Error(`Missing ${providerLabel} key. Open the Feed Guard popup to add your key.`);
    }

    const isGemini = provider === 'gemini';
    const usesGeminiDecisionsApi = isGemini && isGeminiDecisionModel(model);
    const usesOpenAIDecisionsApi = provider === 'openai' && isOpenAIDecisionModel(model);
    const url = isGemini
      ? usesGeminiDecisionsApi
        ? GEMINI_DECISIONS_API_URL
        : `${GEMINI_API_BASE_URL}/${encodeURIComponent(model)}:generateContent`
      : usesOpenAIDecisionsApi
        ? OPENAI_DECISIONS_API_URL
        : buildOpenAIChatCompletionsUrl(baseUrl);

    const headers = { 'Content-Type': 'application/json' };
    if (isGemini) {
      headers['x-goog-api-key'] = apiKey;
    } else if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    let jsonMode = true;
    let includeReasoning = Boolean(reasoningEffort);
    const buildBody = () =>
      isGemini
        ? usesGeminiDecisionsApi
          ? buildGeminiDecisionRequestBody(postPayload, model, DECISION_MODEL_QUESTIONS)
          : buildGeminiRequestBody(
              postPayload,
              SYSTEM_PROMPT,
              FEW_SHOT_PROMPTS,
              GEMINI_RESPONSE_SCHEMA,
              { model, models: GEMINI_MODELS }
            )
        : usesOpenAIDecisionsApi
          ? buildOpenAIDecisionRequestBody(postPayload, model, DECISION_MODEL_QUESTIONS)
          : buildOpenAIChatRequestBody(
              postPayload,
              model,
              SYSTEM_PROMPT,
              FEW_SHOT_PROMPTS,
              {
                jsonMode,
                reasoningEffort: includeReasoning ? reasoningEffort : '',
                reasoningStyle: reasoningStyle || ''
              }
            );

    const maxAttempts = 2;
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const body = buildBody();
      const resp = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body)
      });

      if (resp.ok) {
        const data = await resp.json();
        const usage = extractGeminiUsage(data, model, GEMINI_MODEL_PRICING, body);
        const baseScores = isGemini
          ? usesGeminiDecisionsApi
            ? parseGeminiDecisionResponse(data, 0)
            : parseModelResponse(extractGeminiResponseText(data), 0)
          : usesOpenAIDecisionsApi
            ? parseOpenAIDecisionResponse(data, 0)
            : parseModelResponse(extractOpenAIResponseText(data), 0);
        const scores = applyFeedSimilarityToScores(baseScores, postPayload.feedSimilarity || 0);

        let entryCount = null;
        if (settings.cacheEnabled !== false) {
          const now = Date.now();
          const cacheKey = buildCacheKey(postPayload, model, provider, reasoningEffort);
          entryCount = await cachePut({
            cacheKey,
            postId: postPayload.postId || null,
            platform: postPayload.platform || '',
            author: postPayload.author || '',
            provider,
            model,
            reasoningEffort: reasoningEffort || null,
            apiType: isGemini
              ? usesGeminiDecisionsApi
                ? 'decisions'
                : 'generate'
              : usesOpenAIDecisionsApi
                ? 'openai_decisions'
                : 'openai_chat',
            endpoint: url,
            request: body,
            response: data,
            scores: baseScores,
            usage,
            createdAt: now,
            lastHitAt: now,
            hitCount: 0
          });
        }

        await updateStatsAtomic((current) => ({
          ...current,
          apiRequests: (Number(current.apiRequests) || 0) + 1,
          inputTokens: (Number(current.inputTokens) || 0) + usage.inputTokens,
          cachedInputTokens: (Number(current.cachedInputTokens) || 0) + (usage.cachedInputTokens || 0),
          outputTokens: (Number(current.outputTokens) || 0) + usage.outputTokens,
          estimatedCostUsd: Number(
            ((Number(current.estimatedCostUsd) || 0) + usage.estimatedCostUsd).toFixed(8)
          ),
          cachedEntries: entryCount !== null ? entryCount : Number(current.cachedEntries) || 0
        }));

        return {
          ok: true,
          scores,
          model,
          provider,
          cached: false,
          usage
        };
      }

      const errMsg = await parseApiError(resp, providerLabel);
      lastError = new Error(errMsg);

      // Some custom OpenAI-compatible servers reject response_format: json_object
      if (
        !isGemini &&
        jsonMode &&
        resp.status === 400 &&
        /response_format|json_object/i.test(errMsg) &&
        attempt < maxAttempts
      ) {
        jsonMode = false;
        continue;
      }

      // If an older DeepSeek model alias rejects thinking/reasoning_effort, retry without it
      if (
        !isGemini &&
        includeReasoning &&
        resp.status === 400 &&
        /reasoning_effort|thinking/i.test(errMsg) &&
        attempt < maxAttempts
      ) {
        includeReasoning = false;
        continue;
      }

      if ((resp.status === 429 || resp.status === 503) && attempt < maxAttempts) {
        await sleep(1200 * attempt);
        continue;
      }
      throw lastError;
    }

    throw lastError || new Error(`${providerLabel} request failed.`);
  }

  async function callAiOrNotTextDetection(postPayload, settings) {
    const apiKey = String(settings?.aiornotApiKey || '').trim();
    if (!apiKey) {
      return {
        enabled: false,
        provider: 'aiornot',
        providerLabel: 'AI or Not',
        modelLabel: 'aiornot-text-v2',
        used: false,
        skippedReason: 'disabled'
      };
    }

    const text = String(postPayload?.text || '').replace(/\s+/g, ' ').trim();
    if (text.length < AIORNOT_MIN_TEXT_CHARS) {
      return {
        enabled: true,
        provider: 'aiornot',
        providerLabel: 'AI or Not',
        modelLabel: 'aiornot-text-v2',
        used: false,
        skippedReason: 'too_short',
        charCount: text.length,
        minChars: AIORNOT_MIN_TEXT_CHARS
      };
    }

    const cacheKey = buildAiOrNotCacheKey(text);
    if (settings.cacheEnabled !== false && !postPayload?.bypassCache) {
      const cached = await cacheGet(cacheKey);
      if (cached && cached.aiornot && typeof cached.aiornot.score === 'number') {
        const now = Date.now();
        cachePut({
          ...cached,
          lastHitAt: now,
          hitCount: (Number(cached.hitCount) || 0) + 1
        }).catch(() => {});

        await updateStatsAtomic((current) => ({
          ...current,
          cacheHits: (Number(current.cacheHits) || 0) + 1
        }));

        return {
          enabled: true,
          provider: 'aiornot',
          providerLabel: 'AI or Not',
          modelLabel: 'aiornot-text-v2',
          used: true,
          ok: true,
          cached: true,
          score: cached.aiornot.score,
          verdict: cached.aiornot.verdict,
          wordCount: cached.aiornot.wordCount || 0,
          estimatedCostUsd: 0
        };
      }
    }

    try {
      const formData = new FormData();
      formData.append('text', text);
      const resp = await fetch(AIORNOT_TEXT_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`
        },
        body: formData
      });

      if (!resp.ok) {
        const errMsg = await parseApiError(resp, 'AI or Not');
        return {
          enabled: true,
          provider: 'aiornot',
          providerLabel: 'AI or Not',
          modelLabel: 'aiornot-text-v2',
          used: false,
          ok: false,
          error: errMsg
        };
      }

      const data = await resp.json();
      const parsed = parseAiOrNotResponse(data, text, AIORNOT_PRICE_PER_MILLION_WORDS);

      let entryCount = null;
      if (settings.cacheEnabled !== false) {
        const now = Date.now();
        entryCount = await cachePut({
          cacheKey,
          postId: postPayload.postId || null,
          platform: postPayload.platform || '',
          author: postPayload.author || '',
          provider: 'aiornot',
          model: 'aiornot-text-v2',
          apiType: 'aiornot_text',
          endpoint: AIORNOT_TEXT_API_URL,
          request: { text },
          response: data,
          aiornot: parsed,
          usage: {
            inputTokens: 0,
            cachedInputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            wordCount: parsed.wordCount,
            estimatedCostUsd: parsed.estimatedCostUsd
          },
          createdAt: now,
          lastHitAt: now,
          hitCount: 0
        });
      }

      await updateStatsAtomic((current) => ({
        ...current,
        aiornotRequests: (Number(current.aiornotRequests) || 0) + 1,
        aiornotWords: (Number(current.aiornotWords) || 0) + parsed.wordCount,
        estimatedCostUsd: Number(
          ((Number(current.estimatedCostUsd) || 0) + parsed.estimatedCostUsd).toFixed(8)
        ),
        cachedEntries: entryCount !== null ? entryCount : Number(current.cachedEntries) || 0
      }));

      return {
        enabled: true,
        provider: 'aiornot',
        providerLabel: 'AI or Not',
        modelLabel: 'aiornot-text-v2',
        used: true,
        ok: true,
        cached: false,
        score: parsed.score,
        verdict: parsed.verdict,
        wordCount: parsed.wordCount,
        estimatedCostUsd: parsed.estimatedCostUsd
      };
    } catch (err) {
      return {
        enabled: true,
        provider: 'aiornot',
        providerLabel: 'AI or Not',
        modelLabel: 'aiornot-text-v2',
        used: false,
        ok: false,
        error: `AI or Not request failed: ${err?.message || String(err)}`
      };
    }
  }

  async function runPangramTask(text, apiKey) {
    const createUrl = `${PANGRAM_API_BASE_URL}/task`;
    const reqBody = {
      text,
      model: PANGRAM_MODEL,
      public_dashboard_link: false
    };

    const createResp = await fetch(createUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey
      },
      body: JSON.stringify(reqBody)
    });

    if (!createResp.ok) {
      throw new Error(await parseApiError(createResp, 'Pangram'));
    }

    const created = await createResp.json();
    // Some endpoints/versions may return the completed prediction synchronously
    if (
      created &&
      (created.stage === 'STAGE_SUCCESS' ||
        typeof created.fraction_ai === 'number' ||
        typeof created.ai_likelihood === 'number')
    ) {
      return { reqBody, data: created };
    }

    const taskId = created?.task_id || created?.taskId || created?.id;
    if (!taskId) {
      throw new Error('Pangram did not return a task_id.');
    }

    const pollUrl = `${PANGRAM_API_BASE_URL}/task/${encodeURIComponent(taskId)}`;
    const maxPolls = 45;
    for (let i = 0; i < maxPolls; i += 1) {
      await sleep(i < 4 ? 500 : 800);
      const pollResp = await fetch(pollUrl, {
        method: 'GET',
        headers: {
          'x-api-key': apiKey
        }
      });

      if (!pollResp.ok) {
        if ((pollResp.status === 429 || pollResp.status === 503) && i < maxPolls - 1) {
          continue;
        }
        throw new Error(await parseApiError(pollResp, 'Pangram'));
      }

      const pollData = await pollResp.json();
      if (
        pollData?.stage === 'STAGE_SUCCESS' ||
        typeof pollData?.fraction_ai === 'number' ||
        typeof pollData?.fraction_human === 'number'
      ) {
        return { reqBody, data: pollData };
      }
      if (pollData?.stage === 'STAGE_FAILED') {
        throw new Error(pollData?.error || pollData?.message || 'Pangram task failed.');
      }
    }

    throw new Error('Pangram timed out waiting for task completion.');
  }

  async function callPangramTextDetection(postPayload, settings) {
    const apiKey = String(settings?.pangramApiKey || '').trim();
    if (!apiKey) {
      return {
        enabled: false,
        provider: 'pangram',
        providerLabel: 'Pangram',
        modelLabel: PANGRAM_MODEL,
        used: false,
        skippedReason: 'disabled'
      };
    }

    const text = String(postPayload?.text || '').replace(/\s+/g, ' ').trim();
    if (text.length < PANGRAM_MIN_TEXT_CHARS) {
      return {
        enabled: true,
        provider: 'pangram',
        providerLabel: 'Pangram',
        modelLabel: PANGRAM_MODEL,
        used: false,
        skippedReason: 'too_short',
        charCount: text.length,
        minChars: PANGRAM_MIN_TEXT_CHARS
      };
    }

    const cacheKey = buildPangramCacheKey(text, PANGRAM_MODEL);
    if (settings.cacheEnabled !== false && !postPayload?.bypassCache) {
      const cached = await cacheGet(cacheKey);
      if (cached && cached.pangram && typeof cached.pangram.score === 'number') {
        const now = Date.now();
        cachePut({
          ...cached,
          lastHitAt: now,
          hitCount: (Number(cached.hitCount) || 0) + 1
        }).catch(() => {});

        await updateStatsAtomic((current) => ({
          ...current,
          cacheHits: (Number(current.cacheHits) || 0) + 1
        }));

        return {
          enabled: true,
          provider: 'pangram',
          providerLabel: 'Pangram',
          modelLabel: PANGRAM_MODEL,
          used: true,
          ok: true,
          cached: true,
          score: cached.pangram.score,
          verdict: cached.pangram.headline || cached.pangram.verdict,
          wordCount: cached.pangram.wordCount || 0,
          estimatedCostUsd: 0
        };
      }
    }

    try {
      const { reqBody, data } = await runPangramTask(text, apiKey);
      const parsed = parsePangramResponse(data, text, PANGRAM_PRICE_PER_100_WORDS);

      let entryCount = null;
      if (settings.cacheEnabled !== false) {
        const now = Date.now();
        entryCount = await cachePut({
          cacheKey,
          postId: postPayload.postId || null,
          platform: postPayload.platform || '',
          author: postPayload.author || '',
          provider: 'pangram',
          model: PANGRAM_MODEL,
          apiType: 'pangram_text',
          endpoint: `${PANGRAM_API_BASE_URL}/task`,
          request: reqBody,
          response: data,
          pangram: parsed,
          usage: {
            inputTokens: 0,
            cachedInputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            wordCount: parsed.wordCount,
            estimatedCostUsd: parsed.estimatedCostUsd
          },
          createdAt: now,
          lastHitAt: now,
          hitCount: 0
        });
      }

      await updateStatsAtomic((current) => ({
        ...current,
        pangramRequests: (Number(current.pangramRequests) || 0) + 1,
        pangramWords: (Number(current.pangramWords) || 0) + parsed.wordCount,
        estimatedCostUsd: Number(
          ((Number(current.estimatedCostUsd) || 0) + parsed.estimatedCostUsd).toFixed(8)
        ),
        cachedEntries: entryCount !== null ? entryCount : Number(current.cachedEntries) || 0
      }));

      return {
        enabled: true,
        provider: 'pangram',
        providerLabel: 'Pangram',
        modelLabel: PANGRAM_MODEL,
        used: true,
        ok: true,
        cached: false,
        score: parsed.score,
        verdict: parsed.headline || parsed.verdict,
        wordCount: parsed.wordCount,
        estimatedCostUsd: parsed.estimatedCostUsd
      };
    } catch (err) {
      return {
        enabled: true,
        provider: 'pangram',
        providerLabel: 'Pangram',
        modelLabel: PANGRAM_MODEL,
        used: false,
        ok: false,
        error: err?.message || `Pangram request failed: ${String(err)}`
      };
    }
  }

  async function callDedicatedAiDetector(postPayload, settings) {
    const provider = sanitizeAiDetectorProvider(
      settings?.aiDetectorProvider,
      settings?.aiornotEnabled
    );
    if (provider === 'aiornot') {
      return callAiOrNotTextDetection(postPayload, settings);
    }
    if (provider === 'pangram') {
      return callPangramTextDetection(postPayload, settings);
    }
    return { enabled: false, provider: 'none', used: false, skippedReason: 'disabled' };
  }

  async function verifyPangramKey(apiKey) {
    const key = String(apiKey || '').trim();
    if (!key) {
      return { ok: false, missingApiKey: true, detail: 'Enter a Pangram API key to enable Pangram AI detection.' };
    }
    const sampleText =
      'This is a brief verification sample sent by Feed Guard to confirm that the Pangram API key is valid and authorized for text detection requests.';
    try {
      const { data } = await runPangramTask(sampleText, key);
      parsePangramResponse(data, sampleText, PANGRAM_PRICE_PER_100_WORDS);
      return {
        ok: true,
        missingApiKey: false,
        detail: `Pangram API (${PANGRAM_MODEL}) verified for posts ≥ ${PANGRAM_MIN_TEXT_CHARS} chars.`
      };
    } catch (err) {
      return {
        ok: false,
        missingApiKey: false,
        detail: err?.message || `Could not reach Pangram: ${String(err)}`
      };
    }
  }

  async function verifyAiOrNotKey(apiKey) {
    const key = String(apiKey || '').trim();
    if (!key) {
      return { ok: false, missingApiKey: true, detail: 'Enter an AI or Not API key to enable dedicated AI detection.' };
    }
    const sampleText =
      'This is a short verification paragraph sent by Feed Guard to confirm that the AI or Not text detection API key is valid and authorized for synchronous text analysis requests. It is intentionally longer than two hundred and fifty characters and more than sixty four words so that the text sync endpoint accepts it cleanly without tripping any minimum length or minimum word count validation checks during initial setup verification in the browser extension popup.';
    try {
      const formData = new FormData();
      formData.append('text', sampleText);
      const resp = await fetch(AIORNOT_TEXT_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`
        },
        body: formData
      });
      if (!resp.ok) {
        const errMsg = await parseApiError(resp, 'AI or Not');
        return { ok: false, missingApiKey: false, detail: errMsg };
      }
      const data = await resp.json();
      parseAiOrNotResponse(data, sampleText, AIORNOT_PRICE_PER_MILLION_WORDS);
      return {
        ok: true,
        missingApiKey: false,
        detail: 'AI or Not API verified (used exclusively for AI-Written detection on posts ≥ 250 chars).'
      };
    } catch (err) {
      return {
        ok: false,
        missingApiKey: false,
        detail: `Could not reach AI or Not: ${err?.message || String(err)}`
      };
    }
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

          case MESSAGE_TYPES.VERIFY_AIORNOT_KEY: {
            const currentSettings = await getSettings();
            const key =
              message.payload?.aiornotApiKey !== undefined
                ? message.payload.aiornotApiKey
                : currentSettings.aiornotApiKey;
            const verification = await verifyAiOrNotKey(key);
            sendResponse(verification);
            break;
          }

          case MESSAGE_TYPES.VERIFY_AI_DETECTOR: {
            const currentSettings = await getSettings();
            const provider = sanitizeAiDetectorProvider(
              message.payload?.provider,
              false
            );
            if (provider === 'pangram') {
              const key =
                message.payload?.apiKey !== undefined
                  ? message.payload.apiKey
                  : currentSettings.pangramApiKey;
              sendResponse(await verifyPangramKey(key));
            } else if (provider === 'aiornot') {
              const key =
                message.payload?.apiKey !== undefined
                  ? message.payload.apiKey
                  : currentSettings.aiornotApiKey;
              sendResponse(await verifyAiOrNotKey(key));
            } else {
              sendResponse({ ok: true, detail: 'Using primary LLM for AI-Written detection.' });
            }
            break;
          }

          case MESSAGE_TYPES.ANALYZE_POST: {
            const currentSettings = await getSettings();
            const payload = message.payload || {};

            const primaryPromise = (async () => {
              const cachedResult = await tryServeFromCache(payload, currentSettings);
              if (cachedResult) return cachedResult;
              return enqueueGeminiTask(() => callGeminiAnalyze(payload, currentSettings));
            })();

            const detectorPromise = callDedicatedAiDetector(payload, currentSettings);
            const [result, detector] = await Promise.all([primaryPromise, detectorPromise]);

            if (result && result.ok && result.scores && detector && detector.enabled) {
              const mergedScores = { ...result.scores };
              if (detector.used && detector.ok) {
                mergedScores.ai_generated = detector.score;
                const tag = `[${detector.providerLabel}: ${detector.score}%]`;
                if (!String(mergedScores.reason || '').includes(`[${detector.providerLabel}:`)) {
                  const baseReason = String(mergedScores.reason || '').trim();
                  mergedScores.reason = baseReason
                    ? `${baseReason.slice(0, 158 - tag.length)} ${tag}`
                    : tag;
                }
              } else if (detector.skippedReason === 'too_short') {
                // Only the selected AI detector drives ai_generated when enabled
                mergedScores.ai_generated = 0;
              }
              result.scores = mergedScores;
              result.aiDetector = detector;
              if (detector.provider === 'aiornot') {
                result.aiornot = detector;
              }
            }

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
            merged.aiDetectorProvider = sanitizeAiDetectorProvider(
              merged.aiDetectorProvider,
              merged.aiornotEnabled
            );
            merged.aiornotEnabled = merged.aiDetectorProvider === 'aiornot';
            await chrome.storage.local.set({ settings: merged });
            await refreshActionBadge(merged, null);
            sendResponse({ ok: true, settings: merged });
            break;
          }

          case MESSAGE_TYPES.GET_STATS: {
            const count = await cacheCount();
            let stats = await getStats();
            let dirty = false;
            if (stats.cachedEntries !== count) {
              stats.cachedEntries = count;
              dirty = true;
            }
            // Backfill token/cost totals from stored raw responses if earlier calls recorded 0 tokens
            if (
              count > 0 &&
              (Number(stats.apiRequests) || 0) > 0 &&
              (Number(stats.inputTokens) || 0) === 0 &&
              (Number(stats.outputTokens) || 0) === 0
            ) {
              const entries = await cacheGetAll();
              let sumIn = 0;
              let sumOut = 0;
              let sumCost = 0;
              for (const entry of entries) {
                const u = extractGeminiUsage(
                  entry.response,
                  entry.model,
                  GEMINI_MODEL_PRICING,
                  entry.request
                );
                sumIn += u.inputTokens;
                sumOut += u.outputTokens;
                sumCost += u.estimatedCostUsd;
                if (
                  (!entry.usage || (Number(entry.usage.inputTokens) || 0) === 0) &&
                  (u.inputTokens > 0 || u.outputTokens > 0)
                ) {
                  cachePut({ ...entry, usage: u }).catch(() => {});
                }
              }
              if (sumIn > 0 || sumOut > 0) {
                stats = await updateStatsAtomic((current) => ({
                  ...current,
                  inputTokens: (Number(current.inputTokens) || 0) || sumIn,
                  outputTokens: (Number(current.outputTokens) || 0) || sumOut,
                  estimatedCostUsd:
                    (Number(current.estimatedCostUsd) || 0) || Number(sumCost.toFixed(8)),
                  cachedEntries: count
                }));
                dirty = false;
              }
            }
            if (dirty) {
              await chrome.storage.local.set({ stats });
            }
            sendResponse({ ok: true, stats });
            break;
          }

          case MESSAGE_TYPES.INCREMENT_STAT: {
            const deltas = message.payload || {};
            const next = await updateStatsAtomic((current) => {
              const updated = { ...current };
              for (const [key, value] of Object.entries(deltas)) {
                if (key in DEFAULT_STATS && Number.isFinite(Number(value))) {
                  updated[key] = Math.max(0, (Number(updated[key]) || 0) + Number(value));
                }
              }
              return updated;
            });
            sendResponse({ ok: true, stats: next });
            break;
          }

          case MESSAGE_TYPES.RESET_STATS: {
            const count = await cacheCount();
            const stats = await updateStatsAtomic(() => ({
              ...DEFAULT_STATS,
              cachedEntries: count
            }));
            sendResponse({ ok: true, stats });
            break;
          }

          case MESSAGE_TYPES.GET_CACHE_SUMMARY: {
            const [count, stats] = await Promise.all([cacheCount(), getStats()]);
            sendResponse({
              ok: true,
              summary: {
                cachedEntries: count,
                apiRequests: Number(stats.apiRequests) || 0,
                cacheHits: Number(stats.cacheHits) || 0,
                inputTokens: Number(stats.inputTokens) || 0,
                outputTokens: Number(stats.outputTokens) || 0,
                estimatedCostUsd: Number(stats.estimatedCostUsd) || 0
              }
            });
            break;
          }

          case MESSAGE_TYPES.EXPORT_CACHE: {
            const [entries, stats] = await Promise.all([cacheGetAll(), getStats()]);
            sendResponse({
              ok: true,
              exportedAt: new Date().toISOString(),
              count: entries.length,
              stats,
              entries
            });
            break;
          }

          case MESSAGE_TYPES.CLEAR_PERSISTENT_CACHE: {
            await cacheClearAll();
            const stats = await updateStatsAtomic((current) => ({
              ...current,
              cachedEntries: 0
            }));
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
