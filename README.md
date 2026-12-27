# Nano Feed Guard (X & Facebook)

A Manifest V3 Chrome extension that uses Chrome's built-in on-device AI — preferring the **Decisions API (`window.DecisionModel`)** for fast single-pass logit scoring and falling back automatically to the **Prompt API (`LanguageModel` / Gemini Nano)** — to score posts as they appear in your **X (formerly Twitter)** and **Facebook** feeds for:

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
- **`src/background.js`**: Service worker coordinating the offscreen document, persistent settings/stats in `chrome.storage.local`, and toolbar badge status.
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
  - `chrome.storage.onChanged` — pushes live setting and stat changes to active X tabs and the popup (`src/content.js`, `src/popup.js`).
- **Action API**:
  - `chrome.action.setBadgeText()` & `chrome.action.setBadgeBackgroundColor()` — renders toolbar icon badge status (`OFF`, `DL`, `!`, or auto-dismissed count) (`src/background.js`).
- **Tabs API** *(scoped via `host_permissions` for X and Facebook origins)*:
  - `chrome.tabs.query()` & `chrome.tabs.sendMessage()` — clears cached scores and triggers re-scanning on open X and Facebook tabs (`src/popup.js`).
  - `chrome.tabs.create()` — opens `chrome://settings/help`, `chrome://flags/#...`, and `chrome://on-device-internals` directly from the popup's guided setup panel (`src/popup.js`).

---

## Setup & Installation

### 1. Enable Chrome Built-in AI (Decisions API and/or Prompt API)
Requires **Google Chrome** (desktop) with Built-in AI enabled:
- **Decisions API (`DecisionModel`, fastest — Dev Trial / Canary M157+):**
  - Open `chrome://flags/#decisions-api` and set it to **Enabled**.
- **Prompt API (`LanguageModel` / Gemini Nano — broader Chrome support & automatic fallback):**
  - Open `chrome://flags/#optimization-guide-on-device-model` and set it to **Enabled BypassPerfRequirement** (or **Enabled**).
  - Open `chrome://flags/#prompt-api-for-gemini-nano` and set it to **Enabled**.
- Restart Chrome.

*(In `Auto` engine mode, the extension uses `DecisionModel` whenever available and falls back seamlessly to `LanguageModel`.)*

### 2. Load the Extension
1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this repository folder (`/home/epalman/nano_social_media`).

### 3. Initialize On-Device AI
1. Click the **Nano Feed Guard** icon in Chrome's toolbar.
2. If the status shows **Download Needed**, click **Download Model** (Chrome requires a user click to start downloading on-device model weights) and wait for the progress bar to reach 100%.
3. Once ready, open or refresh [x.com](https://x.com) or [facebook.com](https://www.facebook.com).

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
