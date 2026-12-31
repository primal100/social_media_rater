'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const constants = require('../src/shared/constants.js');
const scoring = require('../src/shared/scoring.js');

test('parseModelResponse parses strict JSON and clamps out-of-range values', () => {
  const raw = JSON.stringify({
    engagement_farming: 120,
    ragebait: -10,
    repetitiveness: 42.6,
    abusive: 105,
    ai_slop: 88.4,
    ai_generated: 91,
    reason: 'Reply bait giveaway.'
  });
  const parsed = scoring.parseModelResponse(raw, 0);
  assert.deepEqual(parsed, {
    engagement_farming: 100,
    ragebait: 0,
    repetitiveness: 43,
    abusive: 100,
    ai_slop: 88,
    ai_generated: 91,
    reason: 'Reply bait giveaway.'
  });
});

test('parseModelResponse extracts JSON wrapped in markdown code fences', () => {
  const raw = '```json\n{"engagement_farming": 82, "ragebait": 15, "repetitiveness": 55, "reason": "Classic DM-bait hook."}\n```';
  const parsed = scoring.parseModelResponse(raw, 0);
  assert.equal(parsed.engagement_farming, 82);
  assert.equal(parsed.ragebait, 15);
  assert.equal(parsed.repetitiveness, 55);
  assert.equal(parsed.reason, 'Classic DM-bait hook.');
});

test('parseModelResponse blends high feed similarity into repetitiveness score', () => {
  const raw = JSON.stringify({
    engagement_farming: 20,
    ragebait: 10,
    repetitiveness: 10,
    reason: 'Normal text.'
  });
  const parsed = scoring.parseModelResponse(raw, 85);
  assert.ok(parsed.repetitiveness >= 55, `Expected blended repetitiveness >= 55, got ${parsed.repetitiveness}`);
});

test('findMostSimilarRecentPost detects near-duplicate posts and ignores same postId', () => {
  const recent = [
    {
      postId: '101',
      author: '@alice',
      text: 'I spent 100 hours building the ultimate AI cheat sheet comment AI below',
      tokens: scoring.tokenize('I spent 100 hours building the ultimate AI cheat sheet comment AI below')
    },
    {
      postId: '102',
      author: '@bob',
      text: 'Just released Rust compiler diagnostics improvement for async traits',
      tokens: scoring.tokenize('Just released Rust compiler diagnostics improvement for async traits')
    }
  ];

  const dup = scoring.findMostSimilarRecentPost(
    'I spent 100 hours building the ultimate AI cheat sheet reply AI below',
    '103',
    recent
  );
  assert.equal(dup.matchedPost.postId, '101');
  assert.ok(dup.similarity >= 65, `Expected similarity >= 65, got ${dup.similarity}`);

  const selfCheck = scoring.findMostSimilarRecentPost(
    'I spent 100 hours building the ultimate AI cheat sheet comment AI below',
    '101',
    recent
  );
  assert.notEqual(selfCheck.matchedPost?.postId, '101');
});

test('evaluateDecision highlights dominant category and triggers auto-dismiss only on EF or ragebait thresholds', () => {
  const baseSettings = {
    ...constants.DEFAULT_SETTINGS,
    autoDismissEnabled: true,
    highlightThreshold: 45,
    repetitivenessHighlightThreshold: 55,
    engagementFarmingThreshold: 75,
    ragebaitThreshold: 75
  };

  // High engagement farming -> auto-dismiss
  const efDecision = scoring.evaluateDecision(
    { engagement_farming: 85, ragebait: 10, repetitiveness: 30 },
    baseSettings
  );
  assert.equal(efDecision.primaryCategory, 'engagement_farming');
  assert.equal(efDecision.shouldHighlight, true);
  assert.equal(efDecision.shouldAutoDismiss, true);
  assert.equal(efDecision.triggersEfDismiss, true);
  assert.equal(efDecision.triggersRbDismiss, false);

  // High ragebait -> auto-dismiss
  const rbDecision = scoring.evaluateDecision(
    { engagement_farming: 20, ragebait: 75, repetitiveness: 10, abusive: 10 },
    baseSettings
  );
  assert.equal(rbDecision.primaryCategory, 'ragebait');
  assert.equal(rbDecision.shouldAutoDismiss, true);
  assert.equal(rbDecision.triggersRbDismiss, true);

  // High abusive -> highest priority highlight & auto-dismiss
  const abuDecision = scoring.evaluateDecision(
    { engagement_farming: 10, ragebait: 80, repetitiveness: 5, abusive: 80 },
    baseSettings
  );
  assert.equal(abuDecision.primaryCategory, 'abusive');
  assert.equal(abuDecision.shouldHighlight, true);
  assert.equal(abuDecision.shouldAutoDismiss, true);
  assert.equal(abuDecision.triggersAbuDismiss, true);
  assert.match(abuDecision.autoDismissReason, /abusive \(80 >= 75\)/);

  // High AI slop -> cyan highlight (supersedes generic ai_generated) & auto-dismiss
  const slopDecision = scoring.evaluateDecision(
    {
      engagement_farming: 30,
      ragebait: 0,
      repetitiveness: 40,
      abusive: 0,
      ai_slop: 88,
      ai_generated: 92
    },
    baseSettings
  );
  assert.equal(slopDecision.primaryCategory, 'ai_slop');
  assert.equal(slopDecision.shouldHighlight, true);
  assert.equal(slopDecision.shouldAutoDismiss, true);
  assert.equal(slopDecision.triggersAiSlopDismiss, true);
  assert.match(slopDecision.autoDismissReason, /AI slop \(88 >= 75\)/);

  // High AI-generated ONLY (useful AI-drafted post, low slop) -> highlight only, NO auto-dismiss
  const aigOnlyDecision = scoring.evaluateDecision(
    {
      engagement_farming: 5,
      ragebait: 0,
      repetitiveness: 10,
      abusive: 0,
      ai_slop: 15,
      ai_generated: 85
    },
    baseSettings
  );
  assert.equal(aigOnlyDecision.primaryCategory, 'ai_generated');
  assert.equal(aigOnlyDecision.shouldHighlight, true);
  assert.equal(aigOnlyDecision.shouldAutoDismiss, false);

  // High repetitiveness ONLY -> highlight & dim, do NOT auto-dismiss
  const repDecision = scoring.evaluateDecision(
    { engagement_farming: 20, ragebait: 10, repetitiveness: 92, abusive: 5 },
    baseSettings
  );
  assert.equal(repDecision.primaryCategory, 'repetitiveness');
  assert.equal(repDecision.shouldHighlight, true);
  assert.equal(repDecision.shouldDimRepetitive, true);
  assert.equal(repDecision.shouldAutoDismiss, false);

  // Auto-dismiss disabled -> never auto-dismiss even at 99
  const disabledDecision = scoring.evaluateDecision(
    { engagement_farming: 99, ragebait: 99, repetitiveness: 99 },
    { ...baseSettings, autoDismissEnabled: false }
  );
  assert.equal(disabledDecision.shouldAutoDismiss, false);
  assert.equal(disabledDecision.shouldHighlight, true);
});

