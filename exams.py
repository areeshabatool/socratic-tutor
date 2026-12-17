"""Exam dates for logged-in students: PURE code (no Flask, database, AI or clock: `today`
is always an argument, worked out by the caller in APP_TIMEZONE).

- validate_exam(): one exam {subject, paper, date, start_time, duration, place, notes,
  revise_from}; the date must be real and at most 2 years ahead (Invalid otherwise, with
  a message that is safe to show).
- countdown(): days left, study days left (the student's days off skipped), how far the
  revision bar has come (from "start revising from", else the day it was added) and the
  bar's colour: pastel, peach at 14 days or less, coral at 3 days or less.
- clashes(): exams on the same day whose times overlap.
- exams_from_model(): checks the AI's reading of a typed or pasted timetable. The AI only
  COPIES the date and time words; this code works out every date (resolve_exam_date) and
  time (exam_time), so "Tue 12 May 2027 AM" never depends on the model's arithmetic.
- revision_tasks(): "Plan revision": planner tasks due the day before the exam, which
  planner.plan_schedule() then spreads over the student's productive hours.
"""
import datetime
import math
import re

import planner
from planner import Invalid

MAX_SUBJECT = planner.MAX_SUBJECT   # 40: a revision task's subject is the exam's subject
MAX_PAPER, MAX_PLACE, MAX_NOTES = 60, 60, 300
MAX_EXAMS = 100
MAX_PARSED_EXAMS = 40
AHEAD_DAYS = 730          # an exam at most 2 years ahead
PAST_DAYS = 366           # finished exams stay (greyed) for up to a year
DURATION_RANGE = (10, 600)
PEACH_DAYS, CORAL_DAYS = 14, 3
REVISION_HOURS = (1, 60)
CLASH_MINUTES = 60        # an exam with no duration counts as an hour when looking for clashes
# A Cambridge-style "AM" / "PM" session: read as these times, and the student is asked to check
SESSION_TIMES = {"am": "09:00", "pm": "14:00"}
TONES = ("pastel", "peach", "coral", "done")

_FIELDS = ("subject", "paper", "date", "start_time", "duration", "place", "notes",
           "revise_from")


def _optional_date(value, field):
    if value in (None, ""):
        return None
    return planner.parse_date(value, field)


def validate_exam(data, today, current=None) -> dict:
    """A clean exam, or Invalid. With current (a saved exam), data is a partial update."""
    if not isinstance(data, dict):
        raise Invalid("each exam must be an object")
    merged = dict(current or {"paper": "", "start_time": None, "duration": None, "place": "",
                              "notes": "", "revise_from": None})
    merged.update({k: v for k, v in data.items() if k in _FIELDS})
    day = planner.parse_date(merged.get("date"), "date")
    if (day - today).days > AHEAD_DAYS:
        raise Invalid("the exam date must be at most 2 years from today")
    if (today - day).days > PAST_DAYS:
        raise Invalid("the exam date must be within the last year or later")
    start = merged.get("start_time")
    start = None if start in (None, "") else planner.format_time(
        planner.parse_time(start, "start_time"))
    duration = merged.get("duration")
    if duration in (None, ""):
        duration = None
    else:
        duration = planner._whole(duration, "duration (minutes)", *DURATION_RANGE)
    revise_from = _optional_date(merged.get("revise_from"), "revise_from")
    if revise_from is not None:
        if revise_from > day:
            raise Invalid("\"start revising from\" must be on or before the exam date")
        if (day - revise_from).days > AHEAD_DAYS:
            raise Invalid("\"start revising from\" must be at most 2 years before the exam")
    return {
        "subject": planner._text(merged.get("subject"), "subject", MAX_SUBJECT, True),
        "paper": planner._text(merged.get("paper"), "paper", MAX_PAPER, False),
        "date": day.isoformat(),
        "start_time": start,
        "duration": duration,
        "place": planner._text(merged.get("place"), "place", MAX_PLACE, False),
        "notes": planner._text(merged.get("notes"), "notes", MAX_NOTES, False),
        "revise_from": revise_from.isoformat() if revise_from else None,
    }


