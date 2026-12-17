"""Planner routes for logged-in students: weekly timetable, study settings, tasks and the
plan made by planner.plan_schedule() (code, never the AI).

- Guests get 401: nothing is ever saved for them.
- The user id ALWAYS comes from the login cookie (accounts.current_user()); every database
  query is limited to it, so another student's task or block answers 404.
- The plan is never stored: it is worked out again from the current tasks, timetable and
  settings on every GET /api/plan, so any change re-plans at once.
- "Type your schedule in words" (POST /api/timetable/parse) only returns a preview; blocks
  are saved only by POST /api/timetable/confirm with "confirmed": true.
- Titles, subjects and notes are never logged and never sent to the AI.
- GET /api/today gives the Today screen everything in ONE response: on a server with one
  worker (PythonAnywhere free plan) several parallel requests would only queue.
"""
import datetime
import logging

from flask import Blueprint, jsonify, request

import accounts
import db
import planner
import quota
import tutor_ai

bp = Blueprint("planner", __name__)
log = logging.getLogger(__name__)

TOO_MANY_TASKS = f"You can keep at most {planner.MAX_TASKS} tasks. Delete some finished ones first."
TOO_MANY_BLOCKS = f"Your timetable can hold at most {planner.MAX_BLOCKS} blocks."
SCHEDULE_FAILED = ("Sorry, the tutor couldn't read that schedule. Try short parts like "
                   "\"school 8 to 2 Monday to Friday\", or add the blocks yourself.")
TOO_FAST = ("You're sending requests very fast. Take a short break and try again "
            "in a few minutes.")


def _error(message, status):
    return accounts._error(message, status)


def _user():
    """(user row, None) or (None, 401 response)."""
    user = accounts.current_user()
    if user is None:
        return None, _error(accounts.LOGIN_REQUIRED, 401)
    return user, None


def _settings(user):
    return db.planner_settings_for(user["id"]) or planner.default_settings(user["audience"])


def _invalid(exc):
    return _error(str(exc), 400)


# ---------------------------------------------------------------- timetable

@bp.get("/api/timetable")
def timetable():
    user, err = _user()
    if err:
        return err
    return jsonify({"blocks": db.blocks_for(user["id"]), "settings": _settings(user),
                    "defaults": planner.default_settings(user["audience"])})


@bp.post("/api/timetable")
def add_block():
    user, err = _user()
    if err:
        return err
    try:
        block = planner.validate_block(accounts._body())
        saved = db.add_blocks(user["id"], [block], planner.MAX_BLOCKS)
    except planner.Invalid as exc:
        return _invalid(exc)
    except db.TooMany:
        return _error(TOO_MANY_BLOCKS, 400)
    return jsonify({"block": saved[0]}), 201


@bp.route("/api/timetable/<int:block_id>", methods=["PUT", "PATCH"])
def edit_block(block_id):
    user, err = _user()
    if err:
        return err
    current = db.block_for(user["id"], block_id)
    if current is None:
        return _error("unknown block", 404)
    data = {**current, **accounts._body()}
    try:
        block = planner.validate_block(data)
    except planner.Invalid as exc:
        return _invalid(exc)
    return jsonify({"block": db.update_block(user["id"], block_id, block)})


@bp.delete("/api/timetable/<int:block_id>")
def remove_block(block_id):
    user, err = _user()
    if err:
        return err
    if not db.delete_block(user["id"], block_id):
        return _error("unknown block", 404)
    return jsonify({"deleted": True})


@bp.route("/api/timetable/settings", methods=["GET", "PUT"])
def settings():
    user, err = _user()
    if err:
        return err
    if request.method == "GET":
        return jsonify({"settings": _settings(user)})
    try:
        clean = planner.validate_settings(accounts._body(), _settings(user))
    except planner.Invalid as exc:
        return _invalid(exc)
    db.save_planner_settings(user["id"], clean)
    return jsonify({"settings": clean})


@bp.post("/api/timetable/parse")
def parse_schedule():
    """AI helper: read a schedule typed in words. Returns a PREVIEW only; nothing is saved."""
    user, err = _user()
    if err:
        return err
    text = accounts._body().get("text")
    if not isinstance(text, str) or not text.strip():
        return _error("Please type your schedule first", 400)
    if len(text) > tutor_ai.SCHEDULE_MAX_CHARS:
        return _error(f"Please keep it under {tutor_ai.SCHEDULE_MAX_CHARS} characters", 400)
    ip = request.remote_addr or "unknown"
    if not quota.extra_limiter.hit(ip):
        res = _error(TOO_FAST, 429)
        res.headers["Retry-After"] = str(quota.extra_limiter.retry_after(ip))
        return res
    try:
        blocks, problems = tutor_ai.parse_schedule(text.strip())
    except tutor_ai.ScheduleInvalid:
        return _error(SCHEDULE_FAILED, 502)
    except tutor_ai.TutorUnavailable as exc:
        return _error(tutor_ai.unavailable_message(exc), tutor_ai.unavailable_status(exc))
    return jsonify({"blocks": blocks, "problems": problems, "saved": False})


