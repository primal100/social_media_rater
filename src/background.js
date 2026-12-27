importScripts('shared/constants.js', 'shared/scoring.js');

(function () {
  'use strict';

  const { DEFAULT_SETTINGS, DEFAULT_STATS, MESSAGE_TYPES } = globalThis.NanoX.constants;

  const OFFSCREEN_DOCUMENT_PATH = 'src/offscreen.html';
  let creatingOffscreenPromise = null;

  async function ensureDefaults() {
    const stored = await chrome.storage.local.get(['settings', 'stats']);
    const updates = {};
    if (!stored.settings) {
      updates.settings = { ...DEFAULT_SETTINGS };
    } else {
      updates.settings = { ...DEFAULT_SETTINGS, ...stored.settings };
    }
    if (!stored.stats) {
      updates.stats = { ...DEFAULT_STATS };
    } else {
      updates.stats = { ...DEFAULT_STATS, ...stored.stats };
    }
    await chrome.storage.local.set(updates);
    await refreshActionBadge(updates.settings, updates.stats);
  }

  async function getSettings() {
    const { settings } = await chrome.storage.local.get('settings');
    return { ...DEFAULT_SETTINGS, ...(settings || {}) };
  }

  async function getStats() {
    const { stats } = await chrome.storage.local.get('stats');
    return { ...DEFAULT_STATS, ...(stats || {}) };
  }

  async function refreshActionBadge(settings, stats, aiAvailability) {
    try {
      const s = settings || (await getSettings());
      const st = stats || (await getStats());

      if (!s.enabled) {
        await chrome.action.setBadgeText({ text: 'OFF' });
        await chrome.action.setBadgeBackgroundColor({ color: '#6b7280' });
        return;
      }

      if (aiAvailability === 'downloadable') {
        await chrome.action.setBadgeText({ text: 'DL' });
        await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
        return;
      }

      if (aiAvailability === 'unavailable') {
        await chrome.action.setBadgeText({ text: '!' });
        await chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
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

  async function hasOffscreenDocument() {
    if (typeof chrome.runtime.getContexts === 'function') {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)]
      });
      return contexts.length > 0;
    }
    return false;
  }

  async function ensureOffscreenDocument() {
    if (await hasOffscreenDocument()) {
      return;
    }

    if (creatingOffscreenPromise) {
      await creatingOffscreenPromise;
      return;
    }

    creatingOffscreenPromise = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: ['DOM_PARSER'],
        justification: 'Run Chrome Built-in Gemini Nano Prompt API in a document context for X feed analysis.'
      })
      .catch(async (err) => {
        // Ignore race where document was already created
        if (!/single offscreen document/i.test(String(err))) {
          throw err;
        }
      })
      .finally(() => {
        creatingOffscreenPromise = null;
      });

    await creatingOffscreenPromise;
  }

  async function forwardToOffscreen(type, payload) {
    await ensureOffscreenDocument();
    return await chrome.runtime.sendMessage({
      target: 'offscreen',
      type,
      payload
    });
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
            const modelBackend = message.payload?.modelBackend || currentSettings.modelBackend || 'auto';
            const result = await forwardToOffscreen(MESSAGE_TYPES.CHECK_AI_STATUS, { modelBackend });
            if (result?.status?.availability) {
              await refreshActionBadge(currentSettings, null, result.status.availability);
            }
            sendResponse(result);
            break;
          }

          case MESSAGE_TYPES.ANALYZE_POST: {
            const currentSettings = await getSettings();
            const payload = {
              ...(message.payload || {}),
              modelBackend: message.payload?.modelBackend || currentSettings.modelBackend || 'auto'
            };
            const result = await forwardToOffscreen(MESSAGE_TYPES.ANALYZE_POST, payload);
            sendResponse(result);
            break;
          }

          case MESSAGE_TYPES.RESET_SESSION: {
            const result = await forwardToOffscreen(MESSAGE_TYPES.RESET_SESSION);
            sendResponse(result);
            break;
          }

          case MESSAGE_TYPES.GET_SETTINGS: {
            const settings = await getSettings();
            sendResponse({ ok: true, settings });
            break;
          }

          case MESSAGE_TYPES.UPDATE_SETTINGS: {
            const current = await getSettings();
            const merged = { ...current, ...(message.payload || {}) };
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
