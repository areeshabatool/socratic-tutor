"""Progress routes for logged-in students: daily, weekly and yearly totals and streaks.

- Guests get 401: nothing is ever saved for them.
- The user id ALWAYS comes from the login cookie. Every query is limited to it, so a student
  only ever sees their own numbers; asking for anyone else (?user=, ?user_id=, ?username=)
  answers 404.
- Totals are worked out by code (progress.py) from the activity log, finished tasks and the
  journal's DATES (never a word of the journal), using the laptop's local dates.
- POST /api/progress/demo exists only in MOCK_MODE (404 otherwise): it makes a demo account
  with a year of made-up activity, for screenshots and demos.
"""
import datetime
import secrets

from flask import Blueprint, jsonify, request
from werkzeug.security import generate_password_hash

import accounts
import config
import db
import journal
import progress

bp = Blueprint("progress", __name__)

OTHER_USER_KEYS = ("user", "user_id", "uid", "username")
DEMO_USERNAME = "demo_student"


def _error(message, status):
    return accounts._error(message, status)


def _user():
    user = accounts.current_user()
    if user is None:
        return None, _error(accounts.LOGIN_REQUIRED, 401)
    return user, None


def _goal(user):
    return user["daily_goal"] or progress.default_goal(user["audience"])


def _asks_for_someone_else(user):
    """True if the query names any user other than the logged-in one."""
    for key in OTHER_USER_KEYS:
        value = request.args.get(key)
        if value is None:
            continue
        if value != str(user["id"]) and value.lower() != user["username"].lower():
            return True
    return False


def _today():
    """The browser's date (?today=YYYY-MM-DD) if within a day of the laptop's, else the
    laptop's own local date (time zones differ)."""
    server = datetime.date.today()
    try:
        day = datetime.date.fromisoformat(journal.parse_date(request.args.get("today")))
    except journal.Invalid:
        return server
    return day if abs((day - server).days) <= 1 else server


@bp.get("/api/progress")
def progress_summary():
    user, err = _user()
    if err:
        return err
    if _asks_for_someone_else(user):
        return _error("Not found", 404)
    rng = request.args.get("range", "day")
    if rng not in progress.RANGES:
        return _error(f"range must be one of {', '.join(progress.RANGES)}", 400)
    today = _today()
    data = progress.summary(rng, db.activity_for(user["id"]), db.done_tasks_for(user["id"]),
                            db.journal_dates(user["id"]), today, _goal(user),
                            db.open_tasks_due(user["id"], today.isoformat()))
    data["audience"] = user["audience"]
    return jsonify(data)


@bp.route("/api/progress/goal", methods=["GET", "PUT"])
def goal():
    user, err = _user()
    if err:
        return err
    default = progress.default_goal(user["audience"])
    if request.method == "PUT":
        try:
            minutes = progress.validate_goal(accounts._body().get("minutes"))
        except progress.Invalid as exc:
            return _error(str(exc), 400)
        db.set_daily_goal(user["id"], minutes)
        return jsonify({"goal": minutes, "default": default})
    return jsonify({"goal": _goal(user), "default": default})


@bp.post("/api/progress/demo")
def load_demo():
    """MOCK_MODE only: a fresh demo account with a year of made-up activity, logged in."""
    if not config.mock_mode():
        return _error("Not found", 404)
    audience = accounts._body().get("audience", "senior")
    if audience not in accounts.AUDIENCES:
        return _error("audience must be 'junior' or 'senior'", 400)
    old = db.user_by_name(DEMO_USERNAME)
    if old is not None:  # start again from a clean demo
        db.delete_user(old["id"])
        journal.keys.forget_user(old["id"])
    password = secrets.token_urlsafe(18)  # never shown: the button logs you in
    salt = journal.new_salt()
    user_id = db.create_user(DEMO_USERNAME, generate_password_hash(password), audience, salt)
    if user_id is None:
        return _error("Couldn't make the demo account. Please try again.", 409)
    key = journal.derive_key(password, salt)
    activity, tasks, dates = progress.demo_data(datetime.date.today())
    page = journal.validate_entry({"mood": "good", "prompts": {
        "learned": "Demo entry", "hard": "", "proud": ""}, "text": "Made-up demo entry."})
    db.load_demo(user_id, activity, tasks, [(d, journal.encrypt(key, page)) for d in dates])
    user = db.user_by_id(user_id)
    accounts._log_in(user, password)
    return jsonify({**accounts._me(user), "demo": True}), 201
