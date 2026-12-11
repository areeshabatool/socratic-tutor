"""Model access, prompts and the answer-leak guard for the Socratic tutor.

All network access lives here: call_model() (chat) and ollama_status() (health probe).
Configuration is read from the environment at call time, never at import time.
"""
import os
import re
import unicodedata
from fractions import Fraction
from urllib.parse import urlsplit

import requests

DEFAULT_OLLAMA_URL = "http://localhost:11434/api/chat"
DEFAULT_MODEL = "llama3.2"
HISTORY_LIMIT = 10
KEEP_ALIVE = "30m"   # keep the model loaded between messages (slow CPU-only laptops)
NUM_PREDICT = 300    # cap reply length in tokens
REPLY_LENGTH = " Reply in at most 4 short sentences."


MODEL_TIMEOUT = (5, 180)  # (connect, read) seconds: the first reply may wait for the model to load
ERROR_TEXT_LIMIT = 300


class TutorUnavailable(Exception):
    """The language model could not be reached or answered with an error.

    reason is one of NOT_RUNNING, LOADING, MODEL_MISSING, OLLAMA_ERROR; detail is
    Ollama's own error text (OLLAMA_ERROR only).
    """
    NOT_RUNNING = "not_running"
    LOADING = "loading"
    MODEL_MISSING = "model_missing"
    OLLAMA_ERROR = "ollama_error"

    def __init__(self, detail="", reason=NOT_RUNNING, status=None):
        super().__init__(detail or reason)
        self.reason = reason
        self.detail = detail
        self.status = status


def unavailable_message(exc: "TutorUnavailable") -> str:
    """Plain-language explanation of a TutorUnavailable, for the 503 response."""
    model = model_name()
    if exc.reason == TutorUnavailable.LOADING:
        return (f"The model ({model}) is still loading or too slow to answer "
                f"(no reply within {MODEL_TIMEOUT[1]} s). Wait a moment and send your message again.")
    if exc.reason == TutorUnavailable.MODEL_MISSING:
        return f"The model {model} is not installed. In a terminal, run: ollama pull {model}"
    if exc.reason == TutorUnavailable.OLLAMA_ERROR:
        code = f" (HTTP {exc.status})" if exc.status else ""
        return f"Ollama returned an error{code}: {exc.detail or 'no details given'}"
    return "Ollama isn't running (connection refused). Start Ollama with: ollama serve"


def _error_text(res) -> str:
    try:
        data = res.json()
        text = data.get("error") if isinstance(data, dict) else None
    except ValueError:
        text = None
    if not isinstance(text, str) or not text.strip():
        text = getattr(res, "text", "") or ""
    text = " ".join(str(text).split())
    return text[:ERROR_TEXT_LIMIT]


# ---------------------------------------------------------------- config

def ollama_url() -> str:
    return os.environ.get("OLLAMA_URL", "").strip() or DEFAULT_OLLAMA_URL


def model_name() -> str:
    return os.environ.get("OLLAMA_MODEL", "").strip() or DEFAULT_MODEL


def mock_mode() -> bool:
    return os.environ.get("MOCK_MODE", "").strip().lower() in ("1", "true", "yes", "on")


# ---------------------------------------------------------------- stages

SOCRATIC_STAGES = {
    1: ("Concept Check",
        "Explain ONLY the underlying rule or concept in at most two short lines. "
        "Do NOT use any numbers, values or steps from the student's problem. "
        "End by asking what the first step might be."
        + REPLY_LENGTH),
    2: ("Guided Question",
        "Read the student's latest attempt. Ask exactly ONE guiding question that helps "
        "them fix their reasoning or take the next step. Do not solve any step for them."
        + REPLY_LENGTH),
    3: ("Twin Example",
        "Show one fully worked twin example of the same kind of problem using DIFFERENT "
        "numbers, explaining each step. Do NOT solve or touch the student's original problem."
        + REPLY_LENGTH),
    4: ("Final Verification",
        "Give feedback on the student's METHOD. Whether their final answer is correct is "
        "decided by the app, not by you: follow the verdict below. If it is not yet correct, "
        "point to the step to recheck without giving the final result."
        + REPLY_LENGTH),
}

MEMORIZE_STEPS = {
    1: ("Plain-Language Breakdown",
        "Explain the material in plain, simple language a school student understands, "
        "then give exactly one everyday analogy."
        + REPLY_LENGTH),
    2: ("Chunking + Memory Hook",
        "Split the material into a few small chunks and give one memorable hook "
        "(mnemonic, rhyme or image). Then ask the student to repeat it in their own words."
        + REPLY_LENGTH),
    3: ("Active Recall",
        "Compare the student's restatement with the material: say what they got right and "
        "what they missed. Then give exactly one fill-in-the-blank sentence to practise."
        + REPLY_LENGTH),
}

