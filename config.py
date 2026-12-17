"""All settings, read from environment variables. The one place the app reads os.environ.

Every value is read when the function is called, never at import time, so a change to the
environment (or a test) takes effect at once. Secrets (GROQ_API_KEY, TUTOR_PIN, SECRET_KEY)
are never hard-coded: set them in the environment, or locally in a .env file (see
.env.example; .env is git-ignored and must never be committed).

    LLM_PROVIDER    "ollama" (default: local, offline) or "groq" (online)
    GROQ_API_KEY    Groq API key (needed when LLM_PROVIDER or STT_PROVIDER is "groq")
    GROQ_MODEL      Groq chat model (default "openai/gpt-oss-20b")
    STT_PROVIDER    "local" (default: faster-whisper on this machine) or "groq"
    TUTOR_PIN       PIN that reveals a tutor-set answer (unset: reveal is off)
    SECRET_KEY      Flask secret key (unset: made once with secrets.token_hex(32) and saved in
                    <INSTANCE_DIR>/secret_key, never in code)
    INSTANCE_DIR    folder for local data: the SQLite database tutor.db and secret_key
                    (default: the instance/ folder next to this file; git-ignored)
    AI_DAILY_LIMIT  AI requests per day before the tutor rests until tomorrow (default 800)
    APP_TIMEZONE    the students' time zone (default "Asia/Karachi"): "today" everywhere
                    (exams, planner, progress, streaks) is the date THERE, never the server's
                    own local date (a website usually runs in UTC)
    OLLAMA_URL, OLLAMA_MODEL, WHISPER_MODEL, MOCK_MODE: see CLAUDE.md
"""
import datetime
import logging
import os
import secrets
import threading
import zoneinfo

log = logging.getLogger("config")

OLLAMA = "ollama"
GROQ = "groq"
LLM_PROVIDERS = (OLLAMA, GROQ)
LOCAL = "local"
STT_PROVIDERS = (LOCAL, GROQ)

DEFAULT_OLLAMA_URL = "http://localhost:11434/api/chat"
DEFAULT_OLLAMA_MODEL = "llama3.2"
DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b"
DEFAULT_WHISPER_MODEL = "base"
DEFAULT_AI_DAILY_LIMIT = 800
DEFAULT_APP_TIMEZONE = "Asia/Karachi"

GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions"
GROQ_TRANSLATE_URL = "https://api.groq.com/openai/v1/audio/translations"
GROQ_STT_MODEL = "whisper-large-v3-turbo"
GROQ_TRANSLATE_MODEL = "whisper-large-v3"  # Groq's turbo model cannot translate


def _get(name) -> str:
    return os.environ.get(name, "").strip()


def _choice(name, allowed, default) -> str:
    value = _get(name).lower()
    if not value:
        return default
    if value not in allowed:
        log.warning("%s=%r is not one of %s; using %r", name, value, allowed, default)
        return default
    return value


def llm_provider() -> str:
    return _choice("LLM_PROVIDER", LLM_PROVIDERS, OLLAMA)


def stt_provider() -> str:
    return _choice("STT_PROVIDER", STT_PROVIDERS, LOCAL)


def groq_api_key() -> str:
    return _get("GROQ_API_KEY")


def groq_model() -> str:
    return _get("GROQ_MODEL") or DEFAULT_GROQ_MODEL


def ollama_url() -> str:
    return _get("OLLAMA_URL") or DEFAULT_OLLAMA_URL


def ollama_model() -> str:
    return _get("OLLAMA_MODEL") or DEFAULT_OLLAMA_MODEL


def whisper_model() -> str:
    return _get("WHISPER_MODEL") or DEFAULT_WHISPER_MODEL


def mock_mode() -> bool:
    return _get("MOCK_MODE").lower() in ("1", "true", "yes", "on")


def tutor_pin() -> str:
    return os.environ.get("TUTOR_PIN", "")


PROJECT_DIR = os.path.dirname(os.path.abspath(__file__))
SECRET_KEY_FILE = "secret_key"
DATABASE_FILE = "tutor.db"


def instance_dir() -> str:
    """Folder for local data (database and secret key). Git-ignored: never committed."""
    return _get("INSTANCE_DIR") or os.path.join(PROJECT_DIR, "instance")


def database_path() -> str:
    return os.path.join(instance_dir(), DATABASE_FILE)


_key_cache = {}
_key_lock = threading.Lock()


def _read_key(path):
    try:
        with open(path, encoding="ascii") as fh:
            key = fh.read().strip()
    except (OSError, UnicodeDecodeError):
        return ""
    return key if len(key) >= 32 else ""


def secret_key() -> str:
    """SECRET_KEY from the environment, else the key in <INSTANCE_DIR>/secret_key, made once
    with secrets.token_hex(32) (file mode 600). It signs the login cookie, so it must survive
    restarts. If the folder can't be written, a random key per process (logins then end at
    restart)."""
    key = _get("SECRET_KEY")
    if key:
        return key
    path = os.path.join(instance_dir(), SECRET_KEY_FILE)
    with _key_lock:
        if path in _key_cache:
            return _key_cache[path]
        key = _read_key(path)
        if not key:
            key = secrets.token_hex(32)
            try:
                os.makedirs(os.path.dirname(path), exist_ok=True)
                fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="ascii") as fh:
                    fh.write(key)
            except OSError:
                log.warning("Could not save the secret key in %s; using a key for this run only",
                            instance_dir())
        _key_cache[path] = key
        return key


def ai_daily_limit() -> int:
    value = _get("AI_DAILY_LIMIT")
    try:
        limit = int(value) if value else DEFAULT_AI_DAILY_LIMIT
    except ValueError:
        log.warning("AI_DAILY_LIMIT=%r is not a whole number; using %d", value,
                    DEFAULT_AI_DAILY_LIMIT)
        return DEFAULT_AI_DAILY_LIMIT
    return max(limit, 0)


def app_timezone_name() -> str:
    return _get("APP_TIMEZONE") or DEFAULT_APP_TIMEZONE


def app_timezone() -> datetime.tzinfo:
    """APP_TIMEZONE as a zoneinfo zone (the tzdata package supplies the zone files on
    Windows). An unknown name logs a warning and uses Asia/Karachi; if even that is missing
    (tzdata not installed), Pakistan's fixed UTC+05:00 (it has no daylight saving)."""
    name = app_timezone_name()
    for candidate in (name, DEFAULT_APP_TIMEZONE):
        try:
            return zoneinfo.ZoneInfo(candidate)
        except (zoneinfo.ZoneInfoNotFoundError, ValueError):
            log.warning("APP_TIMEZONE=%r is not a known time zone", candidate)
    return datetime.timezone(datetime.timedelta(hours=5), "PKT")


def utc_now() -> datetime.datetime:
    """The real time, in UTC (tests patch this to stand just after midnight in Pakistan)."""
    return datetime.datetime.now(datetime.timezone.utc)


def local_now() -> datetime.datetime:
    """The wall-clock time in APP_TIMEZONE, as a naive datetime (like the browser's ?now=)."""
    return utc_now().astimezone(app_timezone()).replace(tzinfo=None)


def local_today() -> datetime.date:
    """Today's date in APP_TIMEZONE. Use this, never datetime.date.today()."""
    return local_now().date()


def load_env_file(path=".env") -> None:
    """Copy KEY=VALUE lines from a local .env file into os.environ (existing variables win).
    Only used when the app is started with `python app.py`; no extra package needed."""
    try:
        with open(path, encoding="utf-8") as fh:
            lines = fh.read().splitlines()
    except OSError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        if key.startswith("export "):
            key = key[len("export "):].strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value
