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
- "My study style" (GET/PUT /api/planner/preferences): productive hours, session length,
  breaks, the daily max, days off and "hard subjects first", saved per student.
- "Tell me what you need to do" and the guided questions (POST /api/planner/parse) return a
  PREVIEW of tasks and one-off events only: the dates are worked out by code from the
  server's date. Nothing is saved until POST /api/planner/confirm with "confirmed": true
  (all of it, or none). The text is sent to the AI once to be read; it is never stored or
  logged, and saved titles are never sent to the AI.
"""
import datetime
import logging

from flask import Blueprint, jsonify, request

import accounts
import config
import db
import exams
import planner
import quota
import tutor_ai

bp = Blueprint("planner", __name__)
log = logging.getLogger(__name__)

TOO_MANY_TASKS = f"You can keep at most {planner.MAX_TASKS} tasks. Delete some finished ones first."
TOO_MANY_BLOCKS = f"Your timetable can hold at most {planner.MAX_BLOCKS} blocks."
SCHEDULE_FAILED = ("Sorry, the tutor couldn't read that schedule. Try short parts like "
                   "\"school 8 to 2 Monday to Friday\", or add the blocks yourself.")
TOO_MANY_EVENTS = f"You can keep at most {planner.MAX_EVENTS} events."
PLAN_FAILED = ("Sorry, the tutor couldn't read that. Try short parts like \"maths worksheet "
               "due tomorrow\", or add the tasks yourself.")
EVENT_KEEP_DAYS = 7  # past one-off events are tidied away after a week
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


def _prefs(user):
    """The saved "My study style" (with today's answers), or the defaults."""
    saved = db.preferences_for(user["id"])
    return saved or dict(planner.default_preferences(), today=None)


def _server_today():
    """Today in APP_TIMEZONE (never the server's own date, which is often UTC): relative
    dates ("tomorrow", "next Friday") are worked out from it."""
    return config.local_today()


def _events(user, today):
    return db.events_for(user["id"], today.isoformat())


def _too_fast():
    ip = request.remote_addr or "unknown"
    if quota.extra_limiter.hit(ip):
        return None
    res = _error(TOO_FAST, 429)
    res.headers["Retry-After"] = str(quota.extra_limiter.retry_after(ip))
    return res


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
        task = planner.validate_task(accounts._body(), _server_today())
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
        clean = planner.validate_task(accounts._body(), _server_today(), current)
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
    events = _events(user, now.date())
    result = planner.plan_schedule(db.tasks_for(user["id"]), blocks, _settings(user), now,
                                   _prefs(user), events)
    result["week"] = planner.week_view(result, blocks, now.date(), events=events)
    return jsonify(result)


def _now_arg():
    """The browser's local time (?now=YYYY-MM-DDTHH:MM), else the time in APP_TIMEZONE."""
    raw = request.args.get("now")
    return planner.parse_now(raw) if raw else config.local_now()


@bp.get("/api/today")
def today():
    """Everything the Today screen shows, in one response:
    {now, timetable, settings, defaults, plan: {sessions, tasks}, due_soon, at_risk, overdue,
    week, tasks, exams, problems} (exams = exams.overview(): the countdown and the exam
    timetable, counted in APP_TIMEZONE). The timetable and the task list come straight from the database;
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
    events = _events(user, now.date())
    out = {"now": now.replace(second=0, microsecond=0).isoformat(timespec="minutes"),
           "timetable": blocks, "settings": settings,
           "defaults": planner.default_settings(user["audience"]),
           "plan": None, "due_soon": None, "at_risk": None, "overdue": None, "week": None,
           "tasks": tasks, "exams": None, "problems": []}
    try:
        out["exams"] = exams.overview(db.exams_for(user["id"]), config.local_today(),
                                      planner.days_off(settings))
    except Exception as exc:  # noqa: BLE001: the rest of the page still arrives
        log.error("today: the exams could not be shown (%s)", type(exc).__name__)
        out["problems"].append("exams")
    try:
        result = planner.plan_schedule(tasks, blocks, settings, now, _prefs(user), events)
        out["week"] = planner.week_view(result, blocks, now.date(), events=events)
    except Exception as exc:  # noqa: BLE001: report it, still send the other parts
        # only the exception type: task titles and notes are never logged
        log.error("today: the plan could not be made (%s)", type(exc).__name__)
        out["problems"].append("plan")
        return jsonify(out)
    out["now"] = result["now"]
    out["plan"] = {"sessions": result["sessions"], "tasks": result["tasks"]}
    for key in ("due_soon", "at_risk", "overdue"):
        out[key] = result[key]
    return jsonify(out)


# ---------------------------------------------------------------- "My study style"

def _preferences_out(user):
    prefs, settings = _prefs(user), _settings(user)
    return {"preferences": {"slots": prefs["slots"], "hard_first": prefs["hard_first"],
                            "setup_done": prefs["setup_done"],
                            "session_minutes": settings["session_minutes"],
                            "break_minutes": settings["break_minutes"],
                            "max_daily": settings["max_daily"],
                            "days_off": planner.days_off(settings)},
            "today": prefs.get("today"),
            "presets": planner.PRESETS, "preset_names": planner.PRESET_NAMES,
            "session_choices": list(planner.SESSION_CHOICES)}


@bp.route("/api/planner/preferences", methods=["GET", "PUT"])
def preferences():
    """GET: the student's study style; PUT: change any part of it (validated, then saved in
    one transaction with the planner settings it shares: session, break, max, days off)."""
    user, err = _user()
    if err:
        return err
    if request.method == "PUT":
        try:
            prefs, settings = planner.validate_preferences(
                accounts._body(), _prefs(user), _settings(user), user["audience"])
        except planner.Invalid as exc:
            return _invalid(exc)
        db.save_preferences(user["id"], prefs, settings)
    return jsonify(_preferences_out(user))


# ---------------------------------------------------------------- tasks said in words

@bp.post("/api/planner/parse")
def parse_plan():
    """AI helper: read what the student needs to do (typed, spoken or answered in the guided
    questions). Returns a PREVIEW of tasks and events only; nothing is saved."""
    user, err = _user()
    if err:
        return err
    data = accounts._body()
    text = data.get("text")
    if not isinstance(text, str) or not text.strip():
        return _error("Please tell me what you need to do first", 400)
    if len(text) > tutor_ai.PLAN_MAX_CHARS:
        return _error(f"Please keep it under {tutor_ai.PLAN_MAX_CHARS} characters", 400)
    language = data.get("language", tutor_ai.ENGLISH)
    if language not in tutor_ai.LANGUAGES:
        return _error("unknown language", 400)
    context = data.get("context", "free")
    if context not in planner.CONTEXTS:
        return _error("context must be day, week or free", 400)
    focus = data.get("focus_subject") or ""
    if not isinstance(focus, str) or len(focus) > planner.MAX_SUBJECT:
        return _error(f"focus_subject must be text of at most {planner.MAX_SUBJECT} characters",
                      400)
    limited = _too_fast()
    if limited:
        return limited
    today = _server_today()
    try:
        tasks, events, problems = tutor_ai.parse_plan(text.strip(), today, language, context,
                                                      focus)
    except tutor_ai.PlanInvalid:
        return _error(PLAN_FAILED, 502)
    except tutor_ai.TutorUnavailable as exc:
        return _error(tutor_ai.unavailable_message(exc), tutor_ai.unavailable_status(exc))
    return jsonify({"today": today.isoformat(), "tasks": tasks, "events": events,
                    "problems": problems, "saved": False})


@bp.post("/api/planner/confirm")
def confirm_plan():
    """Save what the student checked in the preview: every task and event (and today's
    answers from "Plan my day"), or nothing at all."""
    user, err = _user()
    if err:
        return err
    data = accounts._body()
    if data.get("confirmed") is not True:
        return _error("Please check the list and confirm it first", 400)
    items, raw_events, raw_day = data.get("tasks", []), data.get("events", []), data.get("day")
    if not isinstance(items, list) or not isinstance(raw_events, list):
        return _error("tasks and events must be lists", 400)
    if not items and not raw_events and raw_day is None:
        return _error("There is nothing to add", 400)
    if len(items) > planner.MAX_PARSED_TASKS or len(raw_events) > planner.MAX_PARSED_EVENTS:
        return _error(f"At most {planner.MAX_PARSED_TASKS} tasks and "
                      f"{planner.MAX_PARSED_EVENTS} events at a time", 400)
    today = _server_today()
    tasks, events = [], []
    for number, item in enumerate(items, 1):
        try:
            if isinstance(item, dict):
                item = dict(item, status="todo")
            tasks.append(planner.validate_task(item, today))
        except planner.Invalid as exc:
            return _error(f"Task {number}: {exc}", 400)
    for number, item in enumerate(raw_events, 1):
        try:
            events.append(planner.validate_event(item, today))
        except planner.Invalid as exc:
            return _error(f"Event {number}: {exc}", 400)
    day = None
    if raw_day is not None:
        try:
            day = planner.validate_day(raw_day)
        except planner.Invalid as exc:
            return _invalid(exc)
    try:
        saved_tasks, saved_events = db.add_planned(
            user["id"], tasks, events, day, today.isoformat(), planner.MAX_TASKS,
            planner.MAX_EVENTS, (today - datetime.timedelta(days=EVENT_KEEP_DAYS)).isoformat())
    except db.TooMany:
        return _error(f"{TOO_MANY_TASKS} {TOO_MANY_EVENTS}", 400)
    return jsonify({"tasks": saved_tasks, "events": saved_events,
                    "today": _prefs(user).get("today")}), 201


@bp.delete("/api/planner/events/<int:event_id>")
def remove_event(event_id):
    user, err = _user()
    if err:
        return err
    if not db.delete_event(user["id"], event_id):
        return _error("unknown event", 404)
    return jsonify({"deleted": True})
