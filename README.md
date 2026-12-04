# Meow Lang 🐱
### *Learn languages with the curiosity and agility of a cat*

**Meow Lang** is a web-based language immersion and dictation/typing platform built with **Flask**, **Turso (libSQL)**, and **Vercel**. Practice listening, reading, typing, and voice dictation using real YouTube videos and songs across **English, Spanish, French, and Chinese (Simplified / Traditional)** with an interactive pixel cat companion.

---

## ✨ Key Features

* **📺 Video & Music Practice Studio:** Single-screen practice layout with YouTube playback controls (`Play`, `Repeat`, `Next`, `Speed`), Easy/Hard modes, and automatic line merging for word-by-word captions.
* **🇨🇳 Chinese Mode (`简体` / `繁體` + `拼音 Pinyin`):** Instant conversion between Simplified and Traditional Chinese (`zhconv`) plus tone-marked **Pinyin** (`pypinyin`) toggle — alongside **IPA** phonetic transcription for English.
* **⚡ Multi-Tier Caption & Lyrics Pipeline:** Uses persistent **Turso** cache first, then YouTube captions (`youtube-transcript-api`), synced lyrics (`lrclib.net`), and optional local AI audio transcription (`yt-dlp` + `faster-whisper` when running locally).
* **🎙️ Voice Dictation & Special Characters:** Integrated Web Speech API dictation plus quick-insert accent buttons for Spanish and French.
* **🏆 Persistent Accounts & Leaderboard:** User registration, password hashing, and global leaderboard stored in **Turso (libSQL)** (with automatic local SQLite fallback offline).
* **🐱 Interactive Footer Cat:** Pixel cat mascot that walks, sleeps, crosses walls cleanly, and reacts to clicks.

---

## 🛠️ Tech Stack

* **Backend:** Python 3 / Flask (`game-source/start_server.py`, WSGI `app.py`)
* **Database:** **Turso (libSQL over HTTPS `/v2/pipeline`)** with local SQLite fallback
* **Deployment:** **Vercel** (`vercel.json` + CDN static assets + serverless Python)
* **Frontend:** Vanilla HTML/CSS/JS (WCAG-compliant dialogs, keyboard focus, `prefers-reduced-motion` support)

---

## 📂 Repository Structure

* **`game-source/`**: Main Flask web application, Vercel config (`vercel.json`, `app.py`), Turso DB adapter, templates, and static assets.
* **`chrome-extension/`**: Lightweight Manifest V3 Chrome extension to send YouTube captions straight from the user's browser to MeowLang (bypasses cloud IP blocks).
* **`web-landing/`**: Multi-language desktop edition landing site (`en`, `es`, `fr`, `zh`).

---

## 🚀 Running Locally

```bash
cd game-source
python -m venv ../.venv
# Activate venv, then install web deps (or requirements-local.txt for Whisper AI audio):
pip install -r requirements.txt
cp .env.example .env   # Add TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (optional; uses local SQLite if omitted)
python start_server.py
```

---

## 👤 Author

**José Luis Paladines Sánchez**  
ESPOL — `josepala@espol.edu.ec`
