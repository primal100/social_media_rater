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
