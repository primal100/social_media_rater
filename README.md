# Feed Guard (X & Facebook)

A Manifest V3 browser extension that uses **Gemini API** (Decisions API + Generate API), **DeepSeek API**, or **any OpenAI-compatible API** (OpenAI, OpenRouter, Groq, Cerebras, Fireworks, local Ollama/vLLM, etc.) with your own API key to score posts as they appear in your **X (formerly Twitter)** and **Facebook** feeds for:

- **Engagement Farming** (`0–100`, `EF`) — clickbait hooks, reply/DM giveaways, "type AMEN" / share-if-you-agree bait, fake polls, sensationalist thread-bait
- **Ragebait** (`0–100`, `RB`) — deliberately inflammatory, polarizing, outrage-maximizing posts
- **Repetitiveness** (`0–100`, `REP`) — overused templates/clichés plus lexical similarity against recently seen posts in your current feed
- **Abusive** (`0–100`, `ABU`) — personal attacks, harassment, bullying, slurs, hate speech, threats, or dehumanizing language
- **AI Slop** (`0–100`, `SLOP`) — low-effort, hollow, formulaic AI-generated filler (robotic LLM clichés, empty listicles, sycophantic fluff, synthetic sympathy-bait stories)
- **AI-Generated** (`0–100`, `AIG`) — likelihood the post was drafted/written by an LLM regardless of usefulness (highlight/label-only)

Posts are visually highlighted by category and severity, annotated with an inline score bar, and can optionally be auto-dismissed via **`...` → "Not interested in this post"** (on X) or **`...` → "Not interested" / "Show less" / "Hide post"** (on Facebook) whenever Engagement Farming, Ragebait, Abusive, or AI Slop meets your configured threshold.

---

## Architecture

- **`manifest.json`**: Manifest V3 configuration targeting `https://x.com/*`, `https://twitter.com/*`, `https://www.facebook.com/*`, `https://web.facebook.com/*`, and `https://m.facebook.com/*`.
- **`src/offscreen.html` + `src/offscreen.js`**: Runs Chrome's on-device AI in an offscreen document context (isolated from page CSP). In `auto` mode it prefers **`window.DecisionModel`** (evaluating six structured `type: "score"` questions in a single forward pass via `model.decide()`) and automatically falls back to **`LanguageModel`** (primed `baseSession` + `session.clone()` with JSON Schema `responseConstraint`).
- **`src/background.js`**: Service worker (Chromium/Safari) / event page (Firefox) handling Gemini API calls, persistent local **IndexedDB** request/response caching (`FeedGuardCache`, up to 5,000 entries, API key excluded), token & estimated paid-tier cost tracking, `chrome.storage.local` settings/stats, and toolbar badge status.
- **`src/content.js` + `src/content.css`**: Platform-aware content script with dedicated adapters for **X** (`article[data-testid="tweet"]` + `[data-testid="caret"]`) and **Facebook** (top-level `[role="article"]` / `[aria-posinset]` feed units while ignoring nested comments/dialogs + `[aria-label="Actions for this post"]`). Uses `MutationObserver` + `IntersectionObserver`, caches scores across virtualized scrolling, tracks rolling feed similarity, renders inline pills + category highlights, and runs a serialized menu-click queue with an optional undo countdown.
- **`src/popup.html` + `src/popup.js` + `src/popup.css`**: Control panel for AI engine selection, automatic Chrome version & flag diagnostics with one-click `chrome://flags` / `chrome://settings/help` / `chrome://on-device-internals` buttons, model download progress, per-platform toggles (X & Facebook), highlighting thresholds, auto-dismiss toggle/thresholds/delay, session stats, and an inline test bench.

---

## Chrome APIs Used

