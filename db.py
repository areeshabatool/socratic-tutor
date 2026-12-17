"""Local SQLite database for student accounts (Python's built-in sqlite3, no extra package).

The file is <INSTANCE_DIR>/tutor.db (config.database_path(), default instance/tutor.db), and
instance/ is git-ignored, so student data never goes to GitHub.

What is stored, and nothing more:
- users: a username, a password HASH (werkzeug), the audience and the sign-up date. No real
  names, emails, ages or birthdays, and never a plain password.
- activity: (user_id, date, kind, value): a kind from ACTIVITY_KINDS, a date and a whole
  number. NEVER chat text, problems, secret answers or study material.
- journal (version 3): one row per user and day: the date in plain text and the entry
  (mood, prompts, free writing) ENCRYPTED with a key from the student's password
  (journal.py). users.journal_salt is the random salt for that key. This file never sees a
  key or a word of the journal.
- (version 4) tasks.done_at: when the student marked a task done (local "YYYY-MM-DDTHH:MM",
  for on-time vs late on the Progress page), and users.daily_goal: focus minutes a day
  (NULL = the audience's default, progress.default_goal()).
- (version 5) tasks.difficulty (hard / medium / light); productive_hours: one row per user
  with "My study style" (the productive-hour ranges as JSON, hard_first, setup_done) and the
  answers of today's "Plan my day" (date, energy, minutes); events: one-off classes and
  events on a date (the weekly timetable is the timetable table).

The schema version is kept in PRAGMA user_version. To change the schema later, append a new
entry to MIGRATIONS (never edit an old one): every database is brought up to date, one
version at a time, each in its own transaction.
"""
import json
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
    # version 2: the planner (weekly timetable, tasks, study settings)
    [
        """CREATE TABLE timetable (
            id      INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
            day     INTEGER NOT NULL CHECK (day BETWEEN 0 AND 6),
            start   TEXT    NOT NULL CHECK (length(start) = 5),
            "end"   TEXT    NOT NULL CHECK (length("end") = 5 AND "end" > start),
            title   TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 60),
            kind    TEXT    NOT NULL CHECK (kind IN ('school', 'tuition', 'sports', 'other'))
        )""",
        "CREATE INDEX timetable_user ON timetable (user_id)",
        """CREATE TABLE tasks (
            id                INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id           INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
            title             TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
            subject           TEXT    NOT NULL DEFAULT '' CHECK (length(subject) <= 40),
            due_date          TEXT    NOT NULL CHECK (length(due_date) = 10),
            due_time          TEXT    CHECK (due_time IS NULL OR length(due_time) = 5),
            estimated_minutes INTEGER NOT NULL CHECK (estimated_minutes BETWEEN 5 AND 600),
            spent_minutes     INTEGER NOT NULL DEFAULT 0
                              CHECK (spent_minutes BETWEEN 0 AND 10000),
            priority          TEXT    NOT NULL CHECK (priority IN ('low', 'medium', 'high')),
            status            TEXT    NOT NULL
                              CHECK (status IN ('todo', 'in_progress', 'done')),
            notes             TEXT    NOT NULL DEFAULT '' CHECK (length(notes) <= 300),
            created_on        TEXT    NOT NULL
        )""",
        "CREATE INDEX tasks_user ON tasks (user_id)",
        """CREATE TABLE planner_settings (
            user_id         INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
            windows         TEXT    NOT NULL,  -- JSON: 7 x ({start, end} or null), Monday first
            max_daily       INTEGER NOT NULL CHECK (max_daily BETWEEN 15 AND 600),
            session_minutes INTEGER NOT NULL CHECK (session_minutes BETWEEN 10 AND 120),
            break_minutes   INTEGER NOT NULL CHECK (break_minutes BETWEEN 0 AND 30)
        )""",
    ],
    # version 3: the private journal (encrypted; older accounts get a salt at their next login)
    [
        "ALTER TABLE users ADD COLUMN journal_salt BLOB",
        """CREATE TABLE journal (
            user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
            date    TEXT    NOT NULL CHECK (length(date) = 10),  -- plain: calendar and streak
            data    BLOB    NOT NULL,  -- Fernet token: mood, prompts and free writing
            PRIMARY KEY (user_id, date)
        )""",
    ],
    # version 4: progress (when each task was finished, and the daily focus goal)
    [
        "ALTER TABLE tasks ADD COLUMN done_at TEXT CHECK (done_at IS NULL OR length(done_at) = 16)",
        "ALTER TABLE users ADD COLUMN daily_goal INTEGER "
        "CHECK (daily_goal IS NULL OR daily_goal BETWEEN 5 AND 600)",
    ],
    # version 5: the smarter planner (difficulty, productive hours, one-off events)
    [
        "ALTER TABLE tasks ADD COLUMN difficulty TEXT NOT NULL DEFAULT 'medium' "
        "CHECK (difficulty IN ('hard', 'medium', 'light'))",
        """CREATE TABLE productive_hours (
            user_id     INTEGER PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
            slots       TEXT    NOT NULL,  -- JSON: 7 x [{start, end}], Monday first
            hard_first  INTEGER NOT NULL DEFAULT 1 CHECK (hard_first IN (0, 1)),
            setup_done  INTEGER NOT NULL DEFAULT 0 CHECK (setup_done IN (0, 1)),
            day_date    TEXT    CHECK (day_date IS NULL OR length(day_date) = 10),
            day_energy  TEXT    CHECK (day_energy IS NULL OR
                                       day_energy IN ('energised', 'normal', 'tired')),
            day_minutes INTEGER CHECK (day_minutes IS NULL OR day_minutes BETWEEN 0 AND 600)
        )""",
        """CREATE TABLE events (
            id      INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
            date    TEXT    NOT NULL CHECK (length(date) = 10),
            start   TEXT    NOT NULL CHECK (length(start) = 5),
            "end"   TEXT    NOT NULL CHECK (length("end") = 5 AND "end" > start),
            title   TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 60),
            kind    TEXT    NOT NULL CHECK (kind IN ('school', 'tuition', 'sports', 'other'))
        )""",
        "CREATE INDEX events_user_date ON events (user_id, date)",
    ],
    # version 6: exam dates (countdown on the Today page and the exam timetable)
    [
        """CREATE TABLE exams (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
            subject     TEXT    NOT NULL CHECK (length(subject) BETWEEN 1 AND 40),
            paper       TEXT    NOT NULL DEFAULT '' CHECK (length(paper) <= 60),
            date        TEXT    NOT NULL CHECK (length(date) = 10),
            start_time  TEXT    CHECK (start_time IS NULL OR length(start_time) = 5),
            duration    INTEGER CHECK (duration IS NULL OR duration BETWEEN 10 AND 600),
            place       TEXT    NOT NULL DEFAULT '' CHECK (length(place) <= 60),
            notes       TEXT    NOT NULL DEFAULT '' CHECK (length(notes) <= 300),
            revise_from TEXT    CHECK (revise_from IS NULL OR length(revise_from) = 10),
            created_on  TEXT    NOT NULL CHECK (length(created_on) = 10)
        )""",
        "CREATE INDEX exams_user_date ON exams (user_id, date)",
    ],
]
SCHEMA_VERSION = len(MIGRATIONS)
# every table with a user_id column (all deleted with the account)
USER_TABLES = ("activity", "timetable", "tasks", "planner_settings", "journal",
               "productive_hours", "events", "exams")