test('isNotInterestedMenuLabel matches X menu variations and rejects unrelated items', () => {
  const labels = constants.NOT_INTERESTED_LABELS;
  assert.equal(scoring.isNotInterestedMenuLabel('Not interested in this post', labels), true);
  assert.equal(scoring.isNotInterestedMenuLabel('Not interested in that post', labels), true);
  assert.equal(scoring.isNotInterestedMenuLabel("This post wasn't helpful", labels), true);
  assert.equal(scoring.isNotInterestedMenuLabel('Mute @someone', labels), false);
  assert.equal(scoring.isNotInterestedMenuLabel('Report post', labels), false);
});

test('buildPostPrompt formats author, post, quoted post, metrics, and similarity cleanly', () => {
  const prompt = scoring.buildPostPrompt({
    author: '@testuser',
    text: 'Unpopular opinion: tabs beat spaces',
    quotedText: 'Spaces are better',
    metrics: { replies: '412', reposts: '10', likes: '35' },
    hasMedia: true,
    feedSimilarity: 40,
    similarPostSnippet: 'Unpopular opinion: spaces beat tabs'
  });

  assert.match(prompt, /Author: @testuser/);
  assert.match(prompt, /Unpopular opinion: tabs beat spaces/);
  assert.match(prompt, /Quoted post: "Spaces are better"/);
  assert.match(prompt, /Metrics: replies=412, reposts=10, likes=35/);
  assert.match(prompt, /Feed similarity: 40% similar to earlier feed post/);
});

test('parseDecisionModelResult computes calibrated expected scores from option probabilities', () => {
  const dmResult = {
    engagement_farming: {
      id: 'engagement_farming',
      label: 'high',
      score: 0.8,
      confidence: 0.86,
      probabilities: { none: 0.0, low: 0.0, moderate: 0.2, high: 0.6, extreme: 0.2 }
    },
    ragebait: {
      id: 'ragebait',
      label: 'none',
      score: 0.05,
      confidence: 0.92,
      probabilities: { none: 0.9, low: 0.1, moderate: 0.0, high: 0.0, extreme: 0.0 }
    },
    repetitiveness: {
      id: 'repetitiveness',
      label: 'moderate',
      score: 0.5,
      confidence: 0.74,
      probabilities: { none: 0.0, low: 0.2, moderate: 0.6, high: 0.2, extreme: 0.0 }
    },
    abusive: {
      id: 'abusive',
      label: 'extreme',
      score: 0.95,
      confidence: 0.94,
      probabilities: { none: 0.0, low: 0.0, moderate: 0.0, high: 0.2, extreme: 0.8 }
    },
    ai_slop: {
      id: 'ai_slop',
      label: 'high',
      score: 0.75,
      confidence: 0.81,
      probabilities: { none: 0.0, low: 0.0, moderate: 0.2, high: 0.6, extreme: 0.2 }
    },
    ai_generated: {
      id: 'ai_generated',
      label: 'high',
      score: 0.82,
      confidence: 0.85,
      probabilities: { none: 0.0, low: 0.0, moderate: 0.0, high: 0.6, extreme: 0.4 }
    }
  };

  const parsed = scoring.parseDecisionModelResult(dmResult, 0);
  // Expected EF = 0.2*50 + 0.6*75 + 0.2*100 = 10 + 45 + 20 = 75
  assert.equal(parsed.engagement_farming, 75);
  // Expected RB = 0.9*0 + 0.1*25 = 2.5 -> 3
  assert.equal(parsed.ragebait, 3);
  // Expected REP = 0.2*25 + 0.6*50 + 0.2*75 = 5 + 30 + 15 = 50
  assert.equal(parsed.repetitiveness, 50);
  // Expected ABU = 0.2*75 + 0.8*100 = 95
  assert.equal(parsed.abusive, 95);
  // Expected SLOP = 0.2*50 + 0.6*75 + 0.2*100 = 75
  assert.equal(parsed.ai_slop, 75);
  // Expected AIG = 0.6*75 + 0.4*100 = 85
  assert.equal(parsed.ai_generated, 85);
  assert.match(parsed.reason, /DecisionModel: extreme abusive \(94% conf\)/);
});

test('parseDecisionModelResult handles scalar score fallback, label fallback, and feed similarity boost', () => {
  const dmResult = {
    engagement_farming: { label: 'low', score: 0.22, confidence: 0.8 },
    ragebait: { label: 'extreme', confidence: 0.91 },
    repetitiveness: { label: 'none', score: 0.1, confidence: 0.85 }
  };

  const parsed = scoring.parseDecisionModelResult(dmResult, 80);
  assert.equal(parsed.engagement_farming, 22);
  assert.equal(parsed.ragebait, 100);
  // Blended with 80% feed similarity -> 10*0.35 + 80*0.65 = 55.5 -> 56
  assert.equal(parsed.repetitiveness, 56);
  assert.match(parsed.reason, /extreme ragebait \(91% conf\)/);
});

