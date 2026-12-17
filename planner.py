"""Timetable and task planner: input validation and the organiser.

Pure code: no Flask, no database, no AI and no clock ("now" is always an argument), so the
same input always gives the same plan and everything here is unit-tested directly.

Shapes (the same as the JSON API):
- block:    {day: 0-6 (Monday = 0), start: "HH:MM", end: "HH:MM", title, type}
- task:     {id, title, subject, due_date: "YYYY-MM-DD", due_time: "HH:MM" | None,
             estimated_minutes, spent_minutes, priority, difficulty, status, notes}
- settings: {windows: 7 x ({start, end} | None), max_daily, session_minutes, break_minutes}
- prefs:    {slots: 7 x [{start, end}] (productive hours, Monday first), hard_first: bool,
             today: {date, energy: energised|normal|tired|None, minutes: 0-600|None} | None}
- event:    {id, date: "YYYY-MM-DD", start, end, title, type} (a one-off class or event)

plan_schedule() orders the open tasks (earliest deadline, then higher priority, then harder
first when hard_first is on, then fewer minutes left, then id) and places each one's
remaining minutes, as sessions of at most session_minutes with a break after each, into free
time: the study window of each day plus the productive hours, minus the timetable blocks and
one-off events, from now until the task's deadline, never more than max_daily minutes of
study on one day. Hard and high-priority tasks take productive hours first; the other tasks
take the other free time first. Every session says why it is there ("reason"). Whatever does
not fit is "at risk" (with the missing minutes); a task whose deadline has passed is
"overdue". A day with no study window is a day off (productive hours included).

resolve_date() turns the words a student uses ("tomorrow", "next Friday", "kal") into a date,
in code, from a given "today": the AI only copies the student's date words.
"""
import datetime
import re

DAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
BLOCK_TYPES = ("school", "tuition", "sports", "other")
PRIORITIES = ("low", "medium", "high")
STATUSES = ("todo", "in_progress", "done")
PRIORITY_RANK = {"high": 0, "medium": 1, "low": 2}
DIFFICULTIES = ("hard", "medium", "light")
DIFFICULTY_RANK = {"hard": 0, "medium": 1, "light": 2}
ENERGIES = ("energised", "normal", "tired")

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
SESSION_CHOICES = (25, 45, 60)   # "My study style": preferred session length
MAX_SLOTS_PER_DAY = 6
DAY_MINUTES_RANGE = (0, 600)     # "How much time do you have for study today?"
TIRED_SESSION_MAX = 25           # tired: sessions of at most this many minutes today
MAX_EVENTS = 200
EVENT_RANGE_DAYS = 366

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
                              "priority": "medium", "difficulty": "medium", "status": "todo",
                              "notes": ""})
    merged.update({k: v for k, v in data.items() if k in (
        "title", "subject", "due_date", "due_time", "estimated_minutes", "priority",
        "difficulty", "status", "notes")})
    if merged.get("difficulty") is None:  # older tasks (and clients) have none: medium
        merged["difficulty"] = "medium"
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
        "difficulty": _choice(merged.get("difficulty"), "difficulty", DIFFICULTIES),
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


# ---------------------------------------------------------------- "My study style"

# Productive-hour presets (whole hours, so the weekly grid in Settings shows them exactly).
_WEEKDAYS, _WEEKEND = range(5), range(5, 7)


def _preset(weekday, weekend):
    return [[{"start": weekday[0], "end": weekday[1]}] if d in _WEEKDAYS
            else [{"start": weekend[0], "end": weekend[1]}] for d in range(7)]


PRESETS = {
    "early_bird": _preset(("06:00", "08:00"), ("08:00", "11:00")),
    "afternoon": _preset(("15:00", "17:00"), ("13:00", "16:00")),
    "evening": _preset(("17:00", "19:00"), ("10:00", "12:00")),
    "night_owl": _preset(("20:00", "22:00"), ("20:00", "22:00")),
}
PRESET_NAMES = {"early_bird": "Early bird", "afternoon": "Afternoon", "evening": "Evening",
                "night_owl": "Night owl"}


def default_preferences() -> dict:
    """No productive hours yet (the plan then fills free time in order), hard tasks first."""
    return {"slots": [[] for _ in DAYS], "hard_first": True, "setup_done": False}


