"""Voice input: speech to text with Whisper, chosen by STT_PROVIDER.

- "local" (default): faster-whisper on this machine's CPU. Students' voices never leave the
  laptop. The model is loaded from the local cache only (local_files_only=True), so this path
  makes no network calls; download it once with:  python speech.py
- "groq": Groq's hosted Whisper API (whisper-large-v3-turbo; Roman Urdu translation uses
  whisper-large-v3, because the turbo model cannot translate). Counts towards AI_DAILY_LIMIT.

Either way the audio stays in memory (bytes / io.BytesIO): it is never written to disk and
never logged. Configuration comes from config.py at call time: STT_PROVIDER, WHISPER_MODEL,
GROQ_API_KEY and MOCK_MODE.
"""
import io
import threading

import requests

import config
import quota
import tutor_ai

DEFAULT_WHISPER_MODEL = config.DEFAULT_WHISPER_MODEL
MAX_AUDIO_BYTES = 5 * 1024 * 1024
MAX_AUDIO_SECONDS = 30
DURATION_SLACK = 1.0   # container rounding: a 30 s recording may report 30.3 s
MOCK_TRANSCRIPT = "x equals five"
STT_TIMEOUT = (5, 60)


class SpeechUnavailable(Exception):
    """Speech to text is not available: the local model is not installed or downloaded, or
    the Groq service is not set up, unreachable or resting. status is the HTTP status."""

    def __init__(self, message, status=503):
        super().__init__(message)
        self.status = status


class AudioInvalid(Exception):
    """The recording could not be read, or is too long."""


_model = None
_model_lock = threading.Lock()


def whisper_model_name() -> str:
    return config.whisper_model()


def _load_model():
    """Load WhisperModel once (on the first request) and keep it loaded."""
    global _model
    with _model_lock:
        if _model is None:
            try:
                from faster_whisper import WhisperModel  # only needed for real transcription
            except ImportError as exc:
                raise SpeechUnavailable(
                    "Voice input needs faster-whisper. Run: pip install -r requirements-local.txt"
                ) from exc
            name = whisper_model_name()
            try:
                _model = WhisperModel(name, device="cpu", compute_type="int8",
                                      local_files_only=True)
            except Exception as exc:
                raise SpeechUnavailable(
                    f"The speech model '{name}' is not downloaded yet. Run once: python speech.py"
                ) from exc
        return _model


def transcribe(audio: bytes, language=tutor_ai.ENGLISH, filename="voice.webm") -> str:
    """Text of the recording. English sessions transcribe English; Roman Urdu sessions
    translate, so Urdu speech becomes English text for the tutor."""
    if tutor_ai.mock_mode():
        return MOCK_TRANSCRIPT
    if config.stt_provider() == config.GROQ:
        return _groq_transcribe(audio, language, filename)
    model = _load_model()
    options = {"task": "translate"} if language == tutor_ai.ROMAN_URDU else {"language": "en"}
    try:
        segments, info = model.transcribe(io.BytesIO(audio), beam_size=1, **options)
        if getattr(info, "duration", 0) > MAX_AUDIO_SECONDS + DURATION_SLACK:
            raise AudioInvalid(f"The recording must be at most {MAX_AUDIO_SECONDS} seconds")
        text = " ".join(seg.text.strip() for seg in segments)
    except AudioInvalid:
        raise
    except Exception as exc:  # undecodable audio: PyAV/ctranslate2 errors vary by format
        raise AudioInvalid("Couldn't read the recording. Please try again.") from exc
    return " ".join(text.split())


def _groq_transcribe(audio, language, filename):
    """Groq's OpenAI-compatible transcription/translation API. The bytes go straight from
    memory into the request body."""
    key = config.groq_api_key()
    if not key:
        raise SpeechUnavailable("Voice input online needs GROQ_API_KEY. "
                                "Set it in the environment (see .env.example).")
    if not quota.daily.take():
        raise SpeechUnavailable(tutor_ai.RESTING_MESSAGE, 429)
    if language == tutor_ai.ROMAN_URDU:
        url, data = config.GROQ_TRANSLATE_URL, {"model": config.GROQ_TRANSLATE_MODEL}
    else:
        url, data = config.GROQ_TRANSCRIBE_URL, {"model": config.GROQ_STT_MODEL, "language": "en"}
    data.update(response_format="verbose_json", temperature="0")
    try:
        res = requests.post(url, headers={"Authorization": f"Bearer {key}"}, data=data,
                            files={"file": (filename or "voice.webm", audio)},
                            timeout=STT_TIMEOUT)
    except requests.RequestException as exc:
        raise SpeechUnavailable("Couldn't reach the online speech service (Groq). "
                                "Please try again, or type your answer.") from exc
    if res.status_code == 429:
        raise SpeechUnavailable(tutor_ai.RESTING_MESSAGE, 429)
    if res.status_code in (401, 403):
        raise SpeechUnavailable("The online speech service (Groq) rejected GROQ_API_KEY. "
                                "Check the key and restart the app.")
    if res.status_code == 400:
        raise AudioInvalid("Couldn't read the recording. Please try again.")
    if res.status_code != 200:
        raise SpeechUnavailable(f"The online speech service (Groq) returned an error "
                                f"(HTTP {res.status_code}). Please try again, or type your answer.")
    try:
        body = res.json()
        text = body.get("text", "")
        duration = body.get("duration") or 0
    except (ValueError, AttributeError) as exc:
        raise SpeechUnavailable("The online speech service (Groq) sent an unexpected answer. "
                                "Please try again.") from exc
    if isinstance(duration, (int, float)) and duration > MAX_AUDIO_SECONDS + DURATION_SLACK:
        raise AudioInvalid(f"The recording must be at most {MAX_AUDIO_SECONDS} seconds")
    return " ".join(str(text or "").split())


def download_model() -> None:
    """One-time setup: fetch the speech model into the local cache (needs internet once)."""
    from faster_whisper import WhisperModel
    name = whisper_model_name()
    WhisperModel(name, device="cpu", compute_type="int8")
    print(f"Speech model '{name}' is ready. Voice input now works offline.")


if __name__ == "__main__":
    download_model()
