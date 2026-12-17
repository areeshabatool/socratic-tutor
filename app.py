"""Flask server for the Socratic Hint-Ladder & Active Recall Tutor.

Stage/step progression lives here and is fully deterministic; the model never decides it.
Tutor sessions are kept server-side only. Flask's cookie session holds ONLY the logged-in
student's user id and a random journal token (accounts.py); chats, problems and answers are
never stored anywhere.
Runs the same code offline on a laptop (python app.py, Ollama + local Whisper) and online
(gunicorn behind Render's proxy, Groq): see config.py for the settings.
"""
import datetime
import hmac
import io
import mimetypes
import secrets
import threading
from collections import OrderedDict

from urllib.parse import urlsplit

from flask import Flask, Request, jsonify, render_template, request, send_from_directory
from flask.sessions import SecureCookieSessionInterface
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge
from werkzeug.middleware.proxy_fix import ProxyFix

import accounts
import config
import exams_api
import journal_api
import planner_api
import progress_api
import quota
import speech
import tutor_ai

MAX_SESSIONS = 200
MAX_MESSAGE_CHARS = 2000
MAX_TEXT_CHARS = 10000
MAX_HISTORY = 50
MAX_PIN_FAILURES = 5
MODES = {"socratic": tutor_ai.SOCRATIC_STAGES, "memorize": tutor_ai.MEMORIZE_STEPS}
TEACH = "teach"  # "Teach me": an animated lesson (/api/lesson), no stages and no chat
UNAVAILABLE_FALLBACK = "The tutor model is not reachable. Start Ollama with: ollama serve"
TOO_FAST = ("You're sending messages very fast. Take a short break and try again "
            "in a few minutes.")
PIN_LOCKED = "Too many wrong PIN attempts from this device. Please try again in an hour."
LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1", "[::1]")
STATE_CHANGING = ("POST", "PUT", "PATCH", "DELETE")
# Voice uploads are multipart, so they prove they come from this page with a custom header
# instead (a cross-site form can't set one; fetch from another site would need CORS).
VOICE_HEADER = "X-Tutor-Client"

MAX_UPLOAD_BYTES = speech.MAX_AUDIO_BYTES + 64 * 1024  # the audio plus the multipart fields


class InMemoryRequest(Request):
    """Uploaded files stay in memory. Werkzeug's default spools files over 500 KB to a
    temporary file on disk; a student's voice must never be written to disk. The size is
    bounded by max_content_length (256 KB, or MAX_UPLOAD_BYTES for /api/transcribe)."""

    def _get_file_stream(self, total_content_length, content_type, filename=None,
                         content_length=None):
        return io.BytesIO()


def is_local_host(host) -> bool:
    """True for a request to this laptop (http://127.0.0.1:5000), False for a public site."""
    host = (host or "").strip().lower()
    if host.startswith("["):
        host = host.split("]", 1)[0] + "]"
    else:
        host = host.rsplit(":", 1)[0] if host.count(":") == 1 else host
    return host in LOCAL_HOSTS


class TutorSessionInterface(SecureCookieSessionInterface):
    """The login cookie: Secure (HTTPS only) everywhere except on localhost, signed with
    config.secret_key() read at call time (SECRET_KEY, else instance/secret_key)."""

    def get_cookie_secure(self, app):
        return not is_local_host(request.host)

    def get_signing_serializer(self, app):
        app.secret_key = config.secret_key()
        return super().get_signing_serializer(app)

    def open_session(self, app, request):
        if not request.cookies.get(self.get_cookie_name(app)):
            return self.session_class()  # a guest: no key needed, nothing to read
        return super().open_session(app, request)


# Windows and some servers don't know .webmanifest: browsers want this type for the PWA manifest.
mimetypes.add_type("application/manifest+json", ".webmanifest")

app = Flask(__name__)
app.request_class = InMemoryRequest
app.session_interface = TutorSessionInterface()
# Render's proxy adds one X-Forwarded-For hop: use it, so limits apply to the real client IP.
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1)
app.config.update(
    MAX_CONTENT_LENGTH=256 * 1024,
    SESSION_COOKIE_NAME="tutor_session",
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    PERMANENT_SESSION_LIFETIME=datetime.timedelta(hours=12),
    SESSION_REFRESH_EACH_REQUEST=False,  # 12 hours from login, not from the last click
    DEBUG=False,  # never on: the debugger would let anyone run code on the server
)
app.debug = False
app.register_blueprint(accounts.bp)
app.register_blueprint(planner_api.bp)  # timetable, tasks and the plan (logged-in students)
app.register_blueprint(journal_api.bp)  # the private, encrypted journal (logged-in students)
app.register_blueprint(progress_api.bp)  # daily, weekly and yearly progress (logged-in students)
app.register_blueprint(exams_api.bp)  # exam dates, countdown and revision (logged-in students)

