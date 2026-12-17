"""Exam routes for logged-in students: their exam dates, the countdown and "Plan revision".

- Guests get 401: nothing is ever saved for them.
- The user id ALWAYS comes from the login cookie; every query is limited to it, so another
  student's exam answers 404.
- "Today" is the date in APP_TIMEZONE (config.local_today()), never the server's own date.
- Typing, saying or pasting exams (POST /api/exams/parse) only returns a PREVIEW; exams are
  saved only by POST /api/exams/confirm with "confirmed": true (all of them, or none). The
  text goes to the AI once to be read; it is never stored or logged, and saved exams are
  never sent to the AI.
- "Plan revision" (POST /api/exams/<id>/revision) adds planner tasks due the day before the
  exam; the plan itself is made by planner.plan_schedule() (code, never the AI).
"""
from flask import Blueprint, jsonify, request

import accounts
import config
import db
import exams
import planner
import planner_api
import tutor_ai

bp = Blueprint("exams", __name__)

TOO_MANY_EXAMS = f"You can keep at most {exams.MAX_EXAMS} exams. Delete some old ones first."
EXAMS_FAILED = ("Sorry, the tutor couldn't read those exams. Try one exam per line, like "
                "\"Chemistry Paper 2, Tue 12 May 2027, AM\", or add them with the form.")


def _error(message, status):
    return accounts._error(message, status)


def _today():
    return config.local_today()


def _days_off(user):
    return planner.days_off(planner_api._settings(user))


def overview_for(user, today=None):
    """The exam overview (exams.overview) for this student: also used by GET /api/today."""
    return exams.overview(db.exams_for(user["id"]), today or _today(), _days_off(user))


@bp.get("/api/exams")
def list_exams():
    user, err = planner_api._user()
    if err:
        return err
    return jsonify(overview_for(user))


@bp.post("/api/exams")
def add_exam():
    user, err = planner_api._user()
    if err:
        return err
    try:
        exam = exams.validate_exam(accounts._body(), _today())
        saved = db.add_exams(user["id"], [exam], exams.MAX_EXAMS)
    except planner.Invalid as exc:
        return _error(str(exc), 400)
    except db.TooMany:
        return _error(TOO_MANY_EXAMS, 400)
    return jsonify({"exam": saved[0]}), 201


@bp.route("/api/exams/<int:exam_id>", methods=["GET", "PUT", "PATCH", "DELETE"])
def exam(exam_id):
    user, err = planner_api._user()
    if err:
        return err
    current = db.exam_for(user["id"], exam_id)
    if current is None:
        return _error("unknown exam", 404)
    if request.method == "GET":
        return jsonify({"exam": current})
    if request.method == "DELETE":
        db.delete_exam(user["id"], exam_id)
        return jsonify({"deleted": True})
    try:
        clean = exams.validate_exam(accounts._body(), _today(), current)
    except planner.Invalid as exc:
        return _error(str(exc), 400)
    return jsonify({"exam": db.update_exam(user["id"], exam_id, clean)})


@bp.post("/api/exams/parse")
def parse_exams():
    """AI helper: read exams typed, said or pasted (a whole timetable). Returns a PREVIEW
    only; nothing is saved."""
    user, err = planner_api._user()
    if err:
        return err
    data = accounts._body()
    text = data.get("text")
    if not isinstance(text, str) or not text.strip():
        return _error("Please type or paste your exams first", 400)
    if len(text) > tutor_ai.EXAM_MAX_CHARS:
        return _error(f"Please keep it under {tutor_ai.EXAM_MAX_CHARS} characters", 400)
    language = data.get("language", tutor_ai.ENGLISH)
    if language not in tutor_ai.LANGUAGES:
        return _error("unknown language", 400)
    limited = planner_api._too_fast()
    if limited:
        return limited
    today = _today()
    try:
        found, problems = tutor_ai.parse_exams(text.strip(), today, language)
    except tutor_ai.ExamInvalid:
        return _error(EXAMS_FAILED, 502)
    except tutor_ai.TutorUnavailable as exc:
        return _error(tutor_ai.unavailable_message(exc), tutor_ai.unavailable_status(exc))
    return jsonify({"today": today.isoformat(), "exams": found, "problems": problems,
                    "saved": False})


@bp.post("/api/exams/confirm")
def confirm_exams():
    """Save the exams the student checked in the preview: all of them, or none."""
    user, err = planner_api._user()
    if err:
        return err
    data = accounts._body()
    if data.get("confirmed") is not True:
        return _error("Please check the exams and confirm them first", 400)
    items = data.get("exams")
    if not isinstance(items, list) or not items:
        return _error("exams must be a non-empty list", 400)
    if len(items) > exams.MAX_PARSED_EXAMS:
        return _error(f"At most {exams.MAX_PARSED_EXAMS} exams at a time", 400)
    today = _today()
    clean = []
    for number, item in enumerate(items, 1):
        try:
            clean.append(exams.validate_exam(item, today))
        except planner.Invalid as exc:
            return _error(f"Exam {number}: {exc}", 400)
    try:
        saved = db.add_exams(user["id"], clean, exams.MAX_EXAMS)
    except db.TooMany:
        return _error(TOO_MANY_EXAMS, 400)
    return jsonify({"exams": saved}), 201


@bp.post("/api/exams/<int:exam_id>/revision")
def plan_revision(exam_id):
    """{hours, difficulty} -> revision task(s) due the day before the exam."""
    user, err = planner_api._user()
    if err:
        return err
    current = db.exam_for(user["id"], exam_id)
    if current is None:
        return _error("unknown exam", 404)
    data = accounts._body()
    try:
        tasks = exams.revision_tasks(current, data.get("hours"),
                                     data.get("difficulty", "medium"), _today())
        saved = db.add_tasks(user["id"], tasks, planner.MAX_TASKS)
    except planner.Invalid as exc:
        return _error(str(exc), 400)
    except db.TooMany:
        return _error(planner_api.TOO_MANY_TASKS, 400)
    return jsonify({"tasks": saved}), 201