_migrated = set()
_migrate_lock = threading.Lock()


def today() -> str:
    return config.local_today().isoformat()


def now_minute() -> str:
    """The time in APP_TIMEZONE to the minute: "YYYY-MM-DDTHH:MM"."""
    return config.local_now().strftime("%Y-%m-%dT%H:%M")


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

def create_user(username, password_hash, audience, journal_salt=None):
    """The new user's id, or None if the username is taken (case-insensitive)."""
    try:
        with transaction() as conn:
            cur = conn.execute(
                "INSERT INTO users (username, password_hash, audience, created_on, journal_salt) "
                "VALUES (?, ?, ?, ?, ?)",
                (username, password_hash, audience, today(), journal_salt))
            return cur.lastrowid
    except sqlite3.IntegrityError:
        return None


def user_by_id(user_id):
    with transaction() as conn:
        return conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()


def user_by_name(username):
    with transaction() as conn:
        return conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()


def set_journal_salt(user_id, salt):
    """Give an account made before the journal its salt (only if it has none yet)."""
    with transaction() as conn:
        conn.execute("UPDATE users SET journal_salt = ? WHERE id = ? AND journal_salt IS NULL",
                     (salt, user_id))


def set_daily_goal(user_id, minutes):
    with transaction() as conn:
        conn.execute("UPDATE users SET daily_goal = ? WHERE id = ?", (minutes, user_id))


