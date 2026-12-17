"""Progress for logged-in students: daily, weekly and yearly totals and streaks.

PURE code, like planner.py: no Flask, no database, no AI and no clock. `today` is always an
argument (the laptop's local date, given by progress_api.py), so the same input always gives
the same numbers, and the tests can pick any date.

Inputs (all already limited to ONE student by the caller):
- activity: [{date, kind, value}] from the activity log (kinds: solved, memorized, focus)
- done_tasks: [{due_date, due_time, done_at}] for finished tasks (never titles or notes)
- journal_dates: ["YYYY-MM-DD"] days with a journal entry (only the dates: never the words)

A day counts towards a streak if the student did anything that day: a focus session, a
solved problem, a memorize session, a finished task or a journal entry.

demo_data() makes a year of made-up activity for the MOCK_MODE "Load demo data" button.
"""
import datetime
import random

RANGES = ("day", "week", "year")
GOAL_DEFAULTS = {"senior": 60, "junior": 30}  # focus minutes per day
MIN_GOAL, MAX_GOAL = 5, 600
SOLVED_GOAL = 3     # the "problems solved" ring: three a day
YEAR_DAYS = 365
HEAT_LEVELS = 4     # heatmap shades 0 (nothing) to 4


class Invalid(ValueError):
    """Bad input; the message is safe to show to the student."""


def default_goal(audience) -> int:
    return GOAL_DEFAULTS.get(audience, GOAL_DEFAULTS["senior"])


def validate_goal(value) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not MIN_GOAL <= value <= MAX_GOAL:
        raise Invalid(f"The daily goal must be a whole number of minutes from {MIN_GOAL} "
                      f"to {MAX_GOAL}")
    return value


def _day(iso) -> datetime.date:
    return datetime.date.fromisoformat(iso)


def on_time(task) -> bool:
    """Finished by the deadline: the due time, or the end of the due day if there is none.
    "YYYY-MM-DDTHH:MM" strings compare in time order."""
    deadline = f"{task['due_date']}T{task.get('due_time') or '23:59'}"
    return task["done_at"] <= deadline


def _empty():
    return {"focus_minutes": 0, "focus_sessions": 0, "solved": 0, "memorized": 0,
            "tasks_done": 0, "tasks_on_time": 0, "tasks_late": 0, "journal": 0}


def daily(activity, done_tasks, journal_dates) -> dict:
    """{"YYYY-MM-DD": counts} for every day with anything in it."""
    days = {}
    for row in activity:
        d = days.setdefault(row["date"], _empty())
        if row["kind"] == "focus":
            d["focus_minutes"] += row["value"]
            d["focus_sessions"] += 1
        elif row["kind"] in ("solved", "memorized"):
            d[row["kind"]] += 1
    for task in done_tasks:
        if not task.get("done_at"):
            continue
        d = days.setdefault(task["done_at"][:10], _empty())
        d["tasks_done"] += 1
        d["tasks_on_time" if on_time(task) else "tasks_late"] += 1
    for date in journal_dates:
        days.setdefault(date, _empty())["journal"] = 1
    return days


def is_active(counts) -> bool:
    return any(counts[k] for k in ("focus_sessions", "solved", "memorized", "tasks_done",
                                   "journal"))


def streaks(active_dates, today: datetime.date) -> dict:
    """current: days in a row ending today (or yesterday, if nothing is done yet today);
    best: the longest run ever (up to today)."""
    have = {d for d in active_dates if d <= today.isoformat()}
    day = today if today.isoformat() in have else today - datetime.timedelta(days=1)
    current = 0
    while day.isoformat() in have:
        current += 1
        day -= datetime.timedelta(days=1)
    best = run = 0
    previous = None
    for iso in sorted(have):
        d = _day(iso)
        run = run + 1 if previous is not None and (d - previous).days == 1 else 1
        best = max(best, run)
        previous = d
    return {"current": current, "best": best}


def totals(days, start: datetime.date, end: datetime.date) -> dict:
    """Sums over start..end (both included), plus journal_days and active_days."""
    out = {k: 0 for k in _empty() if k != "journal"}
    out["journal_days"] = out["active_days"] = 0
    day = start
    while day <= end:
        counts = days.get(day.isoformat())
        if counts:
            for key in out:
                if key in counts:
                    out[key] += counts[key]
            out["journal_days"] += counts["journal"]
            out["active_days"] += 1 if is_active(counts) else 0
        day += datetime.timedelta(days=1)
    return out


def percent_change(now, before):
    """Whole-number % change, or None when there is nothing to compare with."""
    if before <= 0:
        return None
    return round((now - before) * 100 / before)


def heat_level(counts, goal) -> int:
    """0 = nothing that day; 1 = active (little or no focus); 2 = half the goal;
    3 = the goal; 4 = twice the goal."""
    if not counts or not is_active(counts):
        return 0
    minutes = counts["focus_minutes"]
    if minutes >= 2 * goal:
        return 4
    if minutes >= goal:
        return 3
    if minutes * 2 >= goal:
        return 2
    return 1


def _month_level(active_days, days_in_range) -> int:
    if not active_days:
        return 0
    share = active_days / days_in_range
    return 4 if share >= .75 else 3 if share >= .5 else 2 if share >= .25 else 1