### Chrome Built-in AI — Decisions API (`window.DecisionModel`, [chromestatus/5155080092385280](https://chromestatus.com/feature/5155080092385280))
- **`DecisionModel.availability()`** — checks whether the on-device decision model is `available`, `downloadable`, `downloading`, or `unavailable` for our 6-question `score` schema (`src/offscreen.js`).
- **`DecisionModel.create()`** — creates a reusable decision session with `questions` (`type: "score"` with 5 ordered `options`), `expectedInputs`, `preference: "auto"`, and `monitor` (`downloadprogress` event) for user-gesture model downloads (`src/offscreen.js`, `src/popup.js`).
- **`DecisionModel.decide()`** — evaluates each post in a single forward pass using logit scoring, returning calibrated `probabilities`, `score`, `label`, and `confidence` per question ID (`src/offscreen.js`).
- **`DecisionModel.destroy()`** — releases session resources on reset or after initial download verification (`src/offscreen.js`, `src/popup.js`).

### Chrome Built-in AI — Prompt API (`LanguageModel`, Fallback / Optional Backend)
- **`LanguageModel.availability()`** *(fallback: `ai.languageModel.availability()` / `ai.languageModel.capabilities()`)* — checks whether Gemini Nano is `available`, `downloadable`, `downloading`, or `unavailable` (`src/offscreen.js`).
- **`LanguageModel.create()`** *(fallback: `ai.languageModel.create()`)* — creates the base classifier session with `initialPrompts`, `temperature`, `topK`, `expectedInputs`, and `expectedOutputs` (`src/offscreen.js`), and triggers user-gesture model download with `monitor` (`downloadprogress` event) from the popup (`src/popup.js`).
- **`LanguageModelSession.clone()`** — clones the primed base session for each post so conversation context does not grow across feed scrolling (`src/offscreen.js`).
- **`LanguageModelSession.prompt()`** — scores each post using a JSON Schema `responseConstraint` with automatic fallback to unconstrained prompting if unsupported (`src/offscreen.js`).
- **`LanguageModelSession.destroy()`** — releases cloned and temporary session resources after inference or model initialization (`src/offscreen.js`, `src/popup.js`).

### Chrome Extension APIs (Manifest V3)
- **Offscreen API** *(requires `"offscreen"` permission)*:
  - `chrome.offscreen.createDocument()` — launches `src/offscreen.html` (`DOM_PARSER` reason) to run Gemini Nano in a document context (`src/background.js`).
- **Runtime API**:
  - `chrome.runtime.onInstalled` & `chrome.runtime.onStartup` — initializes default settings, stats, and toolbar badge state (`src/background.js`).
  - `chrome.runtime.sendMessage()`, `chrome.runtime.onMessage`, & `chrome.runtime.lastError` — routes messages between the content script, service worker, offscreen document, and popup (`src/background.js`, `src/offscreen.js`, `src/content.js`, `src/popup.js`).
  - `chrome.runtime.getContexts()` & `chrome.runtime.getURL()` — checks whether the offscreen document already exists before creating it (`src/background.js`).
- **Storage API** *(requires `"storage"` permission)*:
  - `chrome.storage.local.get()` & `chrome.storage.local.set()` — persists thresholds, feature toggles, and session counters (`src/background.js`).
  - `chrome.storage.onChanged` — pushes live setting and stat changes to active X and Facebook tabs and the popup (`src/content.js`, `src/popup.js`).
- **Action API**:
  - `chrome.action.setBadgeText()` & `chrome.action.setBadgeBackgroundColor()` — renders toolbar icon badge status (`OFF`, `DL`, `!`, or auto-dismissed count) (`src/background.js`).
- **Tabs API** *(scoped via `host_permissions` for X and Facebook origins)*:
  - `chrome.tabs.query()` & `chrome.tabs.sendMessage()` — clears cached scores and triggers re-scanning on open X and Facebook tabs (`src/popup.js`).
  - `chrome.tabs.create()` — opens `chrome://settings/help`, `chrome://flags/#...`, and `chrome://on-device-internals` directly from the popup's guided setup panel (`src/popup.js`).

---

## Setup & Installation

