"""Student accounts: sign up, log in/out, change password, export and delete, plus the
activity log (kind, date and a number only).

- Passwords are hashed with werkzeug.security (generate_password_hash / check_password_hash).
  A plain password is never stored, logged or sent back.
- Flask's session cookie holds ONLY the user id ("uid") and a random journal token ("jt"):
  HttpOnly, SameSite=Lax, Secure off localhost, valid for 12 hours from login (see app.py).
- The journal key is derived from the password at sign-up/login (journal.derive_key) and
  kept only in server memory under that token; logging out or deleting the account removes
  it, and changing the password re-encrypts every entry (journal.py).
- After 5 wrong passwords for a username, its logins are blocked for 60 seconds
  (quota.login_lockout). The same counter covers change password and delete account.
- Every route here works only on the logged-in user's own data: the user id always comes
  from the signed cookie, never from the request body.
- Guests ("Continue as guest") never touch this module's database: nothing is saved.
"""
import logging
import re
import sqlite3

from flask import Blueprint, current_app, jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

import db
import journal
import quota

log = logging.getLogger("accounts")

bp = Blueprint("accounts", __name__)

USERNAME_RE = re.compile(r"[A-Za-z0-9_]{3,20}")
MIN_PASSWORD = 8
MAX_PASSWORD = 200  # hashing a huge string would be slow
AUDIENCES = ("junior", "senior")
MAX_FOCUS_MINUTES = 120

USERNAME_RULE = "Username: 3-20 letters, digits or underscores"
PASSWORD_RULE = f"Password: at least {MIN_PASSWORD} characters"
WRONG_LOGIN = "Wrong username or password"
LOGIN_REQUIRED = "Please log in first"

_dummy_hash = None


def _dummy():
    """A real hash to check against when the username does not exist, so a missing account
    takes as long to answer as a wrong password."""
    global _dummy_hash
    if _dummy_hash is None:
        _dummy_hash = generate_password_hash("not-a-real-password")
    return _dummy_hash


def _error(message, status, retry_after=None):
    res = jsonify({"error": message})
    res.status_code = status
    if retry_after:
        res.headers["Retry-After"] = str(retry_after)
    return res


def _body():
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def _str(data, key):
    value = data.get(key)
    return value if isinstance(value, str) else ""


def _password_problem(password):
    if len(password) < MIN_PASSWORD:
        return f"Password must be at least {MIN_PASSWORD} characters"
    if len(password) > MAX_PASSWORD:
        return f"Password must be at most {MAX_PASSWORD} characters"
    return None


def _locked(username):
    wait = quota.login_lockout.retry_after(username)
    if wait:
        return _error(f"Too many wrong passwords. Please wait {wait} seconds and try again.",
                      429, wait)
    return None


def current_user_id():
    """The logged-in user's id from the signed cookie, or None for a guest."""
    uid = session.get("uid")
    return uid if isinstance(uid, int) and not isinstance(uid, bool) else None


def current_user():
    """The logged-in user's row, or None. A cookie for a deleted account is cleared."""
    uid = current_user_id()
    if uid is None:
        return None
    user = db.user_by_id(uid)
    if user is None:
        _log_out()
    return user


def journal_token():
    """This login's journal token from the cookie (a random string, never the key)."""
    token = session.get("jt")
    return token if isinstance(token, str) else None


def journal_key(user_id):
    """The journal key for this login, from server memory only; None if it is gone."""
    return journal.keys.get(journal_token(), user_id)


def _log_out():
    journal.keys.forget(journal_token())  # the key leaves memory with the login
    session.clear()


def _log_in(user, password):
    """Start a login: the cookie gets the user id and a random token; the journal key made
    from the password stays in server memory under that token (never in the cookie)."""
    salt = user["journal_salt"]
    if salt is None:  # an account from before the journal
        db.set_journal_salt(user["id"], journal.new_salt())
        salt = db.user_by_id(user["id"])["journal_salt"]
    key = journal.derive_key(password, bytes(salt))
    _log_out()
    ttl = current_app.permanent_session_lifetime.total_seconds()
    session["uid"] = user["id"]
    session["jt"] = journal.keys.put(user["id"], key, ttl)
    session.permanent = True  # expires PERMANENT_SESSION_LIFETIME (12 h) after login


