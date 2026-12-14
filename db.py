"""Local SQLite database for student accounts (Python's built-in sqlite3, no extra package).

The file is <INSTANCE_DIR>/tutor.db (config.database_path(), default instance/tutor.db), and
instance/ is git-ignored, so student data never goes to GitHub.

What is stored, and nothing more:
- users: a username, a password HASH (werkzeug), the audience and the sign-up date. No real
  names, emails, ages or birthdays, and never a plain password.
- activity: (user_id, date, kind, value): a kind from ACTIVITY_KINDS, a date and a whole
  number. NEVER chat text, problems, secret answers or study material.

The schema version is kept in PRAGMA user_version. To change the schema later, append a new
entry to MIGRATIONS (never edit an old one): every database is brought up to date, one
version at a time, each in its own transaction.
"""
import datetime
import os
import sqlite3
import threading

import config

ACTIVITY_KINDS = ("solved", "memorized", "focus")
MAX_ACTIVITY_VALUE = 1000

MIGRATIONS = [
    # version 1: accounts and the activity log
    [
        """CREATE TABLE users (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,  -- ids are never reused
            username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
            password_hash TEXT    NOT NULL,
            audience      TEXT    NOT NULL CHECK (audience IN ('junior', 'senior')),
            created_on    TEXT    NOT NULL
        )""",
        """CREATE TABLE activity (
            user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
            date    TEXT    NOT NULL,
            kind    TEXT    NOT NULL CHECK (kind IN ('solved', 'memorized', 'focus')),
            value   INTEGER NOT NULL CHECK (value BETWEEN 0 AND 1000)
        )""",
        "CREATE INDEX activity_user_date ON activity (user_id, date)",
    ],
]
SCHEMA_VERSION = len(MIGRATIONS)

_migrated = set()
_migrate_lock = threading.Lock()


def today() -> str:
    return datetime.date.today().isoformat()


def _open(path):
    conn = sqlite3.connect(path, timeout=10, isolation_level=None)  # explicit transactions
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _migrate(conn):
    version = conn.execute("PRAGMA user_version").fetchone()[0]
    if version > SCHEMA_VERSION:
        raise RuntimeError(f"The database is from a newer version of the app ({version})")
    for number in range(version + 1, SCHEMA_VERSION + 1):
        conn.execute("BEGIN IMMEDIATE")
        try:
            for statement in MIGRATIONS[number - 1]:
                conn.execute(statement)
            conn.execute(f"PRAGMA user_version = {number:d}")
            conn.execute("COMMIT")
        except BaseException:
            conn.execute("ROLLBACK")
            raise


def connect():
    """A new connection to the current database, migrated to SCHEMA_VERSION."""
    path = config.database_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = _open(path)
    try:
        with _migrate_lock:
            if path not in _migrated:
                _migrate(conn)
                _migrated.add(path)
    except BaseException:
        conn.close()
        raise
    return conn


class _Tx:
    """with transaction() as conn: one atomic unit of work, then the connection is closed."""

    def __enter__(self):
        self.conn = connect()
        self.conn.execute("BEGIN IMMEDIATE")
        return self.conn

    def __exit__(self, exc_type, exc, tb):
        try:
            self.conn.execute("ROLLBACK" if exc_type else "COMMIT")
        finally:
            self.conn.close()
        return False


def transaction():
    return _Tx()


def schema_version() -> int:
    conn = connect()
    try:
        return conn.execute("PRAGMA user_version").fetchone()[0]
    finally:
        conn.close()


# ---------------------------------------------------------------- users

def create_user(username, password_hash, audience):
    """The new user's id, or None if the username is taken (case-insensitive)."""
    try:
        with transaction() as conn:
            cur = conn.execute(
                "INSERT INTO users (username, password_hash, audience, created_on) "
                "VALUES (?, ?, ?, ?)", (username, password_hash, audience, today()))
            return cur.lastrowid
    except sqlite3.IntegrityError:
        return None


def user_by_id(user_id):
    with transaction() as conn:
        return conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()


def user_by_name(username):
    with transaction() as conn:
        return conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()


def set_password_hash(user_id, password_hash):
    with transaction() as conn:
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (password_hash, user_id))


def delete_user(user_id):
    """Delete the user and every row that belongs to them."""
    with transaction() as conn:
        conn.execute("DELETE FROM activity WHERE user_id = ?", (user_id,))
        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))


# ---------------------------------------------------------------- activity

def add_activity(user_id, kind, value, date=None):
    """Record one event: only the kind, the date and a whole number."""
    if kind not in ACTIVITY_KINDS:
        raise ValueError(f"unknown activity kind: {kind!r}")
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("activity value must be a whole number")
    value = max(0, min(MAX_ACTIVITY_VALUE, value))
    with transaction() as conn:
        conn.execute("INSERT INTO activity (user_id, date, kind, value) VALUES (?, ?, ?, ?)",
                     (user_id, date or today(), kind, value))


def activity_for(user_id):
    with transaction() as conn:
        rows = conn.execute("SELECT date, kind, value FROM activity WHERE user_id = ? "
                            "ORDER BY date, rowid", (user_id,)).fetchall()
    return [dict(row) for row in rows]


def day_totals(user_id, date=None):
    """{kind: {"count": n, "total": sum of values}} for one day (default today)."""
    with transaction() as conn:
        rows = conn.execute("SELECT kind, COUNT(*) AS count, COALESCE(SUM(value), 0) AS total "
                            "FROM activity WHERE user_id = ? AND date = ? GROUP BY kind",
                            (user_id, date or today())).fetchall()
    totals = {kind: {"count": 0, "total": 0} for kind in ACTIVITY_KINDS}
    for row in rows:
        totals[row["kind"]] = {"count": row["count"], "total": row["total"]}
    return totals
