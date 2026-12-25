"""Reading by invitation: codes, who may read, and the small badges for SDU colleagues.

A library is open as before until its owner switches invitations on. From then on it opens for
the people who were already in, for anyone who joins with a code, and for the team. Each code
works once. A colleague who joins gets codes of their own to pass on; the leadership group gets
more. Codes not used in time go back to the owner, who can give them to someone keener.
The leadership group is named by the owner: each gets a personal link that asks only for a password.

Expiry is worked out from the settings each time, never stored: the clock starts when the code
is made or when invitations are switched on, whichever is later, so codes can be prepared
before a launch.
"""
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

ABC = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"  # no 0/O, 1/I/L: codes are read out and typed
DEFAULTS = {"leader": 3, "joiner": 2, "days": 7, "spare": 20, "colleagues_only": True, "keep": "all",
            "ask": 10, "ask_personal": 50}  # Ask questions a month: every reader, and Personal edition readers
GUEST_DAYS = 30     # a personal invitation to a client waits longer than a colleague's code
LEAD_DAYS = 60      # a leader's link to set a password
GUEST_DEVICES = 3   # and opens on their phone and laptop too

EARLY_DAYS = 30     # "Early member": joined within a month of invitations opening
CONNECTOR_MIN = 2   # "Connector": this many people joined with their codes
HELPFUL_MIN = 3     # "Helpful voice": this many different people marked their comments helpful


def settings(lib: dict) -> dict:
    return {**DEFAULTS, **(lib.get("invites") or {})}


def new_code() -> str:
    return "".join(secrets.choice(ABC) for _ in range(8))


def tidy(code: str) -> str:
    """What someone typed, as stored: 'sdu 7k4p-9xqm' and '7K4P9XQM' are the same code."""
    c = re.sub(r"[^A-Z0-9]", "", (code or "").upper())
    return c[3:] if len(c) == 11 and c.startswith("SDU") else c


def pretty(code: str) -> str:
    return f"SDU-{code[:4]}-{code[4:]}"


def _dt(iso: Optional[str]) -> datetime:
    try:
        d = datetime.fromisoformat(iso or "")
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except ValueError:
        return datetime(1970, 1, 1, tzinfo=timezone.utc)


def expires(inv: dict, lib: dict) -> Optional[datetime]:
    if not lib.get("invite_only"):
        return None
    days = {"guest": GUEST_DAYS, "lead": LEAD_DAYS}.get(inv.get("kind")) or settings(lib)["days"]
    return max(_dt(inv["created_at"]), _dt(lib.get("invite_since"))) + timedelta(days=days)


def state(inv: dict, lib: dict, now: Optional[datetime] = None) -> str:
    if inv.get("revoked"):
        return "withdrawn"
    if inv.get("used_by"):
        return "used"
    end = expires(inv, lib)
    return "expired" if end and (now or datetime.now(timezone.utc)) >= end else "open"


def may_read(lib: dict, sub: Optional[dict], own: bool = True) -> bool:
    """Whether a reader is in. `own` is False for someone recognised only by a typed or mailed
    address: enough for a reader who never set a password, never enough to pass for one who did."""
    if not lib.get("invite_only"):
        return True
    if not sub or sub.get("access_off") or (not own and sub.get("password_hash")):
        return False
    if sub.get("invited_at"):
        return True
    before = _dt(sub.get("created_at")) < _dt(lib.get("invite_since"))
    return before and (settings(lib)["keep"] == "all" or bool(sub.get("password_hash")))


def spare_left(lib: dict, rows: List[dict]) -> Dict[str, int]:
    """The owner's codes: the spare ones, plus colleagues' codes that ran out unused."""
    back = sum(1 for r in rows if r["kind"] == "member" and state(r, lib) == "expired")
    out = sum(1 for r in rows if r["kind"] == "spare" and state(r, lib) in ("open", "used"))
    return {"left": max(0, settings(lib)["spare"] + back - out), "back": back}


IST = timezone(timedelta(hours=5, minutes=30))
EMAIL = re.compile(r"[\w.+'-]+@[\w-]+(?:\.[\w-]+)+")


def ask_window(lib: dict, now: Optional[datetime] = None) -> tuple:
    """Since when this month's questions count (India time, and never before invitations were
    switched on), and the day the next month's open."""
    now = (now or datetime.now(timezone.utc)).astimezone(IST)
    start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    following = (start + timedelta(days=32)).replace(day=1)
    return max(start, _dt(lib.get("invite_since"))).astimezone(timezone.utc).isoformat(), following


def ask_allowance(lib: dict, sub: dict) -> int:
    return settings(lib)["ask_personal" if sub.get("personal") else "ask"]


def read_people(text: str) -> tuple:
    """Names and emails out of a pasted list: 'Meera Rao, meera@x.com' a line, columns copied
    from Excel, or addresses copied from Outlook. Returns (name, email) pairs and the lines
    that had no email."""
    people, lost = {}, []
    for line in re.split(r"[\n;]+", text):
        found = list(EMAIL.finditer(line))
        if not found and line.strip(" ,\t\r"):
            lost.append(line.strip()[:80])
        end = 0
        for m in found:
            name = line[end:m.start()] or (line[m.end():] if len(found) == 1 else "")
            end = m.end()
            name = " ".join(re.sub(r"[<>()\[\]\",|\t:]+", " ", re.sub(r"^\s*\d+[.)\s]", "", name)).split()).strip(" -")
            email = m.group().lower().strip("'")
            people[email] = name or re.sub(r"[._-]+", " ", email.split("@")[0]).title()
    return [(n, e) for e, n in people.items()], lost


def badges(lib: dict, sub: dict, joined: int, helpful: int) -> List[str]:
    out = []
    since = lib.get("invite_since")
    if since:
        at = _dt(sub.get("invited_at") or sub.get("created_at"))
        if at < _dt(since) + timedelta(days=EARLY_DAYS):
            out.append("Early member")
    if joined >= CONNECTOR_MIN:
        out.append("Connector")
    if helpful >= HELPFUL_MIN:
        out.append("Helpful voice")
    return out