_sessions = OrderedDict()
_lock = threading.Lock()


def _error(message, status):
    return jsonify({"error": message}), status


@app.errorhandler(HTTPException)
def _http_error(exc):
    return _error(exc.description or exc.name, exc.code)


@app.before_request
def _basic_csrf_protection():
    """Every state-changing /api request must send JSON (an HTML form on another site can't),
    except the voice upload, which must send VOICE_HEADER. A request that says it comes
    from another site (Origin) is refused too."""
    if request.method not in STATE_CHANGING or not request.path.startswith("/api/"):
        return None
    origin = request.headers.get("Origin")
    if origin and urlsplit(origin).netloc.lower() != request.host.lower():
        return _error("Requests from other sites are not allowed", 403)
    if request.path == "/api/transcribe":
        if request.headers.get(VOICE_HEADER) != "1":
            return _error(f"Voice uploads must send the {VOICE_HEADER} header", 403)
    elif not request.is_json:
        return _error("Requests must send JSON (Content-Type: application/json)", 415)
    return None


def _body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def _text(data, key):
    value = data.get(key)
    return value.strip() if isinstance(value, str) else ""


def _client_ip():
    return request.remote_addr or "unknown"


def _too_many(limiter, message):
    res = jsonify({"error": message})
    res.status_code = 429
    res.headers["Retry-After"] = str(limiter.retry_after(_client_ip()))
    return res


def _unavailable(exc, secret=None):
    """Error response for a TutorUnavailable: 429 when the tutor is resting, else 503."""
    msg = tutor_ai.unavailable_message(exc)
    if secret and tutor_ai.leaks_answer(msg, secret, tutor_ai.ROMAN_URDU):  # provider text is never trusted
        msg = UNAVAILABLE_FALLBACK
    return _error(msg, tutor_ai.unavailable_status(exc))


def _get_session(sid):
    """The tutor session, only for the student who started it (a guest's session for guests,
    a logged-in student's only for them). Caller must hold _lock."""
    session = _sessions.get(sid) if isinstance(sid, str) else None
    if session is None or session["user_id"] != accounts.current_user_id():
        return None
    return session


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/privacy")
def privacy():
    return render_template("privacy.html", online=config.llm_provider() == config.GROQ,
                           voice_online=config.stt_provider() == config.GROQ)


@app.get("/offline")
def offline():
    """Shown by the service worker when there is no internet (it caches this page)."""
    return render_template("offline.html")


@app.get("/sw.js")
def service_worker():
    """The service worker lives at the site root so it controls every page (scope "/").
    no-cache: browsers always check for a new version, so updates arrive."""
    res = send_from_directory(app.static_folder, "sw.js", mimetype="application/javascript",
                              max_age=0)
    res.headers["Cache-Control"] = "no-cache"
    res.headers["Service-Worker-Allowed"] = "/"
    return res


@app.get("/api/health")
def health():
    """Never calls Groq (it would use up quota); Ollama is probed only when it is in use."""
    return jsonify({
        "ok": True,
        "mock_mode": tutor_ai.mock_mode(),
        "provider": config.llm_provider(),
        "model": tutor_ai.model_name(),
        "ollama": tutor_ai.ollama_status(),
    })