test('DECISION_MODEL_QUESTIONS defines all six score dimensions with 5 ordered options', () => {
  assert.equal(constants.DECISION_MODEL_QUESTIONS.length, 6);
  const ids = constants.DECISION_MODEL_QUESTIONS.map((q) => q.id);
  assert.deepEqual(ids, [
    'engagement_farming',
    'ragebait',
    'repetitiveness',
    'abusive',
    'ai_slop',
    'ai_generated'
  ]);
  for (const q of constants.DECISION_MODEL_QUESTIONS) {
    assert.equal(q.type, 'score');
    assert.equal(q.options.length, 5);
  }
});

test('getDismissLabelPriority orders Facebook menu options (Not interested > Show less > Hide post > Hide ad)', () => {
  const labels = constants.FACEBOOK_DISMISS_LABELS;
  const pNotInterested = scoring.getDismissLabelPriority('Not interested', labels);
  const pShowLess = scoring.getDismissLabelPriority('Show less\nFewer of your posts will be like this', labels);
  const pHidePost = scoring.getDismissLabelPriority('Hide post\nSee fewer posts like this', labels);
  const pHideAd = scoring.getDismissLabelPriority('Hide ad', labels);
  const pSave = scoring.getDismissLabelPriority('Save post', labels);

  assert.equal(pNotInterested, 0);
  assert.ok(pShowLess > pNotInterested && pShowLess < pHidePost);
  assert.ok(pHidePost < pHideAd);
  assert.equal(pSave, -1);
});

test('buildPostPrompt includes platform context when provided (Facebook)', () => {
  const prompt = scoring.buildPostPrompt({
    platform: 'Facebook',
    author: 'Viral Daily Page',
    text: 'Type AMEN if you agree!! 99% will ignore this!',
    feedSimilarity: 0
  });

  assert.match(prompt, /Platform: Facebook/);
  assert.match(prompt, /Author: Viral Daily Page/);
  assert.match(prompt, /Type AMEN/);
});

test('detectChromeInfo extracts Chrome major version from userAgentData or userAgent', () => {
  const fromUad = scoring.detectChromeInfo({
    userAgent: 'Mozilla/5.0 Chrome/140.0.0.0',
    userAgentData: {
      brands: [
        { brand: 'Not.A/Brand', version: '99' },
        { brand: 'Google Chrome', version: '158' }
      ]
    }
  });
  assert.equal(fromUad.chromeMajor, 158);

  const fromUa = scoring.detectChromeInfo({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/132.0.6834.110 Safari/537.36'
  });
  assert.equal(fromUa.chromeMajor, 132);
});

test('buildSetupGuidance instructs Chrome upgrade when Chrome is too old', () => {
  const guidance = scoring.buildSetupGuidance(
    {
      availability: 'unavailable',
      preferredBackend: 'auto',
      engines: {
        decision_model: { exposed: false, availability: 'unavailable' },
        prompt_api: { exposed: false, availability: 'unavailable' }
      }
    },
    { chromeMajor: 130 }
  );

  assert.equal(guidance.code, 'upgrade_chrome');
  assert.match(guidance.headline, /Chrome 130/);
  assert.ok(guidance.actions.some((a) => a.url === 'chrome://settings/help'));
});

test('buildSetupGuidance instructs upgrade or fallback when DecisionModel is selected on Chrome < 157', () => {
  const guidance = scoring.buildSetupGuidance(
    {
      availability: 'unavailable',
      preferredBackend: 'decision_model',
      engines: {
        decision_model: { exposed: false, availability: 'unavailable' },
        prompt_api: { exposed: true, availability: 'available' }
      }
    },
    { chromeMajor: 145 }
  );

  assert.equal(guidance.code, 'upgrade_for_decision_model');
  assert.match(guidance.headline, /157\+/);
  assert.ok(guidance.actions.some((a) => a.url === 'chrome://settings/help'));
});

test('buildSetupGuidance provides flag buttons when Chrome is new enough but flags are off', () => {
  const guidance = scoring.buildSetupGuidance(
    {
      availability: 'unavailable',
      preferredBackend: 'auto',
      engines: {
        decision_model: { exposed: false, availability: 'unavailable' },
        prompt_api: { exposed: false, availability: 'unavailable' }
      }
    },
    { chromeMajor: 158 }
  );

  assert.equal(guidance.code, 'enable_flags');
  assert.ok(guidance.actions.some((a) => a.url === 'chrome://flags/#decisions-api'));
  assert.ok(guidance.actions.some((a) => a.url === 'chrome://flags/#prompt-api-for-gemini-nano'));
  assert.ok(
    guidance.actions.some((a) => a.url === 'chrome://flags/#optimization-guide-on-device-model')
  );
});

test('buildSetupGuidance detects hardware/profile block when flags are already enabled', () => {
  const guidance = scoring.buildSetupGuidance(
    {
      availability: 'unavailable',
      preferredBackend: 'auto',
      engines: {
        decision_model: { exposed: true, availability: 'unavailable' },
        prompt_api: { exposed: true, availability: 'unavailable' }
      }
    },
    { chromeMajor: 158 }
  );

  assert.equal(guidance.code, 'hardware_or_profile_blocked');
  assert.ok(guidance.actions.some((a) => a.url === 'chrome://on-device-internals'));
});

test('buildSetupGuidance returns null when model is available', () => {
  assert.equal(scoring.buildSetupGuidance({ availability: 'available' }, { chromeMajor: 158 }), null);
});

test('buildGeminiRequestBody formats systemInstruction, few-shot turns, and JSON responseSchema', () => {
  const body = scoring.buildGeminiRequestBody(
    {
      platform: 'X',
      author: '@tester',
      text: 'Comment YES and I will DM you the secret!',
      feedSimilarity: 0
    },
    constants.SYSTEM_PROMPT,
    constants.FEW_SHOT_PROMPTS,
    constants.GEMINI_RESPONSE_SCHEMA
  );

  assert.equal(body.systemInstruction.parts[0].text, constants.SYSTEM_PROMPT);
  assert.equal(body.contents.length, constants.FEW_SHOT_PROMPTS.length + 1);
  assert.equal(body.contents[0].role, 'user');
  assert.equal(body.contents[1].role, 'model');
  assert.equal(body.contents[body.contents.length - 1].role, 'user');
  assert.match(body.contents[body.contents.length - 1].parts[0].text, /Comment YES/);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(body.generationConfig.responseSchema.type, 'OBJECT');
  assert.equal('additionalProperties' in body.generationConfig.responseSchema, false);
});

