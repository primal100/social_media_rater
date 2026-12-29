# AGENTS.md — Developer & Agent Guide

Guidance for coding agents working in **Nano Feed Guard (X & Facebook)**, a zero-build Manifest V3 Chrome extension using Chrome's built-in on-device AI (`window.DecisionModel` + `LanguageModel` fallback).

---

## Repository Map

```text
manifest.json                 MV3 config, permissions, X & Facebook content script matches
icons/                        Generated PNG icons (16, 48, 128)
src/
  shared/
    constants.js              DEFAULT_SETTINGS, DEFAULT_STATS, MESSAGE_TYPES, JSON schema,
                              SYSTEM_PROMPT, FEW_SHOT_PROMPTS, DECISION_MODEL_QUESTIONS,
                              dismiss label lists, SUPPORTED_TAB_URLS
    scoring.js                Pure logic: lexical feed similarity, buildPostPrompt,
                              parseModelResponse, parseDecisionModelResult,
                              evaluateDecision, getDismissLabelPriority,
                              detectChromeInfo, buildSetupGuidance
  background.js               MV3 service worker: storage defaults, offscreen lifecycle,
                              message routing, toolbar badge status
  offscreen.html              Offscreen document host for on-device AI APIs
  offscreen.js                Dual AI runner: DecisionModel (primary) + LanguageModel
                              (fallback), serialized inference queue, session lifecycle
  content.js                  Platform adapters (xAdapter, facebookAdapter), observers,
                              score cache, inline bar & highlights, serialized dismiss queue
  content.css                 Theme-agnostic highlight borders/tints and inline score pills
  popup.html / .css / .js     Controls, AI engine selector, Chrome version/flag diagnostics,
                              user-gesture model download, stats, and live test bench
tests/
  scoring.test.js             Node built-in test runner (`node:test`) unit tests
```

---

## Core Invariants (Do Not Break)

### 1. Zero-Build Dual-Module Pattern
- There is **no bundler, no `package.json`, and no `npm install`**. The repo loads directly as an unpacked Chrome extension.
- Shared modules (`src/shared/constants.js`, `src/shared/scoring.js`) MUST remain classic IIFEs that attach to `globalThis.NanoX` (for browser scripts + `importScripts()` in `background.js`) AND export via `if (typeof module !== 'undefined' && module.exports)` (for Node unit tests).
- **Do not** convert `src/` files to ES `import`/`export` syntax without updating manifest loading and Node tests—classic `content_scripts` and classic `background.js` will break.

### 2. MV3 Message-Passing Contract
- `chrome.runtime.onMessage.addListener` callbacks MUST stay synchronous and return `true` when responding asynchronously (wrap async work in an async IIFE; never declare the listener callback itself `async`).
- Loop prevention:
  - `src/background.js` ignores messages where `message.target === 'offscreen'`.
  - `src/offscreen.js` **only** handles messages where `message.target === 'offscreen'`.
- `ensureOffscreenDocument()` in `src/background.js` uses a shared `creatingOffscreenPromise` mutex so concurrent tabs never trigger Chrome's single-offscreen-document error.

### 3. On-Device AI Lifecycles & User Gesture Rules
- Chrome's `DecisionModel` and `LanguageModel` APIs do not run inside MV3 service workers; inference runs in `src/offscreen.js`.
- Initial weight download (`DecisionModel.create({ monitor })` or `LanguageModel.create({ monitor })`) requires transient user activation in the extension origin, so the download button runs directly inside `src/popup.js` and then sends `RESET_SESSION` + `CLEAR_CACHE`.
- `DecisionModel` reuses one session (`model.decide(input)`) across posts; `LanguageModel` keeps a primed `baseSession` and calls `baseSession.clone()` per post (destroying the clone in `finally`) so the context window never fills up.
- All inference calls in `src/offscreen.js` are serialized through `taskQueue`.

