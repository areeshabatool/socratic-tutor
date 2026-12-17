"""Journal routes for logged-in students: one private, encrypted entry per day.

- Guests get 401: nothing is ever saved for them.
- The user id ALWAYS comes from the login cookie, and every query is limited to it: another
  student's day simply is not there (404).
- The key comes ONLY from server memory (accounts.journal_key). If it is gone (the server
  restarted, or the password was changed in another login), the login is ended and the
  answer is 401 "locked": the student logs in again, and the key is made again.
- Journal text is never logged and never sent to the AI: this module does not import
  tutor_ai, and nothing here calls a model.
"""
import datetime

from flask import Blueprint, jsonify, request

import accounts
import config
import db
import journal

bp = Blueprint("journal", __name__)

LOCKED = "Your journal is locked. Please log in again to open it."
ONLY_TODAY = "You can only write in today's page."


def _error(message, status, **extra):
    res = jsonify({"error": message, **extra})
    res.status_code = status
    return res


def _open():
    """(user, key, None) or (None, None, error response)."""
    user = accounts.current_user()
    if user is None:
        return None, None, _error(accounts.LOGIN_REQUIRED, 401)
    key = accounts.journal_key(user["id"])
    if key is None:
        accounts._log_out()  # half a login: end it, so logging in again brings the key back
        return None, None, _error(LOCKED, 401, locked=True)
    return user, key, None


def _client_today():
    """The browser's date (?today=YYYY-MM-DD) if it is within a day of the server's (time
    zones differ), else the server's date."""
    server = config.local_today()
    try:
        day = datetime.date.fromisoformat(journal.parse_date(request.args.get("today")))
    except journal.Invalid:
        return server
    return day if abs((day - server).days) <= 1 else server


def _entry(user_id, key, date):
    token = db.journal_entry(user_id, date)
    if token is None:
        return None
    return {"date": date, **journal.decrypt(key, token)}


@bp.get("/api/journal")
def overview():
    """The calendar (dates with an entry: plain text), the streak and today's entry."""
    user, key, err = _open()
    if err:
        return err
    today = _client_today()
    dates = db.journal_dates(user["id"])
    try:
        entry = _entry(user["id"], key, today.isoformat())
    except journal.Locked:
        return _error(LOCKED, 401, locked=True)
    return jsonify({"today": today.isoformat(), "dates": dates,
                    "streak": journal.streak(dates, today), "entry": entry})


@bp.route("/api/journal/<date>", methods=["GET", "PUT"])
def entry(date):
    user, key, err = _open()
    if err:
        return err
    try:
        date = journal.parse_date(date)
    except journal.Invalid as exc:
        return _error(str(exc), 400)
    if request.method == "GET":
        try:
            found = _entry(user["id"], key, date)
        except journal.Locked:
            return _error(LOCKED, 401, locked=True)
        if found is None:
            return _error("No entry for that day", 404)
        return jsonify({"entry": found})

    # PUT: save today's page (the draft is saved the same way, every 10 seconds)
    server = config.local_today()
    if abs((datetime.date.fromisoformat(date) - server).days) > 1:
        return _error(ONLY_TODAY, 400)
    try:
        clean = journal.validate_entry(accounts._body())
    except journal.Invalid as exc:
        return _error(str(exc), 400)
    if journal.is_empty(clean):  # everything cleared: no entry (and no dot) for the day
        db.delete_journal_entry(user["id"], date)
        saved = None
    else:
        db.save_journal_entry(user["id"], date, journal.encrypt(key, clean))
        saved = {"date": date, **clean}
    dates = db.journal_dates(user["id"])
    return jsonify({"entry": saved, "dates": dates,
                    "streak": journal.streak(dates, datetime.date.fromisoformat(date))})
