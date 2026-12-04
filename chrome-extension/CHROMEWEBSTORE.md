# Chrome Web Store Listing — MeowLang — YouTube a Práctica

> Last Updated: 2026-12-03

## Store Listing

**Extension Name**
MeowLang — YouTube a Práctica

**Short Description**
Send YouTube captions from your active tab to MeowLang in one click to practice English, Spanish, French, or Chinese.
*(114 characters — under the 132-char limit)*

**Detailed Description**
Practice languages with real YouTube videos in one click.

When you watch a YouTube video in Chrome, MeowLang reads the video's available captions directly from the page you already have open, sends the lines to your selected MeowLang language studio (English, Spanish, French, or Chinese — Simplified or Traditional), and opens the interactive practice session automatically.

How to use it
1. Open any YouTube video with captions.
2. Click the MeowLang icon in the Chrome toolbar.
3. Choose the language you want to practice (plus Simplified or Traditional characters for Chinese).
4. Click "Practicar en MeowLang" to launch the listening, typing, and speaking studio in a new tab.

If a video is a music track without YouTube captions, the extension still opens the MeowLang studio for that video so MeowLang can match synced lyrics automatically.

Privacy & Data Handling
MeowLang only acts when you explicitly click the extension popup button on a YouTube video tab. It saves your preferred practice language locally in your browser and sends only the active video ID, target language, and caption lines to MeowLang when you submit the form.

Support & Source Code
https://github.com/1Mejor2345/newMeowLang

**Category**
Productivity *(or Education if available in your dashboard)*

**Single Purpose**
Reads captions from the currently open YouTube video tab and opens it inside the MeowLang language practice web studio.

**Primary Language**
Spanish (Español) / English

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `store-assets/icon-128.png` |
| Toolbar Icons [REQUIRED] | 16×16 / 48×48 PNG | ✅ Ready | `icons/icon-16.png`, `icons/icon-48.png` |
| Screenshot 1 [REQUIRED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-1-extension-popup.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-2-studio-es.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-3-studio-zh-pinyin.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 PNG | ✅ Ready | `store-assets/promo-tile-440x280.png` |

---

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `tabs` | permissions | Reads the active tab's URL and title in order to detect the YouTube video ID and show its title in the popup before opening the MeowLang practice tab. |
| `storage` | permissions | Stores the user's selected practice language, Chinese character script preference (Simplified/Traditional), and destination server locally in `chrome.storage.local`. |
| `scripting` | permissions | Runs a read-only caption extraction script inside the active YouTube tab when the user clicks "Practicar en MeowLang", so captions are read directly from the page session the user already opened. |
| `https://www.youtube.com/*` | host_permissions | Allows extracting caption tracks and transcript lines from the open YouTube video page when requested by the user. |
| `https://meow-lang.vercel.app/*` | host_permissions | Sends the extracted caption lines (`POST /api/extension/import`) to the official MeowLang web server so the practice studio can open with that video loaded. |
| `http://127.0.0.1/*`, `http://localhost/*` | host_permissions | Optional developer testing targets when the user explicitly selects the local server option inside the popup settings. *(Tip: you may remove localhost entries before CWS submission if you only want production URLs reviewed.)* |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** Yes (only non-personal website caption content when triggered by user action).

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | No | No | — | No |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No | No | — | No |
| User activity | No | No | — | No |
| Website content | Yes (only active YouTube video ID + caption text when user clicks submit) | Yes (sent to MeowLang server to cache & render the practice studio) | Core functionality | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL**
`https://meow-lang.vercel.app/privacy`

> See `privacy` route served directly by the MeowLang web app so reviewers always find a live, non-404 policy page matching this disclosure.

---

## Step-by-Step Publishing Guide (Chrome Web Store)

1. Register / sign in at the **Chrome Web Store Developer Dashboard**: `https://chrome.google.com/webstore/devconsole` (complete Google's one-time developer registration).
2. Download `meowlang-chrome-extension.zip` (generated from `chrome-extension/` excluding `README.md` and `CHROMEWEBSTORE.md` — also downloadable at `/download/chrome-extension.zip`).
3. Click **New Item** -> upload `meowlang-chrome-extension.zip`.
4. Fill in **Store Listing**: paste Extension Name, Short Description, Detailed Description, Category, Language, `128x128` icon (`icons/icon-128.png`), and 1–2 `1280x800` screenshots (extension popup on YouTube + MeowLang game studio).
5. Fill in **Privacy Practices**: paste the Single Purpose and Permissions Justifications above, declare **Website content** (only sent when clicked), check the 3 Data Use certifications, and set Privacy Policy URL to `https://meow-lang.vercel.app/privacy`.
6. Enter publisher email (`joseluispaladinessanchez@gmail.com`) and verify it in Account settings.
7. Click **Submit for review**. Once approved, copy your live Chrome Web Store link and replace the store link inside `CHROME_WEB_STORE_URL` in `game-source/start_server.py`.

---

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.0.0 | 2026-12-03 | Initial Manifest V3 release for MeowLang | Draft |