test('extractGeminiResponseText extracts candidate text and throws clear errors on empty/blocked replies', () => {
  const text = scoring.extractGeminiResponseText({
    candidates: [
      {
        content: {
          parts: [
            { text: '{"engagement_farming":80,' },
            { text: '"ragebait":10,"repetitiveness":20,"abusive":0,"ai_slop":30,"ai_generated":40,"reason":"Bait."}' }
          ]
        }
      }
    ]
  });
  const parsed = scoring.parseModelResponse(text, 0);
  assert.equal(parsed.engagement_farming, 80);
  assert.equal(parsed.reason, 'Bait.');

  assert.throws(
    () =>
      scoring.extractGeminiResponseText({
        candidates: [],
        promptFeedback: { blockReason: 'SAFETY' }
      }),
    /blocked this post \(SAFETY\)/
  );

  assert.throws(
    () =>
      scoring.extractGeminiResponseText({
        error: { message: 'API key not valid.' }
      }),
    /API key not valid/
  );
});

test('buildSetupGuidance provides AI Studio link when Gemini API key is missing', () => {
  const guidance = scoring.buildSetupGuidance({
    availability: 'unavailable',
    activeEngine: 'gemini_api',
    preferredBackend: 'gemini_api',
    missingApiKey: true
  });

  assert.equal(guidance.code, 'missing_api_key');
  assert.match(guidance.headline, /Gemini API key required/);
  assert.ok(guidance.actions.some((a) => a.url === 'https://aistudio.google.com/apikey'));
});

test('isGeminiDecisionModel distinguishes Gemini decision models from generative models', () => {
  assert.equal(scoring.isGeminiDecisionModel('gemini-decision-2'), true);
  assert.equal(scoring.isGeminiDecisionModel('gemini-decision-1'), true);
  assert.equal(scoring.isGeminiDecisionModel('gemini-3.5-flash-lite'), false);
  assert.equal(scoring.isGeminiDecisionModel('gemini-3.8-flash'), false);
  assert.equal(scoring.isGeminiDecisionModel('gemini-helium'), false);
  assert.equal(scoring.isGeminiDecisionModel('gemini-4-neon'), false);
  assert.equal(scoring.isGeminiDecisionModel('gemini-4-carbon'), false);
  assert.equal(scoring.isGeminiDecisionModel(''), false);
});

test('buildGeminiRequestBody applies lowest supported thinkingLevel for Helium, Neon, Carbon, and Flash models', () => {
  const payload = { platform: 'X', author: '@a', text: 'Hello world', feedSimilarity: 0 };
  const expectedLevels = {
    'gemini-3.5-flash-lite': 'MINIMAL',
    'gemini-3.8-flash': 'LOW',
    'gemini-helium': 'MINIMAL',
    'gemini-4-neon': 'LOW',
    'gemini-4-carbon': 'LOW'
  };
  for (const [model, expectedLevel] of Object.entries(expectedLevels)) {
    const body = scoring.buildGeminiRequestBody(
      payload,
      constants.SYSTEM_PROMPT,
      constants.FEW_SHOT_PROMPTS,
      constants.GEMINI_RESPONSE_SCHEMA,
      { model, models: constants.GEMINI_MODELS }
    );
    assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: expectedLevel });
  }
});

test('extractGeminiResponseText ignores thought parts when assembling JSON response', () => {
  const text = scoring.extractGeminiResponseText({
    candidates: [
      {
        content: {
          parts: [
            { thought: true, text: 'Let me think carefully about this post...' },
            { text: '{"engagement_farming":10,"ragebait":0,"repetitiveness":0,"abusive":0,"ai_slop":0,"ai_generated":0,"reason":"Normal."}' }
          ]
        }
      }
    ]
  });
  const parsed = scoring.parseModelResponse(text, 0);
  assert.equal(parsed.engagement_farming, 10);
  assert.equal(parsed.reason, 'Normal.');
});

test('buildGeminiDecisionRequestBody builds /v1beta/decisions payload with all six rubric score questions', () => {
  const body = scoring.buildGeminiDecisionRequestBody(
    {
      platform: 'X',
      author: '@tester',
      text: 'Comment YES and I will DM you the secret!',
      feedSimilarity: 0
    },
    'gemini-decision-2',
    constants.DECISION_MODEL_QUESTIONS
  );

  assert.equal(body.model, 'gemini-decision-2');
  assert.match(body.input, /Platform: X/);
  assert.match(body.input, /Comment YES/);
  assert.deepEqual(Object.keys(body.questions), [
    'engagement_farming',
    'ragebait',
    'repetitiveness',
    'abusive',
    'ai_slop',
    'ai_generated'
  ]);
  for (const q of Object.values(body.questions)) {
    assert.equal(q.type, 'score');
    assert.equal(typeof q.instructions, 'string');
    assert.ok(q.instructions.length > 10);
    assert.equal(Array.isArray(q.criteria), true);
    assert.equal(q.criteria.length, 5);
  }
});

