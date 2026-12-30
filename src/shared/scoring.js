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

  /**
   * Builds the Gemini generateContent request body with system instruction,
   * few-shot calibration examples, and structured JSON output schema.
   */
  function buildGeminiRequestBody(postPayload, systemPrompt, fewShotPrompts, responseSchema) {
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

    if (preferred === 'gemini_api' || status.activeEngine === 'gemini_api') {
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
          'Click Save & Verify above after updating your key or model.'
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