# ---------------------------------------------------------------- countdown

def bar_tone(days_left) -> str:
    """The countdown bar's colour: coral at 3 days or less, peach at 14 or less, else the
    pastel accent; "done" once the exam is over. (The page keeps dark text on all of them.)"""
    if days_left < 0:
        return "done"
    if days_left <= CORAL_DAYS:
        return "coral"
    if days_left <= PEACH_DAYS:
        return "peach"
    return "pastel"


def study_days_left(exam_day, today, days_off=()) -> int:
    """Days from today up to (not including) the exam day that are not days off."""
    off = set(days_off)
    count = 0
    day = today
    while day < exam_day:
        if day.weekday() not in off:
            count += 1
        day += datetime.timedelta(days=1)
    return count


def countdown(exam, today, days_off=()) -> dict:
    """{days_left, study_days_left, progress (0-100), tone, start, past} for one exam."""
    day = datetime.date.fromisoformat(exam["date"])
    left = (day - today).days
    start_word = exam.get("revise_from") or exam.get("created_on") or today.isoformat()
    start = min(datetime.date.fromisoformat(start_word), day)
    total = (day - start).days
    if left <= 0 or total <= 0:
        progress = 100
    else:
        progress = round(100 * min(max((today - start).days / total, 0), 1))
    return {"days_left": left, "study_days_left": study_days_left(day, today, days_off),
            "progress": progress, "tone": bar_tone(left), "start": start.isoformat(),
            "past": left < 0}


def sort_key(exam):
    return exam["date"], exam.get("start_time") or "99:99", exam.get("id") or 0


def _span(exam):
    start = planner.parse_time(exam["start_time"])
    return start, start + (exam.get("duration") or CLASH_MINUTES)


def clashes(exams) -> dict:
    """{exam id: [ids of the exams it clashes with]}: two exams on the same day whose times
    overlap (an exam with no duration counts as an hour). Exams with no time are left out:
    two papers on one day are normal, only the same time is a clash."""
    timed = [e for e in exams if e.get("start_time")]
    found = {}
    for i, a in enumerate(timed):
        for b in timed[i + 1:]:
            if a["date"] != b["date"]:
                continue
            (s1, e1), (s2, e2) = _span(a), _span(b)
            if s1 < e2 and s2 < e1:
                found.setdefault(a["id"], []).append(b["id"])
                found.setdefault(b["id"], []).append(a["id"])
    return found


def overview(exams, today, days_off=()) -> dict:
    """What the Today page and the exam timetable show: every exam in date order with its
    countdown, "month" ("YYYY-MM") and "clashes_with", and the next exam (today's counts)."""
    clash = clashes(exams)
    out = []
    for exam in sorted(exams, key=sort_key):
        out.append(dict(exam, countdown=countdown(exam, today, days_off),
                        month=exam["date"][:7], clashes_with=clash.get(exam["id"], [])))
    upcoming = [e for e in out if not e["countdown"]["past"]]
    return {"today": today.isoformat(), "next": upcoming[0] if upcoming else None,
            "exams": out, "clash_count": len(clash), "days_off": sorted(set(days_off))}


# ---------------------------------------------------------------- reading a timetable

_WEEKDAY_TOKENS = {w: d for d, words in planner._WEEKDAY_WORDS.items() for w in words
                   if len(w) >= 3 and w not in ("sat", "sun", "is")}
_WEEKDAY_TOKENS.update({"sat": 5, "sun": 6, "weds": 2})
_MONTHS = planner._MONTHS
_ORDINAL = r"(\d{1,2})(?:st|nd|rd|th)?"


def _date_or_none(year, month, day):
    try:
        return datetime.date(year, month, day)
    except ValueError:
        return None