### 4. Platform DOM & CSS Invariants
- Highlight classes in `src/content.css` MUST target `.nanox-card` (NOT `article.nanox-card`), because Facebook feed cards are `<div role="article">` or `<div aria-posinset>`, not `<article>` tags.
- **Facebook adapter (`facebookAdapter` in `src/content.js`)**:
  - Must ignore `[role="dialog"]` modals and nested `[role="article"]` nodes (comments/replies inside posts).
  - Must NOT mark empty loading skeletons as hydrated; `MutationObserver` re-observes enclosing unhydrated posts as Facebook populates post text lazily.
  - Dismiss menu matching uses priority ordering via `getDismissLabelPriority()` (`Not interested` > `Show less` > `Hide post` > `See fewer posts like this` > `Hide ad`).
- All `...` → dismiss menu clicks run sequentially through `dismissQueue`, deferring if a user menu/modal is open and dispatching `Escape` / toggling closed if no matching dismiss option exists.

### 5. Highlight Priority & Auto-Dismiss Semantics
- Actionable auto-dismiss ratings: `engagement_farming`, `ragebait`, `abusive`, `ai_slop`.
- Highlight-only ratings: `repetitiveness` (also supports dimming) and `ai_generated`.
- In `evaluateDecision()`, when `ai_slop` meets the highlight threshold it suppresses `ai_generated` as the primary card highlight so low-effort slop highlights in cyan (`ai_slop`) rather than generic blue (`ai_generated`).

---

## Change Checklists

### Adding a New Rating Dimension
Keep all of these files in sync:
1. `src/shared/constants.js` — `DEFAULT_SETTINGS` threshold(s), `RESPONSE_JSON_SCHEMA` (`properties` + `required`), `SYSTEM_PROMPT`, `FEW_SHOT_PROMPTS`, `DECISION_MODEL_QUESTIONS`.
2. `src/shared/scoring.js` — `parseModelResponse()`, `parseDecisionModelResult()`, `evaluateDecision()`.
3. `src/content.css` — `.nanox-card.nanox-highlight-<id>` and pill color classes.
4. `src/content.js` — `removeVisualDecorations()`, `createPill()`, `renderRatedState()` class cleanup + pill + tooltip.
5. `src/popup.html`, `src/popup.css`, `src/popup.js` — threshold slider, value color, `els` / `renderSettings()` / `sliderMap`, and Test Bench output line.
6. `manifest.json` & `README.md` — description, rating list, and `DecisionModel` question count.
7. `tests/scoring.test.js` — update existing schema/parser assertions and add decision tests.

### Adding a New Social Platform
1. `manifest.json` — add origins to `host_permissions` and `content_scripts[0].matches`.
2. `src/shared/constants.js` — add `enable<Platform>` to `DEFAULT_SETTINGS`, dismiss label array, and origins to `SUPPORTED_TAB_URLS`.
3. `src/content.js` — update `detectPlatform()`, `isPlatformEnabled()`, and add a new adapter implementing `findPostElements`, `findAllVisiblePosts`, `findEnclosingPost`, `findMenuButton`, `findOpenMenuItems`, and `extractPostData`.
4. `src/popup.html` & `src/popup.js` — add platform toggle chip and bind it in `renderSettings()` / `bindEvents()`.
5. `README.md` & `tests/scoring.test.js` — document the platform and test its dismiss-label priority / prompt formatting.

---

## Verification Commands

Run all checks before committing:

```bash
# 1. Validate manifest.json and verify all referenced files exist
node -e '
const fs = require("fs"), path = require("path");
const m = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
const refs = [
  ...Object.values(m.icons || {}),
  ...Object.values(m.action?.default_icon || {}),
  m.action?.default_popup,
  m.background?.service_worker,
  ...(m.content_scripts || []).flatMap(cs => [...(cs.js || []), ...(cs.css || [])])
].filter(Boolean);
for (const r of refs) if (!fs.existsSync(path.resolve(r))) throw new Error("Missing: " + r);
console.log("manifest.json valid (" + refs.length + " assets verified)");
'

# 2. Syntax-check every JS file
for f in src/shared/constants.js src/shared/scoring.js src/background.js src/offscreen.js src/content.js src/popup.js; do
  node --check "$f" || exit 1
done

# 3. Run unit tests (Node 22+ built-in test runner)
node --test tests/scoring.test.js
```
