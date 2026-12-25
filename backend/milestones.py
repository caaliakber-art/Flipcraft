"""The few moments in a library's life worth calling its owners back for.

Each ladder has wide steps, so a small audience hears of real progress and a large one isn't
told about every reader. A milestone is announced once and never taken back."""
from typing import List, Optional

READERS = (25, 50, 100, 250, 500, 1000, 2500, 5000, 10000)
REGISTERED = (10, 25, 50, 100, 250, 500, 1000, 2500)
RETURNING = (10, 25, 50, 100, 250, 500, 1000)
FINISHED = (10, 25, 50, 100, 250, 500, 1000)
QUESTIONS = (25, 100, 250, 500, 1000)
BEST_FROM = 10  # an issue has to beat one that at least this many people read


def facts(visits: dict, registered: int, questions: int, monthly: List[dict]) -> dict:
    """visits: {issue id: its visitor rows}; monthly: the monthly issues, newest first, each
    with flipbook_id, label, readers and finished."""
    seen: dict = {}
    for rows in visits.values():
        for v in rows:
            seen[v["visitor"]] = seen.get(v["visitor"], 0) + 1
    return {"readers": len(seen), "returning": sum(1 for n in seen.values() if n > 1), "registered": registered,
            "questions": questions, "monthly": monthly}


def ladders(f: dict) -> List[tuple]:
    """(key, steps, where it stands now, the words for a step)"""
    out = [("readers", READERS, f["readers"], lambda n: f"{n:,} people have read the Communique"),
           ("returning", RETURNING, f["returning"], lambda n: f"{n:,} readers have come back for another issue"),
           ("registered", REGISTERED, f["registered"], lambda n: f"{n:,} registered readers"),
           ("questions", QUESTIONS, f["questions"], lambda n: f"{n:,} questions put to Ask SDU")]
    if f["monthly"]:
        it = f["monthly"][0]
        out.append((f"finished:{it['flipbook_id']}", FINISHED, it["finished"], lambda n: f"{n:,} readers finished the {it['label']} issue"))
    return out


def reached(f: dict) -> List[dict]:
    """Every milestone reached so far, a ladder's highest step marked `top`."""
    out = []
    for key, steps, now, words in ladders(f):
        hit = [n for n in steps if now >= n]
        out += [{"key": f"{key}:{n}", "title": words(n), "top": n == hit[-1]} for n in hit]
    if len(f["monthly"]) > 1:
        it, best = f["monthly"][0], max(f["monthly"][1:], key=lambda i: i["readers"])
        if best["readers"] >= BEST_FROM and it["readers"] > best["readers"]:
            out.append({"key": f"best:{it['flipbook_id']}", "title": f"{it['label']} is now the best-read issue, ahead of {best['label']}", "top": True})
    return out


def coming(f: dict) -> Optional[dict]:
    """The next milestone closest to being reached."""
    out = []
    for _, steps, now, words in ladders(f):
        step = next((n for n in steps if now < n), None)
        if step and now:
            out.append({"title": words(step), "now": now, "target": step})
    return max(out, key=lambda x: x["now"] / x["target"], default=None)
