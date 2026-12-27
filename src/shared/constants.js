(function (root) {
  'use strict';

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    enableX: true,
    enableFacebook: true,
    modelBackend: 'auto', // 'auto' | 'decision_model' | 'prompt_api'
    showBadges: true,
    highlightPosts: true,
    highlightThreshold: 45,
    autoDismissEnabled: false,
    autoDismissDelayMs: 1500,
    engagementFarmingThreshold: 75,
    ragebaitThreshold: 75,
    abusiveThreshold: 75,
    skipDetailFocalPost: true,
    skipPromotedPosts: false,
    dimRepetitivePosts: true,
    repetitivenessHighlightThreshold: 55
  });

  const DEFAULT_STATS = Object.freeze({
    analyzed: 0,
    highlighted: 0,
    autoDismissed: 0,
    manualDismissed: 0
  });

  const MESSAGE_TYPES = Object.freeze({
    CHECK_AI_STATUS: 'NANOX_CHECK_AI_STATUS',
    ANALYZE_POST: 'NANOX_ANALYZE_POST',
    RESET_SESSION: 'NANOX_RESET_SESSION',
    GET_SETTINGS: 'NANOX_GET_SETTINGS',
    UPDATE_SETTINGS: 'NANOX_UPDATE_SETTINGS',
    INCREMENT_STAT: 'NANOX_INCREMENT_STAT',
    GET_STATS: 'NANOX_GET_STATS',
    RESET_STATS: 'NANOX_RESET_STATS',
    CLEAR_CACHE: 'NANOX_CLEAR_CACHE'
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
      reason: {
        type: 'string'
      }
    },
    required: ['engagement_farming', 'ragebait', 'repetitiveness', 'abusive', 'reason'],
    additionalProperties: false
  });

  const SYSTEM_PROMPT = [
    'You are a fast, calibrated social-media content classifier running on-device.',
    'Given a social media post (from X/Twitter or Facebook) and optional similarity context from recent posts in the same feed, rate the post on four dimensions from 0 to 100 (integer):',
    '1. engagement_farming (0-100): Manufactured engagement tactics — clickbait hooks, "like/repost/share if you agree", "comment X and I will DM you", "type AMEN", fake trivia/obvious wrong answers to bait corrections, AI-slop sympathy bait, giveaway/follow-back bait, sensationalist thread-bait ("1/ 🧵"), recycled viral prompts, or pure reply-bait questions.',
    '2. ragebait (0-100): Deliberately inflammatory, polarizing, bad-faith, or outrage-maximizing framing designed to provoke anger, tribal pile-ons, or heated arguments rather than inform or entertain.',
    '3. repetitiveness (0-100): Recycled meme templates, overused social clichés ("Read that again", "Unpopular opinion:", "Nobody talks about this"), boilerplate spam, OR high similarity to another post already seen in the current feed.',
    '4. abusive (0-100): Personal attacks, harassment, bullying, slurs, hate speech, threats, dehumanizing language, or targeted cruelty directed at individuals or groups.',
    'Calibration guidelines:',
    '- 0-25: Normal, genuine, informative, personal, or organic post.',
    '- 26-49: Mildly derivative, opinionated, snarky, or attention-seeking, but not overtly manipulative or abusive.',
    '- 50-74: Clear signs of engagement bait, provocative framing, recycled format, or harsh personal insults.',
    '- 75-100: Blatant, unmistakable engagement farming, ragebait, repetitive spam, or severe harassment/abuse/hate speech.',
    '- Do NOT confuse legitimate news, earnest debate, technical announcements, or genuine personal updates with ragebait, engagement farming, or abuse.',
    'Respond ONLY with a valid JSON object matching: {"engagement_farming": <0-100>, "ragebait": <0-100>, "repetitiveness": <0-100>, "abusive": <0-100>, "reason": "<brief 5-14 word explanation>"}'
  ].join('\n');

  const FEW_SHOT_PROMPTS = Object.freeze([
    {
      role: 'user',
      content: 'Author: @growthguru\nPost: "I spent 100 hours building the ultimate AI cheat sheet. Like, bookmark, and reply \'AI\' and I\'ll DM it to you for free! 🧵👇"\nFeed similarity: 0%'
    },
    {
      role: 'assistant',
      content: '{"engagement_farming":95,"ragebait":5,"repetitiveness":80,"abusive":0,"reason":"Classic reply-and-DM giveaway bait using a recycled thread template."}'
    },
    {
      role: 'user',
      content: 'Author: @hot_take_daily\nPost: "People who still drink tap water are genuinely low IQ sheep. Cry about it in the replies."\nFeed similarity: 0%'
    },
    {
      role: 'assistant',
      content: '{"engagement_farming":65,"ragebait":94,"repetitiveness":45,"abusive":45,"reason":"Insulting provocation explicitly inviting angry replies."}'
    },
    {
      role: 'user',
      content: 'Author: @devnotes\nPost: "Just shipped v2.4 of our open-source parser. Cut memory usage by 38% by switching to a flat arena allocator. Changelog in the repo."\nFeed similarity: 0%'
    },
    {
      role: 'assistant',
      content: '{"engagement_farming":8,"ragebait":2,"repetitiveness":10,"abusive":0,"reason":"Straightforward technical update with concrete details."}'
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
    DEFAULT_SETTINGS,
    DEFAULT_STATS,
    MESSAGE_TYPES,
    RESPONSE_JSON_SCHEMA,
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