def validate_slots(value) -> list:
    """7 lists (Monday first) of {start, end} productive-hour ranges: real times, end after
    start, at most MAX_SLOTS_PER_DAY a day, never overlapping. Sorted by start."""
    if not isinstance(value, list) or len(value) != len(DAYS):
        raise Invalid("productive hours must list the 7 days, Monday first")
    out = []
    for name, ranges in zip(DAYS, value):
        if ranges is None:
            ranges = []
        if not isinstance(ranges, list):
            raise Invalid(f"{name}: productive hours must be a list of times")
        if len(ranges) > MAX_SLOTS_PER_DAY:
            raise Invalid(f"{name}: at most {MAX_SLOTS_PER_DAY} focus times a day")
        clean = []
        for r in ranges:
            if not isinstance(r, dict):
                raise Invalid(f"{name}: each focus time needs a start and an end")
            start = parse_time(r.get("start"), f"{name} start")
            end = parse_time(r.get("end"), f"{name} end")
            if end <= start:
                raise Invalid(f"{name}: a focus time must end after it starts")
            clean.append((start, end))
        clean.sort()
        for (_, end), (start, _) in zip(clean, clean[1:]):
            if start < end:
                raise Invalid(f"{name}: two focus times overlap")
        out.append([{"start": format_time(s), "end": format_time(e)} for s, e in clean])
    return out


def validate_day(data) -> dict:
    """Today's answers from "Plan my day": {energy, minutes} (each may be None)."""
    if not isinstance(data, dict):
        raise Invalid("day must be an object")
    energy = data.get("energy")
    if energy is not None:
        _choice(energy, "energy", ENERGIES)
    minutes = data.get("minutes")
    if minutes is not None:
        _whole(minutes, "minutes", *DAY_MINUTES_RANGE)
    return {"energy": energy, "minutes": minutes}


def validate_preferences(data, current_prefs, current_settings, audience) -> tuple:
    """(prefs, settings): "My study style" merged into the saved preferences and planner
    settings. data may hold slots, hard_first, setup_done, session_minutes (25, 45 or 60),
    break_minutes, max_daily and days_off (a list of day numbers, Monday = 0). A day off has
    no study window; a day that stops being a day off gets the audience's default window."""
    if not isinstance(data, dict):
        raise Invalid("preferences must be an object")
    prefs = dict(current_prefs)
    if "slots" in data:
        prefs["slots"] = validate_slots(data["slots"])
    for key in ("hard_first", "setup_done"):
        if key in data:
            if not isinstance(data[key], bool):
                raise Invalid(f"{key} must be true or false")
            prefs[key] = data[key]
    settings = dict(current_settings)
    if "session_minutes" in data:
        if data["session_minutes"] not in SESSION_CHOICES or isinstance(
                data["session_minutes"], bool):
            raise Invalid("session length must be 25, 45 or 60 minutes")
        settings["session_minutes"] = data["session_minutes"]
    for key in ("break_minutes", "max_daily"):
        if key in data:
            settings[key] = data[key]
    if "days_off" in data:
        off = data["days_off"]
        if not isinstance(off, list) or any(
                isinstance(d, bool) or not isinstance(d, int) or not 0 <= d <= 6 for d in off):
            raise Invalid("days off must be a list of day numbers from 0 (Monday) to 6")
        if len(set(off)) == len(DAYS):
            raise Invalid("keep at least one day for study")
        default = default_settings(audience)["windows"]
        settings["windows"] = [None if i in off else (settings["windows"][i] or default[i])
                               for i in range(len(DAYS))]
    settings = validate_settings(settings, current_settings)
    return {"slots": prefs["slots"], "hard_first": prefs["hard_first"],
            "setup_done": prefs["setup_done"]}, settings


def days_off(settings) -> list:
    return [i for i, w in enumerate(settings["windows"]) if w is None]


def validate_event(data, today) -> dict:
    """A one-off class or event on a date: {date, start, end, title, type}."""
    if not isinstance(data, dict):
        raise Invalid("each event must be an object")
    day = parse_date(data.get("date"), "date")
    if not -1 <= (day - today).days <= EVENT_RANGE_DAYS:
        raise Invalid("the event's date must be from yesterday to a year from now")
    start = parse_time(data.get("start"), "start")
    end = parse_time(data.get("end"), "end")
    if end <= start:
        raise Invalid("end must be after start")
    return {"date": day.isoformat(), "start": format_time(start), "end": format_time(end),
            "title": _text(data.get("title"), "title", MAX_BLOCK_TITLE, True),
            "type": _choice(data.get("type", "other"), "type", BLOCK_TYPES)}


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