test('parseGeminiDecisionResponse converts 0-indexed probabilities, scalar scores, and feed similarity', () => {
  const apiResponse = {
    answers: {
      engagement_farming: {
        type: 'score',
        score: 3.0,
        probabilities: { '0': 0.0, '1': 0.0, '2': 0.2, '3': 0.6, '4': 0.2 },
        confidence: 0.86
      },
      ragebait: {
        type: 'score',
        score: 0.1,
        probabilities: { '0': 0.9, '1': 0.1, '2': 0.0, '3': 0.0, '4': 0.0 },
        confidence: 0.93
      },
      repetitiveness: {
        type: 'score',
        score: 0.4,
        confidence: 0.8
      },
      abusive: {
        type: 'score',
        score: 3.8,
        probabilities: { '0': 0.0, '1': 0.0, '2': 0.0, '3': 0.2, '4': 0.8 },
        confidence: 0.94
      },
      ai_slop: {
        type: 'score',
        score: 2.0,
        confidence: 0.77
      },
      ai_generated: {
        type: 'score',
        score: 3.4,
        probabilities: { '0': 0.0, '1': 0.0, '2': 0.0, '3': 0.6, '4': 0.4 },
        confidence: 0.85
      }
    },
    usage: { total_input_tokens: 210, total_output_tokens: 0 }
  };

  const parsed = scoring.parseGeminiDecisionResponse(apiResponse, 80);
  // EF = 0.2*50 + 0.6*75 + 0.2*100 = 75
  assert.equal(parsed.engagement_farming, 75);
  // RB = 0.9*0 + 0.1*25 = 2.5 -> 3
  assert.equal(parsed.ragebait, 3);
  // REP scalar 0.4/4*100 = 10, blended with 80% feed similarity -> 10*0.35 + 80*0.65 = 56
  assert.equal(parsed.repetitiveness, 56);
  // ABU = 0.2*75 + 0.8*100 = 95
  assert.equal(parsed.abusive, 95);
  // SLOP scalar 2.0/4*100 = 50
  assert.equal(parsed.ai_slop, 50);
  // AIG = 0.6*75 + 0.4*100 = 85
  assert.equal(parsed.ai_generated, 85);
  assert.match(parsed.reason, /Gemini Decision: extreme abusive \(94% conf\)/);

  assert.throws(
    () => scoring.parseGeminiDecisionResponse({ error: { message: 'Model not found' } }),
    /Model not found/
  );
  assert.throws(
    () => scoring.parseGeminiDecisionResponse({}),
    /returned no answers/
  );
});

test('buildCacheKey is deterministic across whitespace/feedSimilarity and varies by model or text', () => {
  const k1 = scoring.buildCacheKey(
    { platform: 'X', author: '@Alice', text: 'Hello   world!', quotedText: '', feedSimilarity: 0 },
    'gemini-decision-2'
  );
  const k2 = scoring.buildCacheKey(
    { platform: 'x', author: '@alice', text: 'Hello world!', quotedText: '', feedSimilarity: 85 },
    'gemini-decision-2'
  );
  const kDifferentModel = scoring.buildCacheKey(
    { platform: 'X', author: '@Alice', text: 'Hello world!', quotedText: '' },
    'gemini-3.5-flash-lite'
  );
  const kDifferentText = scoring.buildCacheKey(
    { platform: 'X', author: '@Alice', text: 'Hello world?', quotedText: '' },
    'gemini-decision-2'
  );

  assert.equal(k1, k2);
  assert.notEqual(k1, kDifferentModel);
  assert.notEqual(k1, kDifferentText);
});

test('extractGeminiUsage parses Decisions API and Generate API token usage and computes paid-tier cost', () => {
  const decUsage = scoring.extractGeminiUsage(
    {
      usage: {
        total_input_tokens: 1000,
        total_output_tokens: 0
      }
    },
    'gemini-decision-2',
    constants.GEMINI_MODEL_PRICING
  );
  assert.equal(decUsage.inputTokens, 1000);
  assert.equal(decUsage.outputTokens, 0);
  assert.equal(decUsage.totalTokens, 1000);
  // 1000 / 1,000,000 * $0.10 = $0.0001
  assert.ok(Math.abs(decUsage.estimatedCostUsd - 0.0001) < 1e-9);

  const decCamelUsage = scoring.extractGeminiUsage(
    {
      usage: {
        totalInputTokens: 2500,
        totalOutputTokens: 0
      }
    },
    'gemini-decision-1',
    constants.GEMINI_MODEL_PRICING
  );
  assert.equal(decCamelUsage.inputTokens, 2500);
  assert.equal(decCamelUsage.outputTokens, 0);
  assert.ok(Math.abs(decCamelUsage.estimatedCostUsd - 0.00025) < 1e-9);

  const genUsage = scoring.extractGeminiUsage(
    {
      usageMetadata: {
        promptTokenCount: 2000,
        candidatesTokenCount: 500,
        thoughtsTokenCount: 500,
        totalTokenCount: 3000
      }
    },
    'gemini-3.5-flash-lite',
    constants.GEMINI_MODEL_PRICING
  );
  assert.equal(genUsage.inputTokens, 2000);
  assert.equal(genUsage.outputTokens, 1000);
  assert.equal(genUsage.totalTokens, 3000);
  assert.equal(genUsage.estimated, false);
  // (2000/1M)*0.30 + (1000/1M)*2.50 = 0.0006 + 0.0025 = 0.0031
  assert.ok(Math.abs(genUsage.estimatedCostUsd - 0.0031) < 1e-9);

  const flash38Usage = scoring.extractGeminiUsage(
    {
      usageMetadata: {
        promptTokenCount: 1000,
        candidatesTokenCount: 200,
        totalTokenCount: 1200
      }
    },
    'gemini-3.8-flash',
    constants.GEMINI_MODEL_PRICING
  );
  // (1000/1M)*1.50 + (200/1M)*7.50 = 0.0015 + 0.0015 = 0.003
  assert.ok(Math.abs(flash38Usage.estimatedCostUsd - 0.003) < 1e-9);

  const heliumUsage = scoring.extractGeminiUsage(
    { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200 } },
    'gemini-helium',
    constants.GEMINI_MODEL_PRICING
  );
  assert.ok(Math.abs(heliumUsage.estimatedCostUsd - 0.003) < 1e-9);

  const neonUsage = scoring.extractGeminiUsage(
    { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200 } },
    'gemini-4-neon',
    constants.GEMINI_MODEL_PRICING
  );
  // (1000/1M)*3.00 + (200/1M)*15.00 = 0.003 + 0.003 = 0.006
  assert.ok(Math.abs(neonUsage.estimatedCostUsd - 0.006) < 1e-9);

  const carbonUsage = scoring.extractGeminiUsage(
    { usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 200 } },
    'gemini-4-carbon',
    constants.GEMINI_MODEL_PRICING
  );
  // (1000/1M)*4.00 + (200/1M)*20.00 = 0.004 + 0.004 = 0.008
  assert.ok(Math.abs(carbonUsage.estimatedCostUsd - 0.008) < 1e-9);

  // Handles input_tokens_by_modality and zero-valued primary key without short-circuiting
  const modalityUsage = scoring.extractGeminiUsage(
    {
      usage: {
        total_input_tokens: 0,
        input_tokens_by_modality: [{ modality: 'text', tokens: 640 }]
      }
    },
    'gemini-decision-2',
    constants.GEMINI_MODEL_PRICING
  );
  assert.equal(modalityUsage.inputTokens, 640);
  assert.equal(modalityUsage.estimated, false);

  // Falls back to request-size token estimate when response omits usage completely
  const fallbackUsage = scoring.extractGeminiUsage(
    { answers: {} },
    'gemini-decision-2',
    constants.GEMINI_MODEL_PRICING,
    { model: 'gemini-decision-2', input: 'A'.repeat(400) }
  );
  assert.ok(fallbackUsage.inputTokens >= 100);
  assert.equal(fallbackUsage.outputTokens, 0);
  assert.equal(fallbackUsage.estimated, true);
  assert.ok(fallbackUsage.estimatedCostUsd > 0);
});

