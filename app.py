"""Flask server for the Socratic Hint-Ladder & Active Recall Tutor.

Stage/step progression lives here and is fully deterministic; the model never decides it.
Sessions are kept server-side only (never in Flask's cookie session).
"""
import hmac
import io
import os
import secrets
import threading
from collections import OrderedDict

from flask import Flask, Request, jsonify, render_template, request
from werkzeug.exceptions import HTTPException, RequestEntityTooLarge

import speech
import tutor_ai

MAX_SESSIONS = 200
MAX_MESSAGE_CHARS = 2000
MAX_TEXT_CHARS = 10000
MAX_HISTORY = 50
MAX_PIN_FAILURES = 5
MODES = {"socratic": tutor_ai.SOCRATIC_STAGES, "memorize": tutor_ai.MEMORIZE_STEPS}
UNAVAILABLE_FALLBACK = "The tutor model is not reachable. Start Ollama with: ollama serve"

MAX_UPLOAD_BYTES = speech.MAX_AUDIO_BYTES + 64 * 1024  # the audio plus the multipart fields


class InMemoryRequest(Request):
    """Uploaded files stay in memory. Werkzeug's default spools files over 500 KB to a
    temporary file on disk; a student's voice must never be written to disk. The size is
    bounded by max_content_length (256 KB, or MAX_UPLOAD_BYTES for /api/transcribe)."""

    def _get_file_stream(self, total_content_length, content_type, filename=None,
                         content_length=None):
        return io.BytesIO()


app = Flask(__name__)
app.request_class = InMemoryRequest
app.config["MAX_CONTENT_LENGTH"] = 256 * 1024

_sessions = OrderedDict()
_lock = threading.Lock()


def _error(message, status):
    return jsonify({"error": message}), status


@app.errorhandler(HTTPException)
def _http_error(exc):
    return _error(exc.description or exc.name, exc.code)


def _body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def _text(data, key):
    value = data.get(key)
    return value.strip() if isinstance(value, str) else ""


def _get_session(sid):
    """Caller must hold _lock."""
    return _sessions.get(sid) if isinstance(sid, str) else None


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/health")
def health():
    return jsonify({
        "ok": True,
        "mock_mode": tutor_ai.mock_mode(),
        "model": tutor_ai.model_name(),
        "ollama": tutor_ai.ollama_status(),
    })


@app.post("/api/session")
def create_session():
    data = _body()
    mode = data.get("mode")
    if mode not in MODES:
        return _error("mode must be 'socratic' or 'memorize'", 400)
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
    }
    with _lock:
        while len(_sessions) >= MAX_SESSIONS:
            _sessions.popitem(last=False)
        _sessions[sid] = session

    stages = MODES[mode]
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
        mode = session["mode"]
        language = session["language"]
        audience = session["audience"]
        stage = session["stage"]
        history = list(session["history"])
        problem, material = session["problem"], session["material"]
        secret = session["secret_answer"]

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
        msg = tutor_ai.unavailable_message(exc)
        if secret and tutor_ai.leaks_answer(msg, secret, tutor_ai.ROMAN_URDU):  # Ollama's text is never trusted
            msg = UNAVAILABLE_FALLBACK
        return _error(msg, 503)  # stage is NOT advanced

    with _lock:
        session["stage"] = min(stage + 1, max_stage)
        session["solved"] = session["solved"] or solved_now
        session["history"].extend([
            {"role": "user", "content": message},
            {"role": "assistant", "content": reply},
        ])
        del session["history"][:-MAX_HISTORY]
        solved = session["solved"]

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

    try:
        scenes = tutor_ai.visual_story(material, language)
    except tutor_ai.StoryInvalid:
        return _error(STORY_FAILED, 502)
    except tutor_ai.TutorUnavailable as exc:
        return _error(tutor_ai.unavailable_message(exc), 503)  # no secret in memorize sessions
    return jsonify({"scenes": scenes})


AUDIO_TOO_LARGE = f"The recording must be at most {speech.MAX_AUDIO_BYTES // (1024 * 1024)} MB"


@app.post("/api/transcribe")
def transcribe():
    """Speech to text with local Whisper. Multipart: audio (file) + session_id.
    The audio is read into memory only; it is never saved and never logged."""
    request.max_content_length = MAX_UPLOAD_BYTES
    try:
        sid = request.form.get("session_id")
        upload = request.files.get("audio")
    except RequestEntityTooLarge:
        return _error(AUDIO_TOO_LARGE, 400)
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
    try:
        text = speech.transcribe(audio, language)
    except speech.AudioInvalid as exc:
        return _error(str(exc), 400)
    except speech.SpeechUnavailable as exc:
        return _error(str(exc), 503)
    return jsonify({"text": text})


@app.post("/api/reveal")
def reveal():
    data = _body()
    with _lock:
        session = _get_session(data.get("session_id"))
        if session is None:
            return _error("unknown session", 404)
        pin_expected = os.environ.get("TUTOR_PIN", "")
        if not pin_expected:
            return _error("Tutor PIN not configured", 403)
        if session["failed_pin_attempts"] >= MAX_PIN_FAILURES:
            return _error("Too many wrong PIN attempts for this session", 429)
        pin = data.get("pin")
        pin = pin if isinstance(pin, str) else ""
        if not hmac.compare_digest(pin.encode("utf-8"), pin_expected.encode("utf-8")):
            session["failed_pin_attempts"] += 1
            return _error("Wrong PIN", 403)
        if session["secret_answer"] is None or session["auto_secret"]:
            return _error("No answer was stored for this session", 404)
        return jsonify({"secret_answer": session["secret_answer"]})


def start_warm_up():
    """Start loading the model in a background thread; None in mock mode (no network)."""
    if tutor_ai.mock_mode():
        return None
    thread = threading.Thread(target=tutor_ai.warm_up, name="ollama-warm-up", daemon=True)
    thread.start()
    return thread


if __name__ == "__main__":
    start_warm_up()
    app.run(host="127.0.0.1", port=5000, debug=False)