def difficulty_of(task) -> str:
    d = task.get("difficulty")
    return d if d in DIFFICULTIES else "medium"


def order_key(task, hard_first=True):
    """Earliest deadline, then higher priority, then harder (when hard_first), then fewer
    minutes left, then id/title."""
    tid = task.get("id")
    return (deadline_of(task), PRIORITY_RANK.get(task.get("priority"), 1),
            DIFFICULTY_RANK[difficulty_of(task)] if hard_first else 0,
            remaining_minutes(task), tid is None, tid if isinstance(tid, int) else 0,
            str(task.get("title", "")))


def needs_focus(task, hard_first=True) -> bool:
    """Hard and high-priority work goes into productive hours first."""
    return task.get("priority") == "high" or (hard_first and difficulty_of(task) == "hard")


def tired_session(session_len) -> int:
    """Shorter sessions on a tired day: about two thirds, at most TIRED_SESSION_MAX."""
    return max(MIN_SESSION, min(TIRED_SESSION_MAX, session_len * 2 // 3 // 5 * 5))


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


def _union(intervals):
    out = []
    for s, e in sorted(intervals):
        if out and s <= out[-1][1]:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return out


def _ranges(items):
    return [(parse_time(r["start"]), parse_time(r["end"])) for r in items]


def free_time(day, weekday_blocks, settings, from_minute=0, slots=None, events=()):
    """[[start, end], ...] minutes of one day that are free for study: the study window plus
    that weekday's productive hours (slots), minus every block on that weekday and every
    one-off event on that date, from from_minute on. A day with no window is a day off."""
    window = settings["windows"][day.weekday()]
    if window is None:
        return []
    spans = [[parse_time(window["start"]), parse_time(window["end"])]]
    spans += [list(r) for r in _ranges((slots or [[]] * 7)[day.weekday()])]
    intervals = [[max(s, from_minute), e] for s, e in _union(spans)]
    for block in weekday_blocks.get(day.weekday(), ()):
        intervals = _subtract(intervals, parse_time(block["start"]), parse_time(block["end"]))
    for event in events:
        if event["date"] == day.isoformat():
            intervals = _subtract(intervals, parse_time(event["start"]), parse_time(event["end"]))
    return [iv for iv in intervals if iv[1] > iv[0]]


def _segments(interval, productive):
    """The interval cut at productive-hour edges: [(start, end, is_productive)]."""
    a, b = interval
    cuts = sorted({a, b} | {x for s, e in productive for x in (s, e) if a < x < b})
    return [(s, e, any(ps <= s and e <= pe for ps, pe in productive))
            for s, e in zip(cuts, cuts[1:])]


def _clock(minutes) -> str:
    """16:00 -> '4:00 pm' (for the reasons the student reads)."""
    h, m = divmod(minutes, 60)
    return f"{(h % 12) or 12}:{m:02d} {'am' if h < 12 else 'pm'}"


def _due_phrase(task, today) -> str:
    due = datetime.date.fromisoformat(task["due_date"])
    days = (due - today).days
    if days <= 0:
        return "due today"
    if days == 1:
        return "due tomorrow"
    if days < 7:
        return f"due {DAYS[due.weekday()]}"
    return f"due {due.day} {due.strftime('%b')}"


def _reason(start, productive, focus, has_slots, tired_today, task, today) -> tuple:
    """(why, reason): a short code and the sentence shown with the session."""
    if tired_today:
        why, text = "tired", "a short session, as you're tired"
    elif productive and focus:
        why, text = "focus_time", "your best focus time"
    elif productive:
        why, text = "focus_time_spare", "spare focus time"
    elif has_slots and not focus:
        why, text = "light_time", "good for lighter work"
    elif has_slots:
        why, text = "free_time", "the best free time left"
    else:
        why, text = "free_time", "your next free time"
    if task.get("priority") == "high":
        text += ", high priority"
    return why, f"{_clock(start)}, {text} · {_due_phrase(task, today)}"


def _entry(task, status, remaining, planned):
    deadline = deadline_of(task)
    return {"id": task.get("id"), "title": task.get("title", ""),
            "subject": task.get("subject", ""), "priority": task.get("priority", "medium"),
            "difficulty": difficulty_of(task),
            "due_date": task["due_date"], "due_time": task.get("due_time"),
            "deadline": deadline.isoformat(timespec="minutes"), "status": status,
            "remaining": remaining, "planned": planned, "missing": remaining - planned}


def plan_schedule(tasks, timetable, settings, now, prefs=None, events=()) -> dict:
    """The study plan. Pure and deterministic: the same arguments always give the same plan,
    whatever order the tasks, blocks and events come in.

    prefs (optional): productive hours ("slots"), hard_first, and today's answers ("today":
    {date, energy, minutes}): tired means shorter sessions today and hard work moved to other
    days where the deadline allows; minutes caps today's study. events: one-off classes and
    events (never planned over).

    Placement: tasks in order_key order; each piece of a task goes to the best free spot
    before its deadline: for hard and high-priority tasks productive hours first, for the
    others the other free time first (each then falls back to any free time), earliest
    first. Sessions never cross a block or event, never pass the daily max, and always have a
    break between them.

    Returns {now, sessions: [{task_id, title, subject, priority, difficulty, date, start,
    end, minutes, productive, why, reason}] sorted by time, tasks: [plan entry, in planning
    order], due_soon, at_risk, overdue}; a plan entry is {id, title, subject, priority,
    difficulty, due_date, due_time, deadline, status ("on_track", "at_risk", "overdue" or
    "done"), remaining, planned, missing}."""
    now = now.replace(second=0, microsecond=0) + (
        datetime.timedelta(minutes=1) if now.second or now.microsecond else datetime.timedelta())
    today = now.date()
    start_minute = now.hour * 60 + now.minute
    start_minute = -(-start_minute // 5) * 5  # next whole 5 minutes: 16:02 -> 16:05
    session_len, gap = settings["session_minutes"], settings["break_minutes"]
    max_daily = settings["max_daily"]

    prefs = prefs or {}
    slots = prefs.get("slots") or [[] for _ in DAYS]
    productive = [sorted(_ranges(day_slots)) for day_slots in slots]
    has_slots = any(productive)
    hard_first = prefs.get("hard_first", True)
    day_answers = prefs.get("today") or {}
    answers_today = day_answers.get("date") == today.isoformat()
    tired = answers_today and day_answers.get("energy") == "tired"
    today_cap = max_daily
    if answers_today and day_answers.get("minutes") is not None:
        today_cap = min(max_daily, day_answers["minutes"])

    weekday_blocks = {}
    for block in sorted(timetable, key=lambda b: (b["day"], b["start"], b["end"])):
        weekday_blocks.setdefault(block["day"], []).append(block)
    events = sorted(events, key=lambda e: (e["date"], e["start"], e["end"]))

    free, used = {}, {}

    def day_free(day):
        if day not in free:
            free[day] = free_time(day, weekday_blocks, settings,
                                  start_minute if day == today else 0, slots,
                                  [e for e in events if e["date"] == day.isoformat()])
            used[day] = 0
        return free[day]

    def cap(day):
        return today_cap if day == today else max_daily

    def best_spot(task, need, deadline, focus):
        """(key, day, interval, start, piece, productive) of the best place, or None."""
        best, day = None, today
        while day <= deadline.date():
            tired_today = tired and day == today
            length = tired_session(session_len) if tired_today else session_len
            cutoff = (deadline - datetime.datetime.combine(day, datetime.time())
                      ).total_seconds() // 60
            room = cap(day) - (used[day] if day in used else 0)
            for interval in (day_free(day) if room > 0 else ()):
                for s, e, prod in _segments(interval, productive[day.weekday()]):
                    if focus:
                        rank = 0 if prod else 1
                    else:
                        rank = 0 if (not prod or tired_today) else 1
                    limit = e if rank == 0 else interval[1]
                    piece = int(min(length, need, min(limit, cutoff) - s, room))
                    if piece < min(MIN_SESSION, need):
                        continue
                    # tired: hard work goes to another day if the deadline allows
                    key = (1 if (tired_today and focus) else 0, rank, day, s)
                    if best is None or key < best[0]:
                        best = (key, day, interval, s, piece, prod)
            if best is not None and best[0][:2] == (0, 0):
                break  # later days can only be worse
            day += datetime.timedelta(days=1)
        return best

    entries, sessions = [], []
    for task in sorted(tasks, key=lambda t: order_key(t, hard_first)):
        remaining = remaining_minutes(task)
        deadline = deadline_of(task)
        if task.get("status") == "done":
            entries.append(_entry(task, "done", remaining, 0))
            continue
        if remaining and deadline <= now:
            entries.append(_entry(task, "overdue", remaining, 0))
            continue
        focus = needs_focus(task, hard_first)
        need = remaining
        while need > 0:
            spot = best_spot(task, need, deadline, focus)
            if spot is None:
                break
            _, day, interval, start, piece, prod = spot
            why, reason = _reason(start, prod, focus, has_slots, tired and day == today,
                                  task, today)
            sessions.append({"task_id": task.get("id"), "title": task.get("title", ""),
                             "subject": task.get("subject", ""),
                             "priority": task.get("priority", "medium"),
                             "difficulty": difficulty_of(task),
                             "date": day.isoformat(), "start": format_time(start),
                             "end": format_time(start + piece), "minutes": piece,
                             "productive": prod, "why": why, "reason": reason})
            need -= piece
            used[day] += piece
            # the interval loses the session, with a break on each side of it
            a, b = interval
            rest = []
            if start > a and start - gap > a:
                rest.append([a, start - gap])
            if min(b, start + piece + gap) < b:
                rest.append([start + piece + gap, b])
            i = free[day].index(interval)
            free[day][i:i + 1] = rest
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


def week_view(plan, timetable, today, days=WEEK_DAYS, events=()) -> list:
    """[{date, day (0-6), name, blocks, sessions}] for today and the next days. A day's
    blocks include its one-off events (marked "event": true)."""
    out = []
    for offset in range(days):
        day = today + datetime.timedelta(days=offset)
        blocks = [b for b in timetable if b["day"] == day.weekday()]
        blocks += [dict(e, day=day.weekday(), event=True) for e in events
                   if e["date"] == day.isoformat()]
        out.append({
            "date": day.isoformat(), "day": day.weekday(), "name": DAYS[day.weekday()],
            "blocks": sorted(blocks, key=lambda b: (b["start"], b["end"], bool(b.get("event")),
                                                    b.get("id") or 0)),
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


# ---------------------------------------------------------------- tasks said in words
# "Tell me what you need to do" and the guided questions: the AI turns the student's words
# into items, and EVERY value is checked here. Dates are worked out by this code from the
# server's "today": the AI only copies the student's date words ("tomorrow", "next Friday").

MAX_PARSED_TASKS, MAX_PARSED_EVENTS = 20, 10
DEFAULT_TASK_MINUTES = 30
CONTEXTS = ("day", "week", "free")

# Day names, also short and in Roman Urdu (Urdu in English letters).
_WEEKDAY_WORDS = {
    0: ("monday", "mon", "somwar", "peer", "pir"),
    1: ("tuesday", "tue", "tues", "mangal", "mangalwar"),
    2: ("wednesday", "wed", "budh", "budhwar"),
    3: ("thursday", "thu", "thur", "thurs", "jumeraat", "jumerat", "jumayraat"),
    4: ("friday", "fri", "jumma", "juma", "jummah"),
    5: ("saturday", "sat", "hafta", "haftah", "hafte"),
    6: ("sunday", "sun", "itwar", "itwaar", "atwar"),
}
_WEEKDAY_INDEX = {w: d for d, words in _WEEKDAY_WORDS.items() for w in words}
_MONTHS = {m: i for i, names in enumerate((
    ("january", "jan"), ("february", "feb"), ("march", "mar"), ("april", "apr"), ("may",),
    ("june", "jun"), ("july", "jul"), ("august", "aug"), ("september", "sep", "sept"),
    ("october", "oct"), ("november", "nov"), ("december", "dec")), 1) for m in names}
_NEXT_WORDS = ("next", "agle", "agla", "aglay", "agli")
_THIS_WORDS = ("this", "is", "coming", "on", "by", "due", "before", "until", "till")


def _future_date(month, day, today):
    """The next time that day of the month comes (this year, or next year if it has passed)."""
    for year in (today.year, today.year + 1):
        try:
            d = datetime.date(year, month, day)
        except ValueError:
            return None
        if d >= today:
            return d
    return None


def resolve_date(words, today):
    """The date the student meant, worked out from today (or None if it is not clear).

    "today", "tonight", "aaj" = today; "tomorrow", "kal" = today + 1; "day after tomorrow",
    "parson" = today + 2; "in 3 days"; "Friday" / "this Friday" = the coming Friday (today if
    today is Friday); "next Friday" / "agle Jumma" = the Friday of NEXT week (weeks start on
    Monday); "this week" / "end of the week" = this Sunday; "next week" = next Monday;
    "2026-03-20", "20 March", "March 20", "20/3" = that date (the next time it comes)."""
    if isinstance(words, datetime.date):
        return words
    if not isinstance(words, str):
        return None
    text = " ".join(re.sub(r"[^\w/-]+", " ", words.lower()).split())
    if not text:
        return None
    if _DATE_RE.fullmatch(text):
        try:
            return datetime.date.fromisoformat(text)
        except ValueError:
            return None
    tokens = text.split()
    while tokens and tokens[0] in _THIS_WORDS and len(tokens) > 1 and tokens[1] not in (
            "week",):
        tokens = tokens[1:]
    text = " ".join(tokens)
    one_day = datetime.timedelta(days=1)
    if text in ("today", "tonight", "aaj", "aj", "aaj raat", "now"):
        return today
    if text in ("day after tomorrow", "the day after tomorrow", "parson", "parso"):
        return today + 2 * one_day
    if text in ("tomorrow", "tmrw", "tmr", "kal", "tomorrow morning", "tomorrow evening"):
        return today + one_day
    m = re.fullmatch(r"in (\d{1,3}) days?", text)
    if m:
        return today + int(m.group(1)) * one_day
    if text in ("this week", "end of the week", "end of week", "the end of the week",
                "weekend", "the weekend", "this weekend"):
        return today + (6 - today.weekday()) * one_day
    next_monday = today + (7 - today.weekday()) * one_day
    if text in ("next week", "agle hafte", "agla hafta", "aglay hafte"):
        return next_monday
    m = re.fullmatch(r"(?:(" + "|".join(_NEXT_WORDS) + r") )?(\w+)", text)
    if m and m.group(2) in _WEEKDAY_INDEX:
        target = _WEEKDAY_INDEX[m.group(2)]
        if m.group(1):  # next Friday: the Friday of next week
            return next_monday + target * one_day
        return today + ((target - today.weekday()) % 7) * one_day
    m = re.fullmatch(r"(\d{1,2})(?:st|nd|rd|th)? (?:of )?([a-z]+)", text) or None
    if m and m.group(2) in _MONTHS:
        return _future_date(_MONTHS[m.group(2)], int(m.group(1)), today)
    m = re.fullmatch(r"([a-z]+) (\d{1,2})(?:st|nd|rd|th)?", text)
    if m and m.group(1) in _MONTHS:
        return _future_date(_MONTHS[m.group(1)], int(m.group(2)), today)
    m = re.fullmatch(r"(\d{1,2})[/-](\d{1,2})", text)  # day/month, as written in Pakistan
    if m and 1 <= int(m.group(2)) <= 12:
        return _future_date(int(m.group(2)), int(m.group(1)), today)
    return None


def default_due(context, today):
    """The deadline used when the student gave none: today for "Plan my day", the end of
    this week for "Plan my week", in a week otherwise."""
    if context == "day":
        return today
    if context == "week":
        return today + datetime.timedelta(days=6 - today.weekday())
    return today + datetime.timedelta(days=7)


def _has_urdu_script(text):
    return any("\u0600" <= ch <= "\u06ff" for ch in text)


def _clean_time(value):
    try:
        return format_time(parse_time(value))
    except Invalid:
        return None


def _minutes(value):
    """A whole number of minutes from the model: rounded to 5, kept within 5-600."""
    if isinstance(value, bool):
        return None
    if isinstance(value, str) and value.strip().isdigit():
        value = int(value.strip())
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if not isinstance(value, int) or value <= 0:
        return None
    return max(MIN_TASK_MINUTES, min(MAX_TASK_MINUTES, round(value / 5) * 5))


def items_from_model(data, today, context="free", focus_subject=""):
    """(tasks, events, problems) from the model's JSON {"tasks": [...], "events": [...]}.

    Tasks: {title, subject, due (the student's words), due_time, estimated_minutes,
    priority, difficulty}; events: {title, type, when, start, end}. Checked here, in code:
    titles 1-80 characters (60 for events) in English letters only (Urdu script is left
    out), dates from resolve_date() (an unclear or missing deadline gets default_due() and a
    note to check it), minutes rounded to 5 within 5-600 (else 30), unknown priority or
    difficulty -> medium, unknown event type -> other, an event's end after its start
    ("4 to 6" means 16:00 to 18:00). A task whose subject is focus_subject (the subject that
    needs the most work) becomes high priority. Bad items are left out and described in
    problems. NOTHING is saved: the student checks the preview and confirms it first."""
    if not isinstance(data, dict) or not isinstance(data.get("tasks", []), list) \
            or not isinstance(data.get("events", []), list) \
            or ("tasks" not in data and "events" not in data):
        raise Invalid("the model's answer had no list of tasks")
    focus_subject = " ".join(focus_subject.split()).lower() if isinstance(
        focus_subject, str) else ""
    tasks, events, problems = [], [], []
    for number, item in enumerate(data.get("tasks", []), 1):
        label = f"Task {number}"
        if not isinstance(item, dict):
            problems.append(f"{label}: not a task")
            continue
        title = item.get("title")
        if not isinstance(title, str) or not title.strip():
            problems.append(f"{label}: it had no title")
            continue
        title = " ".join(title.split())[:MAX_TASK_TITLE]
        if _has_urdu_script(title):
            problems.append(f"{label}: please type it in English letters")
            continue
        subject = item.get("subject")
        subject = " ".join(subject.split())[:MAX_SUBJECT] if isinstance(subject, str) else ""
        if _has_urdu_script(subject):
            subject = ""
        due = resolve_date(item.get("due"), today)
        if due is not None and not 0 <= (due - today).days <= DUE_RANGE_DAYS:
            due = None
        if due is None:
            due = default_due(context, today)
            said = item.get("due")
            problems.append(f"{title}: check the deadline" + (
                f" (\"{' '.join(said.split())[:30]}\" was not clear)"
                if isinstance(said, str) and said.strip() and not _has_urdu_script(said)
                else ""))
        minutes = _minutes(item.get("estimated_minutes")) or DEFAULT_TASK_MINUTES
        priority = item.get("priority") if item.get("priority") in PRIORITIES else "medium"
        difficulty = item.get("difficulty") if item.get("difficulty") in DIFFICULTIES \
            else "medium"
        if focus_subject and subject.lower() == focus_subject:
            priority = "high"
        try:
            task = validate_task({"title": title, "subject": subject,
                                  "due_date": due.isoformat(),
                                  "due_time": _clean_time(item.get("due_time")),
                                  "estimated_minutes": minutes, "priority": priority,
                                  "difficulty": difficulty, "status": "todo"}, today)
        except Invalid as exc:
            problems.append(f"{title}: {exc}")
            continue
        tasks.append(task)
    for number, item in enumerate(data.get("events", []), 1):
        label = f"Event {number}"
        if not isinstance(item, dict):
            problems.append(f"{label}: not an event")
            continue
        title = item.get("title")
        if isinstance(title, str) and title.strip():
            label = " ".join(title.split())[:MAX_BLOCK_TITLE]
        if _has_urdu_script(label):
            problems.append(f"Event {number}: please type it in English letters")
            continue
        day = resolve_date(item.get("when"), today)
        if day is None and context == "day" and not item.get("when"):
            day = today  # "Any classes or events today?"
        if day is None:
            problems.append(f"{label}: the day was not clear")
            continue
        start, end = _clean_time(item.get("start")), _clean_time(item.get("end"))
        if start is None or end is None:
            problems.append(f"{label}: the times were not clear")
            continue
        s, e = parse_time(start), parse_time(end)
        if e <= s and e < 12 * 60 and e + 12 * 60 > s:
            e += 12 * 60  # "4 to 6" said after "school 8 to 2": the afternoon
        kind = item.get("type")
        kind = kind.strip().lower() if isinstance(kind, str) else ""
        try:
            event = validate_event({"date": day.isoformat(), "start": start,
                                    "end": format_time(min(e, 23 * 60 + 59)), "title": title,
                                    "type": kind if kind in BLOCK_TYPES else "other"}, today)
        except Invalid as exc:
            problems.append(f"{label}: {exc}")
            continue
        events.append(event)
    if len(tasks) > MAX_PARSED_TASKS:
        problems.append(f"Only the first {MAX_PARSED_TASKS} tasks are shown")
        tasks = tasks[:MAX_PARSED_TASKS]
    if len(events) > MAX_PARSED_EVENTS:
        problems.append(f"Only the first {MAX_PARSED_EVENTS} events are shown")
        events = events[:MAX_PARSED_EVENTS]
    return tasks, events, problems
