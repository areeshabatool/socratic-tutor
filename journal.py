"""The private journal's encryption: pure code, no Flask, no database, no AI.

A journal is a child's private diary on a shared laptop, so whoever can read the database
file (the laptop's owner, a backup, a copied folder) must not be able to read it.

- Every user has a random salt (users.journal_salt). At login the key is derived from the
  password with hashlib.scrypt(password, salt) and kept ONLY in this process's memory
  (KeyStore), under a random token that the login cookie carries. The key itself is never
  in the cookie, never on disk and never logged.
- Entries are encrypted with Fernet (AES-128-CBC + HMAC-SHA256, from the cryptography
  package). Only the date is plain text (for the calendar and the streak); the mood and
  every word are inside the encrypted token.
- Logging out, the 12-hour session end and deleting the account remove the key. A server
  restart forgets every key: the student just logs in again.
- Nobody, not even the server's owner, can recover a journal without the password.
"""
import base64
import datetime
import hashlib
import json
import re
import secrets
import threading
import time

from cryptography.fernet import Fernet, InvalidToken

SALT_BYTES = 16
# scrypt cost: 2**15 x 8 x 128 bytes = 32 MiB of memory and ~0.1 s per login (the same cost
# werkzeug uses for the password hash), so guessing passwords offline is slow too.
SCRYPT_N, SCRYPT_R, SCRYPT_P = 2 ** 15, 8, 1
SCRYPT_MAXMEM = 64 * 1024 * 1024

MOODS = ("great", "good", "okay", "low", "sad")
PROMPTS = ("learned", "hard", "proud")
MAX_PROMPT_CHARS = 300
MAX_WORDS = 1000
MAX_TEXT_CHARS = 8000  # 1,000 words fit easily; stops a huge paste before counting words
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


class Invalid(ValueError):
    """Bad journal input; the message is safe to show to the student."""


class Locked(Exception):
    """No key for this login (logged out, expired or the server restarted), or the key
    does not open this entry."""


# ---------------------------------------------------------------- keys and encryption

def new_salt() -> bytes:
    return secrets.token_bytes(SALT_BYTES)


def derive_key(password: str, salt: bytes) -> bytes:
    """The 32-byte journal key for this password and salt (a Fernet key, base64)."""
    raw = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=SCRYPT_N, r=SCRYPT_R,
                         p=SCRYPT_P, maxmem=SCRYPT_MAXMEM, dklen=32)
    return base64.urlsafe_b64encode(raw)


def encrypt(key: bytes, entry: dict) -> bytes:
    """A Fernet token holding the entry's mood, prompts and text (never the date only)."""
    data = {"mood": entry.get("mood"), "prompts": entry.get("prompts", {}),
            "text": entry.get("text", "")}
    return Fernet(key).encrypt(json.dumps(data, ensure_ascii=False).encode("utf-8"))


def decrypt(key: bytes, token: bytes) -> dict:
    """The entry stored in token. Locked if the key is wrong or the token was changed."""
    try:
        data = json.loads(Fernet(key).decrypt(bytes(token)).decode("utf-8"))
    except (InvalidToken, ValueError, TypeError):
        raise Locked() from None
    return {"mood": data.get("mood"), "prompts": data.get("prompts") or {},
            "text": data.get("text") or ""}


# ---------------------------------------------------------------- the in-memory key store

class KeyStore:
    """token -> (user_id, key, expires): in this process's memory only. A token is a random
    string in the login cookie; it means nothing without this store."""

    MAX_KEYS = 5000  # memory bound: the oldest login is dropped beyond this

    def __init__(self):
        self._keys = {}
        self._lock = threading.Lock()

    def _purge(self, now):
        for token in [t for t, (_, _, exp) in self._keys.items() if exp <= now]:
            del self._keys[token]

    def put(self, user_id: int, key: bytes, ttl_seconds: float) -> str:
        """Keep key for user_id until ttl_seconds from now; returns the new token."""
        token = secrets.token_urlsafe(32)
        now = time.monotonic()
        with self._lock:
            self._purge(now)
            while len(self._keys) >= self.MAX_KEYS:
                del self._keys[next(iter(self._keys))]
            self._keys[token] = (user_id, key, now + ttl_seconds)
        return token

    def get(self, token, user_id):
        """The key, only if token belongs to user_id and has not expired; else None."""
        if not isinstance(token, str):
            return None
        with self._lock:
            item = self._keys.get(token)
            if item is None:
                return None
            if item[2] <= time.monotonic():
                del self._keys[token]
                return None
            return item[1] if item[0] == user_id else None

    def replace(self, token, user_id, key) -> None:
        """A new key for this login (after a password change) with the same expiry."""
        with self._lock:
            item = self._keys.get(token)
            if item is not None and item[0] == user_id:
                self._keys[token] = (user_id, key, item[2])

    def forget(self, token) -> None:
        if isinstance(token, str):
            with self._lock:
                self._keys.pop(token, None)

    def forget_user(self, user_id, keep=None) -> None:
        """Remove every key of user_id (all their logins), except the token keep."""
        with self._lock:
            for token in [t for t, (uid, _, _) in self._keys.items()
                          if uid == user_id and t != keep]:
                del self._keys[token]

    def has_token(self, token) -> bool:
        with self._lock:
            return token in self._keys

    def clear(self) -> None:
        with self._lock:
            self._keys.clear()

    def __repr__(self):  # never print keys
        return f"<KeyStore with {len(self._keys)} keys>"


keys = KeyStore()


# ---------------------------------------------------------------- entries

def parse_date(value) -> str:
    """value as an ISO date string (YYYY-MM-DD), or Invalid."""
    if not isinstance(value, str) or not DATE_RE.fullmatch(value):
        raise Invalid("date must look like YYYY-MM-DD")
    try:
        datetime.date.fromisoformat(value)
    except ValueError:
        raise Invalid("date is not a real day") from None
    return value


def word_count(text: str) -> int:
    return len(text.split())


def validate_entry(data) -> dict:
    """A clean {mood, prompts, text} from a request body, or Invalid."""
    if not isinstance(data, dict):
        raise Invalid("Please send the entry as JSON")
    mood = data.get("mood")
    if mood is not None and mood not in MOODS:
        raise Invalid(f"mood must be one of {', '.join(MOODS)}")
    raw = data.get("prompts", {})
    if not isinstance(raw, dict):
        raise Invalid("prompts must be an object")
    prompts = {}
    for name in PROMPTS:
        value = raw.get(name, "")
        if not isinstance(value, str):
            raise Invalid(f"{name} must be text")
        if len(value) > MAX_PROMPT_CHARS:
            raise Invalid(f"Each short answer can be at most {MAX_PROMPT_CHARS} characters")
        prompts[name] = value
    text = data.get("text", "")
    if not isinstance(text, str):
        raise Invalid("text must be text")
    if len(text) > MAX_TEXT_CHARS or word_count(text) > MAX_WORDS:
        raise Invalid(f"Free writing can be at most {MAX_WORDS:,} words")
    return {"mood": mood, "prompts": prompts, "text": text}


def is_empty(entry: dict) -> bool:
    return (entry["mood"] is None and not entry["text"].strip()
            and not any(v.strip() for v in entry["prompts"].values()))


def streak(dates, today: datetime.date) -> int:
    """Days in a row with an entry, ending today (or yesterday, if today is not written yet)."""
    have = set(dates)
    day = today if today.isoformat() in have else today - datetime.timedelta(days=1)
    count = 0
    while day.isoformat() in have:
        count += 1
        day -= datetime.timedelta(days=1)
    return count