def delete_user(user_id):
    """Delete the user and every row that belongs to them."""
    with transaction() as conn:
        for table in USER_TABLES:
            conn.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))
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


# ---------------------------------------------------------------- planner
# Every query below is limited to one user_id (from the login cookie), so a student can
# never see or change another student's rows: someone else's id simply finds nothing.

class TooMany(Exception):
    """The student already has the most rows allowed."""


def _block(row):
    return {"id": row["id"], "day": row["day"], "start": row["start"], "end": row["end"],
            "title": row["title"], "type": row["kind"]}


def blocks_for(user_id):
    with transaction() as conn:
        rows = conn.execute('SELECT * FROM timetable WHERE user_id = ? '
                            'ORDER BY day, start, "end", id', (user_id,)).fetchall()
    return [_block(r) for r in rows]


def add_blocks(user_id, blocks, limit):
    """Insert all the blocks, or none (TooMany if the total would pass limit)."""
    with transaction() as conn:
        count = conn.execute("SELECT COUNT(*) FROM timetable WHERE user_id = ?",
                             (user_id,)).fetchone()[0]
        if count + len(blocks) > limit:
            raise TooMany()
        ids = [conn.execute('INSERT INTO timetable (user_id, day, start, "end", title, kind) '
                            "VALUES (?, ?, ?, ?, ?, ?)",
                            (user_id, b["day"], b["start"], b["end"], b["title"], b["type"])
                            ).lastrowid for b in blocks]
        rows = conn.execute(f"SELECT * FROM timetable WHERE user_id = ? AND id IN "
                            f"({','.join('?' * len(ids))}) ORDER BY id",
                            (user_id, *ids)).fetchall() if ids else []
    return [_block(r) for r in rows]


def block_for(user_id, block_id):
    with transaction() as conn:
        row = conn.execute("SELECT * FROM timetable WHERE id = ? AND user_id = ?",
                           (block_id, user_id)).fetchone()
    return _block(row) if row else None


def update_block(user_id, block_id, b):
    with transaction() as conn:
        conn.execute('UPDATE timetable SET day = ?, start = ?, "end" = ?, title = ?, kind = ? '
                     "WHERE id = ? AND user_id = ?",
                     (b["day"], b["start"], b["end"], b["title"], b["type"], block_id, user_id))
    return block_for(user_id, block_id)


def delete_block(user_id, block_id) -> bool:
    with transaction() as conn:
        return conn.execute("DELETE FROM timetable WHERE id = ? AND user_id = ?",
                            (block_id, user_id)).rowcount > 0


TASK_FIELDS = ("title", "subject", "due_date", "due_time", "estimated_minutes", "priority",
               "difficulty", "status", "notes")


def _task(row):
    task = {k: row[k] for k in ("id",) + TASK_FIELDS + ("spent_minutes", "created_on", "done_at")}
    task["remaining_minutes"] = max(0, row["estimated_minutes"] - row["spent_minutes"])
    return task


def tasks_for(user_id):
    with transaction() as conn:
        rows = conn.execute("SELECT * FROM tasks WHERE user_id = ? ORDER BY due_date, "
                            "COALESCE(due_time, '99:99'), id", (user_id,)).fetchall()
    return [_task(r) for r in rows]


def task_for(user_id, task_id):
    with transaction() as conn:
        row = conn.execute("SELECT * FROM tasks WHERE id = ? AND user_id = ?",
                           (task_id, user_id)).fetchone()
    return _task(row) if row else None


def _task_values(t):
    return tuple(t.get(k, "medium") if k == "difficulty" else t[k] for k in TASK_FIELDS)


def _insert_task(conn, user_id, t):
    return conn.execute(
        f"INSERT INTO tasks (user_id, {', '.join(TASK_FIELDS)}, created_on, done_at) "
        f"VALUES (?, {', '.join('?' * len(TASK_FIELDS))}, ?, ?)",
        (user_id, *_task_values(t), today(),
         now_minute() if t["status"] == "done" else None)).lastrowid


def add_task(user_id, t, limit):
    with transaction() as conn:
        count = conn.execute("SELECT COUNT(*) FROM tasks WHERE user_id = ?",
                             (user_id,)).fetchone()[0]
        if count >= limit:
            raise TooMany()
        task_id = _insert_task(conn, user_id, t)
    return task_for(user_id, task_id)


