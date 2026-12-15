"""Timetable and task planner: input validation and the organiser.

Pure code: no Flask, no database, no AI and no clock ("now" is always an argument), so the
same input always gives the same plan and everything here is unit-tested directly.

Shapes (the same as the JSON API):
- block:    {day: 0-6 (Monday = 0), start: "HH:MM", end: "HH:MM", title, type}
- task:     {id, title, subject, due_date: "YYYY-MM-DD", due_time: "HH:MM" | None,
             estimated_minutes, spent_minutes, priority, status, notes}
- settings: {windows: 7 x ({start, end} | None), max_daily, session_minutes, break_minutes}

plan_schedule() orders the open tasks (earliest deadline, then higher priority, then fewer
minutes left, then id) and places each one's remaining minutes, as sessions of at most
session_minutes with a break after each, into free time: the study window of each day minus
the timetable blocks, from now until the task's deadline, never more than max_daily minutes
of study on one day. Whatever does not fit is "at risk" (with the missing minutes); a task
whose deadline has passed is "overdue".
"""
import datetime
import re

DAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
BLOCK_TYPES = ("school", "tuition", "sports", "other")
PRIORITIES = ("low", "medium", "high")
STATUSES = ("todo", "in_progress", "done")
PRIORITY_RANK = {"high": 0, "medium": 1, "low": 2}

MIN_TASK_MINUTES, MAX_TASK_MINUTES = 5, 600
MAX_SPENT_MINUTES = 10000
MAX_TASK_TITLE, MAX_SUBJECT, MAX_NOTES, MAX_BLOCK_TITLE = 80, 40, 300, 60
MAX_TASKS, MAX_BLOCKS = 300, 100
DUE_RANGE_DAYS = 366          # a deadline at most a year away (or a year ago)
MIN_SESSION = 10              # shorter gaps are not worth a study session
DUE_SOON_DAYS = 3
WEEK_DAYS = 7
MAX_DAILY_RANGE = (15, 600)
SESSION_RANGE = (10, 120)
BREAK_RANGE = (0, 30)

DEFAULTS = {
    "senior": {"window": ("16:00", "21:00"), "max_daily": 180, "session_minutes": 45,
               "break_minutes": 10},
    "junior": {"window": ("16:00", "19:00"), "max_daily": 90, "session_minutes": 25,
               "break_minutes": 10},
}

_TIME_RE = re.compile(r"(\d{1,2}):(\d{2})")
_DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")


class Invalid(ValueError):
    """Bad input: str(exc) is a short message that is safe to show the student."""


# ---------------------------------------------------------------- small parsers

def parse_time(value, field="time") -> int:
    """'HH:MM' (24-hour; 'H:MM' is accepted too) -> minutes after midnight (0-1439)."""
    m = _TIME_RE.fullmatch(value.strip()) if isinstance(value, str) else None
    if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
        raise Invalid(f"{field} must be a time like 16:30 (24-hour clock)")
    return int(m.group(1)) * 60 + int(m.group(2))


def format_time(minutes) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def parse_date(value, field="date") -> datetime.date:
    if not isinstance(value, str) or not _DATE_RE.fullmatch(value.strip()):
        raise Invalid(f"{field} must be a date like 2026-03-31")
    try:
        return datetime.date.fromisoformat(value.strip())
    except ValueError:
        raise Invalid(f"{field} is not a real date") from None