@bp.post("/api/timetable/confirm")
def confirm_schedule():
    """Save the blocks the student checked in the preview: all of them, or none."""
    user, err = _user()
    if err:
        return err
    data = accounts._body()
    if data.get("confirmed") is not True:
        return _error("Please check the blocks and confirm them first", 400)
    items = data.get("blocks")
    if not isinstance(items, list) or not items:
        return _error("blocks must be a non-empty list", 400)
    if len(items) > planner.MAX_PARSED_BLOCKS:
        return _error(f"At most {planner.MAX_PARSED_BLOCKS} blocks at a time", 400)
    clean = []
    for number, item in enumerate(items, 1):
        try:
            clean.append(planner.validate_block(item))
        except planner.Invalid as exc:
            return _error(f"Block {number}: {exc}", 400)
    try:
        saved = db.add_blocks(user["id"], clean, planner.MAX_BLOCKS)
    except db.TooMany:
        return _error(TOO_MANY_BLOCKS, 400)
    return jsonify({"blocks": saved}), 201


# ---------------------------------------------------------------- tasks

@bp.get("/api/tasks")
def tasks():
    user, err = _user()
    if err:
        return err
    return jsonify({"tasks": db.tasks_for(user["id"])})


@bp.post("/api/tasks")
def add_task():
    user, err = _user()
    if err:
        return err
    try:
        task = planner.validate_task(accounts._body(), datetime.date.today())
        saved = db.add_task(user["id"], task, planner.MAX_TASKS)
    except planner.Invalid as exc:
        return _invalid(exc)
    except db.TooMany:
        return _error(TOO_MANY_TASKS, 400)
    return jsonify({"task": saved}), 201


@bp.route("/api/tasks/<int:task_id>", methods=["GET", "PUT", "PATCH", "DELETE"])
def task(task_id):
    user, err = _user()
    if err:
        return err
    current = db.task_for(user["id"], task_id)
    if current is None:
        return _error("unknown task", 404)
    if request.method == "GET":
        return jsonify({"task": current})
    if request.method == "DELETE":
        db.delete_task(user["id"], task_id)
        return jsonify({"deleted": True})
    try:
        clean = planner.validate_task(accounts._body(), datetime.date.today(), current)
    except planner.Invalid as exc:
        return _invalid(exc)
    return jsonify({"task": db.update_task(user["id"], task_id, clean)})


# ---------------------------------------------------------------- the plan

@bp.get("/api/plan")
def plan():
    """The plan from now (the browser's local time, ?now=YYYY-MM-DDTHH:MM; else the
    server's clock): sessions, due soon, at risk, overdue and a 7-day week view."""
    user, err = _user()
    if err:
        return err
    try:
        now = _now_arg()
    except planner.Invalid as exc:
        return _invalid(exc)
    blocks = db.blocks_for(user["id"])
    result = planner.plan_schedule(db.tasks_for(user["id"]), blocks, _settings(user), now)
    result["week"] = planner.week_view(result, blocks, now.date())
    return jsonify(result)


def _now_arg():
    """The browser's local time (?now=YYYY-MM-DDTHH:MM), else the server's clock."""
    raw = request.args.get("now")
    return planner.parse_now(raw) if raw else datetime.datetime.now()


@bp.get("/api/today")
def today():
    """Everything the Today screen shows, in one response:
    {now, timetable, settings, defaults, plan: {sessions, tasks}, due_soon, at_risk, overdue,
    week, tasks, problems}. The timetable and the task list come straight from the database;
    if working out the plan fails, only the plan parts are null (named in problems) and the
    rest still arrives, so one broken part never blanks the whole page."""
    user, err = _user()
    if err:
        return err
    try:
        now = _now_arg()
    except planner.Invalid as exc:
        return _invalid(exc)
    blocks = db.blocks_for(user["id"])
    tasks = db.tasks_for(user["id"])
    settings = _settings(user)
    out = {"now": now.replace(second=0, microsecond=0).isoformat(timespec="minutes"),
           "timetable": blocks, "settings": settings,
           "defaults": planner.default_settings(user["audience"]),
           "plan": None, "due_soon": None, "at_risk": None, "overdue": None, "week": None,
           "tasks": tasks, "problems": []}
    try:
        result = planner.plan_schedule(tasks, blocks, settings, now)
        out["week"] = planner.week_view(result, blocks, now.date())
    except Exception as exc:  # noqa: BLE001: report it, still send the other parts
        # only the exception type: task titles and notes are never logged
        log.error("today: the plan could not be made (%s)", type(exc).__name__)
        out["problems"] = ["plan"]
        return jsonify(out)
    out["now"] = result["now"]
    out["plan"] = {"sessions": result["sessions"], "tasks": result["tasks"]}
    for key in ("due_soon", "at_risk", "overdue"):
        out[key] = result[key]
    return jsonify(out)
