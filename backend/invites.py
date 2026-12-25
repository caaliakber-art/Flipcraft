"""Reading by invitation: codes, who may read, and the small badges for SDU colleagues.

A library is open as before until its owner switches invitations on. From then on it opens for
the people who were already in, for anyone who joins with a code, and for the team. Each code
works once. A colleague who joins gets codes of their own to pass on; the leadership group gets
more. Codes not used in time go back to the owner, who can give them to someone keener.

Expiry is worked out from the settings each time, never stored: the clock starts when the code
is made or when invitations are switched on, whichever is later, so codes can be prepared
before a launch.
"""
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

ABC = "23456789ABCDEFGHJKMNPQRSTUVWXYZ"  # no 0/O, 1/I/L: codes are read out and typed
DEFAULTS = {"leader": 3, "joiner": 2, "days": 7, "spare": 20, "colleagues_only": True, "keep": "all"}
GUEST_DAYS = 30     # a personal invitation to a client waits longer than a colleague's code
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
    days = GUEST_DAYS if inv.get("kind") == "guest" else settings(lib)["days"]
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