test('applyFeedSimilarityToScores blends high feed similarity onto cached base scores', () => {
  const base = { engagement_farming: 10, ragebait: 5, repetitiveness: 10 };
  const unchanged = scoring.applyFeedSimilarityToScores(base, 30);
  assert.equal(unchanged.repetitiveness, 10);

  const boosted = scoring.applyFeedSimilarityToScores(base, 80);
  // 10 * 0.35 + 80 * 0.65 = 55.5 -> 56
  assert.equal(boosted.repetitiveness, 56);
  // Does not mutate base
  assert.equal(base.repetitiveness, 10);
});

test('formatTokenCount and formatUsd format compact human-readable values', () => {
  assert.equal(scoring.formatTokenCount(0), '0');
  assert.equal(scoring.formatTokenCount(842), '842');
  assert.equal(scoring.formatTokenCount(12460), '12.5k');
  assert.equal(scoring.formatTokenCount(1500000), '1.50M');

  assert.equal(scoring.formatUsd(0), '$0.00');
  assert.equal(scoring.formatUsd(0.00005), '<$0.0001');
  assert.equal(scoring.formatUsd(0.0012), '$0.0012');
  assert.equal(scoring.formatUsd(0.125), '$0.125');
});

test('OpenAI / DeepSeek URL normalization, request formatting, and response extraction', () => {
  assert.equal(
    scoring.buildOpenAIChatCompletionsUrl('https://api.deepseek.com'),
    'https://api.deepseek.com/v1/chat/completions'
  );
  assert.equal(
    scoring.buildOpenAIChatCompletionsUrl('https://api.deepseek.com/v1/'),
    'https://api.deepseek.com/v1/chat/completions'
  );
  assert.equal(
    scoring.buildOpenAIChatCompletionsUrl('https://api.groq.com/openai/v1/chat/completions'),
    'https://api.groq.com/openai/v1/chat/completions'
  );
  assert.equal(
    scoring.buildOpenAIModelsUrl('https://openrouter.ai/api/v1'),
    'https://openrouter.ai/api/v1/models'
  );
  assert.equal(scoring.isLocalhostUrl('http://localhost:11434/v1'), true);
  assert.equal(scoring.isLocalhostUrl('https://api.deepseek.com/v1'), false);

  const reqBody = scoring.buildOpenAIChatRequestBody(
    { platform: 'X', author: '@user', text: 'Reply YES for free PDF!', feedSimilarity: 0 },
    'deepseek-flash',
    constants.SYSTEM_PROMPT,
    constants.FEW_SHOT_PROMPTS,
    { reasoningEffort: 'max', reasoningStyle: 'deepseek' }
  );
  assert.equal(reqBody.model, 'deepseek-flash');
  assert.deepEqual(reqBody.response_format, { type: 'json_object' });
  assert.deepEqual(reqBody.thinking, { type: 'enabled' });
  assert.equal(reqBody.reasoning_effort, 'max');
  assert.equal('temperature' in reqBody, false);
  assert.equal(reqBody.messages[0].role, 'system');
  assert.equal(reqBody.messages[reqBody.messages.length - 1].role, 'user');
  assert.match(reqBody.messages[reqBody.messages.length - 1].content, /Reply YES/);

  const noThinkBody = scoring.buildOpenAIChatRequestBody(
    { platform: 'X', author: '@user', text: 'Hello', feedSimilarity: 0 },
    'deepseek-flash',
    constants.SYSTEM_PROMPT,
    constants.FEW_SHOT_PROMPTS,
    { reasoningEffort: 'none', reasoningStyle: 'deepseek' }
  );
  assert.deepEqual(noThinkBody.thinking, { type: 'disabled' });
  assert.equal(noThinkBody.reasoning_effort, 'none');
  assert.equal(noThinkBody.temperature, 0.1);

  // OpenAI GPT Sol sends reasoning_effort ONLY (no DeepSeek thinking key, no temperature)
  const solBody = scoring.buildOpenAIChatRequestBody(
    { platform: 'X', author: '@user', text: 'Test Sol', feedSimilarity: 0 },
    'gpt-6.2-sol',
    constants.SYSTEM_PROMPT,
    constants.FEW_SHOT_PROMPTS,
    { reasoningEffort: 'low', reasoningStyle: 'openai' }
  );
  assert.equal(solBody.model, 'gpt-6.2-sol');
  assert.equal(solBody.reasoning_effort, 'low');
  assert.equal('thinking' in solBody, false);
  assert.equal('temperature' in solBody, false);
  assert.deepEqual(solBody.response_format, { type: 'json_object' });

  // Cache key separates DeepSeek reasoning effort levels
  const kHigh = scoring.buildCacheKey({ platform: 'X', author: '@a', text: 'hi' }, 'deepseek-flash', 'deepseek', 'high');
  const kMax = scoring.buildCacheKey({ platform: 'X', author: '@a', text: 'hi' }, 'deepseek-flash', 'deepseek', 'max');
  assert.notEqual(kHigh, kMax);

  const rawText = scoring.extractOpenAIResponseText({
    choices: [
      {
        message: {
          content: '{"engagement_farming":90,"ragebait":5,"repetitiveness":40,"abusive":0,"ai_slop":35,"ai_generated":30,"reason":"Reply-bait PDF offer."}'
        }
      }
    ]
  });
  const parsed = scoring.parseModelResponse(rawText, 0);
  assert.equal(parsed.engagement_farming, 90);
  assert.equal(parsed.reason, 'Reply-bait PDF offer.');

  assert.throws(
    () => scoring.extractOpenAIResponseText({ error: { message: 'Insufficient Balance' } }),
    /Insufficient Balance/
  );
});