def _me(user):
    return {"logged_in": True, "username": user["username"], "audience": user["audience"]}


def record(user_id, kind, value):
    """Add one activity row for a logged-in student. Never raises: progress tracking must
    not break the tutor. Logs only the kind, never any content."""
    if user_id is None:
        return
    try:
        db.add_activity(user_id, kind, value)
    except (sqlite3.Error, ValueError, OSError) as exc:
        log.warning("could not record %s activity: %s", kind, type(exc).__name__)


# ---------------------------------------------------------------- routes

@bp.post("/api/signup")
def signup():
    data = _body()
    username, password = _str(data, "username").strip(), _str(data, "password")
    audience = data.get("audience")
    if not USERNAME_RE.fullmatch(username):
        return _error(f"{USERNAME_RULE}.", 400)
    problem = _password_problem(password)
    if problem:
        return _error(problem, 400)
    if audience not in AUDIENCES:
        return _error("audience must be 'junior' or 'senior'", 400)
    user_id = db.create_user(username, generate_password_hash(password), audience,
                             journal.new_salt())
    if user_id is None:
        return _error("That username is taken. Please choose another one.", 409)
    user = db.user_by_id(user_id)
    _log_in(user, password)
    return jsonify(_me(user)), 201


@bp.post("/api/login")
def login():
    data = _body()
    username, password = _str(data, "username").strip(), _str(data, "password")
    if not username or not password or len(username) > 20 or len(password) > MAX_PASSWORD:
        return _error(WRONG_LOGIN, 401)
    locked = _locked(username)
    if locked:
        return locked
    user = db.user_by_name(username)
    ok = check_password_hash(user["password_hash"] if user else _dummy(), password)
    if user is None or not ok:
        quota.login_lockout.fail(username)
        return _error(WRONG_LOGIN, 401)
    quota.login_lockout.succeed(username)
    _log_in(user, password)
    return jsonify(_me(user))


@bp.post("/api/logout")
def logout():
    _log_out()
    return jsonify({"logged_in": False})


@bp.get("/api/me")
def me():
    user = current_user()
    return jsonify(_me(user) if user else {"logged_in": False})


def _check_own_password(user, password):
    """None if password is the user's own, else an error response (and one more strike)."""
    locked = _locked(user["username"])
    if locked:
        return locked
    if len(password) > MAX_PASSWORD or not check_password_hash(user["password_hash"], password):
        quota.login_lockout.fail(user["username"])
        return _error("That password is not right", 403)
    return None


@bp.post("/api/account/password")
def change_password():
    user = current_user()
    if user is None:
        return _error(LOGIN_REQUIRED, 401)
    data = _body()
    old = _str(data, "old_password")
    wrong = _check_own_password(user, old)
    if wrong:
        return wrong
    new = _str(data, "new_password")
    problem = _password_problem(new)
    if problem:
        return _error(problem, 400)
    # Re-encrypt the journal: the old key comes from the old password just checked (so this
    # works even after a restart), the new key from the new password and a new salt.
    salt = user["journal_salt"]
    old_key = journal.derive_key(old, bytes(salt)) if salt is not None else None
    new_salt = journal.new_salt()
    new_key = journal.derive_key(new, new_salt)

    def reencrypt(token):
        return journal.encrypt(new_key, journal.decrypt(old_key, token))

    try:
        db.change_password(user["id"], generate_password_hash(new), new_salt, reencrypt)
    except journal.Locked:  # an entry the old key can't open: change nothing
        log.warning("password change stopped: a journal entry could not be re-encrypted")
        return _error("Couldn't change the password. Please try again.", 500)
    # this login keeps working with the new key; every other login must log in again
    journal.keys.replace(journal_token(), user["id"], new_key)
    journal.keys.forget_user(user["id"], keep=journal_token())
    quota.login_lockout.succeed(user["username"])
    return jsonify({"ok": True})