def parse_now(value) -> datetime.datetime:
    """The browser's local time 'YYYY-MM-DDTHH:MM' (seconds allowed) -> datetime."""
    if not isinstance(value, str) or not re.fullmatch(
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?", value.strip()):
        raise Invalid("now must look like 2026-03-31T16:05")
    try:
        return datetime.datetime.fromisoformat(value.strip())
    except ValueError:
        raise Invalid("now is not a real date and time") from None


def _whole(value, field, low, high) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise Invalid(f"{field} must be a whole number from {low} to {high}")
    return value


def _text(value, field, high, required):
    if value is None and not required:
        return ""
    if not isinstance(value, str):
        raise Invalid(f"{field} must be text")
    value = " ".join(value.split())
    if required and not value:
        raise Invalid(f"{field} is required")
    if len(value) > high:
        raise Invalid(f"{field} must be at most {high} characters")
    return value


def _choice(value, field, choices):
    if value not in choices:
        raise Invalid(f"{field} must be one of: {', '.join(choices)}")
    return value


# ---------------------------------------------------------------- validation

def validate_block(data) -> dict:
    """A clean timetable block, or Invalid."""
    if not isinstance(data, dict):
        raise Invalid("each block must be an object")
    day = data.get("day")
    if isinstance(day, bool) or not isinstance(day, int) or not 0 <= day <= 6:
        raise Invalid("day must be a whole number from 0 (Monday) to 6 (Sunday)")
    start = parse_time(data.get("start"), "start")
    end = parse_time(data.get("end"), "end")
    if end <= start:
        raise Invalid("end must be after start")
    return {"day": day, "start": format_time(start), "end": format_time(end),
            "title": _text(data.get("title"), "title", MAX_BLOCK_TITLE, True),
            "type": _choice(data.get("type", "other"), "type", BLOCK_TYPES)}


def validate_task(data, today, current=None) -> dict:
    """A clean task. With current (an existing task), data is a partial update merged into
    it; spent_minutes is never taken from the student (only finished focus time adds to it)."""
    if not isinstance(data, dict):
        raise Invalid("the task must be an object")
    merged = dict(current or {"subject": "", "due_time": None, "estimated_minutes": 30,
                              "priority": "medium", "status": "todo", "notes": ""})
    merged.update({k: v for k, v in data.items() if k in (
        "title", "subject", "due_date", "due_time", "estimated_minutes", "priority",
        "status", "notes")})
    due = parse_date(merged.get("due_date"), "due_date")
    if abs((due - today).days) > DUE_RANGE_DAYS:
        raise Invalid("due_date must be within a year of today")
    due_time = merged.get("due_time")
    if due_time in (None, ""):
        due_time = None
    else:
        due_time = format_time(parse_time(due_time, "due_time"))
    return {
        "title": _text(merged.get("title"), "title", MAX_TASK_TITLE, True),
        "subject": _text(merged.get("subject"), "subject", MAX_SUBJECT, False),
        "due_date": due.isoformat(),
        "due_time": due_time,
        "estimated_minutes": _whole(merged.get("estimated_minutes"), "estimated_minutes",
                                    MIN_TASK_MINUTES, MAX_TASK_MINUTES),
        "priority": _choice(merged.get("priority"), "priority", PRIORITIES),
        "status": _choice(merged.get("status"), "status", STATUSES),
        "notes": _text(merged.get("notes"), "notes", MAX_NOTES, False),
    }


def default_settings(audience) -> dict:
    d = DEFAULTS.get(audience, DEFAULTS["senior"])
    start, end = d["window"]
    return {"windows": [{"start": start, "end": end} for _ in DAYS],
            "max_daily": d["max_daily"], "session_minutes": d["session_minutes"],
            "break_minutes": d["break_minutes"]}


def validate_settings(data, current) -> dict:
    """Clean planner settings: data is merged into current (a full settings dict)."""
    if not isinstance(data, dict):
        raise Invalid("settings must be an object")
    merged = dict(current)
    merged.update({k: v for k, v in data.items() if k in current})
    windows = merged.get("windows")
    if not isinstance(windows, list) or len(windows) != len(DAYS):
        raise Invalid("windows must list the 7 days, Monday first")
    clean = []
    for name, window in zip(DAYS, windows):
        if window is None:  # no study that day
            clean.append(None)
            continue
        if not isinstance(window, dict):
            raise Invalid(f"{name}: the study window must have a start and an end")
        start = parse_time(window.get("start"), f"{name} start")
        end = parse_time(window.get("end"), f"{name} end")
        if end <= start:
            raise Invalid(f"{name}: the study window must end after it starts")
        clean.append({"start": format_time(start), "end": format_time(end)})
    return {"windows": clean,
            "max_daily": _whole(merged.get("max_daily"), "max_daily", *MAX_DAILY_RANGE),
            "session_minutes": _whole(merged.get("session_minutes"), "session_minutes",
                                      *SESSION_RANGE),
            "break_minutes": _whole(merged.get("break_minutes"), "break_minutes",
                                    *BREAK_RANGE)}


# ---------------------------------------------------------------- the organiser

def deadline_of(task) -> datetime.datetime:
    """The due time, or the end of the due day (midnight after it) when there is none."""
    day = datetime.date.fromisoformat(task["due_date"])
    if task.get("due_time"):
        return datetime.datetime.combine(day, datetime.time()) + datetime.timedelta(
            minutes=parse_time(task["due_time"]))
    return datetime.datetime.combine(day + datetime.timedelta(days=1), datetime.time())


def remaining_minutes(task) -> int:
    return max(0, int(task.get("estimated_minutes") or 0) - int(task.get("spent_minutes") or 0))


def order_key(task):
    """Earliest deadline, then higher priority, then fewer minutes left, then id/title."""
    tid = task.get("id")
    return (deadline_of(task), PRIORITY_RANK.get(task.get("priority"), 1),
            remaining_minutes(task), tid is None, tid if isinstance(tid, int) else 0,
            str(task.get("title", "")))


def _subtract(intervals, start, end):
    out = []
    for s, e in intervals:
        if end <= s or start >= e:
            out.append([s, e])
            continue
        if s < start:
            out.append([s, start])
        if end < e:
            out.append([end, e])
    return out


def free_time(day, weekday_blocks, settings, from_minute=0):
    """[[start, end], ...] minutes of one day that are free for study: the study window
    minus every block on that weekday, from from_minute on."""
    window = settings["windows"][day.weekday()]
    if window is None:
        return []
    intervals = [[max(parse_time(window["start"]), from_minute), parse_time(window["end"])]]
    for block in weekday_blocks.get(day.weekday(), ()):
        intervals = _subtract(intervals, parse_time(block["start"]), parse_time(block["end"]))
    return [iv for iv in intervals if iv[1] > iv[0]]


def _entry(task, status, remaining, planned):
    deadline = deadline_of(task)
    return {"id": task.get("id"), "title": task.get("title", ""),
            "subject": task.get("subject", ""), "priority": task.get("priority", "medium"),
            "due_date": task["due_date"], "due_time": task.get("due_time"),
            "deadline": deadline.isoformat(timespec="minutes"), "status": status,
            "remaining": remaining, "planned": planned, "missing": remaining - planned}


def plan_schedule(tasks, timetable, settings, now) -> dict:
    """The study plan. Pure and deterministic: the same arguments always give the same plan,
    whatever order the tasks and blocks come in.

    Returns {now, sessions: [{task_id, title, subject, date, start, end, minutes}] sorted by
    time, tasks: [plan entry, in planning order], due_soon, at_risk, overdue}; a plan entry
    is {id, title, subject, priority, due_date, due_time, deadline, status ("on_track",
    "at_risk", "overdue" or "done"), remaining, planned, missing}."""
    now = now.replace(second=0, microsecond=0) + (
        datetime.timedelta(minutes=1) if now.second or now.microsecond else datetime.timedelta())
    today = now.date()
    start_minute = now.hour * 60 + now.minute
    start_minute = -(-start_minute // 5) * 5  # next whole 5 minutes: 16:02 -> 16:05
    session_len, gap = settings["session_minutes"], settings["break_minutes"]
    max_daily = settings["max_daily"]

    weekday_blocks = {}
    for block in sorted(timetable, key=lambda b: (b["day"], b["start"], b["end"])):
        weekday_blocks.setdefault(block["day"], []).append(block)

    free, used = {}, {}

    def day_free(day):
        if day not in free:
            free[day] = free_time(day, weekday_blocks, settings,
                                  start_minute if day == today else 0)
            used[day] = 0
        return free[day]

    entries, sessions = [], []
    for task in sorted(tasks, key=order_key):
        remaining = remaining_minutes(task)
        deadline = deadline_of(task)
        if task.get("status") == "done":
            entries.append(_entry(task, "done", remaining, 0))
            continue
        if remaining and deadline <= now:
            entries.append(_entry(task, "overdue", remaining, 0))
            continue
        need, day = remaining, today
        while need > 0 and day <= deadline.date():
            cutoff = (deadline - datetime.datetime.combine(day, datetime.time())
                      ).total_seconds() // 60
            for interval in day_free(day):
                while need > 0:
                    start, end = interval
                    space = min(end, cutoff) - start
                    piece = int(min(session_len, need, space, max_daily - used[day]))
                    if piece < min(MIN_SESSION, need):
                        break
                    sessions.append({"task_id": task.get("id"), "title": task.get("title", ""),
                                     "subject": task.get("subject", ""),
                                     "date": day.isoformat(), "start": format_time(start),
                                     "end": format_time(start + piece), "minutes": piece})
                    need -= piece
                    used[day] += piece
                    interval[0] = min(end, start + piece + gap)  # a break after each session
            free[day] = [iv for iv in free[day] if iv[1] > iv[0]]
            day += datetime.timedelta(days=1)
        entries.append(_entry(task, "at_risk" if need else "on_track", remaining,
                              remaining - need))

    sessions.sort(key=lambda s: (s["date"], s["start"]))
    soon = now + datetime.timedelta(days=DUE_SOON_DAYS)
    return {
        "now": now.isoformat(timespec="minutes"),
        "sessions": sessions,
        "tasks": entries,
        "due_soon": [e for e in entries if e["status"] in ("on_track", "at_risk")
                     and datetime.datetime.fromisoformat(e["deadline"]) <= soon],
        "at_risk": [e for e in entries if e["status"] == "at_risk"],
        "overdue": [e for e in entries if e["status"] == "overdue"],
    }


def week_view(plan, timetable, today, days=WEEK_DAYS) -> list:
    """[{date, day (0-6), name, blocks, sessions}] for today and the next days."""
    out = []
    for offset in range(days):
        day = today + datetime.timedelta(days=offset)
        out.append({
            "date": day.isoformat(), "day": day.weekday(), "name": DAYS[day.weekday()],
            "blocks": sorted((b for b in timetable if b["day"] == day.weekday()),
                             key=lambda b: (b["start"], b["end"], b.get("id") or 0)),
            "sessions": [s for s in plan["sessions"] if s["date"] == day.isoformat()],
        })
    return out


# ---------------------------------------------------------------- schedule typed in words

_DAY_PREFIX = {name[:3].lower(): i for i, name in enumerate(DAYS)}
MAX_PARSED_BLOCKS = 40


def _day_index(value):
    if isinstance(value, str):
        key = value.strip().lower()[:3]
        if key in _DAY_PREFIX and DAYS[_DAY_PREFIX[key]].lower().startswith(value.strip().lower()):
            return _DAY_PREFIX[key]
    return None


def blocks_from_model(data):
    """(blocks, problems) from the model's JSON {"blocks": [{title, type, days, start, end}]}.

    Every value is checked here, in code: days must be day names, times real times, the
    end after the start (an end that is earlier, like "8 to 2", is read as the afternoon:
    02:00 -> 14:00), the title 1-60 characters; an unknown type becomes "other". Each day
    becomes its own block. Bad items are left out and described in problems. Nothing is
    saved: the student checks and confirms the preview first."""
    items = data.get("blocks") if isinstance(data, dict) else None
    if not isinstance(items, list):
        raise Invalid("the model's answer had no list of blocks")
    blocks, problems, seen = [], [], set()
    for number, item in enumerate(items, 1):
        label = f"Item {number}"
        if not isinstance(item, dict):
            problems.append(f"{label}: not a timetable entry")
            continue
        title = item.get("title")
        if isinstance(title, str) and title.strip():
            label = " ".join(title.split())[:MAX_BLOCK_TITLE]
        days = item.get("days")
        if isinstance(days, str):
            days = [days]
        indexes = [_day_index(d) for d in days] if isinstance(days, list) else []
        if not indexes or None in indexes:
            problems.append(f"{label}: the days were not clear")
            continue
        try:
            start = parse_time(item.get("start"), "start")
            end = parse_time(item.get("end"), "end")
        except Invalid:
            problems.append(f"{label}: the times were not clear")
            continue
        if end <= start and end < 12 * 60 and end + 12 * 60 > start:
            end += 12 * 60  # "8 to 2" means 08:00 to 14:00
        kind = item.get("type")
        kind = kind.strip().lower() if isinstance(kind, str) else ""
        for day in sorted(set(indexes)):
            try:
                block = validate_block({"day": day, "start": format_time(start),
                                        "end": format_time(min(end, 23 * 60 + 59)),
                                        "title": title,
                                        "type": kind if kind in BLOCK_TYPES else "other"})
            except Invalid as exc:
                problems.append(f"{label} on {DAYS[day]}: {exc}")
                continue
            key = tuple(sorted(block.items()))
            if key not in seen:
                seen.add(key)
                blocks.append(block)
    if len(blocks) > MAX_PARSED_BLOCKS:
        problems.append(f"Only the first {MAX_PARSED_BLOCKS} blocks are shown")
        blocks = blocks[:MAX_PARSED_BLOCKS]
    blocks.sort(key=lambda b: (b["day"], b["start"], b["end"], b["title"]))
    return blocks, problems
