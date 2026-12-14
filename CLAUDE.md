# Socratic Hint-Ladder & Active Recall Tutor

Flask app that coaches school students with hints and active recall and never gives direct homework answers. The same code runs offline on a laptop (Ollama + local Whisper) and online as a public website (Render + Groq).

## Files
- `config.py`: the ONLY place that reads `os.environ` (all settings, read at call time); `load_env_file()` reads a local `.env` for `python app.py` only
- `quota.py`: in-memory limits: `RateLimiter` per IP (chat, extra = Visual Story + voice, PIN), `DailyCounter` (`AI_DAILY_LIMIT`); `reset_all()` (tests call it in `setUp`)
- `app.py`: Flask routes, server-side session store, deterministic stage progression, PIN reveal, `/api/transcribe` (`InMemoryRequest` keeps uploads in memory), `/privacy`, `ProxyFix(x_for=1)`, cookie settings
- `speech.py`: voice input: `STT_PROVIDER=local` → lazy `WhisperModel` (faster-whisper, CPU int8, `local_files_only=True`); `groq` → `_groq_transcribe()`; `transcribe()`, `python speech.py` = one-time model download
- `tutor_ai.py`: `call_model()` (Ollama or Groq), stage prompts, `leaks_answer()`, `check_answer()`, `answer_verdict()`, `safe_eval()`, `ask_tutor()`, `memorize_coach()`
- `templates/index.html`: single-page frontend markup (footer links `/privacy`)
- `templates/privacy.html`: privacy page (same CSS, no script except the theme pre-paint)
- `templates/offline.html`: offline page at `/offline` ("You're offline. The tutor needs internet to think."), same CSS, no script except the theme pre-paint
- `static/sw.js`: service worker, served by the `/sw.js` route (scope `/`, `no-cache`, `Service-Worker-Allowed: /`). Caches ONLY the app shell (`SHELL`: offline page, CSS, JS, quotes, manifest, icons) in `tutor-shell-<CACHE_VERSION>`; NEVER `/api/` or non-GET (always the network). Pages: network first, else the offline page; shell files: cache first + background refresh. Bump `CACHE_VERSION` when the shell changes
- `static/manifest.webmanifest` (served as `application/manifest+json`) + `static/icons/` (192, 512, maskable 512, apple-touch 180, favicon 32: original owl PNGs, made once with Pillow, which is NOT a dependency). Install button `#install-btn` appears only on `beforeinstallprompt`; iPhone/iPad get Share → Add to Home Screen instructions in Settings
- `render.yaml`: Render free web service (gunicorn, health check `/api/health`); `.env.example`: every setting with an empty value
- `static/css/app.css`: pastel design system: neutral light/dark tokens, one accent (`html[data-accent]`: lavender/mint/peach/sky, dark text on it), audience via `body[data-audience]`, `html[data-theme]` light/dark/system, `html[data-text-size]`. Dark values appear twice (`html[data-theme="dark"]` and the `prefers-color-scheme` copy) and must match
- `static/js/app.js`: frontend logic (intro splash, audience labels, chat, stage badge, read-aloud, voice input, Visual Story, reveal, settings, focus timer + stopwatch tabs, quotes, error toast, solved celebration)
- `static/data/quotes.json`: original motivational lines `{senior: 120, junior: 80, roman_ur: 60}`, each <= 16 words, no duplicates, no Urdu script (`QuoteTests`)
- `tests.py`: unittest suite
- `requirements.txt` (website, kept small): flask, requests, gunicorn (non-Windows only: Render's server). `requirements-local.txt` (laptop): `-r requirements.txt` + faster-whisper + the constraint `av<19` on faster-whisper's own decoder (PyAV 19 breaks faster-whisper 1.2.1's `decode_audio`; not a new dependency). These are the only allowed third-party deps; everything else is stdlib. faster-whisper NEVER goes back into `requirements.txt` (`PythonAnywhereTests`)
- `deploy/pythonanywhere_wsgi_example.py`: PythonAnywhere WSGI file (sets `LLM_PROVIDER`/`STT_PROVIDER=groq` and PLACEHOLDER secrets, ends with `from app import app as application`); `deploy/PYTHONANYWHERE.md`: beginner hosting guide (linked from README Setup)

## Run / test
- Install (laptop): `pip install -r requirements-local.txt`, then once `python speech.py` (downloads the Whisper model). Website: `pip install -r requirements.txt` only
- Run locally: `ollama serve` and `ollama pull llama3.2`, then `python app.py` → http://127.0.0.1:5000
- Offline: `MOCK_MODE=1 python app.py`
- Online on PythonAnywhere (free): `deploy/PYTHONANYWHERE.md` (one web worker, outbound only to allowlisted sites such as api.groq.com). With groq providers nothing reaches Ollama or imports faster-whisper (tested in a subprocess)
- Online on Render: blueprint `render.yaml` → `gunicorn app:app --workers 1 --threads 4 --timeout 120` (ONE worker: sessions and limits are in memory)
- Test: `python -m unittest -v tests`

## Providers and environment variables (all in `config.py`, read at call time)
- `LLM_PROVIDER`: `ollama` (default) or `groq`. Unknown values log a warning and use the default.
  - ollama: `POST OLLAMA_URL` (default http://localhost:11434/api/chat), `OLLAMA_MODEL` (llama3.2), JSON via `format` = schema
  - groq: `POST https://api.groq.com/openai/v1/chat/completions`, `Authorization: Bearer GROQ_API_KEY`, `GROQ_MODEL` (default `openai/gpt-oss-20b`; gpt-oss gets `reasoning_effort: low`, `include_reasoning: false` and +1024 completion tokens), JSON via `response_format: {"type": "json_object"}`; reply = `choices[0].message.content`
  - Prompts, leak guard, arithmetic checker, answer checking and the JSON validation in code are IDENTICAL for both.
- `STT_PROVIDER`: `local` (default, faster-whisper, `WHISPER_MODEL` = base) or `groq` (`/audio/transcriptions` with `whisper-large-v3-turbo`, `language=en`; Roman Urdu uses `/audio/translations` with `whisper-large-v3`, because turbo can't translate). Audio bytes go from memory into the request; never to disk.
- `GROQ_API_KEY` (missing → no request, 503 "GROQ_API_KEY is missing"), `TUTOR_PIN`, `SECRET_KEY` (unset → random per process), `AI_DAILY_LIMIT` (default 800), `MOCK_MODE`
- NEVER commit secrets: no key, PIN or secret key in code, tests, docs or `render.yaml` (`sync: false` there). `.env` is git-ignored; `.env.example` has empty values only.
- Limits (`quota.py`, per process): 20 `/api/chat` per IP per 10 min, 20 Visual Story + transcriptions per IP per 10 min → 429 + `Retry-After`, the model is not called; every real (non-mock) model/Groq-STT request counts towards `AI_DAILY_LIMIT` (retries too; Ollama warm-up does not) → 429 "The tutor is resting for today, come back tomorrow."; Groq 429 → the same message; 5 wrong PINs per IP per hour → 429 (even for the right PIN). Client IP = `request.remote_addr` after `ProxyFix(x_for=1)`.
- Production: debug always off; cookies HttpOnly + SameSite=Lax, Secure unless the host is localhost (`TutorSessionInterface`). `/api/health` never calls Groq (`ollama: "skipped"` with groq).

## API contract (JSON; errors are `{"error": str}`)
- `GET /api/health` → `{ok: true, mock_mode: bool, provider: "ollama"|"groq", model: str, ollama: "up"|"down"|"skipped"}`
- `GET /privacy` → HTML: nothing stored for guests, messages processed by Groq online, secret answer and PIN never sent to the AI
- `POST /api/session {mode: "socratic"|"memorize", language?: "en"|"roman_ur" (default "en"), audience?: "junior"|"senior" (default "senior"), problem, secret_answer?, material}`
  → `{session_id, mode, language, audience, stage: 1, max_stage: 4|3, stage_name, guard_active, guard_auto}`
  - Socratic with no secret: `tutor_ai.auto_secret()` solves a linear one-variable equation (structure check, 2-point solve, substitution confirm) and stores it as the secret with `auto_secret: True`; guard and answer check treat it exactly like a tutor-set secret. Never in prompts, responses or cookies; `/api/reveal` → 404 for it. Non-linear/unclear → no secret.
  - `roman_ur` adds `ROMAN_URDU_INSTRUCTION` to every stage/step prompt; `leaks_answer` also catches integer secrets 0-100 as whole Roman Urdu number words (`ROMAN_URDU_NUMBERS`); words that are also English words are checked only in `roman_ur` sessions
  - `junior` adds `JUNIOR_INSTRUCTION` to every stage/step prompt; `AUDIENCE_SAFETY` (age-appropriate, steer back to topic) is in every stage/step prompt for both audiences. Audience never changes the guard, stages or answer checking.
  - Every prompt says to keep the setup language if the student asks for another. Any reply (both modes) containing Urdu/Arabic script (U+0600-U+06FF) is retried once with `SCRIPT_REMINDER`, then replaced by the safe fallback with blocked=true. `leaks_answer` converts Arabic-Indic/Urdu digits to 0-9 first.
- `POST /api/chat {session_id, message}` → `{reply, stage, stage_name, max_stage, blocked, solved}`
  - `stage` = the stage this reply was written for; afterwards stage = min(stage + 1, max_stage)
  - Socratic: if `answer_verdict()` is CORRECT at any stage, reply as stage 4 and set solved=true
- `POST /api/transcribe` (multipart: `session_id`, file `audio` <= 5 MB / 30 s) → `{text}`; unknown session 404; missing/empty/too large/too long/unreadable audio 400; package or model missing (or Groq key missing/unreachable) 503; Groq 429 or daily limit 429. Only this route allows 5 MB (+64 KB form overhead); others keep 256 KB. English sessions: `language="en"`; Roman Urdu: `task="translate"` (Groq: translations endpoint). MOCK_MODE → `{"text": "x equals five"}` without loading a model. `faster_whisper` is imported only inside `speech._load_model()`.
  - Audio stays in memory (`io.BytesIO`): NEVER write it to disk (no temp files: `InMemoryRequest._get_file_stream`) and NEVER log it.
  - Frontend: 🎤 next to Send; click start/stop, auto-stop at 30 s, Esc cancels; level ring via `AnalyserNode` on a `setInterval` only while recording; text goes into the message box (highlighted), NEVER sent automatically; reply read aloud if the mic was used and an on-device voice exists.
- `POST /api/reveal {session_id, pin}` → 200 `{secret_answer}` (404 if none or auto); wrong PIN 403; 5 failures per session, or 5 per IP per hour → 429 (even for the right PIN); `TUTOR_PIN` unset → 403 "Tutor PIN not configured"
- `POST /api/visualize {session_id}` → `{scenes: [{emoji, caption}]}`: memorize only (socratic 400, unknown 404); `tutor_ai.visual_story()` sends `STORY_SCHEMA` as Ollama `format`, `story_error()` validates in code (3-6 scenes, caption <= 12 words and no Urdu script, emoji 1-3 with no letters/digits); invalid → one retry → 502; MOCK_MODE → fixed `MOCK_STORY` (3 scenes); never changes the step
- 400 bad input (unknown mode, unknown language, unknown audience, missing problem/material, empty message, message > 2000 chars); 404 unknown session; 429 too fast (per IP) or resting; 503 on `TutorUnavailable` (429 for reason RESTING; stage does NOT advance either way) with a reason-specific message from `tutor_ai.unavailable_message()`: not running → "...Start Ollama with: ollama serve"; read timeout → model still loading/too slow; 404 → "run: ollama pull <model>"; other non-200 → the provider's own error text (replaced by the generic message if it would leak the secret). Groq has its own wording (unreachable, too slow, key missing/rejected, model not available).
- Socratic final answer (same rule with or without a secret): the last `<letter> = <number>`, else the last number. English number words 0-100 count first (`_spoken_numbers`: "x equals five" = x = 5, "seven point two five", "negative"/"minus" after "="; lone "one" and "minus" only where an answer is given). Answer reading only; the leak guard is unchanged. A list of different guesses ("x = 4 or x = 5", "1 2 3 4 5") is never CORRECT (UNKNOWN). A wrong answer next to other numbers is UNKNOWN whether or not one of them is right (no probing); a lone wrong answer is INCORRECT. `solved` is sticky for the session.
- Socratic `answer_verdict` (CORRECT/INCORRECT/UNKNOWN, given to the stage-4 prompt): with a secret, `check_answer` decides; without one, a one-variable equation in the problem ("Solve 3x + 5 = 20") is checked by substituting the student's value via `safe_eval` (AST walk: numbers, one letter, + - * / ** ^, brackets, "3x" = 3*x; never `eval`); anything else is UNKNOWN.

- Every reply (both modes) goes through `_checked_reply`: leak (with a secret), Urdu script, `wrong_calculations()` (pure-number calcs with "=", via `safe_eval`; skips variables, dates, no-operator runs) and, in memorize, the `Blank answer:` line (stripped from the reply; must be in the material). Any problem → one retry with the reminders → else the safe fallback (blocked=true) and a `log.warning` naming only the failed checks. A wrong calc containing the secret is not quoted in the retry prompt. Temperature 0.2.

## Stages
- Socratic 1-4: Concept Check, Guided Question, Twin Example, Final Verification
- Memorize 1-3: Plain-Language Breakdown, Chunking + Memory Hook, Active Recall

## Rules
- NEVER put `secret_answer` or `TUTOR_PIN` into a model prompt (any provider), logs, Flask's cookie session, or any API response (except `/api/reveal` after a valid PIN).
- NEVER commit secrets (`GROQ_API_KEY`, `TUTOR_PIN`, `SECRET_KEY`): environment variables only.
- Every Socratic reply MUST pass `leaks_answer()` before it is returned.
- Stage/step changes happen ONLY in `app.py`, deterministically. The model NEVER decides the stage.
- ONLY `call_model()` makes chat network calls (exceptions: `ollama_status()` for `/api/health`, only with Ollama; `speech._groq_transcribe()` with `STT_PROVIDER=groq`). `MOCK_MODE=1` means zero network access for every provider. The Whisper model is loaded with `local_files_only=True` (no network); only the manual `python speech.py` setup downloads it.
- MUST read every setting (`MOCK_MODE`, `TUTOR_PIN`, `WHISPER_MODEL`, `LLM_PROVIDER`, `GROQ_*`, `STT_PROVIDER`, `AI_DAILY_LIMIT`) at call time via `config.py`, NEVER at import time and never with `os.environ` outside `config.py` (`ConfigTests`). Tests clear these in `TutorTestCase.setUp`.
- The frontend MUST render model text with `textContent` only (NEVER `innerHTML`), NEVER use sessionStorage, libraries or web fonts, and NEVER load anything from external URLs. Frontend tests read page + CSS + JS via `TutorTestCase.frontend()`.
- localStorage is allowed ONLY for UI preferences, with keys starting with 'tutor.' (now `tutor.theme`, `tutor.accent`, `tutor.textSize`, `tutor.intro` = intro animation on/off, `tutor.timer` = focus-timer settings (incl. stopwatch `swAuto`) + today's stats as one JSON value, and `tutor.quotes` = shuffled quote order + position per list, indices only), written as string literals in `localStorage.getItem/setItem` calls inside try/catch, and the word appears nowhere else in the frontend (not even comments). NEVER store answers, PINs, problems or chats. The `<head>` inline script applies saved settings before first paint.
- Animations (`AnimationTests`): CSS only, keyframes animate only transform, opacity and stroke-dashoffset; no libraries, canvas or requestAnimationFrame loops; every one is skipped under `prefers-reduced-motion: reduce` (CSS block + `motionOK()` in app.js). The opening splash `#intro-splash` is aria-hidden, at most 2 s, skipped by any click/tap/key and removed from the DOM when done.
- Every text/background colour pair must keep WCAG AA (4.5:1) in light and dark, all accents, both audiences (`ThemeTests`); add new pairs to `ThemeTests.PAIRS`.
- Done = `python -m unittest -v tests` ends in OK with Ollama stopped and no internet (all provider requests are mocked).
- NEVER weaken the guard or a test to get a pass.