test('extractGeminiUsage handles DeepSeek/OpenAI prompt cache hits and discounted pricing', () => {
  const dsUsage = scoring.extractGeminiUsage(
    {
      usage: {
        prompt_tokens: 1000,
        prompt_cache_hit_tokens: 800,
        completion_tokens: 100,
        total_tokens: 1100
      }
    },
    'deepseek-flash',
    constants.GEMINI_MODEL_PRICING
  );
  assert.equal(dsUsage.inputTokens, 1000);
  assert.equal(dsUsage.cachedInputTokens, 800);
  assert.equal(dsUsage.outputTokens, 100);
  // 200 uncached @ $0.15/1M + 800 cached @ $0.003/1M + 100 out @ $0.60/1M
  // = 0.00003 + 0.0000024 + 0.00006 = 0.0000924
  assert.ok(Math.abs(dsUsage.estimatedCostUsd - 0.0000924) < 1e-9);

  // Cache keys stay separate per non-gemini provider
  const kGemini = scoring.buildCacheKey({ platform: 'X', author: '@a', text: 'hi' }, 'deepseek-flash', 'gemini');
  const kDeepSeek = scoring.buildCacheKey({ platform: 'X', author: '@a', text: 'hi' }, 'deepseek-flash', 'deepseek');
  assert.notEqual(kGemini, kDeepSeek);

  // OpenAI GPT-6.2 Sol pricing ($2.00/1M in, $0.10/1M cached in, $10.00/1M out)
  const solUsage = scoring.extractGeminiUsage(
    {
      usage: {
        prompt_tokens: 1000,
        prompt_tokens_details: { cached_tokens: 600 },
        completion_tokens: 100,
        total_tokens: 1100
      }
    },
    'gpt-6.2-sol',
    constants.GEMINI_MODEL_PRICING
  );
  assert.equal(solUsage.inputTokens, 1000);
  assert.equal(solUsage.cachedInputTokens, 600);
  assert.equal(solUsage.outputTokens, 100);
  // 400 uncached @ $2.00/1M + 600 cached @ $0.10/1M + 100 out @ $10.00/1M
  // = 0.0008 + 0.00006 + 0.001 = 0.00186
  assert.ok(Math.abs(solUsage.estimatedCostUsd - 0.00186) < 1e-9);

  // Tailored setup guidance for OpenAI and DeepSeek
  const openaiGuide = scoring.buildSetupGuidance({
    availability: 'unavailable',
    activeEngine: 'gemini_api',
    apiProvider: 'openai',
    missingApiKey: true
  });
  assert.equal(openaiGuide.code, 'missing_api_key');
  assert.ok(openaiGuide.actions.some((a) => a.url === 'https://platform.openai.com/api-keys'));

  const dsGuide = scoring.buildSetupGuidance({
    availability: 'unavailable',
    activeEngine: 'gemini_api',
    apiProvider: 'deepseek',
    missingApiKey: true
  });
  assert.equal(dsGuide.code, 'missing_api_key');
  assert.ok(dsGuide.actions.some((a) => a.url === 'https://platform.deepseek.com/api_keys'));
});

test('OpenAI Decisions API (gpt-6-luna) builds /v1/decisions payload, parses answers, and tracks cached usage', () => {
  assert.equal(scoring.isOpenAIDecisionModel('gpt-6-luna'), true);
  assert.equal(scoring.isOpenAIDecisionModel('gpt-6.2-sol'), false);

  const body = scoring.buildOpenAIDecisionRequestBody(
    { platform: 'X', author: '@poster', text: 'Comment YES for the secret!', feedSimilarity: 0 },
    'gpt-6-luna',
    constants.DECISION_MODEL_QUESTIONS
  );
  assert.equal(body.model, 'gpt-6-luna');
  assert.match(body.input, /Comment YES/);
  assert.equal(Array.isArray(body.questions), true);
  assert.equal(body.questions.length, 6);
  assert.equal(body.questions[0].name, 'engagement_farming');
  assert.equal(body.questions[0].type, 'score');
  assert.equal(body.questions[0].levels.length, 5);
  assert.equal(body.questions[0].levels[0].label, 'none');

  const apiResp = {
    model: 'gpt-6-luna',
    answers: [
      {
        type: 'score',
        name: 'engagement_farming',
        score: 3.0,
        probabilities: [
          { label: 'none', probability: 0.0 },
          { label: 'low', probability: 0.0 },
          { label: 'moderate', probability: 0.2 },
          { label: 'high', probability: 0.6 },
          { label: 'extreme', probability: 0.2 }
        ],
        confidence: 0.87
      },
      {
        type: 'score',
        name: 'ragebait',
        score: 0.2,
        confidence: 0.91
      },
      {
        type: 'score',
        name: 'repetitiveness',
        score: 0.4,
        confidence: 0.8
      },
      {
        type: 'score',
        name: 'abusive',
        score: 0.0,
        confidence: 0.95
      },
      {
        type: 'score',
        name: 'ai_slop',
        score: 2.0,
        confidence: 0.78
      },
      {
        type: 'score',
        name: 'ai_generated',
        score: 3.4,
        probabilities: [
          { label: 'none', probability: 0.0 },
          { label: 'low', probability: 0.0 },
          { label: 'moderate', probability: 0.0 },
          { label: 'high', probability: 0.6 },
          { label: 'extreme', probability: 0.4 }
        ],
        confidence: 0.84
      }
    ],
    usage: {
      input_tokens: 1000,
      input_tokens_details: { cached_tokens: 800, cache_write_tokens: 0 },
      output_tokens: 0,
      total_tokens: 1000
    }
  };

  const parsed = scoring.parseOpenAIDecisionResponse(apiResp, 80);
  // EF = 0.2*50 + 0.6*75 + 0.2*100 = 75
  assert.equal(parsed.engagement_farming, 75);
  // RB = 0.2/4*100 = 5
  assert.equal(parsed.ragebait, 5);
  // REP = 10 blended with 80% similarity -> 56
  assert.equal(parsed.repetitiveness, 56);
  // SLOP = 2.0/4*100 = 50
  assert.equal(parsed.ai_slop, 50);
  // AIG = 0.6*75 + 0.4*100 = 85
  assert.equal(parsed.ai_generated, 85);
  assert.match(parsed.reason, /OpenAI Decision: high AI-generated \(84% conf\)/);

  const usage = scoring.extractGeminiUsage(apiResp, 'gpt-6-luna', constants.GEMINI_MODEL_PRICING);
  assert.equal(usage.inputTokens, 1000);
  assert.equal(usage.cachedInputTokens, 800);
  assert.equal(usage.outputTokens, 0);
  // 200 uncached @ $0.10/1M + 800 cached @ $0.01/1M = 0.00002 + 0.000008 = 0.000028
  assert.ok(Math.abs(usage.estimatedCostUsd - 0.000028) < 1e-9);
});