@bp.get("/api/account/export")
def export():
    """Everything stored about the logged-in student, as a JSON download (never the hash)."""
    user = current_user()
    if user is None:
        return _error(LOGIN_REQUIRED, 401)
    res = jsonify({
        "exported_on": db.today(),
        "account": {"username": user["username"], "audience": user["audience"],
                    "created_on": user["created_on"]},
        "activity": db.activity_for(user["id"]),
        "timetable": db.blocks_for(user["id"]),
        "planner_settings": db.planner_settings_for(user["id"]),
        "tasks": db.tasks_for(user["id"]),
        "events": db.events_for(user["id"]),
        "productive_hours": db.preferences_for(user["id"]),
        "exams": db.exams_for(user["id"]),
        "journal": _journal_export(user["id"]),
        "progress_settings": {"daily_goal_minutes": user["daily_goal"]},
        "note": "This is all the tutor stores about you. Chats, problems, answers and study "
                "material are never saved.",
    })
    res.headers["Content-Disposition"] = (
        f'attachment; filename="tutor-data-{user["username"]}.json"')
    res.headers["Cache-Control"] = "no-store"
    return res


def _journal_export(user_id):
    """The student's own journal, opened with this login's key. Without the key (logged in
    before a restart) only the dates can be shown: the words stay locked."""
    key = journal_key(user_id)
    rows = db.journal_entries(user_id)
    if key is None:
        return {"locked": True, "dates": [date for date, _ in rows],
                "note": "Log in again to include your journal entries."}
    entries = []
    for date, token in rows:
        try:
            entries.append({"date": date, **journal.decrypt(key, token)})
        except journal.Locked:
            entries.append({"date": date, "locked": True})
    return {"locked": False, "entries": entries}


@bp.delete("/api/account")
def delete_account():
    user = current_user()
    if user is None:
        return _error(LOGIN_REQUIRED, 401)
    wrong = _check_own_password(user, _str(_body(), "password"))
    if wrong:
        return wrong
    db.delete_user(user["id"])  # every journal entry goes with it
    journal.keys.forget_user(user["id"])
    session.clear()
    return jsonify({"deleted": True})


def _today_stats(user_id):
    totals = db.day_totals(user_id)
    return {"date": db.today(),
            "focus_sessions": totals["focus"]["count"],
            "focus_minutes": totals["focus"]["total"],
            "solved": totals["solved"]["count"],
            "memorized": totals["memorized"]["count"]}


@bp.get("/api/activity/today")
def activity_today():
    user = current_user()
    if user is None:
        return _error(LOGIN_REQUIRED, 401)
    return jsonify(_today_stats(user["id"]))


@bp.post("/api/activity/focus")
def focus_done():
    """A finished focus session: stores only kind 'focus', today's date and the minutes.
    With task_id (one of the student's own tasks, from "Start focus" on the Today screen)
    the minutes also count against that task, so the planner plans less of it."""
    user = current_user()
    if user is None:
        return _error(LOGIN_REQUIRED, 401)
    data = _body()
    minutes = data.get("minutes")
    if (isinstance(minutes, bool) or not isinstance(minutes, int)
            or not 1 <= minutes <= MAX_FOCUS_MINUTES):
        return _error(f"minutes must be a whole number from 1 to {MAX_FOCUS_MINUTES}", 400)
    task_id = data.get("task_id")
    task = None
    if task_id is not None:
        if isinstance(task_id, bool) or not isinstance(task_id, int):
            return _error("task_id must be a whole number", 400)
        if db.task_for(user["id"], task_id) is None:  # someone else's, or deleted
            return _error("unknown task", 404)
        task = db.add_task_focus(user["id"], task_id, minutes)
    record(user["id"], "focus", minutes)
    stats = _today_stats(user["id"])
    if task is not None:
        stats["task"] = task
    return jsonify(stats)
