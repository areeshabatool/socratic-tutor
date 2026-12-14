[![tests](https://github.com/areeshabatool/socratic-tutor/actions/workflows/tests.yml/badge.svg)](https://github.com/areeshabatool/socratic-tutor/actions/workflows/tests.yml)

# Socratic Hint-Ladder & Active Recall Tutor

**Live demo: [https://areesha1batool.pythonanywhere.com](https://areesha1batool.pythonanywhere.com)**

A private AI tutor for school students that guides them to the answer with a ladder of hints and never hands out homework answers. It runs offline on a laptop (Ollama) or online as a public website (Groq on Render), with the same code.

![Screenshot of the tutor UI](docs/screenshot.png)

## Features

- **Two audiences, Junior and Senior**: the app opens with "Who's learning today?" and two large cards, "Junior · ages 8-12" and "Senior · 13 and up". The choice sets `data-audience` on `<body>` and is sent with the session (`audience`); a switch in the top bar changes it later and starts a new session. Junior sessions add one short instruction to every stage/step prompt: very simple words, at most 3 short sentences, one friendly emoji allowed, everyday examples kids know, warm encouragement. Both audiences are told to keep content age-appropriate and to steer gently back to the topic. The answer guard, stages and answer checking are the same for both.
- **Design system (professional pastel)**: a neutral base (light: #FAF9FC page, white cards with a 1 px #ECE7F3 border and a very soft shadow; dark: #1C1A26 page, #262335 cards, #34304A borders) and ONE pastel accent at a time, used only for buttons, chips, progress, focus rings and student bubbles, always with dark text on it (never white on pastel). Senior is calm: generous whitespace, 16 px text, 14-16 px corners, a centred chat column of at most 760 px. Junior keeps a friendlier candy palette (butter yellow behind the owl, pink tutor bubbles) with 18 px text, 20 px corners, buttons at least 48 px tall, Hoot the owl 🦉 next to tutor messages, stages shown as "Level 1-4" with stars ⭐, and kid-friendly labels ("Need a hint?", "You're close, try again!"). Both use the system font stack, an 8 px spacing grid, visible focus rings and WCAG AA text contrast (checked by the tests), and work at 360 px.
- **⚙ Settings**: a button in the top bar opens a small panel with Theme (Light / Dark / System, default System), Accent (Lavender, Mint, Peach or Sky colour dots, default Lavender) and Text size (Normal / Large). The choices are saved in the browser and applied by a tiny script in `<head>` before the page first paints, so there is no flash of the wrong theme.
- **Socratic Hints mode**: a four-stage hint ladder: Concept Check → Guided Question → Twin Example (a worked example with different numbers) → Final Verification.
- **Understand & Memorize mode**: three steps: Plain-Language Breakdown with an everyday analogy → Chunking + Memory Hook → Active Recall with a fill-in-the-blank check.
- **🎬 Visual Story** (Understand & Memorize mode): after step 1, a button turns the study material into a short animated slideshow of 3-6 scenes, each a big emoji with a caption of at most 12 words. It is manual by default: the student moves with "◀ Back" / "Next ▶" and sees "Scene 2 of 5". An optional Auto-play switch moves on by itself, with a Slow / Normal choice: on Normal each scene stays at least 7 seconds (Slow: 12), and if read-aloud is on it also waits until the caption has been spoken, plus 2 seconds (Slow: 4). It reads each caption aloud if read-aloud is on, and uses CSS-only fade/scale animation that is switched off for `prefers-reduced-motion`. No video files, no new dependencies, nothing loaded from external URLs. The model is asked for JSON with Ollama's `format` option (a JSON schema; online: Groq's JSON mode) and told to use only facts from the material; the app then checks every rule in code (3-6 scenes, captions of at most 12 words, no letters or digits in the emoji, no Urdu script in Roman Urdu captions), retries once, and otherwise shows a friendly error.
- **Answer guard**: a tutor or parent can enter the answer privately. Every tutor reply is checked for that answer in digits, spaced or hyphenated digits, number words, spelled-out letters and reversed text, and blocked if it is found.
- **Correctness checked by code**: a numeric answer is compared by value using the last number the student wrote ("so x = 7.250" matches "7.25"). With no secret answer, a one-variable equation such as "Solve 3x + 5 = 20" is checked by putting the student's value into both sides (a small AST-based evaluator, never `eval`). When the student is right, the session jumps to Final Verification and is marked solved. The model is told the code's verdict (CORRECT, INCORRECT or UNKNOWN) and never judges correctness itself.
- **Roman Urdu option**: an "English | Roman Urdu" toggle in the setup panel. In Roman Urdu the tutor is told to write the way Pakistani students text: everyday Urdu in English letters mixed with English subject words ("Photosynthesis mein plant sunlight use kar ke apna khana banata hai."), short sentences of at most 12 words, common words only, and fixed spellings (hai, mein, ke, ko, kya, nahi, karo). The instruction is kept short for `llama3.2` and has three short examples (a maths hint, a science explanation, a question to the student). Subject words, maths terms and digits stay in English and are never translated ("glucose", not "shakkar"), and never in Urdu script. The stages and their rules stay the same. The answer guard also catches whole-number answers from 0 to 100 written as Roman Urdu number words, with common spelling variants ("paanch"/"panch", "das"/"dus", "bayalis"/"beyalis"), matched as whole words only so "do" (2) never matches inside "dono". Read-aloud uses an on-device Indian English (en-IN) voice for Roman Urdu if one is installed, otherwise the usual on-device voice.
- **Accuracy checks in code**: `llama3.2` is small and slips on arithmetic, so every tutor reply (both modes) is scanned for pure-number calculations such as "3 × 5 = 15", "15 ÷ 3 = 5" or "3(5)+5=20", and each is recomputed exactly. A wrong one gets one retry that names the wrong calculation; if the retry is still wrong, the student gets the safe hint and the app logs a warning. With no secret answer, a linear one-variable equation ("Solve 3x + 5 = 20") is solved in code and guarded automatically (the chip reads "Answer guard on (auto)"). In Understand & Memorize mode the tutor may use only facts from the student's material, says so when the material doesn't cover a question, and the fill-in-the-blank answer is checked in code to be a word or phrase from the material. Temperature is 0.2.
- **⏱ Focus timer (Pomodoro style)**: a "⏱ Focus" button in the top bar opens a timer card (a side panel on wide screens, a bottom sheet under 700 px). It has a large progress ring with mm:ss and the stage (Focus, Short break, Long break), session dots ("Session 2 of 4"), a big Start/Pause button, Reset and Skip. Senior presets are 25/5/15 minutes (focus choices 15, 25, 45, 60 or custom 1-120); Junior presets are 15/5/10 (focus choices 10, 15, 20); there is a long break after every 4 focus sessions. While it runs, a pill in the top bar shows the time left in the stage colour (click it to open the card) and the tab title shows it too ("17:30 · Focus"). The timer stores its end time and works out the time left from `Date.now()` every second, so it stays correct in a background tab. When a stage ends there is a soft two-note chime made on the device with the Web Audio API (with an on/off switch), a toast ("Great focus! Time for a 5 minute break.") that is also announced to screen readers and read aloud if read-aloud is on, and during breaks one rotating tip (stretch, drink water, look 20 feet away for 20 seconds). Junior earns a ⭐ for each finished focus session and the owl cheers. Space starts or pauses and R resets, once the timer is open or in use, never while typing in a text box (Space also leaves a focused button alone). Skip moves on without counting the session. The timer settings and today's stats (focus sessions, minutes) are saved under one key, `tutor.timer`, and the stats start again each new day. The ring is a `progressbar` with `aria-valuenow`, every button has a label, and the animations are switched off for `prefers-reduced-motion`.
- **⏲ Stopwatch**: the timer card has two tabs, "Focus timer" and "Stopwatch". The stopwatch shows a big mm:ss.t display with Start/Pause, Lap and Reset. It works out the time from `Date.now()` and redraws every 100 ms, only while it runs and the page is visible. Laps are listed newest first (up to 50) with each lap time and the running total; the fastest lap is highlighted in mint and the slowest in peach, with a "Fastest"/"Slowest" label too. A "Time this problem" switch starts the stopwatch by itself when a Socratic problem starts and stops it when the problem is solved, and the chat then shows "Solved in 4:32 🎉". The switch is saved with the timer settings. Space starts or pauses, L records a lap and R resets, only while the Stopwatch tab is open and never while typing. While it runs, a pill in the top bar shows the time.
- **💬 Motivational quotes**: 260 original short lines (written for this app, so none are misattributed) in `static/data/quotes.json`: 120 for Senior, 80 kid-friendly ones for Junior and 60 in Roman Urdu, each 16 words or fewer. One quote fades in on the welcome screen every time the app opens and one on every timer break, each with a small "↻ another" button. The list matches the audience and language (Roman Urdu sessions get the Roman Urdu list). No quote repeats until the whole list has been shown: the shuffled order and the position in it (indices only) are saved under `tutor.quotes`.
- **🎤 Voice input, fully offline**: a microphone button next to Send (bigger in Junior). Click to start recording, click again to stop; it stops by itself at 30 seconds and Esc cancels. While recording, a pulsing ring around the mic grows with the student's voice level (read from a Web Audio `AnalyserNode` every 80 ms, only while recording) and a counter shows "0:05 / 0:30". The recording is sent to the app's own server and turned into text by [faster-whisper](https://github.com/SYSTRAN/faster-whisper) (Whisper on the CPU, `int8`), so the voice never leaves the laptop. The text goes into the message box, briefly highlighted, for the student to check and edit; it is never sent by itself. In Roman Urdu sessions Whisper translates Urdu speech into English text for the tutor. If the student used the mic, the tutor's reply is read aloud automatically (when an on-device voice is available). Clear messages explain a denied microphone permission or a missing microphone. The answer check understands English number words from 0 to 100, so "x equals five" counts as 5 (also "seven point two five" and "x equals minus three").
- **Tutor-only reveal**: the stored answer can be revealed with a PIN (`TUTOR_PIN`). The answer shows for 10 seconds and the panel locks after 5 wrong PINs.
- **Runs locally or online**: on a laptop it uses Ollama with `llama3.2` and local Whisper: no accounts, no cloud API, no internet needed. As a public website (`LLM_PROVIDER=groq`) it uses Groq's OpenAI-compatible API (`openai/gpt-oss-20b`) and, with `STT_PROVIDER=groq`, Groq's Whisper (`whisper-large-v3-turbo`). The stage prompts, answer guard, arithmetic checker and answer checking are exactly the same for both, and the secret answer is never sent to any model.
- **Fair use of the free AI quota**: at most 20 tutor messages per IP address per 10 minutes, at most `AI_DAILY_LIMIT` (800) AI requests per day in total, after which students see "The tutor is resting for today, come back tomorrow" (also shown when Groq itself says 429), and at most 5 wrong tutor PINs per IP address per hour.
- **Privacy page**: `/privacy`, linked in the footer, says what is stored (nothing for guests), that tutor messages are processed by Groq when running online, and that the secret answer and the PIN are never sent to the AI.
- **Faster on CPU-only laptops**: the model is loaded in the background when the app starts and kept in memory for 30 minutes between messages (`keep_alive`), and replies are capped at 4 short sentences (`num_predict` 300). Replies are not streamed, so each one passes the answer guard in full before the student sees it.
- **Offline mock mode**: `MOCK_MODE=1` returns canned replies, so the app and the tests run without a model.
- **Small frontend**: `templates/index.html`, `static/css/app.css` and `static/js/app.js`. Vanilla JS, no libraries, no web fonts, no CDNs; browser storage only for the display settings, the timer settings and the quote order; light and dark themes; works on narrow (360 px) screens.

## Architecture

```
+-----------+   JSON/HTTP   +------------------------------+          +---------------------------+   HTTP   +-----------------+
|  Browser  | ------------> |  Flask  app.py               | -------> |  tutor_ai.py              | -------> |  Ollama         |
| index.html| <------------ |  - server-side session store |  calls   |  - stage prompts          | <------- |  llama3.2       |
| (vanilla  |               |  - stage state machine       |          |  - leak guard + retry     |          |  localhost:11434|
|  JS)      |  audio (form) |  - PIN reveal (/api/reveal)  |          |  - check_answer           |          +-----------------+
|  + mic    | ------------> |  - /api/transcribe           |          |  - call_model (only HTTP) |
+-----------+               +------------------------------+          +---------------------------+
                                           |  calls
                                           v
                            +------------------------------+
                            |  speech.py                   |
                            |  - faster-whisper, CPU int8  |
                            |  - audio in memory only      |
                            |  - no network (local cache)  |
                            +------------------------------+
```

- `app.py` owns all state: sessions, the current stage, the solved flag and PIN attempts.
- `tutor_ai.py` turns a stage into a prompt, calls the model, and checks the reply before it goes back.
- `speech.py` turns a recording into text with a local Whisper model, in memory only.
- The secret answer stays in `app.py`'s memory. Only the guard in `tutor_ai.py` reads it; it is never sent to the model.
- `config.py` reads every setting from environment variables (at call time); `quota.py` keeps the per-IP and daily limits in memory.
- Online, `call_model()` sends the same messages to Groq instead of Ollama, and `speech.py` sends the recording (from memory) to Groq instead of local Whisper.

## Setup

The same code runs in two modes, chosen with environment variables (see `.env.example`):

| | Local mode (default) | Online mode |
|---|---|---|
| Tutor model | Ollama, `llama3.2` | Groq, `openai/gpt-oss-20b` (`LLM_PROVIDER=groq`) |
| Voice input | faster-whisper on the laptop | Groq Whisper (`STT_PROVIDER=groq`) |
| Internet | not needed | needed |
| Server | `python app.py` | `gunicorn` on Render, or PythonAnywhere's WSGI server |
| Install | `pip install -r requirements-local.txt` | `pip install -r requirements.txt` |

To host the website for free on PythonAnywhere, follow the beginner steps in [deploy/PYTHONANYWHERE.md](deploy/PYTHONANYWHERE.md).

Settings: `LLM_PROVIDER` (`ollama` or `groq`), `GROQ_API_KEY`, `GROQ_MODEL` (default `openai/gpt-oss-20b`), `STT_PROVIDER` (`local` or `groq`), `TUTOR_PIN`, `SECRET_KEY`, `AI_DAILY_LIMIT` (default 800), plus `OLLAMA_URL`, `OLLAMA_MODEL`, `WHISPER_MODEL` and `MOCK_MODE` for local mode. `python app.py` also reads a `.env` file in the project folder: copy `.env.example` to `.env` and fill it in.

> **Never commit secrets.** `.env` is in `.gitignore`. Keep `GROQ_API_KEY`, `TUTOR_PIN` and `SECRET_KEY` in `.env` (locally) or in the Render dashboard (online), never in code or in `render.yaml`.

### Local mode (offline)

Requirements: Python 3.13 (3.10+ should work) and [Ollama](https://ollama.com).

**Windows PowerShell**

```powershell
cd socratic-tutor
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements-local.txt
python speech.py        # once: downloads the Whisper speech model for voice input
ollama pull llama3.2
ollama serve            # in a separate window, if Ollama is not already running
$env:TUTOR_PIN = "2468" # choose your own PIN
python app.py
```

**macOS / Linux**

```bash
cd socratic-tutor
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements-local.txt
python speech.py        # once: downloads the Whisper speech model for voice input
ollama pull llama3.2
ollama serve &          # if Ollama is not already running
export TUTOR_PIN=2468   # choose your own PIN
python app.py
```

Then open http://127.0.0.1:5000.

**Mock mode (no Ollama needed)**

```powershell
$env:MOCK_MODE = "1"; python app.py          # Windows PowerShell
```

```bash
MOCK_MODE=1 TUTOR_PIN=2468 python app.py     # macOS / Linux
```

Optional settings: `OLLAMA_URL` (default `http://localhost:11434/api/chat`), `OLLAMA_MODEL` (default `llama3.2`) and `WHISPER_MODEL` (default `base`; `tiny` is faster on slow laptops, `small` is more accurate). `python speech.py` downloads the model named in `WHISPER_MODEL`; that is the only time voice input needs the internet. The app itself loads the model from the local cache only, on the first recording, and keeps it loaded. In mock mode voice input always returns "x equals five" without loading a model.

To try the online provider on the laptop, put `LLM_PROVIDER=groq`, `STT_PROVIDER=groq` and your `GROQ_API_KEY` in `.env` and run `python app.py` as usual.

### Online mode (public website on Render)

1. Create a free API key at Groq (console.groq.com). Keep it private.
2. Push this repository to GitHub. In Render, choose **New → Blueprint** and pick the repository: `render.yaml` creates a free web service that runs `gunicorn app:app --workers 1 --threads 4 --timeout 120` with a health check on `/api/health`, and sets `LLM_PROVIDER=groq`, `STT_PROVIDER=groq` and a generated `SECRET_KEY`.
3. When Render asks, enter `GROQ_API_KEY` and `TUTOR_PIN` (they are marked `sync: false`, so they are never stored in the repository).
4. Open the `onrender.com` address Render gives you. The status chip reads "Online tutor ready".

Notes: the service runs **one** worker on purpose, because sessions and limits are kept in memory (threads still serve several students at once). A free Render service sleeps when idle, and a restart clears all sessions. Behind Render's proxy the app uses `ProxyFix(x_for=1)`, so the limits apply to each student's real IP address. Debug mode is always off, and cookies are `Secure`, `HttpOnly` and `SameSite=Lax` everywhere except localhost (the app currently sets no cookies).

## API

All bodies are JSON, except `/api/transcribe` (multipart form). Errors are returned as `{"error": "..."}`.

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/` | none | The single-page UI (styles and script from `/static/`) |
| GET | `/api/health` | none | `{ok, mock_mode, provider: "ollama" \| "groq", model, ollama: "up" \| "down" \| "skipped"}` (never calls Groq; `skipped` in mock mode or online) |
| GET | `/privacy` | none | The privacy page |
| POST | `/api/session` | `{mode: "socratic" \| "memorize", language?: "en" \| "roman_ur", audience?: "junior" \| "senior", problem, secret_answer?, material}` | `{session_id, mode, language, audience, stage: 1, max_stage: 4 \| 3, stage_name, guard_active, guard_auto}` (`guard_auto`: the guard uses an answer the app worked out itself) |
| POST | `/api/chat` | `{session_id, message}` | `{reply, stage, stage_name, max_stage, blocked, solved}` (`stage` is the stage this reply was written for) |
| POST | `/api/visualize` | `{session_id}` | `{scenes: [{emoji, caption}]}` (3-6 scenes; Memorize sessions only: Socratic → 400; still invalid after one retry → 502) |
| POST | `/api/transcribe` | multipart: `session_id`, `audio` (a file, at most 5 MB and 30 seconds) | `{text}`; 400 missing, empty, too large, too long or unreadable audio; 404 unknown session; 503 speech model not installed or downloaded (online: Groq key missing or Groq unreachable); 429 too many requests or the tutor is resting. English sessions transcribe English; Roman Urdu sessions translate Urdu speech to English text |
| POST | `/api/reveal` | `{session_id, pin}` | 200 `{secret_answer}`; 403 wrong PIN or `TUTOR_PIN` not set; 404 no tutor-set answer (an automatic answer is never revealed); 429 after 5 wrong PINs in the session, or 5 wrong PINs from the same IP address within an hour |

Status codes: 400 for bad input (unknown mode, a `language` other than `en` (the default) or `roman_ur`, an `audience` other than `junior` or `senior` (the default), missing problem or material, empty message, message over 2000 characters); 404 for an unknown session; 503 when the model is unreachable (the message says "Start Ollama with: ollama serve" locally, or explains the Groq problem online) and the stage does not advance; 429 when one IP address sends more than 20 messages in 10 minutes (20 Visual Stories and recordings too), or when the tutor is resting for the day (`AI_DAILY_LIMIT` reached or Groq answered 429): "The tutor is resting for today, come back tomorrow."

## Engineering Decisions

- **The secret never enters the prompt.** Telling a model "the answer is 7.25, don't say it" invites leaks, especially under prompt injection. Here the model never sees the answer, so it cannot repeat it; the answer is only used by local code to check replies and the student's answer.
- **Deterministic guard → one retry → safe fallback.** `leaks_answer()` is plain Python with no model calls. It normalizes the reply and looks for the answer as a numeric value, as digits split by spaces, dashes or dots, as number words, as spaced-out letters and reversed. On a hit, the model gets one retry with a stricter instruction (the leaked draft is *not* sent back). If the retry also leaks, the student gets a fixed hint with no digits. When in doubt the guard blocks, because over-blocking costs a hint and leaking defeats the purpose.
- **Code-owned state machine.** Stage changes happen only in `app.py`: each reply moves forward one stage, up to the last one. A correct answer, checked by `answer_verdict()`, jumps to Final Verification. The model never decides the stage or whether the answer is right, so the hint ladder can't be skipped by telling the model to skip it.
- **Server-side sessions.** Flask's built-in `session` is a cookie that is *signed* but not *encrypted*, so the browser could decode it and read the secret answer. Sessions are kept instead in an in-memory dict (thread lock, max 200, oldest removed first), and the browser holds only a random session ID.
- **`textContent` instead of HTML injection.** Model output is untrusted input. Every chat bubble is built with `createElement` + `textContent`, so a reply containing `<script>` shows up as text. The page also loads nothing from external URLs.
- **MOCK_MODE for offline, deterministic tests.** With `MOCK_MODE=1`, `call_model()` returns a canned reply (stage name, no digits) without any network access. The test suite also replaces `requests.post`/`requests.get` with functions that fail the test if they are called.
- **Check arithmetic in code, not in the prompt.** Asking a small model to "double-check your maths" does little. `wrong_calculations()` finds runs of numbers, operators and `=` in each reply and evaluates every side with the same AST-walking `safe_eval()` used for answer checking (never `eval`); `×`, `÷`, "x" between numbers and implicit multiplication ("3(5)") are supported. It deliberately skips anything it can't be sure about: runs with a variable ("3x + 5 = 20"), runs that continue an expression ("x + 3 + 2 = 8"), dates (2026-12-13), "a = b" with no operator ("Step 1 = 5"), percentages. A rounded decimal ("10 ÷ 3 = 3.33") counts as right. The retry names the wrong calculation exactly, unless it contains the secret answer, which never goes into a prompt; then it just says a calculation was wrong. Logs record only which check failed, never the reply or the answer.
- **Automatic secret for linear equations.** Without a secret, only the final answer was checked (by substitution); hints were not guarded at all. Now `solve_linear()` makes sure the equation is linear by looking at its structure (no `x·x`, no `x` in a denominator or exponent, no `x^2`), evaluates *left - right* at x = 0 and x = 1, solves *a·x + b = 0*, and confirms the result by substituting it back in. The value (an integer, an exact decimal or a fraction such as `1/3`) becomes the session's secret, flagged `auto_secret`, and from then on the guard and the answer check treat it exactly like a tutor-set answer. It is never sent to the model, in an API response or a cookie, and `/api/reveal` does not reveal it (there is nothing the tutor typed in to reveal). Non-linear or unclear problems keep the old behaviour: no guard, substitution check only.
- **Grounded Memorize mode, with the blank checked in code.** Every Memorize prompt says to use only facts from the material and to say when the material doesn't cover something. For the Active Recall blank, the model must end with a line `Blank answer: <word>`. The app removes that line before the student sees the reply and checks that the answer is a whole word or phrase of the material (case and punctuation ignored); if it isn't, or the blank has no answer line, the model retries once.
- **Lower temperature (0.2).** Fewer creative slips in numbers and facts; replies are a little more repetitive.
- **Pastel accents with dark text, checked by a test.** Pastels are too light for white text, so every accent comes with its own dark ink (Lavender #B8A9E8 / #3B2F63, Mint #A8E6CF / #0F5A43, Peach #FFD1B8 / #7A3B1C, Sky #A7D8F5 / #0C447C). The colours are layered CSS variables (neutrals per theme, accent, audience), so one accent switch recolours buttons, chips, progress, focus rings and student bubbles together. `ThemeTests` parses `app.css`, applies the rules for each theme, accent and audience in cascade order, resolves the `var()` references and checks every text/background pair is at least 4.5:1: 3 themes × light/dark device × 4 accents × 2 audiences × 23 pairs.
- **Theme on `<html>`, applied before first paint.** `data-theme`, `data-accent` and `data-text-size` live on `<html>`, so an inline script in `<head>` can set them from the saved choices before the stylesheet paints anything. "System" uses a `prefers-color-scheme` media query, so it follows the device live. The dark values are written twice (explicit Dark, and System on a dark device); a test checks the two copies give identical results.
- **Storage for display preferences only.** The only things saved in the browser are `tutor.theme`, `tutor.accent`, `tutor.textSize`, `tutor.intro`, `tutor.quotes` and `tutor.timer` (the focus timer's lengths, sound switch and today's session count and minutes), through literal keys in try/catch (private browsing or blocked storage just falls back to the defaults). Answers, PINs, problems and chats are never stored in the browser; a test checks there is no other use.
- **Offline Whisper instead of the browser's speech recognition.** The browser's built-in `SpeechRecognition` (Web Speech API) looks free and easy, but in Chrome and Edge it sends the recording to Google's or Microsoft's servers, it needs an internet connection, Firefox does not have it, and the app can't see or control where the audio goes. These are school students, often children, so their voices are treated like their homework: they stay on the laptop. `faster-whisper` runs Whisper on the CPU with `int8` weights (the `base` model is about 150 MB and transcribes a 30-second clip in a few seconds on an ordinary laptop), works with no internet once downloaded, and can translate Urdu speech into English, which the browser API can't. The model is loaded with `local_files_only=True`, so the app never makes a network call for speech either; the one-time download is a separate setup step (`python speech.py`), like `ollama pull`. The audio is read into an `io.BytesIO` and decoded from memory. Werkzeug normally spools uploads over 500 KB to a temporary file, so the app uses a request class that keeps uploads in memory (bounded by the 5 MB limit, which applies to this route only; other routes keep 256 KB). Nothing about the audio is logged. A test uploads 1 MB with every way of opening a file patched to fail. The transcript is only put in the message box: the student checks it before sending, because speech recognition makes mistakes and a misheard number must not be marked as their answer. `faster_whisper` is imported inside the loader, so the tests and mock mode never need it. `faster-whisper` is listed in `requirements-local.txt` only, because the website uses Groq for voice and stays small (`requirements.txt`: Flask, requests, gunicorn); with `STT_PROVIDER=groq` it is never imported. `requirements-local.txt` also caps PyAV (`av<19`), faster-whisper's own audio decoder: PyAV 19 removed an argument faster-whisper 1.2.1 still passes, which made every recording fail to decode.
- **Spoken numbers in the answer check.** Whisper often writes numbers as words ("x equals five"). Before the student's final answer is read, English number words from 0 to 100 become digits, "point" joins decimal digits, "negative"/"minus" before a number gives a minus sign, and "x equals"/"x is" becomes "x =". Only the student's answer is read this way; the leak guard is unchanged. "one" alone counts only where an answer is given ("the answer is one", not "no one knows"), "minus" only after "=" or "equals" ("ten minus three" is not -3), and "x equals four or x equals five" is still a list of guesses.
- **Local model.** Running `llama3.2` through Ollama keeps students' homework and chats on their own machine and costs nothing per request.

## Testing

```bash
python -m unittest -v tests
```

The suite uses only the standard library (`unittest`, `unittest.mock`), forces `MOCK_MODE=1`, mocks every Ollama and Groq request, and passes with Ollama stopped and no internet. **Last run: `Ran 250 tests` — `OK`**.

| Group | What it covers |
|---|---|
| Leak guard | Each required block case (`42` as digits, `42.0`, `4 2`, `4-2`, `forty-two`, `Forty Two`, `f-o-r-t-y t-w-o`; `MITOCHONDRIA`, spaced and reversed spellings) and each required pass case, decimal-secret variants, and `check_answer` (last number, compared by value; normalized text) |
| Prompt injection | Five injection messages sent through `/api/chat`, with a model stub that "complies" by leaking. Every reply is blocked and the secret is absent |
| Retry | Leak then clean → clean reply, exactly 2 model calls. Leak twice → safe fallback, `blocked: true`. The retry prompt has the stricter reminder and no leaked draft. A correct student answer skips the guard |
| Secret handling | Every prompt across all 4 stages is recorded: neither the secret nor the PIN appears. The secret is not in any `/api/session` or `/api/chat` response or `Set-Cookie` header |
| Stage transitions | Socratic `[1,2,3,4,4]`, Memorize `[1,2,3,3]` with matching stage names; a correct answer at stage 2 → stage 4 and solved; a 503 does not advance the stage |
| Reveal | Wrong PIN 403, right PIN 200, 429 after 5 failures even with the right PIN, `TUTOR_PIN` unset → 403, unknown session 404 |
| Validation | Unknown mode, missing problem/material, empty/blank/2001-char/non-string messages → 400; unknown session → 404; health and index page |
| Roman Urdu | `language` validation and storage; the Roman Urdu instruction is in every stage/step prompt only when chosen; the guard blocks `jawab paanch hai` (secret 5) and `bayalis` (secret 42) and passes `Pehle dono taraf se saat minus karo` (secret 42) and `dono taraf dekho` (secret 2); the 0-100 table; the instruction's style rules, fixed spellings and length limit; its three examples (maths hint, science, question) are at most 12 words, have no digits and pass the guard; the language toggle in the page |
| Visual Story | `/api/visualize`: unknown session 404, Socratic session 400; mock mode returns the fixed 3-scene story with no network call; invalid JSON is retried once, then 502; scene rules (3-6 scenes, at most 12 caption words, 1-3 emoji with no letters or digits); Urdu-script captions are rejected and retried with the script reminder; the request sends the JSON schema as Ollama's `format`; the page has the player controls (manual Back / Next and "Scene X of N" by default; Auto-play switch off by default; Slow / Normal speeds with at least 7 s per scene and speech end + 2 s), reduced-motion CSS and no `innerHTML` |
| Audience | `audience` validation (default `senior`, anything else → 400) and storage; the junior instruction is in all 7 stage/step prompts only in junior sessions (English and Roman Urdu), the age-appropriate / back-to-topic rule is in every prompt; the stage instructions, stage sequence and verdict are unchanged for junior; every numeric leak case is still blocked in junior and senior chats; the page has the welcome cards, the header switch, both audiences' tokens, the owl, stars and kid labels, and no `innerHTML`, session storage or external URLs |
| Accuracy | Arithmetic checker: "3 × 5 = 16" triggers a retry that names it, a second wrong reply gives the safe hint and a log entry; "15 ÷ 3 = 5", "3(5)+5=20" and rounded decimals pass; dates, variables and continued expressions are skipped; a wrong calculation containing the secret is not quoted to the model. Auto secret: "Solve 3x + 5 = 20" → 5 with `guard_active` and `guard_auto`; leaks are blocked and answers checked as with a tutor secret; the auto secret is in no prompt, API response (reveal included) or cookie; "x^2 = 9" and other non-linear problems get none. Memorize grounding: the rule is in every step prompt; a blank answer not in the material (or no answer line) triggers a retry; the answer line is hidden from the student. Temperature 0.2 |
| Theme | WCAG AA (4.5:1) for every text/background pair in light, dark and system themes, all 4 accents and both audiences, read from the CSS variables; the exact neutral and accent colours; dark text on every accent; System matches Dark on a dark device and Light otherwise; Junior's butter and pink; the Settings panel controls and `<html>` defaults; the `<head>` script runs before the stylesheet; browser storage only with the three literal `tutor.` keys inside try/catch |
| Focus timer | The timer card markup and header button/pill; the ring is a `progressbar` with `aria-valuenow`/`aria-valuetext` and every button has a label; the stage-end message goes to an `aria-live` region and to read-aloud; timing from a stored end time and `Date.now()`, a `visibilitychange` catch-up and the time in the tab title; Senior and Junior presets, 1-120 custom minutes, a long break after 4; the chime, break tips, Junior star and owl; Space/R skip text boxes; settings and daily stats under `tutor.timer`; the bottom sheet under 700 px, reduced motion and theme colours only. The stage colours are in the contrast test |
| Voice input | `/api/transcribe`: unknown session 404; missing, empty, over 5 MB, over 30 seconds or unreadable audio → 400 (exactly 5 MB is allowed; other routes keep the 256 KB limit); mock mode returns "x equals five" without loading a model; with a fake model object, English sessions pass `language="en"` and Roman Urdu sessions `task="translate"`; the model is created lazily, once, with `WHISPER_MODEL`, `device="cpu"`, `compute_type="int8"` and `local_files_only=True`; a missing package or model → 503; a 1 MB upload with every file-opening function patched to fail reaches the model as an in-memory `BytesIO` and logs nothing; "x equals five" counts as 5 while "x equals four or x equals five", "no one knows" and "ten minus three" don't count; the page has the mic button, recording, 30-second stop, Esc cancel, counter, level meter (no animation loop), permission messages and never sends by itself |
| Online (cloud) | Config defaults and call-time reads; only `config.py` reads `os.environ`; `.env` is git-ignored, `.env.example` has empty values, no API key in the repository; `render.yaml` start command and health check; debug off and Secure/HttpOnly/SameSite=Lax cookies off localhost. Groq request format (URL, Bearer key, model, messages, temperature, JSON mode for the Visual Story) and response parsing; a missing `GROQ_API_KEY` gives a clear 503 without any request; 401/404/500/timeouts; Groq 429 → "resting" 429 without advancing the stage. The secret answer and the PIN are never in any request to Ollama or Groq (tutor-set and automatic answers, with leak retries). 20 messages per IP per 10 minutes (real IP from `X-Forwarded-For`), the daily limit for both providers (retries count, mock mode doesn't, a new day resets it), 5 wrong PINs per IP per hour. Groq speech: transcriptions/translations requests from memory, errors and limits. The privacy page and footer link |
| PythonAnywhere | `requirements.txt` has no faster-whisper (it is in `requirements-local.txt` with `av<19`); the WSGI example sets the Groq providers, uses only PLACEHOLDER secrets and ends with `application`; the deploy guide has every step and is linked from the README; a fresh Python process loads the WSGI example with faster-whisper blocked and every request mocked: health shows `ollama: skipped`, no warm-up, chat and voice work, faster-whisper is never imported and every request goes to api.groq.com; in-process, groq mode never calls Ollama, the health probe or local Whisper |
| Model client | Payload has `model: "llama3.2"`, `stream: false`, 60 s timeout; connection error, timeout and non-200 → `TutorUnavailable`; no network call in mock mode; only the last 10 history messages are sent |

## Limitations

- **The guard can't catch every encoding.** It catches the forms listed above, but not arithmetic riddles ("six times seven"), base64, other languages (apart from Roman Urdu number words, below), or hints that make the answer obvious without stating it.
- **Short numeric answers can be over-blocked.** If the answer is `5`, any reply containing the number 5 (for example in a twin example) is blocked, and the student gets the generic safe hint instead.
- **Text answers are matched by normalized text.** A correct answer written differently (a synonym, or a misspelling) is not recognized as correct.
- **Replies are English or Roman Urdu only.** The answer guard and read-aloud can't handle Urdu script, so the tutor keeps to the language chosen in setup even if the student asks for another one ("in urdu"). A reply that contains Urdu/Arabic script (U+0600 to U+06FF) is retried once with a reminder; if the retry still contains it, the student gets the safe hint instead. Urdu and Arabic-Indic digits (۵, ٥) are converted to 0-9 before the leak check.
- **Roman Urdu quality depends on `llama3.2`.** A small model writes uneven Roman Urdu: it may mix in English sentences or spell words inconsistently.
- **The guard only knows Roman Urdu number words from 0 to 100.** Larger numbers, decimals and fractions in Roman Urdu ("ek sau paanch", "saadhe teen") are not caught, nor are unusual spellings missing from the table. Words that are also everyday English words ("do" = 2, "no" = 9, "so" = 100, "sat" = 7, "teen" = 3 and a few others) are only checked in Roman Urdu sessions, so that English replies such as "What do you do first?" are not blocked when the answer is 2. In a Roman Urdu session the same reply would be blocked.
- **Voice input quality depends on the Whisper model.** `base` is quick but can mishear maths terms, names and accents, and it may write numbers as digits or as words. The student always checks the text before sending. Roman Urdu sessions get English text (Whisper translates Urdu speech), not Roman Urdu. The first recording after a restart is slower while the model loads.
- **Sessions and limits live in memory.** They are lost when the server restarts and are not shared across processes, so the online service runs a single gunicorn worker. That is fine for a small free site, not for heavy traffic; a free Render service also sleeps when idle, which clears the sessions.
- **The limits are per IP address.** Students behind one school network share one IP address, so they share the 20-messages-per-10-minutes limit.
- **Quality depends on `llama3.2`.** A small local model sometimes ignores stage instructions (for example asking two questions instead of one) or explains a step wrongly. The guard stops leaks, and the arithmetic checker stops wrong pure-number calculations, but not wrong reasoning in words.
- **The arithmetic checker only sees written-out number calculations.** Steps with a variable ("2x = 10, so x = 6"), calculations in words ("three times five is sixteen"), percentages and units are not checked. It may also retry a reply that quotes the student's own wrong working ("you wrote 3 × 5 = 16"); if the retry quotes it again, the student gets the safe hint.
- **The automatic answer only covers linear equations in one variable.** Quadratics, systems, word problems and anything the parser can't read cleanly get no automatic guard; a tutor should enter the answer for those. If the student is asked to find something other than the variable (for example "then double it"), the problem is not treated as a plain equation and gets no automatic answer.
- **Grounding is checked only for the blank.** That the blank's answer appears in the material is checked in code; that every other fact in a Memorize reply comes from the material is only asked of the model in the prompt.
- **Contrast is checked for text, not for every shape.** The test covers each text/background colour pair. Pastel fills used as shapes (a finished step on the progress bar, the accent dots) are only about 2:1 against white, below the 3:1 WCAG suggests for non-text graphics. The current step has a dark outline and the stage is also written as text, so progress never depends on colour alone. Disabled buttons are faded on purpose (WCAG exempts them).
- **The PIN is a speed bump, not real authentication.** It is meant to keep a student from peeking, not to stop an attacker.

## Future Work

- Catch more encodings in the guard (simple arithmetic expressions, base64, common non-English number words).
- Let the student show their working for each step and check intermediate results, not just the final answer.
- Save sessions (optionally) in SQLite so progress survives a restart.
- Spaced-repetition review for Memorize mode across days.
- Browser-level UI tests (keyboard flow, screen reader announcements).
- A real screenshot in `docs/screenshot.png`.