def update_task(user_id, task_id, t):
    """Save the task. done_at is set the moment it becomes done (kept while it stays done)
    and cleared if it is opened again."""
    with transaction() as conn:
        conn.execute(f"UPDATE tasks SET {', '.join(k + ' = ?' for k in TASK_FIELDS)}, "
                     "done_at = CASE WHEN ? != 'done' THEN NULL "
                     "WHEN status = 'done' AND done_at IS NOT NULL THEN done_at ELSE ? END "
                     "WHERE id = ? AND user_id = ?",
                     (*_task_values(t), t["status"], now_minute(), task_id, user_id))
    return task_for(user_id, task_id)


def delete_task(user_id, task_id) -> bool:
    with transaction() as conn:
        return conn.execute("DELETE FROM tasks WHERE id = ? AND user_id = ?",
                            (task_id, user_id)).rowcount > 0


def add_task_focus(user_id, task_id, minutes):
    """Finished focus minutes count against the task (a task not started yet becomes
    in progress). None if the task is not this user's."""
    with transaction() as conn:
        changed = conn.execute(
            "UPDATE tasks SET spent_minutes = MIN(spent_minutes + ?, 10000), "
            "status = CASE status WHEN 'todo' THEN 'in_progress' ELSE status END "
            "WHERE id = ? AND user_id = ?", (minutes, task_id, user_id)).rowcount
    return task_for(user_id, task_id) if changed else None


def planner_settings_for(user_id):
    """The saved settings dict, or None (then the audience's defaults apply)."""
    with transaction() as conn:
        row = conn.execute("SELECT * FROM planner_settings WHERE user_id = ?",
                           (user_id,)).fetchone()
    if row is None:
        return None
    return {"windows": json.loads(row["windows"]), "max_daily": row["max_daily"],
            "session_minutes": row["session_minutes"], "break_minutes": row["break_minutes"]}


def save_planner_settings(user_id, s):
    with transaction() as conn:
        _save_planner_settings(conn, user_id, s)


def _save_planner_settings(conn, user_id, s):
    conn.execute("INSERT INTO planner_settings (user_id, windows, max_daily, "
                 "session_minutes, break_minutes) VALUES (?, ?, ?, ?, ?) "
                 "ON CONFLICT (user_id) DO UPDATE SET windows = excluded.windows, "
                 "max_daily = excluded.max_daily, session_minutes = excluded.session_minutes, "
                 "break_minutes = excluded.break_minutes",
                 (user_id, json.dumps(s["windows"]), s["max_daily"], s["session_minutes"],
                  s["break_minutes"]))


# ---------------------------------------------------------------- "My study style" and events

def preferences_for(user_id):
    """{slots, hard_first, setup_done, today: {date, energy, minutes} | None}, or None when
    the student has saved none yet."""
    with transaction() as conn:
        row = conn.execute("SELECT * FROM productive_hours WHERE user_id = ?",
                           (user_id,)).fetchone()
    if row is None:
        return None
    today_answers = None
    if row["day_date"]:
        today_answers = {"date": row["day_date"], "energy": row["day_energy"],
                         "minutes": row["day_minutes"]}
    return {"slots": json.loads(row["slots"]), "hard_first": bool(row["hard_first"]),
            "setup_done": bool(row["setup_done"]), "today": today_answers}


_EMPTY_SLOTS = json.dumps([[] for _ in range(7)])


def _save_preferences(conn, user_id, prefs):
    conn.execute("INSERT INTO productive_hours (user_id, slots, hard_first, setup_done) "
                 "VALUES (?, ?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET "
                 "slots = excluded.slots, hard_first = excluded.hard_first, "
                 "setup_done = excluded.setup_done",
                 (user_id, json.dumps(prefs["slots"]), int(prefs["hard_first"]),
                  int(prefs["setup_done"])))


def _save_day(conn, user_id, date, day):
    conn.execute("INSERT INTO productive_hours (user_id, slots, day_date, day_energy, "
                 "day_minutes) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET "
                 "day_date = excluded.day_date, day_energy = excluded.day_energy, "
                 "day_minutes = excluded.day_minutes",
                 (user_id, _EMPTY_SLOTS, date, day["energy"], day["minutes"]))


def save_preferences(user_id, prefs, settings):
    """"My study style": the productive hours and the planner settings, in ONE transaction."""
    with transaction() as conn:
        _save_preferences(conn, user_id, prefs)
        _save_planner_settings(conn, user_id, settings)


