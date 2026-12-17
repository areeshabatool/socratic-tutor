"""In-memory limits that protect the free AI quota and the tutor PIN.

- RateLimiter: at most N events per key (an IP address) in a sliding time window.
- DailyCounter: at most config.ai_daily_limit() AI requests per calendar day (server time).
- LoginLockout: after 5 wrong passwords for a username, logins for it are blocked 60 seconds.

State lives in this process only (gunicorn runs one worker), is lost on restart, and holds
IP addresses (or lower-cased usernames) with timestamps only: never messages, answers, PINs
or passwords.
"""
import datetime
import math
import threading
import time
from collections import deque

import config

MAX_KEYS = 10000  # memory bound: the oldest key is dropped beyond this


def _now():
    return time.monotonic()


def _today():
    return datetime.date.today()


class RateLimiter:
    def __init__(self, limit, window_seconds):
        self.limit = limit
        self.window = window_seconds
        self._events = {}
        self._lock = threading.Lock()

    def _recent(self, key, now):
        events = self._events.get(key)
        if events is None:
            return None
        while events and events[0] <= now - self.window:
            events.popleft()
        if not events:
            del self._events[key]
            return None
        return events

    def blocked(self, key) -> bool:
        """True if key already used up its limit in the current window (records nothing)."""
        with self._lock:
            events = self._recent(key, _now())
            return events is not None and len(events) >= self.limit

    def hit(self, key) -> bool:
        """Record one event for key. False (and nothing recorded) if over the limit."""
        now = _now()
        with self._lock:
            events = self._recent(key, now)
            if events is None:
                if len(self._events) >= MAX_KEYS:
                    self._events.pop(next(iter(self._events)))
                events = self._events[key] = deque()
            if len(events) >= self.limit:
                return False
            events.append(now)
            return True

    def retry_after(self, key) -> int:
        """Seconds until key may try again (0 if it may now)."""
        now = _now()
        with self._lock:
            events = self._recent(key, now)
            if events is None or len(events) < self.limit:
                return 0
            return max(1, int(events[0] + self.window - now) + 1)

    def reset(self):
        with self._lock:
            self._events.clear()


class DailyCounter:
    def __init__(self):
        self._day = None
        self._count = 0
        self._lock = threading.Lock()

    def take(self) -> bool:
        """Count one AI request for today. False (nothing counted) if today's limit is used up."""
        today = _today()
        with self._lock:
            if self._day != today:
                self._day, self._count = today, 0
            if self._count >= config.ai_daily_limit():
                return False
            self._count += 1
            return True

    def used(self) -> int:
        with self._lock:
            return self._count if self._day == _today() else 0

    def reset(self):
        with self._lock:
            self._day, self._count = None, 0


class LoginLockout:
    """Counts wrong passwords per username (any username, even one that does not exist, so
    the answer never tells whether an account exists)."""

    def __init__(self, limit, lock_seconds):
        self.limit = limit
        self.lock_seconds = lock_seconds
        self._state = {}  # key -> [wrong attempts since the last lock, locked until]
        self._lock = threading.Lock()

    @staticmethod
    def _key(username):
        return str(username or "").strip().lower()

    def retry_after(self, username) -> int:
        """Seconds until this username may try again (0: it may now)."""
        with self._lock:
            entry = self._state.get(self._key(username))
            if not entry or entry[1] <= _now():
                return 0
            return max(1, math.ceil(entry[1] - _now()))

    def fail(self, username):
        key = self._key(username)
        with self._lock:
            entry = self._state.get(key)
            if entry is None:
                if len(self._state) >= MAX_KEYS:
                    self._state.pop(next(iter(self._state)))
                entry = self._state[key] = [0, 0.0]
            entry[0] += 1
            if entry[0] >= self.limit:
                entry[0], entry[1] = 0, _now() + self.lock_seconds

    def succeed(self, username):
        with self._lock:
            self._state.pop(self._key(username), None)

    def reset(self):
        with self._lock:
            self._state.clear()


CHAT_LIMIT = 20             # tutor messages per IP ...
CHAT_WINDOW = 10 * 60       # ... per 10 minutes
EXTRA_LIMIT = 20            # Visual Story, lessons + voice transcriptions per IP per 10 minutes
PIN_LIMIT = 5               # wrong tutor PINs per IP ...
PIN_WINDOW = 60 * 60        # ... per hour
LOGIN_FAILURES = 5          # wrong passwords for one username ...
LOGIN_LOCK_SECONDS = 60     # ... block its logins for 60 seconds

chat_limiter = RateLimiter(CHAT_LIMIT, CHAT_WINDOW)
extra_limiter = RateLimiter(EXTRA_LIMIT, CHAT_WINDOW)
pin_limiter = RateLimiter(PIN_LIMIT, PIN_WINDOW)
daily = DailyCounter()
login_lockout = LoginLockout(LOGIN_FAILURES, LOGIN_LOCK_SECONDS)


def reset_all():
    for limiter in (chat_limiter, extra_limiter, pin_limiter, daily, login_lockout):
        limiter.reset()