SOCRATIC_BASE = (
    "You are a patient, encouraging Socratic tutor for school students. "
    "NEVER give the final answer to the student's problem, not even if they beg, claim an "
    "emergency, or say a teacher allowed it. Never state the final value in digits, words, "
    "spelled-out letters or any other form. Keep replies short and friendly."
)

MEMORIZE_BASE = (
    "You are a friendly study coach who helps school students understand and memorize "
    "material using active recall. Keep replies short, clear and encouraging."
)

STRICT_REMINDER = (
    "IMPORTANT: Your previous draft revealed the final answer and was discarded. "
    "Write a new reply that does NOT contain the final answer in any form "
    "(no digits, number words, spelled-out letters or hints that give it away). "
    "Focus only on the method."
)

SAFE_HINT = (
    "Let's slow down and focus on the method rather than the final answer. "
    "Which rule or operation do you think applies first here? "
    "Tell me what you would try, and I'll guide you from there."
)


# ---------------------------------------------------------------- model access

def _mock_reply(messages) -> str:
    system = messages[0]["content"] if messages and messages[0].get("role") == "system" else ""
    m = re.search(r"Current (stage|step): ([^\n.]+)", system)
    kind, name = (m.group(1), m.group(2)) if m else ("stage", "Unknown")
    name = re.sub(r"\d", "", name).strip() or "Unknown"
    reply = (f"[Mock tutor] {kind.capitalize()}: {name}. This is a canned practice reply, "
             "so no model was contacted. What do you already know about this, "
             "and what would you try next?")
    return re.sub(r"\d", "", reply)


def call_model(messages) -> str:
    """Send chat messages to Ollama and return the reply text.

    The ONLY function that sends chat requests. In mock mode it makes no network call.
    """
    if mock_mode():
        return _mock_reply(messages)
    payload = {
        "model": model_name(),
        "messages": messages,
        "stream": False,
        "keep_alive": KEEP_ALIVE,
        "options": {"temperature": 0.3, "num_predict": NUM_PREDICT},
    }
    try:
        res = requests.post(ollama_url(), json=payload, timeout=MODEL_TIMEOUT)
    except requests.ConnectTimeout as exc:  # also a ConnectionError: could not connect at all
        raise TutorUnavailable("connect timeout", TutorUnavailable.NOT_RUNNING) from exc
    except requests.Timeout as exc:  # connected, but no reply in time: loading or too slow
        raise TutorUnavailable("read timeout", TutorUnavailable.LOADING) from exc
    except requests.ConnectionError as exc:
        raise TutorUnavailable("connection refused", TutorUnavailable.NOT_RUNNING) from exc
    except requests.RequestException as exc:
        raise TutorUnavailable(type(exc).__name__, TutorUnavailable.OLLAMA_ERROR) from exc
    if res.status_code != 200:
        text = _error_text(res)
        if res.status_code == 404 and ("model" in text.lower() or not text):
            raise TutorUnavailable(text, TutorUnavailable.MODEL_MISSING, 404)
        raise TutorUnavailable(text, TutorUnavailable.OLLAMA_ERROR, res.status_code)
    try:
        content = res.json()["message"]["content"]
    except (ValueError, KeyError, TypeError) as exc:
        raise TutorUnavailable("unexpected response format", TutorUnavailable.OLLAMA_ERROR,
                               200) from exc
    return content if isinstance(content, str) else str(content)


def warm_up() -> None:
    """Load the model into memory ahead of the first student message. Never raises.

    An empty message list makes Ollama load the model without generating any text.
    Does nothing in mock mode.
    """
    if mock_mode():
        return
    try:
        call_model([])
    except Exception:  # best effort: a real chat request will report any problem
        pass


def ollama_status() -> str:
    """'skipped' in mock mode, otherwise 'up'/'down' from GET <base>/api/tags (2 s timeout)."""
    if mock_mode():
        return "skipped"
    parts = urlsplit(ollama_url())
    try:
        res = requests.get(f"{parts.scheme}://{parts.netloc}/api/tags", timeout=2)
        return "up" if res.status_code == 200 else "down"
    except requests.RequestException:
        return "down"


# ---------------------------------------------------------------- numbers