def _dated(text, today):
    """A date with its year written out, else planner.resolve_date() (None if unclear)."""
    m = re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})", text)
    if m:
        return _date_or_none(int(m.group(1)), int(m.group(2)), int(m.group(3)))
    m = re.fullmatch(_ORDINAL + r" (?:of )?([a-z]+) (\d{4})", text)
    if m and m.group(2) in _MONTHS:
        return _date_or_none(int(m.group(3)), _MONTHS[m.group(2)], int(m.group(1)))
    m = re.fullmatch(r"([a-z]+) " + _ORDINAL + r" (\d{4})", text)
    if m and m.group(1) in _MONTHS:
        return _date_or_none(int(m.group(3)), _MONTHS[m.group(1)], int(m.group(2)))
    m = re.fullmatch(r"(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})", text)  # day/month/year
    if m:
        year = int(m.group(3))
        return _date_or_none(year + 2000 if year < 100 else year, int(m.group(2)),
                             int(m.group(1)))
    return planner.resolve_date(text, today)


def resolve_exam_date(words, today):
    """(date or None, problem or None) from the student's date words: "Tue 12 May 2027",
    "12th May 2027", "May 12, 2027", "12/5/2027" (day/month), "2027-05-12", or anything
    planner.resolve_date() knows ("tomorrow", "next Friday", "20 March"). A weekday that
    does not match the date is reported, so the student checks it."""
    if not isinstance(words, str):
        return None, None
    text = re.sub(r"(?<=\d)\.(?=\d)", "/", words.lower())  # 12.5.2027 = 12/5/2027
    text = " ".join(re.sub(r"[^\w/-]+", " ", text).split())
    tokens = text.split()
    said_weekday = None
    rest = []
    for token in tokens:
        if token in _WEEKDAY_TOKENS and said_weekday is None and len(tokens) > 1:
            said_weekday = _WEEKDAY_TOKENS[token]
        else:
            rest.append(token)
    if not re.search(r"\d", " ".join(rest)):  # "next Friday": the weekday IS the date
        said_weekday, rest = None, tokens
    text = " ".join(rest)
    found = _dated(text, today) if text else None
    if found is None:
        return None, None
    problem = None
    if said_weekday is not None and found.weekday() != said_weekday:
        problem = (f"check the date ({found.day} {found.strftime('%B %Y')} is a "
                   f"{planner.DAYS[found.weekday()]})")
    return found, problem


def exam_time(words):
    """(HH:MM or None, problem or None): "09:00", "9am", "1:30 pm", "13.30"; a session word
    ("AM", "morning", "PM", "afternoon") becomes SESSION_TIMES with a note to check it."""
    if not isinstance(words, str) or not words.strip():
        return None, None
    text = " ".join(words.lower().replace(".", ":").split())
    m = re.fullmatch(r"(\d{1,2})(?::(\d{2}))? ?(am|pm|a m|p m)?", text)
    if m and (m.group(2) or m.group(3)):
        hour, minute = int(m.group(1)), int(m.group(2) or 0)
        half = (m.group(3) or "").replace(" ", "")
        if half == "pm" and hour < 12:
            hour += 12
        if half == "am" and hour == 12:
            hour = 0
        if hour <= 23 and minute <= 59:
            return f"{hour:02d}:{minute:02d}", None
        return None, None
    session = None
    if text in ("am", "a m", "morning", "subah", "morning session"):
        session = "am"
    elif text in ("pm", "p m", "afternoon", "dopahar", "afternoon session", "evening"):
        session = "pm"
    if session:
        return SESSION_TIMES[session], (f"\"{words.strip()[:12]}\" was set to "
                                        f"{SESSION_TIMES[session]}: check the start time")
    return None, None


def exam_duration(value):
    """Whole minutes (10-600) from 90, "90", "1h 30m", "1 hour 15 minutes", "2 hours"."""
    if isinstance(value, bool):
        return None
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    if isinstance(value, str):
        text = value.lower().strip()
        if text.isdigit():
            value = int(text)
        else:
            m = re.fullmatch(r"(?:(\d{1,2}(?:\.5)?) ?(?:h|hr|hrs|hour|hours))?"
                             r" ?(?:(\d{1,3}) ?(?:m|min|mins|minute|minutes))?", text)
            if not m or not (m.group(1) or m.group(2)):
                return None
            value = round(float(m.group(1) or 0) * 60) + int(m.group(2) or 0)
    if not isinstance(value, int) or not DURATION_RANGE[0] <= value <= DURATION_RANGE[1]:
        return None
    return value