def summary(rng, activity, done_tasks, journal_dates, today: datetime.date, goal,
            open_due_today=0) -> dict:
    """Everything the Progress page needs for one range ("day", "week" or "year")."""
    if rng not in RANGES:
        raise Invalid(f"range must be one of {', '.join(RANGES)}")
    days = daily(activity, done_tasks, journal_dates)
    active = [d for d, c in days.items() if is_active(c)]
    out = {"range": rng, "today": today.isoformat(), "goal": goal,
           "streak": streaks(active, today)}
    one = datetime.timedelta(days=1)

    if rng == "day":
        t = totals(days, today, today)
        out.update(start=today.isoformat(), end=today.isoformat(), totals=t, rings={
            "focus": {"value": t["focus_minutes"], "goal": goal},
            "tasks": {"value": t["tasks_done"], "goal": t["tasks_done"] + open_due_today},
            "solved": {"value": t["solved"], "goal": SOLVED_GOAL},
        })
        return out

    if rng == "week":
        monday = today - datetime.timedelta(days=today.weekday())
        sunday = monday + 6 * one
        week = []
        for i in range(7):
            d = monday + i * one
            week.append({"date": d.isoformat(),
                         "focus_minutes": days.get(d.isoformat(), _empty())["focus_minutes"],
                         "future": d > today})
        # Fair comparison: this week so far against the SAME days of last week
        so_far = totals(days, monday, today)["focus_minutes"]
        last = totals(days, monday - 7 * one, today - 7 * one)["focus_minutes"]
        best = max(week, key=lambda w: (w["focus_minutes"], -week.index(w)))
        out.update(start=monday.isoformat(), end=sunday.isoformat(),
                   totals=totals(days, monday, sunday), days=week,
                   compare={"this_week": so_far, "last_week": last,
                            "percent": percent_change(so_far, last),
                            "last_week_total": totals(days, monday - 7 * one,
                                                      sunday - 7 * one)["focus_minutes"]},
                   best_day={"date": best["date"], "focus_minutes": best["focus_minutes"]}
                   if best["focus_minutes"] > 0 else None)
        return out

    start = today - (YEAR_DAYS - 1) * one
    grid, months = [], []
    day = start
    while day <= today:
        counts = days.get(day.isoformat())
        grid.append({"date": day.isoformat(),
                     "focus_minutes": counts["focus_minutes"] if counts else 0,
                     "active": bool(counts and is_active(counts)),
                     "level": heat_level(counts, goal)})
        day += one
    month_start = start
    while month_start <= today:
        nxt = (month_start.replace(day=1) + datetime.timedelta(days=32)).replace(day=1)
        month_end = min(nxt - one, today)
        t = totals(days, month_start, month_end)
        span = (month_end - month_start).days + 1
        months.append({"month": month_start.strftime("%Y-%m"), "start": month_start.isoformat(),
                       "end": month_end.isoformat(), "focus_minutes": t["focus_minutes"],
                       "active_days": t["active_days"], "solved": t["solved"],
                       "tasks_done": t["tasks_done"],
                       "level": _month_level(t["active_days"], span)})
        month_start = nxt
    out.update(start=start.isoformat(), end=today.isoformat(),
               totals=totals(days, start, today), days=grid, months=months)
    return out


# ---------------------------------------------------------------- demo data (MOCK_MODE only)

DEMO_SUBJECTS = ("Maths", "Science", "English", "History", "Urdu", "Geography")


def demo_data(today: datetime.date, seed=2026):
    """A year of MADE-UP activity for screenshots and demos: (activity, tasks, journal_dates).
    Deterministic for one seed. Busier on weekdays, quieter in the holidays, with a streak
    running up to today."""
    rng = random.Random(seed)
    activity, tasks, journal_dates = [], [], []
    one = datetime.timedelta(days=1)
    for back in range(YEAR_DAYS - 1, -1, -1):
        day = today - back * one
        iso = day.isoformat()
        holiday = day.month in (7, 8) and rng.random() < .5
        chance = .35 if holiday else (.6 if day.weekday() >= 5 else .85)
        if back < 12:
            chance = 1.0  # a nice current streak
        if rng.random() > chance:
            continue
        for _ in range(rng.choice((1, 1, 2, 2, 3))):
            activity.append({"date": iso, "kind": "focus", "value": rng.choice((15, 20, 25, 25, 30, 45))})
        for _ in range(rng.choice((0, 0, 1, 1, 2, 3))):
            activity.append({"date": iso, "kind": "solved", "value": rng.randint(2, 9)})
        if rng.random() < .3:
            activity.append({"date": iso, "kind": "memorized", "value": rng.randint(3, 8)})
        if rng.random() < .4:
            journal_dates.append(iso)
        if back < 300 and rng.random() < .15:  # a finished task: mostly on time, some late
            due = day + rng.choice((-2, -1, 0, 0, 1, 2, 3)) * one
            tasks.append({"title": f"{rng.choice(DEMO_SUBJECTS)} homework",
                          "subject": rng.choice(DEMO_SUBJECTS), "due_date": due.isoformat(),
                          "due_time": None, "estimated_minutes": 30, "priority": "medium",
                          "status": "done", "notes": "", "spent_minutes": 30,
                          "created_on": (day - 3 * one).isoformat(),
                          "done_at": f"{iso}T{rng.randint(15, 20):02d}:{rng.choice((0, 15, 30, 45)):02d}"})
    for offset, title in ((1, "Science project"), (3, "Maths revision")):  # still to do
        tasks.append({"title": title, "subject": title.split()[0],
                      "due_date": (today + offset * one).isoformat(), "due_time": None,
                      "estimated_minutes": 60, "priority": "high", "status": "todo",
                      "notes": "", "spent_minutes": 0, "created_on": today.isoformat(),
                      "done_at": None})
    return activity, tasks, journal_dates