### 1. Get a Gemini API Key
1. Open [Google AI Studio](https://aistudio.google.com/apikey) and create or copy a Gemini API key.

### 2. Load or Package the Extension

#### Chrome & Microsoft Edge (Desktop)
1. Open `chrome://extensions` (Chrome) or `edge://extensions` (Edge).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository folder directly (zero-build).

#### Other Desktop & Mobile Browsers
Build the cross-browser packages with Node (zero dependencies):

```bash
node scripts/package.js
```

This creates `dist/feed-guard-chromium.zip`, `dist/feed-guard-firefox.xpi`, and unpacked directories under `dist/`:

- **Firefox (Android):** Copy `dist/feed-guard-firefox.xpi` to your phone → *Settings → About Firefox* → tap the Firefox logo 5× to enable Debug mode → *Settings → Install Extension from File* → select the `.xpi`.
- **Firefox (Desktop):** Open `about:debugging#/runtime/this-firefox` → *Load Temporary Add-on…* → select `dist/firefox/manifest.json` (or install `dist/feed-guard-firefox.xpi` in Developer Edition / Nightly).
- **Mises / Quetta / Lemur (Android):** Install `dist/feed-guard-chromium.zip` via the browser's Extensions manager (or install from the store if published).
- **Orion (iOS & macOS):** Enable *Chrome extensions* or *Firefox extensions* in Orion Settings, then install from `dist/feed-guard-chromium.zip` / `dist/feed-guard-firefox.xpi`.
- **Safari (macOS & iOS):** Run Apple's converter on a Mac with Xcode:
  ```bash
  xcrun safari-web-extension-converter dist/chromium --project-location dist/safari
  ```
  Then build and run the generated Xcode project for macOS or iOS.

### 3. Configure Your API Provider
1. Click the **Feed Guard** icon in your browser toolbar.
2. Choose your **API Provider**:
   - **Gemini API (Google):** Paste your Gemini API key and choose a model (default: `gemini-decision-2` via the Decisions API; `gemini-decision-1`, `gemini-3.5-flash-lite`, `gemini-3.8-flash`, `gemini-helium`, `gemini-4-neon`, and `gemini-4-carbon` are also available).
   - **OpenAI API (GPT Sol & Decisions):** Paste your OpenAI API key and choose `gpt-6-luna` (OpenAI Decisions API, single-pass 0-output-token scoring) or `gpt-6.2-sol` / `gpt-6.1-sol` / `gpt-6-sol` with Reasoning Level (`Low`, `Medium`, `High`).
   - **DeepSeek API:** Paste your DeepSeek API key and pick `deepseek-flash`, `deepseek-chat`, or `deepseek-v4-pro` with configurable Reasoning Level (`Max`, `High`, `Low`, `Off`).
   - **OpenAI-Compatible (Custom):** Choose a preset (OpenAI, OpenRouter, Groq, Cerebras, Fireworks, local Ollama) or enter any Base URL, Model ID, and API key (optional for `localhost`), then click **Save** to grant host permission and verify.
   - **Dedicated AI Detection (Optional):** Choose **AI or Not** (`api.aiornot.com/v2/text/sync`, posts ≥ 250 chars, 1M words/mo free) or **Pangram** (`text.external-api.pangram.com/task`, `pangram-4`, posts ≥ 50 chars, $0.05/100 words) to replace the primary LLM's `AI-Written` (`ai_generated`) score in parallel (results cached locally in IndexedDB).
3. Open or refresh [x.com](https://x.com) or [facebook.com](https://www.facebook.com).

*(Note: Local on-device Chrome AI models in `src/offscreen.js` are currently turned off while using the Gemini API.)*

---

## Configuring Auto-Dismiss

1. Open the extension popup.
2. Turn on **Auto-Dismiss Posts**.
3. Adjust the independent sliders for **Engagement Farming threshold** (default `75`), **Ragebait threshold** (default `75`), **Abusive threshold** (default `75`), and **AI Slop threshold** (default `75`).
4. Choose your preferred **Undo countdown** (`0s` instant or `1.5s` / `3s` / `5s` cancelable grace period).
5. You can also use the **Test On-Device Decision Model** panel in the popup to dry-run any sample X or Facebook post text against your thresholds.

---

## Running Unit Tests

```bash
node --test tests/scoring.test.js
```