def _clean(value, high):
    return " ".join(value.split())[:high] if isinstance(value, str) else ""


def exams_from_model(data, today):
    """(exams, problems) from the model's JSON {"exams": [{subject, paper, date, time,
    duration, place, notes}]}. Every value is checked here: the subject is required (English
    letters: Urdu script is left out), dates and times are worked out by code (an unclear
    date leaves the exam out, with a problem), then validate_exam(). NOTHING is saved: the
    student checks the preview and confirms it first."""
    if not isinstance(data, dict) or not isinstance(data.get("exams"), list):
        raise Invalid("the model's answer had no list of exams")
    exams, problems = [], []
    for number, item in enumerate(data["exams"], 1):
        label = f"Exam {number}"
        if not isinstance(item, dict):
            problems.append(f"{label}: not an exam")
            continue
        subject = _clean(item.get("subject"), MAX_SUBJECT)
        if not subject:
            problems.append(f"{label}: it had no subject")
            continue
        if planner._has_urdu_script(subject):
            problems.append(f"{label}: please type it in English letters")
            continue
        paper = _clean(item.get("paper"), MAX_PAPER)
        place = _clean(item.get("place"), MAX_PLACE)
        notes = _clean(item.get("notes"), MAX_NOTES)
        paper, place, notes = ("" if planner._has_urdu_script(v) else v
                               for v in (paper, place, notes))
        name = f"{subject} {paper}".strip()
        day, problem = resolve_exam_date(item.get("date"), today)
        if day is None:
            problems.append(f"{name}: the date was not clear, please add it yourself")
            continue
        if problem:
            problems.append(f"{name}: {problem}")
        start, note = exam_time(item.get("time"))
        if note:
            problems.append(f"{name}: {note}")
        try:
            exam = validate_exam({"subject": subject, "paper": paper, "date": day.isoformat(),
                                  "start_time": start,
                                  "duration": exam_duration(item.get("duration")),
                                  "place": place, "notes": notes}, today)
        except Invalid as exc:
            problems.append(f"{name}: {exc}")
            continue
        exams.append(exam)
    if len(exams) > MAX_PARSED_EXAMS:
        problems.append(f"Only the first {MAX_PARSED_EXAMS} exams are shown")
        exams = exams[:MAX_PARSED_EXAMS]
    return exams, problems


# ---------------------------------------------------------------- "Plan revision"

def revision_tasks(exam, hours, difficulty, today) -> list:
    """Planner tasks for revising for the exam: `hours` in all (1-60, whole hours), high
    priority, the chosen difficulty, due the DAY BEFORE the exam. A task holds at most
    planner.MAX_TASK_MINUTES, so more hours become equal parts with the same deadline;
    planner.plan_schedule() spreads them over the student's productive hours."""
    hours = planner._whole(hours, "hours", *REVISION_HOURS)
    difficulty = planner._choice(difficulty, "difficulty", planner.DIFFICULTIES)
    exam_day = datetime.date.fromisoformat(exam["date"])
    due = exam_day - datetime.timedelta(days=1)
    if due < today:
        raise Invalid("This exam is today or over, so there is no time left to plan revision.")
    total = hours * 60
    parts = math.ceil(total / planner.MAX_TASK_MINUTES)
    base = f"Revise {exam['subject']} {exam.get('paper') or ''}".strip()
    tasks = []
    left = total
    for i in range(parts):
        minutes = min(planner.MAX_TASK_MINUTES, 5 * round(left / (parts - i) / 5))
        left -= minutes
        suffix = f" (part {i + 1} of {parts})" if parts > 1 else ""
        title = base[:planner.MAX_TASK_TITLE - len(suffix)].rstrip() + suffix
        tasks.append(planner.validate_task({
            "title": title, "subject": exam["subject"], "due_date": due.isoformat(),
            "due_time": None, "estimated_minutes": minutes, "priority": "high",
            "difficulty": difficulty, "status": "todo",
            "notes": f"Revision for the exam on {exam_day.isoformat()}"}, today))
    return tasks
