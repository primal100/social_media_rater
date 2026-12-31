(function (root) {
  'use strict';

  const STOP_WORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can',
    'do', 'for', 'from', 'had', 'has', 'have', 'he', 'her', 'his', 'how',
    'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'me', 'my', 'no',
    'not', 'of', 'on', 'or', 'our', 'out', 'she', 'so', 'that', 'the',
    'their', 'them', 'then', 'there', 'they', 'this', 'to', 'up', 'us',
    'was', 'we', 'were', 'what', 'when', 'who', 'why', 'will', 'with',
    'you', 'your', 'rt', 'amp'
  ]);

  function clampScore(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.max(0, Math.min(100, Math.round(num)));
  }

  function tokenize(text) {
    if (!text || typeof text !== 'string') return [];
    return text
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/[@#][\w_]+/g, (m) => m.slice(1))
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((tok) => tok.length >= 3 && !STOP_WORDS.has(tok));
  }

  function computeTokenSimilarity(tokensA, tokensB) {
    if (!tokensA.length || !tokensB.length) return 0;
    const setA = new Set(tokensA);
    const setB = new Set(tokensB);
    let intersection = 0;
    for (const token of setA) {
      if (setB.has(token)) intersection += 1;
    }
    const union = setA.size + setB.size - intersection;
    if (union === 0) return 0;
    return Math.round((intersection / union) * 100);
  }

  /**
   * Finds the most similar recently seen post in the current feed window.
   * @param {string} text
   * @param {string} postId
   * @param {Array<{postId: string, author: string, text: string, tokens: string[]}>} recentPosts
   * @returns {{similarity: number, matchedPost: object|null, tokens: string[]}}
   */
  function findMostSimilarRecentPost(text, postId, recentPosts) {
    const tokens = tokenize(text);
    if (!tokens.length || !Array.isArray(recentPosts) || recentPosts.length === 0) {
      return { similarity: 0, matchedPost: null, tokens };
    }

    let bestScore = 0;
    let bestMatch = null;

    for (const item of recentPosts) {
      if (!item || item.postId === postId) continue;
      const sim = computeTokenSimilarity(tokens, item.tokens || []);
      if (sim > bestScore) {
        bestScore = sim;
        bestMatch = item;
      }
    }

    return { similarity: bestScore, matchedPost: bestMatch, tokens };
  }

  function truncate(text, maxLen) {
    if (!text) return '';
    const cleaned = String(text).replace(/\s+/g, ' ').trim();
    if (cleaned.length <= maxLen) return cleaned;
    return cleaned.slice(0, maxLen - 1) + '…';
  }

  /**
   * Builds a compact prompt payload for DecisionModel / Gemini Nano.
   */
  function buildPostPrompt(postPayload) {
    const lines = [];
    if (postPayload.platform) {
      lines.push(`Platform: ${truncate(postPayload.platform, 30)}`);
    }
    if (postPayload.author) {
      lines.push(`Author: ${truncate(postPayload.author, 80)}`);
    }
    lines.push(`Post: "${truncate(postPayload.text || '[No text, media only]', 700)}"`);

    if (postPayload.quotedText) {
      lines.push(`Quoted post: "${truncate(postPayload.quotedText, 250)}"`);
    }

    if (postPayload.metrics) {
      const m = postPayload.metrics;
      const parts = [];
      if (m.replies) parts.push(`replies=${m.replies}`);
      if (m.reposts) parts.push(`reposts=${m.reposts}`);
      if (m.likes) parts.push(`likes=${m.likes}`);
      if (parts.length) {
        lines.push(`Metrics: ${parts.join(', ')}`);
      }
    }

    if (postPayload.hasMedia) {
      lines.push('Attachments: includes image/video/poll/card');
    }

    const similarity = clampScore(postPayload.feedSimilarity || 0);
    if (similarity >= 25 && postPayload.similarPostSnippet) {
      lines.push(
        `Feed similarity: ${similarity}% similar to earlier feed post: "${truncate(postPayload.similarPostSnippet, 180)}"`
      );
    } else {
      lines.push(`Feed similarity: ${similarity}%`);
    }

    return lines.join('\n');
  }

  function isGeminiDecisionModel(modelId) {
    return /^gemini-decision(?:-|$)/i.test(String(modelId || '').trim());
  }

  function isOpenAIDecisionModel(modelId) {
    return /^gpt-6-luna(?:-|$)/i.test(String(modelId || '').trim());
  }

  function hashStringFNV1a(str) {
    const input = String(str || '');
    let h1 = 2166136261;
    let h2 = 33554467;
    for (let i = 0; i < input.length; i += 1) {
      const code = input.charCodeAt(i);
      h1 ^= code;
      h1 = Math.imul(h1, 16777619);
      h2 ^= code + i;
      h2 = Math.imul(h2, 16777619);
    }
    return (h1 >>> 0).toString(36) + '_' + (h2 >>> 0).toString(36);
  }

  /**
   * Builds a deterministic cache key from the model, optional provider/effort, and
   * normalized post content (independent of ephemeral feedSimilarity).
   */
  function buildCacheKey(postPayload, model, provider, reasoningEffort) {
    const modelId = String(model || 'gemini-decision-2').trim().toLowerCase();
    const prov = String(provider || '').trim().toLowerCase();
    const effort = String(reasoningEffort || '').trim().toLowerCase();
    const platform = String(postPayload?.platform || '').trim().toLowerCase();
    const author = String(postPayload?.author || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const text = String(postPayload?.text || '').replace(/\s+/g, ' ').trim();
    const quotedText = String(postPayload?.quotedText || '').replace(/\s+/g, ' ').trim();
    const hasMedia = postPayload?.hasMedia ? '1' : '0';
    const digest = hashStringFNV1a(`${platform}|${author}|${text}|${quotedText}|${hasMedia}`);
    if (prov && prov !== 'gemini') {
      return effort
        ? `${prov}::${modelId}::${effort}::${digest}`
        : `${prov}::${modelId}::${digest}`;
    }
    return `${modelId}::${digest}`;
  }

  /**
   * Computes paid-tier USD cost estimate from token counts and model pricing table.
   * Supports discounted cached input token rates (e.g. DeepSeek/OpenAI prompt caching).
   */
  function calculateGeminiCostUsd(
    inputTokens,
    outputTokens,
    model,
    pricingTable,
    cachedInputTokens = 0
  ) {
    const table =
      pricingTable ||
      (root.NanoX && root.NanoX.constants && root.NanoX.constants.GEMINI_MODEL_PRICING) ||
      {};
    const modelId = String(model || '').trim();
    const rates = table[modelId];
    if (!rates) {
      return 0;
    }
    const totalIn = Math.max(0, Number(inputTokens) || 0);
    const cachedIn = Math.min(totalIn, Math.max(0, Number(cachedInputTokens) || 0));
    const uncachedIn = Math.max(0, totalIn - cachedIn);
    const outTok = Math.max(0, Number(outputTokens) || 0);
    const inputRate = Number(rates.inputPerMillion) || 0;
    const cachedRate =
      rates.cachedInputPerMillion !== undefined
        ? Number(rates.cachedInputPerMillion) || 0
        : inputRate;
    const outputRate = Number(rates.outputPerMillion) || 0;
    const cost =
      (uncachedIn / 1_000_000) * inputRate +
      (cachedIn / 1_000_000) * cachedRate +
      (outTok / 1_000_000) * outputRate;
    return Number.isFinite(cost) ? cost : 0;
  }

  function firstPositiveNumber(values) {
    for (const val of values) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) {
        return Math.round(n);
      }
    }
    return 0;
  }

  function sumModalityTokens(list) {
    if (!Array.isArray(list) || list.length === 0) return 0;
    let total = 0;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const n = Number(
        item.tokens ?? item.tokenCount ?? item.token_count ?? item.count ?? 0
      );
      if (Number.isFinite(n) && n > 0) {
        total += n;
      }
    }
    return Math.round(total);
  }

  function estimateRequestInputTokens(requestBody) {
    if (!requestBody) return 0;
    try {
      const serialized =
        typeof requestBody === 'string' ? requestBody : JSON.stringify(requestBody);
      if (!serialized) return 0;
      return Math.max(1, Math.ceil(serialized.length / 4));
    } catch (_) {
      return 0;
    }
  }

  /**
   * Extracts token counts and estimated paid-tier USD cost from either a
   * Gemini Decisions API (`usage` / `usageMetadata`) or Generate API (`usageMetadata`)
   * response, with a character-based fallback if the API omits usage fields.
   */
  function extractGeminiUsage(apiResponse, model, pricingTable, requestBody) {
    const containers = [
      apiResponse?.usage,
      apiResponse?.usageMetadata,
      apiResponse?.usage_metadata,
      apiResponse?.metadata?.usage,
      apiResponse?.metadata?.usageMetadata,
      apiResponse?.metadata?.usage_metadata,
      apiResponse
    ].filter((c) => c && typeof c === 'object');

    const inputCandidates = [];
    const cachedInputCandidates = [];
    const outputCandidates = [];
    const thoughtCandidates = [];
    const totalCandidates = [];
    const modalitySums = [];

    for (const c of containers) {
      inputCandidates.push(
        c.total_input_tokens,
        c.totalInputTokens,
        c.input_tokens,
        c.inputTokens,
        c.input_token_count,
        c.inputTokenCount,
        c.prompt_token_count,
        c.promptTokenCount,
        c.prompt_tokens,
        c.promptTokens,
        c.initial_input_tokens,
        c.initialInputTokens,
        c.billable_input_tokens,
        c.billableInputTokens
      );
      cachedInputCandidates.push(
        c.prompt_cache_hit_tokens,
        c.promptCacheHitTokens,
        c.cached_content_token_count,
        c.cachedContentTokenCount,
        c.prompt_tokens_details?.cached_tokens,
        c.promptTokensDetails?.cachedTokens,
        c.input_tokens_details?.cached_tokens,
        c.inputTokensDetails?.cachedTokens
      );
      outputCandidates.push(
        c.total_output_tokens,
        c.totalOutputTokens,
        c.output_tokens,
        c.outputTokens,
        c.output_token_count,
        c.outputTokenCount,
        c.candidates_token_count,
        c.candidatesTokenCount,
        c.completion_tokens,
        c.completionTokens
      );
      thoughtCandidates.push(
        c.thoughtsTokenCount,
        c.thoughts_token_count,
        c.completion_tokens_details?.reasoning_tokens
      );
      totalCandidates.push(
        c.total_tokens,
        c.totalTokens,
        c.total_token_count,
        c.totalTokenCount
      );
      modalitySums.push(
        sumModalityTokens(c.input_tokens_by_modality),
        sumModalityTokens(c.inputTokensByModality),
        sumModalityTokens(c.promptTokensDetails),
        sumModalityTokens(c.prompt_tokens_details)
      );
    }

    const candidateOutput = firstPositiveNumber(outputCandidates);
    const thoughtsOutput = firstPositiveNumber(thoughtCandidates);
    // OpenAI/DeepSeek completion_tokens already includes reasoning_tokens; Gemini candidatesTokenCount does not.
    const hasOpenAICompletion = containers.some(
      (c) => Number.isFinite(Number(c.completion_tokens)) && Number(c.completion_tokens) > 0
    );
    const outputTokens = hasOpenAICompletion
      ? candidateOutput
      : candidateOutput + thoughtsOutput;

    const reportedTotal = firstPositiveNumber(totalCandidates);
    let inputTokens = firstPositiveNumber([...inputCandidates, ...modalitySums]);

    if (inputTokens === 0 && reportedTotal > 0) {
      inputTokens = Math.max(0, reportedTotal - outputTokens);
    }

    let estimated = false;
    if (inputTokens === 0 && outputTokens === 0 && requestBody) {
      inputTokens = estimateRequestInputTokens(requestBody);
      estimated = inputTokens > 0;
    }

    const cachedInputTokens = Math.min(inputTokens, firstPositiveNumber(cachedInputCandidates));
    const totalTokens = Math.max(inputTokens + outputTokens, reportedTotal);

    const estimatedCostUsd = calculateGeminiCostUsd(
      inputTokens,
      outputTokens,
      model,
      pricingTable,
      cachedInputTokens
    );

    return {
      inputTokens,
      cachedInputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd,
      estimated
    };
  }

  /**
   * Normalizes an OpenAI-compatible base URL (trimming trailing slashes and
   * stripping any redundant /chat/completions suffix).
   */
  function normalizeOpenAIBaseUrl(rawUrl) {
    let url = String(rawUrl || '').trim();
    if (!url) return '';
    url = url.replace(/\/+$/, '');
    url = url.replace(/\/chat\/completions$/i, '');
    return url;
  }

  /**
   * Resolves the full /chat/completions URL for DeepSeek or any OpenAI-compatible API.
   */
  function buildOpenAIChatCompletionsUrl(baseUrl) {
    const clean = normalizeOpenAIBaseUrl(baseUrl);
    if (!clean) {
      throw new Error('Missing OpenAI-compatible Base URL.');
    }
    if (/\/v\d+(?:alpha\d*|beta\d*)?$/i.test(clean) || /\/openai\/v\d+$/i.test(clean)) {
      return `${clean}/chat/completions`;
    }
    return `${clean}/v1/chat/completions`;
  }

  function buildOpenAIModelsUrl(baseUrl) {
    const clean = normalizeOpenAIBaseUrl(baseUrl);
    if (!clean) return '';
    if (/\/v\d+(?:alpha\d*|beta\d*)?$/i.test(clean) || /\/openai\/v\d+$/i.test(clean)) {
      return `${clean}/models`;
    }
    return `${clean}/v1/models`;
  }

  function isLocalhostUrl(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || '').trim());
      return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
    } catch (_) {
      return false;
    }
  }

  function isOpenAIReasoningModel(modelId) {
    return /^(?:openai\/)?(?:gpt-[56](?:\.\d+)?-sol|o[134](?:-|$))/i.test(
      String(modelId || '').trim()
    );
  }

  /**
   * Builds an OpenAI / DeepSeek /chat/completions request body.
   */
  function buildOpenAIChatRequestBody(
    postPayload,
    model,
    systemPrompt,
    fewShotPrompts,
    options = {}
  ) {
    const messages = [];
    if (systemPrompt && typeof systemPrompt === 'string') {
      messages.push({ role: 'system', content: systemPrompt });
    }
    if (options.includeFewShot !== false && Array.isArray(fewShotPrompts)) {
      for (const turn of fewShotPrompts) {
        if (!turn || !turn.content) continue;
        messages.push({
          role: turn.role === 'assistant' ? 'assistant' : 'user',
          content: String(turn.content)
        });
      }
    }
    messages.push({
      role: 'user',
      content: buildPostPrompt(postPayload)
    });

    const modelId = String(model || '').trim();
    const effort = String(options.reasoningEffort || '').trim().toLowerCase();
    const style = String(options.reasoningStyle || '').trim().toLowerCase();
    const isDeepSeekStyle = style === 'deepseek';
    const isOpenAIReasoning = style === 'openai' || isOpenAIReasoningModel(modelId);
    const thinkingEnabled =
      effort === 'minimal' || effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'max';

    const body = {
      model: modelId,
      messages
    };

    if (!thinkingEnabled && !isOpenAIReasoning) {
      body.temperature = 0.1;
    }

    if (isDeepSeekStyle) {
      if (effort === 'none') {
        body.thinking = { type: 'disabled' };
        body.reasoning_effort = 'none';
      } else if (thinkingEnabled) {
        body.thinking = { type: 'enabled' };
        body.reasoning_effort = effort;
      }
    } else if (effort) {
      body.reasoning_effort = effort;
    }

    if (options.jsonMode !== false) {
      body.response_format = { type: 'json_object' };
    }

    return body;
  }

  /**
   * Extracts assistant text from an OpenAI / DeepSeek /chat/completions response.
   */
  function extractOpenAIResponseText(apiResponse) {
    if (!apiResponse || typeof apiResponse !== 'object') {
      throw new Error('Empty response from API.');
    }
    if (apiResponse.error) {
      const msg =
        typeof apiResponse.error === 'string'
          ? apiResponse.error
          : apiResponse.error.message || JSON.stringify(apiResponse.error);
      throw new Error(`API error: ${msg}`);
    }
    const choices = Array.isArray(apiResponse.choices) ? apiResponse.choices : [];
    if (choices.length === 0) {
      throw new Error('API returned no choices.');
    }
    const first = choices[0];
    const msg = first?.message;
    if (msg?.refusal) {
      throw new Error(`Model refused request: ${msg.refusal}`);
    }
    let content = msg?.content;
    if (Array.isArray(content)) {
      content = content
        .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
        .join('');
    }
    const text = typeof content === 'string' ? content.trim() : '';
    if (!text) {
      const finishReason = first?.finish_reason;
      throw new Error(
        finishReason
          ? `API returned empty content (finish_reason: ${finishReason}).`
          : 'API returned empty content.'
      );
    }
    return text;
  }

  function applyFeedSimilarityToScores(scores, feedSimilarity = 0) {
    const sim = clampScore(feedSimilarity);
    const baseRep = clampScore(scores?.repetitiveness ?? 0);
    if (sim >= 60 && baseRep < sim) {
      return {
        ...scores,
        repetitiveness: Math.min(100, Math.round(baseRep * 0.35 + sim * 0.65))
      };
    }
    return { ...scores };
  }

  function formatTokenCount(count) {
    const n = Math.max(0, Math.round(Number(count) || 0));
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
    return String(n);
  }

  function formatUsd(amount) {
    const val = Math.max(0, Number(amount) || 0);
    if (val === 0) return '$0.00';
    if (val < 0.0001) return '<$0.0001';
    if (val < 0.01) return `$${val.toFixed(4)}`;
    return `$${val.toFixed(3)}`;
  }

  /**
   * Deterministic cache key for AI or Not text detection.
   */
  function buildAiOrNotCacheKey(text) {
    const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
    return `aiornot::text::${hashStringFNV1a(cleaned)}`;
  }

  function countWords(text) {
    const cleaned = String(text || '').trim();
    if (!cleaned) return 0;
    return cleaned.split(/\s+/).filter(Boolean).length;
  }

  /**
   * Parses an AI or Not v2 text detection response (`POST /v2/text/sync`)
   * into a normalized 0-100 AI-generated score, verdict, word count, and cost.
   */
  function parseAiOrNotResponse(apiResponse, sourceText = '', pricePerMillionWords = 5.0) {
    if (!apiResponse || typeof apiResponse !== 'object') {
      throw new Error('Empty response from AI or Not.');
    }
    if (apiResponse.error || apiResponse.detail) {
      const errObj = apiResponse.error || apiResponse.detail;
      const msg =
        typeof errObj === 'string'
          ? errObj
          : errObj?.message || JSON.stringify(errObj);
      throw new Error(`AI or Not error: ${msg}`);
    }

    const report = apiResponse.report || apiResponse;
    const aiGen = report.ai_generated || report.ai_text || report;

    let confidence = null;
    if (typeof aiGen?.ai?.confidence === 'number' && Number.isFinite(aiGen.ai.confidence)) {
      confidence = aiGen.ai.confidence;
    } else if (
      typeof aiGen?.human?.confidence === 'number' &&
      Number.isFinite(aiGen.human.confidence)
    ) {
      confidence = 1 - aiGen.human.confidence;
    } else if (typeof aiGen?.confidence === 'number' && Number.isFinite(aiGen.confidence)) {
      confidence = aiGen.confidence;
    }

    const verdict = String(
      aiGen?.verdict ||
        (aiGen?.ai?.is_detected === true || aiGen?.is_detected === true
          ? 'ai'
          : aiGen?.human?.is_detected === true || aiGen?.is_detected === false
            ? 'human'
            : 'unknown')
    )
      .trim()
      .toLowerCase();

    let score;
    if (confidence !== null) {
      score = clampScore(confidence <= 1 ? confidence * 100 : confidence);
    } else if (verdict === 'ai') {
      score = 85;
    } else if (verdict === 'human') {
      score = 10;
    } else {
      throw new Error('AI or Not response did not contain a valid confidence or verdict.');
    }

    const metaWords = Number(apiResponse.metadata?.word_count ?? apiResponse.metadata?.wordCount ?? 0);
    const wordCount =
      Number.isFinite(metaWords) && metaWords > 0 ? Math.round(metaWords) : countWords(sourceText);
    const rate = Number(pricePerMillionWords) || 5.0;
    const estimatedCostUsd = (wordCount / 1_000_000) * rate;

    return {
      score,
      verdict,
      confidence: confidence !== null ? Math.max(0, Math.min(1, confidence <= 1 ? confidence : confidence / 100)) : null,
      wordCount,
      estimatedCostUsd: Number.isFinite(estimatedCostUsd) ? estimatedCostUsd : 0
    };
  }

  /**
   * Deterministic cache key for Pangram text detection.
   */
  function buildPangramCacheKey(text, model = 'pangram-4') {
    const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
    const modelId = String(model || 'pangram-4').trim().toLowerCase();
    return `pangram::${modelId}::${hashStringFNV1a(cleaned)}`;
  }

  /**
   * Parses a completed Pangram v4 task response (`stage === 'STAGE_SUCCESS'`)
   * into a normalized 0-100 AI-generated score, verdict, word count, and cost.
   */
  function parsePangramResponse(apiResponse, sourceText = '', pricePer100Words = 0.05) {
    if (!apiResponse || typeof apiResponse !== 'object') {
      throw new Error('Empty response from Pangram.');
    }
    if (apiResponse.stage && apiResponse.stage === 'STAGE_FAILED') {
      throw new Error(apiResponse.error || apiResponse.message || 'Pangram analysis task failed.');
    }
    if (apiResponse.error || apiResponse.detail) {
      const errObj = apiResponse.error || apiResponse.detail;
      const msg =
        typeof errObj === 'string'
          ? errObj
          : errObj?.message || JSON.stringify(errObj);
      throw new Error(`Pangram error: ${msg}`);
    }

    const hasFracAi =
      typeof apiResponse.fraction_ai === 'number' && Number.isFinite(apiResponse.fraction_ai);
    const hasFracAssisted =
      typeof apiResponse.fraction_ai_assisted === 'number' &&
      Number.isFinite(apiResponse.fraction_ai_assisted);
    const hasFracHuman =
      typeof apiResponse.fraction_human === 'number' && Number.isFinite(apiResponse.fraction_human);

    const fractionAi = hasFracAi ? Math.max(0, Math.min(1, apiResponse.fraction_ai)) : 0;
    const fractionAiAssisted = hasFracAssisted
      ? Math.max(0, Math.min(1, apiResponse.fraction_ai_assisted))
      : 0;
    const fractionHuman = hasFracHuman
      ? Math.max(0, Math.min(1, apiResponse.fraction_human))
      : Math.max(0, 1 - fractionAi - fractionAiAssisted);

    const windows = Array.isArray(apiResponse.windows) ? apiResponse.windows : [];
    const isHumanized = windows.some((w) => Boolean(w && w.is_humanized));

    let score;
    if (hasFracAi || hasFracAssisted) {
      score = clampScore((fractionAi + 0.5 * fractionAiAssisted) * 100);
    } else if (hasFracHuman) {
      score = clampScore((1 - fractionHuman) * 100);
    } else if (typeof apiResponse.ai_likelihood === 'number' && Number.isFinite(apiResponse.ai_likelihood)) {
      const raw = apiResponse.ai_likelihood;
      score = clampScore(raw <= 1 ? raw * 100 : raw);
    } else {
      throw new Error('Pangram response did not contain AI fraction fields.');
    }

    const headline = String(
      apiResponse.headline || apiResponse.prediction_short || ''
    ).trim();
    const verdict = headline
      ? headline.toLowerCase()
      : score >= 65
        ? 'ai'
        : score >= 35
          ? 'ai assisted'
          : 'human';

    let windowWords = 0;
    for (const w of windows) {
      const wc = Number(w?.word_count ?? 0);
      if (Number.isFinite(wc) && wc > 0) windowWords += wc;
    }
    const wordCount = windowWords > 0 ? Math.round(windowWords) : countWords(sourceText);
    const rate = Number(pricePer100Words) || 0.05;
    const estimatedCostUsd = (wordCount / 100) * rate;

    return {
      score,
      verdict,
      headline: headline || verdict,
      fractionAi,
      fractionAiAssisted,
      fractionHuman,
      isHumanized,
      wordCount,
      estimatedCostUsd: Number.isFinite(estimatedCostUsd) ? estimatedCostUsd : 0
    };
  }

  /**
   * Builds the OpenAI Decisions API (POST /v1/decisions) request body for gpt-6-luna
   * using our ordered rubric questions.
   */
  function buildOpenAIDecisionRequestBody(postPayload, model, decisionQuestions) {
    const questions = [];
    if (Array.isArray(decisionQuestions)) {
      for (const q of decisionQuestions) {
        if (!q || !q.id) continue;
        const levels = Array.isArray(q.options)
          ? q.options.map((opt, idx) =>
              typeof opt === 'string'
                ? { label: String(idx), description: opt }
                : {
                    label: String(opt.label || idx),
                    description: String(opt.description || opt.label || '')
                  }
            )
          : [];
        questions.push({
          type: q.type || 'score',
          name: String(q.id),
          instructions: String(q.prompt || q.instructions || ''),
          levels
        });
      }
    }

    return {
      model: String(model || 'gpt-6-luna').trim(),
      input: buildPostPrompt(postPayload),
      questions
    };
  }

  function scoreFromOpenAIDecisionAnswer(entry, maxLevelIndex = 4) {
    if (!entry || typeof entry !== 'object') {
      return { score: 0, label: 'none', confidence: null };
    }

    const confidence =
      typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
        ? Math.max(0, Math.min(1, entry.confidence))
        : null;

    // 1. Array form: [{ label: "none"|"low"|..., probability: 0.2 }, ...]
    if (Array.isArray(entry.probabilities) && entry.probabilities.length > 0) {
      const denom = Math.max(1, entry.probabilities.length - 1);
      let weightedSum = 0;
      let totalProb = 0;
      for (let i = 0; i < entry.probabilities.length; i += 1) {
        const item = entry.probabilities[i];
        if (!item || typeof item !== 'object') continue;
        const prob = Number(item.probability ?? item.prob ?? 0);
        if (!Number.isFinite(prob) || prob < 0) continue;
        const lbl = String(item.label || '').trim().toLowerCase();
        const weight =
          lbl in DECISION_LABEL_WEIGHTS ? DECISION_LABEL_WEIGHTS[lbl] : (i / denom) * 100;
        weightedSum += weight * prob;
        totalProb += prob;
      }
      if (totalProb > 0) {
        const expected = clampScore(weightedSum / totalProb);
        return {
          score: expected,
          label: scoreToBucketLabel(expected),
          confidence
        };
      }
    }

    // 2. Object map form: { none: 0.1, ... } or { "0": 0.1, ... }
    if (entry.probabilities && !Array.isArray(entry.probabilities) && typeof entry.probabilities === 'object') {
      let weightedSum = 0;
      let totalProb = 0;
      for (const [k, probVal] of Object.entries(entry.probabilities)) {
        const prob = Number(probVal);
        if (!Number.isFinite(prob) || prob < 0) continue;
        const key = k.trim().toLowerCase();
        if (key in DECISION_LABEL_WEIGHTS) {
          weightedSum += DECISION_LABEL_WEIGHTS[key] * prob;
          totalProb += prob;
        } else {
          const idx = Number(k);
          if (Number.isInteger(idx) && idx >= 0 && maxLevelIndex > 0) {
            weightedSum += (idx / maxLevelIndex) * 100 * prob;
            totalProb += prob;
          }
        }
      }
      if (totalProb > 0) {
        const expected = clampScore(weightedSum / totalProb);
        return {
          score: expected,
          label: scoreToBucketLabel(expected),
          confidence
        };
      }
    }

    // 3. Fallback: scalar score in [0, maxLevelIndex]
    if (typeof entry.score === 'number' && Number.isFinite(entry.score)) {
      const scaled =
        maxLevelIndex > 0 ? clampScore((entry.score / maxLevelIndex) * 100) : clampScore(entry.score);
      return {
        score: scaled,
        label: scoreToBucketLabel(scaled),
        confidence
      };
    }

    return { score: 0, label: 'none', confidence };
  }

  /**
   * Parses an OpenAI Decisions API JSON response ({ answers: [{ name, score, probabilities, confidence }] })
   * into the extension's unified score object.
   */
  function parseOpenAIDecisionResponse(apiResponse, feedSimilarity = 0) {
    if (!apiResponse || typeof apiResponse !== 'object') {
      throw new Error('Empty response from OpenAI Decisions API.');
    }
    if (apiResponse.error) {
      const msg =
        typeof apiResponse.error === 'string'
          ? apiResponse.error
          : apiResponse.error.message || JSON.stringify(apiResponse.error);
      throw new Error(`OpenAI Decisions API error: ${msg}`);
    }

    let answerMap = null;
    if (Array.isArray(apiResponse.answers)) {
      answerMap = {};
      for (const item of apiResponse.answers) {
        if (item && typeof item === 'object' && item.name) {
          answerMap[item.name] = item;
        }
      }
    } else if (apiResponse.answers && typeof apiResponse.answers === 'object') {
      answerMap = apiResponse.answers;
    }

    if (!answerMap || Object.keys(answerMap).length === 0) {
      throw new Error('OpenAI Decisions API returned no answers.');
    }

    const efInfo = scoreFromOpenAIDecisionAnswer(answerMap.engagement_farming);
    const rbInfo = scoreFromOpenAIDecisionAnswer(answerMap.ragebait);
    const repInfo = scoreFromOpenAIDecisionAnswer(answerMap.repetitiveness);
    const abuInfo = scoreFromOpenAIDecisionAnswer(answerMap.abusive);
    const aiSlopInfo = scoreFromOpenAIDecisionAnswer(answerMap.ai_slop);
    const aiGenInfo = scoreFromOpenAIDecisionAnswer(answerMap.ai_generated);

    let repScore = repInfo.score;
    const sim = clampScore(feedSimilarity);
    if (sim >= 60 && repScore < sim) {
      repScore = Math.min(100, Math.round(repScore * 0.35 + sim * 0.65));
    }

    const flagged = [
      { name: 'abusive', score: abuInfo.score, label: abuInfo.label, confidence: abuInfo.confidence },
      { name: 'ragebait', score: rbInfo.score, label: rbInfo.label, confidence: rbInfo.confidence },
      { name: 'engagement farming', score: efInfo.score, label: efInfo.label, confidence: efInfo.confidence },
      { name: 'AI slop', score: aiSlopInfo.score, label: aiSlopInfo.label, confidence: aiSlopInfo.confidence },
      { name: 'repetitiveness', score: repScore, label: scoreToBucketLabel(repScore), confidence: repInfo.confidence },
      { name: 'AI-generated', score: aiGenInfo.score, label: aiGenInfo.label, confidence: aiGenInfo.confidence }
    ]
      .filter((item) => item.score >= 38)
      .sort((a, b) => b.score - a.score);

    let reason;
    if (flagged.length > 0) {
      const parts = flagged.slice(0, 2).map((item) => {
        const confText =
          item.confidence !== null ? ` (${Math.round(item.confidence * 100)}% conf)` : '';
        return `${item.label} ${item.name}${confText}`;
      });
      reason = `OpenAI Decision: ${parts.join(', ')}`;
    } else {
      const confs = [
        efInfo.confidence,
        rbInfo.confidence,
        repInfo.confidence,
        abuInfo.confidence,
        aiSlopInfo.confidence,
        aiGenInfo.confidence
      ].filter((c) => c !== null);
      const avgConf = confs.length
        ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 100)
        : null;
      reason =
        avgConf !== null
          ? `OpenAI Decision: organic post (${avgConf}% avg conf)`
          : 'OpenAI Decision: organic post';
    }

    return {
      engagement_farming: efInfo.score,
      ragebait: rbInfo.score,
      repetitiveness: repScore,
      abusive: abuInfo.score,
      ai_slop: aiSlopInfo.score,
      ai_generated: aiGenInfo.score,
      reason: truncate(reason, 160)
    };
  }

  /**
   * Builds the Gemini Decisions API (POST /v1beta/decisions) request body
   * from our ordered rubric questions.
   */
  function buildGeminiDecisionRequestBody(postPayload, model, decisionQuestions) {
    const questions = {};
    if (Array.isArray(decisionQuestions)) {
      for (const q of decisionQuestions) {
        if (!q || !q.id) continue;
        const criteria = Array.isArray(q.options)
          ? q.options.map((opt) =>
              typeof opt === 'string' ? opt : String(opt.description || opt.label || '')
            )
          : [];
        questions[q.id] = {
          type: q.type || 'score',
          instructions: String(q.prompt || q.instructions || ''),
          criteria
        };
      }
    }

    return {
      model: String(model || 'gemini-decision-2').trim(),
      input: buildPostPrompt(postPayload),
      questions
    };
  }

  function scoreFromGeminiDecisionAnswer(entry, maxLevelIndex = 4) {
    if (!entry || typeof entry !== 'object') {
      return { score: 0, label: 'none', confidence: null };
    }

    const confidence =
      typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
        ? Math.max(0, Math.min(1, entry.confidence))
        : null;

    // 1. Best signal: probability-weighted expected score across 0-indexed rubric levels
    if (entry.probabilities && typeof entry.probabilities === 'object') {
      const entries = Object.entries(entry.probabilities);
      const numericKeys = entries
        .map(([k]) => Number(k))
        .filter((n) => Number.isInteger(n) && n >= 0);
      const maxIdx = numericKeys.length > 0 ? Math.max(maxLevelIndex, ...numericKeys) : maxLevelIndex;

      let weightedSum = 0;
      let totalProb = 0;
      for (const [key, probVal] of entries) {
        const idx = Number(key);
        const prob = Number(probVal);
        if (Number.isInteger(idx) && idx >= 0 && Number.isFinite(prob) && prob >= 0) {
          const weight = maxIdx > 0 ? (idx / maxIdx) * 100 : 0;
          weightedSum += weight * prob;
          totalProb += prob;
        }
      }
      if (totalProb > 0) {
        const expected = clampScore(weightedSum / totalProb);
        return {
          score: expected,
          label: scoreToBucketLabel(expected),
          confidence
        };
      }
    }

    // 2. Fallback: scalar probability-weighted score in [0, maxLevelIndex]
    if (typeof entry.score === 'number' && Number.isFinite(entry.score)) {
      const scaled =
        maxLevelIndex > 0 ? clampScore((entry.score / maxLevelIndex) * 100) : clampScore(entry.score);
      return {
        score: scaled,
        label: scoreToBucketLabel(scaled),
        confidence
      };
    }

    return { score: 0, label: 'none', confidence };
  }

  /**
   * Parses a Gemini Decisions API JSON response ({ answers: { ... } })
   * into the extension's unified score object.
   */
  function parseGeminiDecisionResponse(apiResponse, feedSimilarity = 0) {
    if (!apiResponse || typeof apiResponse !== 'object') {
      throw new Error('Empty response from Gemini Decisions API.');
    }

    if (apiResponse.error && apiResponse.error.message) {
      throw new Error(`Gemini Decisions API error: ${apiResponse.error.message}`);
    }

    const answers = apiResponse.answers;
    if (!answers || typeof answers !== 'object') {
      throw new Error('Gemini Decisions API returned no answers.');
    }

    const efInfo = scoreFromGeminiDecisionAnswer(answers.engagement_farming);
    const rbInfo = scoreFromGeminiDecisionAnswer(answers.ragebait);
    const repInfo = scoreFromGeminiDecisionAnswer(answers.repetitiveness);
    const abuInfo = scoreFromGeminiDecisionAnswer(answers.abusive);
    const aiSlopInfo = scoreFromGeminiDecisionAnswer(answers.ai_slop);
    const aiGenInfo = scoreFromGeminiDecisionAnswer(answers.ai_generated);

    let repScore = repInfo.score;
    const sim = clampScore(feedSimilarity);
    if (sim >= 60 && repScore < sim) {
      repScore = Math.min(100, Math.round(repScore * 0.35 + sim * 0.65));
    }

    const flagged = [
      { name: 'abusive', score: abuInfo.score, label: abuInfo.label, confidence: abuInfo.confidence },
      { name: 'ragebait', score: rbInfo.score, label: rbInfo.label, confidence: rbInfo.confidence },
      { name: 'engagement farming', score: efInfo.score, label: efInfo.label, confidence: efInfo.confidence },
      { name: 'AI slop', score: aiSlopInfo.score, label: aiSlopInfo.label, confidence: aiSlopInfo.confidence },
      { name: 'repetitiveness', score: repScore, label: scoreToBucketLabel(repScore), confidence: repInfo.confidence },
      { name: 'AI-generated', score: aiGenInfo.score, label: aiGenInfo.label, confidence: aiGenInfo.confidence }
    ]
      .filter((item) => item.score >= 38)
      .sort((a, b) => b.score - a.score);

    let reason;
    if (flagged.length > 0) {
      const parts = flagged.slice(0, 2).map((item) => {
        const confText =
          item.confidence !== null ? ` (${Math.round(item.confidence * 100)}% conf)` : '';
        return `${item.label} ${item.name}${confText}`;
      });
      reason = `Gemini Decision: ${parts.join(', ')}`;
    } else {
      const confs = [
        efInfo.confidence,
        rbInfo.confidence,
        repInfo.confidence,
        abuInfo.confidence,
        aiSlopInfo.confidence,
        aiGenInfo.confidence
      ].filter((c) => c !== null);
      const avgConf = confs.length
        ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 100)
        : null;
      reason =
        avgConf !== null
          ? `Gemini Decision: organic post (${avgConf}% avg conf)`
          : 'Gemini Decision: organic post';
    }

    return {
      engagement_farming: efInfo.score,
      ragebait: rbInfo.score,
      repetitiveness: repScore,
      abusive: abuInfo.score,
      ai_slop: aiSlopInfo.score,
      ai_generated: aiGenInfo.score,
      reason: truncate(reason, 160)
    };
  }

  function getModelThinkingLevel(modelId, modelsList) {
    const id = String(modelId || '').trim();
    if (!id) return null;
    const list =
      modelsList ||
      (root.NanoX && root.NanoX.constants && root.NanoX.constants.GEMINI_MODELS) ||
      [];
    const entry = list.find((m) => m && m.id === id);
    return entry && entry.thinkingLevel ? entry.thinkingLevel : null;
  }

  /**
   * Builds the Gemini generateContent request body with system instruction,
   * few-shot calibration examples, lowest thinking level, and structured JSON schema.
   */
  function buildGeminiRequestBody(
    postPayload,
    systemPrompt,
    fewShotPrompts,
    responseSchema,
    options
  ) {
    const contents = [];

    if (Array.isArray(fewShotPrompts)) {
      for (const turn of fewShotPrompts) {
        if (!turn || !turn.content) continue;
        contents.push({
          role: turn.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: String(turn.content) }]
        });
      }
    }

    contents.push({
      role: 'user',
      parts: [{ text: buildPostPrompt(postPayload) }]
    });

    const generationConfig = {
      temperature: 0.1,
      responseMimeType: 'application/json'
    };

    if (responseSchema && typeof responseSchema === 'object') {
      generationConfig.responseSchema = responseSchema;
    }

    const thinkingLevel =
      options?.thinkingLevel || getModelThinkingLevel(options?.model, options?.models);
    if (thinkingLevel) {
      generationConfig.thinkingConfig = {
        thinkingLevel
      };
    }

    const body = {
      contents,
      generationConfig
    };

    if (systemPrompt && typeof systemPrompt === 'string') {
      body.systemInstruction = {
        parts: [{ text: systemPrompt }]
      };
    }

    return body;
  }

  /**
   * Extracts raw model text from a Gemini generateContent JSON response.
   */
  function extractGeminiResponseText(apiResponse) {
    if (!apiResponse || typeof apiResponse !== 'object') {
      throw new Error('Empty response from Gemini API.');
    }

    if (apiResponse.error && apiResponse.error.message) {
      throw new Error(`Gemini API error: ${apiResponse.error.message}`);
    }

    const candidates = Array.isArray(apiResponse.candidates) ? apiResponse.candidates : [];
    if (candidates.length === 0) {
      const blockReason = apiResponse.promptFeedback?.blockReason;
      if (blockReason) {
        throw new Error(`Gemini API blocked this post (${blockReason}).`);
      }
      throw new Error('Gemini API returned no candidates.');
    }

    const first = candidates[0];
    const parts = Array.isArray(first?.content?.parts) ? first.content.parts : [];
    const text = parts
      .filter((p) => !p?.thought)
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join('')
      .trim();

    if (!text) {
      const finishReason = first?.finishReason;
      throw new Error(
        finishReason
          ? `Gemini API returned empty text (finishReason: ${finishReason}).`
          : 'Gemini API returned empty text.'
      );
    }

    return text;
  }

  /**
   * Parses model response (strict JSON or JSON embedded in markdown/prose)
   * and normalizes scores.
   */
  function parseModelResponse(rawText, feedSimilarity = 0) {
    if (typeof rawText !== 'string' || !rawText.trim()) {
      throw new Error('Empty response from Gemini.');
    }

    let cleaned = rawText.trim();
    // Strip markdown code fences if present
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

    let parsed = null;
    try {
      parsed = JSON.parse(cleaned);
    } catch (_) {
      const match = cleaned.match(/\{[\s\S]*\}/);
      if (!match) {
        throw new Error(`Could not locate JSON object in model output: ${cleaned.slice(0, 140)}`);
      }
      parsed = JSON.parse(match[0]);
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Model output did not parse into an object.');
    }

    const ef = clampScore(parsed.engagement_farming ?? parsed.engagementFarming ?? 0);
    const rb = clampScore(parsed.ragebait ?? parsed.rage_bait ?? 0);
    let rep = clampScore(parsed.repetitiveness ?? parsed.repetitive ?? 0);
    const abu = clampScore(parsed.abusive ?? parsed.abuse ?? 0);
    const aiSlop = clampScore(parsed.ai_slop ?? parsed.aiSlop ?? 0);
    const aiGen = clampScore(parsed.ai_generated ?? parsed.aiGenerated ?? 0);

    // Ensure strong lexical duplication in the current feed is reflected in repetitiveness
    const sim = clampScore(feedSimilarity);
    if (sim >= 60 && rep < sim) {
      rep = Math.min(100, Math.round(rep * 0.35 + sim * 0.65));
    }

    const reason = truncate(
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason
        : 'Rated by Gemini.',
      160
    );

    return {
      engagement_farming: ef,
      ragebait: rb,
      repetitiveness: rep,
      abusive: abu,
      ai_slop: aiSlop,
      ai_generated: aiGen,
      reason
    };
  }

  const DECISION_LABEL_WEIGHTS = Object.freeze({
    none: 0,
    low: 25,
    moderate: 50,
    high: 75,
    extreme: 100
  });

  function scoreFromDecisionEntry(entry) {
    if (!entry || typeof entry !== 'object') {
      return { score: 0, label: 'none', confidence: null };
    }

    const confidence =
      typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
        ? Math.max(0, Math.min(1, entry.confidence))
        : null;

    const rawLabel = typeof entry.label === 'string' ? entry.label.trim().toLowerCase() : '';

    // 1. Best signal: calibrated expected value over option probabilities
    if (entry.probabilities && typeof entry.probabilities === 'object') {
      let weightedSum = 0;
      let totalProb = 0;
      for (const [labelKey, probVal] of Object.entries(entry.probabilities)) {
        const key = labelKey.trim().toLowerCase();
        const prob = Number(probVal);
        if (key in DECISION_LABEL_WEIGHTS && Number.isFinite(prob) && prob >= 0) {
          weightedSum += DECISION_LABEL_WEIGHTS[key] * prob;
          totalProb += prob;
        }
      }
      if (totalProb > 0) {
        const expected = clampScore(weightedSum / totalProb);
        return {
          score: expected,
          label: rawLabel || scoreToBucketLabel(expected),
          confidence
        };
      }
    }

    // 2. Scalar score returned by DecisionModelDecision.score
    if (typeof entry.score === 'number' && Number.isFinite(entry.score)) {
      let scaled;
      if (entry.score >= 0 && entry.score <= 1) {
        scaled = clampScore(entry.score * 100);
      } else {
        scaled = clampScore(entry.score);
      }
      return {
        score: scaled,
        label: rawLabel || scoreToBucketLabel(scaled),
        confidence
      };
    }

    // 3. Fallback to winning label mapping
    if (rawLabel in DECISION_LABEL_WEIGHTS) {
      const score = DECISION_LABEL_WEIGHTS[rawLabel];
      return { score, label: rawLabel, confidence };
    }

    return { score: 0, label: 'none', confidence };
  }

  function scoreToBucketLabel(score) {
    if (score >= 88) return 'extreme';
    if (score >= 63) return 'high';
    if (score >= 38) return 'moderate';
    if (score >= 13) return 'low';
    return 'none';
  }

  /**
   * Normalizes a Chromium DecisionModelResult (record<questionId, DecisionModelDecision>)
   * into the extension's unified score object.
   */
  function parseDecisionModelResult(result, feedSimilarity = 0) {
    if (!result || typeof result !== 'object') {
      throw new Error('Empty result from DecisionModel.');
    }

    const efInfo = scoreFromDecisionEntry(result.engagement_farming);
    const rbInfo = scoreFromDecisionEntry(result.ragebait);
    const repInfo = scoreFromDecisionEntry(result.repetitiveness);
    const abuInfo = scoreFromDecisionEntry(result.abusive);
    const aiSlopInfo = scoreFromDecisionEntry(result.ai_slop);
    const aiGenInfo = scoreFromDecisionEntry(result.ai_generated);

    let repScore = repInfo.score;
    const sim = clampScore(feedSimilarity);
    if (sim >= 60 && repScore < sim) {
      repScore = Math.min(100, Math.round(repScore * 0.35 + sim * 0.65));
    }

    const flagged = [
      { name: 'abusive', score: abuInfo.score, label: abuInfo.label, confidence: abuInfo.confidence },
      { name: 'ragebait', score: rbInfo.score, label: rbInfo.label, confidence: rbInfo.confidence },
      { name: 'engagement farming', score: efInfo.score, label: efInfo.label, confidence: efInfo.confidence },
      { name: 'AI slop', score: aiSlopInfo.score, label: aiSlopInfo.label, confidence: aiSlopInfo.confidence },
      { name: 'repetitiveness', score: repScore, label: scoreToBucketLabel(repScore), confidence: repInfo.confidence },
      { name: 'AI-generated', score: aiGenInfo.score, label: aiGenInfo.label, confidence: aiGenInfo.confidence }
    ]
      .filter((item) => item.score >= 38)
      .sort((a, b) => b.score - a.score);

    let reason;
    if (flagged.length > 0) {
      const parts = flagged.slice(0, 2).map((item) => {
        const confText =
          item.confidence !== null ? ` (${Math.round(item.confidence * 100)}% conf)` : '';
        return `${item.label} ${item.name}${confText}`;
      });
      reason = `DecisionModel: ${parts.join(', ')}`;
    } else {
      const confs = [
        efInfo.confidence,
        rbInfo.confidence,
        repInfo.confidence,
        abuInfo.confidence,
        aiSlopInfo.confidence,
        aiGenInfo.confidence
      ].filter((c) => c !== null);
      const avgConf = confs.length
        ? Math.round((confs.reduce((a, b) => a + b, 0) / confs.length) * 100)
        : null;
      reason =
        avgConf !== null
          ? `DecisionModel: organic post (${avgConf}% avg conf)`
          : 'DecisionModel: organic post';
    }

    return {
      engagement_farming: efInfo.score,
      ragebait: rbInfo.score,
      repetitiveness: repScore,
      abusive: abuInfo.score,
      ai_slop: aiSlopInfo.score,
      ai_generated: aiGenInfo.score,
      reason: truncate(reason, 160)
    };
  }

  /**
   * Evaluates highlight category, severity, and auto-dismiss eligibility.
   */
  function evaluateDecision(scores, settings) {
    const ef = clampScore(scores.engagement_farming);
    const rb = clampScore(scores.ragebait);
    const rep = clampScore(scores.repetitiveness);
    const abu = clampScore(scores.abusive);
    const aiSlop = clampScore(scores.ai_slop);
    const aiGen = clampScore(scores.ai_generated);

    const highlightThreshold = clampScore(settings.highlightThreshold ?? 45);
    const repHighlightThreshold = clampScore(
      settings.repetitivenessHighlightThreshold ?? highlightThreshold
    );
    const aiGenHighlightThreshold = clampScore(
      settings.aiGeneratedHighlightThreshold ?? 55
    );
    const efDismissThreshold = clampScore(settings.engagementFarmingThreshold ?? 75);
    const rbDismissThreshold = clampScore(settings.ragebaitThreshold ?? 75);
    const abuDismissThreshold = clampScore(settings.abusiveThreshold ?? 75);
    const aiSlopDismissThreshold = clampScore(settings.aiSlopThreshold ?? 75);

    const triggersEfDismiss = ef >= efDismissThreshold;
    const triggersRbDismiss = rb >= rbDismissThreshold;
    const triggersAbuDismiss = abu >= abuDismissThreshold;
    const triggersAiSlopDismiss = aiSlop >= aiSlopDismissThreshold;
    const shouldAutoDismiss = Boolean(
      settings.autoDismissEnabled &&
        (triggersEfDismiss || triggersRbDismiss || triggersAbuDismiss || triggersAiSlopDismiss)
    );

    const triggeredReasons = [];
    if (triggersAbuDismiss) triggeredReasons.push(`abusive (${abu} >= ${abuDismissThreshold})`);
    if (triggersRbDismiss) triggeredReasons.push(`ragebait (${rb} >= ${rbDismissThreshold})`);
    if (triggersEfDismiss) {
      triggeredReasons.push(`engagement farming (${ef} >= ${efDismissThreshold})`);
    }
    if (triggersAiSlopDismiss) {
      triggeredReasons.push(`AI slop (${aiSlop} >= ${aiSlopDismissThreshold})`);
    }

    // Determine dominant highlight category (ai_slop supersedes generic ai_generated when triggered)
    const candidates = [
      { category: 'abusive', score: abu, threshold: highlightThreshold, priority: 6 },
      { category: 'ragebait', score: rb, threshold: highlightThreshold, priority: 5 },
      { category: 'engagement_farming', score: ef, threshold: highlightThreshold, priority: 4 },
      { category: 'ai_slop', score: aiSlop, threshold: highlightThreshold, priority: 3 },
      { category: 'repetitiveness', score: rep, threshold: repHighlightThreshold, priority: 2 },
      { category: 'ai_generated', score: aiGen, threshold: aiGenHighlightThreshold, priority: 1 }
    ].filter((c) => c.score >= c.threshold);

    const hasAiSlop = candidates.some((c) => c.category === 'ai_slop');
    const filteredCandidates = hasAiSlop
      ? candidates.filter((c) => c.category !== 'ai_generated')
      : candidates;

    filteredCandidates.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.priority - a.priority;
    });

    const primaryCategory = filteredCandidates.length > 0 ? filteredCandidates[0].category : 'clean';
    const maxScore = Math.max(ef, rb, rep, abu, aiSlop, aiGen);

    let severity = 'low';
    if (maxScore >= 75) {
      severity = 'high';
    } else if (primaryCategory !== 'clean') {
      severity = 'medium';
    }

    return {
      primaryCategory,
      severity,
      shouldHighlight: Boolean(settings.highlightPosts && primaryCategory !== 'clean'),
      shouldDimRepetitive: Boolean(
        settings.dimRepetitivePosts && rep >= repHighlightThreshold && primaryCategory === 'repetitiveness'
      ),
      shouldAutoDismiss,
      triggersEfDismiss,
      triggersRbDismiss,
      triggersAbuDismiss,
      triggersAiSlopDismiss,
      autoDismissReason: triggeredReasons.join(' & ')
    };
  }

  /**
   * Matches menu item text against known dismiss / "Not interested" labels.
   */
  function isNotInterestedMenuLabel(text, labels) {
    return getDismissLabelPriority(text, labels) >= 0;
  }

  /**
   * Returns priority index (lower = higher priority) for a menu item label, or -1 if unmatched.
   */
  function getDismissLabelPriority(text, labels) {
    if (!text || typeof text !== 'string') return -1;
    const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!normalized) return -1;
    const list = Array.isArray(labels)
      ? labels
      : [
          'not interested in this post',
          'not interested in that post',
          'not interested in this tweet',
          "this post wasn't helpful",
          'show less often',
          'not interested'
        ];
    for (let i = 0; i < list.length; i += 1) {
      if (normalized.includes(list[i])) {
        return i;
      }
    }
    return -1;
  }

  const MIN_CHROME_PROMPT_API = 138;
  const MIN_CHROME_DECISION_MODEL = 157;

  /**
   * Detects Chrome/Chromium major version from navigator-like object.
   */
  function detectChromeInfo(nav) {
    const n = nav || (typeof navigator !== 'undefined' ? navigator : null);
    if (!n) {
      return { chromeMajor: null, isEdge: false, isOpera: false };
    }

    const ua = String(n.userAgent || '');
    const isEdge = /\bEdg\//.test(ua);
    const isOpera = /\bOPR\//.test(ua);

    let chromeMajor = null;
    if (n.userAgentData && Array.isArray(n.userAgentData.brands)) {
      const chromeBrand = n.userAgentData.brands.find((b) =>
        /^(Google Chrome|Chromium)$/i.test(String(b?.brand || ''))
      );
      if (chromeBrand && chromeBrand.version) {
        const parsed = parseInt(chromeBrand.version, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          chromeMajor = parsed;
        }
      }
    }

    if (chromeMajor === null) {
      const match = ua.match(/(?:Chrome|Chromium)\/(\d+)/i);
      if (match) {
        const parsed = parseInt(match[1], 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          chromeMajor = parsed;
        }
      }
    }

    return { chromeMajor, isEdge, isOpera };
  }

  /**
   * Builds tailored setup, flag, or Chrome upgrade guidance based on AI status and Chrome version.
   */
  function buildSetupGuidance(aiStatus, browserInfo) {
    const status = aiStatus || {};
    const availability = status.availability || 'unavailable';
    if (availability === 'available') {
      return null;
    }

    const info = browserInfo || detectChromeInfo();
    const chromeMajor = info.chromeMajor ?? null;
    const preferred = status.preferredBackend || 'auto';

    const provider = status.apiProvider || 'gemini';

    if (preferred === 'gemini_api' || status.activeEngine === 'gemini_api') {
      if (provider === 'openai') {
        if (status.missingApiKey) {
          return {
            code: 'missing_api_key',
            headline: 'OpenAI API key required',
            steps: [
              'Create or copy an API key from the OpenAI Platform.',
              'Paste your key into the OpenAI API Key box above and click Save.'
            ],
            actions: [
              { label: 'Get OpenAI API Key', url: 'https://platform.openai.com/api-keys' }
            ]
          };
        }
        return {
          code: 'openai_api_error',
          headline: 'OpenAI API connection issue',
          steps: [
            'Check that your OpenAI API key is valid and has access to the selected GPT Sol model.',
            'Click Save above after updating your key or model.'
          ],
          actions: [
            { label: 'Open OpenAI Platform', url: 'https://platform.openai.com/api-keys' }
          ]
        };
      }

      if (provider === 'deepseek') {
        if (status.missingApiKey) {
          return {
            code: 'missing_api_key',
            headline: 'DeepSeek API key required',
            steps: [
              'Create or copy an API key from the DeepSeek Platform.',
              'Paste your key into the DeepSeek API Key box above and click Save.'
            ],
            actions: [
              { label: 'Get DeepSeek API Key', url: 'https://platform.deepseek.com/api_keys' }
            ]
          };
        }
        return {
          code: 'deepseek_api_error',
          headline: 'DeepSeek API connection issue',
          steps: [
            'Check that your DeepSeek API key is valid and your account has available balance.',
            'Click Save above after updating your key or model.'
          ],
          actions: [
            { label: 'Open DeepSeek Platform', url: 'https://platform.deepseek.com/api_keys' }
          ]
        };
      }

      if (provider === 'openai_compatible') {
        if (status.missingApiKey) {
          return {
            code: 'missing_api_key',
            headline: 'API configuration required',
            steps: [
              'Enter a valid OpenAI-compatible Base URL and Model ID above.',
              'Add your API key (optional for local localhost/Ollama servers) and click Save.'
            ],
            actions: []
          };
        }
        return {
          code: 'openai_compat_error',
          headline: 'OpenAI-compatible API connection issue',
          steps: [
            'Verify your Base URL, Model ID, API key, and that the host permission was granted.',
            'Click Save above to re-verify the endpoint.'
          ],
          actions: []
        };
      }

      if (status.missingApiKey) {
        return {
          code: 'missing_api_key',
          headline: 'Gemini API key required',
          steps: [
            'Create or copy an API key from Google AI Studio.',
            'Paste your key into the Gemini API Key box above and click Save.'
          ],
          actions: [
            { label: 'Get Gemini API Key', url: 'https://aistudio.google.com/apikey' }
          ]
        };
      }
      return {
        code: 'gemini_api_error',
        headline: 'Gemini API connection issue',
        steps: [
          'Double-check that your Gemini API key is valid and has access to the selected model.',
          'Click Save above after updating your key or model.'
        ],
        actions: [
          { label: 'Open Google AI Studio', url: 'https://aistudio.google.com/apikey' }
        ]
      };
    }

    const dm = status.engines?.decision_model || {};
    const lm = status.engines?.prompt_api || {};

    if (availability === 'downloadable') {
      return {
        code: 'download_needed',
        headline: 'On-device model download needed',
        steps: [
          'Click "Download Model" above (Chrome requires a click to start the download).',
          'Keep Chrome open until the download finishes (~22 GB free disk space recommended by Chrome).'
        ],
        actions: [
          { label: 'On-Device Internals', url: 'chrome://on-device-internals' }
        ]
      };
    }

    if (availability === 'downloading') {
      return {
        code: 'downloading',
        headline: 'Model weights are downloading',
        steps: [
          'Chrome is downloading the on-device AI model in the background.',
          'You can inspect download progress in Chrome’s on-device internals page.'
        ],
        actions: [
          { label: 'On-Device Internals', url: 'chrome://on-device-internals' }
        ]
      };
    }

    const anyExposed = Boolean(dm.exposed || lm.exposed);
    const selectedExposed =
      preferred === 'decision_model'
        ? Boolean(dm.exposed)
        : preferred === 'prompt_api'
          ? Boolean(lm.exposed)
          : anyExposed;

    // 1. Chrome version is too old for Built-in AI and no API is exposed
    if (!anyExposed && chromeMajor !== null && chromeMajor < MIN_CHROME_PROMPT_API) {
      return {
        code: 'upgrade_chrome',
        headline: `Update Chrome required (detected Chrome ${chromeMajor})`,
        steps: [
          `Chrome ${chromeMajor} is too old for Chrome Built-in AI. Update to Chrome ${MIN_CHROME_PROMPT_API}+ (Prompt API) or Chrome Canary/Dev ${MIN_CHROME_DECISION_MODEL}+ (Decisions API).`,
          'Relaunch Chrome after updating, then open this popup again.'
        ],
        actions: [
          { label: 'Update Chrome', url: 'chrome://settings/help' }
        ]
      };
    }

    // 2. User explicitly chose DecisionModel on a Chrome build older than M157
    if (
      preferred === 'decision_model' &&
      !dm.exposed &&
      chromeMajor !== null &&
      chromeMajor < MIN_CHROME_DECISION_MODEL
    ) {
      return {
        code: 'upgrade_for_decision_model',
        headline: `DecisionModel needs Chrome ${MIN_CHROME_DECISION_MODEL}+ (you have Chrome ${chromeMajor})`,
        steps: [
          'Switch "AI Engine" above to "Auto" or "Prompt API (LanguageModel)" to run Gemini Nano on your current Chrome version.',
          `Or upgrade to Chrome Canary/Dev ${MIN_CHROME_DECISION_MODEL}+ and enable chrome://flags/#decisions-api.`
        ],
        actions: [
          { label: 'Update Chrome', url: 'chrome://settings/help' },
          { label: 'Open #decisions-api', url: 'chrome://flags/#decisions-api' }
        ]
      };
    }

    // 3. Chrome is recent enough, but required flags are not enabled
    if (!selectedExposed) {
      if (preferred === 'decision_model') {
        return {
          code: 'enable_flags',
          headline: 'Enable Chrome Decisions API flags',
          steps: [
            'Open #decisions-api and set it to Enabled.',
            'Open #optimization-guide-on-device-model and set it to Enabled BypassPerfRequirement.',
            'Click Relaunch in Chrome, then return here to download the model.'
          ],
          actions: [
            { label: 'Flag: #decisions-api', url: 'chrome://flags/#decisions-api' },
            { label: 'Flag: BypassPerfRequirement', url: 'chrome://flags/#optimization-guide-on-device-model' },
            { label: 'Check Chrome Updates', url: 'chrome://settings/help' }
          ]
        };
      }

      if (preferred === 'prompt_api') {
        return {
          code: 'enable_flags',
          headline: 'Enable Chrome Prompt API flags',
          steps: [
            'Open #prompt-api-for-gemini-nano and set it to Enabled.',
            'Open #optimization-guide-on-device-model and set it to Enabled BypassPerfRequirement.',
            'Click Relaunch in Chrome, then return here to download the model.'
          ],
          actions: [
            { label: 'Flag: #prompt-api-for-gemini-nano', url: 'chrome://flags/#prompt-api-for-gemini-nano' },
            { label: 'Flag: BypassPerfRequirement', url: 'chrome://flags/#optimization-guide-on-device-model' },
            { label: 'Check Chrome Updates', url: 'chrome://settings/help' }
          ]
        };
      }

      const supportsDecisionsVersion =
        chromeMajor === null || chromeMajor >= MIN_CHROME_DECISION_MODEL;
      const actions = [];
      if (supportsDecisionsVersion) {
        actions.push({ label: 'Flag: #decisions-api', url: 'chrome://flags/#decisions-api' });
      }
      actions.push({
        label: 'Flag: #prompt-api-for-gemini-nano',
        url: 'chrome://flags/#prompt-api-for-gemini-nano'
      });
      actions.push({
        label: 'Flag: BypassPerfRequirement',
        url: 'chrome://flags/#optimization-guide-on-device-model'
      });
      actions.push({ label: 'Check Chrome Updates', url: 'chrome://settings/help' });

      return {
        code: 'enable_flags',
        headline: 'Enable Chrome Built-in AI flags',
        steps: [
          supportsDecisionsVersion
            ? 'Enable #decisions-api (fastest) or #prompt-api-for-gemini-nano.'
            : `Enable #prompt-api-for-gemini-nano (or update to Chrome ${MIN_CHROME_DECISION_MODEL}+ for #decisions-api).`,
          'Set #optimization-guide-on-device-model to Enabled BypassPerfRequirement.',
          'Click Relaunch in Chrome, then reopen this popup to download the model.'
        ],
        actions
      };
    }

    // 4. Flags ARE enabled (API is exposed), but Chrome reports unavailable
    return {
      code: 'hardware_or_profile_blocked',
      headline: 'Flags are enabled, but Chrome reports model unavailable',
      steps: [
        'Set #optimization-guide-on-device-model to Enabled BypassPerfRequirement and relaunch Chrome.',
        'Ensure you are not in Incognito/Guest mode and have ~22 GB free disk space.',
        'Open On-Device Internals to inspect Chrome’s eligibility status, or check for Chrome updates.'
      ],
      actions: [
        { label: 'Flag: BypassPerfRequirement', url: 'chrome://flags/#optimization-guide-on-device-model' },
        { label: 'On-Device Internals', url: 'chrome://on-device-internals' },
        { label: 'Check Chrome Updates', url: 'chrome://settings/help' }
      ]
    };
  }

  const exported = {
    MIN_CHROME_PROMPT_API,
    MIN_CHROME_DECISION_MODEL,
    clampScore,
    tokenize,
    computeTokenSimilarity,
    findMostSimilarRecentPost,
    truncate,
    buildPostPrompt,
    isGeminiDecisionModel,
    isOpenAIDecisionModel,
    buildCacheKey,
    calculateGeminiCostUsd,
    extractGeminiUsage,
    extractApiUsage: extractGeminiUsage,
    normalizeOpenAIBaseUrl,
    buildOpenAIChatCompletionsUrl,
    buildOpenAIModelsUrl,
    isLocalhostUrl,
    isOpenAIReasoningModel,
    buildOpenAIChatRequestBody,
    extractOpenAIResponseText,
    buildOpenAIDecisionRequestBody,
    parseOpenAIDecisionResponse,
    buildAiOrNotCacheKey,
    parseAiOrNotResponse,
    buildPangramCacheKey,
    parsePangramResponse,
    applyFeedSimilarityToScores,
    formatTokenCount,
    formatUsd,
    buildGeminiDecisionRequestBody,
    parseGeminiDecisionResponse,
    getModelThinkingLevel,
    buildGeminiRequestBody,
    extractGeminiResponseText,
    parseModelResponse,
    parseDecisionModelResult,
    evaluateDecision,
    isNotInterestedMenuLabel,
    getDismissLabelPriority,
    detectChromeInfo,
    buildSetupGuidance
  };

  root.NanoX = root.NanoX || {};
  root.NanoX.scoring = exported;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