test('AI or Not text detection parses v2 report confidence, word count, cost, and cache keys', () => {
  const k1 = scoring.buildAiOrNotCacheKey('Hello   world from X!');
  const k2 = scoring.buildAiOrNotCacheKey('Hello world from X!');
  const k3 = scoring.buildAiOrNotCacheKey('Different post text');
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.match(k1, /^aiornot::text::/);

  const aiResp = scoring.parseAiOrNotResponse(
    {
      id: 'req-123',
      report: {
        ai_generated: {
          verdict: 'ai',
          ai: { is_detected: true, confidence: 0.946 },
          human: { is_detected: false, confidence: 0.054 }
        }
      },
      metadata: { word_count: 200, character_count: 1100 }
    },
    '',
    constants.AIORNOT_PRICE_PER_MILLION_WORDS
  );
  assert.equal(aiResp.score, 95);
  assert.equal(aiResp.verdict, 'ai');
  assert.equal(aiResp.wordCount, 200);
  // 200 / 1,000,000 * $5.00 = $0.001
  assert.ok(Math.abs(aiResp.estimatedCostUsd - 0.001) < 1e-9);

  // Human confidence fallback when ai.confidence is omitted
  const humanResp = scoring.parseAiOrNotResponse(
    {
      report: {
        ai_generated: {
          verdict: 'human',
          human: { is_detected: true, confidence: 0.92 }
        }
      }
    },
    'one two three four five',
    5.0
  );
  assert.equal(humanResp.score, 8);
  assert.equal(humanResp.verdict, 'human');
  assert.equal(humanResp.wordCount, 5);

  // Official v2/text/sync report.ai_text shape (confidence + is_detected directly on ai_text)
  const v2AiTextResp = scoring.parseAiOrNotResponse(
    {
      id: 'req-v2',
      report: {
        ai_text: {
          confidence: 0.95,
          is_detected: true
        }
      },
      metadata: { word_count: 150, character_count: 750 }
    },
    '',
    5.0
  );
  assert.equal(v2AiTextResp.score, 95);
  assert.equal(v2AiTextResp.verdict, 'ai');
  assert.equal(v2AiTextResp.wordCount, 150);

  const v2HumanTextResp = scoring.parseAiOrNotResponse(
    {
      report: {
        ai_text: {
          confidence: 0.04,
          is_detected: false
        }
      }
    },
    'short sample text',
    5.0
  );
  assert.equal(v2HumanTextResp.score, 4);
  assert.equal(v2HumanTextResp.verdict, 'human');

  assert.throws(
    () => scoring.parseAiOrNotResponse({ detail: 'Invalid API key' }),
    /Invalid API key/
  );
});

test('Pangram v4 text detection parses fraction_ai/ai_assisted/human, word count, cost, and cache keys', () => {
  const k1 = scoring.buildPangramCacheKey('Hello   world from X!', 'pangram-4');
  const k2 = scoring.buildPangramCacheKey('Hello world from X!', 'pangram-4');
  const k3 = scoring.buildPangramCacheKey('Different post text', 'pangram-4');
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
  assert.match(k1, /^pangram::pangram-4::/);

  const aiResp = scoring.parsePangramResponse(
    {
      stage: 'STAGE_SUCCESS',
      version: '4.0',
      headline: 'AI Detected',
      prediction_short: 'AI',
      fraction_ai: 0.8,
      fraction_ai_assisted: 0.2,
      fraction_human: 0.0,
      windows: [
        { word_count: 120, ai_assistance_score: 0.96, is_humanized: true },
        { word_count: 80, ai_assistance_score: 0.55, is_humanized: false }
      ]
    },
    '',
    constants.PANGRAM_PRICE_PER_100_WORDS
  );
  // (0.8 + 0.5*0.2) * 100 = 90
  assert.equal(aiResp.score, 90);
  assert.equal(aiResp.headline, 'AI Detected');
  assert.equal(aiResp.isHumanized, true);
  assert.equal(aiResp.wordCount, 200);
  // 200 / 100 * $0.05 = $0.10
  assert.ok(Math.abs(aiResp.estimatedCostUsd - 0.1) < 1e-9);

  const humanResp = scoring.parsePangramResponse(
    {
      stage: 'STAGE_SUCCESS',
      headline: 'Human Written',
      fraction_ai: 0.0,
      fraction_ai_assisted: 0.0,
      fraction_human: 1.0,
      windows: [{ word_count: 50, ai_assistance_score: 0.02, is_humanized: false }]
    },
    '',
    0.05
  );
  assert.equal(humanResp.score, 0);
  assert.equal(humanResp.wordCount, 50);
  assert.ok(Math.abs(humanResp.estimatedCostUsd - 0.025) < 1e-9);

  assert.throws(
    () => scoring.parsePangramResponse({ stage: 'STAGE_FAILED', error: 'Quota exceeded' }),
    /Quota exceeded/
  );
});