@app.post("/api/session")
def create_session():
    data = _body()
    mode = data.get("mode")
    if mode not in MODES and mode != TEACH:
        return _error("mode must be 'socratic', 'memorize' or 'teach'", 400)
    language = data.get("language", tutor_ai.ENGLISH)
    if language not in tutor_ai.LANGUAGES:
        return _error("language must be 'en' or 'roman_ur'", 400)
    audience = data.get("audience", tutor_ai.SENIOR)
    if audience not in tutor_ai.AUDIENCES:
        return _error("audience must be 'junior' or 'senior'", 400)

    if mode == "socratic":
        problem = _text(data, "problem")
        if not problem:
            return _error("problem is required", 400)
        if len(problem) > MAX_TEXT_CHARS:
            return _error("problem is too long", 400)
        secret = data.get("secret_answer")
        if secret is not None and not isinstance(secret, (str, int, float)):
            return _error("secret_answer must be text or a number", 400)
        secret = str(secret).strip() if secret is not None else ""
        if len(secret) > 200:
            return _error("secret_answer is too long", 400)
        material = ""
    elif mode == TEACH:
        problem, secret, material = "", "", ""  # the topic comes with each /api/lesson
    else:
        material = _text(data, "material")
        if not material:
            return _error("material is required", 400)
        if len(material) > MAX_TEXT_CHARS:
            return _error("material is too long", 400)
        problem, secret = "", ""

    # No secret for a linear one-variable equation: solve it in code and use the result as a
    # hidden secret, so the guard and answer check work exactly as with a tutor-set one.
    auto = False
    if mode == "socratic" and not secret:
        computed = tutor_ai.auto_secret(problem)
        if computed is not None:
            secret, auto = computed, True

    sid = secrets.token_urlsafe(16)
    session = {
        "mode": mode,
        "language": language,
        "audience": audience,
        "problem": problem,
        "material": material,
        "secret_answer": secret or None,
        "auto_secret": auto,  # worked out by the app: never revealed, not even with the PIN
        "stage": 1,
        "solved": False,
        "history": [],
        "failed_pin_attempts": 0,
        "turns": 0,
        "user_id": accounts.current_user_id(),  # None for a guest: nothing is recorded
        "finished": False,  # memorize: the last step was reached (recorded once)
        "lesson": None,  # teach: {topic, scenes, quiz} of the current lesson (memory only)
    }
    with _lock:
        while len(_sessions) >= MAX_SESSIONS:
            _sessions.popitem(last=False)
        _sessions[sid] = session

    stages = MODES.get(mode, {1: ("Lesson", "")})
    return jsonify({
        "session_id": sid,
        "mode": mode,
        "language": language,
        "audience": audience,
        "stage": 1,
        "max_stage": max(stages),
        "stage_name": stages[1][0],
        "guard_active": session["secret_answer"] is not None,
        "guard_auto": auto,
    })


@app.post("/api/chat")
def chat():
    data = _body()
    message = data.get("message")
    if not isinstance(message, str) or not message.strip():
        return _error("message must not be empty", 400)
    if len(message) > MAX_MESSAGE_CHARS:
        return _error(f"message must be at most {MAX_MESSAGE_CHARS} characters", 400)
    message = message.strip()

    with _lock:
        session = _get_session(data.get("session_id"))
        if session is None:
            return _error("unknown session", 404)
        if session["mode"] == TEACH:
            return _error("Teach me sessions use /api/lesson, not the chat", 400)
        mode = session["mode"]
        language = session["language"]
        audience = session["audience"]
        stage = session["stage"]
        history = list(session["history"])
        problem, material = session["problem"], session["material"]
        secret = session["secret_answer"]

    if not quota.chat_limiter.hit(_client_ip()):
        return _too_many(quota.chat_limiter, TOO_FAST)

    stages = MODES[mode]
    max_stage = max(stages)
    solved_now = False
    try:
        if mode == "socratic":
            verdict = tutor_ai.answer_verdict(problem, message, secret)
            solved_now = verdict == tutor_ai.CORRECT
            if solved_now:
                stage = max_stage
            result = tutor_ai.ask_tutor(problem, message, stage, history, secret, language,
                                        audience)
        else:
            result = tutor_ai.memorize_coach(material, message, stage, history, language,
                                             audience)
        reply, blocked = result["reply"], bool(result["blocked"])
    except tutor_ai.TutorUnavailable as exc:
        return _unavailable(exc, secret)  # stage is NOT advanced

    with _lock:
        newly_solved = solved_now and not session["solved"]
        newly_finished = mode == "memorize" and stage == max_stage and not session["finished"]
        session["stage"] = min(stage + 1, max_stage)
        session["solved"] = session["solved"] or solved_now
        session["finished"] = session["finished"] or newly_finished
        session["turns"] += 1
        session["history"].extend([
            {"role": "user", "content": message},
            {"role": "assistant", "content": reply},
        ])
        del session["history"][:-MAX_HISTORY]
        solved = session["solved"]
        user_id, turns = session["user_id"], session["turns"]

    # Progress for logged-in students: ONLY the kind, the date and a number (the messages it
    # took). Never the chat, the problem, the answer or the material.
    if newly_solved:
        accounts.record(user_id, "solved", turns)
    if newly_finished:
        accounts.record(user_id, "memorized", turns)

    return jsonify({
        "reply": reply,
        "stage": stage,
        "stage_name": stages[stage][0],
        "max_stage": max_stage,
        "blocked": blocked,
        "solved": solved,
    })


