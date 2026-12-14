"""Example WSGI file for PythonAnywhere (see deploy/PYTHONANYWHERE.md).

Copy everything below into the WSGI configuration file that PythonAnywhere links from the
Web tab (/var/www/<yourusername>_pythonanywhere_com_wsgi.py), then replace every PLACEHOLDER.

The real values live ONLY in that file on PythonAnywhere, never in this repository.
Never commit a real key, PIN or secret key.
"""
import os
import sys

# The folder you cloned with git (change "yourusername" to your PythonAnywhere username).
PROJECT_DIR = "/home/yourusername/socratic-tutor"
if PROJECT_DIR not in sys.path:
    sys.path.insert(0, PROJECT_DIR)

# Online mode: the tutor and voice input both use Groq (api.groq.com is on PythonAnywhere's
# allowlist). Nothing tries to reach Ollama or load a local Whisper model.
os.environ["LLM_PROVIDER"] = "groq"
os.environ["STT_PROVIDER"] = "groq"

# Your secrets: replace the PLACEHOLDER values here, on PythonAnywhere only.
os.environ["GROQ_API_KEY"] = "PLACEHOLDER-paste-your-groq-api-key-here"
os.environ["TUTOR_PIN"] = "PLACEHOLDER-choose-a-pin"
os.environ["SECRET_KEY"] = "PLACEHOLDER-a-long-random-string"

# Optional: AI requests per day before the tutor rests until tomorrow (default 800).
# os.environ["AI_DAILY_LIMIT"] = "800"

from app import app as application  # noqa: E402  (the settings above must come first)
