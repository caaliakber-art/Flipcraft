"""What each reader follows: topics they chose, their industry, and topics they keep
coming back to in what they read and ask. Used to put the right updates first for them.

Topic names follow the library page's own topic rules (frontend Library.jsx, TOPIC_RULES),
so "Companies Act", "MCA" and "Corporate Law" all count as Corporate Law here too."""
import re
from typing import Dict, Iterable, List, Optional

RULES = [
    ("Income Tax", re.compile(r"income.?tax|direct tax|\btds\b", re.I)),
    ("GST", re.compile(r"goods and services|\bgst", re.I)),
    ("Customs", re.compile(r"customs", re.I)),
    ("Foreign Trade", re.compile(r"foreign trade|\bftp\b", re.I)),
    ("FEMA", re.compile(r"\bfema\b", re.I)),
    ("Corporate Law", re.compile(r"compan(y|ies)|corporate|\bmca\b|\bllp\b", re.I)),
    ("SEBI", re.compile(r"\bsebi\b", re.I)),
]

INDUSTRIES = [
    "Banking and NBFC",
    "Manufacturing",
    "IT and IT-enabled services",
    "Trading and distribution",
    "Real estate and construction",
    "Mining and metals",
    "Energy and power",
    "Infrastructure and logistics",
    "Healthcare and pharma",
    "Retail and consumer goods",
    "Hospitality and travel",
    "Automobile and auto components",
    "Agriculture and food processing",
    "Textiles and apparel",
    "Chemicals and petrochemicals",
    "Media, telecom and entertainment",
    "Education",
    "Exporters and importers",
    "Startups and funded companies",
    "Funds and investment",
    "Insurance",
    "Not-for-profit",
    "Individuals and family offices",
    "Other",
]
MAX_INDUSTRIES = 3


def clean_industries(values) -> List[str]:
    """Up to three known industries, in the order picked, without "Other" next to real ones."""
    out = list(dict.fromkeys(v for v in (values or []) if v in INDUSTRIES))
    if len(out) > 1:
        out = [v for v in out if v != "Other"]
    return out[:MAX_INDUSTRIES]


def industries_of(sub: dict) -> List[str]:
    """A reader's industries; older records hold just one, under "industry"."""
    got = clean_industries(sub.get("industries") or [])
    return got or clean_industries([sub.get("industry", "")])


_SMALL = {"and", "of", "the", "on", "for", "in"}


def _singular(w: str) -> str:
    if len(w) > 3 and re.search(r"[^su]s$", w, re.I) and not re.search(r"(ss|us|is)$", w, re.I):
        return w[:-1]
    return w


def label(text: str) -> str:
    """One spelling per heading, as the library page writes it."""
    words = re.sub(r"[^A-Za-z0-9 ]+", " ", (text or "").replace("&", " and ")).split()
    out = []
    for i, w in enumerate(words):
        if w == w.upper() and len(w) > 1:
            out.append(w)
        elif i and w.lower() in _SMALL:
            out.append(w.lower())
        else:
            s = _singular(w.lower())
            out.append(s[:1].upper() + s[1:])
    return " ".join(out)


def topic_of_section(section: str) -> Optional[str]:
    for name, rx in RULES:
        if rx.search(section or ""):
            return name
    if re.match(r"^[A-Za-z]", section or "") and len(section) < 28:
        return label(section)
    return None


def topics_in(text: str) -> List[str]:
    """Known topics a question mentions."""
    return [name for name, rx in RULES if rx.search(text or "")]


def clean_topic(t: str) -> str:
    """A topic as a reader picked it, folded onto the known names where it is one of them."""
    t = (t or "").strip()[:60]
    hit = topics_in(t)
    return hit[0] if len(hit) == 1 else label(t)


def page_topics(toc: list) -> Dict[int, str]:
    """Page number -> topic, from the issue's contents page."""
    out: Dict[int, str] = {}
    for s in toc or []:
        t = topic_of_section(s.get("section", ""))
        if not t:
            continue
        for h in s.get("items", []):
            p = h.get("page")
            if isinstance(p, int) and p not in out:
                out[p] = t
    return out


def learned(reads: Iterable[dict], tocs: Dict[str, list], questions: Iterable[str]) -> Dict[str, float]:
    """A score per topic from what the reader opened and asked: a page read counts 1,
    a question 3, since asking shows a sharper need than leafing through."""
    score: Dict[str, float] = {}
    for r in reads:
        pt = page_topics(tocs.get(r.get("flipbook_id"), []))
        if not pt:
            continue
        for p in r.get("pages", []) or []:
            # a page belongs to the section that starts on it or most recently before it
            starts = [k for k in pt if k <= p]
            if starts:
                t = pt[max(starts)]
                score[t] = score.get(t, 0) + 1
    for q in questions:
        for t in topics_in(q):
            score[t] = score.get(t, 0) + 3
    return score


def top_learned(score: Dict[str, float], chosen: List[str], n: int = 4, floor: float = 3) -> List[str]:
    """The topics a reader keeps returning to that they haven't already picked."""
    have = {c.lower() for c in chosen}
    ranked = sorted(((v, k) for k, v in score.items() if k.lower() not in have and v >= floor), reverse=True)
    return [k for _, k in ranked[:n]]


def industry_note(industry) -> str:
    """The line added to Ask's instructions for a reader in known industries (one name or a list)."""
    names = [i for i in clean_industries(industry if isinstance(industry, list) else [industry]) if i != "Other"]
    if not names:
        return ""
    sector = " and ".join(n.lower() for n in names)
    return (f"\n13. The reader works in {sector}. Where the sources allow, point out what matters most "
            f"for a business in that sector, in one short sentence at the end. Never invent sector rules that the "
            f"sources don't state, and don't mention that you know their sector unless it helps the answer.")
