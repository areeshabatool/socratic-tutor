"""Offline voice input: local Whisper speech recognition (faster-whisper) on the CPU.

Students' voices never leave this laptop. The audio stays in memory (io.BytesIO): it is never
written to disk and never logged. The model is loaded from the local cache only
(local_files_only=True), so this module makes no network calls; download it once with:

    python speech.py

Configuration is read at call time: WHISPER_MODEL (default "base") and MOCK_MODE.
"""
import io
import os
import threading

import tutor_ai

DEFAULT_WHISPER_MODEL = "base"
MAX_AUDIO_BYTES = 5 * 1024 * 1024
MAX_AUDIO_SECONDS = 30
DURATION_SLACK = 1.0   # container rounding: a 30 s recording may report 30.3 s
MOCK_TRANSCRIPT = "x equals five"


class SpeechUnavailable(Exception):
    """The speech model could not be loaded (not installed or not downloaded)."""


class AudioInvalid(Exception):
    """The recording could not be read, or is too long."""


_model = None
_model_lock = threading.Lock()


def whisper_model_name() -> str:
    return os.environ.get("WHISPER_MODEL", "").strip() or DEFAULT_WHISPER_MODEL


def _load_model():
    """Load WhisperModel once (on the first request) and keep it loaded."""
    global _model
    with _model_lock:
        if _model is None:
            try:
                from faster_whisper import WhisperModel  # only needed for real transcription
            except ImportError as exc:
                raise SpeechUnavailable(
                    "Voice input needs faster-whisper. Run: pip install -r requirements.txt"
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


def transcribe(audio: bytes, language=tutor_ai.ENGLISH) -> str:
    """Text of the recording. English sessions transcribe English; Roman Urdu sessions use
    task="translate", so Urdu speech becomes English text for the tutor."""
    if tutor_ai.mock_mode():
        return MOCK_TRANSCRIPT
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


def download_model() -> None:
    """One-time setup: fetch the speech model into the local cache (needs internet once)."""
    from faster_whisper import WhisperModel
    name = whisper_model_name()
    WhisperModel(name, device="cpu", compute_type="int8")
    print(f"Speech model '{name}' is ready. Voice input now works offline.")


if __name__ == "__main__":
    download_model()
