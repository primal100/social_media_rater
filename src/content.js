(function () {
  'use strict';

  const {
    DEFAULT_SETTINGS,
    MESSAGE_TYPES,
    NOT_INTERESTED_LABELS,
    FACEBOOK_DISMISS_LABELS
  } = globalThis.NanoX.constants;
  const {
    findMostSimilarRecentPost,
    evaluateDecision,
    getDismissLabelPriority,
    detectChromeInfo,
    buildSetupGuidance
  } = globalThis.NanoX.scoring;

  const MAX_CACHE_ENTRIES = 500;
  const MAX_RECENT_POSTS = 30;
  const MENU_WAIT_TIMEOUT_MS = 1800;
  const DISMISS_COOLDOWN_MS = 500;

  function detectPlatform() {
    const host = (window.location.hostname || '').toLowerCase();
    if (/(^|\.)facebook\.com$/.test(host)) return 'facebook';
    if (/(^|\.)(x|twitter)\.com$/.test(host)) return 'x';
    return null;
  }

  const PLATFORM = detectPlatform();
  if (!PLATFORM) return;

  let settings = { ...DEFAULT_SETTINGS };
  let aiReadyState = 'unknown'; // 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unknown'
  let setupToastShown = false;

  // postId -> { scores, model, timestamp, feedSimilarity }
  const scoreCache = new Map();
  // postId -> Promise (in-flight analysis)
  const inFlightRequests = new Map();
  // Rolling feed window for repetitiveness comparison
  const recentPosts = [];
  // Tracking auto-dismiss lifecycle per postId
  const dismissedPostIds = new Set();
  const cancelledPostIds = new Set();
  const dismissUnavailablePostIds = new Set();
  const pendingAutoDismissTimers = new Map();

  // Track observed and already-hydrated post elements
  const observedElements = new WeakSet();
  const hydratedElements = new WeakSet();
  // Map of active post element -> postData for live settings re-evaluation
  const elementPostMap = new WeakMap();

  // Serialized queue for clicking "..." -> dismiss item
  let dismissQueue = Promise.resolve();

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function simpleHash(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'h_' + (h >>> 0).toString(36);
  }

  function isPlatformEnabled() {
    if (!settings.enabled) return false;
    if (PLATFORM === 'facebook') return Boolean(settings.enableFacebook);
    return Boolean(settings.enableX);
  }

  function sendMessageAsync(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(response || { ok: false, error: 'Empty response from background.' });
        });
      } catch (err) {
        resolve({ ok: false, error: err?.message || String(err) });
      }
    });
  }

  function incrementStat(deltas) {
    sendMessageAsync({
      type: MESSAGE_TYPES.INCREMENT_STAT,
      payload: deltas
    });
  }

  function setCacheEntry(postId, value) {
    if (scoreCache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = scoreCache.keys().next().value;
      if (oldestKey !== undefined) scoreCache.delete(oldestKey);
    }
    scoreCache.set(postId, value);
  }

  function recordRecentPost(postId, author, text, tokens) {
    if (!text || tokens.length === 0) return;
    if (recentPosts.some((p) => p.postId === postId)) return;
    recentPosts.push({ postId, author, text, tokens });
    if (recentPosts.length > MAX_RECENT_POSTS) {
      recentPosts.shift();
    }
  }

  // =========================================================================
  // Platform Adapters (X / Twitter & Facebook)
  // =========================================================================

  function isXPostArticle(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (!el.matches('article')) return false;
    if (el.closest('[role="dialog"]')) return false;
    if (el.parentElement && el.parentElement.closest('article')) return false;
    return true;
  }

  const xAdapter = {
    name: 'X',
    dismissLabels: NOT_INTERESTED_LABELS,
    dismissButtonText: 'Not interested',
    dismissButtonTooltip: 'Click "..." and choose "Not interested in this post"',
    dismissedStatusText: 'Marked "Not interested"',
    dismissUnavailableText: 'No "Not interested" option',

    findPostElements(rootNode) {
      if (!rootNode || rootNode.nodeType !== Node.ELEMENT_NODE) return [];
      const results = [];
      if (isXPostArticle(rootNode)) {
        results.push(rootNode);
      }
      const nested = rootNode.querySelectorAll('article');
      for (const el of nested) {
        if (isXPostArticle(el)) {
          results.push(el);
        }
      }
      return results;
    },

    findAllVisiblePosts() {
      return Array.from(document.querySelectorAll('article')).filter(isXPostArticle);
    },

    findEnclosingPost(node) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
      let cur = node.closest('article');
      while (cur && cur.parentElement && cur.parentElement.closest('article')) {
        cur = cur.parentElement.closest('article');
      }
      return isXPostArticle(cur) ? cur : null;
    },

    findMenuButton(article) {
      return (
        article.querySelector('[data-testid="caret"]') ||
        article.querySelector('button[aria-label="More"]') ||
        article.querySelector('button[aria-label*="More" i]')
      );
    },

    findOpenMenuItems() {
      const items = document.querySelectorAll(
        '[role="menu"] [role="menuitem"], [data-testid="Dropdown"] [role="menuitem"], [role="menu"] button'
      );
      return Array.from(items).filter((el) => el.offsetParent !== null);
    },

    extractPostData(article) {
      let author = '';
      const userNameEl = article.querySelector('[data-testid="User-Name"]');
      if (userNameEl) {
        const handleMatch = (userNameEl.textContent || '').match(/@[A-Za-z0-9_]+/);
        author = handleMatch ? handleMatch[0] : (userNameEl.textContent || '').trim().slice(0, 50);
      }
      if (!author) {
        for (const link of article.querySelectorAll('a[href^="/"]')) {
          const t = (link.textContent || '').trim();
          if (/^@[A-Za-z0-9_]+$/.test(t)) {
            author = t;
            break;
          }
        }
      }
      if (!author) {
        const followBtn = article.querySelector('button[aria-label^="Follow @"]');
        if (followBtn) {
          const m = (followBtn.getAttribute('aria-label') || '').match(/@[A-Za-z0-9_]+/);
          if (m) author = m[0];
        }
      }

      let tweetTextNodes = Array.from(article.querySelectorAll('[data-testid="tweetText"]'));
      if (tweetTextNodes.length === 0) {
        // Newer X web frontend uses semantic <div lang="..." dir="auto"> without data-testid
        const langNodes = Array.from(article.querySelectorAll('div[lang], p[lang]')).filter(
          (el) => !el.closest('.nanox-bar, button, nav') && (el.innerText || el.textContent || '').trim().length > 0
        );
        tweetTextNodes = langNodes.filter(
          (el) => !langNodes.some((other) => other !== el && other.contains(el))
        );
      }

      let text = tweetTextNodes[0]
        ? (tweetTextNodes[0].innerText || tweetTextNodes[0].textContent || '').trim()
        : '';
      const quotedText = tweetTextNodes[1]
        ? (tweetTextNodes[1].innerText || tweetTextNodes[1].textContent || '').trim()
        : '';

      if (!text) {
        const cardEl = article.querySelector('[data-testid="card.wrapper"]');
        if (cardEl) {
          text = (cardEl.innerText || cardEl.textContent || '').trim();
        }
      }
      if (!text) {
        const altTexts = Array.from(article.querySelectorAll('img[alt]'))
          .map((img) => (img.getAttribute('alt') || '').trim())
          .filter((alt) => alt && alt.toLowerCase() !== 'image' && alt.length > 3);
        if (altTexts.length) {
          text = `[Image alt]: ${altTexts.slice(0, 2).join(' | ')}`;
        }
      }

      let statusId = null;
      const timeEl = article.querySelector('a[href*="/status/"] time');
      if (timeEl && timeEl.parentElement) {
        const href = timeEl.parentElement.getAttribute('href') || '';
        const m = href.match(/\/status\/(\d+)/);
        if (m) statusId = m[1];
      }
      if (!statusId) {
        const statusLinks = Array.from(article.querySelectorAll('a[href*="/status/"]'));
        const directLink =
          statusLinks.find((l) => /\/status\/\d+\/?$/.test(l.getAttribute('href') || '')) ||
          statusLinks[0];
        if (directLink) {
          const href = directLink.getAttribute('href') || '';
          const m = href.match(/\/status\/(\d+)/);
          if (m) statusId = m[1];
          if (!author) {
            const authorMatch = href.match(/^\/([A-Za-z0-9_]+)\/status\//);
            if (authorMatch) author = `@${authorMatch[1]}`;
          }
        }
      }

      const postId =
        statusId
          ? `x_${statusId}`
          : simpleHash(`x::${author}::${text.slice(0, 140)}::${quotedText.slice(0, 80)}`);

      const hasMedia = Boolean(
        article.querySelector(
          '[data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="card.wrapper"], [data-testid="cardPoll"], video, img[src*="pbs.twimg.com/media"], img[src*="pbs.twimg.com/ext_tw_video_thumb"], img[src*="pbs.twimg.com/card_img"]'
        )
      );

      const getMetric = (testId, ariaPattern) => {
        let el = article.querySelector(`[data-testid="${testId}"]`);
        if (!el && ariaPattern) {
          el = Array.from(article.querySelectorAll('button[aria-label]')).find((btn) =>
            ariaPattern.test(btn.getAttribute('aria-label') || '')
          );
        }
        if (!el) return '';
        const t = (el.textContent || '').trim();
        if (t) return t;
        const aria = el.getAttribute('aria-label') || '';
        const m = aria.match(/[\d,.]+[KMB]?/i);
        return m ? m[0] : '';
      };

      const metrics = {
        replies: getMetric('reply', /\brepl(?:y|ies)\b/i),
        reposts: getMetric('retweet', /\brepost/i),
        likes: getMetric('like', /\blike/i)
      };

      const focalMatch = window.location.pathname.match(/\/status\/(\d+)/);
      const isDetailFocalPost = Boolean(focalMatch && statusId && focalMatch[1] === statusId);

      let isPromoted = Boolean(article.querySelector('[data-testid="placementTracking"]'));
      if (!isPromoted) {
        for (const span of article.querySelectorAll('span')) {
          const t = (span.textContent || '').trim();
          if (t === 'Ad' || t === 'Promoted') {
            isPromoted = true;
            break;
          }
        }
      }

      return {
        platform: 'X',
        postId,
        statusId,
        author,
        text,
        quotedText,
        hasMedia,
        metrics,
        isDetailFocalPost,
        isPromoted
      };
    }
  };

  const IS_MOBILE_FACEBOOK =
    PLATFORM === 'facebook' && (window.location.hostname || '').toLowerCase() === 'm.facebook.com';

  function isFacebookNestedOrIgnored(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
    if (el.closest('[role="dialog"]')) return true;
    const ariaLabel = (el.getAttribute('aria-label') || '').trim();
    if (/^(comment|reply|write a comment|loading)/i.test(ariaLabel)) return true;
    // Top-level Facebook feed posts are never nested inside another [role="article"]
    if (el.parentElement && el.parentElement.closest('[role="article"]')) return true;
    if (IS_MOBILE_FACEBOOK && el.parentElement && el.parentElement.closest('article[data-ft]')) {
      return true;
    }
    return false;
  }

  function isInsideFacebookComment(node, postRoot) {
    if (!node || !postRoot) return false;
    let cur = node.parentElement;
    while (cur && cur !== postRoot) {
      if (cur.getAttribute('role') === 'article') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function extractFacebookPermalinkId(href) {
    if (!href) return null;
    const patterns = [
      /\/posts\/([A-Za-z0-9]+)/,
      /\/permalink\/(\d+)/,
      /[?&]story_fbid=([A-Za-z0-9]+)/,
      /\/(?:reel|videos)\/(\d+)/,
      /\/photo\/?\?[^#]*fbid=(\d+)/,
      /[?&]fbid=(\d+)/
    ];
    for (const re of patterns) {
      const m = href.match(re);
      if (m) return m[1];
    }
    return null;
  }

  const facebookAdapter = {
    name: 'Facebook',
    dismissLabels: FACEBOOK_DISMISS_LABELS,
    dismissButtonText: 'Show less / Hide',
    dismissButtonTooltip: 'Click "..." and choose "Not interested", "Show less", or "Hide post"',
    dismissedStatusText: 'Dismissed on Facebook',
    dismissUnavailableText: 'No "Show less / Hide" option',

    findPostElements(rootNode) {
      if (!rootNode || rootNode.nodeType !== Node.ELEMENT_NODE) return [];
      const candidates = new Set();

      const addCandidate = (el) => {
        if (!el || isFacebookNestedOrIgnored(el)) return;
        candidates.add(el);
      };

      if (rootNode.matches('[role="article"]')) {
        addCandidate(rootNode);
      }
      for (const el of rootNode.querySelectorAll('[role="article"]')) {
        addCandidate(el);
      }

      // Newer Facebook feed layouts sometimes put aria-posinset on the post unit without role="article"
      const checkPosInSet = (el) => {
        if (!el || el.closest('[role="dialog"]')) return;
        if (el.parentElement && el.parentElement.closest('[role="article"], [aria-posinset]')) return;
        if (el.querySelector('[role="article"]')) return;
        candidates.add(el);
      };

      if (rootNode.matches('[aria-posinset]')) {
        checkPosInSet(rootNode);
      }
      for (const el of rootNode.querySelectorAll('[role="feed"] [aria-posinset]')) {
        checkPosInSet(el);
      }

      // Mobile web (m.facebook.com) also renders feed posts as <article data-ft> or [data-tracking-duration-id]
      if (IS_MOBILE_FACEBOOK) {
        const mobileSel = 'article[data-ft], div[data-tracking-duration-id]';
        if (rootNode.matches(mobileSel)) {
          addCandidate(rootNode);
        }
        for (const el of rootNode.querySelectorAll(mobileSel)) {
          addCandidate(el);
        }
      }

      return Array.from(candidates);
    },

    findAllVisiblePosts() {
      return this.findPostElements(document.body);
    },

    findEnclosingPost(node) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
      const article = node.closest('[role="article"]');
      if (article && !isFacebookNestedOrIgnored(article)) {
        return article;
      }
      const posEl = node.closest('[role="feed"] [aria-posinset]');
      if (posEl && !posEl.closest('[role="dialog"]') && !posEl.querySelector('[role="article"]')) {
        return posEl;
      }
      if (IS_MOBILE_FACEBOOK) {
        const mobilePost = node.closest('article[data-ft], div[data-tracking-duration-id]');
        if (mobilePost && !isFacebookNestedOrIgnored(mobilePost)) {
          return mobilePost;
        }
      }
      return null;
    },

    findMenuButton(postEl) {
      const selectors = [
        '[aria-label="Actions for this post"]',
        '[role="button"][aria-label*="Actions for this"]',
        'button[aria-label*="Actions for this"]',
        '[role="button"][aria-label="More"]',
        '[role="button"][aria-label="More options"]'
      ];
      for (const sel of selectors) {
        const matches = postEl.querySelectorAll(sel);
        for (const btn of matches) {
          if (!isInsideFacebookComment(btn, postEl) && !btn.closest('.nanox-bar')) {
            return btn;
          }
        }
      }
      return null;
    },

    findOpenMenuItems() {
      const sel = IS_MOBILE_FACEBOOK
        ? '[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemradio"], [role="menu"] [role="button"], [role="dialog"] [role="button"], [role="dialog"] button'
        : '[role="menu"] [role="menuitem"], [role="menu"] [role="menuitemradio"], [role="menu"] [role="button"]';
      const items = document.querySelectorAll(sel);
      return Array.from(items).filter((el) => el.offsetParent !== null);
    },

    extractPostData(postEl) {
      // 1. Author name
      let author = '';
      const authorSelectors = [
        '[data-ad-rendering-role="profile_name"] a',
        '[data-ad-rendering-role="profile_name"]',
        'h2 a',
        'h3 a',
        'h4 a',
        'strong a',
        'h2 span',
        'h3 span'
      ];
      for (const sel of authorSelectors) {
        const el = postEl.querySelector(sel);
        if (el && !isInsideFacebookComment(el, postEl) && !el.closest('.nanox-bar')) {
          const name = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
          if (name && name.length >= 2) {
            author = name.slice(0, 60);
            break;
          }
        }
      }

      // 2. Post text & quoted/shared attachment text
      const messageNodes = Array.from(
        postEl.querySelectorAll(
          '[data-ad-preview="message"], [data-ad-comet-preview="message"], [data-ad-rendering-role="story_message"]'
        )
      ).filter((el) => !isInsideFacebookComment(el, postEl) && !el.closest('.nanox-bar'));

      let text = '';
      let quotedText = '';

      if (messageNodes.length > 0) {
        text = (messageNodes[0].innerText || messageNodes[0].textContent || '').trim();
        if (messageNodes.length > 1) {
          quotedText = (messageNodes[1].innerText || messageNodes[1].textContent || '').trim();
        }
      } else {
        // Fallback: collect dir="auto" text blocks outside comments, headings, buttons, and our own bar
        const seen = new Set();
        const chunks = [];
        for (const el of postEl.querySelectorAll('div[dir="auto"]')) {
          if (
            isInsideFacebookComment(el, postEl) ||
            el.closest('.nanox-bar, [role="button"], h1, h2, h3, h4, form')
          ) {
            continue;
          }
          // Skip container divs that wrap other dir="auto" blocks we'll also inspect
          if (el.querySelector('div[dir="auto"]')) continue;
          const chunk = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
          if (chunk.length >= 4 && !seen.has(chunk) && chunk !== author) {
            seen.add(chunk);
            chunks.push(chunk);
          }
        }
        text = chunks.slice(0, 6).join('\n');
      }

      if (!quotedText) {
        const titleEl = postEl.querySelector('[data-ad-rendering-role="title"], blockquote');
        if (titleEl && !isInsideFacebookComment(titleEl, postEl) && !titleEl.closest('.nanox-bar')) {
          const qt = (titleEl.innerText || titleEl.textContent || '').replace(/\s+/g, ' ').trim();
          if (qt && qt !== text) quotedText = qt;
        }
      }

      if (!text) {
        const altTexts = Array.from(postEl.querySelectorAll('img[alt]'))
          .filter((img) => !isInsideFacebookComment(img, postEl))
          .map((img) => (img.getAttribute('alt') || '').trim())
          .filter((alt) => alt.length > 8 && !/^may be an image/i.test(alt));
        if (altTexts.length) {
          text = `[Image alt]: ${altTexts.slice(0, 2).join(' | ')}`;
        }
      }

      // 3. Stable Post ID
      let statusId = null;
      for (const link of postEl.querySelectorAll('a[href]')) {
        if (isInsideFacebookComment(link, postEl) || link.closest('.nanox-bar')) continue;
        const id = extractFacebookPermalinkId(link.getAttribute('href') || '');
        if (id) {
          statusId = id;
          break;
        }
      }

      const postId = statusId
        ? `fb_${statusId}`
        : simpleHash(`fb::${author}::${text.slice(0, 140)}::${quotedText.slice(0, 80)}`);

      // 4. Media & Sponsored indicators
      const hasMedia = Boolean(
        postEl.querySelector(
          'img[src*="scontent"], video, [data-visualcompletion="media-vc-image"]'
        )
      );

      let isPromoted = Boolean(
        postEl.querySelector('[aria-label="Sponsored"], a[href*="/ads/about"]')
      );
      if (!isPromoted) {
        for (const el of postEl.querySelectorAll('a, span')) {
          if (isInsideFacebookComment(el, postEl) || el.closest('.nanox-bar')) continue;
          const t = (el.textContent || '').trim();
          if (t === 'Sponsored') {
            isPromoted = true;
            break;
          }
        }
      }

      // 5. Focal detail page check
      const urlPostId = extractFacebookPermalinkId(window.location.href);
      const isDetailFocalPost = Boolean(urlPostId && statusId && urlPostId === statusId);

      return {
        platform: 'Facebook',
        postId,
        statusId,
        author,
        text,
        quotedText,
        hasMedia,
        metrics: null,
        isDetailFocalPost,
        isPromoted
      };
    }
  };

  const adapter = PLATFORM === 'facebook' ? facebookAdapter : xAdapter;

  // =========================================================================
  // UI Rendering (Shared Across X & Facebook)
  // =========================================================================

  function showSetupToast(detail) {
    if (setupToastShown) return;
    setupToastShown = true;

    const toast = document.createElement('div');
    toast.className = 'nanox-toast';

    const header = document.createElement('div');
    header.className = 'nanox-toast-header';

    const title = document.createElement('span');
    title.textContent = 'Feed Guard';

    const closeBtn = document.createElement('button');
    closeBtn.className = 'nanox-toast-close';
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Dismiss notice');
    closeBtn.addEventListener('click', () => toast.remove());

    header.appendChild(title);
    header.appendChild(closeBtn);

    const body = document.createElement('div');
    body.textContent = detail;

    toast.appendChild(header);
    toast.appendChild(body);
    document.body.appendChild(toast);

    setTimeout(() => {
      if (toast.isConnected) toast.remove();
    }, 12000);
  }

  function getOrCreateBar(postEl, postId) {
    let bar = postEl.querySelector(':scope > .nanox-bar[data-nanox-owner="true"]');
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'nanox-bar';
      bar.dataset.nanoxOwner = 'true';
      bar.addEventListener('click', (e) => {
        e.stopPropagation();
      });
      postEl.prepend(bar);
    }
    bar.dataset.postId = postId;
    return bar;
  }

  function removeVisualDecorations(postEl) {
    postEl.classList.remove(
      'nanox-card',
      'nanox-highlight-abusive',
      'nanox-highlight-ragebait',
      'nanox-highlight-engagement_farming',
      'nanox-highlight-ai_slop',
      'nanox-highlight-repetitiveness',
      'nanox-highlight-ai_generated',
      'nanox-severity-high',
      'nanox-severity-medium',
      'nanox-dim-repetitive'
    );
    const bar = postEl.querySelector(':scope > .nanox-bar[data-nanox-owner="true"]');
    if (bar) bar.remove();
  }

  function createPill(label, score, category) {
    const pill = document.createElement('span');
    pill.className = 'nanox-pill';

    if (category === 'repetitiveness') {
      if (score >= 70) pill.classList.add('nanox-pill-rep-high');
      else if (score >= 45) pill.classList.add('nanox-pill-rep-mid');
      else pill.classList.add('nanox-pill-low');
    } else if (category === 'abusive') {
      if (score >= 70) pill.classList.add('nanox-pill-abu-high');
      else if (score >= 45) pill.classList.add('nanox-pill-abu-mid');
      else pill.classList.add('nanox-pill-low');
    } else if (category === 'ai_slop') {
      if (score >= 70) pill.classList.add('nanox-pill-slop-high');
      else if (score >= 45) pill.classList.add('nanox-pill-slop-mid');
      else pill.classList.add('nanox-pill-low');
    } else if (category === 'ai_generated') {
      if (score >= 70) pill.classList.add('nanox-pill-aig-high');
      else if (score >= 45) pill.classList.add('nanox-pill-aig-mid');
      else pill.classList.add('nanox-pill-low');
    } else {
      if (score >= 70) pill.classList.add('nanox-pill-high');
      else if (score >= 45) pill.classList.add('nanox-pill-mid');
      else pill.classList.add('nanox-pill-low');
    }

    pill.textContent = `${label} ${score}`;
    return pill;
  }

  function getConfiguredModelId() {
    if (settings.apiProvider === 'openai') {
      return settings.openaiDirectModel || DEFAULT_SETTINGS.openaiDirectModel;
    }
    if (settings.apiProvider === 'deepseek') {
      return settings.deepseekModel || DEFAULT_SETTINGS.deepseekModel;
    }
    if (settings.apiProvider === 'openai_compatible') {
      return settings.openaiModel || DEFAULT_SETTINGS.openaiModel || 'custom';
    }
    return settings.geminiModel || DEFAULT_SETTINGS.geminiModel;
  }

  function formatModelBadgeLabel(modelId) {
    const raw = String(modelId || '').trim();
    if (!raw) return 'Feed Guard';
    // Shorten long provider-prefixed IDs like "accounts/fireworks/models/deepseek-v3"
    const parts = raw.split('/').filter(Boolean);
    const shortName = parts.length > 1 ? parts[parts.length - 1] : raw;
    return shortName.length > 26 ? `${shortName.slice(0, 25)}…` : shortName;
  }

  function getActiveAiDetectorName() {
    const provider =
      settings.aiDetectorProvider || (settings.aiornotEnabled ? 'aiornot' : 'none');
    if (provider === 'pangram' && (settings.pangramApiKey || '').trim()) return 'Pangram';
    if (provider === 'aiornot' && (settings.aiornotApiKey || '').trim()) return 'AI or Not';
    return '';
  }

  function renderLoadingState(postEl, postId) {
    if (!isPlatformEnabled() || !settings.showBadges) return;
    postEl.classList.add('nanox-card');
    const bar = getOrCreateBar(postEl, postId);
    bar.dataset.state = 'loading';
    bar.textContent = '';

    const activeModel = getConfiguredModelId();
    const modelLabel = formatModelBadgeLabel(activeModel);

    const brand = document.createElement('span');
    brand.className = 'nanox-brand';
    const dot = document.createElement('span');
    dot.className = 'nanox-dot';
    brand.appendChild(dot);
    brand.appendChild(document.createTextNode(modelLabel));
    brand.title = `Scoring with ${activeModel}`;

    const text = document.createElement('span');
    text.className = 'nanox-reason';
    const detectorName = getActiveAiDetectorName();
    const detectorSuffix = detectorName ? ` + ${detectorName}` : '';
    text.textContent = `Scoring post with ${modelLabel}${detectorSuffix}…`;

    bar.appendChild(brand);
    bar.appendChild(text);
  }

  function renderErrorState(postEl, postId, errorMessage) {
    if (!isPlatformEnabled() || !settings.showBadges) return;
    const bar = getOrCreateBar(postEl, postId);
    bar.dataset.state = 'error';
    bar.textContent = '';

    const activeModel = getConfiguredModelId();
    const brand = document.createElement('span');
    brand.className = 'nanox-brand';
    brand.textContent = formatModelBadgeLabel(activeModel);
    brand.title = activeModel;

    const tag = document.createElement('span');
    tag.className = 'nanox-status-tag nanox-status-error';
    tag.textContent = errorMessage;
    tag.title = errorMessage;

    bar.appendChild(brand);
    bar.appendChild(tag);
  }

  function renderRatedState(postEl, postData, cached, extraState = {}) {
    if (!postEl.isConnected) return;

    const { postId } = postData;
    const { scores } = cached;
    const decision = evaluateDecision(scores, settings);

    postEl.classList.add('nanox-card');
    postEl.classList.remove(
      'nanox-highlight-abusive',
      'nanox-highlight-ragebait',
      'nanox-highlight-engagement_farming',
      'nanox-highlight-ai_slop',
      'nanox-highlight-repetitiveness',
      'nanox-highlight-ai_generated',
      'nanox-severity-high',
      'nanox-severity-medium',
      'nanox-dim-repetitive'
    );

    if (decision.shouldHighlight) {
      postEl.classList.add(`nanox-highlight-${decision.primaryCategory}`);
      if (decision.severity === 'high') {
        postEl.classList.add('nanox-severity-high');
      } else if (decision.severity === 'medium') {
        postEl.classList.add('nanox-severity-medium');
      }
    }

    if (decision.shouldDimRepetitive) {
      postEl.classList.add('nanox-dim-repetitive');
    }

    if (!settings.showBadges) {
      const existingBar = postEl.querySelector(':scope > .nanox-bar[data-nanox-owner="true"]');
      if (existingBar) existingBar.remove();
      return;
    }

    const bar = getOrCreateBar(postEl, postId);
    bar.dataset.state = 'rated';
    bar.textContent = '';

    const brand = document.createElement('span');
    brand.className = 'nanox-brand';
    const dot = document.createElement('span');
    dot.className = 'nanox-dot';
    brand.appendChild(dot);
    const fullModelId = cached.model || getConfiguredModelId();
    const engineLabel = formatModelBadgeLabel(fullModelId);
    brand.appendChild(document.createTextNode(engineLabel));
    const providerName =
      cached.provider === 'openai'
        ? 'OpenAI API'
        : cached.provider === 'deepseek'
          ? 'DeepSeek API'
          : cached.provider === 'openai_compatible'
            ? 'OpenAI-Compatible API'
            : 'Gemini API';
    brand.title = `Scored via ${providerName} (${fullModelId})${cached.cached ? ' [cached]' : ''}`;

    const detector = cached.aiDetector || cached.aiornot || null;
    let detectorBadge = null;
    if (detector && detector.enabled) {
      const detLabel = detector.providerLabel || 'AI or Not';
      const detModel = detector.modelLabel || 'aiornot-text-v2';
      if (detector.used && detector.ok) {
        detectorBadge = document.createElement('span');
        detectorBadge.className = 'nanox-aiornot-tag';
        detectorBadge.textContent = `+ ${detLabel}`;
        const detailParts = [`AI-Written scored by ${detLabel} (${detModel})`];
        if (detector.verdict) detailParts.push(`verdict: ${detector.verdict}`);
        if (detector.cached) detailParts.push('cached');
        else if (detector.wordCount) detailParts.push(`${detector.wordCount} words`);
        detectorBadge.title = detailParts.join(' · ');
      } else if (detector.skippedReason === 'too_short') {
        detectorBadge = document.createElement('span');
        detectorBadge.className = 'nanox-aiornot-tag nanox-aiornot-skipped';
        detectorBadge.textContent = `${detLabel} <${detector.minChars || 250}c`;
        detectorBadge.title = `${detLabel} skipped: extracted post text is ${detector.charCount || 0} chars (minimum ${detector.minChars || 250}). If truncated behind "Show more", expand the post to re-score.`;
      } else if (detector.error) {
        detectorBadge = document.createElement('span');
        detectorBadge.className = 'nanox-aiornot-tag nanox-aiornot-error';
        detectorBadge.textContent = `${detLabel} err`;
        detectorBadge.title = `${detLabel} error: ${detector.error}`;
      }
    }

    const pills = document.createElement('span');
    pills.className = 'nanox-pills';
    const efPill = createPill('Engage Bait', scores.engagement_farming, 'engagement_farming');
    efPill.title = `Engagement Bait (${scores.engagement_farming}/100): Clickbait hooks, reply/DM giveaways, or manufactured engagement tactics.`;
    const rbPill = createPill('Ragebait', scores.ragebait, 'ragebait');
    rbPill.title = `Ragebait (${scores.ragebait}/100): Deliberately inflammatory, polarizing, or outrage-maximizing framing.`;
    const repPill = createPill('Repetitive', scores.repetitiveness, 'repetitiveness');
    repPill.title = `Repetitive (${scores.repetitiveness}/100): Overused clichés, recycled templates, or similarity to recent posts in your feed.`;
    const abuScore = scores.abusive ?? 0;
    const abuPill = createPill('Abusive', abuScore, 'abusive');
    abuPill.title = `Abusive (${abuScore}/100): Personal attacks, harassment, bullying, slurs, or targeted cruelty.`;
    const slopScore = scores.ai_slop ?? 0;
    const slopPill = createPill('AI Slop', slopScore, 'ai_slop');
    slopPill.title = `AI Slop (${slopScore}/100): Low-effort, hollow, formulaic AI-generated filler or synthetic sympathy bait.`;
    const aigScore = scores.ai_generated ?? 0;
    const aigPill = createPill('AI-Written', aigScore, 'ai_generated');
    if (detector && detector.used && detector.ok) {
      const detLabel = detector.providerLabel || 'AI or Not';
      const detModel = detector.modelLabel || 'aiornot-text-v2';
      aigPill.title = `AI-Written (${aigScore}/100): Scored by ${detLabel} (${detModel}, verdict: ${detector.verdict || 'unknown'}).`;
    } else if (detector && detector.skippedReason === 'too_short') {
      const detLabel = detector.providerLabel || 'AI or Not';
      aigPill.title = `AI-Written (${aigScore}/100): ${detLabel} skipped (${detector.charCount}/${detector.minChars} chars minimum).`;
    } else if (detector && detector.error) {
      const detLabel = detector.providerLabel || 'AI or Not';
      aigPill.title = `AI-Written (${aigScore}/100): ${detLabel} failed (${detector.error}); showing primary model score.`;
    } else {
      aigPill.title = `AI-Written (${aigScore}/100): Likelihood the post was drafted by an AI model (label only).`;
    }

    pills.appendChild(efPill);
    pills.appendChild(rbPill);
    pills.appendChild(repPill);
    pills.appendChild(abuPill);
    pills.appendChild(slopPill);
    pills.appendChild(aigPill);

    const reason = document.createElement('span');
    reason.className = 'nanox-reason';
    reason.textContent = scores.reason;
    reason.title = `${scores.reason} (Engage Bait ${scores.engagement_farming}, Ragebait ${scores.ragebait}, Repetitive ${scores.repetitiveness}, Abusive ${abuScore}, AI Slop ${slopScore}, AI-Written ${aigScore})`;

    const actions = document.createElement('span');
    actions.className = 'nanox-actions';

    if (dismissedPostIds.has(postId)) {
      const status = document.createElement('span');
      status.className = 'nanox-status-tag nanox-status-dismissed';
      status.textContent = adapter.dismissedStatusText;
      actions.appendChild(status);
    } else if (extraState.dismissing) {
      const status = document.createElement('span');
      status.className = 'nanox-status-tag nanox-status-dismissing';
      status.textContent = extraState.countdownText || 'Auto-dismissing…';
      actions.appendChild(status);

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'nanox-btn nanox-btn-cancel';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        cancelAutoDismiss(postId, postEl, postData, cached);
      });
      actions.appendChild(cancelBtn);
    } else if (dismissUnavailablePostIds.has(postId)) {
      const status = document.createElement('span');
      status.className = 'nanox-status-tag';
      status.textContent = adapter.dismissUnavailableText;
      actions.appendChild(status);
    } else {
      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'nanox-btn';
      dismissBtn.textContent = adapter.dismissButtonText;
      dismissBtn.title = adapter.dismissButtonTooltip;
      dismissBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        queueDismissClick(postEl, postData, cached, { isAuto: false });
      });
      actions.appendChild(dismissBtn);
    }

    bar.appendChild(brand);
    if (detectorBadge) {
      bar.appendChild(detectorBadge);
    }
    bar.appendChild(pills);
    bar.appendChild(reason);
    bar.appendChild(actions);
  }

  function cancelAutoDismiss(postId, postEl, postData, cached) {
    cancelledPostIds.add(postId);
    const timer = pendingAutoDismissTimers.get(postId);
    if (timer) {
      clearTimeout(timer);
      pendingAutoDismissTimers.delete(postId);
    }
    if (postEl && cached) {
      renderRatedState(postEl, postData, cached, { dismissing: false });
    }
  }

  // =========================================================================
  // Serialized "..." -> Dismiss Menu Automation
  // =========================================================================

  async function waitForMenuItems(timeoutMs) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const items = adapter.findOpenMenuItems();
      if (items.length > 0) return items;
      await sleep(50);
    }
    return [];
  }

  async function closeOpenMenu(menuBtn) {
    const escapeEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      code: 'Escape',
      keyCode: 27,
      which: 27,
      bubbles: true,
      cancelable: true
    });
    (document.activeElement || document.body).dispatchEvent(escapeEvent);
    document.dispatchEvent(escapeEvent);
    await sleep(90);

    if (adapter.findOpenMenuItems().length > 0) {
      if (PLATFORM === 'facebook' && menuBtn && menuBtn.isConnected) {
        menuBtn.click();
      } else {
        const backdrop = document.querySelector('#layers [role="presentation"]');
        if (backdrop) {
          backdrop.click();
        } else {
          document.body.click();
        }
      }
      await sleep(90);
    }
  }

  function isUserMenuOrModalOpen() {
    if (adapter.findOpenMenuItems().length > 0) return true;
    return Boolean(document.querySelector('[role="menu"], [data-testid="Dropdown"], [role="dialog"]'));
  }

  async function executeDismissClick(postEl, postData, cached, { isAuto }) {
    const { postId } = postData;

    if (dismissedPostIds.has(postId) || dismissUnavailablePostIds.has(postId)) {
      return;
    }
    if (isAuto && cancelledPostIds.has(postId)) {
      return;
    }
    if (!postEl.isConnected) {
      return;
    }

    let waitAttempts = 0;
    while (isUserMenuOrModalOpen() && waitAttempts < 12) {
      await sleep(250);
      waitAttempts += 1;
    }
    if (isUserMenuOrModalOpen() || !postEl.isConnected) {
      return;
    }

    const menuBtn = adapter.findMenuButton(postEl);
    if (!menuBtn) {
      dismissUnavailablePostIds.add(postId);
      renderRatedState(postEl, postData, cached);
      return;
    }

    menuBtn.click();

    const menuItems = await waitForMenuItems(MENU_WAIT_TIMEOUT_MS);
    let bestItem = null;
    let bestPriority = Infinity;

    for (const item of menuItems) {
      const labelText = item.innerText || item.textContent || '';
      const priority = getDismissLabelPriority(labelText, adapter.dismissLabels);
      if (priority >= 0 && priority < bestPriority) {
        bestPriority = priority;
        bestItem = item;
      }
    }

    if (bestItem) {
      bestItem.click();
      dismissedPostIds.add(postId);
      incrementStat(isAuto ? { autoDismissed: 1 } : { manualDismissed: 1 });
      if (postEl.isConnected) {
        renderRatedState(postEl, postData, cached);
      }
    } else {
      await closeOpenMenu(menuBtn);
      dismissUnavailablePostIds.add(postId);
      if (postEl.isConnected) {
        renderRatedState(postEl, postData, cached);
      }
    }

    await sleep(DISMISS_COOLDOWN_MS);
  }

  function queueDismissClick(postEl, postData, cached, { isAuto }) {
    const { postId } = postData;
    if (dismissedPostIds.has(postId) || dismissUnavailablePostIds.has(postId)) return;
    if (isAuto && cancelledPostIds.has(postId)) return;

    const run = dismissQueue.then(
      () => executeDismissClick(postEl, postData, cached, { isAuto }),
      () => executeDismissClick(postEl, postData, cached, { isAuto })
    );
    dismissQueue = run.catch(() => {});
  }

  function maybeScheduleAutoDismiss(postEl, postData, cached) {
    const { postId } = postData;
    if (
      dismissedPostIds.has(postId) ||
      cancelledPostIds.has(postId) ||
      dismissUnavailablePostIds.has(postId)
    ) {
      return;
    }
    if (pendingAutoDismissTimers.has(postId)) {
      return;
    }
    if (settings.skipDetailFocalPost && postData.isDetailFocalPost) {
      return;
    }
    if (settings.skipPromotedPosts && postData.isPromoted) {
      return;
    }

    const decision = evaluateDecision(cached.scores, settings);
    if (!decision.shouldAutoDismiss) {
      return;
    }

    const delayMs = Math.max(0, Number(settings.autoDismissDelayMs || 0));
    if (delayMs === 0) {
      renderRatedState(postEl, postData, cached, {
        dismissing: true,
        countdownText: 'Auto-dismissing…'
      });
      queueDismissClick(postEl, postData, cached, { isAuto: true });
      return;
    }

    const seconds = (delayMs / 1000).toFixed(1).replace(/\.0$/, '');
    renderRatedState(postEl, postData, cached, {
      dismissing: true,
      countdownText: `Auto-dismiss in ${seconds}s…`
    });

    const timer = setTimeout(() => {
      pendingAutoDismissTimers.delete(postId);
      if (!cancelledPostIds.has(postId) && postEl.isConnected) {
        renderRatedState(postEl, postData, cached, {
          dismissing: true,
          countdownText: 'Dismissing post…'
        });
        queueDismissClick(postEl, postData, cached, { isAuto: true });
      }
    }, delayMs);

    pendingAutoDismissTimers.set(postId, timer);
  }

  // =========================================================================
  // Post Processing & Feed Observers
  // =========================================================================

  async function processPostElement(postEl) {
    if (!isPlatformEnabled() || !postEl.isConnected) return;

    const postData = adapter.extractPostData(postEl);
    const { postId } = postData;

    // Skip empty loading skeletons (do not mark hydrated so later DOM population will re-trigger)
    if (!postData.text && !postData.quotedText && !postData.hasMedia) {
      return;
    }
    if (settings.skipPromotedPosts && postData.isPromoted) {
      return;
    }

    hydratedElements.add(postEl);
    elementPostMap.set(postEl, postData);

    const cached = scoreCache.get(postId);
    if (cached) {
      renderRatedState(postEl, postData, cached);
      maybeScheduleAutoDismiss(postEl, postData, cached);
      return;
    }

    if (aiReadyState === 'downloadable' || aiReadyState === 'unavailable') {
      return;
    }

    renderLoadingState(postEl, postId);

    let requestPromise = inFlightRequests.get(postId);
    if (!requestPromise) {
      const combinedText = [postData.text, postData.quotedText].filter(Boolean).join(' ');
      const { similarity, matchedPost, tokens } = findMostSimilarRecentPost(
        combinedText,
        postId,
        recentPosts
      );

      recordRecentPost(postId, postData.author, combinedText, tokens);

      const payload = {
        platform: postData.platform,
        postId,
        author: postData.author,
        text: postData.text,
        quotedText: postData.quotedText,
        hasMedia: postData.hasMedia,
        metrics: postData.metrics,
        feedSimilarity: similarity,
        similarPostSnippet: matchedPost ? matchedPost.text : '',
        modelBackend: settings.modelBackend || 'auto'
      };

      requestPromise = sendMessageAsync({
        type: MESSAGE_TYPES.ANALYZE_POST,
        payload
      }).then((res) => ({ res, similarity }));

      inFlightRequests.set(postId, requestPromise);
    }

    try {
      const { res, similarity } = await requestPromise;
      inFlightRequests.delete(postId);

      if (!res || !res.ok || !res.scores) {
        const errMsg = res?.error || 'API could not rate this post.';
        if (/api key|download|initialize|unavailable|not exposed/i.test(errMsg)) {
          aiReadyState = /download|initialize/i.test(errMsg) ? 'downloadable' : 'unavailable';
          showSetupToast(errMsg);
        }
        if (postEl.isConnected) {
          renderErrorState(postEl, postId, errMsg);
        }
        return;
      }

      aiReadyState = 'available';
      const entry = {
        scores: res.scores,
        model: res.model || getConfiguredModelId(),
        provider: res.provider || settings.apiProvider || 'gemini',
        cached: Boolean(res.cached),
        aiDetector: res.aiDetector || res.aiornot || null,
        aiornot: res.aiornot || null,
        feedSimilarity: similarity,
        timestamp: Date.now()
      };
      setCacheEntry(postId, entry);

      const decision = evaluateDecision(entry.scores, settings);
      incrementStat({
        analyzed: 1,
        highlighted: decision.shouldHighlight ? 1 : 0
      });

      if (postEl.isConnected) {
        renderRatedState(postEl, postData, entry);
        maybeScheduleAutoDismiss(postEl, postData, entry);
      }
    } catch (err) {
      inFlightRequests.delete(postId);
      if (postEl.isConnected) {
        renderErrorState(postEl, postId, err?.message || 'Scoring error');
      }
    }
  }

  const intersectionObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const postEl = entry.target;
        intersectionObserver.unobserve(postEl);
        processPostElement(postEl);
      }
    },
    {
      root: null,
      rootMargin: '350px 0px 550px 0px',
      threshold: 0.01
    }
  );

  function observePostsIn(rootNode) {
    if (!isPlatformEnabled()) return;
    const posts = adapter.findPostElements(rootNode);
    for (const postEl of posts) {
      if (observedElements.has(postEl)) continue;
      observedElements.add(postEl);
      intersectionObserver.observe(postEl);
    }
  }

  function refreshAllVisiblePosts() {
    const posts = adapter.findAllVisiblePosts();
    for (const postEl of posts) {
      if (!isPlatformEnabled()) {
        removeVisualDecorations(postEl);
        continue;
      }
      const postData = elementPostMap.get(postEl) || adapter.extractPostData(postEl);
      const cached = scoreCache.get(postData.postId);
      if (cached) {
        renderRatedState(postEl, postData, cached);
        maybeScheduleAutoDismiss(postEl, postData, cached);
      } else {
        processPostElement(postEl);
      }
    }
  }

  const mutationObserver = new MutationObserver((mutations) => {
    if (!isPlatformEnabled()) return;
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          observePostsIn(node);
        }
      }
      // Platforms often insert an empty article shell first and hydrate message content moments later,
      // or expand truncated long posts after clicking "Show more" / "See more".
      if (mutation.target && mutation.target.nodeType === Node.ELEMENT_NODE) {
        if (mutation.target.closest('.nanox-bar')) continue;
        const enclosing = adapter.findEnclosingPost(mutation.target);
        if (!enclosing) continue;
        if (!hydratedElements.has(enclosing)) {
          intersectionObserver.observe(enclosing);
        } else {
          const prevData = elementPostMap.get(enclosing);
          if (prevData) {
            const nextData = adapter.extractPostData(enclosing);
            const prevLen = (prevData.text || '').length;
            const nextLen = (nextData.text || '').length;
            // Re-score if a truncated long post expanded significantly (e.g. "Show more" on X)
            if (nextLen >= prevLen + 80 || (prevLen < 250 && nextLen >= 250)) {
              scoreCache.delete(prevData.postId);
              scoreCache.delete(nextData.postId);
              hydratedElements.delete(enclosing);
              processPostElement(enclosing);
            }
          }
        }
      }
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes.settings) return;
    const prev = settings;
    settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };

    const scoringConfigChanged =
      prev.modelBackend !== settings.modelBackend ||
      prev.apiProvider !== settings.apiProvider ||
      prev.geminiApiKey !== settings.geminiApiKey ||
      prev.geminiModel !== settings.geminiModel ||
      prev.openaiDirectApiKey !== settings.openaiDirectApiKey ||
      prev.openaiDirectModel !== settings.openaiDirectModel ||
      prev.openaiReasoningEffort !== settings.openaiReasoningEffort ||
      prev.deepseekApiKey !== settings.deepseekApiKey ||
      prev.deepseekModel !== settings.deepseekModel ||
      prev.deepseekReasoningEffort !== settings.deepseekReasoningEffort ||
      prev.openaiBaseUrl !== settings.openaiBaseUrl ||
      prev.openaiApiKey !== settings.openaiApiKey ||
      prev.openaiModel !== settings.openaiModel ||
      prev.aiDetectorProvider !== settings.aiDetectorProvider ||
      prev.aiornotEnabled !== settings.aiornotEnabled ||
      prev.aiornotApiKey !== settings.aiornotApiKey ||
      prev.pangramApiKey !== settings.pangramApiKey;

    if (scoringConfigChanged) {
      aiReadyState = 'unknown';
      setupToastShown = false;
      scoreCache.clear();
    }

    if (!isPlatformEnabled() || !settings.autoDismissEnabled) {
      for (const timer of pendingAutoDismissTimers.values()) {
        clearTimeout(timer);
      }
      pendingAutoDismissTimers.clear();
    }

    refreshAllVisiblePosts();
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === MESSAGE_TYPES.CLEAR_CACHE) {
      scoreCache.clear();
      recentPosts.length = 0;
      dismissedPostIds.clear();
      cancelledPostIds.clear();
      dismissUnavailablePostIds.clear();
      aiReadyState = 'unknown';
      setupToastShown = false;
      refreshAllVisiblePosts();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  async function init() {
    const settingsResp = await sendMessageAsync({ type: MESSAGE_TYPES.GET_SETTINGS });
    if (settingsResp?.ok && settingsResp.settings) {
      settings = { ...DEFAULT_SETTINGS, ...settingsResp.settings };
    }

    const statusResp = await sendMessageAsync({
      type: MESSAGE_TYPES.CHECK_AI_STATUS,
      payload: { modelBackend: settings.modelBackend || 'auto' }
    });
    if (statusResp?.status?.availability) {
      aiReadyState = statusResp.status.availability;
      if (isPlatformEnabled() && (aiReadyState === 'downloadable' || aiReadyState === 'unavailable')) {
        const guidance = buildSetupGuidance(statusResp.status, detectChromeInfo(navigator));
        const msg = guidance
          ? `${guidance.headline}. Open the Feed Guard toolbar icon to configure it.`
          : statusResp.status.detail;
        showSetupToast(msg);
      }
    }

    if (document.body) {
      observePostsIn(document.body);
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true
      });
    }
  }

  init();
})();