def _event(row):
    return {"id": row["id"], "date": row["date"], "start": row["start"], "end": row["end"],
            "title": row["title"], "type": row["kind"]}


def events_for(user_id, from_date=None):
    """The student's one-off events (from from_date on), by date and time."""
    with transaction() as conn:
        rows = conn.execute('SELECT * FROM events WHERE user_id = ? AND date >= ? '
                            'ORDER BY date, start, "end", id',
                            (user_id, from_date or "")).fetchall()
    return [_event(r) for r in rows]


def delete_event(user_id, event_id) -> bool:
    with transaction() as conn:
        return conn.execute("DELETE FROM events WHERE id = ? AND user_id = ?",
                            (event_id, user_id)).rowcount > 0


def add_planned(user_id, tasks, events, day, date, task_limit, event_limit, prune_before):
    """Save the confirmed preview: every task and event, and today's answers, or NOTHING
    (TooMany if a limit would be passed). Events before prune_before are tidied away."""
    with transaction() as conn:
        conn.execute("DELETE FROM events WHERE user_id = ? AND date < ?", (user_id, prune_before))
        count = conn.execute("SELECT COUNT(*) FROM tasks WHERE user_id = ?",
                             (user_id,)).fetchone()[0]
        if count + len(tasks) > task_limit:
            raise TooMany()
        count = conn.execute("SELECT COUNT(*) FROM events WHERE user_id = ?",
                             (user_id,)).fetchone()[0]
        if count + len(events) > event_limit:
            raise TooMany()
        task_ids = [_insert_task(conn, user_id, t) for t in tasks]
        event_ids = [conn.execute('INSERT INTO events (user_id, date, start, "end", title, kind) '
                                  "VALUES (?, ?, ?, ?, ?, ?)",
                                  (user_id, e["date"], e["start"], e["end"], e["title"],
                                   e["type"])).lastrowid for e in events]
        if day is not None:
            _save_day(conn, user_id, date, day)
    saved_tasks = [task_for(user_id, i) for i in task_ids]
    with transaction() as conn:
        rows = [conn.execute("SELECT * FROM events WHERE id = ? AND user_id = ?",
                             (i, user_id)).fetchone() for i in event_ids]
    return saved_tasks, [_event(r) for r in rows]


# ---------------------------------------------------------------- exams

EXAM_FIELDS = ("subject", "paper", "date", "start_time", "duration", "place", "notes",
               "revise_from")


def _exam(row):
    return {k: row[k] for k in ("id",) + EXAM_FIELDS + ("created_on",)}


def exams_for(user_id):
    with transaction() as conn:
        rows = conn.execute("SELECT * FROM exams WHERE user_id = ? ORDER BY date, "
                            "COALESCE(start_time, '99:99'), id", (user_id,)).fetchall()
    return [_exam(r) for r in rows]


def exam_for(user_id, exam_id):
    with transaction() as conn:
        row = conn.execute("SELECT * FROM exams WHERE id = ? AND user_id = ?",
                           (exam_id, user_id)).fetchone()
    return _exam(row) if row else None


def add_exams(user_id, exams, limit):
    """Save every exam, or NONE of them (TooMany if the limit would be passed)."""
    with transaction() as conn:
        count = conn.execute("SELECT COUNT(*) FROM exams WHERE user_id = ?",
                             (user_id,)).fetchone()[0]
        if count + len(exams) > limit:
            raise TooMany()
        ids = [conn.execute(
            f"INSERT INTO exams (user_id, {', '.join(EXAM_FIELDS)}, created_on) "
            f"VALUES (?, {', '.join('?' * len(EXAM_FIELDS))}, ?)",
            (user_id, *(e[k] for k in EXAM_FIELDS), today())).lastrowid for e in exams]
    return [exam_for(user_id, i) for i in ids]


def update_exam(user_id, exam_id, e):
    with transaction() as conn:
        conn.execute(f"UPDATE exams SET {', '.join(k + ' = ?' for k in EXAM_FIELDS)} "
                     "WHERE id = ? AND user_id = ?",
                     (*(e[k] for k in EXAM_FIELDS), exam_id, user_id))
    return exam_for(user_id, exam_id)


def delete_exam(user_id, exam_id) -> bool:
    with transaction() as conn:
        return conn.execute("DELETE FROM exams WHERE id = ? AND user_id = ?",
                            (exam_id, user_id)).rowcount > 0