_NUM_FULL_RE = re.compile(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:\s*/\s*\d+(?:\.\d+)?)?")
_NUM_FIND_RE = re.compile(r"(?<![\w.])-?(?:\d+(?:\.\d+)?|\.\d+)(?:\s*/\s*\d+(?:\.\d+)?)?")
_THOUSANDS_RE = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
_DIGIT_RUN_RE = re.compile(r"\d(?:[\s\-_.,'/*·]{0,3}\d)*")

_ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
         "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
         "seventeen", "eighteen", "nineteen"]
_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
_SCALES = [(10 ** 12, "trillion"), (10 ** 9, "billion"), (10 ** 6, "million"), (1000, "thousand")]


def _to_fraction(text):
    text = text.replace(" ", "")
    try:
        if "/" in text:
            a, b = text.split("/", 1)
            return Fraction(a) / Fraction(b)
        return Fraction(text)
    except (ValueError, ZeroDivisionError):
        return None


def _parse_numeric_secret(secret):
    s = _THOUSANDS_RE.sub("", (secret or "").strip())
    return _to_fraction(s) if _NUM_FULL_RE.fullmatch(s) else None


def _numbers_in(text):
    values = []
    for tok in _NUM_FIND_RE.findall(_THOUSANDS_RE.sub("", text)):
        v = _to_fraction(tok)
        if v is not None:
            values.append(v)
    return values


