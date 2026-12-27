(function () {
  'use strict';

  const {
    MESSAGE_TYPES,
    RESPONSE_JSON_SCHEMA,
    SYSTEM_PROMPT,
    FEW_SHOT_PROMPTS,
    DECISION_MODEL_QUESTIONS
  } = globalThis.NanoX.constants;
  const { buildPostPrompt, parseModelResponse, parseDecisionModelResult } =
    globalThis.NanoX.scoring;

  let decisionSession = null;
  let decisionInitPromise = null;

  let promptBaseSession = null;
  let promptInitPromise = null;
  let supportsResponseConstraint = true;

  let taskQueue = Promise.resolve();

  function getDecisionModelApi() {
    if (typeof globalThis.DecisionModel !== 'undefined') {
      return globalThis.DecisionModel;
    }
    return null;
  }

  function getLanguageModelApi() {
    if (typeof globalThis.LanguageModel !== 'undefined') {
      return { api: globalThis.LanguageModel, style: 'modern' };
    }
    if (globalThis.ai && globalThis.ai.languageModel) {
      return { api: globalThis.ai.languageModel, style: 'legacy' };
    }
    return null;
  }

  function normalizeAvailability(raw) {
    if (!raw || typeof raw !== 'string') return 'unavailable';
    const val = raw.toLowerCase();
    if (val === 'available' || val === 'readily') return 'available';
    if (val === 'downloadable' || val === 'after-download') return 'downloadable';
    if (val === 'downloading') return 'downloading';
    return 'unavailable';
  }

  async function checkDecisionModelAvailability() {
    const api = getDecisionModelApi();
    if (!api) {
      return {
        availability: 'unavailable',
        exposed: false,
        detail: 'Decisions API (window.DecisionModel) is not exposed in this Chrome build.'
      };
    }

    try {
      let rawStatus = 'unavailable';
      if (typeof api.availability === 'function') {
        const attempts = [
          {
            questions: DECISION_MODEL_QUESTIONS,
            expectedInputs: [{ type: 'text', languages: ['en'] }]
          },
          { questions: DECISION_MODEL_QUESTIONS },
          undefined
        ];
        for (const opts of attempts) {
          try {
            rawStatus =
              opts === undefined ? await api.availability() : await api.availability(opts);
            break;
          } catch (_) {
            // Try simpler options shape
          }
        }
      }

      const availability = normalizeAvailability(rawStatus);
      return {
        availability,
        rawStatus,
        exposed: true,
        detail:
          availability === 'available'
            ? 'Chrome DecisionModel is ready on-device (single-pass logit scoring).'
            : availability === 'downloadable'
              ? 'Chrome DecisionModel is supported and ready to download. Click "Download Model" in the popup.'
              : availability === 'downloading'
                ? 'Chrome DecisionModel weights are currently downloading.'
                : 'Chrome DecisionModel is unavailable on this device or disabled in flags.'
      };
    } catch (err) {
      return {
        availability: 'unavailable',
        exposed: true,
        detail: `Failed to query DecisionModel availability: ${err.message}`
      };
    }
  }

  async function checkPromptApiAvailability() {
    const found = getLanguageModelApi();
    if (!found) {
      return {
        availability: 'unavailable',
        exposed: false,
        apiStyle: 'none',
        detail: 'Prompt API (LanguageModel) is not exposed in this Chrome build.'
      };
    }

    try {
      let rawStatus = 'unavailable';
      if (typeof found.api.availability === 'function') {
        try {
          rawStatus = await found.api.availability({
            expectedInputs: [{ type: 'text', languages: ['en'] }],
            expectedOutputs: [{ type: 'text', languages: ['en'] }]
          });
        } catch (_) {
          rawStatus = await found.api.availability();
        }
      } else if (typeof found.api.capabilities === 'function') {
        const caps = await found.api.capabilities();
        rawStatus = caps?.available || 'no';
      }

      const availability = normalizeAvailability(rawStatus);
      return {
        availability,
        rawStatus,
        exposed: true,
        apiStyle: found.style,
        detail:
          availability === 'available'
            ? 'Gemini Nano Prompt API (LanguageModel) is ready on-device.'
            : availability === 'downloadable'
              ? 'Gemini Nano Prompt API is supported and ready to download. Click "Download Model" in the popup.'
              : availability === 'downloading'
                ? 'Gemini Nano Prompt API model weights are currently downloading.'
                : 'Gemini Nano Prompt API is unavailable on this device or disabled in flags.'
      };
    } catch (err) {
      return {
        availability: 'unavailable',
        exposed: true,
        apiStyle: found.style,
        detail: `Failed to query LanguageModel availability: ${err.message}`
      };
    }
  }

  async function checkAvailability(preferredBackend = 'auto') {
    const [dm, lm] = await Promise.all([
      checkDecisionModelAvailability(),
      checkPromptApiAvailability()
    ]);

    const engines = {
      decision_model: dm,
      prompt_api: lm
    };

    if (preferredBackend === 'decision_model') {
      return {
        availability: dm.availability,
        activeEngine: dm.exposed ? 'decision_model' : 'none',
        preferredBackend,
        engines,
        detail: dm.detail
      };
    }

    if (preferredBackend === 'prompt_api') {
      return {
        availability: lm.availability,
        activeEngine: lm.exposed ? 'prompt_api' : 'none',
        preferredBackend,
        engines,
        detail: lm.detail
      };
    }

    // 'auto' mode: prefer an immediately available DecisionModel, then available Prompt API,
    // then downloadable/downloading DecisionModel, then downloadable/downloading Prompt API.
    if (dm.availability === 'available') {
      return {
        availability: 'available',
        activeEngine: 'decision_model',
        preferredBackend,
        engines,
        detail: dm.detail
      };
    }

    if (lm.availability === 'available') {
      return {
        availability: 'available',
        activeEngine: 'prompt_api',
        preferredBackend,
        engines,
        detail: lm.detail
      };
    }

    if (dm.availability === 'downloading' || dm.availability === 'downloadable') {
      return {
        availability: dm.availability,
        activeEngine: 'decision_model',
        preferredBackend,
        engines,
        detail: dm.detail
      };
    }

    if (lm.availability === 'downloading' || lm.availability === 'downloadable') {
      return {
        availability: lm.availability,
        activeEngine: 'prompt_api',
        preferredBackend,
        engines,
        detail: lm.detail
      };
    }

    return {
      availability: 'unavailable',
      activeEngine: 'none',
      preferredBackend,
      engines,
      detail:
        'Neither Chrome DecisionModel (#decisions-api) nor Gemini Nano Prompt API (#prompt-api-for-gemini-nano) is available in this browser.'
    };
  }

  // ---- DecisionModel (Decisions API) Session Management ----

  async function createDecisionSessionWithFallback(api) {
    const attempts = [
      {
        questions: DECISION_MODEL_QUESTIONS,
        expectedInputs: [{ type: 'text', languages: ['en'] }],
        preference: 'auto'
      },
      {
        questions: DECISION_MODEL_QUESTIONS,
        expectedInputs: [{ type: 'text', languages: ['en'] }]
      },
      {
        questions: DECISION_MODEL_QUESTIONS
      }
    ];

    let lastError = null;
    for (const opts of attempts) {
      try {
        return await api.create(opts);
      } catch (err) {
        lastError = err;
        if (err && (err.name === 'NotAllowedError' || /user gesture|user activation/i.test(err.message))) {
          throw err;
        }
      }
    }
    throw lastError || new Error('Unable to create Chrome DecisionModel session.');
  }

  async function getDecisionSession() {
    if (decisionSession) return decisionSession;
    if (decisionInitPromise) return decisionInitPromise;

    decisionInitPromise = (async () => {
      const dmStatus = await checkDecisionModelAvailability();
      if (dmStatus.availability !== 'available') {
        throw new Error(dmStatus.detail);
      }
      const api = getDecisionModelApi();
      const session = await createDecisionSessionWithFallback(api);
      decisionSession = session;
      return session;
    })();

    try {
      return await decisionInitPromise;
    } finally {
      decisionInitPromise = null;
    }
  }

  function destroyDecisionSession() {
    if (decisionSession) {
      try {
        if (typeof decisionSession.destroy === 'function') {
          decisionSession.destroy();
        }
      } catch (_) {
        // Ignore cleanup errors
      }
      decisionSession = null;
    }
  }

  async function runDecisionModelInference(postPayload) {
    const inputText = buildPostPrompt(postPayload);
    let session = await getDecisionSession();

    let rawResult;
    try {
      rawResult = await session.decide(inputText);
    } catch (err) {
      // Session may have been invalidated by Chrome; recreate once and retry
      destroyDecisionSession();
      session = await getDecisionSession();
      rawResult = await session.decide(inputText);
    }

    const scores = parseDecisionModelResult(rawResult, postPayload.feedSimilarity || 0);
    return {
      ok: true,
      scores,
      model: 'decision-model'
    };
  }

  // ---- LanguageModel (Prompt API) Session Management ----

  function buildPromptCreateOptions(style, includeExpectedIO) {
    const initialPrompts = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...FEW_SHOT_PROMPTS
    ];

    if (style === 'modern') {
      const opts = {
        initialPrompts,
        temperature: 0.1,
        topK: 3
      };
      if (includeExpectedIO) {
        opts.expectedInputs = [{ type: 'text', languages: ['en'] }];
        opts.expectedOutputs = [{ type: 'text', languages: ['en'] }];
      }
      return opts;
    }

    return {
      systemPrompt: SYSTEM_PROMPT,
      initialPrompts: [...FEW_SHOT_PROMPTS],
      temperature: 0.1,
      topK: 3
    };
  }

  async function createPromptSessionWithFallback(found) {
    const attempts =
      found.style === 'modern'
        ? [
            buildPromptCreateOptions('modern', true),
            buildPromptCreateOptions('modern', false),
            {
              initialPrompts: [{ role: 'system', content: SYSTEM_PROMPT }],
              temperature: 0.1,
              topK: 3
            },
            { initialPrompts: [{ role: 'system', content: SYSTEM_PROMPT }] }
          ]
        : [
            buildPromptCreateOptions('legacy', false),
            { systemPrompt: SYSTEM_PROMPT }
          ];

    let lastError = null;
    for (const opts of attempts) {
      try {
        return await found.api.create(opts);
      } catch (err) {
        lastError = err;
        if (err && (err.name === 'NotAllowedError' || /user gesture|user activation/i.test(err.message))) {
          throw err;
        }
      }
    }
    throw lastError || new Error('Unable to create Gemini Nano Prompt API session.');
  }

  async function getPromptBaseSession() {
    if (promptBaseSession) return promptBaseSession;
    if (promptInitPromise) return promptInitPromise;

    promptInitPromise = (async () => {
      const status = await checkPromptApiAvailability();
      if (status.availability !== 'available') {
        throw new Error(status.detail);
      }

      const found = getLanguageModelApi();
      const session = await createPromptSessionWithFallback(found);
      promptBaseSession = session;
      return session;
    })();

    try {
      return await promptInitPromise;
    } finally {
      promptInitPromise = null;
    }
  }

  function destroyPromptBaseSession() {
    if (promptBaseSession) {
      try {
        if (typeof promptBaseSession.destroy === 'function') {
          promptBaseSession.destroy();
        }
      } catch (_) {
        // Ignore cleanup errors
      }
      promptBaseSession = null;
    }
  }

  async function runPromptApiInference(postPayload) {
    const found = getLanguageModelApi();
    if (!found) {
      throw new Error('Gemini Nano Prompt API is not available in this browser.');
    }

    const promptText = buildPostPrompt(postPayload);
    let sessionToUse = null;
    let shouldDestroySession = false;

    try {
      const base = await getPromptBaseSession();
      if (typeof base.clone === 'function') {
        sessionToUse = await base.clone();
        shouldDestroySession = true;
      } else {
        sessionToUse = await createPromptSessionWithFallback(found);
        shouldDestroySession = true;
      }
    } catch (err) {
      if (promptBaseSession) {
        destroyPromptBaseSession();
        const base = await getPromptBaseSession();
        if (typeof base.clone === 'function') {
          sessionToUse = await base.clone();
          shouldDestroySession = true;
        } else {
          sessionToUse = await createPromptSessionWithFallback(found);
          shouldDestroySession = true;
        }
      } else {
        throw err;
      }
    }

    try {
      let rawOutput;
      if (supportsResponseConstraint) {
        try {
          rawOutput = await sessionToUse.prompt(promptText, {
            responseConstraint: RESPONSE_JSON_SCHEMA
          });
        } catch (constraintErr) {
          if (/constraint|schema|unsupported|typeerror/i.test(String(constraintErr))) {
            supportsResponseConstraint = false;
            rawOutput = await sessionToUse.prompt(promptText);
          } else {
            throw constraintErr;
          }
        }
      } else {
        rawOutput = await sessionToUse.prompt(promptText);
      }

      const scores = parseModelResponse(rawOutput, postPayload.feedSimilarity || 0);
      return {
        ok: true,
        scores,
        model: 'gemini-nano'
      };
    } finally {
      if (shouldDestroySession && sessionToUse && typeof sessionToUse.destroy === 'function') {
        try {
          sessionToUse.destroy();
        } catch (_) {
          // Ignore destroy errors
        }
      }
    }
  }

  // ---- Unified Dispatcher ----

  async function runSingleInference(postPayload, preferredBackend = 'auto') {
    const status = await checkAvailability(preferredBackend);
    if (status.availability !== 'available' || status.activeEngine === 'none') {
      throw new Error(status.detail);
    }

    if (status.activeEngine === 'decision_model') {
      try {
        return await runDecisionModelInference(postPayload);
      } catch (dmErr) {
        // In auto mode, gracefully fall back to Prompt API if DecisionModel fails at runtime
        if (
          preferredBackend === 'auto' &&
          status.engines?.prompt_api?.availability === 'available'
        ) {
          return await runPromptApiInference(postPayload);
        }
        throw dmErr;
      }
    }

    return await runPromptApiInference(postPayload);
  }

  function destroyAllSessions() {
    destroyDecisionSession();
    destroyPromptBaseSession();
  }

  function enqueueTask(fn) {
    const run = taskQueue.then(fn, fn);
    taskQueue = run.catch(() => {});
    return run;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.target !== 'offscreen') {
      return false;
    }

    if (message.type === MESSAGE_TYPES.CHECK_AI_STATUS) {
      const preferredBackend = message.payload?.modelBackend || 'auto';
      checkAvailability(preferredBackend)
        .then((status) => sendResponse({ ok: true, status }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err?.message || String(err),
            status: {
              availability: 'unavailable',
              activeEngine: 'none',
              detail: err?.message || String(err)
            }
          })
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.RESET_SESSION) {
      destroyAllSessions();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === MESSAGE_TYPES.ANALYZE_POST) {
      const preferredBackend = message.payload?.modelBackend || 'auto';
      enqueueTask(() => runSingleInference(message.payload, preferredBackend))
        .then((result) => sendResponse(result))
        .catch((err) => {
          sendResponse({
            ok: false,
            error: err?.message || String(err)
          });
        });
      return true;
    }

    return false;
  });
})();
