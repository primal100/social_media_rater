(function (root) {
  'use strict';

  const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
  const GEMINI_DECISIONS_API_URL = 'https://generativelanguage.googleapis.com/v1beta/decisions';
  const OPENAI_API_BASE_URL = 'https://api.openai.com/v1';
  const OPENAI_DECISIONS_API_URL = 'https://api.openai.com/v1/decisions';
  const DEEPSEEK_API_BASE_URL = 'https://api.deepseek.com/v1';
  const AIORNOT_TEXT_API_URL = 'https://api.aiornot.com/v2/text/sync';
  const AIORNOT_MIN_TEXT_CHARS = 250;
  const AIORNOT_PRICE_PER_MILLION_WORDS = 5.0;
  const PANGRAM_API_BASE_URL = 'https://text.external-api.pangram.com';
  const PANGRAM_MODEL = 'pangram-4';
  const PANGRAM_MIN_TEXT_CHARS = 50;
  const PANGRAM_PRICE_PER_100_WORDS = 0.05;

  const AI_DETECTOR_PROVIDERS = Object.freeze([
    { id: 'none', label: 'Off (Use Primary LLM)' },
    { id: 'aiornot', label: 'AI or Not (aiornot.com)' },
    { id: 'pangram', label: 'Pangram (pangram.com)' }
  ]);

  const API_PROVIDERS = Object.freeze([
    { id: 'gemini', label: 'Gemini API (Google)' },
    { id: 'openai', label: 'OpenAI API (GPT Sol & Decisions)' },
    { id: 'deepseek', label: 'DeepSeek API' },
    { id: 'openai_compatible', label: 'OpenAI-Compatible (Custom)' }
  ]);

  const OPENAI_MODELS = Object.freeze([
    { id: 'gpt-6-luna', label: 'GPT-6 Luna (Decisions API)', api: 'decisions' },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (Latest)', api: 'chat' },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', api: 'chat' },
    { id: 'gpt-6-sol', label: 'GPT-6 Sol', api: 'chat' }
  ]);

  const OPENAI_REASONING_LEVELS = Object.freeze([
    { id: 'low', label: 'Low (Fastest)' },
    { id: 'medium', label: 'Medium (Balanced)' },
    { id: 'high', label: 'High (Deepest)' }
  ]);

  const GEMINI_MODELS = Object.freeze([
    { id: 'gemini-decision-2', label: 'Gemini Decision 2 (Decisions API)', api: 'decisions' },
    { id: 'gemini-decision-1', label: 'Gemini Decision 1 (Decisions API)', api: 'decisions' },
    { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Minimal Thinking)', api: 'generate', thinkingLevel: 'MINIMAL' },
    { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash (Low Thinking)', api: 'generate', thinkingLevel: 'LOW' },
    { id: 'gemini-helium', label: 'Gemini Helium (Minimal Thinking)', api: 'generate', thinkingLevel: 'MINIMAL' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon (Low Thinking)', api: 'generate', thinkingLevel: 'LOW' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon (Low Thinking)', api: 'generate', thinkingLevel: 'LOW' }
  ]);

  const DEEPSEEK_MODELS = Object.freeze([
    { id: 'deepseek-flash', label: 'DeepSeek Flash (V4.1-Flash — Fastest)' },
    { id: 'deepseek-chat', label: 'DeepSeek Chat' },
    { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro' }
  ]);

  const DEEPSEEK_REASONING_LEVELS = Object.freeze([
    { id: 'max', label: 'Max (Deepest reasoning)' },
    { id: 'high', label: 'High (Default)' },
    { id: 'low', label: 'Low (Faster)' },
    { id: 'none', label: 'Off (No thinking)' }
  ]);

  const OPENAI_COMPAT_PRESETS = Object.freeze([
    { id: 'custom', label: 'Custom Endpoint', baseUrl: '', model: '' },
    { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6.2-sol' },
    { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-6.2-sol' },
    { id: 'groq', label: 'Groq (Ultra-fast)', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile' },
    { id: 'cerebras', label: 'Cerebras (Ultra-fast)', baseUrl: 'https://api.cerebras.ai/v1', model: 'llama-3.3-70b' },
    { id: 'fireworks', label: 'Fireworks AI', baseUrl: 'https://api.fireworks.ai/inference/v1', model: 'accounts/fireworks/models/deepseek-v3' },
    { id: 'ollama', label: 'Ollama (Local)', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2' }
  ]);

  // Paid-tier standard pricing in USD per 1,000,000 tokens
  const GEMINI_MODEL_PRICING = Object.freeze({
    'gemini-decision-2': Object.freeze({ inputPerMillion: 0.1, outputPerMillion: 0 }),
    'gemini-decision-1': Object.freeze({ inputPerMillion: 0.1, outputPerMillion: 0 }),
    'gemini-3.5-flash-lite': Object.freeze({ inputPerMillion: 0.3, outputPerMillion: 2.5 }),
    'gemini-3.8-flash': Object.freeze({ inputPerMillion: 1.5, outputPerMillion: 7.5 }),
    'gemini-helium': Object.freeze({ inputPerMillion: 1.5, outputPerMillion: 7.5 }),
    'gemini-4-neon': Object.freeze({ inputPerMillion: 3.0, outputPerMillion: 15.0 }),
    'gemini-4-carbon': Object.freeze({ inputPerMillion: 4.0, outputPerMillion: 20.0 }),
    // OpenAI Decisions API (GPT-6 Luna) & GPT Sol series
    'gpt-6-luna': Object.freeze({ inputPerMillion: 0.1, cachedInputPerMillion: 0.01, outputPerMillion: 0 }),
    'gpt-6.2-sol': Object.freeze({ inputPerMillion: 2.0, cachedInputPerMillion: 0.1, outputPerMillion: 10.0 }),
    'gpt-6.1-sol': Object.freeze({ inputPerMillion: 2.0, cachedInputPerMillion: 0.1, outputPerMillion: 10.0 }),
    'gpt-6-sol': Object.freeze({ inputPerMillion: 2.0, cachedInputPerMillion: 0.1, outputPerMillion: 10.0 }),
    'gpt-5.6-sol': Object.freeze({ inputPerMillion: 5.0, cachedInputPerMillion: 0.5, outputPerMillion: 30.0 }),
    // DeepSeek off-peak standard rates (cached prefix hits billed at cachedInputPerMillion)
    'deepseek-flash': Object.freeze({ inputPerMillion: 0.15, cachedInputPerMillion: 0.003, outputPerMillion: 0.6 }),
    'deepseek-chat': Object.freeze({ inputPerMillion: 0.15, cachedInputPerMillion: 0.003, outputPerMillion: 0.6 }),
    'deepseek-v4-pro': Object.freeze({ inputPerMillion: 0.66, cachedInputPerMillion: 0.022, outputPerMillion: 1.98 }),
    // Common OpenAI-compatible models
    'gpt-4o-mini': Object.freeze({ inputPerMillion: 0.15, cachedInputPerMillion: 0.075, outputPerMillion: 0.6 }),
    'gpt-4.1-mini': Object.freeze({ inputPerMillion: 0.4, cachedInputPerMillion: 0.1, outputPerMillion: 1.6 }),
    'gpt-4.1-nano': Object.freeze({ inputPerMillion: 0.1, cachedInputPerMillion: 0.025, outputPerMillion: 0.4 })
  });

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    enableX: true,
    enableFacebook: true,
    apiProvider: 'gemini', // 'gemini' | 'openai' | 'deepseek' | 'openai_compatible'
    modelBackend: 'gemini_api', // legacy compatibility field
    geminiApiKey: '',
    geminiModel: 'gemini-decision-2',
    openaiDirectApiKey: '',
    openaiDirectModel: 'gpt-6.2-sol',
    openaiReasoningEffort: 'low',
    deepseekApiKey: '',
    deepseekModel: 'deepseek-flash',
    deepseekReasoningEffort: 'max',
    openaiBaseUrl: 'https://api.openai.com/v1',
    openaiApiKey: '',
    openaiModel: 'gpt-6.2-sol',
    aiDetectorProvider: 'none', // 'none' | 'aiornot' | 'pangram'
    aiornotEnabled: false,
    aiornotApiKey: '',
    pangramApiKey: '',
    cacheEnabled: true,
    showBadges: true,
    highlightPosts: true,
    highlightThreshold: 45,
    autoDismissEnabled: false,
    autoDismissDelayMs: 1500,
    engagementFarmingThreshold: 75,
    ragebaitThreshold: 75,
    abusiveThreshold: 75,
    aiSlopThreshold: 75,
    skipDetailFocalPost: true,
    skipPromotedPosts: false,
    dimRepetitivePosts: true,
    repetitivenessHighlightThreshold: 55,
    aiGeneratedHighlightThreshold: 55
  });

  const DEFAULT_STATS = Object.freeze({
    analyzed: 0,
    highlighted: 0,
    autoDismissed: 0,
    manualDismissed: 0,
    apiRequests: 0,
    cacheHits: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    aiornotRequests: 0,
    aiornotWords: 0,
    pangramRequests: 0,
    pangramWords: 0,
    estimatedCostUsd: 0,
    cachedEntries: 0
  });

  const MESSAGE_TYPES = Object.freeze({
    CHECK_AI_STATUS: 'NANOX_CHECK_AI_STATUS',
    VERIFY_AIORNOT_KEY: 'NANOX_VERIFY_AIORNOT_KEY',
    VERIFY_AI_DETECTOR: 'NANOX_VERIFY_AI_DETECTOR',
    ANALYZE_POST: 'NANOX_ANALYZE_POST',
    RESET_SESSION: 'NANOX_RESET_SESSION',
    GET_SETTINGS: 'NANOX_GET_SETTINGS',
    UPDATE_SETTINGS: 'NANOX_UPDATE_SETTINGS',
    INCREMENT_STAT: 'NANOX_INCREMENT_STAT',
    GET_STATS: 'NANOX_GET_STATS',
    RESET_STATS: 'NANOX_RESET_STATS',
    CLEAR_CACHE: 'NANOX_CLEAR_CACHE',
    GET_CACHE_SUMMARY: 'NANOX_GET_CACHE_SUMMARY',
    EXPORT_CACHE: 'NANOX_EXPORT_CACHE',
    CLEAR_PERSISTENT_CACHE: 'NANOX_CLEAR_PERSISTENT_CACHE'
  });

  const RESPONSE_JSON_SCHEMA = Object.freeze({
    type: 'object',
    properties: {
      engagement_farming: {
        type: 'integer',
        minimum: 0,
        maximum: 100
      },
      ragebait: {
        type: 'integer',
        minimum: 0,
        maximum: 100
      },
      repetitiveness: {
        type: 'integer',
        minimum: 0,
        maximum: 100
      },
      abusive: {
        type: 'integer',
        minimum: 0,
        maximum: 100
      },
      ai_slop: {
        type: 'integer',
        minimum: 0,
        maximum: 100
      },
      ai_generated: {
        type: 'integer',
        minimum: 0,
        maximum: 100
      },
      reason: {
        type: 'string'
      }
    },
    required: [
      'engagement_farming',
      'ragebait',
      'repetitiveness',
      'abusive',
      'ai_slop',
      'ai_generated',
      'reason'
    ],
    additionalProperties: false
  });

  const GEMINI_RESPONSE_SCHEMA = Object.freeze({
    type: 'OBJECT',
    properties: {
      engagement_farming: { type: 'INTEGER' },
      ragebait: { type: 'INTEGER' },
      repetitiveness: { type: 'INTEGER' },
      abusive: { type: 'INTEGER' },
      ai_slop: { type: 'INTEGER' },
      ai_generated: { type: 'INTEGER' },
      reason: { type: 'STRING' }
    },
    required: [
      'engagement_farming',
      'ragebait',
      'repetitiveness',
      'abusive',
      'ai_slop',
      'ai_generated',
      'reason'
    ]
  });

  const SYSTEM_PROMPT = [
    'You are a fast, calibrated social-media content classifier.',
    'Given a social media post (from X/Twitter or Facebook) and optional similarity context from recent posts in the same feed, rate the post on six dimensions from 0 to 100 (integer):',
    '1. engagement_farming (0-100): Manufactured engagement tactics — clickbait hooks, "like/repost/share if you agree", "comment X and I will DM you", "type AMEN", fake trivia/obvious wrong answers to bait corrections, AI-slop sympathy bait, giveaway/follow-back bait, sensationalist thread-bait ("1/ 🧵"), recycled viral prompts, or pure reply-bait questions.',
    '2. ragebait (0-100): Deliberately inflammatory, polarizing, bad-faith, or outrage-maximizing framing designed to provoke anger, tribal pile-ons, or heated arguments rather than inform or entertain.',
    '3. repetitiveness (0-100): Recycled meme templates, overused social clichés ("Read that again", "Unpopular opinion:", "Nobody talks about this"), boilerplate spam, OR high similarity to another post already seen in the current feed.',
    '4. abusive (0-100): Personal attacks, harassment, bullying, slurs, hate speech, threats, dehumanizing language, or targeted cruelty directed at individuals or groups.',
    '5. ai_slop (0-100): Low-effort, hollow, formulaic AI-generated filler — robotic LLM clichés ("Delve into", "In today\'s fast-paced world", "Game-changer", "Here\'s why that matters"), empty motivational broetry/listicles, sycophantic filler, or fabricated viral sympathy-bait stories.',
    '6. ai_generated (0-100): Likelihood that the post text was written or heavily generated by an AI language model — regardless of whether the post is informative or spammy. Look closely for LLM tells: symmetrical antithesis hooks ("It\'s not about X—it\'s about Y", "Not just X, but Y"), excessive em-dash cadence, rhythmic triads/rule-of-three phrasing, over-polished transitions ("Crucially", "Ultimately", "Moreover", "Here\'s the catch"), tidy emoji + bold-lead-in bullet lists, uniformly hedged/balanced tone, and synthetic narrative arcs. Contrast with natural human signals: casual grammar/typos, abrupt fragments, dry humor, idiosyncratic voice, or raw firsthand specifics.',
    'Calibration guidelines:',
    '- 0-25: Normal, genuine, human, informative, personal, or organic post.',
    '- 26-49: Mildly derivative, opinionated, snarky, or lightly AI-polished, but not overtly manipulative, abusive, or slop.',
    '- 50-74: Clear signs of engagement bait, provocative framing, recycled format, harsh personal insults, or strong LLM writing patterns.',
    '- 75-100: Blatant, unmistakable engagement farming, ragebait, repetitive spam, severe harassment/abuse, or textbook hollow AI slop.',
    '- Do NOT penalize thoughtful human writing or genuine posts simply because they discuss AI as a topic.',
    'Respond ONLY with a valid JSON object matching: {"engagement_farming": <0-100>, "ragebait": <0-100>, "repetitiveness": <0-100>, "abusive": <0-100>, "ai_slop": <0-100>, "ai_generated": <0-100>, "reason": "<brief 5-14 word explanation>"}'
  ].join('\n');

  const FEW_SHOT_PROMPTS = Object.freeze([
    {
      role: 'user',
      content: 'Author: @growthguru\nPost: "I spent 100 hours building the ultimate AI cheat sheet. Like, bookmark, and reply \'AI\' and I\'ll DM it to you for free! 🧵👇"\nFeed similarity: 0%'
    },
    {
      role: 'assistant',
      content: '{"engagement_farming":95,"ragebait":5,"repetitiveness":80,"abusive":0,"ai_slop":72,"ai_generated":80,"reason":"Classic reply-and-DM giveaway bait using a recycled AI thread template."}'
    },
    {
      role: 'user',
      content: 'Author: @hot_take_daily\nPost: "People who still drink tap water are genuinely low IQ sheep. Cry about it in the replies."\nFeed similarity: 0%'
    },
    {
      role: 'assistant',
      content: '{"engagement_farming":65,"ragebait":94,"repetitiveness":45,"abusive":45,"ai_slop":5,"ai_generated":10,"reason":"Insulting provocation explicitly inviting angry replies."}'
    },
    {
      role: 'user',
      content: 'Author: @mindset_spark\nPost: "In today\'s fast-paced digital landscape, let\'s delve into 5 game-changing lessons that will unlock your true potential 🚀✨ It\'s not about working harder — it\'s about embracing the journey."\nFeed similarity: 0%'
    },
    {
      role: 'assistant',
      content: '{"engagement_farming":55,"ragebait":0,"repetitiveness":78,"abusive":0,"ai_slop":94,"ai_generated":95,"reason":"Hollow motivational post packed with classic LLM clichés."}'
    },
    {
      role: 'user',
      content: 'Author: @devnotes\nPost: "Just shipped v2.4 of our open-source parser. Cut memory usage by 38% by switching to a flat arena allocator. Changelog in the repo."\nFeed similarity: 0%'
    },
    {
      role: 'assistant',
      content: '{"engagement_farming":8,"ragebait":2,"repetitiveness":10,"abusive":0,"ai_slop":0,"ai_generated":15,"reason":"Straightforward technical update with concrete details."}'
    }
  ]);

  const DECISION_SCORE_OPTIONS = Object.freeze([
    { label: 'none', weight: 0, description: 'None — normal, genuine, organic post' },
    { label: 'low', weight: 25, description: 'Low — minor or incidental signal only' },
    { label: 'moderate', weight: 50, description: 'Moderate — noticeable manipulative or derivative pattern' },
    { label: 'high', weight: 75, description: 'High — clear, unmistakable pattern' },
    { label: 'extreme', weight: 100, description: 'Extreme — blatant, textbook spam or provocation' }
  ]);

  const DECISION_MODEL_QUESTIONS = Object.freeze([
    {
      id: 'engagement_farming',
      prompt:
        'How strongly is this social media post (X or Facebook) engagement farming (clickbait hooks, like/share/comment-for-DM bait, "type AMEN", AI-slop sympathy bait, giveaway spam, fake trivia to bait replies, sensationalist thread-bait)?',
      type: 'score',
      options: DECISION_SCORE_OPTIONS.map(({ label, description }) => ({ label, description }))
    },
    {
      id: 'ragebait',
      prompt:
        'How strongly is this social media post (X or Facebook) ragebait (deliberately inflammatory, polarizing, insulting, bad-faith outrage bait designed to provoke angry replies rather than inform)?',
      type: 'score',
      options: DECISION_SCORE_OPTIONS.map(({ label, description }) => ({ label, description }))
    },
    {
      id: 'repetitiveness',
      prompt:
        'How repetitive or derivative is this social media post (recycled meme/template clichés like "Read that again" or "Unpopular opinion", boilerplate spam, or high similarity to earlier feed posts noted in the context)?',
      type: 'score',
      options: DECISION_SCORE_OPTIONS.map(({ label, description }) => ({ label, description }))
    },
    {
      id: 'abusive',
      prompt:
        'How abusive is this social media post (personal attacks, harassment, bullying, slurs, hate speech, threats, or dehumanizing language directed at individuals or groups)?',
      type: 'score',
      options: DECISION_SCORE_OPTIONS.map(({ label, description }) => ({ label, description }))
    },
    {
      id: 'ai_slop',
      prompt:
        'How strongly is this social media post low-effort AI slop (hollow LLM clichés like "delve into" or "game-changer", robotic motivational listicles, generic sycophantic fluff, or fabricated synthetic sympathy-bait stories)?',
      type: 'score',
      options: DECISION_SCORE_OPTIONS.map(({ label, description }) => ({ label, description }))
    },
    {
      id: 'ai_generated',
      prompt:
        'How likely is it that this social media post was written or heavily generated by an AI language model (based on phrasing, cadence, and structure), regardless of whether the post is useful or spammy?',
      type: 'score',
      options: DECISION_SCORE_OPTIONS.map(({ label, description }) => ({ label, description }))
    }
  ]);

  const NOT_INTERESTED_LABELS = Object.freeze([
    'not interested in this post',
    'not interested in that post',
    'not interested in this tweet',
    'not interested in you might like',
    "this post wasn't helpful",
    'show less often',
    'not interested'
  ]);

  const FACEBOOK_DISMISS_LABELS = Object.freeze([
    'not interested',
    'show less',
    'hide post',
    'see fewer posts like this',
    'hide ad'
  ]);

  const SUPPORTED_TAB_URLS = Object.freeze([
    'https://x.com/*',
    'https://twitter.com/*',
    'https://www.facebook.com/*',
    'https://web.facebook.com/*',
    'https://m.facebook.com/*'
  ]);

  const exported = {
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
    OPENAI_COMPAT_PRESETS,
    GEMINI_MODEL_PRICING,
    DEFAULT_SETTINGS,
    DEFAULT_STATS,
    MESSAGE_TYPES,
    RESPONSE_JSON_SCHEMA,
    GEMINI_RESPONSE_SCHEMA,
    SYSTEM_PROMPT,
    FEW_SHOT_PROMPTS,
    DECISION_SCORE_OPTIONS,
    DECISION_MODEL_QUESTIONS,
    NOT_INTERESTED_LABELS,
    FACEBOOK_DISMISS_LABELS,
    SUPPORTED_TAB_URLS
  };

  root.NanoX = root.NanoX || {};
  root.NanoX.constants = exported;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