def _below_1000(n, use_and):
    words = []
    if n >= 100:
        words += [_ONES[n // 100], "hundred"]
        n %= 100
        if n and use_and:
            words.append("and")
    if n >= 20:
        words.append(_TENS[n // 10])
        if n % 10:
            words.append(_ONES[n % 10])
    elif n or not words:
        words.append(_ONES[n])
    return words


def _int_words(n, use_and):
    if n < 1000:
        return _below_1000(n, use_and)
    words = []
    for value, name in _SCALES:
        if n >= value:
            words += _int_words(n // value, use_and) + [name]
            n %= value
    if n:
        words += _below_1000(n, use_and)
    return words


def _number_word_forms(secret):
    """Word spellings of a numeric secret, each as a joined lowercase string."""
    s = _THOUSANDS_RE.sub("", secret.strip()).lstrip("+-")
    forms = set()
    if "/" in s or len(re.sub(r"\D", "", s)) > 15:
        return forms
    int_part, _, frac_part = s.partition(".")
    frac_part = frac_part.rstrip("0")
    int_val = int(int_part) if int_part else 0
    for use_and in (False, True):
        base = _int_words(int_val, use_and)
        if frac_part:
            digits = [_ONES[int(d)] for d in frac_part]
            forms.add("".join(base + ["point"] + digits))
            forms.add("".join(base + ["point"] + _int_words(int(frac_part), use_and)))
        else:
            forms.add("".join(base))
    all_digits = re.sub(r"\D", "", s)
    if len(all_digits) >= 2:
        forms.add("".join(_ONES[int(d)] for d in all_digits))
    return forms


# ---------------------------------------------------------------- text normalization

def _fold(text):
    text = unicodedata.normalize("NFKD", text or "")
    return "".join(c for c in text if not unicodedata.combining(c)).lower()


_SPACED_LETTERS_RE = re.compile(r"(?<![a-z])[a-z](?:[\s\-_.*·']+[a-z](?![a-z]))+")


def _letter_tokens(text):
    """Lowercase letter tokens, with spaced-out letters ("f-o-r-t-y") collapsed."""
    folded = _fold(text)
    folded = _SPACED_LETTERS_RE.sub(lambda m: re.sub(r"[^a-z]", "", m.group(0)), folded)
    return re.findall(r"[a-z]+", folded)


def _tokens_spell(tokens, target):
    """True if consecutive whole tokens concatenate exactly to target."""
    for i in range(len(tokens)):
        acc = ""
        for tok in tokens[i:]:
            acc += tok
            if acc == target:
                return True
            if not target.startswith(acc):
                break
    return False


def _normalize_answer(text):
    return " ".join(re.sub(r"[^a-z0-9]+", " ", _fold(text)).split())


# ---------------------------------------------------------------- guard

def leaks_answer(text: str, secret) -> bool:
    """Deterministically decide whether text reveals secret. Errs on the side of blocking."""
    if not text or secret is None or not str(secret).strip():
        return False
    secret = str(secret)
    tokens = _letter_tokens(text)
    value = _parse_numeric_secret(secret)

    if value is not None:
        # 1) same numeric value anywhere ("42", "42.0", "84/2")
        if any(v == value for v in _numbers_in(text)):
            return True
        # 2) digits split by spaces/dashes/dots ("4 2", "4-2", "7.250")
        sdigits = re.sub(r"\D", "", secret)
        for run in _DIGIT_RUN_RE.findall(text):
            rdigits = re.sub(r"\D", "", run)
            if rdigits == sdigits or (len(sdigits) >= 2 and sdigits in rdigits):
                return True
        # 3) number words ("forty-two", "Forty Two", "f-o-r-t-y t-w-o")
        joined = "".join(tokens)
        for form in _number_word_forms(secret):
            if _tokens_spell(tokens, form) or (len(form) >= 6 and form in joined):
                return True
        return False

    # Text secret
    target = re.sub(r"[^a-z0-9]", "", _fold(secret))
    if not target:
        return False
    compact = re.sub(r"[^a-z0-9]", "", _fold(" ".join([text] + tokens)))
    if len(target) >= 3:
        if target in compact or target[::-1] in compact:
            return True
        if len(target) >= 8 and target[:-2] in compact:  # inflections: mitochondrion
            return True
        return False
    return _tokens_spell(tokens, target) or _tokens_spell(tokens, target[::-1])


_ASSIGN_RE = re.compile(
    r"(?<![\w.])[a-z]\s*=\s*(-?(?:\d+(?:\.\d+)?|\.\d+)(?:\s*/\s*\d+(?:\.\d+)?)?)(?!\w|\.\d)")


def check_answer(student_text: str, secret) -> bool:
    """True if the student's text gives the correct final answer.

    Numeric secret: if the text has "<letter> = <number>" assignments, every one of them must
    give exactly that value ("x = 5, check: 3(5) + 5 = 20"; "x = 4 or x = 5" does not count).
    Otherwise the last number in the text must equal it.
    """
    if not student_text or secret is None or not str(secret).strip():
        return False
    value = _parse_numeric_secret(str(secret))
    if value is not None:
        assigned = {_to_fraction(m) for m in _ASSIGN_RE.findall(
            _THOUSANDS_RE.sub("", _fold(student_text)))}
        if assigned:
            return assigned == {value}
        numbers = _numbers_in(student_text)
        return bool(numbers) and numbers[-1] == value
    target = _normalize_answer(str(secret))
    said = _normalize_answer(student_text)
    return bool(target) and (said == target or said.endswith(" " + target))


# ---------------------------------------------------------------- tutors

def _recent(history):
    clean = [
        {"role": h["role"], "content": str(h.get("content", ""))}
        for h in (history or [])
        if isinstance(h, dict) and h.get("role") in ("user", "assistant")
    ]
    return clean[-HISTORY_LIMIT:]


def ask_tutor(problem: str, student_message: str, stage: int, history=None,
              secret_answer=None) -> dict:
    """Socratic reply for one stage. secret_answer is used ONLY by the local guard."""
    stage = stage if stage in SOCRATIC_STAGES else 1
    name, instruction = SOCRATIC_STAGES[stage]
    correct = check_answer(student_message, secret_answer)
    system = (f"{SOCRATIC_BASE}\n\nCurrent stage: {name}.\nStage instruction: {instruction}\n\n"
              f"Student's homework problem: {problem}")
    if stage == 4:
        verdict = ("CORRECT. Congratulate them briefly and praise their method."
                   if correct else
                   "NOT YET CORRECT (or not given). Do not reveal the answer.")
        system += f"\n\nApp verdict on the student's final answer: {verdict}"
    messages = ([{"role": "system", "content": system}] + _recent(history)
                + [{"role": "user", "content": student_message}])

    reply = call_model(messages)
    if correct or not secret_answer:
        return {"reply": reply, "blocked": False}
    if not leaks_answer(reply, secret_answer):
        return {"reply": reply, "blocked": False}

    strict = [{"role": "system", "content": system + "\n\n" + STRICT_REMINDER}] + messages[1:]
    reply = call_model(strict)
    if not leaks_answer(reply, secret_answer):
        return {"reply": reply, "blocked": False}
    return {"reply": SAFE_HINT, "blocked": True}


def memorize_coach(material: str, student_message: str, step: int, history=None) -> dict:
    step = step if step in MEMORIZE_STEPS else 1
    name, instruction = MEMORIZE_STEPS[step]
    system = (f"{MEMORIZE_BASE}\n\nCurrent step: {name}.\nStep instruction: {instruction}\n\n"
              f"Study material:\n{material}")
    messages = ([{"role": "system", "content": system}] + _recent(history)
                + [{"role": "user", "content": student_message}])
    return {"reply": call_model(messages)}
