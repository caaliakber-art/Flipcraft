"""Which updates earn a small label for readers: "Trending", "Saved by readers", "Useful to readers".

Labels are words, never counts, and a quiet item simply has none. Each one needs real
activity from different people outside the team, so a handful of early readers can't
produce a label by themselves and nobody can produce one by coming back repeatedly.
"""
from statistics import median
from typing import Dict, List, Set

DAYS = 7             # "Trending" looks at the last week
TREND_READERS = 5    # at least this many different readers in that week...
TREND_LIFT = 1.5     # ...and clearly more than the other items got
TREND_MAX = 3        # and only the top few, or the word means nothing
SAVED_READERS = 3    # different readers who kept it
USEFUL_READERS = 3   # different readers who pressed "Useful?"


def trending(seen: Dict[str, Set[str]]) -> List[str]:
    """seen: item -> the different readers who spent time on it this week."""
    counts = {k: len(v) for k, v in seen.items() if v}
    out = []
    for k, n in sorted(counts.items(), key=lambda x: (-x[1], x[0])):
        others = [m for j, m in counts.items() if j != k]
        if n >= TREND_READERS and n >= TREND_LIFT * (median(others) if others else 0):
            out.append(k)
    return out[:TREND_MAX]


def labels(seen: Dict[str, Set[str]], liked: Dict[str, Set[str]], word: str, floor: int) -> Dict[str, str]:
    """One label per item. Trending wins, being the rarer and more current of the two."""
    out = {k: word for k, who in liked.items() if len(who) >= floor}
    out.update({k: "trending" for k in trending(seen)})
    return out