def add_tasks(user_id, tasks, limit):
    """Save every task, or none (TooMany): "Plan revision" may make several parts."""
    with transaction() as conn:
        count = conn.execute("SELECT COUNT(*) FROM tasks WHERE user_id = ?",
                             (user_id,)).fetchone()[0]
        if count + len(tasks) > limit:
            raise TooMany()
        ids = [_insert_task(conn, user_id, t) for t in tasks]
    return [task_for(user_id, i) for i in ids]


# ---------------------------------------------------------------- progress

def done_tasks_for(user_id):
    """[{due_date, due_time, done_at}] of the student's finished tasks (no titles)."""
    with transaction() as conn:
        rows = conn.execute("SELECT due_date, due_time, done_at FROM tasks WHERE user_id = ? "
                            "AND status = 'done' AND done_at IS NOT NULL", (user_id,)).fetchall()
    return [dict(r) for r in rows]


def open_tasks_due(user_id, date):
    """How many of the student's tasks due on that day are not done yet."""
    with transaction() as conn:
        return conn.execute("SELECT COUNT(*) FROM tasks WHERE user_id = ? AND due_date = ? "
                            "AND status != 'done'", (user_id, date)).fetchone()[0]


def load_demo(user_id, activity, tasks, journal_rows):
    """Insert made-up demo rows for one (demo) user, all in one transaction."""
    with transaction() as conn:
        conn.executemany("INSERT INTO activity (user_id, date, kind, value) VALUES (?, ?, ?, ?)",
                         [(user_id, a["date"], a["kind"], a["value"]) for a in activity])
        conn.executemany(
            f"INSERT INTO tasks (user_id, {', '.join(TASK_FIELDS)}, spent_minutes, created_on, "
            f"done_at) VALUES (?, {', '.join('?' * len(TASK_FIELDS))}, ?, ?, ?)",
            [(user_id, *_task_values(t), t["spent_minutes"], t["created_on"],
              t["done_at"]) for t in tasks])
        conn.executemany("INSERT INTO journal (user_id, date, data) VALUES (?, ?, ?)",
                         [(user_id, date, token) for date, token in journal_rows])


# ---------------------------------------------------------------- journal
# Only encrypted tokens go in and out here; encrypting and decrypting is journal.py's job.

def journal_dates(user_id):
    with transaction() as conn:
        rows = conn.execute("SELECT date FROM journal WHERE user_id = ? ORDER BY date",
                            (user_id,)).fetchall()
    return [r["date"] for r in rows]


def journal_entry(user_id, date):
    """The encrypted token for that day, or None."""
    with transaction() as conn:
        row = conn.execute("SELECT data FROM journal WHERE user_id = ? AND date = ?",
                           (user_id, date)).fetchone()
    return bytes(row["data"]) if row else None


def journal_entries(user_id):
    """[(date, encrypted token)] oldest first."""
    with transaction() as conn:
        rows = conn.execute("SELECT date, data FROM journal WHERE user_id = ? ORDER BY date",
                            (user_id,)).fetchall()
    return [(r["date"], bytes(r["data"])) for r in rows]


def save_journal_entry(user_id, date, token):
    with transaction() as conn:
        conn.execute("INSERT INTO journal (user_id, date, data) VALUES (?, ?, ?) "
                     "ON CONFLICT (user_id, date) DO UPDATE SET data = excluded.data",
                     (user_id, date, token))


def delete_journal_entry(user_id, date) -> bool:
    with transaction() as conn:
        return conn.execute("DELETE FROM journal WHERE user_id = ? AND date = ?",
                            (user_id, date)).rowcount > 0


def change_password(user_id, password_hash, journal_salt, reencrypt):
    """New password hash and salt, and every journal entry re-encrypted, all in ONE
    transaction: reencrypt(old token) -> new token. If it raises, nothing changes."""
    with transaction() as conn:
        rows = conn.execute("SELECT date, data FROM journal WHERE user_id = ?",
                            (user_id,)).fetchall()
        for row in rows:
            conn.execute("UPDATE journal SET data = ? WHERE user_id = ? AND date = ?",
                         (reencrypt(bytes(row["data"])), user_id, row["date"]))
        conn.execute("UPDATE users SET password_hash = ?, journal_salt = ? WHERE id = ?",
                     (password_hash, journal_salt, user_id))