STORY_FAILED = ("Sorry, the tutor couldn't make a visual story this time. "
                "Please press the button again in a moment.")


@app.post("/api/visualize")
def visualize():
    """A short emoji + caption story of the study material (memorize sessions only).
    Does not change the step or the history."""
    data = _body()
    with _lock:
        session = _get_session(data.get("session_id"))
        if session is None:
            return _error("unknown session", 404)
        if session["mode"] != "memorize":
            return _error("Visual Story is only available in Understand & Memorize mode", 400)
        material, language = session["material"], session["language"]

    if not quota.extra_limiter.hit(_client_ip()):
        return _too_many(quota.extra_limiter, TOO_FAST)
    try:
        scenes = tutor_ai.visual_story(material, language)
    except tutor_ai.StoryInvalid:
        return _error(STORY_FAILED, 502)
    except tutor_ai.TutorUnavailable as exc:
        return _unavailable(exc)  # no secret in memorize sessions
    return jsonify({"scenes": scenes})


LESSON_FAILED = ("Sorry, the teacher couldn't prepare that lesson this time. "
                 "Please try again in a moment, or ask in a slightly different way.")
FOLLOWUP_FAILED = ("Sorry, the teacher couldn't redo that part this time. "
                   "Please press the button again in a moment.")


def _teach_session(data):
    """(session, None) for the caller's own Teach me session, else (None, error response).
    Caller must hold _lock."""
    session = _get_session(data.get("session_id"))
    if session is None:
        return None, _error("unknown session", 404)
    if session["mode"] != TEACH:
        return None, _error("Lessons are only available in Teach me mode", 400)
    return session, None


@app.post("/api/lesson")
def lesson():
    """An animated lesson on any school topic: 4-7 scenes {title, narration, board, emoji}
    and 3 quiz questions, made by the model as JSON and checked in code (tutor_ai.
    teach_lesson). A specific homework problem is taught by its method only (homework:
    true, so the page offers "Solve mine step by step"). An unsafe topic is refused kindly.
    Optional missed: indices of the last lesson's quiz questions the student got wrong."""
    data = _body()
    topic = _text(data, "topic")
    if not topic:
        return _error("topic is required", 400)
    if len(topic) > tutor_ai.LESSON_MAX_TOPIC_CHARS:
        return _error(f"topic must be at most {tutor_ai.LESSON_MAX_TOPIC_CHARS} characters", 400)
    missed = data.get("missed", [])
    if not isinstance(missed, list) or len(missed) > tutor_ai.LESSON_QUIZ_QUESTIONS or any(
            isinstance(i, bool) or not isinstance(i, int) for i in missed):
        return _error("missed must be a list of quiz question numbers", 400)
    with _lock:
        session, error = _teach_session(data)
        if error:
            return error
        language, audience = session["language"], session["audience"]
        previous = session["lesson"]
    missed_questions = []
    if missed and previous:
        quiz = previous["quiz"]
        missed_questions = [quiz[i]["question"] for i in sorted(set(missed))
                            if 0 <= i < len(quiz)]

    if not quota.extra_limiter.hit(_client_ip()):
        return _too_many(quota.extra_limiter, TOO_FAST)
    try:
        result = tutor_ai.teach_lesson(topic, language, audience, missed_questions)
    except tutor_ai.LessonInvalid:
        return _error(LESSON_FAILED, 502)
    except tutor_ai.TutorUnavailable as exc:
        return _unavailable(exc)
    if result["refused"]:
        return jsonify({"refused": True, "message": result["message"], "topic": topic})

    with _lock:
        session["lesson"] = {"topic": topic, "scenes": result["scenes"], "quiz": result["quiz"]}
    return jsonify({
        "refused": False,
        "topic": topic,
        "homework": result["homework"],
        "scenes": result["scenes"],
        "quiz": result["quiz"],
    })


@app.post("/api/lesson/followup")
def lesson_followup():
    """One replacement scene for the current lesson: kind "simpler" (Explain it
    differently), "example" (Give me another example) or "why" (Why does this work?)."""
    data = _body()
    kind = data.get("kind")
    if kind not in tutor_ai.FOLLOWUP_KINDS:
        return _error("kind must be 'simpler', 'example' or 'why'", 400)
    index = data.get("scene")
    if isinstance(index, bool) or not isinstance(index, int):
        return _error("scene must be the number of a scene in the lesson", 400)
    with _lock:
        session, error = _teach_session(data)
        if error:
            return error
        current = session["lesson"]
        if current is None:
            return _error("Start a lesson first", 400)
        if not 0 <= index < len(current["scenes"]):
            return _error("scene must be the number of a scene in the lesson", 400)
        topic, scene = current["topic"], dict(current["scenes"][index])
        language, audience = session["language"], session["audience"]

    if not quota.extra_limiter.hit(_client_ip()):
        return _too_many(quota.extra_limiter, TOO_FAST)
    try:
        new_scene = tutor_ai.lesson_followup(topic, scene, kind, language, audience)
    except tutor_ai.LessonInvalid:
        return _error(FOLLOWUP_FAILED, 502)
    except tutor_ai.TutorUnavailable as exc:
        return _unavailable(exc)
    with _lock:
        if session["lesson"] is current:  # not replaced by a new lesson meanwhile
            current["scenes"][index] = new_scene
    return jsonify({"scene": new_scene, "index": index, "kind": kind})


AUDIO_TOO_LARGE = f"The recording must be at most {speech.MAX_AUDIO_BYTES // (1024 * 1024)} MB"


@app.post("/api/transcribe")
def transcribe():
    """Speech to text (STT_PROVIDER: local Whisper or Groq). Multipart: audio (file) +
    session_id, or (the planner's 🎤, logged-in students only) purpose=planner + language.
    The audio is read into memory only; it is never saved and never logged."""
    request.max_content_length = MAX_UPLOAD_BYTES
    try:
        sid = request.form.get("session_id")
        purpose = request.form.get("purpose")
        planner_language = request.form.get("language") or tutor_ai.ENGLISH
        upload = request.files.get("audio")
    except RequestEntityTooLarge:
        return _error(AUDIO_TOO_LARGE, 400)
    if purpose == "planner":  # "Tell me what you need to do": no tutor session needed
        if accounts.current_user_id() is None:
            return _error(accounts.LOGIN_REQUIRED, 401)
        if planner_language not in tutor_ai.LANGUAGES:
            return _error("unknown language", 400)
        language = planner_language
    else:
        with _lock:
            session = _get_session(sid)
            if session is None:
                return _error("unknown session", 404)
            language = session["language"]
    if upload is None:
        return _error("audio is required", 400)
    audio = upload.stream.read(speech.MAX_AUDIO_BYTES + 1)
    if not audio:
        return _error("audio is empty", 400)
    if len(audio) > speech.MAX_AUDIO_BYTES:
        return _error(AUDIO_TOO_LARGE, 400)
    if not quota.extra_limiter.hit(_client_ip()):
        return _too_many(quota.extra_limiter, TOO_FAST)
    try:
        text = speech.transcribe(audio, language, upload.filename or "voice.webm")
    except speech.AudioInvalid as exc:
        return _error(str(exc), 400)
    except speech.SpeechUnavailable as exc:
        return _error(str(exc), exc.status)
    return jsonify({"text": text})


@app.post("/api/reveal")
def reveal():
    data = _body()
    with _lock:
        session = _get_session(data.get("session_id"))
        if session is None:
            return _error("unknown session", 404)
        pin_expected = config.tutor_pin()
        if not pin_expected:
            return _error("Tutor PIN not configured", 403)
        if session["failed_pin_attempts"] >= MAX_PIN_FAILURES:
            return _error("Too many wrong PIN attempts for this session", 429)
        if quota.pin_limiter.blocked(_client_ip()):  # 5 wrong PINs per IP per hour
            return _too_many(quota.pin_limiter, PIN_LOCKED)
        pin = data.get("pin")
        pin = pin if isinstance(pin, str) else ""
        if not hmac.compare_digest(pin.encode("utf-8"), pin_expected.encode("utf-8")):
            session["failed_pin_attempts"] += 1
            quota.pin_limiter.hit(_client_ip())
            return _error("Wrong PIN", 403)
        if session["secret_answer"] is None or session["auto_secret"]:
            return _error("No answer was stored for this session", 404)
        return jsonify({"secret_answer": session["secret_answer"]})


def start_warm_up():
    """Start loading the Ollama model in a background thread; None in mock mode (no network)
    or with Groq (nothing to load)."""
    if tutor_ai.mock_mode() or config.llm_provider() != config.OLLAMA:
        return None
    thread = threading.Thread(target=tutor_ai.warm_up, name="ollama-warm-up", daemon=True)
    thread.start()
    return thread


if __name__ == "__main__":
    # Local run on the laptop. Online, gunicorn imports app:app instead (see render.yaml).
    config.load_env_file()
    start_warm_up()
    app.run(host="127.0.0.1", port=5000, debug=False)
