import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useParams, useSearchParams } from "react-router-dom";
import { AlignLeft, Building2, Factory, HeartPulse, Landmark, List, Monitor, Pickaxe, Volume2, VolumeX, ArrowLeft, Headphones, Pause, Play, BookOpen, Check, ChevronLeft, ChevronRight, Download, Sparkles, SlidersHorizontal, Bookmark, BookmarkCheck, StickyNote, NotebookPen, Smartphone, SquarePlay, Trash2, Highlighter, Library as LibraryIcon, MessageSquare, MessageSquarePlus, Users, Globe2, ShieldCheck, Lock as LockIcon, Reply, Repeat2, Award, Link2, ListTree, Loader2, Mail, MailPlus, Newspaper, Bell, Search, SearchCheck, Send, Share2, ThumbsUp, TrendingUp, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import QRCode from "qrcode";
import { FlipBook } from "../components/viewer/FlipBook";
import { PageMarks, PlaceHint, SelectionBar, usePageSelect } from "../components/viewer/PageMarks";
import { norm } from "../lib/pageText";
import { ToolbarButton, ViewerToolbar } from "../components/viewer/ViewerToolbar";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "../components/ui/sheet";
import { InviteButton, InviteDoor, InvitePanel, InviteRow } from "../components/InviteDoor";
import { API, api, copyText, errMsg, fileUrl, getReaderToken, getToken, publicApi, pulse, loginFor, readAsStaff, setReaderToken, staffHeaders, track, visitorId } from "../lib/api";
import { playFlip } from "../lib/flipSound";
import { pushOff } from "../lib/push";
import { showIn } from "../lib/scroll";
import { ReaderNotify } from "../components/Notify";
import { ReplyBox } from "../components/ReplyBox";
import { LeaderCard, PERSONAL_NAME, ReaderHead, ReaderMark } from "../components/ReaderMark";
import { TagBox, Tagged, tagKeys } from "../components/TagBox";
import { DrawnTick } from "../components/DrawnTick";
import { nudgeIn, nudgeInvalid } from "../lib/nudge";

// a tiny tap of the phone's motor for a kept Spot or a changed tab (phones that support it)
const tick = (ms = 8) => { try { if (!reduceMotion()) navigator.vibrate?.(ms); } catch { /* not supported */ } };
const reduceMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const monthOf = (it) => (it?.label || "").split(" ")[0];
const yearOf = (it) => (it?.date || "").slice(0, 4) || (it?.label || "").split(" ").slice(-1)[0];
// Anything without an issue month (a one-off update, a note) is not a monthly issue.
const undated = (it) => !/^\d{4}-\d{2}$/.test(it?.date || "");
const headline = (it) => (undated(it) ? it?.label || "" : monthOf(it));
const issueName = (it) => (it?.special && !undated(it) ? `${it.kind}, ${it.label}` : it?.label || "");
const shortLabel = (it) => (it?.special ? (it.kind || "Special").replace(/\s*edition$/i, "") : `${monthOf(it).slice(0, 3)} ${yearOf(it).slice(2)}`);
const WIDE = 1280;
// contents-page headlines in reading order; the index is the "h" in single-update share links
/* While Ask SDU prepares an answer, a word from the firm's own working day shows, one at a time.
   Picked at random and not repeated until the whole set has been seen in this visit. */
const WAIT_WORDS = ["Spotting", "Diagnosing", "Unlocking", "Vouching", "Ticking and bolting", "Reconciling", "Footing the totals",
  "Reading the proviso", "Checking the circular", "Turning to the notification", "Weighing the exceptions", "Tracing to source",
  "Cross-referencing", "Checking the effective date", "Casting the columns", "Confirming the thresholds", "Following the amendment",
  "Reading the explanation", "Matching the schedule", "Noting the conditions"];
let waitLeft = [];
const nextWaitWord = () => {
  if (!waitLeft.length) waitLeft = [...WAIT_WORDS].sort(() => Math.random() - 0.5);
  return waitLeft.pop();
};
function WaitWord({ className = "" }) {
  const [w, setW] = useState(nextWaitWord);
  useEffect(() => { const t = setInterval(() => setW(nextWaitWord()), 1800); return () => clearInterval(t); }, []);
  return <span key={w} className={`lib-spot-in ${className}`} aria-live="polite" data-testid="wait-word">{w}…</span>;
}
const flatHeads = (it) => (it?.toc || []).flatMap((s) => s.items.map((h) => ({ title: h.title, section: s.section, page: h.page }))).map((h, idx) => ({ ...h, idx }));
const fmtDate = (iso) => { try { return new Date(iso + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); } catch { return iso; } };
const upcoming = (it) => (it?.deadlines || []).filter((d) => d.date >= new Date().toISOString().slice(0, 10)).sort((a, b) => a.date.localeCompare(b.date));
function downloadIcs(events, filename, link) {
  const esc = (v) => String(v).replace(/[\\;,]/g, (c) => "\\" + c).replace(/\n/g, "\\n");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const day = (iso, plus = 0) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + plus); return d.toISOString().slice(0, 10).replace(/-/g, ""); };
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//FlipCraft//Library//EN", "CALSCALE:GREGORIAN"];
  events.forEach((e, i) => lines.push("BEGIN:VEVENT", `UID:${Date.now()}-${i}@flipcraft`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${day(e.date)}`, `DTEND;VALUE=DATE:${day(e.date, 1)}`,
    `SUMMARY:${esc(e.title)}`, `DESCRIPTION:${esc(e.note || "")}`, `URL:${link}`, "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${esc(e.title)}`, "TRIGGER:-P3D", "END:VALARM", "END:VEVENT"));
  lines.push("END:VCALENDAR");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([lines.join("\r\n") + "\r\n"], { type: "text/calendar" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
// Calendar links that open the reader's own calendar with the event filled in, instead of
// downloading a file. The .ics file stays as the option for Apple Calendar and others.
const ymd = (iso, plus = 0) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + plus); return d.toISOString().slice(0, 10); };
const googleCal = (e) => `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(e.title)}&dates=${ymd(e.date).replace(/-/g, "")}/${ymd(e.date, 1).replace(/-/g, "")}&details=${encodeURIComponent(e.note || "")}`;
const outlookCal = (e, office) => `https://outlook.${office ? "office" : "live"}.com/calendar/0/deeplink/compose?path=%2Fcalendar%2Faction%2Fcompose&rru=addevent&allday=true&subject=${encodeURIComponent(e.title)}&startdt=${ymd(e.date)}&enddt=${ymd(e.date, 1)}&body=${encodeURIComponent(e.note || "")}`;
const isApple = () => /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);

function CalendarMenu({ events, label, file, link, className = "", testid }) {
  const [open, setOpen] = useState(null); // where to draw the menu, or null
  const ref = useRef(null);
  const menu = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!ref.current?.contains(e.target) && !menu.current?.contains(e.target)) setOpen(null); };
    const close = () => setOpen(null);
    document.addEventListener("pointerdown", away); window.addEventListener("resize", close); document.addEventListener("scroll", close, true);
    return () => { document.removeEventListener("pointerdown", away); window.removeEventListener("resize", close); document.removeEventListener("scroll", close, true); };
  }, [open]);
  const toggle = () => {
    if (open) return setOpen(null);
    const r = ref.current.getBoundingClientRect();
    const h = 190, w = 240;
    const up = r.bottom + h > window.innerHeight - 8;
    setOpen({ left: Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w)), top: up ? r.top - h - 6 : r.bottom + 6 });
  };
  const one = events.length === 1 ? events[0] : null;
  const opts = [
    ...(one ? [["Google Calendar", googleCal(one)], ["Outlook (work or school)", outlookCal(one, true)], ["Outlook.com", outlookCal(one, false)]] : []),
    [isApple() ? "Apple Calendar" : one ? "Apple or other calendar (file)" : "Calendar file, all dates", null],
  ];
  return (
    <span ref={ref} className="relative inline-block">
      <button onClick={toggle} aria-expanded={!!open} className={className} data-testid={testid}>{label}</button>
      {open && createPortal(
        <span ref={menu} className="lib fixed z-[80] w-60 rounded-xl lib-solid p-1.5 block text-white" style={{ left: open.left, top: open.top, background: undefined }} role="menu" data-testid="cal-menu">
          {opts.map(([name, href]) => href ? (
            <a key={name} href={href} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(null)} role="menuitem" className="block px-3 py-2 rounded-lg text-[13.5px] text-white/85 hover:bg-white/10">{name}</a>
          ) : (
            <button key={name} onClick={() => { downloadIcs(events, file, link); setOpen(null); }} role="menuitem" className="w-full text-left px-3 py-2 rounded-lg text-[13.5px] text-white/85 hover:bg-white/10">{name}</button>
          ))}
        </span>, document.body)}
    </span>
  );
}
// where this visit came from: our share buttons tag links with ?via=, otherwise the referring site
function channelOf(via, embed) {
  if (via) return via;
  if (embed) return "website";
  let host = "";
  try { host = document.referrer ? new URL(document.referrer).hostname : ""; } catch { /* no referrer */ }
  if (!host || host === window.location.hostname) return "direct";
  if (/linkedin\.com|lnkd\.in/.test(host)) return "linkedin";
  if (/whatsapp/.test(host)) return "whatsapp";
  if (/google\.|bing\.|duckduckgo|yahoo\./.test(host)) return "search";
  if (/(^|\.)t\.co$|twitter|x\.com/.test(host)) return "x";
  if (/facebook|fb\.com/.test(host)) return "facebook";
  if (/mail|outlook/.test(host)) return "email";
  return "website";
}
const isWide = () => window.innerWidth >= WIDE;

/* Issues are fetched once and reused, and fetched early when a cover is hovered,
   so the opening animation never waits on the network. */
const bookCache = new Map();
function loadBook(id) {
  if (!bookCache.has(id)) {
    const p = publicApi.get(`/flipbooks/${id}`).then((r) => {
      r.data.pages.slice(0, 3).forEach((src) => { const im = new Image(); im.src = fileUrl(src); });
      return r.data;
    });
    p.catch(() => bookCache.delete(id));
    bookCache.set(id, p);
  }
  return bookCache.get(id);
}
const prefetch = (it) => { if (it?.flipbook_id) loadBook(it.flipbook_id).catch(() => {}); };

/* Topics come from each issue's contents page; the same subject is often written
   several ways ("FTP", "Foreign Trade Policy"), so known ones are folded together. */
const TOPIC_RULES = [
  ["Income Tax", /income.?tax|direct tax|\btds\b/i],
  ["GST", /goods and services|\bgst/i],
  ["Customs", /customs/i],
  ["Foreign Trade", /foreign trade|\bftp\b/i],
  ["FEMA", /\bfema\b/i],
  ["Corporate Law", /compan(y|ies)|corporate|\bmca\b|\bllp\b/i],
  ["SEBI", /\bsebi\b/i],
];
/* Any other heading becomes its own topic, written one way so that "Labour Laws",
   "labour law" and "Labour  Law" land in the same group. */
const singular = (w) => (w.length > 3 && /[^su]s$/i.test(w) && !/(ss|us|is)$/i.test(w) ? w.slice(0, -1) : w);
const topicLabel = (t) => t.replace(/&/g, " and ").replace(/[^A-Za-z0-9 ]+/g, " ").trim().split(/\s+/)
  .map((w, i) => (w === w.toUpperCase() && w.length > 1 ? w : i && /^(and|of|the|on|for|in)$/i.test(w) ? w.toLowerCase() : singular(w.toLowerCase()).replace(/^\w/, (c) => c.toUpperCase()))).join(" ");
function sectionTopic(section = "") {
  const rule = TOPIC_RULES.find(([, re]) => re.test(section));
  if (rule) return rule[0];
  return /^[A-Za-z]/.test(section) && section.length < 28 ? topicLabel(section) : null;
}
function topicsOf(it) {
  const out = new Set();
  (it.toc || []).forEach((s) => { const t = sectionTopic(s.section); if (t) out.add(t); });
  if (it.special) out.add("Special editions");
  return [...out];
}

/* ------------------------------------------------------------------ for you
   What a reader follows: the topics they picked, then the ones they keep coming back to.
   Everything below reads it from here, so a page with no profile behaves as before. */
const Mine = createContext({ topics: [], words: [], industry: "" });
const useMine = () => useContext(Mine);
const isMine = (mine, t) => !!t && mine.topics.some((m) => m.toLowerCase() === t.toLowerCase());
// The topic of a page: the contents section that starts on it or most recently before it.
function pageTopic(it, page) {
  if (page == null) return null;
  let best = null, at = -1;
  (it?.toc || []).forEach((s) => s.items.forEach((h) => { if (h.page != null && h.page <= page && h.page > at) { at = h.page; best = s.section; } }));
  return best == null ? null : sectionTopic(best);
}
// A line of text (a date, an audio chapter) about a known topic, else the topic of its page.
const textTopic = (it, text, page) => TOPIC_RULES.find(([, re]) => re.test(text || ""))?.[0] || pageTopic(it, page);
/* Updates on the reader's topics from the most recent issues, newest first, taking turns
   between topics so one busy topic doesn't crowd out the rest. */
function picksFor(items, mine, max = 8) {
  if (!mine.topics.length) return [];
  const recent = items.filter((i) => !undated(i)).slice(0, 4);
  const byTopic = new Map();
  recent.forEach((it) => flatHeads(it).forEach((h) => {
    const t = sectionTopic(h.section);
    if (h.page == null || !isMine(mine, t)) return;
    if (!byTopic.has(t)) byTopic.set(t, []);
    byTopic.get(t).push({ it, ...h, topic: t });
  }));
  const order = mine.topics.map((m) => [...byTopic.keys()].find((k) => k.toLowerCase() === m.toLowerCase())).filter(Boolean);
  const out = [], seen = new Map();
  for (let round = 0; out.length < max && order.some((t) => byTopic.get(t).length > round); round++)
    order.forEach((t) => {
      const x = byTopic.get(t)[round];
      if (!x) return;
      const key = `${x.it.flipbook_id}:${x.page}`;
      if (seen.has(key)) { const y = seen.get(key); if (!y.tags.includes(t)) y.tags.push(t); return; }
      if (out.length >= max) return;
      const y = { ...x, tags: [t] }; seen.set(key, y); out.push(y);
    });
  return out;
}

/* ------------------------------------------------------------------ tilt */
function useTilt(max = 9) {
  const target = useRef(null);
  const frame = useRef(0);
  const set = (x, y, on) => {
    const el = target.current;
    if (!el) return;
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      el.style.transform = on ? `rotateY(${(x - 0.5) * max * 2}deg) rotateX(${(0.5 - y) * max * 1.4}deg) translateZ(18px)` : "";
      el.style.setProperty("--gx", `${x * 100}%`);
      el.style.setProperty("--gy", `${y * 100}%`);
      el.style.setProperty("--go", on ? "1" : "0");
    });
  };
  const bind = {
    onPointerMove: (e) => {
      if (reduceMotion() || e.pointerType === "touch") return;
      const r = e.currentTarget.getBoundingClientRect();
      set((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, true);
    },
    onPointerLeave: () => set(0.5, 0.5, false),
  };
  return { target, bind };
}

function Cover({ src, aspect = 0.707, width, reflect = false, reflectClass = "", coverRef, className = "", eager = false }) {
  return (
    <div className={`relative ${className}`} style={{ width, aspectRatio: `${aspect}` }}>
      <div ref={coverRef} className="lib-cover w-full h-full">
        <img src={fileUrl(src)} alt="" draggable={false} loading={eager ? "eager" : "lazy"} />
        <span className="lib-glare" />
      </div>
      {reflect && <div className={`lib-reflect ${reflectClass}`} style={{ backgroundImage: `url(${fileUrl(src)})` }} aria-hidden="true" />}
    </div>
  );
}

/* ------------------------------------------------------------------ search */
function highlight(text, terms) {
  if (!terms?.length) return text;
  const esc = terms.filter(Boolean).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!esc.length) return text;
  const re = new RegExp(`(${esc.join("|")})`, "gi");
  return text.split(re).map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part));
}

// "Singhvi Dev & Unni LLP" -> "SDU"; used to name the assistant ("Ask SDU").
function shortName(name = "") {
  const skip = /^(llp|ltd|limited|pvt|private|inc|co|company|and|&|the|of)$/i;
  const words = name.replace(/[.,]/g, " ").split(/\s+/).filter((w) => w && !skip.test(w) && /^[A-Z]/.test(w));
  if (!words.length) return "";
  return words.length === 1 ? words[0] : words.map((w) => w[0]).join("").toUpperCase();
}

// The contents-page headline that sits on (or just before) a page.
function headlineAt(item, page) {
  const all = (item?.toc || []).flatMap((s) => s.items.map((h) => ({ ...h, section: s.section }))).filter((h) => h.page != null);
  if (!all.length) return null;
  const exact = all.find((h) => h.page === page);
  if (exact) return exact;
  const before = all.filter((h) => h.page < page).sort((a, b) => b.page - a.page)[0];
  return before && page - before.page <= 2 ? before : null;
}

function useSearch(slug, q) {
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setRes(null); setBusy(false); return; }
    setBusy(true);
    const t = setTimeout(() => {
      publicApi.get(`/public/libraries/${slug}/search`, { params: { q: term } })
        .then((r) => setRes(r.data)).catch(() => setRes({ results: [], terms: [], query: term })).finally(() => setBusy(false));
    }, 240);
    return () => clearTimeout(t);
  }, [q, slug]);
  return { res, busy };
}

function useSuggestions(lib) {
  return useMemo(() => {
    const counts = {};
    lib.items.forEach((it) => it.toc?.forEach((s) => { counts[s.section] = (counts[s.section] || 0) + s.items.length; }));
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([k]) => k).filter((k) => k.length < 24).slice(0, 5);
    return top.slice(0, 4);
  }, [lib]);
}

function groupHits(res, onlyIssue) {
  if (!res) return [];
  const list = onlyIssue ? res.results.filter((r) => r.flipbook_id === onlyIssue) : res.results;
  const by = new Map();
  list.forEach((r) => { if (!by.has(r.flipbook_id)) by.set(r.flipbook_id, []); by.get(r.flipbook_id).push(r); });
  return [...by.values()];
}

function HitGroup({ group, lib, terms, onOpen }) {
  const meta = lib.items.find((i) => i.flipbook_id === group[0].flipbook_id) || {};
  return (
    <section className="rounded-xl bg-white/[0.04] border border-white/[0.06] overflow-hidden lib-swap">
      <header className="flex items-center gap-3 px-3 pt-3 pb-2">
        <img src={fileUrl(meta.thumb)} alt="" className="w-8 rounded-[2px] shadow-md" />
        <div className="min-w-0">
          <div className="text-[14px] font-medium truncate">{issueName(meta)}</div>
          <div className="lib-cond text-[12px] text-white/45">{group.length} {group.length === 1 ? "match" : "matches"}</div>
        </div>
      </header>
      {group.slice(0, 4).map((r) => (
        <button key={r.page} onClick={() => onOpen(meta, r.page, terms)} className="w-full text-left px-3 py-2.5 hover:bg-white/[0.07] focus-visible:bg-white/[0.07] focus:outline-none transition-colors flex gap-3" data-testid={`search-hit-${r.flipbook_id}-${r.page}`}>
          <span className="lib-cond shrink-0 w-11 text-[12px] text-[color:var(--mist)] pt-0.5">Page {r.page + 1}</span>
          {r.locked
            ? <span className="text-[13.5px] leading-relaxed text-white/60 flex items-center gap-1.5" data-testid="search-hit-locked"><UserPlus className="w-3.5 h-3.5 shrink-0 text-[color:var(--mist)]" />Found in a past issue. Register free to read it, and every other issue.</span>
            : <span className="text-[13.5px] leading-relaxed text-white/80 line-clamp-3">{highlight(r.snippet, terms)}</span>}
        </button>
      ))}
    </section>
  );
}

/* ------------------------------------------------------------------ ask (AI answers)
   A question typed into search and sent with Enter gets an answer drawn only from
   the issues, with each point tied to the page it came from. */
const looksLikeQuestion = (q) => q.trim().split(/\s+/).length >= 3 || /\?\s*$/.test(q);

// The conversation follows the reader from the home search into the reader's side panel.
const askThreads = {};
const askedAgain = new Set(); // questions already sent again after registering
function useAsk(slug, current, about = null) {
  const [thread, setThreadState] = useState(() => askThreads[slug] || []);
  const setThread = useCallback((fn) => setThreadState((l) => { const next = typeof fn === "function" ? fn(l) : fn; askThreads[slug] = next; return next; }), [slug]);
  const busy = thread.some((t) => t.loading);
  const desk = useDesk();
  const ask = useCallback(async (question) => {
    const q = question.trim();
    if (q.length < 2 || busy) return;
    let history = thread.filter((t) => t.answer).slice(-3).map((t) => ({ q: t.q, a: t.answer }));
    // asked from a Spot: the Spot leads the conversation (and its issue comes first), but any question is fine
    if (about?.headline) history = [{ q: `About this update: ${about.headline}`.slice(0, 600), a: (about.brief || about.headline).slice(0, 2400) }, ...history].slice(-6);
    const id = Date.now();
    setThread((l) => [...l, { id, q, loading: true }]);
    try {
      const { data } = await publicApi.post(`/public/libraries/${slug}/ask`, { question: q, history, flipbook_id: about?.it?.flipbook_id || current?.flipbook_id || "" }, { headers: staffHeaders() });
      setThread((l) => l.map((t) => (t.id === id ? { ...t, loading: false, ...data } : t)));
    } catch (e) {
      const join = e?.response?.status === 401 && e.response.data?.detail === "ask_register";
      setThread((l) => l.map((t) => (t.id === id ? { ...t, loading: false, error: join ? "" : errMsg(e), join } : t)));
    }
  }, [slug, current, about, thread, busy, setThread]);
  // Someone who registers to get an answer gets it: their question is asked again, once.
  const waiting = thread[thread.length - 1]?.join ? thread[thread.length - 1] : null;
  useEffect(() => {
    if (!desk.ok || !waiting || askedAgain.has(waiting.id)) return;
    askedAgain.add(waiting.id);
    setThread((l) => l.filter((t) => t.id !== waiting.id));
    ask(waiting.q);
  }, [desk.ok, waiting, ask, setThread]);
  return { thread, ask, busy, reset: () => setThread([]) };
}

// "... from 1 October [2]." -> text with a small page button where each [n] sits.
function AnswerText({ text, sources, lib, onOpen, light = false }) {
  const byN = Object.fromEntries((sources || []).map((s) => [s.n, s]));
  const inline = (line, key) => line.split(/(\[\d+(?:\s*,\s*\d+)*\])/g).map((part, i) => {
    const m = part.match(/^\[(.+)\]$/);
    if (!m) return <span key={`${key}-${i}`}>{part}</span>;
    const ns = m[1].split(",").map((x) => parseInt(x, 10)).filter((n) => byN[n]);
    if (!ns.length) return null;
    return ns.map((n) => {
      const s = byN[n];
      const meta = lib.items.find((it) => it.flipbook_id === s.flipbook_id) || {};
      return (
        <button key={`${key}-${i}-${n}`} onClick={() => onOpen(meta, s.page)} title={`${issueName(meta) || s.label}, page ${s.page + 1}`}
          className={`lib-cite inline-flex items-center align-baseline mx-0.5 h-[18px] px-1.5 rounded-md text-[11px] font-medium transition-colors ${light ? "bg-[#dbe8f5] text-[#1d4f7c] hover:bg-[#1d4f7c] hover:text-white" : "bg-white/15 text-[color:var(--mist)] hover:bg-white hover:text-[color:var(--ink)]"}`}>{n}</button>
      );
    });
  });
  const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const bullets = lines.filter((l) => /^[-*•]\s+/.test(l));
  const prose = lines.filter((l) => !/^[-*•]\s+/.test(l));
  return (
    <div className={`text-[14.5px] leading-relaxed space-y-2 ${light ? "text-[#1b2a3a]" : "text-white/90"}`}>
      {prose.map((l, i) => <p key={`p${i}`}>{inline(l, `p${i}`)}</p>)}
      {bullets.length > 0 && (
        <ul className="space-y-1.5 pl-1">
          {bullets.map((l, i) => <li key={`b${i}`} className="flex gap-2"><span className={`mt-[9px] w-1 h-1 rounded-full shrink-0 ${light ? "bg-[#5d86ad]" : "bg-[color:var(--mist)]"}`} /><span>{inline(l.replace(/^[-*•]\s+/, ""), `b${i}`)}</span></li>)}
        </ul>
      )}
    </div>
  );
}

function HandoverForm({ slug, lib, thread, issue, onDone, onCancel }) {
  const brand = shortName(lib.brand?.name) || lib.brand?.name || "us";
  const [f, setF] = useState({ name: "", email: "", organisation: "", phone: "", message: "", website: "" });
  const [news, setNews] = useState(false);
  const [state, setState] = useState("form");
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    setState("sending");
    try {
      await publicApi.post(`/public/libraries/${slug}/subscribe`, {
        ...f, issue: issue?.flipbook_id || "", source: "ask", newsletter: news,
        transcript: thread.filter((t) => t.answer).slice(-6).map((t) => ({ q: t.q, a: t.answer })),
      });
      if (news) { try { localStorage.setItem(SUB_KEY(slug), "1"); } catch { /* private mode */ } }
      setState("done");
      onDone?.(news);
    } catch (err) { toast.error(errMsg(err)); setState("form"); }
  };
  const field = "w-full h-10 rounded-lg bg-black/25 border border-white/15 px-3 text-[14px] placeholder:text-white/35 focus:outline-none focus:border-[color:var(--mist)] transition-colors";
  if (state === "done") {
    return (
      <div className="rounded-xl bg-white/[0.06] border border-white/10 p-4 lib-swap" data-testid="handover-done">
        <div className="flex items-center gap-2 text-[14.5px] font-medium"><DrawnTick className="w-5 h-5 text-[color:var(--mist)]" />Thank you{f.name ? `, ${f.name.split(" ")[0]}` : ""}.</div>
        <p className="mt-1 text-[13.5px] text-white/65 leading-relaxed">Someone from our team will write to you within two working days to find a convenient time.{lib.brand?.contact ? <> If it is urgent, write to <a href={`mailto:${lib.brand.contact}`} className="underline">{lib.brand.contact}</a>.</> : null}</p>
      </div>
    );
  }
  return (
    <form onSubmit={submit} onInvalidCapture={nudgeInvalid} className="rounded-xl bg-white/[0.06] border border-white/10 p-4 space-y-2.5 lib-swap" data-testid="handover-form">
      <div>
        <p className="text-[14.5px] font-medium">Discuss this with {brand}</p>
        <p className="text-[12.5px] text-white/55 leading-relaxed mt-0.5">A member of our team will read your question and get back to you personally.</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <input required value={f.name} onChange={set("name")} placeholder="Your name" autoComplete="name" className={field} data-testid="handover-name" />
        <input required type="email" value={f.email} onChange={set("email")} placeholder="Work email" autoComplete="email" className={field} data-testid="handover-email" />
        <input required value={f.organisation} onChange={set("organisation")} placeholder="Organisation" autoComplete="organization" className={field} data-testid="handover-org" />
        <input value={f.phone} onChange={set("phone")} placeholder="Phone (optional)" autoComplete="tel" className={field} />
      </div>
      <input value={f.website} onChange={set("website")} tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
      <textarea value={f.message} onChange={set("message")} rows={2} placeholder="What would you like to discuss? Please don't include confidential details." className={`${field} h-auto py-2 resize-none`} />
      <label className="flex items-center gap-2 text-[13px] text-white/75 cursor-pointer"><input type="checkbox" checked={news} onChange={(e) => setNews(e.target.checked)} className="lib-check" />Also send me each new issue</label>
      <div className="flex gap-2 pt-1">
        <button disabled={state === "sending"} className="flex-1 h-10 rounded-full bg-white text-[color:var(--ink)] text-[14px] font-medium disabled:opacity-60 flex items-center justify-center gap-2" data-testid="handover-submit">
          {state === "sending" && <Loader2 className="w-4 h-4 animate-spin" />}Request a conversation
        </button>
        <button type="button" onClick={onCancel} className="h-10 px-4 rounded-full text-[14px] text-white/70 hover:bg-white/10">Not now</button>
      </div>
    </form>
  );
}

function KeepAnswer({ t }) {
  const desk = useDesk();
  const kept = desk.items.some((d) => d.kind === "answer" && d.q === t.q && d.a === t.answer);
  return (
    <button onClick={() => !kept && desk.add({ kind: "answer", q: t.q, a: t.answer, sources: (t.sources || []).map((s) => ({ flipbook_id: s.flipbook_id, page: s.page, n: s.n })) }, "Answer kept on your desk")}
      className={`h-8 px-3 rounded-full text-[12.5px] flex items-center gap-1.5 transition-colors border ${kept ? "border-[rgba(157,184,212,0.4)] text-[color:var(--mist)]" : "border-white/15 text-white/80 hover:text-white hover:bg-white/10"}`} data-testid="ask-keep" title="Keep this answer on your desk">
      {kept ? <BookmarkCheck className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}{kept ? "On your desk" : "Keep on my desk"}
    </button>
  );
}

/* Asking comes with registering: the question waits here and is answered right after. */
const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const joinDraft = { name: "", email: "" }; // what was typed in one prompt is still there in the next

/* The whole of registering's first step, right where it is offered: a name and an email, so
   nobody has to wonder how long the form is. The password follows in the usual dialog.
   `before` closes or prepares whatever the prompt sits in. */
function JoinInline({ reason = "desk", button = "Continue", before = null, stacked = false, off = false, className = "", testid }) {
  const desk = useDesk();
  const [f, setF] = useState(() => ({ name: joinDraft.name || desk.known?.name || "", email: joinDraft.email }));
  const [err, setErr] = useState("");
  const tab = off ? -1 : undefined;
  const next = (who) => { before?.(); desk.need(reason, who); };
  // a reader we already know on this device only has a password to add
  if (desk.known?.email) return <button onClick={() => next(null)} tabIndex={tab} className={`h-10 px-5 rounded-full bg-white text-[color:var(--ink)] text-[14px] font-medium ${className}`} data-testid={testid}>{button}</button>;
  const type = (k) => (e) => { joinDraft[k] = e.target.value; setErr(""); setF((x) => ({ ...x, [k]: e.target.value })); };
  const submit = (e) => {
    e.preventDefault();
    const name = f.name.trim(), email = f.email.trim();
    if (!name) { setErr("Please tell us your name."); nudgeIn(e.currentTarget, "inline-name"); return; }
    if (!EMAIL_OK.test(email)) { setErr("That email doesn't look complete. Please check it."); nudgeIn(e.currentTarget, "inline-email"); return; }
    next({ name, email });
  };
  // typing here must not swipe, turn or drag the card underneath
  const hold = (e) => e.stopPropagation();
  const keys = (e) => { if (e.key !== "Escape") e.stopPropagation(); };
  const field = "w-full min-w-0 h-11 rounded-xl bg-black/25 border border-white/20 px-3.5 text-[16px] sm:text-[14.5px] text-white placeholder:text-white/50 select-text cursor-text focus:outline-none focus:border-[color:var(--mist)]";
  return (
    <form onSubmit={submit} noValidate onKeyDown={keys} onPointerDown={hold} onClick={hold} className={`w-full ${className}`} data-testid={testid}>
      <div className={`grid gap-2 ${stacked ? "" : "sm:grid-cols-2"}`}>
        <input value={f.name} onChange={type("name")} tabIndex={tab} placeholder="Your name" aria-label="Your name" autoComplete="name" enterKeyHint="next" className={field} data-testid="inline-name" />
        <input type="email" inputMode="email" value={f.email} onChange={type("email")} tabIndex={tab} placeholder="Work email" aria-label="Work email" autoComplete="email" enterKeyHint="go" className={field} data-testid="inline-email" />
      </div>
      {err && <p className="mt-2 text-[13px] text-[#ffb4a8]" role="alert" data-testid="inline-error">{err}</p>}
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
        <button tabIndex={tab} className="h-10 px-5 shrink-0 rounded-full bg-white text-[color:var(--ink)] text-[14px] font-medium" data-testid="inline-go">{button}</button>
        <button type="button" onClick={() => next({ email: f.email.trim(), signin: true })} tabIndex={tab} className="h-10 text-[13px] text-white/65 hover:text-white" data-testid="inline-signin">Registered? <span className="text-[color:var(--mist)] font-medium">Sign in</span></button>
      </div>
    </form>
  );
}

function AskJoin() {
  return (
    <div className="rounded-xl bg-[rgba(157,184,212,0.1)] border border-[rgba(157,184,212,0.25)] p-3.5" data-testid="ask-join">
      <p className="text-[14px] text-white/90 leading-snug">A good question. Register free with your name and email, and your answer follows right here, drawn from every issue.</p>
      <JoinInline reason="ask" className="mt-3" testid="ask-join-form" />
    </div>
  );
}

/* Said only when a month's questions are nearly used. */
function AsksLeft({ t, className }) {
  if (!t?.answer || t.loading || !(t.left <= 3)) return null;
  return <p className={className} data-testid="ask-left">{t.left ? `${t.left} more question${t.left === 1 ? "" : "s"} this month` : "That was your last question for this month"}</p>;
}

function AskThread({ slug, lib, thread, current, onOpen, onReset }) {
  const brand = shortName(lib.brand?.name) || lib.brand?.name || "us";
  const [sent, setSentState] = useState(() => !!askThreads[`${slug}:sent`]);
  const [talk, setTalk] = useState(sent);
  const setSent = (v) => { askThreads[`${slug}:sent`] = v; setSentState(v); };
  const endRef = useRef(null);
  const last = thread[thread.length - 1];
  useEffect(() => { endRef.current?.scrollIntoView({ block: "nearest", behavior: reduceMotion() ? "auto" : "smooth" }); }, [thread.length, last?.loading, talk]);
  useEffect(() => { if (last?.handover && !sent) setTalk(true); }, [last?.handover, sent]);
  if (!thread.length) return null;
  return (
    <div className="space-y-4 pb-2" data-testid="ask-thread">
      {thread.map((t) => (
        <div key={t.id} className="space-y-2.5">
          <p className="text-[14px] text-white/60 leading-snug pl-3 border-l-2 border-[rgba(157,184,212,0.6)]">{t.q}</p>
          {t.loading && <p className="flex items-center gap-2 text-[13.5px] text-white/55"><Loader2 className="w-4 h-4 animate-spin" /><WaitWord /></p>}
          {t.error && <p className="text-[13.5px] text-amber-200/90" data-testid="ask-error">{t.error}</p>}
          {t.join && t === last && <AskJoin />}
          {t.answer && (
            <div className="rounded-xl bg-white/[0.05] border border-white/[0.07] p-3.5 space-y-3 lib-swap" data-testid="ask-answer">
              <AnswerText text={t.answer} sources={t.sources} lib={lib} onOpen={onOpen} />
              {t.covered !== false && <KeepAnswer t={t} />}
              {t.sources?.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {t.sources.map((s) => {
                    const meta = lib.items.find((it) => it.flipbook_id === s.flipbook_id) || {};
                    return (
                      <button key={s.n} onClick={() => onOpen(meta, s.page)} className="h-7 pl-1.5 pr-2.5 rounded-full bg-black/25 border border-white/10 text-[12px] text-white/75 hover:bg-white/10 transition-colors flex items-center gap-1.5" data-testid={`ask-source-${s.n}`}>
                        <span className="w-4 h-4 rounded-full bg-white/15 grid place-items-center text-[10px] font-medium">{s.n}</span>
                        {shortLabel(meta) || s.label}, p{s.page + 1}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
      <AsksLeft t={last} className="text-[12.5px] text-white/60" />
      {last && !last.loading && (last.answer || last.error) && (
        talk ? <HandoverForm slug={slug} lib={lib} thread={thread} issue={current} onDone={() => setSent(true)} onCancel={() => setTalk(false)} />
          : (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
              <button onClick={() => setTalk(true)} className="text-[color:var(--mist)] hover:text-white font-medium" data-testid="ask-talk">Discuss this with {brand}</button>
              {last.left !== 0 && !last.error && <span className="text-white/35">or ask a follow-up</span>}
              {onReset && <button onClick={() => { setTalk(false); onReset(); }} className="ml-auto h-7 px-3 rounded-full border border-white/15 text-white/75 hover:bg-white/10 flex items-center gap-1.5" data-testid="ask-reset"><X className="w-3.5 h-3.5" />New question</button>}
            </div>
          )
      )}
      <p className="text-[11.5px] text-white/40 leading-relaxed">Answers are drawn from our published issues and reflect the position when each was written. They're for information, not advice. Please keep client details out of your questions.</p>
      <div ref={endRef} />
    </div>
  );
}

/* Side panel while reading: what this page links to elsewhere, plus search. */
function SearchPanel({ slug, lib, current, readPage, onOpen, onClose, autoFocus }) {
  const [q, setQ] = useState("");
  const [related, setRelated] = useState(null);
  const [scope, setScope] = useState("all");
  const { res, busy } = useSearch(slug, q);
  const askOn = !!lib.ask_ai;
  const { thread, ask, busy: asking, reset } = useAsk(slug, current);
  const send = () => { if (askOn && q.trim().length >= 2 && !asking) { ask(q); setQ(""); } };
  const inputRef = useRef(null);
  const suggestions = useSuggestions(lib);
  useEffect(() => { if (autoFocus) setTimeout(() => inputRef.current?.focus(), 50); }, [autoFocus]);
  useEffect(() => {
    const f = () => { inputRef.current?.focus(); inputRef.current?.select(); };
    window.addEventListener("lib-ask-focus", f);
    return () => window.removeEventListener("lib-ask-focus", f);
  }, []);

  useEffect(() => {
    if (!current || readPage == null) { setRelated(null); return; }
    const t = setTimeout(() => {
      publicApi.get(`/public/libraries/${slug}/related`, { params: { flipbook_id: current.flipbook_id, page: readPage } })
        .then((r) => setRelated(r.data.results)).catch(() => setRelated([]));
    }, 350);
    return () => clearTimeout(t);
  }, [slug, current, readPage]);

  const groups = useMemo(() => groupHits(res, scope === "issue" && current ? current.flipbook_id : null), [res, scope, current]);
  const total = groups.reduce((a, g) => a + g.length, 0);
  const assistant = `Ask ${shortName(lib.brand?.name) || "the archive"}`;
  const here = current && readPage != null ? headlineAt(current, readPage) || headlineAt(current, readPage + 1) : null;

  return (
    <aside className="lib-glass h-full rounded-2xl flex flex-col min-h-0 overflow-hidden" aria-label={assistant} data-testid="library-search">
      <div className="p-5 pb-4 space-y-3 border-b border-white/10">
        <div className="flex items-center gap-3">
          <Barcode count={7} active={3} height={18} />
          <div className="min-w-0">
            <h2 className="text-[17px] font-medium leading-tight">{assistant}</h2>
            <p className="text-[12.5px] text-white/50 leading-tight mt-0.5 truncate">Searches all {lib.items.length} issues</p>
          </div>
          {onClose && <button onClick={onClose} className="ml-auto w-8 h-8 grid place-items-center rounded-full hover:bg-white/10" aria-label={`Close ${assistant}`} data-testid="ask-close"><X className="w-4 h-4" /></button>}
        </div>
        <label className="relative block">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-white/50" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder={askOn ? (thread.length ? "Ask a follow-up" : "Ask or search: GSTAT, TDS...") : "GSTAT, TDS, FEMA...   Press / to search"}
            onKeyDown={(e) => { if (e.key === "Escape") { if (q) setQ(""); else onClose?.(); } else if (e.key === "Enter" && looksLikeQuestion(q)) send(); }}
            enterKeyHint={askOn ? "send" : "search"}
            className="w-full h-11 rounded-xl bg-black/25 border border-white/10 pl-10 pr-9 text-[15px] placeholder:text-white/40 focus:outline-none focus:border-[color:var(--mist)] focus:bg-black/35 transition-colors"
            data-testid="library-search-input" />
          {busy ? <Loader2 className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-white/50" />
            : q && <button onClick={() => { setQ(""); inputRef.current?.focus(); }} className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 grid place-items-center rounded-full hover:bg-white/10" aria-label="Clear" data-testid="search-clear"><X className="w-3.5 h-3.5" /></button>}
        </label>
        {askOn && q.trim().length >= 2 && (
          <button onClick={send} disabled={asking} className="w-full flex items-center gap-2 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] px-3 h-9 text-[13px] text-white/85 transition-colors disabled:opacity-50" data-testid="ask-send">
            <Barcode count={3} active={1} height={12} /><span className="truncate">Ask {shortName(lib.brand?.name) || "the archive"}: <span className="text-white">{q.trim()}</span></span><kbd className="ml-auto lib-cond text-[10.5px] text-white/45 border border-white/15 rounded px-1">Enter</kbd>
          </button>
        )}
        {current && res && (
          <div className="flex gap-1 text-[13px]" role="tablist">
            {[["all", "All issues"], ["issue", current.special ? current.kind : current.label]].map(([k, l]) => (
              <button key={k} role="tab" aria-selected={scope === k} onClick={() => setScope(k)}
                className={`px-3 h-7 rounded-full transition-colors ${scope === k ? "bg-white text-[color:var(--ink)]" : "text-white/70 hover:bg-white/10"}`}>{l}</button>
            ))}
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto lib-scroll p-3">
        {thread.length > 0 && <div className="px-1.5 pt-1 pb-3"><AskThread slug={slug} lib={lib} thread={thread} current={current} onOpen={onOpen} onReset={() => { reset(); setQ(""); inputRef.current?.focus(); }} /></div>}
        {!res && !thread.length && current && related?.length > 0 && (
          <div className="pb-3" data-testid="related-pages">
            <div className="px-2 pt-1 pb-3">
              <p className="lib-cond text-[12px] text-white/45">You're reading page {readPage + 1}</p>
              {here && <p className="text-[13.5px] text-white/85 leading-snug mt-1 line-clamp-2" data-testid="related-context"><span className="text-[color:var(--mist)]">{here.section}:</span> {here.title}</p>}
            </div>
            <h3 className="px-2 pb-2 text-[13px] text-white/55">The same subject in other issues</h3>
            <div className="space-y-1">
              {related.map((r) => {
                const meta = lib.items.find((i) => i.flipbook_id === r.flipbook_id) || {};
                const there = headlineAt(meta, r.page);
                return (
                  <button key={r.flipbook_id + r.page} onClick={() => onOpen(meta, r.page, r.terms)} className="w-full text-left rounded-xl px-2.5 py-2.5 hover:bg-white/[0.07] focus-visible:bg-white/[0.07] focus:outline-none transition-colors flex gap-3 lib-swap" data-testid={`related-${r.flipbook_id}-${r.page}`}>
                    <img src={fileUrl(r.thumb)} alt="" className="w-9 shrink-0 self-start rounded-[2px] shadow-md bg-white" />
                    <span className="min-w-0">
                      <span className="block text-[13.5px] font-medium">{issueName(meta)}<span className="lib-cond font-normal text-[12px] text-[color:var(--mist)] ml-2">Page {r.page + 1}</span>{r.locked && <UserPlus className="inline w-3 h-3 ml-1.5 -mt-0.5 text-[color:var(--mist)]" aria-label="Free for registered readers" />}</span>
                      <span className="block text-[13px] leading-snug text-white/70 line-clamp-2 mt-0.5">{there ? there.title : highlight(r.snippet, r.terms)}</span>
                      {r.terms?.length > 0 && <span className="lib-cond block text-[11.5px] text-white/40 mt-1 truncate">Shared terms: {r.terms.slice(0, 3).join(", ")}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {!res && !thread.length && (
          <div className="p-2 space-y-4">
            <p className="text-[14px] text-white/60 leading-relaxed">{askOn ? (current ? "Or ask a question. Answers come from the issues, with the pages they're drawn from." : "Ask a question, or search every issue. Answers come from the issues, with the pages they're drawn from.") : current ? "Or search every issue. Results open at the right page." : "Search every issue. Results open the issue at the right page."}</p>
            <div className="flex flex-wrap gap-2">
              {suggestions.map((s) => (
                <button key={s} onClick={() => setQ(s)} className="h-8 px-3 rounded-full border border-white/15 text-[13px] text-white/80 hover:bg-white/10 hover:border-white/30 transition-colors">{s}</button>
              ))}
            </div>
          </div>
        )}
        {res && total === 0 && !busy && !thread.length && <p className="p-3 text-[14px] text-white/60">{askOn && looksLikeQuestion(res.query) ? "Press Enter for an answer from the issues." : `No pages mention “${res.query}”. Try a shorter phrase or a form or section number.`}</p>}
        {res && total > 0 && <p className="lib-cond px-2 pb-2 text-[12px] text-white/45">{total} {total === 1 ? "page" : "pages"} in {groups.length} {groups.length === 1 ? "issue" : "issues"}</p>}
        <div className="space-y-2">
          {groups.map((g) => <HitGroup key={g[0].flipbook_id} group={g} lib={lib} terms={res.terms} onOpen={onOpen} />)}
        </div>
      </div>
    </aside>
  );
}

/* Ask on a phone, as a chat: the reader's question on the right, the firm's answer on the
   left with page links, and the box fixed at the bottom where thumbs expect it. Light paper
   and soft blue, so long answers read calmly. One tick means the question has been sent; it
   never pretends a person has read it. */
const chatTime = (id) => { try { return new Date(id).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); } catch { return ""; } };
function AskChat({ slug, lib, about = null, onClearAbout = () => {}, onOpen, onClose }) {
  const { thread, ask, busy, reset } = useAsk(slug, null, about);
  useEffect(() => { if (about?.headline) reset(); }, [about?.headline]); // eslint-disable-line react-hooks/exhaustive-deps
  const [q, setQ] = useState("");
  const [talk, setTalk] = useState(false);
  const firm = shortName(lib.brand?.name) || lib.brand?.name || "the firm";
  const endRef = useRef(null);
  const inputRef = useRef(null);
  const last = thread[thread.length - 1];
  useEffect(() => { endRef.current?.scrollIntoView({ block: "end", behavior: reduceMotion() ? "auto" : "smooth" }); }, [thread.length, last?.loading, talk]);
  useEffect(() => { if (last?.handover) setTalk(true); }, [last?.handover]);
  useEffect(() => { const k = (e) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const send = () => { if (q.trim().length >= 2 && !busy) { ask(q); setQ(""); setTalk(false); } };
  const bubbleIn = "max-w-[86%] rounded-2xl rounded-tl-md bg-white border border-[#dfe8f1] shadow-[0_1px_1px_rgba(16,42,67,0.06)] px-3.5 py-2.5";
  // a swipe right takes the reader back to where they came from (a Spot, or the tab they were on)
  const pane = useRef(null);
  const sw = useRef(null);
  const tStart = (e) => { if (e.touches.length !== 1 || ownsSideways(e.target, pane.current)) { sw.current = null; return; } const t = e.touches[0]; sw.current = { x: t.clientX, y: t.clientY, at: Date.now(), side: false, gone: false }; };
  const tMove = (e) => {
    const g = sw.current; if (!g || g.gone) return;
    const t = e.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
    if (!g.side) { if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { g.gone = true; return; } if (dx > 12 && dx > Math.abs(dy) * 1.5) g.side = true; else return; }
    if (pane.current) { pane.current.style.transition = "none"; pane.current.style.transform = `translate3d(${Math.max(0, dx)}px,0,0)`; }
  };
  const tEnd = (e) => {
    const g = sw.current; sw.current = null; const el = pane.current; if (!g || g.gone || !g.side || !el) return;
    const dx = e.changedTouches[0].clientX - g.x;
    if (dx > el.clientWidth * 0.3 || (dx > 60 && Date.now() - g.at < 450)) {
      tick(6); el.style.transition = "transform 200ms cubic-bezier(0.4, 0, 1, 1)"; el.style.transform = `translate3d(${el.clientWidth}px,0,0)`; setTimeout(onClose, 190);
    } else { el.style.transition = "transform 260ms cubic-bezier(0.16, 1, 0.3, 1)"; el.style.transform = ""; }
  };
  return createPortal(
    <div ref={pane} onTouchStart={tStart} onTouchMove={tMove} onTouchEnd={tEnd} onTouchCancel={tEnd} className="fixed inset-x-0 top-0 z-[45] flex flex-col bg-[#eef3f8] text-[#1b2a3a] lib-fade" style={{ fontFamily: "Roboto, system-ui, sans-serif", bottom: "calc(56px + env(safe-area-inset-bottom))", "--ink": "#0a1626", "--mist": "#9db8d4", "--navy": "#204262" }} role="dialog" aria-label={`Ask ${firm}`} data-testid="ask-chat">
      <header className="shrink-0 flex items-center gap-3 px-2 h-14 bg-white border-b border-[#dfe8f1]" style={{ paddingTop: "env(safe-area-inset-top)" }}>
        <button onClick={onClose} className="w-10 h-10 grid place-items-center rounded-full hover:bg-[#eef3f8]" aria-label="Back" data-testid="ask-chat-close"><ArrowLeft className="w-5 h-5" /></button>
        <div className="w-9 h-9 rounded-full bg-[#1d4f7c] text-white grid place-items-center text-[12px] font-semibold tracking-wide shrink-0">{firm.slice(0, 3).toUpperCase()}</div>
        <div className="min-w-0 flex-1">
          <div className="text-[15.5px] font-semibold leading-tight truncate">Ask {firm}</div>
          <div className="text-[12px] text-[#5b7086] leading-tight truncate">{busy ? "checking the issues..." : "Answers from our published issues"}</div>
        </div>
        {thread.length > 0 && <button onClick={() => { reset(); setTalk(false); inputRef.current?.focus(); }} className="h-8 px-3 rounded-full text-[13px] text-[#1d4f7c] hover:bg-[#eef3f8]" data-testid="ask-chat-new">New chat</button>}
      </header>

      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-3" data-testid="ask-chat-thread">
        <div className={bubbleIn}>
          <p className="text-[14.5px] leading-relaxed">Hello. Ask anything about our communiques and we'll answer from what {firm} has published, with links to the pages.</p>
          <p className="mt-1.5 text-[11.5px] text-[#6b7f93] leading-relaxed">For information, not advice. Please keep client details out of your questions.</p>
        </div>
        {about && <AboutPin about={about} onClear={onClearAbout} light />}
        {!thread.length && (
          <div className="flex flex-wrap gap-2 pt-1 pl-1">
            {(about ? ABOUT_STARTERS : STARTERS).map((x) => <button key={x} onClick={() => ask(x)} className="px-3.5 py-2 rounded-full bg-white border border-[#c9daea] text-[14px] text-[#1d4f7c] active:bg-[#dbe8f5]" data-testid="ask-chat-starter">{x}</button>)}
          </div>
        )}
        {thread.map((t) => (
          <div key={t.id} className="space-y-3">
            <div className="flex justify-end">
              <div className="max-w-[82%] rounded-2xl rounded-tr-md bg-[#d6e7f7] px-3.5 py-2 shadow-[0_1px_1px_rgba(16,42,67,0.06)]" data-testid="ask-chat-q">
                <p className="text-[14.5px] leading-snug">{t.q}</p>
                <p className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-[#5b7086]">{chatTime(t.id)}<Check className="w-3.5 h-3.5" aria-label="Sent" /></p>
              </div>
            </div>
            {t.loading && (
              <div className={`${bubbleIn} w-fit flex items-center gap-2`} data-testid="ask-chat-typing">
                <span className="flex gap-1" aria-hidden="true">{[0, 1, 2].map((i) => <span key={i} className="w-1.5 h-1.5 rounded-full bg-[#7c98b4] animate-bounce" style={{ animationDelay: `${i * 140}ms` }} />)}</span>
                <WaitWord className="text-[13px] text-[#5b7086]" />
              </div>
            )}
            {t.error && <div className={bubbleIn}><p className="text-[14px] text-[#8a4b00]" data-testid="ask-error">{t.error}</p></div>}
            {t.join && t === thread[thread.length - 1] && <div className="lib rounded-2xl bg-[color:var(--ink)] text-white [color-scheme:dark]"><AskJoin /></div>}
            {t.answer && (
              <div className={`${bubbleIn} space-y-2.5`} data-testid="ask-answer">
                <AnswerText text={t.answer} sources={t.sources} lib={lib} onOpen={onOpen} light />
                {t.sources?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {t.sources.map((src) => {
                      const meta = lib.items.find((it) => it.flipbook_id === src.flipbook_id) || {};
                      return <button key={src.n} onClick={() => onOpen(meta, src.page)} className="h-7 px-2.5 rounded-full bg-[#eef3f8] border border-[#dfe8f1] text-[12px] text-[#1d4f7c]" data-testid={`ask-source-${src.n}`}>{src.n}. {shortLabel(meta) || src.label}, p{src.page + 1}</button>;
                    })}
                  </div>
                )}
                <div className="flex items-center gap-2 pt-0.5">
                  {t.covered !== false && <ChatKeep t={t} />}
                  <span className="ml-auto text-[11px] text-[#6b7f93]">{chatTime(t.id)}</span>
                </div>
              </div>
            )}
          </div>
        ))}
        <AsksLeft t={last} className="text-center text-[12.5px] text-[#4a6078]" />
        {last && !last.loading && (last.answer || last.error) && (
          talk ? <div className="rounded-2xl bg-[#0f2236] text-white p-1 [color-scheme:dark] [&_input]:text-white [&_textarea]:text-white"><HandoverForm slug={slug} lib={lib} thread={thread} issue={null} onDone={() => {}} onCancel={() => setTalk(false)} /></div>
            : <div className="flex justify-center"><button onClick={() => setTalk(true)} className="px-4 py-2 rounded-full bg-white border border-[#c9daea] text-[13.5px] text-[#1d4f7c] font-medium" data-testid="ask-talk">Discuss this with {firm}</button></div>
        )}
        <div ref={endRef} />
      </div>

      <div className="shrink-0 flex items-end gap-2 px-2 pt-2 bg-[#eef3f8]" style={{ paddingBottom: "max(8px, env(safe-area-inset-bottom))" }}>
        <textarea ref={inputRef} value={q} rows={1} onChange={(e) => setQ(e.target.value)} placeholder={thread.length ? "Ask a follow-up" : "Ask a question"}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} enterKeyHint="send" maxLength={500}
          className="flex-1 min-h-11 max-h-32 resize-none rounded-3xl bg-white border border-[#dfe8f1] px-4 py-2.5 text-[16px] leading-snug placeholder:text-[#8a9bb0] focus:outline-none focus:border-[#7c98b4]" data-testid="ask-chat-input" />
        <button onClick={send} disabled={busy || q.trim().length < 2} className="w-11 h-11 shrink-0 rounded-full bg-[#1d4f7c] text-white grid place-items-center disabled:opacity-40" aria-label="Send" data-testid="ask-chat-send"><Send className="w-5 h-5 -ml-0.5" /></button>
      </div>
    </div>,
    document.body,
  );
}

function ChatKeep({ t }) {
  const desk = useDesk();
  const kept = desk.items.some((d) => d.kind === "answer" && d.q === t.q && d.a === t.answer);
  return (
    <button onClick={() => !kept && desk.add({ kind: "answer", q: t.q, a: t.answer, sources: (t.sources || []).map((x) => ({ flipbook_id: x.flipbook_id, page: x.page, n: x.n })) }, "Answer kept on your desk")}
      className="h-7 px-2.5 rounded-full text-[12px] flex items-center gap-1.5 border border-[#c9daea] text-[#1d4f7c]" data-testid="ask-keep">
      {kept ? <BookmarkCheck className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}{kept ? "On your desk" : "Keep"}
    </button>
  );
}

const ABOUT_STARTERS = ["Explain this in simple words", "What should we check first?", "Which dates matter here?"];
// the Spot a conversation started from, pinned above it; one tap takes it away and Ask is general again
function AboutPin({ about, onClear, light = false }) {
  return (
    <div className={`flex items-start gap-2.5 rounded-2xl px-3.5 py-2.5 ${light ? "bg-white border border-[#c9daea] text-[#1b2a3a]" : "bg-white/[0.08] border border-white/15 text-white"}`} data-testid="ask-about">
      <SquarePlay className={`w-4 h-4 mt-0.5 shrink-0 ${light ? "text-[#1d4f7c]" : "text-[color:var(--mist)]"}`} />
      <div className="min-w-0 flex-1">
        <p className={`lib-cond text-[11.5px] ${light ? "text-[#5b7086]" : "text-white/55"}`}>Asking about this Spot{about.it ? ` · ${issueName(about.it)}, page ${(about.page ?? 0) + 1}` : ""}</p>
        <p className="text-[14px] leading-snug line-clamp-2">{about.headline}</p>
      </div>
      <button onClick={onClear} className={`w-7 h-7 shrink-0 grid place-items-center rounded-full ${light ? "hover:bg-[#eef3f8]" : "hover:bg-white/10"}`} aria-label="Ask about anything instead" title="Ask about anything" data-testid="ask-about-clear"><X className="w-3.5 h-3.5" /></button>
    </div>
  );
}
const STARTERS = ["What's new this month?", "Which dates are coming up?", "What should my business act on first?"];

/* Home screen search: one large bar, Google style. It drops in on click or "/",
   and folds away when the pointer leaves it with nothing typed. */
function Spotlight({ slug, lib, topics, closing, about = null, onClearAbout = () => {}, onOpen, onTopic, onClose }) {
  const [q, setQ] = useState("");
  const { res, busy } = useSearch(slug, q);
  const askOn = !!lib.ask_ai;
  const { thread, ask, busy: asking, reset } = useAsk(slug, null, about);
  useEffect(() => { if (about?.headline) reset(); }, [about?.headline]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = () => { if (askOn && q.trim().length >= 2 && !asking) { ask(q); setQ(""); } };
  const suggestions = useSuggestions(lib);
  const inputRef = useRef(null);
  const leave = useRef(0);
  useEffect(() => { const t = setTimeout(() => inputRef.current?.focus(), 60); return () => clearTimeout(t); }, []);
  useEffect(() => () => clearTimeout(leave.current), []);
  const groups = useMemo(() => groupHits(res), [res]);
  const total = groups.reduce((a, g) => a + g.length, 0);
  const assistant = `Ask ${shortName(lib.brand?.name) || "the archive"}`;
  return (
    <div className={`absolute inset-0 top-16 z-40 ${closing ? "lib-spot-out" : "lib-spot-in"}`} role="dialog" aria-label={assistant} data-testid="spotlight">
      <button className="absolute inset-0 w-full h-full bg-[#081320] sm:bg-[#081320]/80 backdrop-blur-md cursor-default lib-fade" onClick={onClose} aria-label="Close search" tabIndex={-1} />
      <div className="lib-spot relative mx-auto mt-5 w-[min(880px,calc(100vw-24px))]"
        onMouseLeave={() => { if (!q.trim() && !thread.length) leave.current = setTimeout(onClose, 650); }} onMouseEnter={() => clearTimeout(leave.current)}>
        <label className="lib-solid lib-spot-bar flex items-center gap-3 h-16 rounded-full pl-5 pr-3 shadow-2xl">
          <Barcode count={5} active={2} height={18} />
          <span className="hidden sm:inline text-[15px] text-[color:var(--mist)] shrink-0">{assistant}</span>
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder={askOn ? (thread.length ? "Ask a follow-up" : "Ask a question") : "Search every issue"}
            onKeyDown={(e) => { if (e.key === "Escape") { if (q) setQ(""); else onClose(); } else if (e.key === "Enter" && looksLikeQuestion(q)) send(); }}
            enterKeyHint={askOn ? "send" : "search"}
            className="flex-1 min-w-0 bg-transparent text-[18px] sm:text-[19px] placeholder:text-white/40 focus:outline-none" data-testid="spotlight-input" />
          {busy && <Loader2 className="w-5 h-5 animate-spin text-white/50 shrink-0" />}
          {q && !busy && <button onClick={() => { setQ(""); inputRef.current?.focus(); }} className="w-9 h-9 grid place-items-center rounded-full hover:bg-white/10 shrink-0" aria-label="Clear"><X className="w-4 h-4" /></button>}
          <kbd className="hidden sm:inline lib-cond text-[11px] text-white/45 border border-white/15 rounded px-1.5 py-0.5 shrink-0">Esc</kbd>
        </label>

        <div className="lib-solid mt-3 rounded-3xl overflow-hidden lib-spot-panel">
          <div className="max-h-[min(62vh,620px)] overflow-y-auto lib-scroll p-4 sm:p-5">
            {askOn && q.trim().length >= 2 && (
              <button onClick={send} disabled={asking} className="w-full mb-3 flex items-center gap-3 rounded-2xl bg-white/[0.07] hover:bg-white/[0.12] px-4 h-12 text-[15px] text-white/85 transition-colors disabled:opacity-50 text-left" data-testid="spot-ask-send">
                <Barcode count={3} active={1} height={14} /><span className="truncate">{assistant}: <span className="text-white">{q.trim()}</span></span><kbd className="ml-auto lib-cond text-[11px] text-white/45 border border-white/15 rounded px-1.5 py-0.5 shrink-0">Enter</kbd>
              </button>
            )}
            {about && <div className="max-w-[680px] pb-3"><AboutPin about={about} onClear={onClearAbout} /></div>}
            {thread.length > 0 && <div className="max-w-[680px] pb-4"><AskThread slug={slug} lib={lib} thread={thread} current={null} onOpen={onOpen} onReset={() => { reset(); setQ(""); inputRef.current?.focus(); }} /></div>}
            {!res && !thread.length && (
              <div className="space-y-5">
                {askOn ? (
                  <div>
                    <p className="lib-cond text-[12.5px] text-white/50 mb-2">You could ask</p>
                    <div className="grid gap-2">
                      {(about ? ABOUT_STARTERS : STARTERS).map((s) => <button key={s} onClick={() => { if (!asking) ask(s); }} className="text-left min-h-11 px-4 py-2.5 rounded-2xl bg-white/[0.06] text-[15px] text-white/85 hover:bg-white/[0.12] transition-colors" data-testid="spot-starter">{s}</button>)}
                    </div>
                  </div>
                ) : suggestions.length > 0 && (
                  <div>
                    <p className="lib-cond text-[12.5px] text-white/50 mb-2">Try</p>
                    <div className="flex flex-wrap gap-2">
                      {suggestions.map((s) => <button key={s} onClick={() => setQ(s)} className="h-9 px-3.5 rounded-full border border-white/15 text-[14px] text-white/85 hover:bg-white/10 hover:border-white/30 transition-colors">{s}</button>)}
                    </div>
                  </div>
                )}
                {topics.length > 0 && (
                  <div className="hidden sm:block">
                    <p className="lib-cond text-[12.5px] text-white/50 mb-2">Or browse issues by topic</p>
                    <div className="flex flex-wrap gap-2">
                      {topics.map(([t, n]) => <button key={t} onClick={() => onTopic(t)} className="h-9 px-3.5 rounded-full bg-white/[0.08] text-[14px] text-white/85 hover:bg-white/15 transition-colors">{t}<span className="lib-cond ml-2 text-[12px] text-white/45">{n}</span></button>)}
                    </div>
                  </div>
                )}
              </div>
            )}
            {res && total === 0 && !busy && !thread.length && <p className="text-[15px] text-white/65">{askOn && looksLikeQuestion(res.query) ? "Press Enter for an answer from the issues." : `No pages mention “${res.query}”. Try a shorter phrase, or a form or section number.`}</p>}
            {res && total > 0 && <p className="lib-cond pb-3 text-[12.5px] text-white/50">{total} {total === 1 ? "page" : "pages"} in {groups.length} {groups.length === 1 ? "issue" : "issues"}</p>}
            <div className="grid md:grid-cols-2 gap-2.5 items-start">
              {groups.map((g) => <HitGroup key={g[0].flipbook_id} group={g} lib={lib} terms={res.terms} onOpen={onOpen} />)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ audio briefing player
   A slim bar at the bottom: play, progress, and chapters that jump to their page. */
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
function AudioBar({ item, autoplay, onChapter, onClose, follow = false, page = null, firm = "" }) {
  const ref = useRef(null);
  const mine = useMine();
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [list, setList] = useState(false);
  const [len, setLen] = useState(0);
  const a = { ...item.audio, duration: item.audio.duration || len };
  const chapters = useMemo(() => item.audio.chapters || [], [item.audio.chapters]);
  const cur = chapters.reduce((k, c, i) => (t >= c.start ? i : k), 0);
  /* "Your briefing": only the chapters on the reader's topics, with the opening and closing
     words kept so it still sounds like a briefing. Offered when it is genuinely shorter. */
  const keep = useMemo(() => {
    if (!mine.topics.length || chapters.length < 3) return null;
    const k = chapters.map((c, i) => {
      const topic = textTopic(item, c.title, c.page);
      return isMine(mine, topic) || (!topic && (i === 0 || i === chapters.length - 1));
    });
    const n = k.filter((x, i) => x && textTopic(item, chapters[i].title, chapters[i].page)).length;
    return n > 0 && n < chapters.filter((c) => textTopic(item, c.title, c.page)).length ? k : null;
  }, [mine, chapters, item]);
  const [just, setJust] = useState(true);
  const short = !!(keep && just);
  const endOf = (i) => chapters[i + 1]?.start ?? (a.duration || 0);
  const yourLen = keep ? chapters.reduce((s, c, i) => s + (keep[i] ? endOf(i) - c.start : 0), 0) : 0;
  const nextKept = (i) => { for (let j = i; j < chapters.length; j++) if (keep[j]) return j; return -1; };
  const skip = (el) => {
    if (!short) return;
    const i = chapters.reduce((k, c, j) => (el.currentTime >= c.start ? j : k), 0);
    if (keep[i]) return;
    const j = nextKept(i);
    if (j < 0) { el.pause(); el.currentTime = a.duration || el.currentTime; } else el.currentTime = chapters[j].start;
  };
  useEffect(() => { if (autoplay) ref.current?.play().catch(() => {}); }, [autoplay]);
  const seek = (s) => { if (ref.current) { ref.current.currentTime = s; ref.current.play().catch(() => {}); } };
  /* Listening along: as the reading moves to the next page the book turns with it, and a
     page the reader turns to by hand is where the reading picks up. */
  const reading = item.audio.kind === "reading";
  const turned = useRef(null);
  useEffect(() => {
    if (!follow || !playing || !chapters[cur]) return;
    const p = chapters[cur].page;
    if (p !== page && turned.current !== cur) { turned.current = cur; onChapter?.(p); }
  }, [cur, follow, playing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!follow || !reading || page == null || !chapters.length || !ref.current) return;
    const here = chapters[cur]?.page;
    if (page === here || page === here + 1) return; // a two-page spread shows both
    const j = chapters.findIndex((c) => c.page === page || c.page === page + 1);
    if (j >= 0 && j !== cur) { turned.current = j; ref.current.currentTime = chapters[j].start; }
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
  // the phone's lock screen and the car's buttons: play, pause, next and previous page
  useEffect(() => {
    const ms = navigator.mediaSession; if (!ms || typeof window.MediaMetadata === "undefined") return undefined;
    ms.metadata = new window.MediaMetadata({ title: chapters[cur]?.title || issueName(item), artist: firm, album: `${issueName(item)}${reading ? "" : ", briefing"}`,
      artwork: item.cover ? [{ src: fileUrl(item.cover), sizes: "512x512" }] : [] });
    const go = (d) => { const j = Math.max(0, Math.min(chapters.length - 1, cur + d)); if (chapters[j]) seek(chapters[j].start); };
    const set = (k, fn) => { try { ms.setActionHandler(k, fn); } catch { /* not offered here */ } };
    set("play", () => ref.current?.play()); set("pause", () => ref.current?.pause());
    set("nexttrack", chapters.length > 1 ? () => go(1) : null); set("previoustrack", chapters.length > 1 ? () => go(-1) : null);
    set("seekbackward", () => { if (ref.current) ref.current.currentTime = Math.max(0, ref.current.currentTime - 15); });
    set("seekforward", () => { if (ref.current) ref.current.currentTime += 15; });
    return undefined;
  }, [cur, chapters.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { const ms = navigator.mediaSession; if (ms) { ms.metadata = null; ["play", "pause", "nexttrack", "previoustrack", "seekbackward", "seekforward"].forEach((k) => { try { ms.setActionHandler(k, null); } catch { /* ignore */ } }); } }, []);
  return (
    <div className="fixed z-[60] inset-x-0 mx-auto bottom-3 w-[min(640px,calc(100vw-16px))] lib-swap" data-testid="audio-bar">
      {list && (
        <div className="lib-solid rounded-2xl p-2 mb-2 max-h-[45vh] overflow-y-auto lib-scroll">
          {keep && (
            <div className="flex gap-1 p-1 mb-1 rounded-full bg-black/25" role="group" aria-label="Briefing length">
              <button onClick={() => setJust(true)} aria-pressed={short} className={`flex-1 h-8 rounded-full text-[13px] ${short ? "bg-white text-[color:var(--ink)]" : "text-white/70 hover:text-white"}`} data-testid="audio-mine">Your watchlist, {clock(yourLen)}</button>
              <button onClick={() => setJust(false)} aria-pressed={!short} className={`flex-1 h-8 rounded-full text-[13px] ${!short ? "bg-white text-[color:var(--ink)]" : "text-white/70 hover:text-white"}`} data-testid="audio-full">Full briefing, {clock(a.duration || 0)}</button>
            </div>
          )}
          {chapters.map((c, i) => (short && !keep[i] ? null :
            <button key={i} onClick={() => { seek(c.start); onChapter?.(c.page); }} className={`w-full text-left px-3 py-2 rounded-lg flex items-center gap-3 text-[14px] hover:bg-white/10 ${i === cur ? "text-white" : "text-white/70"}`}>
              <span className="lib-cond text-[12px] w-10 shrink-0 text-white/45">{clock(c.start)}</span><span className="flex-1">{c.title}</span><span className="lib-cond text-[12px] text-white/40">p{c.page + 1}</span>
            </button>
          ))}
        </div>
      )}
      <div className="lib-solid rounded-full pl-2 pr-3 h-14 flex items-center gap-3 shadow-2xl">
        <button onClick={() => (playing ? ref.current?.pause() : ref.current?.play())} className="w-10 h-10 rounded-full bg-white text-[color:var(--ink)] grid place-items-center shrink-0" aria-label={playing ? "Pause" : "Play"} data-testid="audio-play">
          {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
        </button>
        <button onClick={() => setList((v) => !v)} className="min-w-0 flex-1 text-left" aria-expanded={list} title="Chapters">
          <span className="block text-[13.5px] truncate">{short && <span className="lib-cond text-[12px] text-[color:var(--mist)] mr-2">Your watchlist</span>}{reading && chapters[cur] ? <span className="lib-cond text-[12px] text-[color:var(--mist)] mr-2">Page {chapters[cur].page + 1}</span> : null}{chapters[cur]?.title || "Audio briefing"}</span>
          <span className="block h-1 mt-1.5 rounded bg-white/10 overflow-hidden"><span className="block h-full bg-[color:var(--mist)]" style={{ width: `${(t / Math.max(a.duration || 1, 1)) * 100}%` }} /></span>
        </button>
        <span className="lib-cond text-[12px] text-white/50 shrink-0 tabular-nums">{clock(t)} / {clock(a.duration || 0)}</span>
        <button onClick={() => { ref.current?.pause(); onClose(); }} className="w-8 h-8 grid place-items-center rounded-full hover:bg-white/10 shrink-0" aria-label="Close player"><X className="w-4 h-4" /></button>
        <audio ref={ref} src={fileUrl(a.path)} preload="none" onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setLen(e.currentTarget.duration)} onTimeUpdate={(e) => { skip(e.currentTarget); setT(e.currentTarget.currentTime); }} onPlay={(e) => { setPlaying(true); skip(e.currentTarget); }} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ archive gate
   The latest issue is open to all. Older ones ask for a name and email once, so the
   firm knows who reads its archive; no password, no confirmation email. */
const READER_KEY = (slug) => `flipcraft_reader_${slug}`;
function readReader(slug) { try { return JSON.parse(localStorage.getItem(READER_KEY(slug)) || "null"); } catch { return null; } }

function TopicPicker({ topics, value, onChange }) {
  return (
    <div className="flex flex-wrap gap-2" data-testid="topic-picker">
      {topics.map(([t]) => {
        const on = value.some((v) => v.toLowerCase() === t.toLowerCase());
        return <button type="button" key={t} onClick={() => onChange(on ? value.filter((x) => x.toLowerCase() !== t.toLowerCase()) : [...value, t])} aria-pressed={on}
          className={`h-8 px-3 rounded-full text-[13px] transition-colors ${on ? "bg-white text-[color:var(--ink)]" : "border border-white/15 text-white/80 hover:bg-white/10"}`}>{on && <Check className="inline w-3.5 h-3.5 mr-1 -mt-0.5" />}{t}</button>;
      })}
    </div>
  );
}

function IndustrySelect({ lib, value, onChange, className }) {
  if (!lib.industries?.length) return null;
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={`${className} appearance-none ${value ? "" : "text-white/35"}`} aria-label="Your sector" data-testid="industry-select">
      <option value="" className="text-black">Your sector (optional)</option>
      {lib.industries.map((x) => <option key={x} value={x} className="text-black">{x}</option>)}
    </select>
  );
}

/* Every industry, narrowed as the reader types. Enter takes the first match. */
function IndustryFind({ all, onPick, compact }) {
  const [q, setQ] = useState("");
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = all.filter((x) => words.every((w) => x.toLowerCase().split(/[^a-z]+/).some((y) => y.startsWith(w))));
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (words.length && hits[0]) onPick(hits[0]); }} className="mt-3" role="search" aria-label="Find your industry" data-testid="lens-find">
      <div className="relative">
        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[color:var(--mist)]" aria-hidden="true" />
        <input autoFocus={!compact} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type your industry" aria-label="Type your industry" autoComplete="off" enterKeyHint="search"
          className="w-full h-11 rounded-xl bg-black/25 border border-white/15 pl-10 pr-3.5 text-[16px] placeholder:text-white/50 focus:outline-none focus:border-[color:var(--mist)]" data-testid="lens-find-input" />
      </div>
      <div className={`mt-3 flex flex-wrap content-start gap-2 ${compact ? "" : "max-h-[180px] overflow-y-auto lib-scroll"}`} aria-live="polite">
        {hits.map((x) => <button type="button" key={x} onClick={() => onPick(x)} className="h-8 px-3 rounded-full border border-white/15 text-[13px] text-white/85 hover:bg-white/10" data-testid="lens-pick">{x}</button>)}
        {!hits.length && <p className="text-[13.5px] text-white/65 py-1.5">Nothing by that name yet. Try a broader word, such as retail or energy.</p>}
      </div>
    </form>
  );
}

/* Up to three industries, picked like topics. "Other" is left off: it gives the page nothing to work with. */
function IndustryPicker({ lib, value, onChange }) {
  const all = (lib.industries || []).filter((x) => x !== "Other");
  const [more, setMore] = useState(false);
  if (!all.length) return null;
  const full = value.length >= 3;
  const quick = [...LENS_QUICK, "Trading and distribution", "Infrastructure and logistics"];
  const shown = more ? all : all.filter((x) => quick.includes(x) || value.includes(x));
  return (
    <div className="flex flex-wrap gap-2" data-testid="industry-picker">
      {shown.map((x) => {
        const on = value.includes(x);
        return <button type="button" key={x} disabled={!on && full} onClick={() => onChange(on ? value.filter((v) => v !== x) : [...value, x])} aria-pressed={on}
          className={`h-8 px-3 rounded-full text-[13px] transition-colors disabled:opacity-35 ${on ? "bg-[color:var(--mist)] text-[color:var(--ink)]" : "border border-white/15 text-white/80 hover:bg-white/10"}`}>{on && <Check className="inline w-3.5 h-3.5 mr-1 -mt-0.5" />}{x}</button>;
      })}
      {!more && shown.length < all.length && <button type="button" onClick={() => setMore(true)} className="h-8 px-3 rounded-full text-[13px] text-[color:var(--mist)] hover:bg-white/10" data-testid="industry-more">{all.length - shown.length} more industries</button>}
    </div>
  );
}

/* A known reader changing what comes first for them. */
/* Who the reader is decides how their space is written: one business, a group, or an adviser. */
const DESCRIBES = [
  ["one", "My company", "Your cards are written for your company's industry."],
  ["group", "A group of companies", "Across several industries? Pick up to three. Each card says which part of the group it touches."],
  ["adviser", "My clients", "For CAs, lawyers, CFOs and consultants. Cards come by topic, with what to tell your clients."],
];
function DescribesPicker({ value, onChange }) {
  return (
    <div className="grid gap-2" role="radiogroup" aria-label="Who are you reading for?" data-testid="describes-picker">
      {DESCRIBES.map(([k, t, d]) => (
        <button type="button" key={k} role="radio" aria-checked={value === k} onClick={() => onChange(k)} data-testid={`describes-${k}`}
          className={`text-left rounded-xl px-3.5 py-2.5 border transition-colors ${value === k ? "border-[color:var(--mist)] bg-white/[0.10]" : "border-white/12 bg-black/20 hover:bg-white/[0.06]"}`}>
          <span className="flex items-center gap-2 text-[14.5px]"><span className={`w-3.5 h-3.5 rounded-full border shrink-0 ${value === k ? "border-[color:var(--mist)] bg-[color:var(--mist)]" : "border-white/40"}`} />{t}</span>
          <span className="block text-[12.5px] text-white/50 mt-0.5 pl-[22px]">{d}</span>
        </button>
      ))}
    </div>
  );
}

/* A reader's own watchlist words: typed freely, with suggestions taken from the issues so
   spellings match what the issues actually say. */
const WATCH_MAX = 5;
function WordInput({ slug, value, onChange }) {
  const [q, setQ] = useState("");
  const [sugg, setSugg] = useState([]);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setSugg([]); return undefined; }
    let live = true;
    const h = setTimeout(() => publicApi.get(`/public/libraries/${slug}/watch/suggest`, { params: { q: t } })
      .then((r) => { if (live) setSugg((r.data.suggestions || []).filter((x) => !value.some((v) => v.toLowerCase() === x.toLowerCase()))); }).catch(() => {}), 200);
    return () => { live = false; clearTimeout(h); };
  }, [slug, q, value]);
  const full = value.length >= WATCH_MAX;
  const add = (w) => {
    const t = (w || "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (t.length < 2 || full || value.some((v) => v.toLowerCase() === t.toLowerCase())) { setQ(""); return; }
    onChange([...value, t]); setQ(""); setSugg([]);
  };
  return (
    <div data-testid="word-input">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-2">
          {value.map((w) => (
            <span key={w} className="h-8 pl-3 pr-1 rounded-full bg-white text-[color:var(--ink)] text-[13px] inline-flex items-center gap-1">{w}
              <button type="button" onClick={() => onChange(value.filter((x) => x !== w))} aria-label={`Remove ${w}`} className="w-6 h-6 grid place-items-center rounded-full hover:bg-black/10"><X className="w-3.5 h-3.5" /></button>
            </span>
          ))}
        </div>
      )}
      {!full && (
        <div className="relative">
          <input value={q} onChange={(e) => setQ(e.target.value)} maxLength={40}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(sugg.find((x) => x.toLowerCase() === q.trim().toLowerCase()) || q); } }}
            placeholder={value.length ? "Add another" : "For example TDS on rent, SEZ, Section 194Q"}
            className="w-full h-11 rounded-xl bg-black/25 border border-white/15 px-3.5 text-[15px] focus:outline-none focus:border-[color:var(--mist)] transition-colors" data-testid="word-input-field" />
          {sugg.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5" data-testid="word-suggest">
              {sugg.map((x) => <button type="button" key={x} onClick={() => add(x)} className="h-7 px-2.5 rounded-full border border-white/15 text-[12.5px] text-white/80 hover:bg-white/10">+ {x}</button>)}
            </div>
          )}
        </div>
      )}
      <p className="text-[12.5px] text-white/45 mt-2">{full ? "That's five. Remove one to add another." : "Press Enter to add. We look for it in every new issue."}</p>
    </div>
  );
}

function PrefsDialog({ slug, lib, topics, profile, onClose, onSaved }) {
  const [industries, setIndustries] = useState(() => profile?.industries?.length ? profile.industries : profile?.industry ? [profile.industry] : []);
  const [interests, setInterests] = useState(() => [...(profile?.interests || []), ...(profile?.also || []).filter((t) => !(profile?.interests || []).includes(t))]);
  const [describes, setDescribes] = useState(profile?.describes || "one");
  const [words, setWords] = useState(() => profile?.words || []);
  const [busy, setBusy] = useState(false);
  useEffect(() => { const k = (e) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const first = (profile?.name || "").split(" ")[0];
  const field = "w-full h-11 rounded-xl bg-black/25 border border-white/15 px-3.5 text-[15px] focus:outline-none focus:border-[color:var(--mist)] transition-colors";
  // topics already on their profile stay pickable even if the current shelf doesn't list them
  const all = [...topics, ...interests.filter((t) => !topics.some(([x]) => x.toLowerCase() === t.toLowerCase())).map((t) => [t, 0])];
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    try { const { data } = await publicApi.put(`/public/libraries/${slug}/me`, { industries, interests, describes, words }); onSaved(data); onClose(); toast.success("Saved. Your watchlist now comes first."); }
    catch (err) { toast.error(errMsg(err)); setBusy(false); }
  };
  return (
    <div className="absolute inset-0 z-50 grid place-items-center p-3 sm:p-6 lib-spot-in" role="dialog" aria-modal="true" aria-label="Your watchlist" data-testid="prefs-dialog">
      <button className="absolute inset-0 w-full h-full bg-[#081320]/80 backdrop-blur-sm cursor-default" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <form onSubmit={save} className="lib-solid lib-spot relative w-[min(520px,100%)] max-h-full overflow-y-auto lib-scroll rounded-3xl p-6 sm:p-8 space-y-5">
        <button type="button" onClick={onClose} className="absolute right-4 top-4 w-9 h-9 grid place-items-center rounded-full hover:bg-white/10" aria-label="Close"><X className="w-4 h-4" /></button>
        <div>
          <p className="lib-cond text-[13px] text-[color:var(--mist)]">Your edition</p>
          <h2 className="mt-1 text-[26px] font-light leading-tight">{first ? `${first}, what should come first?` : "What should come first?"}</h2>
          <p className="mt-2 text-[14px] text-white/60 leading-relaxed">Pick the subjects you watch, and add words of your own. They lead every visit, the dates to act on, and your short audio briefing.</p>
        </div>
        <TopicPicker topics={all} value={interests} onChange={setInterests} />
        <div>
          <p className="text-[13px] text-white/55 mb-2">Your own words, up to {WATCH_MAX}</p>
          <WordInput slug={slug} value={words} onChange={setWords} />
        </div>
        <div>
          <p className="text-[13px] text-white/55 mb-2">Who are you reading for?</p>
          <DescribesPicker value={describes} onChange={setDescribes} />
        </div>
        {lib.industries?.length > 0 && describes !== "adviser" && (
          <div>
            <p className="text-[13px] text-white/55 mb-2">{describes === "group" ? "Your group's industries, up to 3" : "Your company's industry"}</p>
            <IndustryPicker lib={lib} value={industries} onChange={setIndustries} />
            <p className="text-[12.5px] text-white/45 mt-2">You'll get each update in a few lines, read from your industry's side, and Ask will point out what matters for a business like yours.</p>
          </div>
        )}
        <button disabled={busy} className="w-full h-12 rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium disabled:opacity-60 flex items-center justify-center gap-2" data-testid="prefs-save">{busy && <Loader2 className="w-4 h-4 animate-spin" />}Save my watchlist</button>
      </form>
    </div>
  );
}

/* The first thing a known reader sees: this month's updates on their own subjects. */
/* The firm's logo leads to its website. A tap on it by mistake shouldn't take a reader out of
   the issue, so it asks first; the website opens in a new tab and the issue stays here. */
function LeaveSite({ href, name, children }) {
  const [ask, setAsk] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!ask) return undefined;
    const off = (e) => { if (!box.current?.contains(e.target)) setAsk(false); };
    const esc = (e) => { if (e.key === "Escape") setAsk(false); };
    document.addEventListener("pointerdown", off); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", off); document.removeEventListener("keydown", esc); };
  }, [ask]);
  const site = href.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  return (
    <span ref={box} className="relative shrink-0">
      <button onClick={() => setAsk((v) => !v)} aria-expanded={ask} aria-label={`${name} website`} className="block" data-testid="brand-logo">{children}</button>
      {ask && (
        <div className="absolute left-0 top-12 z-50 w-[272px] rounded-2xl lib-solid p-4 lib-spot-in" role="dialog" aria-label="Leave the Communique" data-testid="leave-site">
          <p className="text-[14.5px] text-white leading-snug">Visit {site}?</p>
          <p className="text-[13px] text-white/60 mt-1 leading-snug">The firm's website opens in a new tab. This issue stays open here.</p>
          <div className="flex gap-2 mt-3">
            <a href={href} target="_blank" rel="noopener noreferrer" onClick={() => setAsk(false)} className="h-9 px-4 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium inline-flex items-center" data-testid="leave-site-go">Open website</a>
            <button onClick={() => setAsk(false)} className="h-9 px-4 rounded-full text-[13.5px] text-white/80 hover:bg-white/10" data-testid="leave-site-stay">Stay here</button>
          </div>
        </div>
      )}
    </span>
  );
}

/* One update on the reader's watchlist as a paper card: a plain headline and two sentences,
   the same neutral words the share image uses (written once per update, kept for everyone). */
function TopicCard({ slug, lib, x, i, onOpen, onSpot }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    publicApi.get(`/public/libraries/${slug}/share`, { params: { flipbook_id: x.it.flipbook_id, page: x.page, title: x.title, section: x.section || "" }, timeout: 60000 })
      .then((r) => { spotText.set(`${x.it.flipbook_id}:${x.page}`, r.data); if (live) setD(r.data); }).catch(() => { if (live) setD({ headline: x.title, summary: "" }); });
    return () => { live = false; };
  }, [slug, x.it.flipbook_id, x.page, x.title, x.section]);
  const share = async (e) => {
    e.stopPropagation(); setBusy(true);
    try { const r = await shareInsight({ slug, lib, c: { title: x.title, section: x.section, page: x.page }, it: x.it }); if (r === "downloaded") toast.success("Image saved. Share it from your photos."); }
    catch { toast.error("Couldn't make the image just now"); }
    setBusy(false);
  };
  return (
    <div role="button" tabIndex={0} onClick={() => (onSpot ? onSpot() : onOpen(x.it, x.page))} onKeyDown={(e) => { if (e.key === "Enter") (onSpot ? onSpot() : onOpen(x.it, x.page)); }} onMouseEnter={() => prefetch(x.it)}
      className="shrink-0 w-[272px] sm:w-[300px] snap-start text-left rounded-[22px] bg-[color:var(--paper)] text-[color:var(--ink)] p-5 shadow-[0_18px_40px_-24px_rgba(0,0,0,0.7)] hover:-translate-y-0.5 transition-transform group lib-swap flex flex-col cursor-pointer" style={{ animationDelay: `${i * 50}ms` }} data-testid={`for-you-${i}`}>
      <span className="flex flex-wrap gap-1.5">
        {x.tags.map((t) => <span key={t} className={`lib-cond inline-flex h-6 px-2.5 rounded-full text-[12px] items-center ${x.words?.includes(t) ? "border border-[color:var(--navy)] text-[color:var(--navy)]" : "bg-[color:var(--navy)] text-white"}`}>{t}</span>)}
      </span>
      {d ? (
        <>
          <span className="block mt-3 text-[17px] leading-snug font-medium line-clamp-3">{d.headline || x.title}</span>
          {d.summary && <span className="block mt-2 text-[14px] leading-relaxed text-[#3c4f63] line-clamp-4">{d.summary}</span>}
        </>
      ) : (
        <span className="block mt-3 space-y-2" aria-label="Preparing"><span className="block h-4 rounded bg-black/10 w-[90%] animate-pulse" /><span className="block h-4 rounded bg-black/10 w-[70%] animate-pulse" /><span className="block h-3 rounded bg-black/[0.06] w-[95%] mt-4 animate-pulse" /><span className="block h-3 rounded bg-black/[0.06] w-[80%] animate-pulse" /></span>
      )}
      <span className="mt-auto pt-4 flex items-center justify-between gap-2 text-[12.5px] text-[#5b6b7d]">
        <span className="lib-cond truncate">{issueName(x.it)}, page {x.page + 1}</span>
        <span className="flex items-center gap-1 shrink-0">
          <button onClick={share} disabled={busy} aria-label="Share this insight" className="w-8 h-8 rounded-full grid place-items-center hover:bg-black/[0.06]" data-testid={`for-you-share-${i}`}>{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Share2 className="w-4 h-4" />}</button>
          <button onClick={(e) => { e.stopPropagation(); onOpen(x.it, x.page); }} className="font-medium text-[color:var(--navy)] hover:underline underline-offset-4" data-testid={`for-you-read-${i}`}>Read it →</button>
        </span>
      </span>
    </div>
  );
}

// The heading a page falls under, for a match found in the page text.
function headOf(it, page) {
  const hs = flatHeads(it).filter((h) => h.page != null && h.page <= page);
  return hs.length ? hs.reduce((a, b) => (b.page >= a.page ? b : a)) : { title: issueName(it), section: "", idx: page };
}

/* The reader's watchlist: subjects from our list and up to five words of their own, with the
   latest updates on them as paper cards, each update once with every item it touches. */
function ForYou({ slug, lib, items, profile, onOpen, onTune, onAsk = null, onJoin = null, compact = false, narrow = false, switcher = null, boxed = false }) {
  const mine = useMine();
  const [found, setFound] = useState(null);
  const [spotsAt, setSpotsAt] = useState(null);
  const wordsKey = mine.words.join("|");
  useEffect(() => {
    if (!slug || !wordsKey) { setFound(null); return undefined; }
    let live = true;
    publicApi.get(`/public/libraries/${slug}/watch`, { params: { words: wordsKey } }).then((r) => { if (live) setFound(r.data); }).catch(() => { if (live) setFound({ words: [] }); });
    return () => { live = false; };
  }, [slug, wordsKey]);
  const picks = useMemo(() => {
    const out = picksFor(items, mine).map((x) => ({ ...x, words: [] }));
    const at = new Map(out.map((x) => [`${x.it.flipbook_id}:${x.page}`, x]));
    (found?.words || []).forEach(({ word, results }) => results.forEach((r) => {
      const it = items.find((i) => i.flipbook_id === r.flipbook_id);
      if (!it) return;
      const key = `${r.flipbook_id}:${r.page}`;
      if (at.has(key)) { const y = at.get(key); if (!y.tags.includes(word)) { y.tags.push(word); y.words.push(word); } return; }
      if (out.length >= 10) return;
      const h = headOf(it, r.page);
      const y = { it, page: r.page, title: h.title, section: h.section, idx: `w${r.page}`, topic: word, tags: [word], words: [word] };
      at.set(key, y); out.push(y);
    }));
    return out;
  }, [items, mine, found]);
  const pad = narrow ? "" : compact ? "px-4" : "px-4 sm:px-8 lg:px-12";
  if (!mine.topics.length && !mine.words.length) {
    return (
      <section className={`${pad} ${compact ? "pt-4" : "pt-2 pb-8"}`} data-testid="for-you-invite">
        <button onClick={onTune} className="w-full max-w-3xl text-left rounded-2xl lib-glass px-5 py-4 flex items-center gap-4 hover:bg-white/[0.12] transition-colors">
          <span className="flex-1 min-w-0">
            <span className="block text-[16px]">Start your watchlist</span>
            <span className="block text-[13.5px] text-white/60 mt-0.5">Add the laws and words you keep an eye on, such as GST, FEMA or "TDS on rent". Each issue opens with what moved on them.</span>
          </span>
          <span className="hidden sm:inline-flex h-9 px-4 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium items-center shrink-0">Start a watchlist</span>
        </button>
      </section>
    );
  }
  const latest = items.find((i) => !undated(i));
  const inLatest = latest ? picks.filter((x) => x.it.flipbook_id === latest.flipbook_id).length : 0;
  const quiet = (found?.words || []).filter((w) => !w.latest).map((w) => w.word);
  const watched = [...mine.topics, ...mine.words];
  const month = latest ? monthOf(latest) : "this month";
  const headline = inLatest ? `${inLatest} ${inLatest === 1 ? "update" : "updates"} on your watchlist in ${month}` : `Nothing new on your watchlist in ${month}`;
  return (
    <section className={switcher || boxed ? "rounded-3xl bg-[#11253c] border border-[rgba(157,184,212,0.2)] px-6 pt-5 pb-5 overflow-hidden" : `${compact ? "pt-4" : "pt-2 pb-8"}`} aria-label="Your watchlist" data-testid="for-you">
      {switcher && <div className="flex justify-end mb-1">{switcher}</div>}
      <div className={`${switcher || boxed ? "" : pad} flex items-start justify-between gap-4 mb-3`}>
        <div className="min-w-0">
          <p className="text-[13px] text-[color:var(--mist)]">Your watchlist</p>
          <h2 className={`${compact ? "text-[20px]" : "text-[24px]"} font-light leading-tight mt-1`} data-testid="watch-headline">{headline}</h2>
          <p className="mt-2 flex flex-wrap gap-1.5" data-testid="watch-items">
            {watched.slice(0, 8).map((t) => <span key={t} className="lib-cond h-6 px-2.5 rounded-full border border-white/15 text-[12px] text-white/75 inline-flex items-center">{t}</span>)}
            {watched.length > 8 && <span className="lib-cond h-6 px-1 text-[12px] text-white/50 inline-flex items-center">and {watched.length - 8} more</span>}
          </p>
        </div>
        <span className="shrink-0 flex items-center gap-1">
          {picks.length > 0 && <button onClick={() => setSpotsAt(0)} className="h-9 px-3.5 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium flex items-center gap-1.5" data-testid="watch-spots"><Play className="w-3.5 h-3.5 fill-current" />Spots</button>}
          <button onClick={onTune} className="h-9 px-3.5 rounded-full text-[13.5px] text-white/75 hover:text-white hover:bg-white/10 flex items-center gap-2" data-testid="for-you-edit" aria-label="Edit your watchlist"><SlidersHorizontal className="w-4 h-4" /><span className="hidden sm:inline">Edit</span></button>
        </span>
      </div>
      {picks.length === 0 ? (
        <p className={`${switcher || boxed ? "" : pad} text-[14.5px] text-white/60`}>Nothing on your watchlist in the latest issues. Past issues are a tab away, and Ask SDU can search them all.</p>
      ) : (
        <div className={`lib-shelf flex gap-3.5 overflow-x-auto snap-x snap-mandatory ${switcher || boxed ? "" : pad} ${compact ? "scroll-px-4" : narrow ? "" : "scroll-px-4 sm:scroll-px-8 lg:scroll-px-12"} pt-1 pb-3`}>
          {picks.map((x, i) => <TopicCard key={`${x.it.flipbook_id}-${x.page}`} slug={slug} lib={lib} x={x} i={i} onOpen={onOpen} onSpot={() => setSpotsAt(i)} />)}
        </div>
      )}
      {spotsAt !== null && <Spots slug={slug} lib={lib} start={spotsAt} onAsk={onAsk} onJoin={onJoin || onTune} onClose={() => setSpotsAt(null)} onOpen={(it, pg) => { setSpotsAt(null); onOpen(it, pg); }}
        spots={picks.map((x) => ({ kind: "card", key: `${x.it.flipbook_id}:${x.page}`, it: x.it, tags: x.tags, fetch: true, c: { headline: x.title, section: x.section || "", page: x.page } }))} />}
      {quiet.length > 0 && <p className={`${switcher || boxed ? "" : pad} mt-1 text-[13px] text-white/50`} data-testid="watch-quiet">Nothing on {quiet.map((w) => `“${w}”`).join(", ").replace(/, ([^,]*)$/, " or $1")} in {month}.</p>}
    </section>
  );
}

/* ------------------------------------------------------------------ in short, for your industry
   Each update of the latest issue retold in under 60 words from one industry's side, as
   swipeable cards. Readers who picked industries get theirs; anyone else can pick one here. */
const LENS_KEY = (slug) => `fc_lens_${slug}`;
const LENS_QUICK = ["Real estate and construction", "Mining and metals", "Banking and NBFC", "Manufacturing", "IT and IT-enabled services", "Healthcare and pharma"];
const LENS_ICON = { "Real estate and construction": Building2, "Mining and metals": Pickaxe, "Banking and NBFC": Landmark, Manufacturing: Factory, "IT and IT-enabled services": Monitor, "Healthcare and pharma": HeartPulse };
const lensShort = (x) => x.replace(/ and .*$/, "").replace(/,.*$/, "");

/* The briefs as a deck of cards, full screen, the way short-news apps read: flick the top
   card off to the left, right or up and the next one rises. When an issue runs out, the deck
   carries on into the issue before it, so there is always another card. */
const lensFetch = async (slug, industry, fid, alive) => {
  for (let i = 0; i < 25 && alive(); i++) {
    const { data } = await publicApi.get(`/public/libraries/${slug}/lens`, { params: { industry, fid }, timeout: 70000 });
    if (data.status !== "preparing") return data;
    await new Promise((r) => setTimeout(r, 4000));
  }
  return { status: "off", cards: [] };
};

function LensReel({ slug, lib, items, industry, first, start = 0, onOpen, onJoin, onClose }) {
  const brand = shortName(lib.brand?.name) || "SDU";
  // monthly issues, newest first, starting from the one the cards came from
  const issues = useMemo(() => {
    const m = items.filter((i) => i.shelf === "monthly" && !undated(i));
    const k = m.findIndex((i) => i.flipbook_id === first.fid);
    return k >= 0 ? m.slice(k) : m;
  }, [items, first.fid]);
  const build = (issue, data) => {
    const cards = (data.cards || []).map((c) => ({ kind: c.locked ? "locked" : "card", c, issue }));
    if (cards.some((x) => x.kind === "locked")) cards.push({ kind: "join", issue });
    return cards;
  };
  const [queue, setQueue] = useState(() => build(issues[0], first));
  const [pos, setPos] = useState(start);
  const [next, setNext] = useState(1); // index in issues of the next one to load
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const top = useRef(null);
  const drag = useRef(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  // keep two issues' worth of cards ahead of the reader
  useEffect(() => {
    if (loading || done || queue.some((x) => x.kind === "join") || pos < queue.length - 3) return;
    if (next >= issues.length) { setDone(true); return; }
    const issue = issues[next];
    setLoading(true);
    lensFetch(slug, industry, issue.flipbook_id, () => live.current)
      .then((data) => {
        if (!live.current) return;
        const more = build(issue, data);
        setQueue((q) => (more.length ? [...q, { kind: "issue", issue, n: more.filter((x) => x.kind !== "join").length }, ...more] : q));
        setNext((n) => n + 1);
      })
      .catch((e) => { if (!live.current) return; if (e?.response?.status === 401) setQueue((q) => [...q, { kind: "join", issue, past: true }]); else setNext((n) => n + 1); })
      .finally(() => live.current && setLoading(false));
  }, [pos, queue, loading, done, next, issues, slug, industry]); // eslint-disable-line react-hooks/exhaustive-deps

  const atEnd = pos >= queue.length;
  const fly = (dir) => {
    const el = top.current;
    if (atEnd) return;
    if (!el || reduceMotion()) { setPos((p) => p + 1); return; }
    const w = window.innerWidth;
    const [x, y, r] = dir === "up" ? [0, -window.innerHeight, 0] : [(dir === "left" ? -1 : 1) * (w * 0.75 + 300), 40, dir === "left" ? -24 : 24];
    el.style.transition = "transform 320ms cubic-bezier(0.3, 0.7, 0.4, 1), opacity 320ms ease";
    el.style.transform = `translate(${x}px, ${y}px) rotate(${r}deg)`;
    el.style.opacity = "0";
    setTimeout(() => live.current && setPos((p) => p + 1), 230);
  };
  const back = () => setPos((p) => Math.max(0, p - 1));
  useEffect(() => {
    const k = (e) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); fly("right"); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); fly("left"); }
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); e.key === "ArrowUp" ? fly("up") : back(); }
      else if (e.key === "Backspace") back();
    };
    window.addEventListener("keydown", k);
    const prev = document.body.style.overflow; document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", k); document.body.style.overflow = prev; };
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // the top card follows the finger or the mouse, then flies off or springs back
  const down = (e) => {
    if (e.button > 0 || e.target.closest("button, a")) return;
    drag.current = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.currentTarget.style.transition = "none";
  };
  const move = (e) => {
    const d = drag.current; if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    e.currentTarget.style.transform = `translate(${dx}px, ${Math.min(dy, 40) * (Math.abs(dy) > Math.abs(dx) ? 1 : 0.25)}px) rotate(${dx / 18}deg)`;
    const tint = Math.min(1, Math.abs(dx) / 160);
    e.currentTarget.style.setProperty("--tint", tint.toFixed(2));
  };
  const up = (e) => {
    const d = drag.current; drag.current = null; if (!d) return;
    const el = e.currentTarget; const dx = e.clientX - d.x, dy = e.clientY - d.y;
    const v = Math.hypot(dx, dy) / Math.max(1, performance.now() - d.t);
    el.style.setProperty("--tint", "0");
    if (-dy > Math.abs(dx) && (-dy > 110 || (v > 0.6 && -dy > 40))) return fly("up");
    if (Math.abs(dx) > Math.min(140, el.offsetWidth * 0.3) || (v > 0.6 && Math.abs(dx) > 40)) return fly(dx < 0 ? "left" : "right");
    el.style.transition = "transform 420ms cubic-bezier(0.2, 1.4, 0.4, 1)";
    el.style.transform = "";
  };

  const item = queue[pos];
  const inIssue = item && item.kind !== "issue" ? queue.slice(0, pos + 1).filter((x) => x.issue?.flipbook_id === item.issue?.flipbook_id && (x.kind === "card" || x.kind === "locked")).length : 0;
  const ofIssue = item ? queue.filter((x) => x.issue?.flipbook_id === item.issue?.flipbook_id && (x.kind === "card" || x.kind === "locked")).length : 0;
  const face = (x) => {
    if (x.kind === "issue") return (
      <div className="flex-1 flex flex-col justify-center items-start">
        <p className="lib-cond text-[13px] text-[color:var(--mist)]">Earlier</p>
        <p className="mt-2 text-[40px] font-light leading-none tracking-[-0.02em]">{issueName(x.issue)}</p>
        <p className="mt-4 text-[15px] text-white/65 leading-relaxed">{x.n} {x.n === 1 ? "brief" : "briefs"} for {industry.toLowerCase()} from this issue. Keep swiping.</p>
      </div>
    );
    if (x.kind === "join") return (
      <div className="flex-1 flex flex-col justify-center items-start">
        <p className="mt-3 text-[26px] font-light leading-tight">{x.past ? "Keep going through past issues" : "Read every brief, free"}</p>
        <p className="mt-3 text-[15px] text-white/65 leading-relaxed">Register once to read all the briefs for {industry.toLowerCase()}{lib.archive_gate ? ", every past issue," : ""} and your own edition of the {lib.title}.</p>
        <button onClick={() => { onClose(); onJoin?.(); }} className="mt-6 h-11 px-5 rounded-full bg-white text-[color:var(--ink)] text-[14.5px] font-medium" data-testid="reel-join">Register free</button>
      </div>
    );
    const c = x.c;
    return (<>
      <div className="flex items-center gap-2">
        <span className="lib-cond inline-flex h-6 px-2.5 rounded-full bg-white/10 text-[12px] text-white/85 items-center truncate max-w-[55%]">{sectionTopic(c.section) || c.section}</span>
        {c.relevance === "high" && <span className="lib-cond inline-flex h-6 px-2.5 rounded-full bg-[rgba(157,184,212,0.2)] text-[12px] text-[color:var(--mist)] items-center">Most relevant</span>}
        <span className="ml-auto lib-cond text-[12px] text-white/40 shrink-0">{issueName(x.issue)}</span>
      </div>
      <h3 className="mt-5 text-[23px] sm:text-[25px] leading-[1.2] font-normal tracking-[-0.01em] text-white">{c.headline}</h3>
      {x.kind === "locked" ? (
        <div className="mt-5 flex-1 space-y-2.5" aria-hidden="true">{[94, 100, 88, 97, 62].map((w, k) => <span key={k} className="block h-3 rounded-full bg-white/[0.08]" style={{ width: `${w}%` }} />)}</div>
      ) : <p className="mt-4 text-[16.5px] sm:text-[17px] leading-[1.6] text-white/80 flex-1">{c.brief}</p>}
      <div className="mt-6 flex items-center justify-between gap-3">
        {x.kind === "locked"
          ? <button onClick={() => { onClose(); onJoin?.(); }} className="h-10 px-4 rounded-full bg-white text-[color:var(--ink)] text-[14px] font-medium">Read it free</button>
          : <button onClick={() => { onClose(); onOpen(x.issue, c.page); }} className="lib-cond text-[14px] text-[color:var(--mist)] hover:text-white" data-testid="reel-open">Read the full update, page {(c.page ?? 0) + 1} →</button>}
      </div>
    </>);
  };
  return createPortal(
    <div className="lib fixed inset-0 z-[90] flex flex-col text-white lib-spot-in select-none" style={{ background: "radial-gradient(120% 80% at 50% 0%, #16304d 0%, #0a1626 55%, #060d18 100%)" }} role="dialog" aria-modal="true" aria-label={`In short, for ${industry}`} data-testid="lens-reel">
      <div className="shrink-0 flex items-center gap-3 px-4 sm:px-6 pt-[max(14px,env(safe-area-inset-top))] pb-2">
        <div className="min-w-0 flex-1">
          <p className="lib-cond text-[13px] text-[color:var(--mist)] truncate">In short · {industry}</p>
          {item && item.kind !== "issue" && item.kind !== "join" && <p className="text-[13px] text-white/55 mt-0.5 tabular-nums">{issueName(item.issue)} · {inIssue} of {ofIssue}</p>}
        </div>
        <button onClick={onClose} className="w-10 h-10 grid place-items-center rounded-full bg-white/10 hover:bg-white/20" aria-label="Close" data-testid="reel-close"><X className="w-5 h-5" /></button>
      </div>
      <div className="flex-1 min-h-0 grid place-items-center px-4 py-3 relative">
        <div className="relative w-[min(92vw,460px)] h-[min(100%,600px)]">
          {atEnd ? (
            <div className="absolute inset-0 rounded-[28px] border border-white/10 p-7 flex flex-col justify-center items-start" data-testid="reel-end">
              {loading ? <p className="text-[16px] text-white/70 flex items-center gap-2"><Loader2 className="w-5 h-5 animate-spin" />Reading the previous issue for {industry.toLowerCase()}...</p> : (<>
                <p className="text-[26px] font-light leading-tight">You're all caught up</p>
                <p className="mt-3 text-[15px] text-white/65 leading-relaxed">That's every brief for {industry.toLowerCase()} in the issues here. The full issues are in the library, and {brand} is a call away if any of this touches you.</p>
                <div className="mt-6 flex gap-2"><button onClick={() => setPos(0)} className="h-10 px-4 rounded-full bg-white/10 text-[14px] hover:bg-white/20">Start again</button><button onClick={onClose} className="h-10 px-4 rounded-full bg-white text-[color:var(--ink)] text-[14px] font-medium">Back to the library</button></div>
              </>)}
            </div>
          ) : queue.slice(pos, pos + 3).map((x, k) => (
            <article key={`${pos + k}-${x.kind}-${x.c?.idx ?? x.issue?.flipbook_id}`} ref={k === 0 ? top : null}
              onPointerDown={k === 0 ? down : undefined} onPointerMove={k === 0 ? move : undefined} onPointerUp={k === 0 ? up : undefined} onPointerCancel={k === 0 ? up : undefined}
              className={`reel-card absolute inset-0 rounded-[28px] p-6 sm:p-7 flex flex-col ${k === 0 ? "cursor-grab active:cursor-grabbing touch-none" : "pointer-events-none"}`}
              style={{ zIndex: 3 - k, transform: k ? `translateY(${k * 16}px) scale(${1 - k * 0.05})` : undefined, opacity: k === 2 ? 0.6 : 1, transition: "transform 300ms cubic-bezier(0.2, 0.8, 0.3, 1), opacity 300ms ease" }}
              data-testid={k === 0 ? "reel-top" : undefined}>
              {k < 2 ? face(x) : <div className="flex-1" />}
            </article>
          )).reverse()}
        </div>
      </div>
      <div className="shrink-0 flex items-center justify-center gap-3 px-4 pb-[max(18px,env(safe-area-inset-bottom))] pt-1">
        <button onClick={back} disabled={pos === 0} className="h-11 px-4 rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30 flex items-center gap-1.5 text-[14px]" data-testid="reel-back"><ChevronLeft className="w-4 h-4" />Back</button>
        <p className="text-[12.5px] text-white/45 text-center hidden sm:block w-[220px]">Flick a card left, right or up for the next. Arrow keys work too.</p>
        <p className="text-[12.5px] text-white/45 text-center sm:hidden">Flick a card away for the next</p>
        <button onClick={() => fly("left")} disabled={atEnd} className="h-11 px-4 rounded-full bg-white text-[color:var(--ink)] disabled:opacity-30 flex items-center gap-1.5 text-[14px] font-medium" data-testid="reel-next">Next<ChevronRight className="w-4 h-4" /></button>
      </div>
    </div>,
    document.body
  );
}

function LensStrip({ slug, lib, items, profile, who = "", onOpen, onTune, onJoin, onPicked = null, onTopics = null, compact = false, narrow = false }) {
  const theirs = useMemo(() => (profile?.industries?.length ? profile.industries : profile?.industry ? [profile.industry] : []).filter((x) => x && x !== "Other"), [profile]);
  const [picked, setPicked] = useState(() => { try { return localStorage.getItem(LENS_KEY(slug)) || ""; } catch { return ""; } });
  const [more, setMore] = useState(false);
  const options = theirs.length ? theirs : picked ? [picked] : [];
  const [cur, setCur] = useState("");
  const industry = options.includes(cur) ? cur : options[0] || "";
  const [res, setRes] = useState(null);
  const [reel, setReel] = useState(null); // the card to open the full-screen deck at
  // On a phone the cards read one at a time, Inshorts style: a full-width card, swipe for the next.
  const deck = useRef(null);
  const [at, setAt] = useState(0);
  // Phones and portrait tablets: one wide card in the middle with its neighbours peeking in.
  // Wider screens: a row of cards with arrows. Either way one swipe moves exactly one card.
  const cardW = narrow ? "snap-center snap-always shrink-0 w-full min-h-[290px]" : compact ? "snap-center snap-always shrink-0 w-[calc(100vw-48px)] max-w-[440px] min-h-[300px]"
    : "snap-center md:snap-start snap-always shrink-0 w-[min(560px,80vw)] md:w-[340px] min-h-[290px]";
  const frame = useRef(0);
  const [edge, setEdge] = useState({ start: true, end: false });
  const onDeck = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = deck.current; if (!el) return;
      const kids = [...el.children]; if (!kids.length) return;
      const row = !compact && !narrow && window.matchMedia("(min-width: 768px)").matches;
      // a row reads from its left edge; a single centred card from the middle
      const spot = row ? el.scrollLeft : el.scrollLeft + el.clientWidth / 2;
      let best = 0, gap = Infinity;
      kids.forEach((k, i) => { const d = Math.abs((row ? k.offsetLeft - kids[0].offsetLeft : k.offsetLeft + k.offsetWidth / 2) - spot); if (d < gap) { gap = d; best = i; } });
      setAt(best);
      setEdge({ start: el.scrollLeft <= 4, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4 });
    });
  };
  const go = (i) => {
    const el = deck.current; const kids = el ? [...el.children] : []; const k = kids[Math.max(0, Math.min(i, kids.length - 1))]; if (!k) return;
    const center = compact || narrow || !window.matchMedia("(min-width: 768px)").matches;
    el.scrollTo({ left: center ? k.offsetLeft - (el.clientWidth - k.offsetWidth) / 2 : k.offsetLeft - kids[0].offsetLeft, behavior: reduceMotion() ? "auto" : "smooth" });
  };
  // Mouse: drag the row like a touch swipe; a short flick moves one card.
  const drag = useRef(null);
  const onDown = (e) => {
    if (e.pointerType !== "mouse" || e.button !== 0) return;
    const el = deck.current; if (!el) return;
    drag.current = { x: e.clientX, left: el.scrollLeft, moved: false, at };
  };
  const onMove = (e) => {
    const d = drag.current; const el = deck.current; if (!d || !el) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) > 5) { d.moved = true; el.style.scrollSnapType = "none"; el.style.cursor = "grabbing"; el.setPointerCapture?.(e.pointerId); }
    if (d.moved) el.scrollLeft = d.left - dx;
  };
  const onUp = (e) => {
    const d = drag.current; const el = deck.current; drag.current = null; if (!d || !el) return;
    el.style.cursor = "";
    if (!d.moved) return;
    const dx = e.clientX - d.x;
    el.style.scrollSnapType = "";
    go(Math.abs(dx) > 60 ? d.at + (dx < 0 ? 1 : -1) * Math.max(1, Math.round(Math.abs(dx) / 340)) : d.at);
    const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    el.addEventListener("click", stop, { capture: true, once: true }); // a drag never counts as a click on a card
    setTimeout(() => el.removeEventListener("click", stop, { capture: true }), 0);
  };
  // A slight tilt toward the pointer, so the card answers the mouse.
  const tilt = (e) => {
    if (drag.current?.moved || reduceMotion()) return;
    const c = e.currentTarget; const r = c.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    c.style.transform = `perspective(900px) rotateX(${(-y * 4).toFixed(2)}deg) rotateY(${(x * 5).toFixed(2)}deg) translateY(-3px)`;
    c.style.setProperty("--gx", `${((x + 0.5) * 100).toFixed(0)}%`); c.style.setProperty("--gy", `${((y + 0.5) * 100).toFixed(0)}%`);
  };
  const untilt = (e) => { e.currentTarget.style.transform = ""; };
  const onKey = (e) => { if (e.key === "ArrowRight") { e.preventDefault(); go(at + 1); } else if (e.key === "ArrowLeft") { e.preventDefault(); go(at - 1); } };
  // a one-time nudge on touch screens, so it's clear the cards move sideways
  const ready = res?.status === "ready" && (res?.cards || []).length > 1;
  useEffect(() => {
    if (!ready || reduceMotion() || !window.matchMedia("(hover: none)").matches) return undefined;
    try { if (localStorage.getItem("fc_lens_hint")) return undefined; localStorage.setItem("fc_lens_hint", "1"); } catch { return undefined; }
    const t1 = setTimeout(() => deck.current?.scrollBy({ left: 56, behavior: "smooth" }), 900);
    const t2 = setTimeout(() => deck.current?.scrollBy({ left: -56, behavior: "smooth" }), 1500);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [ready]);
  const all = (lib.industries || []).filter((x) => x !== "Other");
  useEffect(() => {
    if (!industry || !lib.ask_ai) { setRes(null); return; }
    let live = true, tries = 0, timer;
    setRes({ status: "loading", industry, cards: [] });
    const load = () => publicApi.get(`/public/libraries/${slug}/lens`, { params: { industry }, timeout: 70000 })
      .then((r) => { if (!live) return; setRes(r.data); if (r.data.status === "preparing" && ++tries < 30) timer = setTimeout(load, 4000); })
      .catch(() => live && setRes({ status: "off", industry, cards: [] }));
    load();
    return () => { live = false; clearTimeout(timer); };
  }, [slug, industry, lib.ask_ai, who]);
  const choose = (x) => { setPicked(x); setCur(x); setMore(false); onPicked?.(x); try { localStorage.setItem(LENS_KEY(slug), x); } catch { /* private mode */ } };
  const issue = items.find((i) => i.flipbook_id === (res?.fid || lib.public_fid)) || items.find((i) => i.flipbook_id === lib.public_fid);
  const pad = narrow ? "" : compact ? "px-4" : "px-4 sm:px-8 lg:px-12";
  if (!lib.ask_ai || !all.length || !issue) return null;
  if (res?.status === "off" && !options.length) return null;

  if (!industry) {
    const quick = LENS_QUICK.filter((x) => all.includes(x));
    return (
      <section className={`${pad} ${compact ? "pt-4" : narrow ? "" : "pb-8"}`} data-testid="lens-invite">
        <div className="max-w-3xl rounded-2xl lib-glass px-5 py-4">
          <p className="text-[16px]">Make this your own edition</p>
          <p className="text-[13.5px] text-white/60 mt-0.5">Pick your industry and read this month's updates in a few lines each, from your side of the table.</p>
          {more ? <IndustryFind all={all} onPick={choose} compact={compact} /> : compact ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {quick.map((x) => (
                <button key={x} onClick={() => choose(x)} className="h-8 px-3 rounded-full border border-white/15 text-[13px] text-white/85 hover:bg-white/10" data-testid="lens-pick">{lensShort(x)}</button>
              ))}
              <button onClick={() => setMore(true)} className="h-8 px-3 rounded-full text-[13px] text-[color:var(--mist)] hover:bg-white/10" data-testid="lens-more">More industries</button>
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-3 gap-2.5">
              {quick.map((x) => {
                const Icon = LENS_ICON[x];
                return (
                  <button key={x} onClick={() => choose(x)} className="min-w-0 rounded-xl border border-white/15 bg-black/20 px-3.5 py-3 text-left text-[14.5px] text-white/90 hover:bg-white/10 hover:border-[color:var(--mist)] transition-colors" data-testid="lens-pick">
                    <Icon className="w-[22px] h-[22px] text-[color:var(--mist)]" strokeWidth={1.6} aria-hidden="true" />
                    <span className="mt-2.5 block truncate">{lensShort(x)}</span>
                  </button>
                );
              })}
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-[13px]">
            {(more || !compact) && <button onClick={() => setMore(!more)} className="text-[color:var(--mist)] hover:text-white underline-offset-4 hover:underline" data-testid={more ? "lens-fewer" : "lens-more"}>{more ? "Show fewer" : "More industries"}</button>}
            {onTopics && <button onClick={onTopics} className="text-left text-white/60 hover:text-white underline-offset-4 hover:underline" data-testid="lens-topics">Or start a watchlist of the laws you follow</button>}
          </div>
        </div>
      </section>
    );
  }
  if (res?.status === "off") return null;
  const cards = res?.industry === industry ? res.cards || [] : [];
  const waiting = !cards.length && ["loading", "preparing"].includes(res?.status);
  return (
    <section className={`${compact ? "pt-4" : narrow ? "" : "pb-8"}`} aria-label={`In short, for ${industry}`} data-testid="lens">
      <div className={`${pad} flex ${narrow || compact ? "flex-col items-start gap-2" : "items-end justify-between gap-4"} mb-3`}>
        <div className="min-w-0">
          <p className="lib-cond text-[13px] text-[color:var(--mist)] flex items-center gap-2"><AlignLeft className="w-3.5 h-3.5" />{issueName(issue)}, in short</p>
          <h2 className={`${compact || narrow ? "text-[20px]" : "text-[26px]"} font-light leading-tight mt-1 truncate`}>For {industry.toLowerCase()}</h2>
        </div>
        <div className="shrink-0 flex items-center gap-1">
          {cards.length > 0 && !waiting && <button onClick={() => setReel(0)} className="h-9 px-3.5 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium flex items-center gap-1.5 mr-1" data-testid="lens-reel-open"><Play className="w-3.5 h-3.5 fill-current" /><span className="hidden sm:inline">Swipe through</span><span className="sm:hidden">Swipe</span></button>}
          {options.length > 1 && options.map((x) => (
            <button key={x} onClick={() => setCur(x)} aria-pressed={x === industry} className={`hidden sm:inline-flex h-8 px-3 rounded-full text-[13px] items-center ${x === industry ? "bg-white text-[color:var(--ink)]" : "text-white/75 hover:bg-white/10"}`}>{lensShort(x)}</button>
          ))}
          {theirs.length ? (
            <button onClick={onTune} className="h-9 px-3.5 rounded-full text-[13.5px] text-white/75 hover:text-white hover:bg-white/10 flex items-center gap-2" data-testid="lens-edit"><SlidersHorizontal className="w-4 h-4" /><span className="hidden sm:inline">Change</span></button>
          ) : (
            <select value={industry} onChange={(e) => choose(e.target.value)} aria-label="Read for another industry" className="h-9 max-w-[180px] rounded-full bg-white/10 border border-white/10 px-3 text-[13px] text-white/85 focus:outline-none" data-testid="lens-select">
              {all.map((x) => <option key={x} value={x} className="text-black">{x}</option>)}
            </select>
          )}
        </div>
      </div>
      {options.length > 1 && (
        <div className={`${pad} sm:hidden flex gap-2 mb-3 overflow-x-auto lib-noscroll`}>
          {options.map((x) => <button key={x} onClick={() => setCur(x)} aria-pressed={x === industry} className={`shrink-0 h-8 px-3 rounded-full text-[13px] ${x === industry ? "bg-white text-[color:var(--ink)]" : "border border-white/15 text-white/80"}`}>{lensShort(x)}</button>)}
        </div>
      )}
      {waiting ? (
        <div className={`lib-shelf flex gap-3 overflow-hidden ${pad} pb-2`} data-testid="lens-waiting">
          {[0, 1, 2].map((i) => (
            <div key={i} className="shrink-0 w-[300px] sm:w-[340px] h-[250px] rounded-2xl lib-glass p-5 animate-pulse" style={{ animationDelay: `${i * 150}ms` }}>
              {i === 0 && <p className="text-[13.5px] text-white/60 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Reading this issue for {industry.toLowerCase()}...</p>}
            </div>
          ))}
        </div>
      ) : cards.length === 0 ? (
        <p className={`${pad} text-[14.5px] text-white/60`}>Nothing in this issue is specific to {industry.toLowerCase()}. The general updates below still apply.</p>
      ) : (
        <>
        <div className="relative group/deck">
        <div ref={deck} onScroll={onDeck} onKeyDown={onKey} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDragStart={(e) => e.preventDefault()} tabIndex={0} role="region" aria-roledescription="carousel" aria-label={`Briefs for ${industry}. Use the arrow keys to move between them.`}
          className={`lib-shelf flex gap-3 overflow-x-auto overscroll-x-contain snap-x [@media(hover:hover)]:cursor-grab select-none snap-mandatory focus:outline-none ${pad} ${compact ? "scroll-px-4 lib-noscroll" : "scroll-px-4 sm:scroll-px-8 lg:scroll-px-12 max-md:lib-noscroll"} pb-2`} data-testid="lens-deck">
          {cards.map((c, i) => c.locked ? (
            <article key={`${industry}-${c.idx}`} onMouseMove={tilt} onMouseLeave={untilt} onClick={(e) => { if (!e.target.closest("button")) setReel(i); }} className={`${cardW} cursor-pointer lens-card rounded-2xl lib-glass p-5 flex flex-col`} style={{ animationDelay: `${i * 40}ms` }} data-testid={`lens-card-${i}`} data-locked="1">
              <div className="flex items-center gap-2">
                <span className="lib-cond inline-flex h-6 px-2.5 rounded-full bg-white/10 text-[12px] text-white/85 items-center truncate max-w-[60%]">{sectionTopic(c.section) || c.section}</span>
                {c.relevance === "high" && <span className="lib-cond inline-flex h-6 px-2.5 rounded-full bg-[rgba(157,184,212,0.2)] text-[12px] text-[color:var(--mist)] items-center">Most relevant</span>}
              </div>
              <h3 className="mt-3 text-[17px] leading-snug text-white">{c.headline}</h3>
              <div className="mt-3 space-y-2 flex-1" aria-hidden="true">
                {[92, 100, 84, 60].map((w, k) => <span key={k} className="block h-2.5 rounded-full bg-white/[0.09]" style={{ width: `${w}%` }} />)}
              </div>
              {i === cards.findIndex((k) => k.locked)
                ? <button onClick={onJoin} className="mt-4 self-start h-9 px-4 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium" data-testid={`lens-join-${i}`}>Read it free</button>
                : <button onClick={onJoin} className="mt-4 self-start lib-cond text-[13px] text-[color:var(--mist)] hover:text-white" data-testid={`lens-join-${i}`}>Free for registered readers</button>}
            </article>
          ) : (
            <article key={`${industry}-${c.idx}`} onMouseMove={tilt} onMouseLeave={untilt} onClick={(e) => { if (!e.target.closest("button")) setReel(i); }} className={`${cardW} cursor-pointer lens-card rounded-2xl lib-glass p-5 flex flex-col`} style={{ animationDelay: `${i * 40}ms` }} data-testid={`lens-card-${i}`}>
              <div className="flex items-center gap-2">
                <span className="lib-cond inline-flex h-6 px-2.5 rounded-full bg-white/10 text-[12px] text-white/85 items-center truncate max-w-[60%]">{sectionTopic(c.section) || c.section}</span>
                {c.relevance === "high" && <span className="lib-cond inline-flex h-6 px-2.5 rounded-full bg-[rgba(157,184,212,0.2)] text-[12px] text-[color:var(--mist)] items-center">Most relevant</span>}
              </div>
              <h3 className="mt-3 text-[17px] leading-snug text-white">{c.headline}</h3>
              <p className="mt-2 text-[14.5px] leading-relaxed text-white/75 flex-1">{c.brief}</p>
              <button onClick={() => onOpen(issue, c.page)} onMouseEnter={() => prefetch(issue)} className="mt-4 self-start lib-cond text-[13px] text-[color:var(--mist)] hover:text-white" data-testid={`lens-open-${i}`}>Read the full update, page {(c.page ?? 0) + 1} →</button>
            </article>
          ))}
          {cards.some((c) => c.locked) ? (
            <div className="snap-start shrink-0 w-[260px] rounded-2xl border border-[rgba(157,184,212,0.35)] bg-[rgba(157,184,212,0.08)] p-5 flex flex-col justify-center" data-testid="lens-invite-more">
              <p className="text-[16px] leading-snug">{cards.filter((c) => c.locked).length} more {cards.filter((c) => c.locked).length === 1 ? "brief" : "briefs"} for {industry.toLowerCase()} this month</p>
              <p className="mt-2 text-[13.5px] text-white/65 leading-relaxed">Register free and read every one, {lib.archive_gate ? "plus each past issue and" : "with"} your own edition of the {lib.title}.</p>
              <button onClick={onJoin} className="mt-4 self-start h-9 px-4 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium" data-testid="lens-join">Register free</button>
            </div>
          ) : (
          <div className={`${narrow ? "hidden" : ""} shrink-0 w-[220px] rounded-2xl border border-white/10 p-5 flex flex-col justify-center text-[13.5px] text-white/60 leading-relaxed`}>
            Short reads to help you spot what touches your business. The full page has the detail and the references, and {shortName(lib.brand?.name) || "we"} can look at your own facts with you.
          </div>
          )}
        </div>
        {!compact && !narrow && cards.length > 1 && <>
          <button onClick={() => go(at - 1)} disabled={edge.start} aria-label="Previous brief" data-testid="lens-prev"
            className="hidden [@media(hover:hover)]:grid absolute left-2 lg:left-5 top-1/2 -translate-y-1/2 w-11 h-11 place-items-center rounded-full lib-solid shadow-xl opacity-0 group-hover/deck:opacity-100 focus:opacity-100 disabled:!opacity-0 transition-opacity"><ChevronLeft className="w-5 h-5" /></button>
          <button onClick={() => go(at + 1)} disabled={edge.end} aria-label="Next brief" data-testid="lens-next"
            className="hidden [@media(hover:hover)]:grid absolute right-2 lg:right-5 top-1/2 -translate-y-1/2 w-11 h-11 place-items-center rounded-full lib-solid shadow-xl opacity-0 group-hover/deck:opacity-100 focus:opacity-100 disabled:!opacity-0 transition-opacity"><ChevronRight className="w-5 h-5" /></button>
        </>}
        </div>
        {cards.length > 1 && (
          <div className={`mt-2.5 flex items-center justify-center gap-3 ${compact || narrow ? "" : "md:hidden"}`} data-testid="lens-dots">
            {narrow && <button onClick={() => go(at - 1)} disabled={edge.start} aria-label="Previous brief" className="w-9 h-9 grid place-items-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30" data-testid="lens-prev"><ChevronLeft className="w-4 h-4" /></button>}
            <div className="flex items-center gap-1">
              {cards.map((c, i) => <button key={c.idx} onClick={() => go(i)} aria-label={`Brief ${i + 1}`} aria-current={i === Math.min(at, cards.length - 1)} className="h-6 grid place-items-center px-0.5"><span className={`block h-1.5 rounded-full transition-all duration-300 ${i === Math.min(at, cards.length - 1) ? "w-5 bg-white/85" : "w-1.5 bg-white/25"}`} /></button>)}
            </div>
            <span className="lib-cond text-[12px] text-white/45 tabular-nums" aria-live="polite">{Math.min(at, cards.length - 1) + 1} / {cards.length}</span>
            {narrow && <button onClick={() => go(at + 1)} disabled={edge.end} aria-label="Next brief" className="w-9 h-9 grid place-items-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-30" data-testid="lens-next"><ChevronRight className="w-4 h-4" /></button>}
          </div>
        )}
        </>
      )}
      {reel !== null && cards.length > 0 && <LensReel slug={slug} lib={lib} items={items} industry={industry} first={res} start={reel} onOpen={onOpen} onJoin={onJoin} onClose={() => setReel(null)} />}
    </section>
  );
}

/* ------------------------------------------------------------------ the reader's own space
   This month's cards, written for the reader (their industry, their group's industries, or
   for advisers, by topic; a personal edition where the firm has switched one on), on a belt
   that keeps going back through past issues. On a laptop the cards ride a curved 3D belt that
   drifts along by itself; on a phone they stack up and the reader swipes up through them.
   Cards they keep land on their desk and stack up, month by month, under the belt. */
// The reader's company as it should read in a headline: "sdu" becomes "SDU", "harbourline developers"
// becomes "Harbourline Developers", and the firm's own people just see "you".
const orgName = (org, lib) => {
  const o = (org || "").trim();
  if (!o) return "";
  const key = (t) => (t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if ([shortName(lib.brand?.name), lib.brand?.name].some((f) => f && key(f) === key(o))) return "";
  if (o !== o.toLowerCase()) return o; // they typed capitals: keep their spelling
  if (!/\s/.test(o) && o.length <= 5) return o.toUpperCase(); // "abc" is most likely an acronym
  return o.replace(/\b([a-z])/g, (m) => m.toUpperCase());
};
const greet = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };

const spaceCache = new Map();
function useSpace(slug, lib, items, keyNote, known, picked) {
  // blocks: one per issue, newest first: { fid, label, status, cards, note, aside, edition, next, locked }
  const ck = `${slug}|${picked}|${keyNote}|${known}`;
  const [blocks, setBlocks] = useState(() => spaceCache.get(ck) || []);
  const [busy, setBusy] = useState(false);
  const alive = useRef(0);
  // remember what's loaded, so moving between This month and Spots doesn't fetch it again
  useEffect(() => { if (blocks.length && blocks[0]?.status !== "preparing") spaceCache.set(ck, blocks); }, [blocks, ck]);
  const fetchBlock = useCallback(async (fid, run) => {
    for (let i = 0; i < 25 && alive.current === run; i++) {
      try {
        const { data } = await publicApi.get(`/public/libraries/${slug}/space`, { params: { fid, industry: picked || undefined }, timeout: 70000 });
        if (data.status !== "preparing" && !data.partial) return data;
        if (data.status === "ready" && data.cards?.length && i > 6) return data; // one industry is slow: show what's ready
      } catch (e) {
        if (e?.response?.status === 401) return { fid, status: "locked", cards: [] };
        return { fid, status: "off", cards: [] };
      }
      await new Promise((r) => setTimeout(r, 3500));
    }
    return { fid, status: "off", cards: [] };
  }, [slug, picked]);
  useEffect(() => {
    const run = ++alive.current;
    if (!items.length) return () => { alive.current++; };
    const hit = spaceCache.get(ck);
    if (hit) { setBlocks(hit); setBusy(false); return () => { alive.current++; }; }
    setBlocks([]); setBusy(true);
    fetchBlock(undefined, run).then((b) => { if (alive.current === run) { setBlocks([b]); setBusy(false); } });
    return () => { alive.current++; }; // eslint-disable-line react-hooks/exhaustive-deps
  }, [fetchBlock, keyNote, known, !!items.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const more = useCallback(() => {
    const last = blocks[blocks.length - 1];
    if (busy || !last || !last.next || last.status === "locked") return;
    const run = alive.current;
    setBusy(true);
    fetchBlock(last.next, run).then((b) => { if (alive.current === run) { setBlocks((l) => [...l, b]); setBusy(false); } });
  }, [blocks, busy, fetchBlock]);
  return { blocks, busy, more };
}

/* ------------------------------------------------------------------ shareable insight card
   One update as a branded image for WhatsApp: neutral wording written for anyone, the firm's
   name and line, the issue and page, and the link. No buttons, nothing about the reader. */
const SHARE_W = 84;
// the element that scrolls the page on a phone (the library's own panel, or the window)
const scrollerOf = (el) => { for (let e = el?.parentElement; e; e = e.parentElement) { if (/(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight) return e; } return document.scrollingElement; };
const wrapText = (ctx, text, width) => {
  const words = String(text || "").split(/\s+/).filter(Boolean); const lines = []; let line = "";
  for (const w of words) { const t = line ? `${line} ${w}` : w; if (ctx.measureText(t).width > width && line) { lines.push(line); line = w; } else line = t; }
  if (line) lines.push(line);
  return lines;
};
// the firm's own logo, turned white for the navy card; null when it can't be loaded
const INSIGHT_LOGO = "/insight-logo.svg";
const loadImage = (src) => new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => res(null); im.src = src; });
async function drawInsight({ headline, summary, section, issue, page, firm = "" }) {
  const W = 1080, H = 1350, P = 96;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const x = cv.getContext("2d");
  try { await document.fonts?.ready; } catch { /* fonts optional */ }
  const g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, "#204262"); g.addColorStop(1, "#0a1626");
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  const font = (w, size) => `${w} ${size}px Roboto, "Segoe UI", Helvetica, Arial, sans-serif`;
  x.textBaseline = "top";
  // the firm's own mark (white), the only branding on the card
  const mark = await loadImage(INSIGHT_LOGO);
  // a faint, oversized mark in the corner: if the card is cropped or forwarded on, it still says whose it is
  if (mark) {
    const ww = 760, wh = ww * (mark.naturalHeight || 235) / (mark.naturalWidth || 515);
    x.save(); x.globalAlpha = 0.05; x.drawImage(mark, W - ww + 170, H - wh - 150, ww, wh); x.restore();
  }
  let top = P;
  if (mark) {
    const w = 400, h = w * (mark.naturalHeight || 235) / (mark.naturalWidth || 515);
    x.drawImage(mark, P, P, w, h); top = P + h + 56;
  }
  x.fillStyle = "#9db8d4"; x.font = font(400, 30); const label = firm ? `${firm.toUpperCase()} SPOT` : "SPOT";
  x.fillText(section ? `${label}  ·  ${section.toUpperCase()}` : label, P, top);
  let y = top + 100;
  x.fillStyle = "#ffffff"; x.font = font(500, 66);
  for (const l of wrapText(x, headline, W - 2 * P).slice(0, 5)) { x.fillText(l, P, y); y += 82; }
  y += 30;
  if (summary) {
    x.fillStyle = "rgba(255,255,255,0.82)"; x.font = font(400, 40);
    for (const l of wrapText(x, summary, W - 2 * P).slice(0, 8)) { x.fillText(l, P, y); y += 58; }
  }
  const fy = H - P - 110;
  x.fillStyle = "rgba(157,184,212,0.35)"; x.fillRect(P, fy, W - 2 * P, 2);
  x.fillStyle = "#9db8d4"; x.font = font(400, 30); x.fillText([issue, page ? `page ${page}` : ""].filter(Boolean).join(", "), P, fy + 34);
  x.fillStyle = "#ffffff"; x.font = font(500, 30); x.fillText(firm ? `Spotted by ${firm}  ·  Integrity. Insight. Impact.` : "Integrity. Insight. Impact.", P, fy + 80);
  return new Promise((res) => cv.toBlob(res, "image/png"));
}
async function shareInsight({ slug, lib, c, it }) {
  const link = `${window.location.origin}/library/${slug}?item=${encodeURIComponent(it?.flipbook_id || "")}&page=${(c.page ?? 0) + 1}`;
  let d = {};
  try { d = (await publicApi.get(`/public/libraries/${slug}/share`, { params: { flipbook_id: it?.flipbook_id, page: c.page ?? 0, title: c.title || c.headline, section: c.section || "" } })).data; } catch { /* draw from the title */ }
  const blob = await drawInsight({ headline: d.headline || c.title || c.headline, summary: d.summary || "", section: sectionTopic(c.section) || c.section, issue: d.issue || issueName(it), page: (c.page ?? 0) + 1, firm: shortName(lib.brand?.name) || "" });
  if (!blob) throw new Error("Could not make the image");
  const file = new File([blob], "insight.png", { type: "image/png" });
  const text = `${d.headline || c.title || c.headline}\n${link}`;
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], text }); return "shared"; } catch (e) { if (e?.name === "AbortError") return "cancelled"; }
  }
  const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = "insight.png"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return "downloaded";
}

/* ------------------------------------------------------------------ SDU Spots
   The cards as full-screen reels: one Spot a screen, swipe (or scroll, or the arrow keys) to the
   next, and it glides in fast and settles with a small give, the way reels do. A rail on the
   right keeps, comments, shares and asks. It ends on purpose: "You're up to date". */
const spotText = new Map(); // fid:page -> { headline, summary } for watchlist Spots, shared with the cards
function useSpotText(slug, x) {
  const key = x?.fetch ? `${x.it.flipbook_id}:${x.c.page}` : "";
  const [d, setD] = useState(() => (key ? spotText.get(key) || null : null));
  useEffect(() => {
    if (!key) return undefined;
    if (spotText.has(key)) { setD(spotText.get(key)); return undefined; }
    let live = true;
    publicApi.get(`/public/libraries/${slug}/share`, { params: { flipbook_id: x.it.flipbook_id, page: x.c.page, title: x.c.headline, section: x.c.section || "" }, timeout: 60000 })
      .then((r) => { spotText.set(key, r.data); if (live) setD(r.data); }).catch(() => { if (live) setD({ headline: x.c.headline, summary: "" }); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return d;
}

// the firm's own mark on a Spot, small and quiet, so a screenshot still says whose it is
function SpotMark({ lib, light = false, className = "" }) {
  const firm = shortName(lib.brand?.name) || "SDU";
  return (
    <span className={`inline-flex items-center gap-1.5 ${light ? "text-white/70" : "text-[#5b6b7d]"} ${className}`} data-testid="spot-mark">
      {lib.brand?.logo ? <img src={fileUrl(lib.brand.logo)} alt={firm} className={`h-[15px] w-auto max-w-[70px] object-contain ${light ? "brightness-0 invert opacity-80" : "brightness-0 opacity-60"}`} />
        : <span className="text-[12px] font-semibold tracking-wide">{firm}</span>}
      <span className="lib-cond text-[12px] tracking-wide">Spots</span>
    </span>
  );
}

/* What other readers are drawn to, as a word and never a number. Most items have none, and then nothing shows. */
const SIGNAL = {
  trending: { Icon: TrendingUp, text: "Trending" },
  saved: { Icon: Bookmark, text: "Saved by readers" },
  useful: { Icon: ThumbsUp, text: "Useful to readers" },
};
const NO_SIGNALS = { pages: {}, reels: {}, issues: {} };
const signalsCache = new Map(); // slug -> promise, fetched once per visit
function useSignals(slug) {
  const [sig, setSig] = useState(NO_SIGNALS);
  useEffect(() => {
    if (!slug) return undefined;
    let live = true;
    if (!signalsCache.has(slug)) signalsCache.set(slug, publicApi.get(`/public/libraries/${slug}/signals`).then((r) => ({ ...NO_SIGNALS, ...r.data })).catch(() => NO_SIGNALS));
    signalsCache.get(slug).then((d) => { if (live) setSig(d); });
    return () => { live = false; };
  }, [slug]);
  return sig;
}
function Signal({ kind, className = "" }) {
  const s = SIGNAL[kind];
  if (!s) return null;
  return <span className={`lib-cond inline-flex items-center gap-1 whitespace-nowrap ${className}`} data-testid={`signal-${kind}`}><s.Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />{s.text}</span>;
}

/* Video Spots: clips the team adds from the dashboard. Fetched once per visit. */
const reelsCache = new Map();
function useReels(slug) {
  const [reels, setReels] = useState(() => reelsCache.get(slug) || []);
  useEffect(() => {
    if (reelsCache.has(slug)) return undefined;
    let live = true;
    publicApi.get(`/public/libraries/${slug}/reels`).then((r) => { reelsCache.set(slug, r.data || []); if (live) setReels(r.data || []); }).catch(() => {});
    return () => { live = false; };
  }, [slug]);
  return reels;
}

// pinned videos open Spots; the rest sit between written Spots, one after every three
// a video someone shared comes first when its link is opened
function mixReels(belt, reels, meta, lead = "") {
  if (!reels.length) return belt;
  const v = (r) => ({ kind: "video", key: `v-${r.id}`, v: r, it: r.flipbook_id ? meta(r.flipbook_id) : null });
  const pinned = [...reels.filter((r) => r.id === lead), ...reels.filter((r) => r.pinned && r.id !== lead)].map(v);
  const rest = reels.filter((r) => !r.pinned && r.id !== lead).map(v);
  const out = [...pinned];
  belt.forEach((b, j) => { out.push(b); if (j % 3 === 0 && rest.length) out.push(rest.shift()); });
  return [...out, ...rest];
}

function VideoSpot({ slug, x, active, muted, wide, onOpen, onProgress, onBlocked = () => {}, onWake = () => false }) {
  const sig = useSignals(slug);
  const ref = useRef(null);
  const [paused, setPaused] = useState(false);
  const [t, setT] = useState(0);
  const [full, setFull] = useState(false);
  useEffect(() => { if (!active) setFull(false); }, [active]);
  const { v, it } = x;
  const upright = !v.width || v.height >= v.width;
  useEffect(() => {
    const el = ref.current; if (!el) return undefined;
    if (active) {
      setPaused(false);
      el.muted = muted;
      // sound is on by default; a browser that won't play sound before a tap gets it silent, and the first tap turns it on
      el.play?.().catch(() => { if (!el.muted) { el.muted = true; onBlocked(); el.play().catch(() => setPaused(true)); } else setPaused(true); });
    }
    else { el.pause?.(); try { el.currentTime = 0; } catch { /* not loaded yet */ } }
    return undefined;
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (ref.current) ref.current.muted = muted; }, [muted]);
  const toggle = () => { const el = ref.current; if (!el) return; if (onWake()) { el.muted = false; if (el.paused) { el.play().catch(() => {}); setPaused(false); } return; } if (el.paused) { el.play().catch(() => {}); setPaused(false); } else { el.pause(); setPaused(true); } };
  const clipEl = (cls, style) => (
    <video ref={ref} src={fileUrl(v.video)} poster={v.poster ? fileUrl(v.poster) : undefined} muted={muted} loop playsInline preload={active ? "auto" : "metadata"}
      onTimeUpdate={(e) => { const d = e.currentTarget.duration || v.duration || 1; setT(e.currentTarget.currentTime / d); onProgress?.(e.currentTarget.currentTime / d); }}
      onClick={toggle} className={`absolute ${cls} ${upright ? "object-cover" : "object-contain"}`} style={style} />
  );
  const pausedMark = paused && <span aria-hidden="true" className="absolute inset-0 grid place-items-center pointer-events-none"><span className="w-16 h-16 rounded-full bg-black/45 grid place-items-center"><Play className="w-7 h-7 text-white ml-1" fill="currentColor" /></span></span>;
  if (!wide) {
    // Phone: edge to edge between the top of the screen and the tab bar. The reels carry their own
    // logo, titles and captions, so nothing is written over them: our title has its own line below,
    // and the picture is only trimmed by the little (2% top, 6% foot, 2.5% a side) that never holds words.
    const r = v.width && v.height ? v.width / v.height : 9 / 16;
    const w = `min(max(100cqw, 100cqh * ${r}), 105cqw, 100cqh * ${r} / 0.92)`;
    const spare = `(100cqh - (${w}) / ${r})`;
    const fit = upright ? { width: `calc(${w})`, height: `calc((${w}) / ${r})`, maxWidth: "none", left: `calc((100cqw - ${w}) / 2)`, top: `max(${spare} * 0.25, ${spare} * 0.5)` } : undefined;
    const page = it ? `${issueName(it)}${v.page ? `, page ${v.page + 1}` : ""}` : "";
    return (
      <div className="h-full relative overflow-hidden flex flex-col bg-[#071120] md:rounded-[24px]" data-testid="spot-video">
        {v.poster && <img src={fileUrl(v.poster)} alt="" aria-hidden="true" className="absolute inset-0 w-full h-full object-cover scale-125 blur-2xl brightness-[0.55] pointer-events-none" />}
        <div className="relative flex-1 min-h-0 overflow-hidden" style={{ containerType: "size" }} data-testid="video-stage">
          {clipEl("inset-0 w-full h-full", fit)}
          {pausedMark}
        </div>
        <div className="relative shrink-0 h-10 bg-[#0b1828]" data-testid="video-line">
          <span aria-hidden="true" className="absolute left-0 top-0 h-[2px] bg-white/80" style={{ width: `${t * 100}%` }} />
          <div className="h-full pl-4 pr-3 flex items-center gap-3">
            <button onClick={() => setFull(true)} aria-expanded={full} className="flex-1 min-w-0 h-full flex items-center gap-1.5 text-left text-[14.5px]" data-testid="video-caption">
              <span className="truncate font-medium text-white">{v.title}</span>
              {v.caption && <span className="shrink-0 text-white/60">more</span>}
            </button>
            {it && <button onClick={() => onOpen(it, v.page || 0)} aria-label={`Read ${page}`} className="shrink-0 h-full text-[13.5px] font-medium text-[color:var(--mist)] flex items-center gap-0.5" data-testid="video-read">{page}<ChevronRight className="w-4 h-4" /></button>}
          </div>
        </div>
        {full && (
          // everything about the video, over its lower part; a tap folds it away
          <button onClick={() => setFull(false)} className="absolute inset-x-0 bottom-0 z-20 max-h-[60%] overflow-y-auto lib-scroll px-4 pt-4 pb-4 text-left bg-[#0b1828] border-t border-white/10 lib-fade" style={{ touchAction: "pan-y" }} data-testid="video-about">
            <Signal kind={sig.reels[v.id]} className="mb-1 text-[13px] text-white" />
            <span className="block text-[18px] leading-snug font-medium text-white">{v.title}</span>
            {v.caption && <span className="block mt-1.5 text-[14.5px] leading-relaxed text-white/85">{v.caption}</span>}
            <span className="block mt-2 text-[14px] text-white/60 font-medium">less</span>
          </button>
        )}
      </div>
    );
  }
  // Laptop: the reel stands alone, and what it is about sits beside it, never over its own words.
  return (
    <div className="h-full min-w-0 flex items-end justify-center gap-6 lg:gap-8" data-testid="spot-video">
      <div className="flex-1 min-w-0 max-w-[300px] max-h-full overflow-y-auto lib-scroll pb-6" data-testid="video-about">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><SpotMark lib={x.lib || {}} light /><Signal kind={sig.reels[v.id]} className="text-[13px] text-white" /></div>
        <h3 className="mt-3 text-[22px] leading-snug font-medium text-white">{v.title}</h3>
        {v.caption && <p className="mt-2 text-[15px] leading-relaxed text-white/75 whitespace-pre-line">{v.caption}</p>}
        {it && <button onClick={() => onOpen(it, v.page || 0)} className="mt-4 text-[14px] font-medium text-[color:var(--mist)] hover:text-white flex items-center gap-1 text-left" data-testid="video-read">{issueName(it)}{v.page ? `, page ${v.page + 1}` : ""} <ChevronRight className="w-4 h-4 shrink-0" /></button>}
      </div>
      <div className="h-full aspect-[9/16] shrink-0 relative rounded-[24px] overflow-hidden bg-black shadow-[0_30px_60px_-30px_rgba(0,0,0,0.9)]" data-testid="video-stage">
        {clipEl("inset-0 w-full h-full")}
        {pausedMark}
        <span aria-hidden="true" className="absolute left-0 bottom-0 h-[3px] bg-white/80" style={{ width: `${t * 100}%` }} />
      </div>
    </div>
  );
}

function SpotCard({ slug, lib, x, adviser, firm, onOpen, onJoin, wide, active = false, muted = true, sound = null }) {
  if (x.kind === "video") return <VideoSpot slug={slug} x={{ ...x, lib }} active={active} muted={muted} wide={wide} onOpen={onOpen} onBlocked={sound?.onBlocked} onWake={sound?.onWake} />;
  return <SpotCardText slug={slug} lib={lib} x={x} adviser={adviser} firm={firm} onOpen={onOpen} onJoin={onJoin} wide={wide} active={active} />;
}

function SpotCardText({ slug, lib, x, adviser, firm, onOpen, onJoin, wide, active = false }) {
  const t = useSpotText(slug, x);
  const sig = useSignals(slug);
  const shell = "h-full rounded-[24px] overflow-hidden shadow-[0_30px_60px_-30px_rgba(0,0,0,0.9)]";
  if (x.kind === "station") {
    return (
      <div className={`${shell} bg-[color:var(--navy)] text-white p-7 sm:p-10 flex ${wide ? "flex-row items-center gap-10" : "flex-col justify-center gap-4"}`}>
        {x.it?.thumb && <img src={fileUrl(x.it.thumb)} alt="" className={`${wide ? "w-[180px]" : "w-[120px]"} rounded-[3px] shadow-[0_16px_30px_-12px_rgba(0,0,0,0.9)]`} />}
        <div className="space-y-4">
          <p className={`${wide ? "text-[34px]" : "text-[27px]"} font-light leading-snug`}>{x.title || `From ${x.label}, still worth your time`}</p>
          <p className="text-[16px] text-white/70 leading-relaxed">{x.sub || `${x.count} ${x.count === 1 ? "Spot" : "Spots"} from that issue that matter most to you.`}</p>
          <p className="lib-cond text-[13px] text-[color:var(--mist)]">Keep going</p>
        </div>
      </div>
    );
  }
  if (x.kind === "join") {
    return (
      <div className={`${shell} bg-[color:var(--navy)] text-white p-7 sm:p-10 flex flex-col justify-center gap-4`}>
        <p className={`${wide ? "text-[34px]" : "text-[27px]"} font-light leading-snug max-w-[22ch]`}>Your Spots carry on into every past issue</p>
        <p className="text-[16px] text-white/70 leading-relaxed">Register free and they keep going back, month by month.</p>
        <JoinInline reason="lens" before={onJoin} stacked off={!active} className="max-w-[400px]" testid="spot-join" />
      </div>
    );
  }
  if (x.kind === "aside") {
    return (
      <div className={`${shell} bg-[#dfe6ee] text-[color:var(--ink)] p-7 sm:p-10 flex flex-col justify-center`}>
        <span className="lib-cond self-start text-[13px] px-3 py-1 rounded-full bg-[rgba(10,22,38,0.1)]">Set aside for you</span>
        <h3 className={`mt-4 ${wide ? "text-[28px]" : "text-[23px]"} leading-snug font-medium`}>{x.titles.length === 1 ? "One update" : `${x.titles.length} updates`} this month {x.titles.length === 1 ? "doesn't" : "don't"} touch {adviser ? "your clients" : "you"}</h3>
        <ul className={`mt-4 ${wide ? "grid grid-cols-2 gap-x-8 gap-y-2.5" : "space-y-2"} text-[15px] leading-snug text-[#44546a]`}>{x.titles.slice(0, wide ? 8 : 6).map((tt) => <li key={tt} className="line-clamp-2">{tt}</li>)}</ul>
        <p className="mt-6 text-[14px] text-[#44546a]">They're in the issue if you're curious. Nothing to do.</p>
      </div>
    );
  }
  const { c, it } = x;
  const head = (t?.headline) || c.headline;
  const brief = x.fetch ? t?.summary : c.brief;
  const tags = (x.tags || [c.part ? `For your ${c.part.toLowerCase()} side` : sectionTopic(c.section) || c.section]).filter(Boolean);
  const chips = (
    <div className="lib-cond flex flex-wrap items-center gap-2 text-[13px]">
      {tags.map((tg, j) => <span key={tg} className={`px-3 py-1 rounded-full ${j === 0 ? "bg-[color:var(--navy)] text-white" : "border border-[color:var(--navy)] text-[color:var(--navy)]"}`}>{tg}</span>)}
      <Signal kind={sig.pages[`${it?.flipbook_id}:${c.page}`]} className="px-1 text-[color:var(--navy)]" />
    </div>
  );
  const body = c.locked ? (
    <>
      <div className="mt-5 space-y-3" aria-hidden="true">{[92, 100, 84, 60].map((w, i) => <span key={i} className="block h-3 rounded-full bg-[rgba(10,22,38,0.08)]" style={{ width: `${w}%` }} />)}</div>
      <button onClick={onJoin} className="mt-6 self-start h-11 px-5 rounded-full bg-[color:var(--navy)] text-white text-[15px] font-medium" data-testid="spot-unlock">Read it free</button>
    </>
  ) : (
    <>
      {brief ? <p className={`spot-brief mt-4 ${wide ? "text-[19px] leading-[1.6]" : "text-[17px] leading-[1.55]"} text-[#24384d]`}>{brief}</p>
        : x.fetch && <span className="mt-5 block space-y-3" aria-label="Preparing">{[95, 88, 70].map((w, i) => <span key={i} className="block h-3 rounded-full bg-black/10 animate-pulse" style={{ width: `${w}%` }} />)}</span>}
      {c.act && <p className={`spot-act mt-5 rounded-[16px] bg-[rgba(32,66,98,0.08)] px-5 py-4 ${wide ? "text-[16.5px]" : "text-[15.5px]"} leading-[1.5]`}><b className="font-medium text-[color:var(--navy)]">{adviser ? "Tell your clients: " : "Worth checking: "}</b>{c.act}</p>}
    </>
  );
  const read = !c.locked && <button onClick={() => onOpen(it, c.page ?? 0)} className="self-start text-[15.5px] font-medium text-[color:var(--navy)] flex items-center gap-1.5 hover:gap-2.5 transition-all" data-testid="spot-read">Read the page <ChevronRight className="w-4 h-4" /></button>;
  if (wide) {
    // laptop: the issue on a band at the left, the Spot itself given room to breathe
    return (
      <div className={`${shell} bg-[color:var(--paper)] text-[color:var(--ink)] flex`} data-testid="spot-card">
        <div className="w-[230px] shrink-0 bg-[#e7edf3] px-7 py-8 flex flex-col">
          {it?.thumb && <img src={fileUrl(it.thumb)} alt="" className="w-[120px] rounded-[3px] shadow-[0_14px_26px_-12px_rgba(10,22,38,0.6)]" />}
          <p className="mt-5 text-[19px] font-medium leading-tight">{issueName(it)}</p>
          <p className="lib-cond mt-1 text-[14px] text-[#5b6b7d]">Page {(c.page ?? 0) + 1}</p>
          <div className="mt-auto"><SpotMark lib={lib} /></div>
        </div>
        <div className="flex-1 min-w-0 px-10 py-9 flex flex-col">
          <div className="my-auto">
            {chips}
            <h3 className="mt-4 text-[clamp(26px,2.3vw,34px)] leading-[1.2] font-medium tracking-[-0.01em]">{head}</h3>
            {body}
          </div>
          <div className="pt-6">{read}</div>
        </div>
      </div>
    );
  }
  return (
    <div className={`${shell} bg-[color:var(--paper)] text-[color:var(--ink)] pl-5 pr-[58px] pt-5 pb-6 flex flex-col`} data-testid="spot-card">
      <div className="flex items-center justify-between gap-3">
        <p className="lib-cond text-[13px] text-[#5b6b7d] truncate">{issueName(it)} · page {(c.page ?? 0) + 1}</p>
        <SpotMark lib={lib} className="shrink-0 -mr-9" />
      </div>
      <div className="spot-body my-auto py-4">
        {chips}
        <h3 className="mt-3 text-[25px] leading-[1.22] font-medium">{head}</h3>
        {body}
      </div>
      {read}
    </div>
  );
}

const CAREERS = "https://sdu.keka.com/careers";
const careersOf = (lib) => lib.brand?.careers || (/sdu|singhvi/i.test(lib.brand?.name || "") ? CAREERS : "");

/* Spots: as a full-screen layer (from the watchlist) or as its own tab ("inline"), where the
   bottom bar and the header stay, a sideways flick moves to the next tab, and nothing closes. */
function Spots({ slug, lib, spots, start = 0, adviser = false, inline = false, onOpen, onAsk, onJoin, onClose, onSide = null, onIndex = null }) {
  const desk = useDesk();
  const firm = shortName(lib.brand?.name) || "SDU";
  const careers = careersOf(lib);
  const n = spots.length + 1; // and the "up to date" end
  const [i, setI] = useState(Math.min(start, spots.length));
  const [dy, setDy] = useState(0);
  const [anim, setAnim] = useState(false);
  const [talk, setTalk] = useState(false);
  const [sharing, setSharing] = useState(false);
  const stage = useRef(null);
  const drag = useRef(null);
  const wheelAt = useRef(0);
  const lastTap = useRef(null);
  const [pop, setPop] = useState(null);
  // videos play with sound; a reader who mutes stays muted for the visit. Where the browser won't
  // allow sound before a tap, the video starts silent ("held") and the reader's first tap turns it on.
  const [wantMute, setWantMute] = useState(() => { try { return sessionStorage.getItem("fc_reel_mute") === "1"; } catch { return false; } });
  const [held, setHeld] = useState(false);
  const heldRef = useRef(false);
  heldRef.current = held && !wantMute;
  const muted = wantMute || held;
  const flipSound = () => {
    const next = !muted;
    setHeld(false); setWantMute(next);
    try { sessionStorage.setItem("fc_reel_mute", next ? "1" : "0"); } catch { /* private mode */ }
  };
  // Phones (Safari above all) allow sound only when play() is called inside the reader's own
  // touch. So the touch itself turns the video on: the one on screen for a tap, the next one for a swipe.
  const wantMuteRef = useRef(wantMute);
  wantMuteRef.current = wantMute;
  const wokeAt = useRef(0);
  const unlock = useCallback((idx) => {
    if (wantMuteRef.current) return;
    const el = stage.current?.querySelector(`section[data-k="${idx}"] video`);
    if (!el) return;
    if (heldRef.current) wokeAt.current = Date.now();
    el.muted = false;
    try { const pr = el.play(); if (pr && pr.catch) pr.catch(() => {}); } catch { /* not ready yet */ }
    heldRef.current = false; setHeld(false);
  }, []);
  const sound = useMemo(() => ({
    onBlocked: () => setHeld(true),
    // the tap that just turned sound on shouldn't also pause the video
    onWake: () => { if (Date.now() - wokeAt.current < 700) return true; if (!heldRef.current) return false; heldRef.current = false; setHeld(false); return true; },
  }), []);
  // while a video is held silent, the next touch anywhere on the page brings its sound in
  useEffect(() => {
    if (!held || wantMute) return undefined;
    const f = () => unlock(i);
    const evs = ["touchend", "pointerup", "click", "keydown"];
    evs.forEach((ev) => document.addEventListener(ev, f, true));
    return () => evs.forEach((ev) => document.removeEventListener(ev, f, true));
  }, [held, wantMute, i, unlock]);
  useEffect(() => { if (!pop) return undefined; const t = setTimeout(() => setPop(null), 900); return () => clearTimeout(t); }, [pop]);
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.innerWidth >= 900);
  useEffect(() => { const r = () => setWide(window.innerWidth >= 900); window.addEventListener("resize", r); return () => window.removeEventListener("resize", r); }, []);
  useEffect(() => { setI(Math.min(start, spots.length)); }, [start]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = useCallback((d) => { setAnim(true); setDy(0); setI((v) => Math.max(0, Math.min(n - 1, v + d))); }, [n]);
  const firstI = useRef(true);
  useEffect(() => { onIndex?.(i); if (firstI.current) firstI.current = false; else tick(6); }, [i]); // eslint-disable-line react-hooks/exhaustive-deps
  const x = spots[i];
  const card = x?.kind === "card" && !x.c?.locked ? x : null;
  // a video that goes with an issue page is kept and talked about like a card on that page
  const vcard = x?.kind === "video" && x.it ? { it: x.it, c: { page: x.v.page || 0, headline: x.v.title }, v: x.v } : null;
  const tgt = card || vcard;
  const clip = x?.kind === "video" ? x.v : null;
  // a Spot the reader stayed on, not one they swiped past
  const pulseFid = card?.it?.flipbook_id; const pulsePage = card?.c.page;
  useEffect(() => {
    const what = clip ? { reel: clip.id } : pulseFid && pulsePage > 0 ? { flipbook_id: pulseFid, page: pulsePage } : null;
    if (!what) return undefined;
    const t = setTimeout(() => pulse(slug, [what]), 3000);
    return () => clearTimeout(t);
  }, [slug, clip, pulseFid, pulsePage]);
  const comments = useComments(slug, card ? card.it : null, desk.ok, clip?.id);
  const said = (comments.comments || []).filter((m) => !m.parent && (clip ? m.reel === clip.id : card && !m.reel && m.page === (card.c.page ?? 0))).length;
  // a notification about a video's conversation opens it
  useEffect(() => {
    if (!clip) return;
    const u = new URL(window.location.href);
    if (!u.searchParams.get("talk") || u.searchParams.get("reel") !== clip.id) return;
    const focus = u.searchParams.get("c") || "";
    ["talk", "c", "team"].forEach((x) => u.searchParams.delete(x)); window.history.replaceState(window.history.state, "", u); setTalk({ focus });
  }, [clip]);
  useEffect(() => {
    const k = (e) => {
      if (talk || e.target?.matches?.("input, textarea, select, [contenteditable=true]")) return;
      if (e.key === "Escape" && !inline) onClose();
      else if (["ArrowDown", "PageDown", "j"].includes(e.key)) { e.preventDefault(); go(1); }
      else if (["ArrowUp", "PageUp", "k"].includes(e.key)) { e.preventDefault(); go(-1); }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [go, onClose, talk, inline]);
  useEffect(() => { if (inline) return undefined; const o = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = o; }; }, [inline]);
  useEffect(() => { if (!anim) return undefined; const t = setTimeout(() => setAnim(false), 620); return () => clearTimeout(t); }, [anim, i]);
  const onWheel = (e) => {
    if (talk || Math.abs(e.deltaY) < 10 || Date.now() - wheelAt.current < 700) return;
    wheelAt.current = Date.now(); go(e.deltaY > 0 ? 1 : -1);
  };
  const down = (e) => { if (talk || e.button > 0 || e.target.closest("button,a")) return; drag.current = { y: e.clientY, x: e.clientX, at: Date.now(), moved: false }; setAnim(false); };
  const move = (e) => {
    const d = drag.current; if (!d) return;
    const my = e.clientY - d.y;
    if (!d.moved && Math.abs(my) > 8 && Math.abs(my) > Math.abs(e.clientX - d.x)) { d.moved = true; e.currentTarget.setPointerCapture?.(e.pointerId); }
    if (d.moved) setDy((i === 0 && my > 0) || (i === n - 1 && my < 0) ? my * 0.3 : my);
  };
  const up = (e) => {
    const d = drag.current; drag.current = null;
    if (!d) return;
    if (!d.moved) {
      const dx = e.clientX - d.x;
      // a double tap keeps the Spot (never un-keeps it), with a bookmark that pops where the finger was
      if (Math.abs(dx) < 10 && Math.abs(e.clientY - d.y) < 10 && Date.now() - d.at < 300) {
        const now = Date.now(); const last = lastTap.current; lastTap.current = { at: now, x: e.clientX, y: e.clientY };
        if (last && now - last.at < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40) {
          lastTap.current = null;
          if (tgt) { const r = stage.current?.getBoundingClientRect(); setPop({ x: e.clientX - (r?.left || 0), y: e.clientY - (r?.top || 0), k: now }); if (!kept) keep(); }
        }
        return;
      }
      // a clean sideways flick: the next tab when Spots is a tab, otherwise it leaves Spots
      if (Math.abs(dx) > 70 && Date.now() - d.at < 650 && Math.abs(e.clientY - d.y) < Math.abs(dx) * 0.45) { if (onSide) onSide(dx < 0 ? "left" : "right"); else onClose(); }
      return;
    }
    const h = stage.current?.clientHeight || 700; const my = e.clientY - d.y; const v = my / Math.max(1, Date.now() - d.at);
    // the swipe is the reader's touch: start the next video with sound now, inside it
    if (my < -h * 0.16 || v < -0.45) { unlock(i + 1); go(1); } else if (my > h * 0.16 || v > 0.45) { unlock(i - 1); go(-1); } else { setAnim(true); setDy(0); }
  };
  const kept = card ? desk.items.find((m) => m.kind === "card" && m.flipbook_id === card.it.flipbook_id && m.title === (spotText.get(`${card.it.flipbook_id}:${card.c.page}`)?.headline || card.c.headline))
    : vcard ? desk.items.find((m) => m.kind === "card" && m.flipbook_id === vcard.it.flipbook_id && m.title === vcard.v.title) : null;
  const keep = async () => {
    if (!tgt) return;
    if (!desk.ok) { desk.need("lens"); return; }
    if (kept) { desk.remove(kept.id); return; }
    if (vcard) { tick(14); await desk.add({ kind: "card", flipbook_id: vcard.it.flipbook_id, page: vcard.c.page, title: vcard.v.title, a: vcard.v.caption || "", act: "" }, "Kept on your desk"); return; }
    const t = spotText.get(`${card.it.flipbook_id}:${card.c.page}`);
    tick(14);
    await desk.add({ kind: "card", flipbook_id: card.it.flipbook_id, page: card.c.page ?? 0, title: t?.headline || card.c.headline, a: card.fetch ? t?.summary || "" : card.c.brief, act: card.c.act || "" }, "Kept on your desk");
  };
  const share = async () => {
    if (!card || sharing) return;
    setSharing(true);
    try { const r = await shareInsight({ slug, lib, c: { ...card.c, title: card.c.headline }, it: card.it }); if (r === "downloaded") toast.success("Spot saved as an image"); }
    catch { toast.error("Couldn't make the image just now"); }
    setSharing(false);
  };
  // where we are: this issue's Spots as segments, like stories
  const run = x && x.kind !== "video" ? spots.map((s, j) => ({ s, j })).filter(({ s }) => s.kind === "card" && s.it?.flipbook_id === x.it?.flipbook_id) : [];
  const railBtn = (key, label, icon, on, onClick, extra = null) => (wide ? (
    <button key={key} onClick={onClick} aria-label={label} aria-pressed={on === null ? undefined : !!on} className="flex flex-col items-center gap-1.5 text-white" data-testid={`spot-${key}`}>
      {icon === "orb" ? <SduOrb firm={firm} size={48} /> : <span className={`w-12 h-12 rounded-full grid place-items-center transition-colors ${on ? "bg-white text-[color:var(--ink)]" : "bg-white/[0.12] hover:bg-white/20 backdrop-blur-sm"}`}>{icon}</span>}
      <span className="lib-cond text-[11.5px] text-white/80 leading-none">{extra ?? label}</span>
    </button>
  ) : (
    <button key={key} onClick={onClick} aria-label={label} aria-pressed={on === null ? undefined : !!on} className="relative" data-testid={`spot-${key}`}>
      {icon === "orb" ? <SduOrb firm={firm} size={44} className="ring-2 ring-[color:var(--paper)] shadow-[0_8px_20px_-6px_rgba(10,22,38,0.7)]" />
        : <span className={`w-[44px] h-[44px] rounded-full grid place-items-center shadow-[0_8px_20px_-6px_rgba(10,22,38,0.7)] ring-2 ring-[color:var(--paper)] transition-colors ${on ? "bg-white text-[color:var(--navy)]" : "bg-[color:var(--navy)] text-white"}`}>{icon}</span>}
      {extra && extra !== label && /^\d+$/.test(extra) && <span className="lib-cond absolute -top-1 -left-1 min-w-[18px] h-[18px] px-1 rounded-full bg-white text-[color:var(--ink)] text-[10.5px] grid place-items-center shadow">{extra}</span>}
    </button>
  ));
  const rail = (
    <>
      {railBtn("keep", kept ? "Kept" : "Keep", kept ? <BookmarkCheck key="k" className="w-5 h-5 lib-pop" /> : <Bookmark key="n" className="w-5 h-5" />, kept, keep)}
      {railBtn("comment", "Comment", <MessageSquare className="w-5 h-5" />, null, () => setTalk(true), said ? String(said) : "Comment")}
      {railBtn("share", "Share", sharing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Share2 className="w-5 h-5" />, null, share)}
      {onAsk && railBtn("ask", `Ask ${firm}`, "orb", null, () => { if (!inline) onClose(); const t = card && spotText.get(`${card.it.flipbook_id}:${card.c.page}`); onAsk(card ? { headline: t?.headline || card.c.headline, brief: card.fetch ? t?.summary || "" : card.c.brief || "", it: card.it, page: card.c.page ?? 0 } : undefined); }, "Ask")}
    </>
  );
  const vid = x?.kind === "video" ? x.v : null;
  const reelTarget = vid ? { issue: "", h: -1, page: 0, reel: vid.id } : null;
  useShort(slug, reelTarget); // ready before the Share tap, so the phone's share sheet opens at once
  const shareVideo = async () => {
    // the share link carries the reel's own still and title into WhatsApp, and opens this video
    const url = shortNow(slug, reelTarget) ? `${shortNow(slug, reelTarget)}/s` : `${API}/share/${slug}?reel=${encodeURIComponent(vid.id)}&p=2`;
    try { if (navigator.share) await navigator.share({ title: vid.title, text: vid.title, url }); else { await navigator.clipboard.writeText(url); toast.success("Link copied"); } }
    catch { /* closed the share sheet */ }
  };
  const vrail = vid && (
    <>
      {railBtn("sound", muted ? "Sound on" : "Sound off", muted ? <VolumeX className="w-5 h-5" /> : <Volume2 className="w-5 h-5" />, !muted, flipSound, muted ? "Sound" : "Mute")}
      {vcard && railBtn("keep", kept ? "Kept" : "Keep", kept ? <BookmarkCheck key="k" className="w-5 h-5 lib-pop" /> : <Bookmark key="n" className="w-5 h-5" />, kept, keep)}
      {railBtn("comment", "Comment", <MessageSquare className="w-5 h-5" />, null, () => setTalk(true), said ? String(said) : "Comment")}
      {railBtn("share", "Share", <Share2 className="w-5 h-5" />, null, shareVideo)}
      {onAsk && railBtn("ask", `Ask ${firm}`, "orb", null, () => { if (!inline) onClose(); onAsk({ headline: vid.title, brief: vid.caption || "", it: x.it || null, page: vid.page || 0 }); }, "Ask")}
    </>
  );
  const top = inline ? "14px" : "calc(max(10px,env(safe-area-inset-top)) + 62px)";
  const endCard = (
    <div className={`h-full rounded-[24px] border border-white/15 bg-white/[0.04] p-7 ${wide ? "sm:p-12" : ""} flex flex-col justify-center items-start gap-4`} data-testid="spots-end">
      <Check className="w-7 h-7 text-[color:var(--mist)]" />
      <p className={`${wide ? "text-[36px]" : "text-[28px]"} font-light leading-tight`}>You're up to date</p>
      <p className="text-[15.5px] text-white/70 leading-relaxed max-w-[46ch]">That's every Spot {firm} has for you right now. The next issue brings new ones.</p>
      <div className="flex gap-2 mt-2">
        <button onClick={() => { setAnim(true); setDy(0); setI(0); }} className="h-11 px-5 rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium" data-testid="spots-again">Back to the first</button>
        {!inline && <button onClick={onClose} className="h-11 px-5 rounded-full border border-white/25 text-[15px]">Close</button>}
      </div>
      {careers && (
        <a href={careers} target="_blank" rel="noopener noreferrer" className="mt-6 pt-5 border-t border-white/10 w-full max-w-[46ch] text-[14px] text-white/60 hover:text-white flex items-center gap-2" data-testid="spots-careers">
          Enjoy how {firm} thinks? Come work with us. <span className="text-[color:var(--mist)] whitespace-nowrap">Careers at {firm} →</span>
        </a>
      )}
    </div>
  );
  const layer = (
    <div className={`lib ${inline ? "absolute inset-0" : "fixed inset-0 z-[75]"} text-white select-none`} role={inline ? "region" : "dialog"} aria-modal={inline ? undefined : true} aria-label="Spots" data-testid="spots"
      style={inline ? undefined : { background: "radial-gradient(120% 80% at 50% 0%, #1b3756 0%, #0b1828 55%, #071120 100%)" }}>
      {!inline && (
        <div className="absolute inset-x-0 top-0 z-20 px-3 sm:px-6 pt-[max(10px,env(safe-area-inset-top))] pb-2 flex items-center gap-2">
          <button onClick={onClose} className="w-10 h-10 rounded-full grid place-items-center hover:bg-white/10" aria-label="Close Spots" data-testid="spots-close"><ArrowLeft className="w-5 h-5" /></button>
          <p className="text-[16px] font-medium tracking-wide">Spots</p>
          {x && x.it && x.kind !== "video" && <p className="ml-auto lib-cond text-[13px] text-white/60 tabular-nums" aria-live="polite">{monthOf(x.it)}{run.length ? ` · ${run.findIndex((r) => r.j === i) + 1 || "–"} of ${run.length}` : ""}</p>}
        </div>
      )}
      {inline && x && x.it && x.kind !== "video" && (
        <p className={`absolute z-20 ${wide ? "top-[22px] right-8" : "top-[8px] right-4"} lib-cond text-[12.5px] text-white/55 tabular-nums`} aria-live="polite">{monthOf(x.it)}{run.length ? ` · ${run.findIndex((r) => r.j === i) + 1 || "–"} of ${run.length}` : ""}</p>
      )}
      {run.length > 1 && (
        <div className={`absolute z-20 left-1/2 -translate-x-1/2 ${wide ? "w-[min(820px,calc(100%-160px))]" : "w-[calc(100%-32px)]"} flex gap-1`} style={{ top: inline ? (wide ? "14px" : "30px") : "calc(max(10px,env(safe-area-inset-top)) + 46px)" }} aria-hidden="true">
          {run.map(({ j }) => <span key={j} className={`h-[3px] flex-1 rounded-full transition-colors duration-300 ${j <= i ? "bg-white/85" : "bg-white/20"}`} />)}
        </div>
      )}
      <div ref={stage} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={onWheel}
        onDoubleClick={() => { if (tgt && !kept) keep(); }}
        className="absolute inset-0 overflow-hidden" style={{ touchAction: "none" }} data-testid="spots-stage">
        {pop && <span key={pop.k} aria-hidden="true" className="spot-pop absolute z-30 pointer-events-none text-white" style={{ left: pop.x - 44, top: pop.y - 44 }}><BookmarkCheck className="w-[88px] h-[88px] drop-shadow-[0_8px_24px_rgba(0,0,0,0.6)]" fill="currentColor" strokeWidth={1.2} /></span>}
        {[...spots, { kind: "end", key: "end" }].map((s, k) => {
          if (Math.abs(k - i) > 1) return null;
          const tools = s.kind === "card" && !s.c?.locked && k === i;
          const vtools = s.kind === "video" && k === i;
          const bleed = inline && !wide && s.kind === "video"; // a video on a phone takes the whole screen
          return (
            <section key={s.key} data-k={k} aria-hidden={k !== i} className="absolute inset-0"
              style={{ paddingTop: bleed ? 0 : inline ? (wide ? "44px" : "42px") : top, paddingBottom: bleed ? 0 : inline ? "12px" : "max(18px, env(safe-area-inset-bottom))",
                transform: `translateY(calc(${(k - i) * 100}% + ${dy}px))`, transition: anim ? "transform 600ms cubic-bezier(0.16, 1.18, 0.3, 1)" : "none" }}>
              {wide ? (
                <div className="h-full mx-auto px-8 flex items-center justify-center gap-6 max-w-[1040px]">
                  <div className={s.kind === "video" ? "min-w-0 h-full max-h-[600px]" : "flex-1 min-w-0 h-full max-h-[600px]"}>
                    {s.kind === "end" ? endCard : <SpotCard slug={slug} lib={lib} x={s} adviser={adviser} firm={firm} onOpen={onOpen} onJoin={onJoin} wide active={k === i} muted={muted} sound={sound} />}
                  </div>
                  <div className="w-[64px] shrink-0 flex flex-col justify-end items-center gap-5 h-full max-h-[600px] pb-6">{tools && rail}{vtools && vrail}</div>
                </div>
              ) : (
                <div className={`h-full relative ${s.kind === "video" ? "md:max-w-[560px] md:mx-auto" : "mx-2"}`}>
                  {s.kind === "end" ? endCard : <SpotCard slug={slug} lib={lib} x={s} adviser={adviser} firm={firm} onOpen={onOpen} onJoin={onJoin} active={k === i} muted={muted} sound={sound} />}
                  {/* the rail sits inside the right edge, the way reels do */}
                  {tools && <div className="spot-rail-text absolute right-[8px] bottom-[64px] flex flex-col items-center gap-3 z-10" data-testid="spot-rail">{rail}</div>}
                  {vtools && <div className="spot-rail-video absolute right-[10px] bottom-[56px] flex flex-col items-center gap-3 z-10" data-testid="spot-rail">{vrail}</div>}
                </div>
              )}
            </section>
          );
        })}
      </div>
      {wide && <p className="absolute left-8 bottom-3 z-20 lib-cond text-[12.5px] text-white/35">Scroll or use ↑ ↓ to move{inline ? "" : " · Esc to close"}</p>}
      {talk && (clip || card) && createPortal(<div className="lib fixed inset-0 z-[85] text-white" style={{ background: "transparent" }}><CommentsPanel slug={slug} lib={lib} item={clip ? null : card.it} pages={clip ? [0] : [card.c.page ?? 0]} reel={clip} about={card ? spotText.get(`${card.it.flipbook_id}:${card.c.page}`)?.headline || card.c.headline : ""} comments={comments} draft={null} focus={talk.focus || ""} onClose={() => setTalk(false)} /></div>, document.body)}
    </div>
  );
  return inline ? layer : createPortal(layer, document.body);
}

// the belt of Spots: this month's cards, what was set aside, then each older issue behind a station card
function beltOf(blocks, meta, known) {
  const out = [];
  const first = blocks[0];
  blocks.forEach((b, bi) => {
    const it = meta(b.fid);
    if (bi > 0) {
      if (b.status === "locked") { out.push({ kind: "join", key: `join-${b.fid}`, bi }); return; }
      if (!b.cards?.length) return;
      out.push({ kind: "station", key: `st-${b.fid}`, bi, it, label: b.label, count: b.cards.length });
    }
    (b.cards || []).forEach((c) => out.push({ kind: "card", key: `${b.fid}-${c.idx}`, bi, it, c }));
    if (bi === 0 && b.aside?.length) out.push({ kind: "aside", key: `aside-${b.fid}`, bi, it, titles: b.aside });
  });
  const last = blocks[blocks.length - 1];
  if (blocks.length && !known && last?.status !== "locked" && first?.cards?.length) out.push({ kind: "join", key: "join", bi: blocks.length - 1 });
  return out;
}

/* This month: a quiet preview of the reader's Spots (the first one on top, two more behind),
   and the way into the Spots tab. */
/* "Prepared for you": the communique team's own piece for a Personal edition reader, built from
   what the team knows about their business and approved by a colleague. A short paper strip in
   the space; the whole piece opens on its own sheet so the home screen keeps its fit. */
function PreparedPiece({ p, firm, issue, onPage, compact, slug }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    // the team sees that it was opened, so next month's piece can build on it
    if (slug) publicApi.post(`/public/libraries/${slug}/prepared/seen`).catch(() => {});
    const k = (e) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, slug]);
  return (
    <>
      <button onClick={() => setOpen(true)} className="mt-3 w-full max-w-[62ch] text-left rounded-2xl bg-[#fbf8f2] text-[#1b2f45] px-4 py-3 shadow-[0_10px_30px_-18px_rgba(0,0,0,0.6)] hover:bg-white transition-colors group" data-testid="space-prepared">
        <span className="lib-cond text-[13px] text-[#8a6d2f] flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full bg-[#b8913f]" />Prepared for you</span>
        <span className="mt-1 block text-[15.5px] font-medium leading-snug">{p.title}</span>
        <span className="mt-1.5 flex items-center justify-between gap-3 text-[12.5px] text-[#44546a]">
          <span className="truncate">{p.points.length} {p.points.length === 1 ? "point" : "points"} from {p.by || firm}</span>
          <span className="shrink-0 font-medium text-[#1b2f45] group-hover:underline">Read</span>
        </span>
      </button>
      {open && createPortal(
        <div className="fixed inset-0 z-[80] flex items-end md:items-center justify-center bg-black/55 backdrop-blur-sm" style={{ fontFamily: "Roboto, system-ui, sans-serif" }} onClick={() => setOpen(false)} role="dialog" aria-modal="true" aria-label={p.title} data-testid="prepared-sheet">
          <article onClick={(e) => e.stopPropagation()} className={`relative w-full md:max-w-[620px] max-h-[88vh] overflow-y-auto bg-[#fbf8f2] text-[#1b2f45] ${compact ? "rounded-t-3xl" : "rounded-t-3xl md:rounded-3xl"} px-6 pt-6 pb-[max(24px,env(safe-area-inset-bottom))] md:px-9 md:pt-8 lib-swap`}>
            <button onClick={() => setOpen(false)} aria-label="Close" className="absolute right-3 top-3 w-9 h-9 rounded-full hover:bg-black/5 flex items-center justify-center"><X className="w-4.5 h-4.5" /></button>
            <p className="lib-cond text-[13px] text-[#8a6d2f]">Prepared for you · {issue}</p>
            <h3 className="mt-2 text-[23px] md:text-[26px] font-light leading-tight pr-8">{p.title}</h3>
            {p.intro && <p className="mt-3 text-[15px] leading-relaxed text-[#2c4158]">{p.intro}</p>}
            <ol className="mt-5 space-y-4">
              {p.points.map((pt, i) => (
                <li key={i} className="border-t border-[#1b2f45]/10 pt-4 flex gap-3.5">
                  <span className="lib-cond text-[13px] text-[#8a6d2f] w-5 shrink-0 pt-0.5 tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                  <div className="min-w-0">
                    <h4 className="text-[16px] font-medium leading-snug">{pt.head}</h4>
                    <p className="mt-1 text-[14.5px] leading-relaxed text-[#2c4158] whitespace-pre-line">{pt.body}</p>
                    {pt.page && onPage && <button onClick={() => { setOpen(false); onPage(pt.page - 1); }} className="mt-1.5 text-[12.5px] font-medium text-[#204262] hover:underline inline-flex items-center gap-1"><BookOpen className="w-3.5 h-3.5" />Page {pt.page} of the issue</button>}
                  </div>
                </li>
              ))}
            </ol>
            <p className="mt-6 pt-4 border-t border-[#1b2f45]/10 text-[12.5px] text-[#44546a]">
              {p.by ? <><span className="font-medium text-[#1b2f45]">{p.by}</span>{p.title_of ? `, ${p.title_of}` : ""} · </> : null}{firm}
            </p>
          </article>
        </div>, document.body)}
    </>
  );
}

function Space({ slug, lib, items, profile, who, picked, onOpen, onJoin, onTune, onAsk, onSpots = () => {}, compact = false, switcher = null }) {
  const [noteMore, setNoteMore] = useState(false);
  const known = !!who;
  const keyNote = [profile?.describes, ...(profile?.industries || []), profile?.edition, profile?.organisation, profile?.name].join("|");
  const { blocks } = useSpace(slug, lib, items, keyNote, known, picked);
  const first = blocks[0];
  const meta = (fid) => items.find((i) => i.flipbook_id === fid);
  const firm = shortName(lib.brand?.name) || "us";
  const name = (profile?.name || "").split(" ")[0];
  const belt = useMemo(() => beltOf(blocks, meta, known), [blocks, items, known]); // eslint-disable-line react-hooks/exhaustive-deps
  // the preview plays through this month's Spots by itself, like stories, and holds while pointed at
  const nowCount = belt.filter((x) => x.kind === "card" && x.bi === 0).length;
  const [pAt, setPAt] = useState(0);
  const [hold, setHold] = useState(false);
  useEffect(() => {
    if (hold || nowCount < 2 || reduceMotion()) return undefined;
    const t = setInterval(() => setPAt((v) => (v + 1) % nowCount), 6500);
    return () => clearInterval(t);
  }, [hold, nowCount]);
  // nothing picked yet: the industry invite (LensStrip) handles that
  if (first && first.status === "pick" && !first.prepared) return null;
  if (first && first.status === "off" && !first.cards?.length && !first.prepared) return null;
  const latest = meta(first?.fid) || items[0];
  const month = monthOf(latest);
  const adviser = first?.describes === "adviser";
  const org = orgName(profile?.organisation, lib);
  const whoFor = adviser ? "your clients" : org || (profile?.organisation ? "you" : (first?.keys?.length === 1 && first.keys[0] !== "Advisers") ? `your ${first.keys[0].toLowerCase()} business` : "your business");
  const title = name ? `${name}, here is ${month} for ${whoFor}` : `${month}, for ${whoFor}`;
  const waiting = !first || first.status === "preparing";
  const personal = first?.edition === "personal";

  const noteOpen = noteMore, setNoteOpen = setNoteMore;
  const head = (
    <div className={compact ? "px-4 pt-5" : ""}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-[color:var(--mist)] flex items-center gap-2 min-w-0">
          {compact && name ? greet() + ", " + name : `Your space at ${firm}`}
          {personal && <span className="lib-cond h-5 px-2 rounded-full bg-[rgba(157,184,212,0.2)] text-[11.5px] inline-flex items-center">{PERSONAL_NAME}</span>}
        </p>
        {switcher}
      </div>
      <h2 className={`${compact ? "text-[22px]" : "text-[24px]"} font-light leading-tight mt-1`} data-testid="space-title">{compact && name ? `Here is ${month} for ${whoFor}` : title}</h2>
      {first?.team_note ? (
        <figure className="mt-3 max-w-[62ch] rounded-2xl bg-[#fbf8f2] text-[#1b2f45] px-4 py-3.5 shadow-[0_10px_30px_-18px_rgba(0,0,0,0.6)]" data-testid="space-team-note">
          <p className="lib-cond text-[13px] text-[#5b6b7d]">A note for you this month</p>
          <blockquote className="mt-1.5 text-[14.5px] leading-relaxed whitespace-pre-line">{first.team_note.text}</blockquote>
          <figcaption className="mt-2.5 text-[12.5px] text-[#44546a]"><span className="font-medium text-[#1b2f45]">{first.team_note.by}</span>{first.team_note.title ? `, ${first.team_note.title}` : ""} · {firm}</figcaption>
        </figure>
      ) : first?.note && !first?.prepared && (
        <p className={`mt-2 text-[14.5px] leading-relaxed text-white/80 max-w-[60ch] ${!compact && !noteOpen ? "line-clamp-2" : ""}`} data-testid="space-note">
          {first.note}
        </p>
      )}
      {first?.prepared && <PreparedPiece slug={slug} p={first.prepared} firm={firm} issue={month} compact={compact} onPage={latest ? (pg) => onOpen(latest, pg) : null} />}
      {!compact && first?.note && !first?.team_note && !first?.prepared && first.note.length > 150 && (
        <button onClick={() => setNoteOpen((v) => !v)} className="mt-0.5 text-[12.5px] text-[color:var(--mist)] hover:text-white">{noteOpen ? "Less" : "More"}</button>
      )}
      <div className="mt-2 flex items-center gap-3 text-[12.5px]">
        <span className="text-[color:var(--mist)] flex items-center gap-1.5"><Check className="w-3.5 h-3.5" />Prepared for you by {firm}</span>
        {onTune && <button onClick={onTune} className="ml-auto h-8 px-3 rounded-full text-white/70 hover:text-white hover:bg-white/10 flex items-center gap-1.5" data-testid="space-tune"><SlidersHorizontal className="w-3.5 h-3.5" />Change</button>}
      </div>
    </div>
  );

  const loadingCard = (
    <div className={`${compact ? "mx-4" : "mx-auto max-w-[420px]"} rounded-2xl border border-white/10 bg-white/[0.04] p-5`} data-testid="space-waiting" aria-live="polite">
      <p className="text-[15px] flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin text-[color:var(--mist)]" />{firm} is writing your {month} cards</p>
      <p className="mt-1 text-[13px] text-white/55">The first time takes about a minute. You can start reading meanwhile.</p>
      <div className="mt-4 space-y-2" aria-hidden="true">{[88, 72, 80].map((w, i) => <span key={i} className="block h-2 rounded-full bg-white/10 animate-pulse" style={{ width: `${w}%`, animationDelay: `${i * 150}ms` }} />)}</div>
    </div>
  );

  const cards = belt.map((x, j) => ({ x, j })).filter(({ x }) => x.kind === "card" && x.bi === 0);
  const front = cards[pAt % Math.max(1, cards.length)] || cards[0];
  const preview = waiting ? loadingCard : !front ? null : (
    <div className={compact ? "px-4 pt-4" : "pt-4"} data-testid="space-preview">
      <div className="relative" style={{ paddingBottom: 20 }}>
        {[1, 2].filter((d) => d < cards.length).reverse().map((d) => cards[(pAt + d) % cards.length]).map(({ x }, k, arr) => {
          const depth = arr.length - k;
          return <div key={x.key} aria-hidden="true" className="absolute inset-x-0 top-0 bottom-[20px] rounded-[22px] bg-[color:var(--paper)]" style={{ transform: `translateY(${depth * 10}px) scale(${1 - depth * 0.045})`, transformOrigin: "50% 100%", filter: `brightness(${1 - depth * 0.22})` }} />;
        })}
        <button onClick={() => onSpots(front.j)} onMouseEnter={() => setHold(true)} onMouseLeave={() => setHold(false)} onFocus={() => setHold(true)} onBlur={() => setHold(false)}
          className="group relative w-full text-left rounded-[22px] bg-[color:var(--paper)] text-[color:var(--ink)] p-5 sm:p-6 shadow-[0_24px_40px_-20px_rgba(0,0,0,0.9)] hover:-translate-y-0.5 transition-transform overflow-hidden" aria-label={`Open Spots at: ${front.x.c.headline}`} data-testid="space-front">
          {cards.length > 1 && (
            <span className="absolute inset-x-5 sm:inset-x-6 top-2.5 flex gap-1" aria-hidden="true">
              {cards.map((c, k) => (
                <span key={c.x.key} className="h-[3px] flex-1 rounded-full bg-[rgba(32,66,98,0.15)] overflow-hidden">
                  <span key={k === pAt % cards.length ? `on-${pAt}` : "off"} className={`block h-full bg-[color:var(--navy)] ${k < pAt % cards.length ? "w-full" : k === pAt % cards.length ? (hold ? "w-full" : "spot-fill") : "w-0"}`} />
                </span>
              ))}
            </span>
          )}
          <div key={front.x.key} className="lib-swap">
          <div className="flex items-center justify-between gap-3">
            <span className="lib-cond px-3 py-1 rounded-full bg-[color:var(--navy)] text-white text-[12.5px] truncate">{front.x.c.part ? `For your ${front.x.c.part.toLowerCase()} side` : sectionTopic(front.x.c.section) || front.x.c.section || month}</span>
            <SpotMark lib={lib} className="shrink-0" />
          </div>
          <h3 className={`mt-3 ${compact ? "text-[20px]" : "text-[21px]"} leading-[1.25] font-medium line-clamp-3`}>{front.x.c.headline}</h3>
          {!front.x.c.locked && front.x.c.brief && <p className="mt-2 text-[14.5px] leading-[1.5] text-[#24384d] line-clamp-3">{front.x.c.brief}</p>}
          </div>
          <span className="mt-3 lib-cond text-[13px] text-[color:var(--navy)] flex items-center gap-1 opacity-70 group-hover:opacity-100 transition-opacity"><Play className="w-3.5 h-3.5 fill-current" />Open in Spots</span>
        </button>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button onClick={() => onSpots(cards[0].j)} className="h-11 px-5 shrink-0 rounded-full bg-white text-[color:var(--ink)] text-[14.5px] font-medium flex items-center gap-2" data-testid="space-spots"><Play className="w-4 h-4 fill-current" />Watch {cards.length} {cards.length === 1 ? "Spot" : "Spots"}</button>
        <p className="text-[13px] text-white/55 leading-snug min-w-0">{month} first, then earlier issues.</p>
      </div>
      {!compact && cards.length > 1 && (
        <ul className="mt-4 hidden [@media(min-height:860px)]:block border-t border-white/10" data-testid="space-next-list">
          {cards.slice(1, 4).map(({ x, j }) => (
            <li key={x.key}><button onClick={() => onSpots(j)} className="w-full py-2.5 border-b border-white/[0.07] text-left text-[14px] text-white/75 hover:text-white flex items-center gap-3"><span className="line-clamp-1 flex-1">{x.c.headline}</span><ChevronRight className="w-4 h-4 shrink-0 text-white/40" /></button></li>
          ))}
        </ul>
      )}
    </div>
  );
  if (compact) return <section aria-label="Your space" className="pb-2" data-testid="space">{head}{preview}</section>;
  return (
    <section aria-label="Your space" className="rounded-3xl bg-[#11253c] border border-[rgba(157,184,212,0.2)] px-6 pt-5 pb-5" data-testid="space">
      {head}{preview}
    </section>
  );
}

/* The Spots tab: the reader's Spots, one a screen, from this month back through the issues. */
function SpotsTab({ slug, lib, items, profile, who, start = 0, inline = true, onOpen, onAsk, onJoin, onTune, onSide, onAt = null }) {
  const theirs = (profile?.industries?.length ? profile.industries : profile?.industry ? [profile.industry] : []).filter((x) => x && x !== "Other");
  const picked = useMemo(() => { try { return localStorage.getItem(LENS_KEY(slug)) || ""; } catch { return ""; } }, [slug]);
  const hasInd = theirs.length > 0 || !!picked || profile?.describes === "adviser";
  const known = !!who;
  const keyNote = [profile?.describes, ...(profile?.industries || []), profile?.edition, profile?.organisation, profile?.name].join("|");
  const { blocks, busy, more } = useSpace(slug, lib, hasInd ? items : [], keyNote, known, theirs.length ? "" : picked);
  const meta = (fid) => items.find((i) => i.flipbook_id === fid);
  const reels = useReels(slug);
  const lead = useMemo(() => { try { return new URLSearchParams(window.location.search).get("reel") || ""; } catch { return ""; } }, []);
  const written = useMemo(() => beltOf(blocks, meta, known), [blocks, items, known]); // eslint-disable-line react-hooks/exhaustive-deps
  const belt = useMemo(() => mixReels(written, reels, meta, lead), [written, reels]); // eslint-disable-line react-hooks/exhaustive-deps
  const first = blocks[0];
  const firm = shortName(lib.brand?.name) || "SDU";
  // keep fetching older issues as the reader nears the end of what's loaded
  const [at, setAt] = useState(start);
  useEffect(() => { if (belt.length && at >= belt.length - 3) more(); }, [at, belt.length, more]);
  useEffect(() => { onAt?.(at); }, [at]); // eslint-disable-line react-hooks/exhaustive-deps
  const empty = (title, text, btn, onClick) => (
    <div className="h-full grid place-items-center px-6 text-center" data-testid="spots-empty">
      <div className="max-w-sm">
        <Play className="w-7 h-7 mx-auto text-[color:var(--mist)]" />
        <p className="mt-4 text-[24px] font-light leading-snug">{title}</p>
        <p className="mt-2 text-[15px] text-white/65 leading-relaxed">{text}</p>
        {btn && <button onClick={onClick} className="mt-5 h-11 px-6 rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium">{btn}</button>}
      </div>
    </div>
  );
  // until the written Spots are ready (or where there are none), the team's videos still play
  const videosOnly = reels.length > 0 && (!lib.ask_ai || !hasInd || first?.status === "pick" || !first || first.status === "preparing" || !written.length);
  if (videosOnly) return <SpotsAt slug={slug} lib={lib} belt={mixReels([], reels, meta, lead)} start={start} adviser={false} busy={busy} inline={inline} onAt={setAt} onOpen={onOpen} onAsk={onAsk} onJoin={onJoin} onSide={onSide} />;
  if (!lib.ask_ai) return empty("Spots are on their way", `Short cards from every issue, written by ${firm} for your line of work.`, null);
  if (!hasInd || first?.status === "pick") return empty("Spots for your line of work", `Tell us what you do and ${firm} writes each update as a short Spot for you: what changed, and what's worth checking.`, "Choose your industry", onTune);
  if (!first || first.status === "preparing") return <div className="h-full grid place-items-center px-6 text-center" data-testid="spots-waiting"><div><Loader2 className="w-6 h-6 mx-auto animate-spin text-[color:var(--mist)]" /><p className="mt-4 text-[17px] font-light">{firm} is writing your Spots</p><p className="mt-1 text-[14px] text-white/55">The first time takes about a minute.</p></div></div>;
  if (!belt.length) return empty("Nothing new right now", "The next issue brings new Spots.", null);
  return <SpotsAt slug={slug} lib={lib} belt={belt} start={start} adviser={first?.describes === "adviser"} busy={busy} inline={inline} onAt={setAt} onOpen={onOpen} onAsk={onAsk} onJoin={onJoin} onSide={onSide} />;
}
function SpotsAt({ belt, onAt, busy, ...rest }) {
  return <Spots spots={belt} {...rest} onClose={() => {}} onIndex={onAt} />;
}

/* A carousel of cards: a stack that swipes up on a phone, a curved belt that drifts along on a
   laptop. Used on My desk for the cards a reader kept. */
function CardBelt({ slug, lib, items, belt, groups, compact = false, adviser = false, autoplay = true, sideways = true, onOpen, onAsk = null, onJoin = () => {}, more = null, busy = false }) {
  const desk = useDesk();
  const meta = (fid) => items.find((i) => i.flipbook_id === fid);
  const firm = shortName(lib.brand?.name) || "us";
  const n = belt.length;
  const [spotsAt, setSpotsAt] = useState(null);
  const [pos, setPos] = useState(0);
  const [target, setTarget] = useState(0);
  const [playing, setPlaying] = useState(autoplay);
  const [hover, setHover] = useState(false);
  const drag = useRef(null);
  const stage = useRef(null);
  const posRef = useRef(0);
  posRef.current = pos;
  // a sideways swipe slides the front card left and shows Share beside it
  const [peek, setPeek] = useState(false);
  const [slide, setSlide] = useState(0);
  const slideRef = useRef(0);
  slideRef.current = slide;
  useEffect(() => { setPeek(false); setSlide(0); }, [target]);
  useEffect(() => { if (!peek) return undefined; const t = setTimeout(() => { setPeek(false); setSlide(0); }, 6000); return () => clearTimeout(t); }, [peek]);
  
  // ease toward the target card
  useEffect(() => {
    if (Math.abs(pos - target) < 0.002 || drag.current?.moved) { if (pos !== target && !drag.current?.moved) setPos(target); return undefined; }
    if (reduceMotion()) { setPos(target); return undefined; }
    const f = requestAnimationFrame(() => setPos((p) => { const step = (target - p) * 0.2; return Math.abs(step) < 0.004 ? target : p + step; }));
    return () => cancelAnimationFrame(f);
  }, [pos, target]);
  // drift along by itself on a laptop, unless paused, hovered or the reader prefers no motion
  useEffect(() => {
    if (compact || !playing || hover || n < 2 || reduceMotion()) return undefined;
    const t = setInterval(() => { if (!drag.current) setTarget((x) => Math.round(x) + 1); }, 6000);
    return () => clearInterval(t);
  }, [compact, playing, hover, n]);
  const cur = n ? ((Math.round(target) % n) + n) % n : 0;
  // keep the belt fed: near the end of what's loaded, fetch the issue before
  useEffect(() => { if (more && n && cur >= n - 3) more(); }, [cur, n, more]);
  const go = (d) => setTarget((x) => Math.round(x) + d);
  const circ = (x) => { let d = ((x % n) + n) % n; if (compact ? d > n - 1.5 : d > n / 2) d -= n; return d; };
  const onKey = (e) => {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); go(-1); }
  };
  const down = (e) => { if (e.button !== 0 || e.target.closest("button,a")) return; drag.current = { x: e.clientX, y: e.clientY, p: posRef.current, moved: false, side: false, peek }; };
  const move = (e) => {
    const g = drag.current; if (!g) return;
    const dx = e.clientX - g.x;
    // the first few pixels decide the gesture. Share wins the doubt: anything that leans sideways,
    // even a rough diagonal, slides the card for Share; only a clearly upright swipe changes the card.
    if (compact && sideways && !g.moved && !g.side) {
      const ax = Math.abs(dx), ay = Math.abs(e.clientY - g.y);
      if (Math.max(ax, ay) < 8) return;
      if (ay < ax * 1.7) { g.side = true; e.currentTarget.setPointerCapture?.(e.pointerId); }
    }
    const dt = Math.max(1, e.timeStamp - (g.lt ?? e.timeStamp - 16));
    g.vy = (e.clientY - (g.ly ?? g.y)) / dt; g.vx = (e.clientX - (g.lx ?? g.x)) / dt; g.ly = e.clientY; g.lx = e.clientX; g.lt = e.timeStamp;
    if (g.side) { setSlide(Math.max(0, Math.min(SHARE_W, (g.peek ? SHARE_W : 0) + dx))); return; }
    const d = compact ? e.clientY - g.y : e.clientX - g.x;
    if (!g.moved && Math.abs(d) > 6) { g.moved = true; e.currentTarget.setPointerCapture?.(e.pointerId); }
    if (g.moved) { const p = g.p - d / (compact ? 380 : 250); setPos(p); setTarget(p); }
  };
  const up = () => {
    const g = drag.current; drag.current = null;
    if (g?.side) {
      // a short or quick push is enough: right opens Share, left puts it away
      const flick = Math.abs(g.vx || 0) > 0.25 ? Math.sign(g.vx) : 0;
      const open = flick ? flick > 0 : g.peek ? slideRef.current > SHARE_W * 0.7 : slideRef.current > SHARE_W * 0.3;
      setPeek(open); setSlide(open ? SHARE_W : 0); return;
    }
    if (g && !g.moved && g.peek) { setPeek(false); setSlide(0); return; } // a tap on the card puts Share away
    if (!g || !g.moved) return;
    setPeek(false); setSlide(0);
    const dp = posRef.current - g.p;
    if (compact) {
      // a quick flick moves on even if short; a slow drag past a fifth of a card does too.
      // Pulling the first card down hands the gesture back to the page, which glides to the top.
      const flick = Math.abs(g.vy || 0) > 0.35 ? -Math.sign(g.vy) : 0;
      const dir = flick || (Math.abs(dp) > 0.12 ? Math.sign(dp) : 0);
      if (dir < 0 && Math.round(g.p) <= 0) { setTarget(0); return; }
      setTarget(Math.round(g.p) + dir);
      return;
    }
    setTarget(Math.round(posRef.current));
  };
  const wheelAt = useRef(0);
  const onWheel = (e) => {
    if (compact) return;
    const v = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : 0; // sideways only, so the page still scrolls
    if (Math.abs(v) < 4 || Date.now() - wheelAt.current < 380) return;
    wheelAt.current = Date.now(); go(v > 0 ? 1 : -1);
  };
  const kept = (c, it) => desk.items.find((d) => d.kind === "card" && d.flipbook_id === it?.flipbook_id && d.title === c.headline);
  const [sharing, setSharing] = useState(false);
  const share = async (c, it) => {
    if (sharing) return;
    setSharing(true);
    try { const r = await shareInsight({ slug, lib, c, it }); if (r === "downloaded") toast.success("Insight card saved as an image"); }
    catch { toast.error("Couldn't make the card just now"); }
    finally { setSharing(false); setPeek(false); setSlide(0); }
  };
  const keep = async (c, it) => {
    const k = kept(c, it);
    if (k) { desk.remove(k.id); return; }
    await desk.add({ kind: "card", flipbook_id: it.flipbook_id, page: c.page ?? 0, title: c.headline, a: c.brief, act: c.act || "" }, "Kept on your desk");
  };

  const cardBody = (x, front) => {
    if (x.kind === "station") {
      return (
        <div className="h-full flex flex-col gap-3 text-white">
          {x.it?.thumb && <img src={fileUrl(x.it.thumb)} alt="" className="w-[96px] rounded-[3px] shadow-[0_16px_30px_-12px_rgba(0,0,0,0.9)]" />}
          <p className="text-[21px] font-light leading-snug">{x.title || `From ${x.label}, still worth your time`}</p>
          <p className="text-[14px] text-white/70 leading-relaxed">{x.sub || `${x.count} ${x.count === 1 ? "update" : "updates"} from that issue that matter most to you.`}</p>
          <p className="mt-auto text-[12.5px] text-[color:var(--mist)]">They keep coming as you move along</p>
        </div>
      );
    }
    if (x.kind === "join") {
      return (
        <div className="h-full flex flex-col gap-3 text-white">
          <p className="text-[21px] font-light leading-snug">Your space carries on into every past issue</p>
          <p className="text-[14px] text-white/70 leading-relaxed">Register free and the belt keeps going back, month by month. Cards you keep stack up here, and every card opens in full.</p>
          <button onClick={onJoin} tabIndex={front ? 0 : -1} className="mt-auto self-start h-10 px-5 rounded-full bg-white text-[color:var(--ink)] text-[14px] font-medium" data-testid="space-join">Register free</button>
        </div>
      );
    }
    if (x.kind === "aside") {
      return (
        <div className="h-full flex flex-col">
          <span className="lib-cond self-start text-[12.5px] px-2.5 py-0.5 rounded-full bg-[rgba(10,22,38,0.1)]">Set aside for you</span>
          <h3 className="mt-3 text-[18px] leading-snug font-medium">{x.titles.length === 1 ? "One update" : `${x.titles.length} updates`} this month {x.titles.length === 1 ? "doesn't" : "don't"} touch {adviser ? "your clients" : "you"}</h3>
          <ul className="mt-2 space-y-1.5 text-[13.5px] leading-snug text-[#44546a]">{x.titles.slice(0, 5).map((t) => <li key={t} className="line-clamp-2">{t}</li>)}</ul>
          <p className="mt-auto pt-3 text-[13px] text-[#44546a]">They're in the issue if you're curious. Nothing to do.</p>
        </div>
      );
    }
    const { c, it } = x;
    const k = kept(c, it);
    return (
      <div className="h-full flex flex-col">
        <div className="lib-cond flex items-center gap-2 text-[12.5px] min-w-0">
          <span className={`px-2.5 py-0.5 rounded-full shrink-0 ${c.part ? "bg-[color:var(--navy)] text-white" : "bg-[rgba(32,66,98,0.12)]"}`}>{c.part ? `For your ${c.part.toLowerCase()} side` : sectionTopic(c.section) || c.section}</span>
          <span className="text-[#44546a] truncate">{x.bi > 0 ? `${issueName(it)} · ` : ""}Page {(c.page ?? 0) + 1}</span>
        </div>
        <h3 className={`mt-3 ${compact ? "text-[19px] line-clamp-3" : "text-[17.5px] line-clamp-3"} leading-[1.28] font-medium`}>{c.headline}</h3>
        {c.locked ? (
          <>
            <div className="mt-3 space-y-2 flex-1" aria-hidden="true">{[92, 100, 84, 60].map((w, i) => <span key={i} className="block h-2.5 rounded-full bg-[rgba(10,22,38,0.08)]" style={{ width: `${w}%` }} />)}</div>
            <button onClick={onJoin} tabIndex={front ? 0 : -1} className="mt-4 self-start h-9 px-4 rounded-full bg-[color:var(--navy)] text-white text-[13.5px] font-medium" data-testid="space-unlock">Read it free</button>
          </>
        ) : (
          <>
            <p className={`mt-2 ${compact ? "text-[14.5px] line-clamp-5" : "text-[14px] line-clamp-4"} leading-[1.5]`}>{c.brief}</p>
            {c.act && <p className={`mt-3 rounded-[10px] bg-[rgba(32,66,98,0.08)] px-3 py-2.5 ${compact ? "text-[13.5px] line-clamp-3" : "text-[13px] line-clamp-3"} leading-[1.45]`}><b className="font-medium text-[color:var(--navy)]">{adviser ? "Tell your clients: " : "Worth checking: "}</b>{c.act}</p>}
            <div className="mt-auto pt-3 flex items-center gap-1">
              <button onClick={() => keep(c, it)} tabIndex={front ? 0 : -1} aria-pressed={!!k} className={`h-9 px-3.5 rounded-full border text-[13px] flex items-center gap-1.5 ${k ? "bg-[color:var(--navy)] text-white border-transparent" : "border-[rgba(32,66,98,0.3)] text-[color:var(--navy)] hover:bg-[rgba(32,66,98,0.06)]"}`} data-testid="space-keep">
                {k ? <BookmarkCheck className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}{k ? "Kept" : "Keep"}
              </button>
              {onAsk && <button onClick={() => onAsk({ headline: c.headline, brief: c.brief || "", it, page: c.page ?? 0 })} tabIndex={front ? 0 : -1} className="h-9 px-3 rounded-full text-[13px] text-[color:var(--navy)] hover:bg-[rgba(32,66,98,0.06)]">Ask {firm}</button>}
              {!compact && <button onClick={() => share(c, it)} disabled={sharing} tabIndex={front ? 0 : -1} className="h-9 w-9 rounded-full grid place-items-center text-[color:var(--navy)] hover:bg-[rgba(32,66,98,0.06)]" aria-label="Share as an insight card" title="Share as an insight card" data-testid="space-share-btn">{sharing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Share2 className="w-4 h-4" />}</button>}
              <button onClick={() => onOpen(it, c.page)} onMouseEnter={() => prefetch(it)} tabIndex={front ? 0 : -1} className="ml-auto h-9 px-2 text-[13px] font-medium text-[color:var(--navy)] hover:underline underline-offset-4" data-testid="space-read">Read it →</button>
            </div>
          </>
        )}
      </div>
    );
  };
  const skin = (x) => (x.kind === "station" || x.kind === "join" ? "bg-[color:var(--navy)] text-white" : x.kind === "aside" ? "bg-[#dfe6ee] text-[color:var(--ink)]" : "bg-[color:var(--paper)] text-[color:var(--ink)]");

  const rail = groups;
  const curBlock = belt[cur]?.bi ?? 0;
  const spotsLayer = spotsAt !== null && <Spots slug={slug} lib={lib} spots={belt} start={spotsAt} adviser={adviser} onOpen={(it, pg) => { setSpotsAt(null); onOpen(it, pg); }} onAsk={onAsk} onJoin={() => { setSpotsAt(null); onJoin(); }} onClose={() => setSpotsAt(null)} />;
  if (compact) {
    return (
      <section aria-label="Kept cards" data-testid="card-belt">
        {spotsLayer}
        <div className="pt-1 flex items-center gap-1.5 lib-cond text-[13px] overflow-x-auto lib-noscroll">
          {rail.map((b, i) => <button key={b.fid} onClick={() => { const j = belt.findIndex((x) => x.bi === i); if (j >= 0) setTarget(j); }} className={`shrink-0 h-7 px-3 rounded-full ${i === curBlock ? "bg-white text-[color:var(--ink)]" : "bg-white/[0.08] text-white/70"}`}>{monthOf(meta(b.fid)).slice(0, 3)} {yearOf(meta(b.fid)).slice(2)}</button>)}
          {n > 0 && <span className="ml-auto shrink-0 text-white/55 tabular-nums" aria-live="polite">{cur + 1} of {n}</span>}
        </div>
          <div ref={stage} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={onKey} tabIndex={0} role="region" aria-roledescription="carousel" aria-label="Your cards. Swipe up for the next one."
            className="relative h-[474px] -mx-4 mt-1 overflow-hidden select-none focus:outline-none" style={{ perspective: "900px", touchAction: sideways ? "none" : "pan-x" }} data-testid="space-reel">
            {belt.map((x, i) => {
              const d = circ(i - pos); const a = Math.abs(d); const gone = d < 0;
              if (a > 3.2) return null;
              return (
                <article key={x.key} aria-hidden={a > 0.5} className={`absolute left-4 right-4 top-[46px] h-[420px] overflow-hidden rounded-[20px] p-5 shadow-[0_-10px_30px_-12px_rgba(0,0,0,0.7)] ${skin(x)}`}
                  style={{ transformOrigin: "50% 0", zIndex: 100 - Math.round(d * 10), opacity: gone ? Math.max(0, 1 + d) : d > 2.6 ? 0 : 1,
                    transform: gone ? `translateY(${(d * 620).toFixed(1)}px) rotateX(${(-d * 18).toFixed(2)}deg)` : `translateX(${a < 0.5 ? slide : 0}px) translateY(${(-d * 24).toFixed(1)}px) translateZ(${(-d * 60).toFixed(1)}px) scale(${(1 - d * 0.06).toFixed(3)})`,
                    transition: drag.current?.side ? "none" : "transform 220ms ease",
                    filter: gone ? "none" : `brightness(${Math.max(0.4, 1 - d * 0.22).toFixed(2)})` }} data-testid="space-card">
                  {cardBody(x, a < 0.5)}
                </article>
              );
            })}
            {(() => {
              const f = belt[((Math.round(pos) % n) + n) % n];
              if (!f || f.kind !== "card" || f.c?.locked) return null;
              return (
                <button onClick={() => share(f.c, f.it)} disabled={sharing} aria-label="Share as an insight card"
                  className="absolute left-3 top-[220px] w-14 h-14 rounded-full bg-white text-[color:var(--ink)] grid place-items-center shadow-xl transition-opacity duration-200"
                  style={{ zIndex: 200, opacity: Math.min(1, slide / SHARE_W), pointerEvents: peek ? "auto" : "none" }} data-testid="space-share">
                  {sharing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Share2 className="w-5 h-5" />}
                </button>
              );
            })()}
          </div>
        {n > 1 && (
          <div className="pt-1 flex justify-center">
            <button onClick={() => setSpotsAt(cur)} className="h-11 px-5 rounded-full bg-white text-[color:var(--ink)] text-[14.5px] font-medium flex items-center gap-2" data-testid="belt-spots"><Play className="w-4 h-4 fill-current" />Open as Spots</button>
          </div>
        )}
      </section>
    );
  }
  return (
    <section aria-label="Kept cards" data-testid="card-belt">
      {spotsLayer}
        <div ref={stage} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={onWheel} onKeyDown={onKey}
          onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={() => setHover(false)}
          tabIndex={0} role="region" aria-roledescription="carousel" aria-label="Your cards. Use the arrow keys to move along."
          className="relative -mx-6 mt-1 overflow-hidden select-none cursor-grab focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--mist)]" style={{ height: "clamp(320px, calc(100vh - 420px), 450px)", perspective: "1300px", touchAction: "pan-y" }} data-testid="space-belt">
          <div aria-hidden="true" className="absolute -left-[20%] -right-[20%] -bottom-10 h-[150px] origin-bottom"
            style={{ transform: "rotateX(74deg)", backgroundColor: "rgba(157,184,212,0.05)", backgroundImage: "repeating-linear-gradient(90deg, rgba(157,184,212,0.22) 0 2px, transparent 2px 54px)", backgroundPositionX: `${(-pos * 250).toFixed(1)}px` }} />
          {belt.map((x, i) => {
            const d = circ(i - pos); const a = Math.abs(d);
            if (a > 3.2) return null;
            return (
              <article key={x.key} aria-hidden={a > 0.5} onClick={() => { if (a > 0.5 && !drag.current) setTarget((t) => Math.round(t + circ(i - t))); }}
                className={`absolute top-[10px] bottom-[36px] left-1/2 w-[min(330px,80%)] overflow-hidden rounded-[18px] px-5 py-5 shadow-[0_24px_40px_-18px_rgba(0,0,0,0.8)] transition-[filter] duration-300 ${skin(x)}`}
                style={{ translate: "-50% 0", zIndex: 100 - Math.round(a * 10), opacity: a > 3.1 ? 0 : 1, filter: `brightness(${Math.max(0.35, 1 - a * 0.28).toFixed(2)})`,
                  transform: `translateX(${(d * 250).toFixed(1)}px) translateZ(${(-a * 190).toFixed(1)}px) rotateY(${(-d * 32).toFixed(2)}deg)` }} data-testid="space-card">
                {cardBody(x, a < 0.5)}
              </article>
            );
          })}
        </div>
      {n > 0 && (
        <div className="flex items-center gap-3 mt-1">
          <button onClick={() => setSpotsAt(cur)} className="h-10 px-4 shrink-0 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium flex items-center gap-1.5" title="Open as Spots" data-testid="belt-spots"><Play className="w-3.5 h-3.5 fill-current" />Spots</button>
          <button onClick={() => go(-1)} aria-label="Previous card" className="w-10 h-10 shrink-0 grid place-items-center rounded-full bg-white/10 hover:bg-white/20" data-testid="space-prev"><ChevronLeft className="w-[18px] h-[18px]" /></button>
          <div className="flex-1 min-w-0 flex justify-center gap-4 lib-cond text-[12.5px] overflow-hidden">
            {rail.map((b, i) => {
              const idx = belt.map((x, j) => (x.bi === i && x.kind === "card" ? j : -1)).filter((j) => j >= 0);
              return (
                <button key={b.fid} onClick={() => { const j = belt.findIndex((x) => x.bi === i); if (j >= 0) setTarget((t) => Math.round(t + circ(j - t))); }} className={`shrink-0 flex items-center gap-1.5 ${i === curBlock ? "text-white" : "text-white/45 hover:text-white/75"}`}>
                  {i === 0 ? monthOf(meta(b.fid)) : monthOf(meta(b.fid)).slice(0, 3)}
                  {i === curBlock && idx.slice(0, 8).map((j) => <span key={j} className={`h-1.5 rounded-full transition-all ${j === cur ? "w-4 bg-white" : "w-1.5 bg-white/35"}`} />)}
                </button>
              );
            })}
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin text-white/45" />}
          </div>
          <button onClick={() => setPlaying((p) => !p)} aria-label={playing ? "Pause" : "Play"} className="w-10 h-10 shrink-0 grid place-items-center rounded-full bg-white/10 hover:bg-white/20" data-testid="space-play">{playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}</button>
          <button onClick={() => go(1)} aria-label="Next card" className="w-10 h-10 shrink-0 grid place-items-center rounded-full bg-white text-[color:var(--ink)]" data-testid="space-next"><ChevronRight className="w-[18px] h-[18px]" /></button>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ my desk
   A reader's own saved pages, notes and Ask answers, kept privately for them. */
const Desk = createContext({ ok: false, items: [], add: () => {}, remove: () => {}, edit: () => {}, open: () => {}, need: () => {} });
const useDesk = () => useContext(Desk);
const deskFind = (items, kind, fid, page) => items.find((d) => d.kind === kind && d.flipbook_id === fid && d.page === page);

function NoteBox({ item, page, onClose }) {
  const desk = useDesk();
  const prev = deskFind(desk.items, "note", item.flipbook_id, page);
  const [text, setText] = useState(prev?.note || "");
  const [busy, setBusy] = useState(false);
  const head = headlineAt(item, page);
  const save = async () => {
    setBusy(true);
    const ok = await desk.add({ kind: "note", flipbook_id: item.flipbook_id, page, title: head?.title || "", note: text }, "Note saved to your desk");
    setBusy(false); if (ok) onClose();
  };
  return (
    <div className="fixed z-[70] right-3 sm:right-6 bottom-24 w-[min(380px,calc(100vw-24px))] lib-solid rounded-2xl p-4 lib-swap" role="dialog" aria-label="Note on this page" data-testid="note-box">
      <div className="flex items-start justify-between gap-3 mb-2">
        <div className="min-w-0"><p className="lib-cond text-[12px] text-[color:var(--mist)]">{issueName(item)}, page {page + 1}</p>{head && <p className="text-[13.5px] text-white/80 truncate">{head.title}</p>}</div>
        <button onClick={onClose} className="w-8 h-8 -mr-1 -mt-1 grid place-items-center rounded-full hover:bg-white/10 shrink-0" aria-label="Close"><X className="w-4 h-4" /></button>
      </div>
      <textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={4000} placeholder="Your note: what to check, who to tell, how it applies..."
        className="w-full rounded-xl bg-black/25 border border-white/15 px-3 py-2.5 text-[14.5px] leading-relaxed placeholder:text-white/35 focus:outline-none focus:border-[color:var(--mist)] resize-none" data-testid="note-text" />
      <div className="mt-2.5 flex items-center gap-3">
        <span className="text-[12px] text-white/45 flex-1">Only you can see your notes.</span>
        <button onClick={save} disabled={busy || (!text.trim() && !prev)} className="h-9 px-4 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium disabled:opacity-50 flex items-center gap-2" data-testid="note-save">{busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}Save note</button>
      </div>
    </div>
  );
}

/* Registration in one step (name, email, password), offered warmly at the moment it pays
   off: opening a past issue, the full industry briefs, your own edition, Ask, the desk,
   comments, highlights, PDFs. Each moment leads with what the reader gets from it. */
const JOIN_COPY = {
  issue: ["Every past issue, in one place", "Register free to read every past issue, search across all of them and keep the PDFs for your files."],
  pdf: ["Keep it for your files", "Register free to download this issue and every past one as a PDF."],
  edition: ["Your own edition", "Tell us what you follow. Each visit will open with the updates on your watchlist, the dates that apply to you, and a shorter audio briefing on just those subjects."],
  lens: ["Every brief for your industry", "Each update this month, retold in a few lines from your side of the table. Register free to read them all."],
  comment: ["Join the conversation", "Ask {firm} about this passage and get the reply right here, or share your view with other readers."],
  highlight: ["Keep this passage", "Highlight what matters and find it again, with your notes, on any device."],
  save: ["Keep this page for later", "Save pages and write private notes beside them, ready on any device."],
  note: ["Make a note of it", "Write private notes beside any page and find them again on any device."],
  ask: ["Ask {firm}", "Ask anything about the {title} and get answers drawn from every issue, with the page each point comes from."],
  desk: ["Your own desk", "Save pages, highlight passages, keep notes and answers, all in one place on every device you use."],
  welcome: ["Get more from every issue", "Registering is free and takes a moment. Here is what opens up for you."],
};
const PERK = {
  archive: "Every past issue, with search across all of them",
  pdf: "The PDFs, to keep for your files",
  lens: "Every update retold in a few lines for your industry",
  edition: "Your own edition: your watchlist first, every visit",
  ask: "Ask {firm} anything, with answers drawn from every issue",
  desk: "Saved pages, highlights and private notes, on any device",
  talk: "Ask {firm} about any passage and get the reply on the page",
};
const PERK_ORDER = {
  issue: ["archive", "pdf", "lens", "ask"], pdf: ["pdf", "archive", "desk", "ask"],
  edition: ["edition", "lens", "archive", "desk"], lens: ["lens", "edition", "archive", "ask"],
  ask: ["ask", "archive", "desk", "lens"], comment: ["talk", "desk", "ask", "archive"],
  welcome: ["archive", "lens", "ask", "desk"],
};
const fill = (t, lib) => t.replace(/\{firm\}/g, shortName(lib.brand?.name) || "us").replace(/\{title\}/g, lib.title || "Communique");
function joinPerks(reason, lib) {
  const has = { lens: !!(lib.ask_ai && lib.industries?.length), ask: !!lib.ask_ai, talk: true, archive: !!lib.archive_gate, pdf: true, edition: true, desk: true };
  return (PERK_ORDER[reason] || ["desk", "archive", "ask", "lens"]).filter((k) => has[k]).slice(0, 4).map((k) => fill(PERK[k], lib));
}

/* Registration as quick as it can be: name and email, then a password, and they're in.
   Everything else (industries, topics, company, issue emails) waits for the profile. A reader
   we already know on this device (from the issue email or an earlier visit) only adds a password. */
function DeskJoin({ slug, lib, reason = "desk", name: knownName = "", email: knownEmail = "", given = null, item = null, onClose, onDone }) {
  const [mode, setMode] = useState(reason === "again" || given?.signin ? "signin" : "join");
  const [f, setF] = useState({ name: given?.name || knownName, email: given?.email || knownEmail, password: "", website: "" });
  const [step, setStep] = useState((given?.name && given?.email) || (knownName && knownEmail) ? "secret" : "who"); // who | secret; `given` was typed beside the prompt
  const edition = reason === "edition";
  // an industry already picked on the "in short" cards carries over, so their briefs are ready
  const industries = useMemo(() => { try { const x = localStorage.getItem(LENS_KEY(slug)); return x && lib.industries?.includes(x) ? [x] : []; } catch { return []; } }, [slug, lib.industries]);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pwRef = useRef(null);
  useEffect(() => { const k = (e) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  useEffect(() => { if (step === "secret" && mode === "join") setTimeout(() => pwRef.current?.focus(), 60); }, [step, mode]);
  const [sent, setSent] = useState(false);
  const first = (f.name || "").trim().split(/\s+/)[0];
  const go = (m) => { setMode(m); setErr(""); setSent(false); };
  const welcome = (data, joined) => {
    joinDraft.name = ""; joinDraft.email = "";
    const n = (data.name || "").split(" ")[0];
    toast.success(joined ? `Welcome${n ? `, ${n}` : ""}. You're in.` : `Welcome back${n ? `, ${n}` : ""}.`, { icon: <DrawnTick className="w-5 h-5" delay={200} /> });
    onDone({ token: data.token, name: data.name }, false, joined);
  };
  const post = (body) => publicApi.post(`/public/libraries/${slug}/register`, { website: f.website, ...body }, { headers: staffHeaders() });
  const submit = async (e) => {
    e.preventDefault(); setErr("");
    const form = e.currentTarget;
    if (mode === "join" && step === "who") {
      const email = f.email.trim();
      if (!f.name.trim()) { setErr("Please tell us your name."); nudgeIn(form, "join-name"); return; }
      if (!EMAIL_OK.test(email)) { setErr("That email doesn't look complete. Please check it."); nudgeIn(form, "join-email"); return; }
      setF((x) => ({ ...x, email })); setStep("secret"); return;
    }
    setBusy(true);
    if (mode === "forgot") {
      try { await publicApi.post(`/public/libraries/${slug}/desk/email`, { email: f.email, website: f.website, reset: true }); setSent(true); }
      catch (x) { setErr(x?.response?.status === 503 ? `Please write to ${lib.brand?.contact || lib.brand?.name || "the firm"} and we'll set up a new password for you straight away.` : errMsg(x)); }
      setBusy(false); return;
    }
    try {
      const { data } = await post(mode === "join" ? { mode, name: f.name, email: f.email, password: f.password, industries } : { mode, email: f.email, password: f.password });
      welcome(data, mode === "join");
    } catch (x) {
      const st = x?.response?.status, detail = x?.response?.data?.detail || "";
      if (st === 409 && mode === "join" && /Sign in/.test(detail)) {
        // already registered: the password they just typed may well be theirs
        try { const { data } = await post({ mode: "signin", email: f.email, password: f.password }); welcome(data, false); setBusy(false); return; } catch { /* fall through to sign in */ }
        setMode("signin"); setF((v) => ({ ...v, password: "" }));
        setErr("You're already registered with this email. Enter your password to sign in.");
      } else { setErr(errMsg(x)); if (st === 401) nudgeIn(form, "join-password"); }
    }
    setBusy(false);
  };
  const field = "w-full h-12 rounded-xl bg-black/25 border border-white/15 px-4 text-[16px] placeholder:text-white/35 focus:outline-none focus:border-[color:var(--mist)]";
  const copy = JOIN_COPY[reason] || JOIN_COPY.desk;
  const [title, line] = mode === "forgot" ? ["Choose a new password", "Enter the email you registered with and we'll send you a link to set a new password."]
    : mode === "signin" ? ["Welcome back", reason === "again" ? "Your sign-in on this device has ended. Sign in again to open your profile." : "Sign in and pick up where you left off, on any device."]
    : step === "secret" ? [first ? `Nice to meet you, ${first}` : "One last step", "Choose a password and you're in. It keeps your space yours on any device."]
    : [fill(copy[0], lib), fill(copy[1], lib)];
  const perks = joinPerks(reason, lib);
  const brand = lib.brand?.name || "The firm";
  const Icon = reason === "comment" ? MessageSquarePlus : reason === "highlight" ? Highlighter : ["issue", "pdf", "edition", "lens", "welcome"].includes(reason) ? UserPlus : NotebookPen;
  const joinWho = mode === "join" && step === "who";
  const secretField = (
    <div className="relative">
      <input ref={pwRef} required minLength={8} type={show ? "text" : "password"} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} placeholder={mode === "join" ? "Password, 8 or more characters" : "Password"} aria-label="Password" autoComplete={mode === "join" ? "new-password" : "current-password"} className={`${field} pr-16`} data-testid="join-password" />
      <button type="button" onClick={() => setShow((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 h-8 px-2.5 rounded-full text-[12px] text-white/60 hover:text-white hover:bg-white/10">{show ? "Hide" : "Show"}</button>
    </div>
  );
  return createPortal(
    <div className="lib fixed inset-0 z-[90] grid place-items-center p-3 sm:p-6 lib-spot-in text-white" style={{ background: "transparent" }} role="dialog" aria-modal="true" aria-label={title} data-testid="desk-join" data-reason={reason} data-step={mode === "join" ? step : mode}>
      <button className="absolute inset-0 w-full h-full bg-[#081320]/80 backdrop-blur-sm cursor-default" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <div className="lib-solid lib-spot relative w-[min(440px,100%)] max-h-full overflow-y-auto lib-scroll rounded-3xl p-6 sm:p-8">
        <button onClick={onClose} className="absolute right-4 top-4 w-9 h-9 grid place-items-center rounded-full hover:bg-white/10" aria-label="Close"><X className="w-4 h-4" /></button>
        <div className="flex items-center gap-4 pr-8">
          {item?.thumb && joinWho && <img src={fileUrl(item.thumb)} alt="" className="w-12 rounded-[3px] shadow-xl shrink-0" />}
          <div className="min-w-0">
            <p className="lib-cond text-[13px] text-[color:var(--mist)] flex items-center gap-2"><Icon className="w-3.5 h-3.5" />{mode === "join" ? (step === "secret" ? "Step 2 of 2" : item ? issueName(item) : "Free for readers, in two steps") : "Sign in"}</p>
            <h2 className="mt-1 text-[26px] font-light leading-tight">{title}</h2>
          </div>
        </div>
        <p className="mt-2 text-[14.5px] text-white/65 leading-relaxed">{line}</p>
        {joinWho && !edition && (
          <ul className="mt-4 space-y-1.5" data-testid="join-perks">
            {perks.map((t) => <li key={t} className="flex items-start gap-2 text-[13.5px] text-white/80"><Check className="w-4 h-4 mt-0.5 shrink-0 text-[color:var(--mist)]" />{t}</li>)}
          </ul>
        )}
        {mode === "forgot" && sent ? (
          <div className="mt-5 space-y-4" data-testid="forgot-sent">
            <p className="text-[14.5px] text-white/80 leading-relaxed">If <b>{f.email}</b> is registered with us, a link is on its way. It works once, for 30 minutes. Do check your spam folder if it hasn't arrived in a few minutes.</p>
            <button onClick={() => go("signin")} className="w-full h-12 rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium">Back to sign in</button>
          </div>
        ) : (
        <form onSubmit={submit} onInvalidCapture={nudgeInvalid} noValidate={joinWho} className="mt-5 space-y-2.5" data-testid="join-form">
          {joinWho && <>
            <input autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Your name" aria-label="Your name" autoComplete="name" enterKeyHint="next" className={field} data-testid="join-name" />
            <input type="email" inputMode="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="Work email" aria-label="Email" autoComplete="email" enterKeyHint="next" className={field} data-testid="join-email" />
          </>}
          {mode === "join" && step === "secret" && <>
            <div className="flex items-center gap-2 h-10 px-3.5 rounded-xl bg-white/[0.06] text-[13.5px] text-white/70" data-testid="join-who">
              <span className="min-w-0 flex-1 truncate">{f.email}</span>
              {!(knownName && knownEmail) && <button type="button" onClick={() => { setStep("who"); setErr(""); }} className="text-[color:var(--mist)] hover:text-white shrink-0" data-testid="join-change">Change</button>}
              <input type="email" value={f.email} readOnly autoComplete="username" className="hidden" aria-hidden="true" tabIndex={-1} />
            </div>
            {secretField}
          </>}
          {mode !== "join" && <input required type="email" inputMode="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="Work email" aria-label="Email" autoComplete="email" className={field} data-testid="join-email" />}
          {mode === "signin" && secretField}
          {mode === "signin" && <div className="text-right"><button type="button" onClick={() => go("forgot")} className="text-[13px] text-[color:var(--mist)] hover:text-white" data-testid="join-forgot">Forgot password?</button></div>}
          <input tabIndex={-1} autoComplete="off" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} className="hidden" aria-hidden="true" />
          {err && <p className="text-[13px] text-[#ffb4a8]" role="alert" data-testid="join-error">{err}</p>}
          <button disabled={busy} className="w-full h-12 rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium disabled:opacity-60 flex items-center justify-center gap-2" data-testid="join-submit">{busy && <Loader2 className="w-4 h-4 animate-spin" />}{joinWho ? "Continue" : mode === "join" ? (edition ? "Make it mine" : reason === "ask" ? "Get my answer" : "Start reading") : mode === "forgot" ? "Email me a link" : "Sign in"}</button>
        </form>
        )}
        <p className="mt-3 text-center text-[13.5px] text-white/60">
          {mode === "join" ? "Already registered? " : mode === "forgot" ? "Remembered it? " : "New here? "}
          <button onClick={() => go(mode === "signin" ? "join" : "signin")} className="text-[color:var(--mist)] hover:text-white font-medium" data-testid="join-switch">{mode === "signin" ? "Register free" : "Sign in"}</button>
        </p>
        {mode === "join" && <p className="mt-3 text-[12px] text-white/45 leading-relaxed text-center">{step === "secret" ? "Your topics, industry and company can wait: add them from your profile whenever you like. " : ""}{brand} uses your details only to run your reading space, and never shares them outside the firm. <a href="/privacy" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-white/70">Privacy note</a></p>}
      </div>
    </div>,
    document.body,
  );
}

/* First-time tour: a few stops over a blurred page, shown once after registering or the first
   time a reader opens their space (not when they arrive from the issue email). Skip is always there. */
const TOUR_KEY = (slug) => `fc_tour_${slug}`;
const toured = (slug) => { try { return !!localStorage.getItem(TOUR_KEY(slug)); } catch { return true; } };
function tourStops(lib, phone, describes) {
  const firm = shortName(lib.brand?.name) || "the firm";
  const act = describes === "adviser" ? "what to tell your clients" : "what is worth checking";
  if (phone) return [
    ["space-front", "Your space", `Written for you by ${firm}. Each Spot says what an update means for you and ${act}.`],
    ["nav-spots", "Spots", "All your Spots, one a screen. Swipe up for the next; swipe sideways to change tabs."],
    ["ask-bubble", `Ask ${firm}`, "This bubble is always here. Ask anything across every issue; answers point to the page."],
    ["nav-desk", "My desk", "Everything you keep: Spots, pages, notes and answers."],
    ["profile-open", "Your profile", "Change what your space follows. Replay this tour from here."],
  ];
  return [
    ["tab-home", "This month", "The latest issue always opens here first, the day it is out."],
    ["space-front", "Your space", `Written for you by ${firm}. Each Spot says what an update means for you and ${act}.`],
    ["tab-spots", "Spots", "All your Spots, one a screen, from this month back through earlier issues. Scroll or use the arrow keys."],
    ["tab-ask|ask-pill", `Ask ${firm}`, "Ask anything across every issue. Each answer points to the page it comes from."],
    ["tab-desk", "My desk", "Everything you keep lives here: Spots, saved pages, private notes and answers, on any device you sign in on."],
    ["profile-open", "Your profile", "Change your industries, topics and who you read for. You can take this tour again from here."],
  ];
}
function findStop(sel) {
  for (const id of sel.split("|")) {
    for (const el of document.querySelectorAll(`[data-testid="${id}"]`)) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}
function Tour({ lib, phone, describes, onDone }) {
  const stops = useMemo(() => tourStops(lib, phone, describes), [lib, phone, describes]);
  const [i, setI] = useState(0);
  const [rect, setRect] = useState(null);
  const [vw, setVw] = useState(() => [window.innerWidth, window.innerHeight]);
  const live = stops.filter(([sel]) => findStop(sel));
  const stop = live[Math.min(i, live.length - 1)];
  useLayoutEffect(() => {
    if (!stop) return undefined;
    const el = findStop(stop[0]);
    if (!el) return undefined;
    el.scrollIntoView({ block: phone ? "start" : "nearest", behavior: "auto" });
    const measure = () => { const r = el.getBoundingClientRect(); setRect({ x: r.left, y: r.top, w: r.width, h: r.height }); setVw([window.innerWidth, window.innerHeight]); };
    measure();
    const t = setTimeout(measure, 250);
    window.addEventListener("resize", measure); window.addEventListener("scroll", measure, true);
    return () => { clearTimeout(t); window.removeEventListener("resize", measure); window.removeEventListener("scroll", measure, true); };
  }, [stop, phone]);
  const last = i >= live.length - 1;
  const next = useCallback(() => (last ? onDone() : setI((n) => n + 1)), [last, onDone]);
  useEffect(() => {
    const k = (e) => { if (e.key === "Escape") onDone(); else if (e.key === "ArrowRight" || e.key === "Enter") { e.preventDefault(); next(); } else if (e.key === "ArrowLeft") setI((n) => Math.max(0, n - 1)); };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [next, onDone]);
  useEffect(() => { if (!live.length) onDone(); }, [live.length, onDone]);
  if (!stop || !rect) return null;
  const [W, H] = vw;
  const pad = 8;
  // the hole, kept on screen even when the target is taller than the window
  const x = Math.max(4, rect.x - pad), y = Math.max(4, rect.y - pad);
  const w = Math.min(W - 4, rect.x + rect.w + pad) - x, h = Math.min(H - 4, rect.y + rect.h + pad) - y;
  // phone: the card is a sheet along the bottom (or the top, when the stop is the bottom bar)
  const sheetTop = phone && rect.y + rect.h / 2 > H * 0.55;
  const cw = phone ? W - 24 : Math.min(340, W - 24);
  const below = H - (y + h) > 210, above = y > 210;
  // a tall target (the space) gets the card beside it, whichever side has room
  const right = !below && !above && W - (x + w) > cw + 32;
  const lside = !below && !above && !right && x > cw + 32;
  const side = right || lside;
  const left = phone ? 12 : right ? x + w + 16 : lside ? x - cw - 16 : Math.min(Math.max(12, x + w / 2 - cw / 2), W - cw - 12);
  const top = phone ? (sheetTop ? 12 : undefined) : side ? Math.min(Math.max(12, y + 40), H - 280) : below ? y + h + 14 : above ? undefined : undefined;
  const bottom = phone ? (sheetTop ? undefined : 12) : side || below ? undefined : above ? H - y + 14 : 16;
  const veil = "fixed bg-[#081320]/70 backdrop-blur-[5px]";
  return createPortal(
    <div className="lib fixed inset-0 z-[95] text-white lib-spot-in" style={{ background: "transparent" }} role="dialog" aria-modal="true" aria-label="A quick tour" data-testid="tour">
      <div className={veil} style={{ left: 0, top: 0, width: W, height: y }} />
      <div className={veil} style={{ left: 0, top: y + h, width: W, height: Math.max(0, H - y - h) }} />
      <div className={veil} style={{ left: 0, top: y, width: x, height: h }} />
      <div className={veil} style={{ left: x + w, top: y, width: Math.max(0, W - x - w), height: h }} />
      <div className="fixed rounded-2xl ring-2 ring-[color:var(--mist)] shadow-[0_0_0_6px_rgba(157,184,212,0.18)] pointer-events-none transition-all duration-300" style={{ left: x, top: y, width: w, height: h }} />
      <div className="fixed lib-solid rounded-2xl p-5 shadow-2xl transition-all duration-300" style={{ left, top, bottom, width: cw }} data-testid="tour-card">
        <div className="flex items-center gap-2">
          <p className="lib-cond text-[13px] text-[color:var(--mist)]">{i + 1} of {live.length}</p>
          <button onClick={onDone} className="ml-auto h-8 px-3 rounded-full text-[13px] text-white/70 hover:text-white hover:bg-white/10" data-testid="tour-skip">Skip tour</button>
        </div>
        <h3 className="mt-1 text-[20px] font-light leading-tight">{stop[1]}</h3>
        <p className="mt-1.5 text-[14px] leading-relaxed text-white/75">{stop[2]}</p>
        <div className="mt-4 flex items-center gap-2">
          <div className="flex gap-1.5" aria-hidden="true">{live.map((_, n) => <span key={n} className={`h-1.5 rounded-full transition-all ${n === i ? "w-5 bg-white" : "w-1.5 bg-white/30"}`} />)}</div>
          {i > 0 && <button onClick={() => setI((n) => n - 1)} className="ml-auto h-9 px-3 rounded-full text-[13.5px] text-white/80 hover:bg-white/10" data-testid="tour-back">Back</button>}
          <button onClick={next} autoFocus className={`${i > 0 ? "" : "ml-auto"} h-9 px-4 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium`} data-testid="tour-next">{last ? "Start reading" : "Next"}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* After the emailed reset link, or signing in with a temporary password from the firm:
   the reader chooses their own password before carrying on. */
function NewPassword({ slug, onDone, onClose }) {
  const [pw, setPw] = useState({ a: "", b: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async (e) => {
    e.preventDefault(); setErr("");
    if (pw.a !== pw.b) { setErr("The two passwords don't match."); nudgeIn(e.currentTarget, "new-password-b"); return; }
    setBusy(true);
    try { await publicApi.put(`/public/libraries/${slug}/password`, { password: pw.a }); toast.success("Your new password is set. Use it to sign in on any device."); onDone(); }
    catch (x) { setErr(errMsg(x)); }
    setBusy(false);
  };
  const field = "w-full h-11 rounded-xl bg-black/25 border border-white/15 px-3.5 text-[15px] placeholder:text-white/35 focus:outline-none focus:border-[color:var(--mist)]";
  return createPortal(
    <div className="lib fixed inset-0 z-[95] grid place-items-center p-3 sm:p-6 text-white" role="dialog" aria-modal="true" aria-label="Choose a new password" data-testid="new-password">
      <button className="absolute inset-0 w-full h-full bg-[#081320]/80 backdrop-blur-sm cursor-default" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <form onSubmit={save} onInvalidCapture={nudgeInvalid} className="lib-solid relative w-[min(420px,100%)] rounded-3xl p-6 sm:p-8 space-y-2.5">
        <h2 className="text-[24px] font-light leading-tight">Choose a new password</h2>
        <p className="text-[14px] text-white/65 leading-relaxed pb-1">You're signed in. Pick a password of your own, 8 or more characters, to open your desk on any device.</p>
        <input autoFocus required minLength={8} type="password" value={pw.a} onChange={(e) => setPw({ ...pw, a: e.target.value })} placeholder="New password" autoComplete="new-password" className={field} data-testid="new-password-a" />
        <input required minLength={8} type="password" value={pw.b} onChange={(e) => setPw({ ...pw, b: e.target.value })} placeholder="Type it again" autoComplete="new-password" className={field} data-testid="new-password-b" />
        {err && <p className="text-[13px] text-[#ffb4a8]" role="alert">{err}</p>}
        <button disabled={busy} className="w-full h-12 rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium disabled:opacity-60 flex items-center justify-center gap-2" data-testid="new-password-save">{busy && <Loader2 className="w-4 h-4 animate-spin" />}Save password</button>
        <button type="button" onClick={onClose} className="w-full text-[13px] text-white/50 hover:text-white">Later</button>
      </form>
    </div>,
    document.body,
  );
}

/* For readers whose desk opened on this device before passwords: one field to open it anywhere. */
function AddPassword({ slug, change = false, onDone }) {
  const [open, setOpen] = useState(false);
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await publicApi.put(`/public/libraries/${slug}/password`, { password: pw }); toast.success("Done. Sign in with your email and this password on any device."); onDone(); }
    catch (x) { toast.error(errMsg(x)); }
    setBusy(false);
  };
  if (!open) return <button onClick={() => setOpen(true)} className="w-full text-[12.5px] text-[color:var(--mist)] hover:text-white" data-testid="add-password">{change ? "Change your password" : "Add a password to open your desk on any device"}</button>;
  return (
    <form onSubmit={save} className="flex gap-2">
      <input autoFocus required minLength={8} type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder={change ? "New password" : "Choose a password"} autoComplete="new-password" className="flex-1 h-10 rounded-full bg-black/25 border border-white/15 px-4 text-[14px] placeholder:text-white/35 focus:outline-none focus:border-[color:var(--mist)]" />
      <button disabled={busy} className="h-10 px-4 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium">Save</button>
    </form>
  );
}

/* The reader's right to be forgotten: one tap, then one confirmation, and everything the
   library keeps about them is gone. */
function ForgetMe({ slug }) {
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const forget = async () => {
    setBusy(true);
    try {
      await publicApi.delete(`/public/libraries/${slug}/me`);
      try { localStorage.removeItem(READER_KEY(slug)); localStorage.removeItem(SUB_KEY(slug)); } catch { /* private mode */ }
      setReaderToken("");
      toast.success("Your details, desk, comments and reading history have been deleted.");
      setTimeout(() => window.location.assign(`/library/${slug}`), 1200);
    } catch (x) { toast.error(errMsg(x)); setBusy(false); }
  };
  if (!ask) return <button onClick={() => setAsk(true)} className="w-full text-[11.5px] text-white/35 hover:text-white/70 underline underline-offset-2" data-testid="forget-me">Delete my details and everything on my desk</button>;
  return (
    <div className="rounded-2xl border border-white/15 p-3 text-center space-y-2" data-testid="forget-me-confirm">
      <p className="text-[12.5px] text-white/75 leading-snug">This permanently deletes your details, your desk, your comments and your reading history here. It can't be undone.</p>
      <div className="flex justify-center gap-2">
        <button onClick={() => setAsk(false)} className="h-8 px-3 rounded-full text-[13px] text-white/70 hover:bg-white/10">Keep them</button>
        <button disabled={busy} onClick={forget} className="h-8 px-3.5 rounded-full bg-white text-[color:var(--ink)] text-[13px] font-medium">{busy ? "Deleting..." : "Delete everything"}</button>
      </div>
    </div>
  );
}

function DeviceLink({ slug }) {
  const [link, setLink] = useState(null);
  const [qr, setQr] = useState("");
  const make = async () => {
    try {
      const { data } = await publicApi.post(`/public/libraries/${slug}/desk/device`);
      const url = `${window.location.origin}/library/${slug}?k=${data.k}`;
      setLink({ url, minutes: data.minutes });
      setQr(await QRCode.toDataURL(url, { margin: 1, width: 220, color: { dark: "#0a1626", light: "#ffffff" } }));
    } catch (e) { toast.error(errMsg(e)); }
  };
  if (!link) return <button onClick={make} className="w-full h-10 rounded-full border border-white/15 text-[13.5px] text-white/85 hover:bg-white/10 flex items-center justify-center gap-2" data-testid="desk-device"><Smartphone className="w-4 h-4" />Open on another device</button>;
  return (
    <div className="rounded-2xl bg-white/[0.05] border border-white/10 p-4 flex gap-4 items-center lib-swap" data-testid="desk-device-link">
      {qr && <img src={qr} alt="QR code to open your desk on your phone" className="w-28 h-28 rounded-lg shrink-0" />}
      <div className="min-w-0 text-[13px] text-white/70 leading-relaxed">
        Scan with your phone's camera, or send yourself the link. It works once, for the next {link.minutes} minutes.
        <button onClick={async () => { await copyText(link.url); toast.success("Link copied"); }} className="mt-2 h-8 px-3 rounded-full bg-white/10 hover:bg-white/20 text-white text-[12.5px] flex items-center gap-1.5"><Link2 className="w-3.5 h-3.5" />Copy link</button>
      </div>
    </div>
  );
}

const DESK_TABS = ["cards", "saved", "answers"];
function DeskPanel({ slug, lib, profile, onOpen, onClose, onPassword, onEdge = null }) {
  const desk = useDesk();
  const [tab, setTab] = useState(() => (desk.items.some((d) => d.kind === "card") ? "cards" : "saved"));
  const [editing, setEditing] = useState(null); // { id, text }
  // a sideways swipe moves between Spots, Pages and Answers; the list follows the finger and slides.
  // Past the first tab it hands over to the tabs behind My desk.
  const list = useRef(null);
  const sw = useRef(null);
  const slideTab = (to, dir) => {
    const el = list.current; const w = el?.clientWidth || 400;
    if (!el || reduceMotion()) { setTab(to); return; }
    el.style.transition = "transform 160ms cubic-bezier(0.4, 0, 1, 1), opacity 160ms"; el.style.transform = `translate3d(${dir === "left" ? -w * 0.6 : w * 0.6}px,0,0)`; el.style.opacity = "0";
    setTimeout(() => {
      tick(6); setTab(to); el.scrollTop = 0;
      el.style.transition = "none"; el.style.transform = `translate3d(${dir === "left" ? w * 0.6 : -w * 0.6}px,0,0)`;
      requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transition = "transform 320ms cubic-bezier(0.16, 1, 0.3, 1), opacity 220ms"; el.style.transform = ""; el.style.opacity = ""; setTimeout(() => { el.style.transition = ""; }, 340); }));
    }, 160);
  };
  const tStart = (e) => { if (e.touches.length !== 1 || editing || ownsSideways(e.target, list.current)) { sw.current = null; return; } const t = e.touches[0]; sw.current = { x: t.clientX, y: t.clientY, at: Date.now(), side: false, gone: false, dx: 0 }; };
  const tMove = (e) => {
    const g = sw.current; if (!g || g.gone) return;
    const t = e.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
    if (!g.side) { if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { g.gone = true; return; } if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) g.side = true; else return; }
    const i = DESK_TABS.indexOf(tab) + (dx < 0 ? 1 : -1);
    g.dx = (i >= 0 && i < DESK_TABS.length) || (i < 0 && onEdge) ? dx : dx * 0.25;
    if (list.current) { list.current.style.transition = "none"; list.current.style.transform = `translate3d(${g.dx}px,0,0)`; }
  };
  const tEnd = (e) => {
    const g = sw.current; sw.current = null; if (!g || g.gone || !g.side) return;
    const t = e.changedTouches[0], dx = t.clientX - g.x, ms = Date.now() - g.at, el = list.current;
    const far = Math.abs(dx) > (el?.clientWidth || 400) * 0.28 || (Math.abs(dx) > 60 && ms < 450);
    const i = DESK_TABS.indexOf(tab) + (dx < 0 ? 1 : -1);
    if (far && i >= 0 && i < DESK_TABS.length) { slideTab(DESK_TABS[i], dx < 0 ? "left" : "right"); return; }
    if (far && i < 0 && onEdge) { if (el) { el.style.transition = ""; el.style.transform = ""; } onEdge("right"); return; }
    if (el) { el.style.transition = "transform 260ms cubic-bezier(0.16, 1, 0.3, 1)"; el.style.transform = ""; setTimeout(() => { el.style.transition = ""; }, 280); }
  };
  useEffect(() => { const k = (e) => e.key === "Escape" && !editing && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose, editing]);
  const meta = (fid) => lib.items.find((i) => i.flipbook_id === fid);
  // a saved page and its note sit together
  const pages = useMemo(() => {
    const m = new Map();
    desk.items.filter((d) => d.kind !== "answer" && d.kind !== "card" && meta(d.flipbook_id)).forEach((d) => {
      const key = `${d.flipbook_id}:${d.page}`;
      const cur = m.get(key) || { key, flipbook_id: d.flipbook_id, page: d.page, title: "", updated_at: "", marks: [] };
      cur.title = cur.title || d.title;
      if (d.quote) cur.marks.push(d);
      else if (d.kind === "note") cur.note = d; else cur.saved = d;
      if ((d.updated_at || "") > cur.updated_at) cur.updated_at = d.updated_at;
      m.set(key, cur);
    });
    return [...m.values()].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }, [desk.items, lib]); // eslint-disable-line react-hooks/exhaustive-deps
  const answers = desk.items.filter((d) => d.kind === "answer");
  const cards = desk.items.filter((d) => d.kind === "card" && meta(d.flipbook_id));
  const first = (profile?.name || "").split(" ")[0];
  const narrowDesk = typeof window !== "undefined" && window.innerWidth < 768;
  // the kept Spots as a carousel: newest issue first, each earlier issue behind a station card
  const keptBelt = useMemo(() => {
    const by = new Map();
    cards.forEach((d) => { const l = by.get(d.flipbook_id) || []; l.push(d); by.set(d.flipbook_id, l); });
    const groups = [...by.keys()].map((fid) => ({ fid, it: meta(fid) })).sort((a, b) => (b.it?.date || "").localeCompare(a.it?.date || ""));
    const belt = [];
    groups.forEach((g, bi) => {
      const list = by.get(g.fid);
      if (bi > 0) belt.push({ kind: "station", key: `st-${g.fid}`, bi, it: g.it, label: issueName(g.it), title: `Kept from ${issueName(g.it)}`, sub: `${list.length} ${list.length === 1 ? "Spot" : "Spots"} you kept from that issue.` });
      list.forEach((d) => belt.push({ kind: "card", key: d.id, bi, it: g.it, c: { headline: d.title, brief: d.a, act: d.act, page: d.page ?? 0, section: "" } }));
    });
    return { belt, groups };
  }, [desk.items, lib]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="absolute inset-0 z-50 flex justify-end lib-spot-in" role="dialog" aria-modal="true" aria-label="My desk" data-testid="desk-panel">
      <button className="absolute inset-0 w-full h-full bg-[#081320]/70 backdrop-blur-[2px] cursor-default" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <aside className={`lib-solid lib-desk-aside relative h-full ${tab === "cards" && cards.length && !narrowDesk ? "w-[min(760px,100%)]" : "w-[min(440px,100%)]"} transition-[width] duration-300 flex flex-col rounded-l-3xl`}>
        <div className="p-6 pb-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="lib-cond text-[13px] text-[color:var(--mist)] flex items-center gap-2"><NotebookPen className="w-3.5 h-3.5" />{first ? `${first}'s desk` : "My desk"}</p>
              <h2 className="mt-1 text-[24px] font-light leading-tight">Saved for later</h2>
            </div>
            <button onClick={onClose} className="w-9 h-9 grid place-items-center rounded-full hover:bg-white/10" aria-label="Close"><X className="w-4 h-4" /></button>
          </div>
          <div className="mt-4 flex gap-1 p-1 rounded-full bg-black/25" role="tablist">
            {[["cards", `Spots ${cards.length || ""}`], ["saved", `Pages ${pages.length || ""}`], ["answers", `Answers ${answers.length || ""}`]].map(([k, l]) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => { if (k !== tab) slideTab(k, DESK_TABS.indexOf(k) > DESK_TABS.indexOf(tab) ? "left" : "right"); }} className={`flex-1 h-8 rounded-full text-[13px] ${tab === k ? "bg-white text-[color:var(--ink)]" : "text-white/70 hover:text-white"}`}>{l}</button>
            ))}
          </div>
        </div>
        <div ref={list} onTouchStart={tStart} onTouchMove={tMove} onTouchEnd={tEnd} onTouchCancel={tEnd} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden lib-scroll px-6 pb-4 space-y-2.5" data-testid="desk-list">
          {tab === "saved" && (pages.length === 0
            ? <p className="text-[14px] text-white/55 leading-relaxed pt-4">Pages you save, notes you write and passages you highlight appear here. While reading, use <Bookmark className="inline w-3.5 h-3.5 -mt-0.5" /> to save a page, <StickyNote className="inline w-3.5 h-3.5 -mt-0.5" /> to add a note, or select text in Read as text to highlight it.</p>
            : pages.map((x) => {
              const it = meta(x.flipbook_id);
              return (
                <div key={x.key} className="rounded-2xl bg-white/[0.05] border border-white/[0.08] p-3.5 group" data-testid="desk-page">
                  <button onClick={() => { onOpen(it, x.page); onClose(); }} className="w-full text-left flex gap-3">
                    {it?.thumb && <img src={fileUrl(it.thumb)} alt="" className="w-9 rounded-[2px] shrink-0 self-start mt-0.5" />}
                    <span className="min-w-0 flex-1">
                      <span className="lib-cond block text-[12px] text-white/50">{issueName(it)}, page {x.page + 1}</span>
                      <span className="block text-[14.5px] text-white/90 leading-snug group-hover:text-white">{x.title || headlineAt(it, x.page)?.title || "Saved page"}</span>
                    </span>
                  </button>
                  {editing && x.note && editing.id === x.note.id ? (
                    <div className="mt-2.5">
                      <textarea autoFocus value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} rows={4} className="w-full rounded-xl bg-black/25 border border-white/15 px-3 py-2 text-[14px] focus:outline-none focus:border-[color:var(--mist)] resize-none" />
                      <div className="flex justify-end gap-2 mt-1.5">
                        <button onClick={() => setEditing(null)} className="h-8 px-3 rounded-full text-[13px] text-white/70 hover:bg-white/10">Cancel</button>
                        <button onClick={async () => { await desk.edit(editing.id, editing.text); setEditing(null); }} className="h-8 px-3.5 rounded-full bg-white text-[color:var(--ink)] text-[13px] font-medium">Save</button>
                      </div>
                    </div>
                  ) : x.note?.note ? (
                    <button onClick={() => setEditing({ id: x.note.id, text: x.note.note })} className="mt-2.5 w-full text-left rounded-xl bg-[rgba(157,184,212,0.08)] border-l-2 border-[rgba(157,184,212,0.6)] px-3 py-2 text-[13.5px] text-white/80 whitespace-pre-line hover:bg-[rgba(157,184,212,0.12)]" title="Edit note">{x.note.note}</button>
                  ) : null}
                  {x.marks.map((d) => (
                    <div key={d.id} className="mt-2.5 group/m" data-testid="desk-mark">
                      <p className="text-[13.5px] leading-snug text-white/85"><mark className="fc-mark">{d.quote}</mark></p>
                      {editing && editing.id === d.id ? (
                        <div className="mt-1.5">
                          <textarea autoFocus value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} rows={3} className="w-full rounded-xl bg-black/25 border border-white/15 px-3 py-2 text-[14px] focus:outline-none focus:border-[color:var(--mist)] resize-none" />
                          <div className="flex justify-end gap-2 mt-1.5">
                            <button onClick={() => setEditing(null)} className="h-8 px-3 rounded-full text-[13px] text-white/70 hover:bg-white/10">Cancel</button>
                            <button onClick={async () => { await desk.edit(editing.id, editing.text); setEditing(null); }} className="h-8 px-3.5 rounded-full bg-white text-[color:var(--ink)] text-[13px] font-medium">Save</button>
                          </div>
                        </div>
                      ) : d.note ? (
                        <button onClick={() => setEditing({ id: d.id, text: d.note })} className="mt-1 w-full text-left pl-3 border-l-2 border-[rgba(157,184,212,0.6)] text-[13.5px] text-white/75 whitespace-pre-line hover:text-white" title="Edit note">{d.note}</button>
                      ) : null}
                      <div className="mt-1 flex gap-3 text-[11.5px] text-white/40 opacity-70 group-hover/m:opacity-100">
                        <button onClick={() => desk.remove(d.id)} className="flex items-center gap-1 hover:text-white" aria-label="Remove highlight"><Trash2 className="w-3 h-3" />Remove</button>
                      </div>
                    </div>
                  ))}
                  <div className="mt-2 flex items-center gap-3 text-[12px] text-white/45">
                    <span className="flex-1">{x.saved ? "Saved" : x.note ? "Note" : "Highlighted"} {fmtDate((x.updated_at || "").slice(0, 10))}</span>
                    <button onClick={() => { [x.saved, x.note, ...x.marks].filter(Boolean).forEach((d) => desk.remove(d.id)); }} className="flex items-center gap-1 hover:text-white" aria-label="Remove from desk"><Trash2 className="w-3.5 h-3.5" />Remove</button>
                  </div>
                </div>
              );
            }))}
          {tab === "cards" && (cards.length === 0
            ? <p className="text-[14px] text-white/55 leading-relaxed pt-4">Spots you keep appear here, issue by issue. Tap Keep on any Spot.</p>
            : <CardBelt slug={slug} lib={lib} items={lib.items} belt={keptBelt.belt} groups={keptBelt.groups} compact={narrowDesk} autoplay={false} sideways={false}
                onOpen={(it, p) => { onOpen(it, p ?? 0); onClose(); }} />)}
          {tab === "answers" && (answers.length === 0
            ? <p className="text-[14px] text-white/55 leading-relaxed pt-4">Answers you keep from Ask appear here, with their sources. After Ask answers you, tap "Keep on my desk" under the answer.</p>
            : answers.map((d) => (
              <div key={d.id} className="rounded-2xl bg-white/[0.05] border border-white/[0.08] p-3.5" data-testid="desk-answer">
                <p className="text-[13.5px] text-white/60 pl-3 border-l-2 border-[rgba(157,184,212,0.6)]">{d.q}</p>
                <div className="mt-2 text-[14px]"><AnswerText text={d.a} sources={d.sources} lib={lib} onOpen={(it, p) => { onOpen(it, p); onClose(); }} /></div>
                <div className="mt-2 flex items-center gap-3 text-[12px] text-white/45">
                  <span className="flex-1">Kept {fmtDate((d.created_at || "").slice(0, 10))}</span>
                  <button onClick={() => desk.remove(d.id)} className="flex items-center gap-1 hover:text-white"><Trash2 className="w-3.5 h-3.5" />Remove</button>
                </div>
              </div>
            )))}
        </div>
        <div className="p-6 pt-3 border-t border-white/[0.07] space-y-2.5">
          <DeviceLink slug={slug} />
          {profile?.own && <AddPassword slug={slug} change={!!profile.has_password} onDone={onPassword} />}
          <p className="text-[11.5px] text-white/40 text-center">Your desk is private. Only you can see what you save and write here.</p>
          <ForgetMe slug={slug} />
        </div>
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------------ your profile
   A registered reader's own page: their details, how they're shown, the industries and
   topics that lead every visit, the issue emails, and their account. All of it can be
   changed at any time. */
function ProfilePanel({ slug, lib, profile, topics = [], onSaved, onClose, onSignOut, onJoin, onTour, invites = null, onInvites, logo = null }) {
  const own = profile?.own !== false;
  const leader = profile?.look === "leader";
  const init = useCallback(() => ({
    name: profile?.name || "", designation: profile?.designation || "", organisation: profile?.organisation || "", show_company: !!profile?.show_company,
    industries: profile?.industries?.length ? profile.industries : profile?.industry ? [profile.industry] : [],
    interests: profile?.interests || [], words: profile?.words || [], newsletter: !!profile?.newsletter, describes: profile?.describes || "one",
  }), [profile]);
  const [f, setF] = useState(init);
  const [busy, setBusy] = useState(false);
  useEffect(() => { const k = (e) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const dirty = JSON.stringify(f) !== JSON.stringify(init());
  // topics already on their profile stay pickable even if the shelf doesn't list them; topics their reading suggests are offered
  const all = [...topics, ...f.interests.filter((t) => !topics.some(([x]) => x.toLowerCase() === t.toLowerCase())).map((t) => [t, 0])];
  const suggested = (profile?.also || []).filter((t) => !f.interests.some((x) => x.toLowerCase() === t.toLowerCase())).slice(0, 5);
  const save = async () => {
    setBusy(true);
    const body = own ? { ...f, name: f.name.trim() } : { industries: f.industries, interests: f.interests, words: f.words, describes: f.describes };
    try { const { data } = await publicApi.put(`/public/libraries/${slug}/me`, body); onSaved(data); toast.success("Saved. Your page now follows these choices."); }
    catch (e) { if (e?.response?.status === 403) onJoin(); else toast.error(errMsg(e)); }
    setBusy(false);
  };
  const field = "w-full h-10 rounded-xl bg-black/25 border border-white/15 px-3.5 text-[14px] placeholder:text-white/35 focus:outline-none focus:border-[color:var(--mist)]";
  const label = "lib-cond text-[13px] text-[color:var(--mist)] mb-2";
  return (
    <div className="absolute inset-0 z-50 flex justify-end lib-spot-in" role="dialog" aria-modal="true" aria-label="Your profile" data-testid="profile-panel">
      <button className="absolute inset-0 w-full h-full bg-[#081320]/70 backdrop-blur-[2px] cursor-default" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <aside className="lib-solid relative h-full w-[min(460px,100%)] flex flex-col rounded-l-3xl">
        <div className="p-6 pb-4 flex items-start gap-4 border-b border-white/[0.07]">
          {leader ? <p className="flex-1 pt-1.5 text-[15px]">Your profile</p> : <ReaderHead profile={profile} />}
          <button onClick={onClose} className="w-9 h-9 grid place-items-center rounded-full hover:bg-white/10 shrink-0" aria-label="Close"><X className="w-4 h-4" /></button>
        </div>
        <div className="flex-1 overflow-y-auto lib-scroll p-6 space-y-7">
          {leader && <LeaderCard profile={profile} title={lib.title} logo={logo} />}
          {invites?.length > 0 && <InviteRow n={invites.filter((c) => c.state === "open").length} onClick={onInvites} />}
          <section>
            <p className={label}>Who are you reading for?</p>
            <DescribesPicker value={f.describes} onChange={(v) => setF({ ...f, describes: v })} />
            {profile?.edition === "personal" && <p className="text-[12.5px] text-[color:var(--mist)] mt-2" data-testid="profile-personal">Your space is written personally for you{profile?.organisation ? ` and ${profile.organisation}` : ""} by {lib.brand?.name || "the firm"}.</p>}
          </section>
          {lib.industries?.length > 0 && f.describes !== "adviser" && (
            <section>
              <p className={label}>{f.describes === "group" ? "Your group's industries" : "Your industries"}</p>
              <IndustryPicker lib={lib} value={f.industries} onChange={(v) => setF({ ...f, industries: v })} />
              <p className="text-[12.5px] text-white/45 mt-2">Up to 3. The first is your sector. Each update is retold for these, and Ask points out what matters for a business like yours.</p>
            </section>
          )}
          <section>
            <p className={label}>Your own watchlist words</p>
            <WordInput slug={slug} value={f.words} onChange={(v) => setF({ ...f, words: v })} />
          </section>
          {all.length > 0 && (
            <section>
              <p className={label}>Your watchlist</p>
              <TopicPicker topics={all} value={f.interests} onChange={(v) => setF({ ...f, interests: v })} />
              {suggested.length > 0 && (
                <div className="mt-3">
                  <p className="text-[12.5px] text-white/45 mb-1.5">From what you've been reading</p>
                  <div className="flex flex-wrap gap-2">
                    {suggested.map((t) => <button key={t} type="button" onClick={() => setF({ ...f, interests: [...f.interests, t] })} className="h-8 px-3 rounded-full border border-dashed border-white/25 text-[13px] text-white/75 hover:bg-white/10" data-testid="profile-suggest">+ {t}</button>)}
                  </div>
                </div>
              )}
              <p className="text-[12.5px] text-white/45 mt-2">These lead every visit, the dates to act on, and your short audio briefing.</p>
            </section>
          )}
          {own ? (<>
            <section className="space-y-2">
              <p className={label}>Your details</p>
              <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Your name" maxLength={120} className={field} data-testid="profile-name" />
              <input value={f.designation} onChange={(e) => setF({ ...f, designation: e.target.value })} placeholder="Designation, e.g. CFO" maxLength={80} className={field} data-testid="profile-designation" />
              <input value={f.organisation} onChange={(e) => setF({ ...f, organisation: e.target.value })} placeholder="Company" maxLength={160} className={field} data-testid="profile-organisation" />
              <label className="flex items-center gap-2.5 pt-1 text-[13.5px] text-white/80 cursor-pointer"><input type="checkbox" checked={f.show_company} onChange={(e) => setF({ ...f, show_company: e.target.checked })} className="lib-check" />Show my company with my comments</label>
              <p className="text-[12px] text-white/40">Other readers see your first name and initial. Your company stays private unless you tick this.</p>
            </section>
            <section>
              <p className={label}>Issue emails</p>
              <label className="flex items-center gap-2.5 text-[14px] text-white/85 cursor-pointer"><input type="checkbox" checked={f.newsletter} onChange={(e) => setF({ ...f, newsletter: e.target.checked })} className="lib-check" data-testid="profile-news" />Send me each new issue as it's published</label>
            </section>
          </>) : (
            <section className="rounded-2xl lib-glass p-4">
              <p className="text-[14px]">Make this profile yours on every device</p>
              <p className="text-[13px] text-white/60 mt-1">Add your name and email to keep your details, a desk and your questions, wherever you read.</p>
              <JoinInline reason="desk" before={onJoin} className="mt-3" testid="profile-join" />
            </section>
          )}
          <section className="space-y-2.5 pt-1">
            <p className={label}>Account</p>
            {own && <AddPassword slug={slug} change={!!profile?.has_password} onDone={() => onSaved({ ...profile, has_password: true })} />}
            {own && <DeviceLink slug={slug} />}
            {onTour && <button onClick={onTour} className="w-full h-10 mb-2 rounded-full border border-white/15 text-[13.5px] text-white/85 hover:bg-white/10" data-testid="profile-tour">Take the tour again</button>}
            <button onClick={onSignOut} className="w-full h-10 rounded-full border border-white/15 text-[13.5px] text-white/85 hover:bg-white/10" data-testid="profile-signout">Sign out on this device</button>
            {own && <ForgetMe slug={slug} />}
          </section>
        </div>
        <div className="p-5 border-t border-white/[0.07] flex items-center gap-3">
          <span className="flex-1 text-[12px] text-white/45">{dirty ? "You have unsaved changes." : "Change these whenever you like."}</span>
          <button onClick={save} disabled={busy || !dirty || (own && !f.name.trim())} className="h-10 px-5 rounded-full bg-white text-[color:var(--ink)] text-[14px] font-medium disabled:opacity-50 flex items-center gap-2" data-testid="profile-save">{busy && <Loader2 className="w-4 h-4 animate-spin" />}Save changes</button>
        </div>
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------------ comments
   Conversation on a page: readers ask SDU privately or share with everyone (after review);
   the SDU team talks among itself, for managers and above, or to every reader. */
const AUD = {
  firm: { reader: "Ask SDU privately", staff: "SDU team", icon: LockIcon, hint: { reader: "Only you and the SDU team see this, and they can reply here.", staff: "Everyone at SDU can see this." } },
  managers: { staff: "Managers and above", icon: ShieldCheck, hint: { staff: "Only managers and senior leadership at SDU can see this." } },
  public: { reader: "Share with all readers", staff: "All readers", icon: Globe2, hint: { reader: "Everyone reading the Communique sees it once SDU has looked it over.", staff: "Every reader sees this." } },
  mine: { reader: "Just for me", staff: "Just for me", icon: StickyNote, hint: { reader: "A private note on your desk. Nobody else sees it.", staff: "Your own note. Nobody else at SDU sees it." } },
};
/* What a comment is, told apart at a glance by name, icon and colour. The server only ever
   sends the ones this person may see. */
const KIND = {
  mine: { label: "Your own note", icon: StickyNote, tint: "#ffdd57" },
  team: { label: "SDU team only", icon: Users, tint: "#8fb7ff" },
  managers: { label: "Managers and above", icon: ShieldCheck, tint: "#8fb7ff" },
  private: { label: "Private question to SDU", mine: "Between you and SDU", icon: LockIcon, tint: "#d0b0ff" },
  public: { label: "All readers", icon: Globe2, tint: "#7fd6a8" },
};
const kindOf = (c) => KIND[c.internal ? "team" : c.audience === "firm" ? (c.author_kind === "staff" ? "team" : "private") : c.audience] || KIND.public;
function KindTag({ c, className = "" }) {
  const k = kindOf(c);
  return <span className={`lib-cond text-[11px] flex items-center gap-1 ${className}`} style={{ color: k.tint }} data-testid="comment-kind"><k.icon className="w-3 h-3 shrink-0" />{c.status === "pending" ? "Waiting for SDU's review" : (c.mine && k.mine) || k.label}</span>;
}

/* The conversation on an issue, or on one Spots video: a video has its own, whichever issue it goes with. */
function useComments(slug, item, signedIn, reel = "") {
  const [state, setState] = useState({ viewer: null, comments: [], loaded: false });
  const load = useCallback(() => {
    if (!item && !reel) return;
    publicApi.get(`/public/libraries/${slug}/comments`, { params: reel ? { reel } : { flipbook_id: item.flipbook_id }, headers: staffHeaders() })
      .then((r) => setState({ ...r.data, loaded: true })).catch(() => {});
  }, [slug, item?.flipbook_id, reel, signedIn]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  const reload = useCallback(() => { load(); window.dispatchEvent(new Event("comments-changed")); }, [load]); // the bell follows
  return { ...state, reload, setState };
}

function CommentCard({ c, replies = [], viewer, lib, onReply, onChange, slug, reply, replying = false, focused = false, onShow = null }) {
  const [busy, setBusy] = useState(false);
  const at = useRef(null);
  useEffect(() => { if (focused) showIn(at.current, { center: true, smooth: !reduceMotion() }); }, [focused]);
  const staff = c.author_kind === "staff";
  const endorse = async () => {
    try { await publicApi.post(`/public/libraries/${slug}/comments/${c.id}/endorse`, {}, { headers: staffHeaders() }); onChange(); } catch (e) { toast.error(errMsg(e)); }
  };
  const desk = useDesk();
  const helpful = async () => {
    if (!viewer?.can_post) return desk.need("comment");
    try { await publicApi.post(`/public/libraries/${slug}/comments/${c.id}/helpful`, {}, { headers: staffHeaders() }); onChange(); } catch (e) { if (e?.response?.status === 401) desk.need("comment"); else toast.error(errMsg(e)); }
  };
  const del = async () => {
    try { await publicApi.delete(`/public/libraries/${slug}/comments/${c.id}`, { headers: staffHeaders() }); onChange(); } catch (e) { toast.error(errMsg(e)); }
  };
  const moderate = async (action) => {
    setBusy(true);
    try { await api.post(`/libraries/${lib.id}/comments/${c.id}/moderate`, { action }); toast.success(action === "approve" ? "Approved. Every reader can see it now." : "Declined."); onChange(); } catch (e) { toast.error(errMsg(e)); setBusy(false); }
  };
  return (
    <div ref={at} className={reply ? `mt-3 ${c.internal ? "rounded-xl bg-[#8fb7ff]/[0.09] p-2.5 -ml-1" : "pl-4 border-l border-white/10"}` : `rounded-2xl border border-l-[3px] p-3.5 transition-colors ${focused ? "bg-white/[0.12] border-white/40" : "bg-white/[0.05] border-white/[0.08]"}`}
      style={reply ? undefined : { borderLeftColor: kindOf(c).tint }} data-testid={reply ? "comment-reply" : "comment"} data-focused={focused || undefined}>
      {(!reply || c.internal) && <KindTag c={c} className="mb-2" />}
      {c.about && !reply && <p className="mb-2 text-[12.5px] text-[color:var(--mist)] leading-snug line-clamp-2" data-testid="comment-about">On: {c.about}</p>}
      {c.quote && !reply && (onShow
        ? <button type="button" onClick={() => onShow(c)} title="Show it on the page" className="mb-2 block w-full text-left text-[13px] text-white/65 hover:text-white leading-snug italic border-l-2 border-[#ffdd57]/70 pl-2.5" data-testid="comment-quote"><span className="line-clamp-3">"{c.quote}"</span></button>
        : <p className="mb-2 text-[13px] text-white/65 leading-snug italic border-l-2 border-[#ffdd57]/70 pl-2.5 line-clamp-3">"{c.quote}"</p>)}
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`w-6 h-6 rounded-full grid place-items-center text-[11px] font-medium shrink-0 ${staff ? "bg-[#9db8d4] text-[color:var(--ink)]" : "bg-white/15 text-white"}`}>{(c.author_name || "?").slice(0, 1).toUpperCase()}</span>
        <span className="text-[13.5px] text-white">{c.mine ? "You" : c.author_name}</span>
        {staff && <span className="lib-cond text-[11px] px-1.5 h-[18px] inline-flex items-center gap-1 rounded bg-[rgba(157,184,212,0.2)] text-[#cfe0f0]" data-testid="sdu-badge"><ShieldCheck className="w-3 h-3" />SDU{c.author_title ? `, ${c.author_title}` : ""}</span>}
        {(c.author_badges || []).map((b) => <span key={b} className="lib-cond text-[11px] px-1.5 h-[18px] inline-flex items-center gap-1 rounded bg-[rgba(255,221,87,0.14)] text-[#ffe48a]" data-testid="staff-badge"><Award className="w-3 h-3" />{b}</span>)}
        <span className="lib-cond text-[11.5px] text-white/40">{fmtDate((c.created_at || "").slice(0, 10))}</span>
      </div>
      {!staff && !c.mine && [c.author_role, c.author_sector, c.author_company].some(Boolean) && <p className="mt-0.5 pl-8 text-[12px] text-white/50" data-testid="comment-identity">{[c.author_role, c.author_sector, c.author_company].filter(Boolean).join(" · ")}</p>}
      <p className="mt-1.5 text-[14.5px] text-white/85 leading-relaxed whitespace-pre-line"><Tagged text={c.body} names={c.mentions} /></p>
      {c.endorsed_by?.length > 0 && <p className="mt-1.5 text-[12px] text-[#cfe0f0]/80 flex items-center gap-1"><Repeat2 className="w-3.5 h-3.5" />Endorsed by {c.endorsed_by.join(", ")}</p>}
      <div className="mt-2 flex items-center gap-3 text-[12.5px] text-white/50">
        {c.status === "live" && (!c.mine || c.helpful > 0) && <button onClick={helpful} disabled={c.mine} className={`flex items-center gap-1 ${c.mine ? "" : "hover:text-white"} ${c.helped ? "text-[#9db8d4]" : ""}`} aria-pressed={!!c.helped} data-testid="comment-helpful"><ThumbsUp className="w-3.5 h-3.5" />Helpful{c.helpful > 0 && <span className="tabular-nums">{c.helpful}</span>}</button>}
        {!reply && c.status === "live" && c.audience !== "mine" && viewer?.can_post && <button onClick={() => onReply(replying ? null : c)} aria-expanded={replying} className="flex items-center gap-1 hover:text-white" data-testid="comment-reply-btn"><Reply className="w-3.5 h-3.5" />Reply</button>}
        {viewer?.kind === "staff" && c.status === "live" && c.audience !== "mine" && <button onClick={endorse} title="Shows Endorsed by, with your name, to everyone who can see this comment. Click again to take it back." className={`flex items-center gap-1 hover:text-white ${c.endorsed ? "text-[#9db8d4]" : ""}`} data-testid="comment-endorse"><Repeat2 className="w-3.5 h-3.5" />{c.endorsed ? "Endorsed" : "Endorse"}</button>}
        {c.can_delete && <button onClick={del} className="flex items-center gap-1 hover:text-white ml-auto"><Trash2 className="w-3.5 h-3.5" />Delete</button>}
      </div>
      {c.status === "pending" && viewer?.moderator && !c.mine && (
        <div className="mt-2.5 flex gap-2">
          <button disabled={busy} onClick={() => moderate("approve")} className="h-8 px-3.5 rounded-full bg-white text-[color:var(--ink)] text-[13px] font-medium" data-testid="comment-approve">Approve for all readers</button>
          <button disabled={busy} onClick={() => moderate("reject")} className="h-8 px-3.5 rounded-full border border-white/15 text-[13px] text-white/80 hover:bg-white/10">Decline</button>
        </div>
      )}
      {replies.map((r) => <CommentCard key={r.id} c={r} viewer={viewer} lib={lib} slug={slug} onChange={onChange} reply />)}
      {replying && <ReplyBox slug={slug} root={c} viewer={viewer} onCancel={() => onReply(null)} onDone={() => { onReply(null); onChange(); }} onError={(e) => { if (![401, 403].includes(e?.response?.status)) return false; desk.need("comment"); return true; }} />}
    </div>
  );
}

/* How a reader appears to others: name, designation and sector; the company only if they say so. */
function ShownAs({ slug, lib, publicView }) {
  const [me, setMe] = useState(null);
  const [edit, setEdit] = useState(false);
  const [f, setF] = useState(null);
  useEffect(() => { publicApi.get(`/public/libraries/${slug}/me`).then((r) => setMe(r.data)).catch(() => {}); }, [slug]);
  if (!me) return null;
  const parts = (me.name || "").split(/\s+/).filter(Boolean);
  const short = parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0] || "A reader";
  const sector = me.industry && me.industry !== "Other" ? me.industry : "";
  const line = [publicView ? short : me.name, me.designation, sector, me.show_company ? me.organisation : ""].filter(Boolean).join(" · ");
  const save = async () => {
    try { const { data } = await publicApi.put(`/public/libraries/${slug}/me`, f); setMe(data); setEdit(false); } catch (e) { toast.error(errMsg(e)); }
  };
  const field = "w-full h-9 rounded-lg bg-black/25 border border-white/15 px-3 text-[13.5px] placeholder:text-white/35 focus:outline-none focus:border-[color:var(--mist)]";
  if (!edit) return (
    <p className="text-[12px] text-white/55 flex items-center gap-2" data-testid="shown-as">
      <span className="min-w-0 truncate">{publicView ? "Readers see you as" : "SDU sees you as"} <span className="text-white/80">{line}</span></span>
      <button type="button" onClick={() => { setF({ designation: me.designation || "", industry: me.industry || "", organisation: me.organisation || "", show_company: !!me.show_company }); setEdit(true); }} className="shrink-0 text-[color:var(--mist)] hover:text-white" data-testid="shown-as-edit">{me.designation ? "Edit" : "Add your role"}</button>
    </p>
  );
  return (
    <div className="rounded-xl bg-black/20 border border-white/10 p-3 space-y-2" data-testid="shown-as-form">
      <div className="grid grid-cols-2 gap-2">
        <input value={f.designation} onChange={(e) => setF({ ...f, designation: e.target.value })} placeholder="Designation, e.g. CFO" maxLength={80} className={field} />
        <select value={f.industry} onChange={(e) => setF({ ...f, industry: e.target.value })} className={`${field} pr-2`} aria-label="Sector">
          <option value="">Sector</option>
          {(lib.industries || []).map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
      </div>
      <input value={f.organisation} onChange={(e) => setF({ ...f, organisation: e.target.value })} placeholder="Company" maxLength={160} className={field} />
      <label className="flex items-center gap-2 text-[12.5px] text-white/70 cursor-pointer"><input type="checkbox" checked={f.show_company} onChange={(e) => setF({ ...f, show_company: e.target.checked })} className="lib-check" />Show my company with my comments</label>
      <p className="text-[11.5px] text-white/40">Your company stays private unless you tick this. Other readers see your first name and initial.</p>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setEdit(false)} className="h-8 px-3 rounded-full text-[12.5px] text-white/70 hover:bg-white/10">Cancel</button>
        <button type="button" onClick={save} className="h-8 px-3.5 rounded-full bg-white text-[color:var(--ink)] text-[12.5px] font-medium">Save</button>
      </div>
    </div>
  );
}

/* The update a paragraph belongs to, by its title in the contents. Titles often run into the
   paragraph or break across lines on the page, so the first words decide. */
const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const updateNamed = (heads, page, words) => { const w = plain(words); return heads.find((h) => { const n = plain(h.title); const k = Math.min(n.length, w.length, 40); return h.page === page && k > 7 && n.slice(0, k) === w.slice(0, k); })?.title || ""; };
const updateBefore = (heads, page) => heads.filter((h) => h.page != null && h.page < page).pop()?.title || "";

/* What a comment is about, picked the way one comments in Word: a paragraph, some words in it,
   an update from the contents, or the whole page or issue. The cover starts with the contents. */
function WherePicker({ slug, item, pages, onPick, onClose }) {
  const heads = flatHeads(item);
  const [at, setAt] = useState(pages);
  const [list, setList] = useState(pages.length === 1 && pages[0] === 0 && heads.length > 0);
  const [text, setText] = useState(null); // [{ page, text, head, isHead }]
  const [sel, setSel] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    if (list) return undefined;
    let live = true;
    setText(null); setSel(null);
    Promise.all(at.map((p) => loadPage(slug, item.flipbook_id, p).catch(() => ({ paras: [] })))).then((ds) => {
      if (!live) return;
      const rows = [];
      ds.forEach((d, k) => { let head = updateBefore(heads, at[k]); (d.paras || []).filter((x) => !PAGE_FURNITURE.test(x)).forEach((x) => {
        const isHead = x.startsWith("## "); const words = x.replace(/^## /, "").replace(/[\x01\x02]/g, " ").replace(/\s+/g, " ").trim();
        head = updateNamed(heads, at[k], words) || head || (isHead ? words : "");
        if (words) rows.push({ page: at[k], text: words, head, isHead });
      }); });
      setText(rows); if (!rows.length && heads.length) setList(true);
    });
    return () => { live = false; };
  }, [slug, item.flipbook_id, at.join(","), list]); // eslint-disable-line react-hooks/exhaustive-deps
  const words = () => {
    const s = window.getSelection(); const q = (s?.toString() || "").replace(/\s+/g, " ").trim();
    const el = s?.anchorNode?.parentElement?.closest("[data-row]");
    return q.length > 2 && el && box.current?.contains(el) ? { q, row: text[+el.dataset.row] } : null;
  };
  const take = (r, q) => { window.getSelection()?.removeAllRanges(); onPick(r.isHead && !q ? { page: r.page, about: updateNamed(heads, r.page, r.text) || r.text, quote: "" } : { page: r.page, about: r.head, quote: (q || r.text).slice(0, 600) }); };
  const row = "block w-full text-left rounded-lg px-2.5 py-2 hover:bg-white/[0.08] focus-visible:bg-white/[0.08] focus:outline-none cursor-pointer";
  return (
    <div className="rounded-xl border border-white/15 bg-black/20 p-2" data-testid="where-picker">
      <div className="px-2.5 pt-1 pb-1.5 flex items-start gap-2">
        <p className="flex-1 text-[13.5px] text-white leading-snug">Which part is this about?<span className="block text-[12px] text-white/55">{list ? "Choose an update, so your answer fits it exactly." : "Tap a paragraph, or select a few words in it."}</span></p>
        <button type="button" onClick={onClose} className="text-white/45 hover:text-white mt-0.5" aria-label="Close"><X className="w-3.5 h-3.5" /></button>
      </div>
      <div ref={box} onMouseUp={() => setTimeout(() => setSel(words()), 0)} onTouchEnd={() => setTimeout(() => setSel(words()), 250)} className="max-h-[34vh] overflow-y-auto lib-scroll">
        {list ? heads.map((h) => (
          <button type="button" key={h.idx} onClick={() => onPick({ page: h.page ?? pages[0], about: h.title, quote: "" })} className={row} data-testid="where-update">
            <span className="block text-[13.5px] text-white/90 leading-snug">{h.title}</span>
            <span className="block text-[11.5px] text-white/50">{[h.section, h.page != null && `page ${h.page + 1}`].filter(Boolean).join(", ")}</span>
          </button>
        )) : !text ? <p className="px-2.5 py-2 text-[13px] text-white/50 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" />Loading the page...</p>
          : text.map((r, k) => (
            <div key={k} data-row={k} role="button" tabIndex={0} onClick={() => { if (!words()) take(r); }} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); take(r); } }} data-testid="where-para"
              className={`${row} select-text text-[13.5px] leading-relaxed ${r.isHead ? "text-white font-medium" : "text-white/80"}`}>{r.text}</div>
          ))}
      </div>
      {sel && !list && <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => take(sel.row, sel.q)} className="mt-1.5 w-full h-9 rounded-lg bg-white text-[color:var(--ink)] text-[13px] font-medium truncate px-3" data-testid="where-words">Comment on “{sel.q.length > 40 ? `${sel.q.slice(0, 40)}…` : sel.q}”</button>}
      <div className="mt-1 pt-1.5 border-t border-white/10 flex flex-wrap gap-x-4 gap-y-1 px-2.5 pb-1 text-[12.5px] text-[color:var(--mist)]">
        {list ? <>
          <button type="button" onClick={() => onPick({ page: pages[0], about: "The whole issue", quote: "" })} className="hover:text-white" data-testid="where-issue">The whole issue</button>
          {!(pages.length === 1 && pages[0] === 0) && <button type="button" onClick={() => { setAt(pages); setList(false); }} className="hover:text-white">Back to this page</button>}
        </> : <>
          <button type="button" onClick={() => onPick({ page: at[0], about: at.length > 1 ? "These two pages" : "The whole page", quote: "" })} className="hover:text-white" data-testid="where-page">{at.length > 1 ? "These two pages" : "The whole page"}</button>
          {heads.length > 0 && <button type="button" onClick={() => setList(true)} className="hover:text-white" data-testid="where-other">Another update in this issue</button>}
        </>}
      </div>
    </div>
  );
}

const spotOf = (d) => (d?.quote || d?.about ? { about: "", quote: "", ...d } : null);

/* `docked`: beside the page on a wide screen, so comments are read along with it. `focus`: the
   comment a notification points at. `onShow` marks a comment's passage on the page. `onPlace` has
   the writer point at the page first; the form opens with the spot they chose. */
function CommentsPanel({ slug, lib, item, pages, reel = null, about = "", comments, draft, onSent = null, onClose, docked = false, focus = "", onShow = null, onDirty = null, onPlace = null }) {
  const desk = useDesk();
  const { viewer, comments: list, reload, loaded } = comments;
  // where a new comment goes: { page, about, quote }, or null until the writer has said
  const [where, setWhere] = useState(spotOf(draft));
  const [picking, setPicking] = useState(false);
  const asksWhere = !reel && !about;
  const [body, setBody] = useState("");
  const [tags, setTags] = useState([]);
  const [replyTo, setReplyTo] = useState(null);
  // the form folds away while there are comments to read or a reply being written
  const [writing, setWriting] = useState(!!draft || (!focus && !list.some((c) => !c.parent && (reel ? c.reel === reel.id : pages.includes(c.page)))));
  const dirty = !!body.trim() || !!replyTo;
  useEffect(() => { onDirty?.(dirty); }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  // on another page the form starts as it would there, unless something is being written
  useEffect(() => { if (docked && !dirty && !draft) setWriting(!focus && !list.some((c) => !c.parent && pages.includes(c.page))); }, [pages.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  // a private comment can only be shown to its people: say so, once signing in has had its chance
  const [lost, setLost] = useState(false);
  const hasFocus = !!focus && list.some((c) => c.id === focus);
  useEffect(() => { setLost(false); if (!focus || !loaded || hasFocus) return undefined; const t = setTimeout(() => setLost(true), 1500); return () => clearTimeout(t); }, [focus, loaded, hasFocus]);
  const options = viewer?.kind === "staff" ? ["firm", "managers", "public", ...(reel ? [] : ["mine"])] : reel ? ["firm", "public"] : ["firm", "public", "mine"];
  const [aud, setAud] = useState(viewer?.kind === "staff" ? "firm" : "firm");
  const [busy, setBusy] = useState(false);
  const [feature, setFeature] = useState(false);
  useEffect(() => { if (draft) { setWhere(spotOf(draft)); setPicking(false); setReplyTo(null); setWriting(true); } }, [draft]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (docked) return undefined; const k = (e) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose, docked]);
  const here = list.filter((c) => (reel ? c.reel === reel.id : !c.reel && (pages.includes(c.page) || c.id === focus || c.id === replyTo)));
  const roots = here.filter((c) => !c.parent);
  const kids = (id) => list.filter((c) => c.parent === id);
  const mineNotes = reel ? [] : desk.items.filter((d) => d.kind === "note" && d.flipbook_id === item.flipbook_id && pages.includes(d.page));
  const send = async (e) => {
    e.preventDefault();
    if (!viewer?.can_post) return desk.need("comment");
    if (asksWhere && aud !== "mine" && !where) { setPicking(true); return undefined; }
    const page = where?.page ?? pages[0], quote = where?.quote || "", spot = where?.spot ?? null, topic = about || where?.about || "";
    setBusy(true);
    try {
      if (aud === "mine" && viewer.kind === "reader") {
        await desk.add({ kind: "note", flipbook_id: item.flipbook_id, page, quote, spot, note: body, title: headlineAt(item, page)?.title || "" }, "Saved to your desk");
      } else {
        const { data } = await publicApi.post(`/public/libraries/${slug}/comments`, { flipbook_id: item?.flipbook_id || "", page, reel: reel?.id || "", about: topic.slice(0, 300), quote, spot, body, audience: aud, feature_ok: feature, mentions: tagKeys(body, tags) }, { headers: staffHeaders() });
        if (data.status === "pending") toast.success("Thanks. SDU will look it over, then every reader can see it.", { icon: <DrawnTick className="w-5 h-5" delay={200} /> });
        if (!reel && !pages.includes(page) && data.status !== "pending") toast.success(`Added on page ${page + 1}, where that update is`);
        reload();
      }
      setBody(""); setTags([]); setWhere(null); setPicking(false); setFeature(false); setWriting(false); onSent?.();
    } catch (err) {
      if (err?.response?.status === 403 || err?.response?.status === 401) desk.need("comment"); else toast.error(errMsg(err));
    }
    setBusy(false);
  };
  // who can be tagged depends on the conversation and on who will see the comment
  const [people, setPeople] = useState(null);
  useEffect(() => {
    setTags([]); setPeople(null);
    if (viewer?.kind !== "staff" || aud === "mine") return undefined;
    let live = true;
    publicApi.get(`/public/libraries/${slug}/mentions`, { params: { audience: aud }, headers: staffHeaders() }).then((r) => { if (live) setPeople(r.data); }).catch(() => {});
    return () => { live = false; };
  }, [slug, aud, viewer?.kind]);
  const pageLabel = pages.length > 1 ? `Pages ${pages[0] + 1} and ${pages[1] + 1}` : `Page ${pages[0] + 1}`;
  const panel = (
      <aside className={docked ? "lib-solid h-full w-full flex flex-col rounded-3xl overflow-hidden" : `lib-solid lib-sheet relative w-full md:w-[440px] md:h-full flex flex-col rounded-t-3xl md:rounded-tr-none md:rounded-bl-3xl ${writing || replyTo ? "h-[92%]" : "h-[62%]"}`} aria-label="Comments" data-testid={docked ? "comments-rail" : undefined}>
        <div className={`${docked ? "p-5" : "p-6"} pb-3 flex items-start justify-between gap-3`}>
          <div>
            <p className="lib-cond text-[13px] text-[color:var(--mist)] flex items-center gap-2"><MessageSquare className="w-3.5 h-3.5 shrink-0" />{reel ? reel.title : `${issueName(item)}, ${pageLabel.toLowerCase()}`}</p>
            <h2 className={`mt-1 font-light leading-tight ${docked ? "text-[20px]" : "text-[24px]"}`}>{docked ? "Comments" : viewer?.kind === "staff" ? "Team conversation" : "Conversation"}</h2>
            {viewer?.kind === "staff" && <p className="text-[12.5px] text-white/50 mt-1">Signed in as {viewer.name}{viewer.moderator ? ", moderator" : ""}</p>}
          </div>
          <button onClick={onClose} className="w-9 h-9 grid place-items-center rounded-full hover:bg-white/10" aria-label="Close" data-testid="comments-close"><X className="w-4 h-4" /></button>
        </div>
        <div className={`flex-1 min-h-0 overflow-y-auto lib-scroll ${docked ? "px-4" : "px-6"} pb-4 space-y-2.5`}>
          {lost && <p className="rounded-xl bg-white/[0.06] px-3.5 py-3 text-[13px] text-white/75 leading-relaxed" data-testid="comment-lost">This comment can't be shown here. It may have been removed, or it is private and you need to be signed in. {viewer?.kind !== "staff" && <a href={loginFor(`/library/${slug}?${reel ? `view=spots&reel=${reel.id}` : `issue=${item.flipbook_id}&page=${pages[0] + 1}`}&talk=1&c=${focus}&team=1`)} className="underline underline-offset-2 text-[color:var(--mist)]">SDU team sign-in</a>}</p>}
          {roots.length === 0 && mineNotes.length === 0 && <p className="text-[14px] text-white/55 leading-relaxed pt-2">{viewer?.kind === "staff" ? "Start the conversation for your colleagues, or speak to every reader." : `Ask SDU about this ${reel ? "video" : "page"}, or share a thought with other readers.`}</p>}
          {mineNotes.map((d) => (
            <div key={d.id} className="rounded-2xl bg-white/[0.05] border border-white/[0.08] border-l-[3px] p-3.5" style={{ borderLeftColor: KIND.mine.tint }} data-testid="comment-mine">
              {d.quote && <p className="mb-2 text-[13px] text-white/65 italic border-l-2 border-[#ffdd57]/70 pl-2.5 line-clamp-3">"{d.quote}"</p>}
              <KindTag c={{ audience: "mine" }} className="mb-1.5" />
              <p className="text-[14.5px] text-white/85 whitespace-pre-line">{d.note}</p>
            </div>
          ))}
          {roots.map((c) => <CommentCard key={c.id} c={c} replies={kids(c.id)} viewer={viewer} lib={lib} slug={slug} onChange={reload} focused={c.id === focus} onShow={onShow} replying={replyTo === c.id} onReply={(x) => { setReplyTo(x?.id || null); if (x && !body.trim()) setWriting(false); }} />)}
        </div>
        {!writing ? <div className="p-4 pt-3 border-t border-white/[0.07]"><button type="button" onClick={() => (onPlace ? onPlace() : setWriting(true))} className="w-full h-10 rounded-full border border-white/20 text-[14px] text-white/90 hover:bg-white/10 flex items-center justify-center gap-2" data-testid="comment-start"><MessageSquarePlus className="w-4 h-4" />Add a comment</button></div> : (
        <form onSubmit={send} className={`${docked ? "p-4 max-h-[62%] overflow-y-auto lib-scroll" : "p-5"} pt-3 border-t border-white/[0.07] space-y-2.5 shrink-0 ${!docked && picking ? "[&>*:not(:first-child)]:hidden" : ""}`} data-testid="comment-form">
          {picking ? <WherePicker key={pages.join()} slug={slug} item={item} pages={pages} onPick={(w) => { setWhere(w); setPicking(false); }} onClose={() => setPicking(false)} />
            : where ? (
              <div className="flex items-start gap-2 text-[13px] border-l-2 border-[#ffdd57]/70 pl-2.5" data-testid="where-chosen">
                <button type="button" onClick={() => setPicking(true)} className="min-w-0 flex-1 text-left" title="Change what this is about">
                  {where.about && <span className="block text-white/90 line-clamp-1">{where.about}</span>}
                  {where.quote && <span className="block text-white/65 italic line-clamp-2">"{where.quote}"</span>}
                </button>
                <button type="button" onClick={() => { setWhere(null); onSent?.(); }} className="text-white/45 hover:text-white mt-0.5" aria-label="Clear what this is about"><X className="w-3.5 h-3.5" /></button>
              </div>
            ) : asksWhere ? (
              <button type="button" onClick={() => setPicking(true)} className="w-full rounded-xl border border-dashed border-white/25 px-3 py-2 text-left hover:bg-white/[0.06] flex items-center gap-2.5" data-testid="where-open">
                <Highlighter className="w-4 h-4 text-[#ffdd57] shrink-0" /><span className="text-[13.5px] text-white/85 leading-snug">Point to the part you mean<span className="block text-[12px] text-white/50">{window.matchMedia?.("(hover: hover)").matches ? "Select the words on the page, or choose here" : "Press and hold the text on the page, or choose here"}</span></span>
              </button>
            ) : null}
          <TagBox value={body} onChange={setBody} tags={tags} onTags={setTags} people={people} canAdd={!!viewer?.owner} rows={3} placeholder={viewer?.kind === "staff" ? "Add a comment for the team, or for readers" : `Your question or thought on this ${reel ? "video" : "page"}`}
            className="w-full rounded-xl bg-black/25 border border-white/15 px-3 py-2.5 text-[14.5px] placeholder:text-white/35 focus:outline-none focus:border-[color:var(--mist)] resize-none" testid="comment-body" />
          {viewer && (
            <div>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Who can see this">
                {options.map((k) => { const A = AUD[k]; return (
                  <button type="button" key={k} role="radio" aria-checked={aud === k} onClick={() => setAud(k)} className={`h-8 px-3 rounded-full text-[12.5px] flex items-center gap-1.5 transition-colors ${aud === k ? "bg-white text-[color:var(--ink)]" : "border border-white/15 text-white/75 hover:bg-white/10"}`} data-testid={`aud-${k}`}><A.icon className="w-3.5 h-3.5" />{A[viewer.kind] || A.reader}</button>
                ); })}
              </div>
              <p className="mt-1.5 text-[12px] text-white/45">{AUD[aud].hint?.[viewer.kind] || ""}{aud === "public" && viewer.kind === "staff" && !viewer.moderator ? " A moderator approves it first." : ""}</p>
            </div>
          )}
          {viewer?.kind === "reader" && viewer.can_post && aud !== "mine" && <ShownAs slug={slug} lib={lib} publicView={aud === "public"} />}
          {viewer?.kind === "reader" && viewer.can_post && aud !== "mine" && (
            <label className="flex items-start gap-2 text-[12px] text-white/55 cursor-pointer"><input type="checkbox" checked={feature} onChange={(e) => setFeature(e.target.checked)} className="lib-check" data-testid="comment-feature" />SDU may feature this question in a future issue, with my name and company.</label>
          )}
          <button disabled={busy || !body.trim()} className="w-full h-11 rounded-full bg-white text-[color:var(--ink)] text-[14.5px] font-medium disabled:opacity-50 flex items-center justify-center gap-2" data-testid="comment-send">{busy && <Loader2 className="w-4 h-4 animate-spin" />}{aud === "mine" ? (viewer?.kind === "staff" ? "Save my note" : "Save to my desk") : aud === "public" && viewer?.kind !== "staff" ? "Send for review" : "Post"}</button>
          {viewer?.kind === "reader" && viewer.can_post && list.some((c) => c.mine) && <ReaderNotify slug={slug} />}
        </form>)}
      </aside>
  );
  if (docked) return panel;
  return (
    <div className="absolute inset-0 z-50 flex items-end md:items-stretch justify-end lib-spot-in" role="dialog" aria-modal="true" aria-label="Comments" data-testid="comments-panel">
      <button className="absolute inset-0 w-full h-full bg-[#081320]/35 md:bg-[#081320]/60 cursor-default" onClick={onClose} aria-label="Close" tabIndex={-1} />
      {panel}
    </div>
  );
}

/* Below the page on phones and narrow windows: the latest comment on it in words, not just a
   count. Pages without comments don't show it. */
function CommentStrip({ list, pages, onOpen }) {
  const here = list.filter((c) => !c.parent && !c.reel && pages.includes(c.page));
  const c = here[here.length - 1];
  if (!c) return null;
  const k = kindOf(c);
  return (
    <button type="button" onClick={() => onOpen(c.id)} className="shrink-0 mx-3 mb-1.5 h-11 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border-l-[3px] px-3 flex items-center gap-2.5 text-left min-w-0 sm:self-center sm:w-[min(560px,calc(100%-24px))]" style={{ borderLeftColor: k.tint }} data-testid="comment-strip">
      <k.icon className="w-3.5 h-3.5 shrink-0" style={{ color: k.tint }} />
      <span className="min-w-0 flex-1 text-[13px] text-white/90 truncate"><span className="text-white/60">{c.mine ? "You" : c.author_name}: </span>{c.body}</span>
      {here.length > 1 && <span className="shrink-0 text-[12px] text-white/60">+{here.length - 1} more</span>}
      <ChevronRight className="w-4 h-4 shrink-0 text-white/50" />
    </button>
  );
}

/* ------------------------------------------------------------------ subscribe */
const SUB_KEY = (slug) => `flipcraft_sub_${slug}`;
function readSubscribed(slug) { try { return localStorage.getItem(SUB_KEY(slug)) === "1"; } catch { return false; } }

function SubscribeDialog({ slug, lib, topics, issue, credentials = false, onClose, onDone }) {
  const brand = shortName(lib.brand?.name) || lib.brand?.name || "us";
  const [f, setF] = useState({ name: "", email: "", organisation: "", phone: "", message: "", website: "" });
  const [industry, setIndustry] = useState("");
  const [interests, setInterests] = useState([]);
  const [creds, setCreds] = useState(credentials);
  const [state, setState] = useState("form");
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    setState("sending");
    try {
      const { data } = await publicApi.post(`/public/libraries/${slug}/subscribe`, { ...f, industry, interests, issue: issue?.flipbook_id || "", wants_credentials: !!(lib.offer_credentials && creds) });
      try { localStorage.setItem(SUB_KEY(slug), "1"); } catch { /* private mode */ }
      setState("done");
      onDone(data?.token ? { token: data.token, name: data.name } : null);
    } catch (err) { toast.error(errMsg(err)); setState("form"); }
  };
  useEffect(() => { const k = (e) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const field = "w-full h-11 rounded-xl bg-black/25 border border-white/12 px-3.5 text-[15px] placeholder:text-white/35 focus:outline-none focus:border-[color:var(--mist)] transition-colors";
  return (
    <div className="absolute inset-0 z-50 grid place-items-center p-3 sm:p-6 lib-spot-in" role="dialog" aria-modal="true" aria-label={`Subscribe to ${lib.title}`} data-testid="subscribe-dialog">
      <button className="absolute inset-0 w-full h-full bg-[#0a1626]/70 backdrop-blur-sm cursor-default" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <div className="lib-glass lib-spot relative w-[min(560px,100%)] max-h-full overflow-y-auto lib-scroll rounded-3xl p-6 sm:p-8 bg-[#0f1f33]/80">
        <button onClick={onClose} className="absolute right-4 top-4 w-9 h-9 grid place-items-center rounded-full hover:bg-white/10" aria-label="Close"><X className="w-4 h-4" /></button>
        {state === "done" ? (
          <div className="py-6 text-center lib-swap">
            <div className="mx-auto w-12 h-12 rounded-full bg-white text-[color:var(--ink)] grid place-items-center"><DrawnTick className="w-7 h-7" delay={160} /></div>
            <h2 className="mt-5 text-[26px] font-light">Thank you{f.name ? `, ${f.name.split(" ")[0]}` : ""}.</h2>
            <p className="mt-2 text-[15px] text-white/65 leading-relaxed">Each new issue of the {lib.title} will reach your inbox as soon as it's out.{creds && lib.offer_credentials ? ` We'll also send you ${brand}'s credentials.` : ""}</p>
            <button onClick={onClose} className="mt-7 h-11 px-6 rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium">Back to the library</button>
          </div>
        ) : (
          <form onSubmit={submit} onInvalidCapture={nudgeInvalid} className="space-y-4">
            <div className="flex items-center gap-3"><Barcode count={7} active={3} height={18} /><span className="lib-cond text-[13px] text-[color:var(--mist)]">{lib.pitch_title || lib.title}</span></div>
            <div>
              <h2 className="text-[28px] font-light leading-tight tracking-[-0.01em]">Join {brand}'s network</h2>
              <p className="mt-2 text-[14.5px] text-white/65 leading-relaxed">Receive each issue when it's published, along with {brand}'s updates and invitations. Tell us what matters to you, and we'll keep it relevant.</p>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <input required value={f.name} onChange={set("name")} placeholder="Your name" autoComplete="name" className={field} data-testid="sub-name" />
              <input required type="email" value={f.email} onChange={set("email")} placeholder="Work email" autoComplete="email" className={field} data-testid="sub-email" />
              <input value={f.organisation} onChange={set("organisation")} placeholder="Organisation" autoComplete="organization" className={field} />
              <input value={f.phone} onChange={set("phone")} placeholder="Phone (optional)" autoComplete="tel" className={field} />
            </div>
            <IndustrySelect lib={lib} value={industry} onChange={setIndustry} className={field} />
            <input value={f.website} onChange={set("website")} tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
            {topics.length > 0 && (
              <div>
                <p className="text-[13px] text-white/55 mb-2">Areas of interest: we'll put these first when you visit</p>
                <TopicPicker topics={topics} value={interests} onChange={setInterests} />
              </div>
            )}
            {lib.offer_credentials && (
              <label className="flex items-center gap-3 rounded-xl border border-white/12 bg-black/20 px-3.5 py-3 cursor-pointer hover:bg-black/30" data-testid="sub-credentials">
                <input type="checkbox" checked={creds} onChange={(e) => setCreds(e.target.checked)} className="lib-check" />
                <span className="text-[14px] text-white/85">Also send me {brand}'s credentials<span className="block text-[12px] text-white/50">Our services, team and sectors, shared with you directly.</span></span>
              </label>
            )}
            <textarea value={f.message} onChange={set("message")} rows={2} placeholder="Anything you'd like to discuss? (optional)" className={`${field} h-auto py-2.5 resize-none`} />
            <button disabled={state === "sending"} className="w-full h-12 rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium hover:bg-[color:var(--paper)] disabled:opacity-60 flex items-center justify-center gap-2" data-testid="sub-submit">
              {state === "sending" && <Loader2 className="w-4 h-4 animate-spin" />}Subscribe
            </button>
            <p className="text-[12px] text-white/45 leading-relaxed">You'll hear from {brand} only about this publication and related updates, and you can unsubscribe at any time. <a href="/privacy" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-white/70">Privacy note</a></p>
          </form>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ share
   Links go through the server's share page so LinkedIn and WhatsApp show the
   issue's cover and title in the post, then land on the library. */
/* Short share links (/s/Ab3xK9): asked for once per thing shared and kept for the visit, so a
   share button can use one at once. The long link stays the fallback. */
const shortCache = new Map();
const VIA_LETTER = { whatsapp: "w", linkedin: "l", email: "e", copy: "c", share: "s" };
function getShort(slug, target) {
  const key = JSON.stringify([slug, target]);
  if (!shortCache.has(key)) {
    const p = publicApi.post(`/public/libraries/${slug}/short`, target).then((r) => { shortCache.set(key, r.data.url); return r.data.url; }).catch(() => { shortCache.delete(key); return null; });
    shortCache.set(key, p);
  }
  const v = shortCache.get(key);
  return typeof v === "string" ? Promise.resolve(v) : v;
}
const shortNow = (slug, target) => { const v = shortCache.get(JSON.stringify([slug, target])); return typeof v === "string" ? v : null; };
function useShort(slug, target) {
  const key = JSON.stringify(target);
  const [url, setUrl] = useState(() => (target ? shortNow(slug, target) : null));
  useEffect(() => {
    if (!target) { setUrl(null); return undefined; }
    let live = true;
    setUrl(shortNow(slug, target));
    getShort(slug, target).then((u) => { if (live) setUrl(u); });
    return () => { live = false; };
  }, [slug, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return url;
}

function ShareSheet({ slug, lib, item, page = 0, head = null, onClose }) {
  const brand = shortName(lib.brand?.name) || lib.brand?.name || "";
  // updates on the page being read, so "this update" can be offered from the reader too
  const onPage = useMemo(() => (item && !head ? flatHeads(item).filter((h) => h.page != null && (h.page === page || h.page === page + 1)) : []), [item, head, page]);
  const [pick, setPick] = useState(head || null);
  const name = item ? issueName(item) : "";
  const topics = item ? topicsOf(item).filter((t) => t !== "Special editions").slice(0, 3) : [];
  const issueText = item
    ? `Worth a read: ${brand ? brand + "'s " : ""}${lib.title}, ${name}.${topics.length ? ` Covers ${topics.join(", ")}.` : ""}${lib.pitch_title ? ` ${lib.pitch_title}` : ""}`
    : `${brand ? brand + "'s " : ""}${lib.title}: every issue in one place, searchable.${lib.pitch_title ? ` ${lib.pitch_title}` : ""}`;
  const headText = (h) => `${h.title}. A short read from ${brand ? brand + "'s " : ""}${lib.title} (${name})${lib.invite_only ? "." : ", with the full issue a tap away."}`;
  const [text, setText] = useState(() => (head ? headText(head) : issueText));
  const choose = (h) => { setPick(h); setText(h ? headText(h) : issueText); };
  const [copied, setCopied] = useState(false);
  useEffect(() => { const k = (e) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const short = useShort(slug, { issue: item?.flipbook_id || "", h: item && pick ? pick.idx : -1, page: item && !pick && page > 0 ? page + 1 : 0, reel: "" });
  const link = (via) => {
    if (short) return `${short}/${VIA_LETTER[via] || "s"}`;
    const q = new URLSearchParams();
    if (item) q.set("issue", item.flipbook_id);
    if (pick) q.set("h", String(pick.idx));
    else if (item && page > 0) q.set("page", String(page + 1));
    q.set("via", via);
    return `${API}/share/${slug}?${q.toString()}`;
  };
  const full = (via) => `${text}\n${link(via)}`;
  // Draw the preview card now, so it is ready by the time WhatsApp or LinkedIn asks for it.
  useEffect(() => {
    const q = new URLSearchParams();
    if (item) q.set("issue", item.flipbook_id);
    if (item && pick) q.set("h", String(pick.idx));
    const im = new Image();
    im.src = `${API}/og/${slug}.jpg${q.toString() ? `?${q}` : ""}`;
  }, [slug, item, pick]);
  const open = (href) => window.open(href, "_blank", "noopener,noreferrer");
  const copy = async () => { await copyText(link("copy")); setCopied(true); setTimeout(() => setCopied(false), 1800); };
  const native = typeof navigator !== "undefined" && navigator.share;
  const opt = "h-14 rounded-2xl flex items-center gap-3 px-4 text-left text-[15px] transition-colors";
  return (
    <div className="absolute inset-0 z-50 grid place-items-end sm:place-items-center p-3 sm:p-6 lib-spot-in" role="dialog" aria-modal="true" aria-label="Share" data-testid="share-sheet">
      <button className="absolute inset-0 w-full h-full bg-[#0a1626]/70 backdrop-blur-sm cursor-default" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <div className="lib-glass lib-spot relative w-[min(540px,100%)] max-h-full overflow-y-auto lib-scroll rounded-3xl p-6 bg-[#0f1f33]/90">
        <button onClick={onClose} className="absolute right-4 top-4 w-9 h-9 grid place-items-center rounded-full hover:bg-white/10" aria-label="Close"><X className="w-4 h-4" /></button>
        <div className="flex items-center gap-4 pr-10">
          {item && <img src={fileUrl(item.thumb)} alt="" className="w-12 rounded-[2px] shadow-lg" />}
          <div className="min-w-0">
            <h2 className="text-[22px] font-light leading-tight">{pick ? "Share this update" : `Share ${item ? "this issue" : "the library"}`}</h2>
            <p className="text-[13.5px] text-white/55 mt-0.5 line-clamp-2">{pick ? pick.title : item ? name : lib.title}</p>
          </div>
        </div>
        {item && (onPage.length > 0 || head) && (
          <div className="mt-5 flex flex-wrap gap-1.5" role="tablist" data-testid="share-scope">
            {(head ? [head] : onPage).slice(0, 3).map((h) => (
              <button key={h.idx} role="tab" aria-selected={pick?.idx === h.idx} onClick={() => choose(h)} className={`max-w-full h-8 px-3 rounded-full text-[13px] truncate transition-colors ${pick?.idx === h.idx ? "bg-white text-[color:var(--ink)]" : "bg-white/[0.08] text-white/80 hover:bg-white/15"}`}>This update: {h.title}</button>
            ))}
            <button role="tab" aria-selected={!pick} onClick={() => choose(null)} className={`h-8 px-3 rounded-full text-[13px] transition-colors ${!pick ? "bg-white text-[color:var(--ink)]" : "bg-white/[0.08] text-white/80 hover:bg-white/15"}`}>Whole issue</button>
          </div>
        )}
        <p className="mt-5 text-[13px] text-white/55">Your post</p>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} className="mt-1.5 w-full rounded-xl bg-black/25 border border-white/12 p-3 text-[14.5px] leading-relaxed focus:outline-none focus:border-[color:var(--mist)] resize-none" data-testid="share-text" />
        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <button onClick={() => open(`https://www.linkedin.com/feed/?shareActive=true&text=${encodeURIComponent(full("linkedin"))}`)} className={`${opt} bg-[#0a66c2] hover:bg-[#0b5cad] col-span-2 sm:col-span-1`} data-testid="share-linkedin">
            <span className="w-8 h-8 rounded-md bg-white text-[#0a66c2] grid place-items-center font-bold text-[15px]">in</span>Post on LinkedIn</button>
          <button onClick={() => open(`https://wa.me/?text=${encodeURIComponent(full("whatsapp"))}`)} className={`${opt} bg-[#1fa855] hover:bg-[#1b9a4d] col-span-2 sm:col-span-1`} data-testid="share-whatsapp">
            <svg viewBox="0 0 24 24" className="w-7 h-7 fill-white" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2a8.2 8.2 0 0 1-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.2.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.9 11.9 0 0 0 4.6 4c1.7.7 2.4.8 3.2.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3z"/></svg>
            Send on WhatsApp</button>
          <button onClick={() => open(`mailto:?subject=${encodeURIComponent(pick ? pick.title : item ? `${lib.title}: ${name}` : lib.title)}&body=${encodeURIComponent(full("email"))}`)} className={`${opt} bg-white/[0.07] hover:bg-white/[0.13]`}><Mail className="w-5 h-5" />Email</button>
          <button onClick={copy} className={`${opt} bg-white/[0.07] hover:bg-white/[0.13]`} data-testid="share-copy">{copied ? <Check className="w-5 h-5" /> : <Link2 className="w-5 h-5" />}{copied ? "Link copied" : "Copy link"}</button>
          {native && <button onClick={() => navigator.share({ title: lib.title, text, url: link("share") }).catch(() => {})} className={`${opt} bg-white/[0.07] hover:bg-white/[0.13] col-span-2 justify-center`}><Share2 className="w-5 h-5" />More options</button>}
        </div>
        <p className="mt-4 text-[12px] text-white/45 leading-relaxed">{lib.invite_only ? (pick ? `This link opens just this update. To read the rest, people ask someone at ${brand || "the firm"}.` : `${item ? "Invited readers go straight to this issue. Others see its cover and headings," : "Invited readers go straight in. Others see the welcome page,"} and can ask for an invitation.`) : pick ? "The post shows this headline and opens the issue at its page, with the full issue one tap away." : `The link shows the cover and title in the post and opens ${item ? "straight to this issue" : "the library"}.`}</p>
      </div>
    </div>
  );
}

function UsefulButton({ slug, item }) {
  const key = `flipcraft_useful_${item.flipbook_id}`;
  const [on, setOn] = useState(() => { try { return localStorage.getItem(key) === "1"; } catch { return false; } });
  const [pop, setPop] = useState(false);
  const toggle = () => {
    const next = !on;
    setOn(next); if (next) { setPop(true); setTimeout(() => setPop(false), 700); }
    try { next ? localStorage.setItem(key, "1") : localStorage.removeItem(key); } catch { /* private mode */ }
    let v = ""; try { v = visitorId(); } catch { /* storage blocked */ }
    if (v) publicApi.post(`/public/libraries/${slug}/useful`, { flipbook_id: item.flipbook_id, visitor: v, on: next }).catch(() => {});
  };
  return (
    <button onClick={toggle} aria-pressed={on} className={`h-8 px-3.5 rounded-full text-[13px] flex items-center gap-2 shrink-0 transition-colors ${on ? "bg-white text-[color:var(--ink)]" : "lib-glass text-white/85 hover:bg-white/10"}`} data-testid="useful">
      <ThumbsUp className={`w-4 h-4 ${pop ? "lib-pop" : ""}`} fill={on ? "currentColor" : "none"} />{on ? "Useful, thanks" : "Useful?"}
    </button>
  );
}

/* ------------------------------------------------------------------ barcode
   The SDU barcode motif, made meaningful: one bar per issue (or per page in the
   reader). The current bar rises and brightens; its neighbours lift a little,
   so the code ripples as you move through the archive. */
function Barcode({ count, active = -1, done, onPick, labels = [], height = 22, className = "" }) {
  return (
    <div className={`flex items-end gap-[3px] ${className}`} style={{ height }} role={onPick ? "tablist" : undefined} aria-label={onPick ? "Issues" : undefined}>
      {Array.from({ length: count }, (_, i) => {
        const d = Math.abs(i - active);
        const on = d === 0;
        const h = on ? 100 : d === 1 ? 72 : d === 2 ? 58 : 46;
        const tone = on ? "bg-white" : done?.has(i) ? "bg-[color:var(--mist)]" : d <= 2 ? "bg-white/55" : "bg-white/30";
        const bar = <span className={`lib-bar block w-[2px] rounded-[1px] ${tone}`} style={{ height: `${h}%`, animationDelay: `${Math.min(i, 40) * 18}ms` }} />;
        return onPick ? (
          <button key={i} type="button" onClick={() => onPick(i)} aria-label={labels[i] || `Item ${i + 1}`} aria-selected={on} role="tab"
            className="h-full px-[1.5px] -mx-[1.5px] flex items-end focus:outline-none focus-visible:ring-1 focus-visible:ring-white/70 rounded-sm">{bar}</button>
        ) : <span key={i} className="h-full flex items-end">{bar}</span>;
      })}
    </div>
  );
}

// The brand stripe as it sits in the corner of SDU's slides: even, quiet bars.
function BrandBars({ className = "" }) {
  return <div className={`lib-brandbars pointer-events-none ${className}`} aria-hidden="true" />;
}

function useIsMobile() { return useMatch("(max-width: 767px)"); }
function useMatch(q) {
  const [m, setM] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener?.("change", f);
    return () => mq.removeEventListener?.("change", f);
  }, [q]);
  return m;
}

function TopicBar({ topics, topic, onTopic, total, className = "" }) {
  if (topics.length < 2) return null;
  const chip = (key, label, n) => {
    const on = topic === key;
    return (
      <button key={key} onClick={() => onTopic(key)} aria-pressed={on} data-testid={`topic-${key}`}
        className={`shrink-0 h-9 px-4 rounded-full text-[14px] transition-all duration-300 ${on ? "bg-white text-[color:var(--ink)] shadow-lg" : "bg-white/[0.07] text-white/80 hover:bg-white/[0.14] hover:text-white"}`}>
        {label}<span className={`lib-cond ml-2 text-[12px] ${on ? "text-[color:var(--steel)]" : "text-white/40"}`}>{n}</span>
      </button>
    );
  };
  return (
    <div className={`flex gap-2 overflow-x-auto lib-noscroll ${className}`} role="toolbar" aria-label="Filter by topic">
      {chip("all", "All", total)}
      {topics.map(([t, n]) => chip(t, t, n))}
    </div>
  );
}

/* ------------------------------------------------------------------ layout: four places
   The library is organised as This month, Issues, Ask and My desk. Phones get a bottom bar,
   tablets and laptops a row of tabs under the header. Ask and My desk open their own panels. */
const readWord = (it, shelf) => (shelf === "articles" ? "Read article" : shelf === "presentations" ? "Open" : it?.special ? "Read edition" : `Read ${monthOf(it)}`);

/* The reader's bell: a new issue, and the firm's replies to their comments. Checked when the
   page opens and every few minutes while it stays open; nothing is sent by email or push. */
const ago = (iso) => { const m = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000)); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const TEAM_STATE = { approve: "to approve", waiting: "waiting for a reply", answered: "answered", done: "done" };
function ReaderBell({ slug, items, onOpen, reader = true }) {
  const [d, setD] = useState({ items: [], unread: 0 });
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    let live = true;
    const none = { items: [], unread: 0 };
    // a colleague signed in to the dashboard also sees, right here, what waits for SDU
    let again = 0;
    // a part that can't be reached keeps what it showed and is asked for again, so that a server
    // still starting up never looks like "nothing new"
    const load = () => Promise.all([
      reader ? publicApi.get(`/public/libraries/${slug}/notices`).then((r) => r.data).catch(() => null) : none,
      getToken() ? publicApi.get("/team/alerts", { headers: staffHeaders() }).then((r) => r.data.items.filter((x) => x.slug === slug).map((x) => ({ ...x, kind: "team", c: x.id }))).catch((e) => (e?.response?.status === 401 ? [] : null)) : [],
    ]).then(([a, team]) => {
      if (!live) return;
      clearTimeout(again);
      if (!a || !team) again = setTimeout(load, 15000);
      setD((was) => {
        const mine = a || was.mine || none, ours = team || was.ours || [];
        return { mine, ours, late: !a || !team, unread: mine.unread + ours.filter((x) => x.new).length,
          items: [...ours, ...mine.items].sort((x, y) => !!x.past - !!y.past || (x.at < y.at ? 1 : -1)) };
      });
    });
    load(); const t = setInterval(load, 5 * 60 * 1000);
    window.addEventListener("comments-changed", load); window.addEventListener("focus", load);
    return () => { live = false; clearInterval(t); clearTimeout(again); window.removeEventListener("comments-changed", load); window.removeEventListener("focus", load); };
  }, [slug, reader]);
  useEffect(() => {
    if (!open) return undefined;
    const off = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [open]);
  const toggle = () => {
    setOpen((o) => !o);
    if (!open && d.unread) { if (reader) publicApi.post(`/public/libraries/${slug}/notices/seen`).catch(() => {}); if (getToken()) publicApi.post("/team/alerts/seen", {}, { headers: staffHeaders() }).catch(() => {}); setTimeout(() => setD((x) => ({ ...x, unread: 0 })), 1200); }
  };
  return (
    <div ref={box} className="relative">
      <button onClick={toggle} aria-expanded={open} aria-label={d.unread ? `Updates, ${d.unread} new` : "Updates"} className={`relative w-9 h-9 rounded-full grid place-items-center hover:bg-white/10 ${open ? "bg-white/10" : ""}`} data-testid="bell-open">
        <Bell className="w-[18px] h-[18px]" />
        {d.unread > 0 && <span className="lib-cond absolute top-0.5 right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-white text-[color:var(--ink)] text-[10px] grid place-items-center" data-testid="bell-count">{d.unread}</span>}
      </button>
      {open && (
        <div className="fixed left-3 right-3 top-[60px] sm:absolute sm:left-auto sm:right-0 sm:top-11 sm:w-[340px] rounded-2xl lib-solid p-2 z-50 lib-spot-in" role="dialog" aria-label="Updates" data-testid="bell-panel">
          <p className="px-2.5 pt-1.5 pb-2 text-[13px] text-[color:var(--mist)]">Updates for you</p>
          {!d.items.length && <p className="px-2.5 pb-3 text-[14px] text-white/65">{d.late ? "Fetching the latest. This can take a minute." : <>There is nothing new at present. New editions and our responses to your comments will appear here.</>}</p>}
          {d.items.map((n, i) => {
            const it = items.find((x) => x.flipbook_id === n.flipbook_id);
            return (
              <button key={i} onClick={() => { setOpen(false); if (n.reel) window.location.assign(`/library/${slug}?view=spots&reel=${n.reel}&talk=1&c=${n.c || ""}`); else if (it) onOpen(it, n.page || 0, n.kind !== "issue" && (n.c || true)); else if (n.kind === "team") window.location.assign(`/libraries/${n.library_id}?tab=conversations&c=${n.c}`); }} data-testid="bell-item" className="w-full text-left rounded-xl px-2.5 py-2 hover:bg-white/[0.07] flex gap-2.5">
                <span className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${n.new ? "bg-[color:var(--mist)]" : "bg-transparent"}`} />
                <span className="min-w-0">
                  <span className="block text-[14px] text-white leading-snug">{n.kind === "issue" ? n.text : n.kind === "team" ? [n.who, n.for_me ? "for you" : n.team ? "team comment" : n.audience === "public" ? "for all readers" : "private question", TEAM_STATE[n.state]].filter(Boolean).join(", ") : n.kind === "mention" ? `${n.who} mentioned you` : `${n.who || "A member of our team"} has responded to your comment`}</span>
                  {n.kind === "issue" && n.detail && <span className="block text-[13px] text-white/65 leading-snug mt-0.5">{n.detail}</span>}
                  {n.kind !== "issue" && <span className="block text-[13px] text-white/65 leading-snug line-clamp-2 mt-0.5">“{n.text}”</span>}
                  <span className="block text-[11.5px] text-white/45 mt-0.5">{ago(n.at)}</span>
                </span>
              </button>
            );
          })}
          {reader && <div className="px-2.5 pb-2"><ReaderNotify slug={slug} /></div>}
        </div>
      )}
    </div>
  );
}

/* Phone: a clean sideways swipe moves between the four places, the way photo apps move between tabs.
   A swipe that starts on something that moves sideways by itself (cards, shelves, the belt, a
   field, a sheet) stays with that thing. */
const TAB_ORDER = ["home", "spots", "issues", "desk"];
function ownsSideways(el, root = document.body) {
  for (let n = el; n && n !== root; n = n.parentElement) {
    if (n.matches?.("input, textarea, select, [contenteditable=true]")) return true;
    if (n.getAttribute?.("role") === "dialog" && !n.matches("[data-testid=ask-chat]")) return true; // My desk handles its own swipes
    const cs = getComputedStyle(n);
    if (cs.touchAction === "none" || cs.touchAction === "pan-y") return true;
    if ((cs.overflowX === "auto" || cs.overflowX === "scroll") && n.scrollWidth > n.clientWidth + 2) return true;
  }
  return false;
}
/* Phone: a clean sideways swipe changes tab, and the page moves with the finger: it follows the
   swipe, slides off, and the next tab slides in from the other side. */
function useTabSwipe(on, current, go, paneRef) {
  const cur = useRef(current); cur.current = current;
  const goRef = useRef(go); goRef.current = go;
  const busy = useRef(false);
  const ease = (el, t) => { el.style.transition = t; };
  const slideTo = useCallback((to, dir, from = 0) => {
    const el = paneRef.current;
    if (!el || reduceMotion() || busy.current) { goRef.current(to, dir); return; }
    busy.current = true;
    const w = el.clientWidth || window.innerWidth;
    const outTo = dir === "left" ? -w : w;
    const leaving = cur.current !== "desk";
    const enter = () => {
      tick(6);
      goRef.current(to, dir);
      if (to === "desk") { ease(el, "none"); el.style.transform = ""; busy.current = false; return; }
      ease(el, "none"); el.style.transform = `translate3d(${dir === "left" ? w : -w}px,0,0)`;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        ease(el, "transform 340ms cubic-bezier(0.16, 1, 0.3, 1)"); el.style.transform = "translate3d(0,0,0)";
        setTimeout(() => { ease(el, ""); el.style.transform = ""; busy.current = false; }, 360);
      }));
    };
    if (!leaving) { enter(); return; }
    ease(el, "none"); el.style.transform = `translate3d(${from}px,0,0)`;
    requestAnimationFrame(() => {
      ease(el, `transform ${Math.round(120 + 120 * (1 - Math.abs(from) / w))}ms cubic-bezier(0.4, 0, 1, 1)`);
      el.style.transform = `translate3d(${outTo}px,0,0)`;
      setTimeout(enter, Math.round(130 + 120 * (1 - Math.abs(from) / w)));
    });
  }, [paneRef]);
  useEffect(() => {
    if (!on) return undefined;
    let st = null;
    const next = (dx) => { const i = TAB_ORDER.indexOf(cur.current) + (dx < 0 ? 1 : -1); return i >= 0 && i < TAB_ORDER.length ? TAB_ORDER[i] : null; };
    const down = (e) => {
      if (e.touches.length !== 1 || busy.current) { st = null; return; }
      const t = e.touches[0];
      st = ownsSideways(e.target) ? null : { x: t.clientX, y: t.clientY, at: Date.now(), side: false, gone: false };
    };
    const move = (e) => {
      if (!st || st.gone) return;
      const t = e.touches[0], dx = t.clientX - st.x, dy = t.clientY - st.y;
      if (!st.side) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { st.gone = true; return; } // a scroll: leave it alone
        if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) st.side = true; else return;
      }
      const el = paneRef.current;
      if (!el || cur.current === "desk") return;
      const lim = next(dx) ? dx : dx * 0.25; // a little give at the ends
      st.dx = lim;
      ease(el, "none"); el.style.transform = `translate3d(${lim}px,0,0)`;
    };
    const up = (e) => {
      const g = st; st = null;
      if (!g || g.gone) return;
      const t = e.changedTouches[0], dx = t.clientX - g.x, dy = t.clientY - g.y, ms = Date.now() - g.at;
      const el = paneRef.current;
      const back = () => { if (!el || !g.side) return; ease(el, "transform 260ms cubic-bezier(0.16, 1, 0.3, 1)"); el.style.transform = "translate3d(0,0,0)"; setTimeout(() => { ease(el, ""); el.style.transform = ""; }, 280); };
      const to = next(dx);
      const w = el?.clientWidth || window.innerWidth;
      const far = Math.abs(dx) > w * 0.28 || (Math.abs(dx) > 60 && ms < 450);
      if (!to || !far || Math.abs(dy) > Math.abs(dx) * 0.5 || window.getSelection?.()?.toString()) { back(); return; }
      slideTo(to, dx < 0 ? "left" : "right", g.dx || 0);
    };
    window.addEventListener("touchstart", down, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", up, { passive: true });
    window.addEventListener("touchcancel", up, { passive: true });
    return () => { window.removeEventListener("touchstart", down); window.removeEventListener("touchmove", move); window.removeEventListener("touchend", up); window.removeEventListener("touchcancel", up); };
  }, [on, slideTo, paneRef]);
  // a tab tapped in the bar slides the same way, so the order of the tabs is always felt
  const tapTo = useCallback((to) => {
    const a = TAB_ORDER.indexOf(cur.current), b = TAB_ORDER.indexOf(to);
    if (a < 0 || b < 0 || a === b) { goRef.current(to); return; }
    slideTo(to, b > a ? "left" : "right");
  }, [slideTo]);
  return { slideTo, tapTo };
}

/* Phone: Ask SDU sits outside the tabs as a floating bubble, the way assistants sit over an app.
   On a first visit it opens out to say what it is, then settles into a circle. */
/* The firm's Ask mark: a deep blue orb with a light that slowly circles its edge now and then,
   and a small sparkle. Alive, never blinking. */
function SduOrb({ firm, size = 44, className = "" }) {
  return (
    <span className={`sdu-orb relative shrink-0 rounded-full grid place-items-center text-white font-semibold tracking-wide ${className}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.28) }} aria-hidden="true">
      <span className="relative z-[1]">{firm.slice(0, 3).toUpperCase()}</span>
      <Sparkles className="sdu-orb-spark absolute z-[1]" style={{ width: Math.round(size * 0.3), height: Math.round(size * 0.3), top: -Math.round(size * 0.04), right: -Math.round(size * 0.04) }} />
    </span>
  );
}

function AskBubble({ firm, lift = false, onAsk }) {
  const [wide, setWide] = useState(() => { try { return !localStorage.getItem("fc_ask_bubble"); } catch { return false; } });
  useEffect(() => {
    if (!wide) return undefined;
    const t = setTimeout(() => { setWide(false); try { localStorage.setItem("fc_ask_bubble", "1"); } catch { /* private mode */ } }, 4500);
    return () => clearTimeout(t);
  }, [wide]);
  return (
    <button onClick={onAsk} aria-label={`Ask ${firm}`} data-testid="ask-bubble"
      className="lib-askbubble md:hidden fixed right-4 z-[61] h-14 rounded-full flex items-center gap-2 pl-[5px] text-white shadow-[0_14px_34px_-10px_rgba(0,0,0,0.85)] transition-[width,padding] duration-500"
      style={{ bottom: `calc(${lift ? 68 : 0}px + 56px + 14px + env(safe-area-inset-bottom))`, width: wide ? 152 : 56, paddingRight: wide ? 16 : 5,
        background: wide ? "rgba(11,24,40,0.92)" : "transparent", border: wide ? "1px solid rgba(157,184,212,0.35)" : "1px solid transparent", backdropFilter: wide ? "blur(8px)" : undefined }}>
      <SduOrb firm={firm} size={46} />
      <span className={`whitespace-nowrap text-[14.5px] font-medium transition-opacity duration-300 ${wide ? "opacity-100" : "opacity-0"}`}>Ask {firm}</span>
    </button>
  );
}

function BottomBar({ view, askOn, deskOn, deskCount = 0, lift = false, onView, onAsk, onDesk }) {
  const tab = (key, label, Icon, on, onClick, badge = 0) => (
    <button key={key} onClick={onClick} aria-current={on ? "page" : undefined} data-testid={`nav-${key}`}
      className={`relative z-[1] flex-1 min-w-0 h-14 flex flex-col items-center justify-center gap-1 text-[11.5px] transition-colors ${on ? "text-white" : "text-white/55"}`}>
      <span key={on ? "on" : "off"} className={`relative ${on ? "tab-pop" : ""}`}><Icon className="w-[21px] h-[21px]" strokeWidth={on ? 2.1 : 1.7} />
        {badge > 0 && <span className="lib-cond absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-white text-[color:var(--ink)] text-[10px] grid place-items-center">{badge}</span>}</span>
      <span className={on ? "font-medium" : ""}>{label}</span>
    </button>
  );
  return (
    <nav className="md:hidden fixed inset-x-0 z-[60] lib-bottombar border-t border-white/10 bg-[#0b1828]/95 backdrop-blur-md flex px-1"
      style={{ bottom: lift ? 68 : 0, paddingBottom: lift ? 0 : "env(safe-area-inset-bottom)" }} aria-label="Library sections" data-testid="bottom-bar">
      {/* a soft pill that slides to the tab you're on */}
      {(() => { const i = deskOn ? 3 : askOn ? -1 : ["home", "spots", "issues"].indexOf(view); return i < 0 ? null : (
        <span aria-hidden="true" className="absolute top-[5px] h-[28px] rounded-full bg-white/[0.11]"
          style={{ width: "calc((100% - 8px) / 4 - 28px)", left: `calc(4px + ${i} * (100% - 8px) / 4 + 14px)`, transition: "left 420ms cubic-bezier(0.2, 1.3, 0.4, 1)" }} />); })()}
      {tab("home", "This month", Newspaper, view === "home" && !askOn && !deskOn, () => onView("home"))}
      {tab("spots", "Spots", SquarePlay, view === "spots" && !askOn && !deskOn, () => onView("spots"))}
      {tab("issues", "Issues", LibraryIcon, view === "issues" && !askOn && !deskOn, () => onView("issues"))}
      {tab("desk", "My desk", NotebookPen, deskOn, onDesk, deskCount)}
    </nav>
  );
}

function ViewTabs({ view, askLabel, deskCount = 0, onView, onAsk, onDesk, children }) {
  // one underline that glides to the tab you pick, instead of jumping
  const row = useRef(null);
  const [line, setLine] = useState(null);
  useLayoutEffect(() => {
    const set = () => { const b = row.current?.querySelector(`[data-testid="tab-${view}"]`); if (b) setLine({ left: b.offsetLeft, width: b.offsetWidth }); };
    set(); window.addEventListener("resize", set); return () => window.removeEventListener("resize", set);
  }, [view, askLabel, deskCount]);
  const tab = (key, label, on, onClick, extra = null) => (
    <button key={key} onClick={onClick} aria-current={on ? "page" : undefined} data-testid={`tab-${key}`}
      className={`relative h-12 flex items-center gap-2 text-[14.5px] transition-colors ${on ? "text-white" : "text-white/60 hover:text-white"}`}>
      {label}{extra}
    </button>
  );
  return (
    <div className="hidden md:block lib-topicbar sticky top-0 z-20" data-testid="view-tabs">
      <div ref={row} className="relative px-8 lg:px-12 flex items-center gap-7 border-b border-white/[0.07]" role="tablist" aria-label="Library sections">
        {line && <span aria-hidden="true" className="absolute bottom-0 h-[2px] rounded-full bg-white" style={{ left: line.left, width: line.width, transition: "left 420ms cubic-bezier(0.2, 1.2, 0.4, 1), width 420ms cubic-bezier(0.2, 1.2, 0.4, 1)" }} data-testid="tab-line" />}
        {view === "home" && <div id="deck-tabs" className="absolute top-0 bottom-0 left-[calc(50%+20px)] flex items-center gap-7" />}
        {tab("home", "This month", view === "home", () => onView("home"))}
        {tab("spots", "Spots", view === "spots", () => onView("spots"))}
        {tab("issues", "Past issues", view === "issues", () => onView("issues"))}
        {tab("ask", askLabel, false, onAsk)}
        {tab("desk", "My desk", false, onDesk, deskCount > 0 ? <span className="lib-cond text-[11.5px] min-w-[18px] h-[18px] px-1 rounded-full bg-[rgba(157,184,212,0.25)] text-white grid place-items-center">{deskCount}</span> : null)}
      </div>
      {children}
    </div>
  );
}

/* The latest issue as one compact card, so Read is on the first screen of a phone. */
/* Phone: the issue card fades into a slim bar that stays on top while the page scrolls, and
   on Past issues the month dial stays put while the covers scroll beneath it. */
const PHONE_STACK = true;
const BAR_H = 56;

function useScrollOf(ref) {
  // the scrolling element comes and goes with the view, so check after every render
  const [y, setY] = useState(0);
  const bound = useRef({ el: null, off: null });
  useEffect(() => {
    const sc = ref.current;
    if (sc === bound.current.el) return;
    bound.current.off?.();
    if (!sc) { bound.current = { el: null, off: null }; return; }
    let raf = 0;
    const on = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setY(sc.scrollTop)); };
    sc.addEventListener("scroll", on, { passive: true }); on();
    bound.current = { el: sc, off: () => { sc.removeEventListener("scroll", on); cancelAnimationFrame(raf); } };
  });
  useEffect(() => () => bound.current.off?.(), []);
  return y;
}

function IssueBar({ item, p, onRead, shelf, onListen }) {
  if (!item) return null;
  return (
    <div className="sticky top-0 z-40 h-0" aria-hidden={p < 0.5}>
      <div className="absolute inset-x-0 top-0 flex items-center gap-3 px-4 bg-[#0d1e31] border-b border-white/10 shadow-[0_8px_20px_-10px_rgba(0,0,0,0.8)]"
        style={{ height: BAR_H, opacity: p, transform: `translateY(${((1 - p) * -12).toFixed(1)}px)`, pointerEvents: p > 0.5 ? "auto" : "none" }} data-testid="issue-bar">
        <Cover src={item.thumb || item.cover} aspect={item.aspect} width="26px" />
        <p className="flex-1 min-w-0 text-[17px] font-light truncate">{undated(item) ? item.label : <>{monthOf(item)} <span className="text-[color:var(--mist)]">{yearOf(item)}</span></>}</p>
        {item.audio && onListen && <button onClick={onListen} className="h-9 w-9 rounded-full lib-glass grid place-items-center" aria-label={`Listen to ${issueName(item)}`} data-testid="issue-bar-listen"><Headphones className="w-4 h-4" /></button>}
        <button onClick={(e) => onRead(e.currentTarget.parentElement.querySelector(".lib-cover"))} className="h-9 px-4 rounded-full bg-white text-[color:var(--ink)] text-[13.5px] font-medium" data-testid="issue-bar-read">{readWord(item, shelf)}</button>
      </div>
    </div>
  );
}

function LatestCard({ item, latest, shelf, locked, onRead, onListen, onShare }) {
  if (!item) return null;
  const heads = (item.toc || []).flatMap((s) => s.items.slice(0, 1)).slice(0, 3);
  return (
    <section className="px-4 pt-4" data-testid="latest-card">
      <div className="rounded-2xl lib-glass p-4 flex gap-4">
        <button onClick={(e) => onRead(e.currentTarget.querySelector(".lib-cover"))} aria-label={`Open ${issueName(item)}`} className="shrink-0 self-start focus:outline-none">
          <Cover src={item.cover || item.thumb} aspect={item.aspect} width="92px" eager />
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] text-white/55">{item.special ? item.kind : item.flipbook_id === latest?.flipbook_id ? "Latest issue" : "From the archive"}</p>
          <h1 className="text-[27px] font-light leading-[1.05] tracking-[-0.02em] mt-0.5">
            {undated(item) ? <span className="line-clamp-2 text-[21px]">{item.label}</span> : <>{monthOf(item)} <span className="text-[color:var(--mist)]">{yearOf(item)}</span></>}
          </h1>
          {heads.length > 0 && (
            <ul className="mt-2 space-y-1 text-[13px] text-white/70 leading-snug">
              {heads.map((h, i) => <li key={i} className="line-clamp-1">{h.title}</li>)}
            </ul>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button onClick={(e) => onRead(e.currentTarget.closest("section")?.querySelector(".lib-cover"))} className="h-10 px-5 shrink-0 whitespace-nowrap rounded-full bg-white text-[color:var(--ink)] text-[14px] font-medium active:scale-[0.98] transition" data-testid="latest-read">{readWord(item, shelf)}</button>
            {item.audio && <button onClick={onListen} className="h-10 px-3.5 shrink-0 whitespace-nowrap rounded-full lib-glass flex items-center gap-1.5 text-[13.5px]" data-testid="latest-listen"><Headphones className="w-4 h-4" />Listen<span className="lib-cond text-[12px] text-white/55">{Math.max(1, Math.round((item.audio.duration || 0) / 60))} min</span></button>}
            <button onClick={onShare} className="h-10 w-10 rounded-full lib-glass grid place-items-center" aria-label={`Share ${issueName(item)}`}><Share2 className="w-4 h-4" /></button>
          </div>
          <p className="lib-cond mt-2 text-[12px] text-white/45">{item.page_count} pages{locked ? ", free when you register" : ""}</p>
        </div>
      </div>
    </section>
  );
}

/* For you and the industry briefs share one place, with a two-way switch once a reader has both. */
/* First visit on a laptop: the rest of this month's updates, one line each, each opening its page.
   The three already named beside the cover are left out. */
const heroHeads = (it) => (it?.toc || []).flatMap((s) => s.items.slice(0, 1)).slice(0, 3);
function AlsoInside({ item, onOpen }) {
  const shown = heroHeads(item).map((h) => h.title);
  const rest = flatHeads(item).filter((h) => h.page != null && !shown.includes(h.title)).slice(0, 7);
  if (rest.length < 2) return null;
  return (
    <section className="mt-6 px-5 [@media(max-height:720px)]:hidden" aria-label={`Also in ${issueName(item)}`} data-testid="also-inside">
      <h2 className="text-[15px] text-white/60 mb-2">Also in {undated(item) ? "this issue" : monthOf(item)}</h2>
      <ul className="border-b border-white/10">
        {rest.map((h, i) => (
          <li key={h.idx} className={`border-t border-white/10 ${i > 4 ? "[@media(max-height:940px)]:hidden" : i > 2 ? "[@media(max-height:800px)]:hidden" : ""}`}>
            <button onClick={() => onOpen(item, h.page)} className="group w-full py-3 flex items-center gap-4 text-left text-[14.5px] text-white/80 hover:text-white">
              <span className="flex-1 min-w-0 truncate">{h.title}</span>
              <span className="lib-cond shrink-0 text-[12.5px] text-white/50">{sectionTopic(h.section) || h.section}</span>
              <ChevronRight className="w-4 h-4 shrink-0 text-white/50 group-hover:text-white" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TodayDeck({ slug, lib, items, profile, who, onOpen, onTune, onJoin, onAsk = null, onSpots = () => {}, compact = false, narrow = false }) {
  const mine = useMine();
  const theirs = (profile?.industries?.length ? profile.industries : profile?.industry ? [profile.industry] : []).filter((x) => x && x !== "Other");
  const [picked, setPicked] = useState(() => { try { return localStorage.getItem(LENS_KEY(slug)) || ""; } catch { return ""; } });
  const [tab, setTab] = useState("");
  const [slot, setSlot] = useState(null);
  useEffect(() => { if (narrow) setSlot(document.getElementById("deck-tabs")); }, [narrow]);
  const lensOn = !!(lib.ask_ai && (lib.industries || []).some((x) => x !== "Other"));
  const hasInd = theirs.length > 0 || !!picked || profile?.describes === "adviser";
  const hasTopics = mine.topics.length > 0 || mine.words.length > 0;
  const pad = narrow ? "" : compact ? "px-4" : "px-4 sm:px-8 lg:px-12";
  if (!lensOn) return <ForYou slug={slug} lib={lib} items={items} profile={profile} onOpen={onOpen} onTune={onTune} compact={compact} narrow={narrow} />;
  const cur = tab || (hasInd || !hasTopics ? "lens" : "you");
  const seg = (key, label) => (
    <button key={key} onClick={() => setTab(key)} aria-pressed={cur === key} data-testid={`deck-${key}`}
      className={`${narrow ? "h-7 px-3 text-[12.5px]" : "h-9 px-4 text-[13.5px]"} rounded-full whitespace-nowrap transition-colors ${cur === key ? "bg-white text-[color:var(--ink)] font-medium" : "text-white/75 hover:text-white"}`}>{label}</button>
  );
  const sw = hasTopics ? <div className={`inline-flex shrink-0 rounded-full bg-white/[0.07] border border-white/10 ${narrow ? "p-0.5" : "p-1"}`} role="group" aria-label="Show">{seg("lens", "Your space")}{seg("you", "Your watchlist")}</div> : null;
  const lineTab = (key, label) => (
    <button key={key} onClick={() => (key === "you" && !hasTopics ? onTune() : setTab(key))} aria-pressed={cur === key} data-testid={`deck-${key}`}
      className={`relative h-12 flex items-center text-[14.5px] whitespace-nowrap transition-colors ${cur === key ? "text-white" : "text-white/60 hover:text-white"}`}>
      {label}<span className={`absolute left-0 right-0 bottom-0 h-[2px] rounded-full ${cur === key ? "bg-white" : "opacity-0"}`} />
    </button>
  );
  const onLine = narrow && slot && slot.offsetParent !== null;
  const inside = !onLine && (narrow && cur === "lens" ? hasInd : narrow);
  return (
    <div className={compact || narrow ? "" : "pb-6"} data-testid="today-deck">
      {onLine && createPortal(<>{lineTab("lens", "Your space")}{lineTab("you", "Your watchlist")}</>, slot)}
      {hasTopics && !inside && !onLine && (
        <div className={`${pad} ${compact ? "pt-5" : ""} mb-1`}>{sw}</div>
      )}
      {cur === "you" && hasTopics
        ? <ForYou slug={slug} lib={lib} items={items} profile={profile} onOpen={onOpen} onTune={onTune} onAsk={onAsk} onJoin={onJoin} compact={compact} narrow={narrow} switcher={inside ? sw : null} boxed={!!onLine} />
        : hasInd
          ? <Space slug={slug} lib={lib} items={items} profile={profile} who={who} picked={theirs.length ? "" : picked} onOpen={onOpen} onJoin={onJoin} onTune={onTune} onAsk={onAsk} onSpots={onSpots} compact={compact} switcher={inside ? sw : null} />
          : <>
              <LensStrip slug={slug} lib={lib} items={items} profile={profile} who={who} onJoin={onJoin} onOpen={onOpen} onTune={onTune} onPicked={setPicked} onTopics={hasTopics ? null : onTune} compact={compact} narrow={narrow} />
              {narrow && <AlsoInside item={items.find((i) => i.flipbook_id === lib.public_fid)} onOpen={onOpen} />}
            </>}
      {!hasTopics && hasInd && !onLine && (
        <div className={`${pad} pt-3`}>
          <button onClick={onTune} className="text-[13.5px] text-[color:var(--mist)] hover:text-white" data-testid="deck-add-topics">Start a watchlist of the laws and words you follow</button>
        </div>
      )}
    </div>
  );
}

/* A vertical picker wheel, like the iPhone date picker. Rows snap to the centre,
   tilt away as they leave it, and the settled row is reported back. */
function Wheel({ options, index, onPick, row = 52, className = "", align = "center", testid }) {
  const ref = useRef(null);
  const raf = useRef(0);
  const timer = useRef(0);
  const auto = useRef(false);
  const first = useRef(true);
  const paint = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const mid = el.scrollTop + el.clientHeight / 2;
    el.querySelectorAll("[data-row]").forEach((r) => {
      const d = (r.offsetTop + row / 2 - mid) / row;
      const a = Math.max(-2, Math.min(2, d));
      r.style.opacity = String(Math.max(0.12, 1 - Math.abs(a) * 0.5));
      if (!reduceMotion()) r.style.transform = `perspective(400px) rotateX(${-a * 24}deg) scale(${1 - Math.min(Math.abs(a), 2) * 0.1})`;
    });
  }, [row]);
  useEffect(() => {
    const el = ref.current;
    if (!el || index < 0) return;
    const top = index * row;
    if (Math.abs(el.scrollTop - top) < 2) { paint(); return; }
    auto.current = true;
    el.scrollTo({ top, behavior: first.current || reduceMotion() ? "auto" : "smooth" });
    first.current = false;
    const t = setTimeout(() => { auto.current = false; paint(); }, 450);
    return () => clearTimeout(t);
  }, [index, row, options.length, paint]);
  const onScroll = () => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(paint);
    if (auto.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const i = Math.max(0, Math.min(options.length - 1, Math.round(ref.current.scrollTop / row)));
      if (i !== index) onPick(i);
    }, 130);
  };
  return (
    <div ref={ref} onScroll={onScroll} className={`lib-wheel lib-noscroll overflow-y-auto ${className}`} style={{ height: row * 3, scrollSnapType: "y mandatory" }} data-testid={testid}>
      <div style={{ height: row }} aria-hidden="true" />
      {options.map((o, i) => (
        <button key={o.key} data-row type="button" onClick={() => onPick(i)} aria-pressed={i === index}
          className={`block w-full whitespace-nowrap truncate will-change-transform ${align === "right" ? "text-right" : align === "left" ? "text-left" : "text-center"}`}
          style={{ height: row, lineHeight: `${row}px`, scrollSnapAlign: "center" }}>{o.label}</button>
      ))}
      <div style={{ height: row }} aria-hidden="true" />
    </div>
  );
}

const yearKey = (it) => (undated(it) ? "More" : yearOf(it));
const wheelLabel = (it) => (undated(it) ? it.label : it.special ? (it.kind || "Special").replace(/\s*edition$/i, "") : monthOf(it));

/* Past issues, a year at a time: a month and year dial (the clock from the earlier phone
   version) to jump anywhere, beside that year's covers, six to a row on a laptop. */
function IssueGrid({ slug, rows, locked, featured, onFocus, onOpen, compact = false, pinAt = null }) {
  const [year, setYear] = useState("");
  const [month, setMonth] = useState(0);
  const pad = compact ? "px-4" : "px-4 sm:px-8 lg:px-12";
  const grid = useRef(null);
  const sig = useSignals(slug);
  if (!rows.length) return <p className={`${pad} pt-4 text-white/60`}>No issues under this topic yet.</p>;
  const yi = Math.max(0, rows.findIndex((r) => r.key === year));
  const row = rows[yi];
  const mi = Math.min(month, row.list.length - 1);
  const cur = row.list[mi];
  const pickYear = (i) => { setYear(rows[i].key); setMonth(0); };
  const coverOf = (it) => grid.current?.querySelector(`[data-testid="shelf-${it.flipbook_id}"] .lib-cover`);
  return (
    <div className={`${pad} pb-12 ${compact ? "pt-3" : "pt-6"} lg:grid lg:grid-cols-[250px_minmax(0,1fr)] lg:gap-10 lg:items-start`} data-testid="issue-grid">
      <div className={`lg:sticky lg:top-[150px] flex flex-col items-center ${pinAt !== null ? "sticky z-10 -mx-4 px-4 pt-2 pb-3 bg-[#0b1a2c]/95 backdrop-blur-sm" : ""}`} style={pinAt !== null ? { top: pinAt } : undefined} data-testid="issue-dial">
        <div className="relative flex items-center justify-center gap-2 w-full max-w-[300px]">
          <div className="lib-wheel-band" aria-hidden="true" />
          <Wheel testid="dial-month" options={row.list.map((x) => ({ key: x.flipbook_id, label: wheelLabel(x) }))} index={mi} onPick={setMonth} row={44} align="right"
            className={`${row.key === "More" || row.key === "Other" ? "w-[190px] text-[17px]" : "w-[150px] text-[28px]"} font-light tracking-[-0.02em]`} />
          {rows.length > 1 && (
            <Wheel testid="dial-year" options={rows.map((r) => ({ key: r.key, label: r.title }))} index={yi} onPick={pickYear} row={44} align="left"
              className="w-[96px] text-[21px] font-light text-[color:var(--mist)]" />
          )}
        </div>
        {cur && (
          <>
            <button onClick={() => onOpen(cur, coverOf(cur))} className="mt-3 h-11 px-6 rounded-full bg-white text-[color:var(--ink)] text-[14.5px] font-medium active:scale-[0.98] transition" data-testid="dial-read">
              {cur.special ? "Read edition" : `Read ${monthOf(cur)} ${yearOf(cur)}`}
            </button>
            <p className="lib-cond mt-2 text-[12.5px] text-white/45 text-center">{cur.page_count} pages{locked(cur) ? ", free when you register" : ""}. Spin the month or year.</p>
          </>
        )}
      </div>
      <section key={row.key} ref={grid} aria-label={row.title} className="mt-6 lg:mt-0 lib-swap" data-testid={`row-${row.key}`}>
        <h2 className="flex items-baseline gap-3 mb-4"><span className="text-[28px] font-thin tracking-[-0.03em] leading-none">{row.title}</span><span className="lib-cond text-[13px] text-white/45">{row.list.length} {row.list.length === 1 ? "issue" : "issues"}</span></h2>
        <div className={`grid gap-x-4 gap-y-5 ${compact ? "grid-cols-3" : "grid-cols-4 lg:grid-cols-6"}`}>
          {row.list.map((it, i) => (
            <button key={it.flipbook_id} type="button" onClick={(e) => onOpen(it, e.currentTarget.querySelector(".lib-cover"))}
              onMouseEnter={() => { onFocus(it); prefetch(it); }} onFocus={() => onFocus(it)} aria-label={`Open ${issueName(it)}`}
              className={`lib-card group relative text-left min-w-0 focus:outline-none rounded-md transition-shadow ${i === mi ? "ring-2 ring-white/70 ring-offset-4 ring-offset-transparent" : ""}`}
              data-focus={featured?.flipbook_id === it.flipbook_id ? "1" : "0"} data-testid={`shelf-${it.flipbook_id}`}>
              <span className="block relative">
                <Cover src={it.thumb || it.cover} aspect={it.aspect} width="100%" />
                {locked(it) && <span className="absolute z-[2] top-1.5 right-1.5 w-6 h-6 rounded-full bg-[#0a1626]/85 border border-white/20 grid place-items-center" title="Free for registered readers"><UserPlus className="w-3 h-3 text-[color:var(--mist)]" /></span>}
                {it.audio && <span className="absolute z-[2] bottom-1.5 left-1.5 h-6 px-2 rounded-full bg-[#0a1626]/85 border border-white/20 flex items-center gap-1 text-[11px] lib-cond text-white/85" title="You can listen to this issue" data-testid={`audio-mark-${it.flipbook_id}`}><Headphones className="w-3 h-3" />{Math.max(1, Math.round((it.audio.duration || 0) / 60))} min</span>}
              </span>
              <span className={`block mt-2 ${compact ? "text-[13px]" : "text-[14.5px]"} leading-tight text-white/85 group-hover:text-white truncate`}>{it.special ? it.kind : monthOf(it)}</span>
              {!compact && <span className="lib-cond block text-[12px] text-white/45 mt-0.5 truncate">{it.special ? it.label : `${it.page_count} pages`}</span>}
              <Signal kind={sig.issues[it.flipbook_id]} className={`mt-0.5 ${compact ? "text-[11.5px]" : "text-[12px]"} text-[color:var(--mist)]`} />
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

function ShelfTabs({ shelves, current, onPick, className = "" }) {
  if (shelves.length < 2) return null;
  return (
    <div className={`flex gap-2 overflow-x-auto lib-noscroll ${className}`} role="group" aria-label="Shelves" data-testid="shelf-tabs">
      {shelves.map((x) => (
        <button key={x.id} onClick={() => onPick(x.id)} aria-pressed={x.id === current} data-testid={`shelf-tab-${x.id}`}
          className={`shrink-0 h-9 px-4 rounded-full text-[14px] border transition-colors ${x.id === current ? "border-white/70 text-white" : "border-white/10 text-white/65 hover:text-white"}`}>
          {x.name}<span className="lib-cond ml-2 text-[12px] text-white/45">{x.count}</span>
        </button>
      ))}
    </div>
  );
}


/* Dates the firm has marked as worth acting on, each one a tap away from the calendar. */
function DatesToAct({ lib, item, slug, compact = false, max = 6 }) {
  const mine = useMine();
  const all = upcoming(item).map((d) => ({ ...d, yours: isMine(mine, textTopic(item, d.title, d.page)) }));
  if (!all.length) return null;
  // a reader's own dates make the cut first; the list still reads in date order
  const list = [...all.filter((d) => d.yours), ...all.filter((d) => !d.yours)].slice(0, max).sort((a, b) => a.date.localeCompare(b.date));
  // the "For you" mark only helps when it sets some dates apart from others
  const mixed = list.some((d) => d.yours) && list.some((d) => !d.yours);
  const link = `${window.location.origin}/library/${slug}?issue=${item.flipbook_id}`;
  const note = `From ${lib.title}, ${issueName(item)}: ${link}`;
  const file = (n) => `${(lib.title || "dates").replace(/\W+/g, "-")}-${n}.ics`;
  return (
    <div className={compact ? "" : "rounded-2xl bg-white/[0.06] border border-white/10 p-4"} data-testid="dates-to-act">
      <div className="flex items-center justify-between gap-3 mb-2">
        <p className="lib-cond text-[13px] text-[color:var(--mist)]">Dates to act on</p>
        {list.length > 1 && !compact && <CalendarMenu events={list.map((d) => ({ ...d, note }))} file={file("dates")} link={link} label="Add all to calendar" className="lib-cond text-[12px] text-white/60 hover:text-white" />}
      </div>
      <ul className="space-y-1.5">
        {list.map((d, i) => (
          <li key={i} className="flex items-start gap-3 text-[13.5px] leading-snug">
            <span className="lib-cond shrink-0 w-[84px] text-white">{fmtDate(d.date)}</span>
            <span className="flex-1 text-white/75">{d.title}{d.yours && mixed && <span className="lib-cond ml-2 inline-flex h-[18px] px-1.5 rounded bg-[rgba(157,184,212,0.2)] text-[11px] text-[color:var(--mist)] align-[1px]" title="On a topic you follow">For you</span>}</span>
            <CalendarMenu events={[{ ...d, note }]} file={file(d.date)} link={link} label="+ Calendar" testid={`cal-${i}`} className="shrink-0 text-[12px] text-[color:var(--mist)] hover:text-white" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ reader */
function IssuePanel({ item, onGo, onStart, onShareHead, lib, slug }) {
  const sig = useSignals(slug);
  const mine = useMine();
  const heads = flatHeads(item);
  const yours = lib ? heads.filter((h) => h.page != null && isMine(mine, sectionTopic(h.section))).slice(0, 2) : [];
  let n = 0;
  return (
    <div className="h-full flex flex-col justify-center px-7 sm:px-10">
      <p className="text-[14px] text-white/55">{item.special ? item.kind : "In this issue"}</p>
      <h2 className="text-[clamp(28px,3.2vw,44px)] font-light leading-[1.05] mt-1">{item.label}</h2>
      {yours.length > 0 && (
        <div className="mt-4 rounded-2xl border border-[rgba(157,184,212,0.25)] bg-[rgba(157,184,212,0.07)] p-3.5" data-testid="issue-for-you">
          <p className="lib-cond text-[13px] text-[color:var(--mist)] mb-1.5">For you in this issue</p>
          <ul className="space-y-1">{yours.map((h) => <li key={h.idx}><button onClick={() => onGo(h.page)} className="w-full text-left text-[14px] leading-snug text-white/90 hover:text-white flex gap-2"><span className="flex-1">{h.title}</span><span className="lib-cond text-[12px] text-white/45 pt-0.5">p{h.page + 1}</span></button></li>)}</ul>
        </div>
      )}
      {lib && upcoming(item).length > 0 && <div className="mt-4"><DatesToAct lib={lib} item={item} slug={slug} max={3} /></div>}
      {item.toc?.length > 0 ? (
        <div className="mt-5 space-y-5 overflow-y-auto lib-scroll min-h-0 pr-2" style={{ maxHeight: upcoming(item).length ? "44%" : "62%" }}>
          {item.toc.map((s) => (
            <div key={s.section}>
              <h3 className="lib-cond text-[13px] text-[color:var(--mist)] mb-1.5">{s.section}</h3>
              <ul className="space-y-1">
                {s.items.map((h, i) => {
                  const head = heads[n++];
                  return (
                    <li key={i} className="flex items-start gap-2 group/h">
                      <button disabled={h.page == null} onClick={() => onGo(h.page)} className="flex-1 text-left text-[14px] leading-snug text-white/80 hover:text-white disabled:hover:text-white/80 flex gap-2 group">
                        <span className="flex-1">{h.title}{" "}<Signal kind={sig.pages[`${item.flipbook_id}:${h.page}`]} className="text-[12px] text-[color:var(--mist)]" /></span>
                        {h.page != null && <span className="lib-cond text-[12px] text-white/40 group-hover:text-white/80 pt-0.5">p{h.page + 1}</span>}
                      </button>
                      {onShareHead && h.page != null && (
                        <button onClick={() => onShareHead(head)} className="shrink-0 w-6 h-6 -mt-0.5 grid place-items-center rounded-full text-white/40 hover:text-white hover:bg-white/10 sm:opacity-0 sm:group-hover/h:opacity-100 focus:opacity-100 transition-opacity" aria-label={`Share: ${h.title}`} title="Share this update" data-testid={`share-head-${head.idx}`}>
                          <Share2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-4 text-[15px] text-white/65 max-w-sm">{item.page_count} pages. Turn the cover or use the arrows to start reading.</p>
      )}
      <button onClick={onStart} className="mt-7 self-start h-10 px-5 rounded-full bg-white text-[color:var(--ink)] text-[14px] font-medium hover:bg-[color:var(--paper)] transition-colors">Start reading</button>
    </div>
  );
}

function NextPanel({ next, onOpen, onBack, onSubscribe, subscribed }) {
  return (
    <div className="h-full flex flex-col justify-center px-8 sm:px-12">
      {next ? (
        <>
          <p className="text-[14px] text-white/55">Next issue</p>
          <button onClick={() => onOpen(next)} className="mt-4 flex items-end gap-5 text-left group">
            <img src={fileUrl(next.thumb)} alt="" className="w-24 rounded-[3px] shadow-2xl group-hover:-translate-y-1 transition-transform" />
            <span>
              <span className="block text-[26px] font-light leading-tight">{next.special ? next.kind : headline(next)}</span>
              <span className="block lib-cond text-[13px] text-white/50">{next.label}</span>
            </span>
          </button>
        </>
      ) : <p className="text-[18px] font-light text-white/70">You've reached the earliest issue.</p>}
      {!subscribed && (
        <button onClick={onSubscribe} className="mt-8 self-start max-w-xs text-left rounded-2xl lib-glass px-4 py-3.5 hover:bg-white/10 transition-colors" data-testid="next-subscribe">
          <span className="flex items-center gap-2 text-[15px]"><MailPlus className="w-4 h-4" />Get the next issue first</span>
          <span className="block text-[13px] text-white/55 mt-1">Subscribe and we'll send it when it's published.</span>
        </button>
      )}
      <button onClick={onBack} className="mt-6 self-start text-[14px] text-white/70 hover:text-white underline-offset-4 hover:underline">Back to all issues</button>
    </div>
  );
}

/* ------------------------------------------------------------------ page text, highlights, magnifier */
// letterhead and page numbers, left out where the page is shown as text
const PAGE_FURNITURE = /^(monthly communique|page \d+ of \d+|bengaluru?|mumbai|singhvi|dev ?& ?unni|chartered accountants)/i;
const pageCache = new Map();
function loadPage(slug, fid, page) {
  const k = `${fid}:${page}`;
  if (!pageCache.has(k)) pageCache.set(k, publicApi.get(`/public/libraries/${slug}/page`, { params: { flipbook_id: fid, page } }).then((r) => r.data).catch((e) => { pageCache.delete(k); throw e; }));
  return pageCache.get(k);
}

// Marks the search terms on the page itself. The marks live inside the page element,
// so they turn with the page and scale with it.
function paintHighlights(root, page, data, terms) {
  const el = root?.querySelector(`[data-testid=flipbook-page-${page}]`);
  if (!el) return 0;
  el.querySelector(".fc-hl")?.remove();
  const want = (terms || []).map(norm).filter((t) => t.length > 1);
  if (!want.length || !data?.boxes?.length) return 0;
  const box = document.createElement("div");
  box.className = "fc-hl";
  let n = 0;
  data.words.forEach((w, i) => {
    const t = norm(w);
    if (!t || !want.some((q) => t === q || (q.length > 3 && t.startsWith(q)) || (t.length > 3 && q.startsWith(t) && q.length - t.length <= 2))) return;
    const [x0, y0, x1, y1] = data.boxes[i];
    const m = document.createElement("span");
    m.style.cssText = `left:${x0 / 10 - 0.3}%;top:${y0 / 10 - 0.25}%;width:${(x1 - x0) / 10 + 0.6}%;height:${(y1 - y0) / 10 + 0.5}%`;
    box.appendChild(m);
    n += 1;
  });
  if (n) el.appendChild(box);
  return n;
}

function Magnifier({ wrapRef, flipRef, book, page, portrait, moving, zoom }) {
  const [lens, setLens] = useState(null);
  const Z = 1.55, H = 170; // a reading band showing whole lines, enlarged, a few lines tall
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    const move = (e) => {
      const r = flipRef.current?.rect();
      if (!r || moving || zoom > 1) { setLens(null); return; }
      const b = wrap.getBoundingClientRect();
      const x = e.clientX - b.left, y = e.clientY - b.top;
      const n = book.pages.length;
      let pg = null, left = r.left;
      if (y >= r.top && y <= r.top + r.height) {
        if (portrait) { if (x >= r.left && x <= r.left + r.pageWidth && page > 0) pg = page; }
        else if (x >= r.left && x < r.left + r.pageWidth) { pg = page === 0 ? null : page; }
        else if (x >= r.left + r.pageWidth && x <= r.left + r.pageWidth * 2) { pg = page === 0 ? null : page + 1 < n && !(page === n - 1) ? page + 1 : null; left = r.left + r.pageWidth; }
      }
      if (pg == null) { setLens(null); return; }
      const pw = r.pageWidth, bw = pw * Z;
      // the band is as wide as the enlarged page, so a full line always fits; centred on
      // the page and kept inside the reading area
      const W = wrap.clientWidth;
      const bandLeft = Math.max(4, Math.min(W - bw - 4, left + pw / 2 - bw / 2));
      const top = Math.min(r.top + r.height - H, Math.max(r.top, y - H / 2));
      setLens({ left: bandLeft, top, w: bw, pg, bx: 0, by: (y - r.top) * Z - H / 2, bw, bh: r.height * Z });
    };
    const out = () => setLens(null);
    wrap.addEventListener("mousemove", move);
    wrap.addEventListener("mouseleave", out);
    return () => { wrap.removeEventListener("mousemove", move); wrap.removeEventListener("mouseleave", out); };
  }, [wrapRef, flipRef, book, page, portrait, moving, zoom]);
  if (!lens) return null;
  return (
    <div className="fc-lens" aria-hidden="true" data-testid="magnifier"
      style={{ left: lens.left, top: lens.top, width: lens.w, height: H, backgroundImage: `url(${fileUrl(book.pages[lens.pg])})`, backgroundSize: `${lens.bw}px ${lens.bh}px`, backgroundPosition: `${-lens.bx}px ${-lens.by}px` }} />
  );
}

/* Text with the reader's highlighted passages marked. */
function marked(text, quotes) {
  const qs = quotes.filter((q) => q && text.includes(q));
  if (!qs.length) return text;
  const out = [];
  let rest = text, k = 0;
  while (rest) {
    let at = -1, hit = "";
    qs.forEach((q) => { const i = rest.indexOf(q); if (i >= 0 && (at < 0 || i < at)) { at = i; hit = q; } });
    if (at < 0) { out.push(rest); break; }
    if (at) out.push(rest.slice(0, at));
    out.push(<mark key={k++} className="fc-mark">{hit}</mark>);
    rest = rest.slice(at + hit.length);
  }
  return out;
}

function ReadText({ slug, item, pages, onPrev, onNext, canPrev, canNext, onClose, side, onComment }) {
  const desk = useDesk();
  const [sel, setSel] = useState(null); // { page, quote, x, y }
  const bodyRef = useRef(null);
  const quotesOn = (p) => desk.items.filter((d) => d.kind === "highlight" && d.flipbook_id === item.flipbook_id && d.page === p).map((d) => d.quote);
  const pick = () => {
    const s = window.getSelection();
    const text = (s?.toString() || "").replace(/\s+/g, " ").trim();
    const art = s?.anchorNode?.parentElement?.closest("[data-page]");
    if (!text || text.length < 3 || !art || !bodyRef.current?.contains(art)) { setSel(null); return; }
    const r = s.getRangeAt(0).getBoundingClientRect(), b = bodyRef.current.getBoundingClientRect();
    setSel({ page: +art.dataset.page, quote: text.slice(0, 600), x: r.left - b.left + r.width / 2, y: r.top - b.top + bodyRef.current.scrollTop });
  };
  const act = async (kind) => {
    if (!sel) return;
    if (kind === "comment") { onComment?.(sel.page, sel.quote); setSel(null); return; }
    if (!desk.ok) { desk.need("highlight"); return; }
    const existing = desk.items.find((d) => d.kind === "highlight" && d.flipbook_id === item.flipbook_id && d.page === sel.page && d.quote === sel.quote);
    if (existing) desk.remove(existing.id);
    else await desk.add({ kind: "highlight", flipbook_id: item.flipbook_id, page: sel.page, quote: sel.quote, title: headlineAt(item, sel.page)?.title || "" }, "Highlighted. It's on your desk too");
    window.getSelection()?.removeAllRanges(); setSel(null);
  };
  const [data, setData] = useState({});
  useEffect(() => {
    let live = true;
    pages.forEach((p) => { if (!data[p]) loadPage(slug, item.flipbook_id, p).then((d) => live && setData((x) => ({ ...x, [p]: d }))).catch(() => live && setData((x) => ({ ...x, [p]: { paras: [] } }))); });
    return () => { live = false; };
  }, [slug, item.flipbook_id, pages.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side={side} className={`lib bg-[#0f1f33] border-white/10 text-white p-0 ${side === "bottom" ? "h-[88vh]" : "w-full sm:max-w-xl"}`} data-testid="read-text">
        <div className="h-full flex flex-col">
          <SheetHeader className="px-6 pt-6 pb-3 border-b border-white/10 text-left">
            <SheetTitle className="text-white font-normal text-[17px]">{issueName(item)}<span className="lib-cond text-[13px] text-white/50 ml-2">Page {pages.map((p) => p + 1).join(" and ")}</span></SheetTitle>
          </SheetHeader>
          <div ref={bodyRef} onMouseUp={() => setTimeout(pick, 0)} onTouchEnd={() => setTimeout(pick, 250)} className="relative flex-1 min-h-0 overflow-y-auto lib-scroll px-6 py-5" data-testid="read-text-body">
            {sel && (
              <div className="absolute z-10 -translate-x-1/2 -translate-y-full lib-solid rounded-full p-1 flex items-center gap-0.5 shadow-2xl lib-swap" style={{ left: Math.max(120, sel.x), top: sel.y - 8 }} data-testid="selection-bar" onMouseUp={(e) => e.stopPropagation()}>
                <button onMouseDown={(e) => e.preventDefault()} onClick={() => act("highlight")} className="h-9 px-3.5 rounded-full hover:bg-white/10 text-[13.5px] flex items-center gap-2" data-testid="sel-highlight"><Highlighter className="w-4 h-4 text-[#ffdd57]" />Highlight</button>
                <span className="w-px h-5 bg-white/15" />
                <button onMouseDown={(e) => e.preventDefault()} onClick={() => act("comment")} className="h-9 px-3.5 rounded-full hover:bg-white/10 text-[13.5px] flex items-center gap-2" data-testid="sel-comment"><MessageSquarePlus className="w-4 h-4" />Comment</button>
              </div>
            )}
            {pages.map((p) => (
              <article key={p} data-page={p} className="max-w-[62ch] mb-8">
                {pages.length > 1 && <p className="lib-cond text-[12px] text-[color:var(--mist)] mb-3">Page {p + 1}</p>}
                {!data[p] ? <p className="text-white/50 flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" />Loading text...</p>
                  : data[p].paras.filter((t) => !PAGE_FURNITURE.test(t)).length === 0 ? <p className="text-white/50">No text on this page.</p>
                  : data[p].paras.filter((t) => !PAGE_FURNITURE.test(t)).map((t, i) => {
                    const qs = quotesOn(p);
                    if (t.startsWith("## ")) return <h3 key={i} className="text-[20px] font-medium text-white mt-6 mb-2 leading-snug">{marked(t.slice(3), qs)}</h3>;
                    const m = t.match(/^\x01([\s\S]*?)\x02([\s\S]*)$/);
                    return <p key={i} className="text-[17px] leading-[1.75] text-white/85 mb-4">{m ? <><strong className="font-medium text-white">{marked(m[1], qs)}</strong> {marked(m[2], qs)}</> : marked(t, qs)}</p>;
                  })}
              </article>
            ))}
          </div>
          <p className="shrink-0 px-6 pb-2 text-[12px] text-white/40 flex items-center gap-1.5"><Highlighter className="w-3.5 h-3.5" />Select any passage to highlight it or comment on it.</p>
          <div className="shrink-0 border-t border-white/10 px-4 py-3 flex items-center justify-between">
            <button onClick={onPrev} disabled={!canPrev} className="h-10 px-4 rounded-full hover:bg-white/10 disabled:opacity-30 flex items-center gap-1.5 text-[14px]"><ChevronLeft className="w-4 h-4" />Previous page</button>
            <button onClick={onNext} disabled={!canNext} className="h-10 px-4 rounded-full hover:bg-white/10 disabled:opacity-30 flex items-center gap-1.5 text-[14px]" data-testid="read-text-next">Next page<ChevronRight className="w-4 h-4" /></button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/* Foldables. Chrome on Android (138+) tells a page when the screen is split by a hinge:
   side by side ("book": a Fold held open like a book) or one above the other ("laptop": a
   Flip half open on a table). Anything that can't tell gets the normal layout. */
function readFold() {
  if (typeof window === "undefined") return null;
  const mm = (q) => { try { return window.matchMedia(q).matches; } catch { return false; } };
  const segs = window.viewport?.segments || window.visualViewport?.segments || null;
  let kind = mm("(horizontal-viewport-segments: 2)") ? "book" : mm("(vertical-viewport-segments: 2)") ? "laptop" : null;
  if (!kind && segs?.length === 2) kind = Math.abs(segs[0].y - segs[1].y) < 2 ? "book" : "laptop";
  if (!kind) return null;
  const [a, b] = segs?.length === 2 ? segs : [null, null];
  const W = window.innerWidth; const H = window.innerHeight;
  // where the hinge sits and how wide it is (0 when the browser only gives the media query)
  const hinge = kind === "book"
    ? (a && b ? { at: a.x + a.width, gap: Math.max(0, b.x - (a.x + a.width)) } : { at: W / 2, gap: 0 })
    : (a && b ? { at: a.y + a.height, gap: Math.max(0, b.y - (a.y + a.height)) } : { at: H / 2, gap: 0 });
  return { kind, ...hinge };
}

function useFold() {
  const [f, setF] = useState(readFold);
  useEffect(() => {
    const u = () => setF((old) => { const n = readFold(); return JSON.stringify(n) === JSON.stringify(old) ? old : n; });
    const qs = ["(horizontal-viewport-segments: 2)", "(vertical-viewport-segments: 2)"].map((q) => { try { return window.matchMedia(q); } catch { return null; } }).filter(Boolean);
    window.addEventListener("resize", u);
    qs.forEach((q) => q.addEventListener?.("change", u));
    return () => { window.removeEventListener("resize", u); qs.forEach((q) => q.removeEventListener?.("change", u)); };
  }, []);
  return f;
}

/* A first-time word when the phone is folded into a pose, then never again. */
function FoldHello({ kind, top = null }) {
  const key = `fc_fold_${kind}`;
  const [on, setOn] = useState(() => { try { return !localStorage.getItem(key); } catch { return false; } });
  useEffect(() => {
    if (!on) return undefined;
    try { localStorage.setItem(key, "1"); } catch { /* private mode */ }
    const t = setTimeout(() => setOn(false), 4200);
    return () => clearTimeout(t);
  }, [on, key]);
  if (!on) return null;
  return (
    <div className={`absolute z-[9] inset-x-0 ${top == null ? "top-[max(56px,calc(env(safe-area-inset-top)+50px))]" : ""} flex justify-center pointer-events-none lib-swap`} style={top == null ? undefined : { top }} data-testid="fold-hello">
      <p className="lib-glass bg-[#0f1f33]/90 rounded-full px-4 py-2 text-[13.5px] shadow-2xl text-center max-w-[92%]">
        {kind === "book" ? "Held like a book: a page on each side. Swipe from the edge to turn." : "Hands-free: the page above, the controls here."}
      </p>
    </div>
  );
}

/* Flip half open on a table: the lower half becomes the controls, big enough for a thumb. */
function FoldDeck({ gap, label, n, name, canPrev, canNext, onPrev, onNext, onBack, onContents, onListen, onComment }) {
  const small = "h-11 px-4 rounded-full bg-white/[0.09] hover:bg-white/[0.16] text-[14px] flex items-center gap-2";
  return (
    <div className="flex-1 min-h-0 flex flex-col justify-center gap-4 px-5 pb-[max(12px,env(safe-area-inset-bottom))] border-t border-white/[0.06]" style={{ marginTop: gap }} data-testid="fold-deck">
      <div className="flex items-center justify-between gap-4">
        <button onClick={onPrev} disabled={!canPrev} aria-label="Previous page" className="w-16 h-16 rounded-full bg-white/[0.1] grid place-items-center disabled:opacity-30" data-testid="fold-prev"><ChevronLeft className="w-7 h-7" /></button>
        <div className="min-w-0 text-center">
          <p className="text-[15px] truncate">{name}</p>
          <p className="lib-cond text-[13px] text-white/60 tabular-nums">Page {label} of {n}</p>
        </div>
        <button onClick={onNext} disabled={!canNext} aria-label="Next page" className="w-16 h-16 rounded-full bg-white text-[color:var(--ink)] grid place-items-center disabled:opacity-30" data-testid="fold-next"><ChevronRight className="w-7 h-7" /></button>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {onListen && <button onClick={onListen} className={small} data-testid="fold-listen"><Headphones className="w-4 h-4" />Listen</button>}
        {onContents && <button onClick={onContents} className={small}><List className="w-4 h-4" />Contents</button>}
        {onComment && <button onClick={onComment} className={small}><MessageSquare className="w-4 h-4" />Comment</button>}
        <button onClick={onBack} className={small}><ArrowLeft className="w-4 h-4" />All issues</button>
      </div>
    </div>
  );
}

function Reader({ slug, lib, item, items, startPage, embed, onOpen, onBack, onPage, onShown, onSubscribe, subscribed, onShare, channel, sharedHead, onClearShared, highlight = null, reader = null, onNeedReader, onListen, talkAt = null, askOpen = false, onCloseAsk = () => {} }) {
  const desk = useDesk();
  const [noteOpen, setNoteOpen] = useState(false);
  const [talk, setTalk] = useState(null); // null | { draft, focus }: the comments were asked for
  const [sel, setSel] = useState(null); // words selected on the page: { page, run, quote, spot, done, kept }
  const comments = useComments(slug, embed ? null : item, desk.ok);
  const sig = useSignals(slug);
  const [book, setBook] = useState(null);
  const [page, setPage] = useState(0);
  const [portrait, setPortrait] = useState(false);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  zoomRef.current = zoom;
  const [sound, setSound] = useState(true);
  const [fs, setFs] = useState(false);
  const [thumbs, setThumbs] = useState(false);
  const [rect, setRect] = useState(null);
  const [seen, setSeen] = useState(() => new Set([0]));
  const [contents, setContents] = useState(false);
  const [sheet, setSheet] = useState(null);
  const [moving, setMoving] = useState(false); // a page is being turned or dragged
  const [turning, setTurning] = useState(false); // the same, without a corner lifting under the pointer
  const [readText, setReadText] = useState(false);
  const [returnTo, setReturnTo] = useState(null); // page to go back to after a jump from Contents
  const [lensOn, setLensOn] = useState(() => { try { return localStorage.getItem("fc_magnifier2") === "1"; } catch { return false; } });
  const fold = useFold();
  const book2 = fold?.kind === "book" && !embed; // Fold held like a book: the spread, spine on the hinge
  const desk2 = fold?.kind === "laptop" && !embed; // Flip half open: the page above, the controls below
  // On a wide screen comments sit beside the page: by themselves on pages that have any, unless
  // the reader closed them, and not at all on the others. Asking a question takes that place
  // while it is open; a comment being written keeps its place when the page is turned.
  const canDock = useMatch(`(min-width: ${WIDE}px)`) && !embed && !book2 && !desk2;
  const [railOff, setRailOff] = useState(() => { try { return sessionStorage.getItem("fc_rail") === "0"; } catch { return false; } });
  const inView = portrait || page === 0 ? [page] : [page, page + 1];
  const hasTalk = comments.comments.some((c) => !c.parent && !c.reel && inView.includes(c.page)) || desk.items.some((d) => d.kind === "note" && d.flipbook_id === item.flipbook_id && inView.includes(d.page));
  const [dirty, setDirty] = useState(false);
  const talkOn = !!talk && inView.includes(talk.page ?? page); // asked for on this page
  const docked = canDock && !askOpen && (talkOn || dirty || (hasTalk && !railOff));
  const [railUp, setRailUp] = useState(false); // stays a moment longer, to slide away
  const keepRail = (off) => { setRailOff(off); try { sessionStorage.setItem("fc_rail", off ? "0" : "1"); } catch { /* private mode */ } };
  const [placing, setPlacing] = useState(false); // Comment was pressed: the next click on the page says where it goes
  const stopPlacing = useCallback(() => { setPlacing(false); setSel(null); }, []);
  const place = () => { onCloseAsk(); setSel(null); setPlacing(true); if (!canDock) setTalk(null); };
  const startAt = (s) => { setPlacing(false); openTalk({ draft: { page: s.page, quote: s.quote, spot: s.spot, about: s.about || "" } }); setSel(s.quote ? { ...s, done: false, kept: true } : null); };
  const openTalk = (t) => { setPlacing(false); onCloseAsk(); keepRail(false); setTalk({ page, ...t }); };
  const closeRail = () => { setTalk(null); setDirty(false); if (hasTalk) keepRail(true); };
  const closeTalk = useCallback(() => setTalk(null), []);
  useEffect(() => { if (talkAt && talkAt.fid === item.flipbook_id) { onCloseAsk(); setTalk({ draft: null, focus: talkAt.c || "", page: talkAt.page }); } }, [talkAt, item.flipbook_id]); // eslint-disable-line react-hooks/exhaustive-deps
  // the book re-fits on every frame while the comments slide in or out
  useEffect(() => {
    if (docked) setRailUp(true);
    let raf = 0;
    const t0 = performance.now();
    const step = (t) => { window.dispatchEvent(new Event("lib-relayout")); if (t - t0 < 560) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    const gone = docked ? 0 : setTimeout(() => setRailUp(false), 520);
    return () => { cancelAnimationFrame(raf); clearTimeout(gone); };
  }, [docked]);
  useEffect(() => { const t = setTimeout(() => window.dispatchEvent(new Event("lib-relayout")), 0); return () => clearTimeout(t); }, [hasTalk]); // the strip on phones comes and goes
  useEffect(() => { const t = setTimeout(() => { flipRef.current?.update(); measure(); }, 80); return () => clearTimeout(t); }, [fold?.kind, fold?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const fine = typeof window !== "undefined" && window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;
  const wrapRef = useRef(null);
  const scrollRef = useRef(null);
  const flipRef = useRef(null);
  const rootRef = useRef(null);
  const soundRef = useRef(true);
  soundRef.current = sound;
  const pending = useRef(startPage);
  const shown = useRef(false);

  useEffect(() => {
    let live = true;
    setBook(null); setPage(0); setSeen(new Set([startPage || 0])); pending.current = startPage; shown.current = false;
    loadBook(item.flipbook_id).then((data) => {
      if (!live) return;
      setBook(data); setSound(false); // page-turn sound is opt-in for the library: most people read at work
      let tz = "";
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { /* old browsers */ }
      track(item.flipbook_id, { open: true, pages: [startPage || 0], source: embed ? "embed" : "link", tz, channel });
    }).catch(() => { toast.error("This issue couldn't be opened"); onShown?.(null); });
    // reading time, counted only while the page is actually visible
    const beat = setInterval(() => { if (document.visibilityState === "visible") track(item.flipbook_id, { seconds: 15 }); }, 15000);
    return () => { live = false; clearInterval(beat); };
  }, [item.flipbook_id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (startPage && book) { flipRef.current?.go(startPage); } }, [startPage]); // eslint-disable-line react-hooks/exhaustive-deps

  const measure = useCallback(() => { const r = flipRef.current?.rect(); setRect(r ? { ...r } : null); setPortrait(flipRef.current?.orientation() === "portrait"); }, []);
  useEffect(() => {
    const k = (e) => {
      if (/INPUT|TEXTAREA/.test(e.target.tagName)) return;
      if (e.key === "ArrowRight") flipRef.current?.next();
      if (e.key === "ArrowLeft") flipRef.current?.prev();
      if ((e.key === "c" || e.key === "C") && !e.metaKey && !e.ctrlKey) setContents(true);
      if (e.key === "Escape" && zoomRef.current > 1) setZoom(1);
    };
    const f = () => setFs(!!document.fullscreenElement);
    const r = () => setTimeout(() => { flipRef.current?.update(); measure(); }, 80);
    const live = () => { flipRef.current?.update(); measure(); };
    window.addEventListener("keydown", k); window.addEventListener("resize", r); window.addEventListener("lib-relayout", live); document.addEventListener("fullscreenchange", f);
    return () => { window.removeEventListener("keydown", k); window.removeEventListener("resize", r); window.removeEventListener("lib-relayout", live); document.removeEventListener("fullscreenchange", f); };
  }, [measure]);
  useEffect(() => { const t = setTimeout(() => { flipRef.current?.update(); measure(); }, 40); return () => clearTimeout(t); }, [zoom, fs, measure]);

  // Tell the page where the cover landed, once its image has painted, so the flying cover can hand over.
  const announce = useCallback(() => {
    if (shown.current || !onShown) return;
    const stage = rootRef.current?.querySelector("[data-testid=flipbook-stage]");
    const r = flipRef.current?.rect();
    if (!stage || !r) return;
    shown.current = true;
    const img = stage.querySelector("img");
    const done = () => {
      const s = stage.getBoundingClientRect();
      const x = flipRef.current?.orientation() === "portrait" || page !== 0 ? r.left : r.left + r.pageWidth;
      onShown({ left: s.left + x, top: s.top + r.top, width: r.pageWidth, height: r.height });
    };
    if (!img || img.complete) requestAnimationFrame(done);
    else { img.addEventListener("load", done, { once: true }); img.addEventListener("error", done, { once: true }); }
  }, [onShown, page]);

  const onFlip = useCallback((p, visible) => { setPage(p); setSeen((s0) => new Set([...s0, ...visible])); track(item.flipbook_id, { pages: visible }); setTimeout(measure, 30); }, [item.flipbook_id, measure]);
  const onTurnStart = useCallback(() => soundRef.current && playFlip(), []);
  const onReady = useCallback((o) => {
    setPortrait(o === "portrait");
    setTimeout(() => {
      if (pending.current) { const p = flipRef.current?.go(pending.current); if (p != null) setPage(p); pending.current = 0; }
      measure();
      announce();
      setSheet(flipRef.current?.blank?.() || null);
    }, 60);
  }, [measure, announce]);

  useEffect(() => { onPage?.(page); }, [page, onPage]);
  // pages that stay open a few seconds, not ones flipped past
  useEffect(() => {
    if (!book) return undefined;
    const open = (portrait || page === 0 ? [page] : [page, page + 1]).filter((p) => p > 0 && p < book.pages.length);
    if (!open.length) return undefined;
    const t = setTimeout(() => pulse(slug, open.map((p) => ({ flipbook_id: item.flipbook_id, page: p }))), 5000);
    return () => clearTimeout(t);
  }, [book, page, portrait, slug, item.flipbook_id]);
  // search terms marked on the pages the reader lands on
  useEffect(() => {
    if (!book || !highlight?.terms?.length) return undefined;
    let live = true;
    const pgs = [startPage, startPage + 1].filter((p) => p >= 0 && p < book.pages.length);
    const t = setTimeout(() => pgs.forEach((p) => loadPage(slug, item.flipbook_id, p).then((d) => live && paintHighlights(rootRef.current, p, d, highlight.terms)).catch(() => {})), 500);
    return () => { live = false; clearTimeout(t); };
  }, [book, highlight, startPage, slug, item.flipbook_id]);
  useEffect(() => () => rootRef.current?.querySelectorAll(".fc-hl").forEach((x) => x.remove()), [item.flipbook_id, highlight]);
  // the words of the pages in view and beside them, for the marks on them and for selecting text
  const [words, setWords] = useState({});
  useEffect(() => { setWords({}); setSel(null); }, [item.flipbook_id]);
  useEffect(() => {
    if (!book || embed) return undefined;
    let live = true;
    const t = setTimeout(() => [page, page + 1, page - 1, page + 2].filter((p) => p >= 0 && p < book.pages.length).forEach((p) => {
      loadPage(slug, item.flipbook_id, p).then((d) => live && setWords((x) => (x[p] ? x : { ...x, [p]: d }))).catch(() => {});
    }), 300);
    return () => { live = false; clearTimeout(t); };
  }, [book, page, slug, item.flipbook_id, embed]);
  // everything people wrote or marked on each page; the server only sends what this reader may see
  const marks = useMemo(() => {
    const by = {};
    const put = (p, m) => { (by[p] = by[p] || []).push(m); };
    desk.items.forEach((d) => {
      if (d.flipbook_id !== item.flipbook_id || (d.kind !== "note" && d.kind !== "highlight")) return;
      put(d.page, { id: d.id, quote: d.quote, spot: d.spot, tint: KIND.mine.tint, label: "Your note", own: true, plain: d.kind === "highlight" });
    });
    comments.comments.forEach((c) => { if (!c.parent && !c.reel) put(c.page, { id: c.id, quote: c.quote, spot: c.spot, about: c.about, tint: kindOf(c).tint, label: `${kindOf(c).label}, ${c.mine ? "you" : c.author_name}`, own: c.audience === "mine" }); });
    return by;
  }, [desk.items, comments.comments, item.flipbook_id]);
  usePageSelect({ stage: wrapRef, root: rootRef, flip: flipRef, book, pages: inView, data: words, off: turning || embed, sel, setSel, placing, onPlace: (s) => startAt(s) });
  useEffect(() => { setSel(null); }, [page]);
  const asked = !!talk?.draft?.quote;
  useEffect(() => { if (!asked) setSel((x) => (x?.kept ? null : x)); }, [asked]); // the passage stays marked while its comment is written
  // two-finger pinch zooms the page on touch screens; one finger still turns pages
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    let d0 = 0, z0 = 1;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const start = (e) => { if (e.touches.length === 2) { d0 = dist(e.touches); z0 = zoomRef.current; e.stopPropagation(); } };
    const move = (e) => { if (e.touches.length === 2 && d0) { e.preventDefault(); e.stopPropagation(); setZoom(Math.min(3, Math.max(1, Math.round(z0 * (dist(e.touches) / d0) * 20) / 20))); } };
    const end = (e) => { if (e.touches.length < 2) d0 = 0; };
    el.addEventListener("touchstart", start, { capture: true, passive: true });
    el.addEventListener("touchmove", move, { capture: true, passive: false });
    el.addEventListener("touchend", end, { capture: true });
    return () => { el.removeEventListener("touchstart", start, { capture: true }); el.removeEventListener("touchmove", move, { capture: true }); el.removeEventListener("touchend", end, { capture: true }); };
  }, [book]);
  useEffect(() => { if (returnTo != null && page === returnTo) setReturnTo(null); }, [page, returnTo]);
  // Laptop trackpad pinch (and Ctrl + scroll wheel) zooms the book, keeping the spot under
  // the pointer in place, instead of zooming the whole web page.
  const anchor = useRef(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return undefined;
    const wheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const z = zoomRef.current;
      const d = Math.max(-50, Math.min(50, e.deltaY)); // trackpads send small steps, mouse wheels big ones
      const next = Math.min(3, Math.max(1, Math.round(z * Math.exp(-d * 0.006) * 100) / 100));
      if (next === z) return;
      const b = el.getBoundingClientRect();
      const cx = e.clientX - b.left, cy = e.clientY - b.top;
      anchor.current = { fx: (el.scrollLeft + cx) / Math.max(el.scrollWidth, 1), fy: (el.scrollTop + cy) / Math.max(el.scrollHeight, 1), cx, cy };
      setZoom(next);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [book]);
  useLayoutEffect(() => {
    const el = scrollRef.current, a = anchor.current;
    if (!el || !a) return;
    anchor.current = null;
    el.scrollLeft = a.fx * el.scrollWidth - a.cx;
    el.scrollTop = a.fy * el.scrollHeight - a.cy;
  }, [zoom]);
  const idx = items.findIndex((i) => i.flipbook_id === item.flipbook_id);
  const next = items[idx + 1];
  if (!book) return <div className="h-full grid place-items-center"><Loader2 className="w-7 h-7 animate-spin text-white/40" /></div>;
  const n = book.pages.length;
  const label = portrait || page === 0 || page === n - 1 ? `${page + 1}` : `${page + 1}–${Math.min(page + 2, n)}`;
  const blankLeft = !portrait && rect && page === 0 && zoom === 1;
  const blankRight = !portrait && rect && page === n - 1 && n % 2 === 0 && zoom === 1;
  // The cover's own contents list repeats the linked index beside it, so it is painted over.
  const mask = item.cover_mask;
  const coverMask = !portrait && rect && page === 0 && zoom === 1 && mask?.cut > 0;
  const shownPages = inView.filter((p) => p < n);
  const pageSignal = shownPages.map((p) => sig.pages[`${item.flipbook_id}:${p}`]).sort((a, b) => (b === "trending") - (a === "trending")).find(Boolean);
  const atEnd = n > 1 && (portrait ? page >= n - 1 : page >= n - 2);
  const share = () => onShare(item, page);
  const commentOn = () => startAt(sel);
  const keepWords = () => { desk.add({ kind: "highlight", flipbook_id: item.flipbook_id, page: sel.page, quote: sel.quote, spot: sel.spot, title: headlineAt(item, sel.page)?.title || "" }, "Highlighted. It's on your desk too"); setSel(null); };
  const sent = () => setTalk((t) => t && { ...t, draft: null });
  const shareHead = (h) => onShare(item, h.page ?? page, h);
  const goTo = (p) => { const r = flipRef.current?.go(p); if (r != null) setPage(r); setTimeout(measure, 60); };
  const toggleFs = () => (document.fullscreenElement ? document.exitFullscreen() : rootRef.current.requestFullscreen?.());

  const view = (
    <div ref={rootRef} className={book2 || desk2 ? "lib fixed inset-0 z-[70] flex flex-col min-h-0 bg-[#0b1828] text-white" : "h-full flex flex-col min-h-0 relative"}
      data-testid="library-reader" data-fold={book2 ? "book" : desk2 ? "laptop" : undefined}>
      {(book2 || desk2) && <FoldHello kind={book2 ? "book" : "laptop"} top={desk2 ? fold.at + fold.gap + 14 : null} />}
      {book2 && (
        <>
          {/* the hinge is the spine: a soft crease where the pages meet */}
          <span aria-hidden="true" className="fc-spine pointer-events-none absolute top-0 bottom-0 z-[6]" style={{ left: fold.at - 14 + fold.gap / 2, width: 28 }} />
          <button onClick={onBack} className="absolute z-[8] left-3 top-[max(10px,env(safe-area-inset-top))] h-9 pl-2.5 pr-3.5 rounded-full lib-glass text-[13.5px] flex items-center gap-1.5" data-testid="fold-back"><ArrowLeft className="w-4 h-4" />All issues</button>
        </>
      )}
      {!embed && [page - 1, page, page + 1, page + 2].filter((p) => p >= 0 && p < n && (marks[p] || sel?.page === p)).map((p) => (
        <PageMarks key={`${book.id}-${p}`} root={rootRef.current} page={p} data={words[p]} marks={marks[p] || []} sel={sel} active={(talkOn && talk.focus) || ""} side={!portrait && p % 2 ? "left" : "right"}
          onOpen={(m) => openTalk({ draft: null, focus: comments.comments.some((c) => c.id === m.id) ? m.id : "" })} />
      ))}
      {placing && <PlaceHint count={docked ? 0 : comments.comments.filter((c) => !c.parent && !c.reel && inView.includes(c.page)).length} onRead={() => openTalk({ draft: null })} onCancel={stopPlacing}
        onWhole={() => startAt({ page: shownPages[0], quote: "", about: shownPages.length > 1 ? "These two pages" : "The whole page" })} />}
      {sel?.done && !turning && words[sel.page] && <SelectionBar root={rootRef.current} sel={sel} data={words[sel.page]} onComment={commentOn} onHighlight={keepWords} />}
      {noteOpen && <NoteBox key={`${item.flipbook_id}-${page}`} item={item} page={page} onClose={() => setNoteOpen(false)} />}
      {talkOn && !canDock && createPortal(<div className="lib fixed inset-0 z-[80] text-white" style={{ background: "transparent" }}><CommentsPanel slug={slug} lib={lib} item={item} pages={shownPages} comments={comments} draft={talk.draft} focus={talk.focus} onSent={sent} onPlace={place} onClose={closeTalk} /></div>, document.body)}
      {sharedHead && (
        <div className="absolute z-20 inset-x-0 mx-auto top-2 w-[min(640px,calc(100%-24px))] lib-swap" data-testid="shared-banner">
          <div className="lib-glass bg-[#0f1f33]/90 rounded-2xl pl-4 pr-2 py-2.5 flex items-center gap-3 shadow-2xl">
            <div className="min-w-0 flex-1">
              <p className="lib-cond text-[13px] text-[color:var(--mist)]">Shared with you</p>
              <p className="text-[14px] leading-snug truncate">{sharedHead.title}</p>
            </div>
            <button onClick={() => { goTo(0); onClearShared(); }} className="shrink-0 h-9 px-3.5 rounded-full bg-white text-[color:var(--ink)] text-[13px] font-medium" data-testid="shared-full">Read the whole issue</button>
            <button onClick={onClearShared} className="shrink-0 w-8 h-8 grid place-items-center rounded-full hover:bg-white/10 text-white/60" aria-label="Dismiss"><X className="w-4 h-4" /></button>
          </div>
        </div>
      )}
      {zoom > 1 && (
        <div className="absolute z-20 inset-x-0 top-2 flex justify-center pointer-events-none lib-swap"><div className="pointer-events-auto">
          <button onClick={() => setZoom(1)} className="h-9 pl-3 pr-4 rounded-full bg-[#0f1f33]/95 border border-white/15 shadow-2xl text-[13.5px] flex items-center gap-2 hover:bg-[#17304c]" data-testid="zoom-reset">
            <X className="w-4 h-4" />Back to full page<span className="lib-cond text-[11px] text-white/45 ml-1">{Math.round(zoom * 100)}% · Esc</span>
          </button>
        </div></div>
      )}
      <div ref={scrollRef} className={`${desk2 ? "shrink-0" : "flex-1"} min-h-0 ${zoom > 1 ? "overflow-auto lib-scroll" : "overflow-hidden"} flex`} style={desk2 ? { height: fold.at } : undefined}>
        <div className={`m-auto shrink-0 relative ${book2 ? "px-0 pt-14 pb-2" : desk2 ? "px-3 pt-[max(10px,env(safe-area-inset-top))] pb-3" : "p-3 sm:p-6"}`} style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}>
          <div ref={wrapRef} className={`relative w-full h-full ${fine && lensOn && zoom === 1 ? "fc-lens-on" : ""}`}>
            {fine && lensOn && <Magnifier wrapRef={wrapRef} flipRef={flipRef} book={book} page={page} portrait={portrait} moving={moving} zoom={zoom} />}
            <FlipBook key={book.id} ref={flipRef} book={book} accent="#9db8d4" onFlip={onFlip} onReady={onReady} onTurnStart={onTurnStart} onState={(st) => { setMoving(st !== "read"); setTurning(st === "flipping" || st === "user_fold"); }} />
            {/* What sits inside each cover is painted onto the sheet page-flip reveals while a
                page is lifted, so it is already there mid-turn, then stays put when the turn ends. */}
            {sheet && !portrait && createPortal(
              <div className="fc-blank-inner">
                <div className="fc-blank-left"><IssuePanel item={item} slug={slug} onGo={() => {}} onStart={() => {}} /></div>
                <div className="fc-blank-right"><NextPanel next={next} onOpen={() => {}} onBack={() => {}} onSubscribe={() => {}} subscribed={subscribed} /></div>
              </div>, sheet)}
            {blankLeft && (
              <div className={`absolute fc-inside fc-inside-left ${moving ? "z-0" : "z-[5]"}`} style={{ left: rect.left, top: rect.top, width: rect.pageWidth, height: rect.height }}>
                <IssuePanel item={item} lib={lib} slug={slug} onShareHead={shareHead} onGo={goTo} onStart={() => flipRef.current?.next()} />
              </div>
            )}
            {coverMask && (
              <div className={`absolute z-[4] fc-cover-mask pointer-events-none transition-opacity duration-300 ${moving ? "opacity-0" : "opacity-100"}`} aria-hidden="true" data-testid="cover-mask"
                style={{ left: rect.left + rect.pageWidth * 1.04, top: rect.top + rect.height * mask.cut, width: rect.pageWidth * 0.96 - 2, height: rect.height * (1 - mask.cut) - 2,
                  background: `linear-gradient(180deg, ${mask.top}, ${mask.mid} 55%, ${mask.bottom})` }}>
                <div className="absolute left-[11%] bottom-[7%] flex items-end gap-3 opacity-70"><BrandBars /><span className="lib-cond text-[13px] text-white/60">{n} pages</span></div>
              </div>
            )}
            {blankRight && (
              <div className={`absolute fc-inside fc-inside-right ${moving ? "z-0" : "z-[5]"}`} style={{ left: rect.left + rect.pageWidth, top: rect.top, width: rect.pageWidth, height: rect.height }}>
                <NextPanel next={next} onOpen={(it) => onOpen(it, 0)} onBack={onBack} onSubscribe={onSubscribe} subscribed={subscribed} />
              </div>
            )}
          </div>
        </div>
      </div>
      {desk2 && (
        <FoldDeck gap={fold.gap} label={label} n={n} name={issueName(item)} canPrev={page > 0} canNext={page < n - (portrait ? 1 : 2) || (page === 0 && n > 1)}
          onPrev={() => flipRef.current?.prev()} onNext={() => flipRef.current?.next()} onBack={onBack}
          onContents={item.toc?.length > 0 ? () => setContents(true) : null} onListen={item.audio ? () => onListen?.(item) : null}
          onComment={embed ? null : () => openTalk({ draft: null })} />
      )}
      {!desk2 && <>
      {!embed && !docked && !(canDock && askOpen) && <CommentStrip list={comments.comments} pages={shownPages} onOpen={(c) => openTalk({ draft: null, focus: c })} />}
      <div className="shrink-0 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 pt-1 pb-2 px-3">
        {returnTo != null && (
          <button onClick={() => { goTo(returnTo); setReturnTo(null); }} className="h-8 pl-2.5 pr-3.5 rounded-full lib-glass text-[13px] shrink-0 flex items-center gap-1.5 lib-swap" data-testid="reader-return"><ArrowLeft className="w-3.5 h-3.5" />Back to page {returnTo + 1}</button>
        )}
        <Barcode count={n} active={page} done={seen} onPick={(i) => { const r = flipRef.current?.go(i); if (r != null) setPage(r); setTimeout(measure, 60); }} labels={book.pages.map((_, i) => `Page ${i + 1}`)} height={16} />
        <UsefulButton key={item.flipbook_id} slug={slug} item={item} />
        <Signal kind={pageSignal} className="text-[13px] text-[color:var(--mist)] shrink-0" />
        {atEnd && !blankRight && (
          <button onClick={() => (next ? onOpen(next, 0) : onBack())} className="h-9 pl-1.5 pr-4 rounded-full lib-glass hover:bg-white/15 flex items-center gap-2.5 text-[13.5px] shrink-0 lib-swap" data-testid="end-next">
            {next ? <><img src={fileUrl(next.thumb)} alt="" className="h-6 rounded-[2px] shadow" /><span><span className="text-white/55">Next issue</span> {next.special ? next.kind : next.label}</span></> : <span className="pl-2">Back to all issues</span>}
          </button>
        )}
      </div>
      <div className="shrink-0 flex justify-center pb-4 pt-1">
        <ViewerToolbar label={`${label} / ${n}`} canPrev={page > 0} canNext={page < n - (portrait ? 1 : 2) || (page === 0 && n > 1)} onPrev={() => flipRef.current.prev()} onNext={() => flipRef.current.next()}
          zoom={zoom} onZoom={(d) => setZoom((z) => Math.min(3, Math.max(1, z + d)))} sound={sound} onSound={() => setSound((s) => !s)}
          fs={fs} onFs={toggleFs} onShare={share} onThumbs={() => setThumbs(true)} embed={false} accent="#204262"
          lead={item.toc?.length > 0 ? <><button onClick={() => setContents(true)} data-testid="reader-contents-btn" title="Contents (C)" className="shrink-0 h-9 pl-3 pr-3.5 rounded-full bg-white/10 hover:bg-white/20 text-slate-100 text-[13.5px] flex items-center gap-2 transition-colors"><ListTree className="w-4 h-4" />Contents</button><span className="w-px h-5 bg-white/10 mx-1 shrink-0" /></> : null}
          extras={<>
            {item.audio && <ToolbarButton onClick={() => onListen?.(item)} testid="reader-listen-btn" title={`Listen to the ${Math.max(1, Math.round(item.audio.duration / 60))}-minute audio briefing`}><Headphones className="w-4 h-4" /></ToolbarButton>}
            {!embed && (() => {
              const saved = deskFind(desk.items, "page", item.flipbook_id, page);
              const noted = deskFind(desk.items, "note", item.flipbook_id, page);
              const count = comments.comments.filter((c) => !c.parent && !c.reel && inView.includes(c.page)).length;
              return <>
                <ToolbarButton testid="reader-comments-btn" title={count ? `Comment on this page. ${count} so far` : "Comment on this page"} onClick={() => (placing ? stopPlacing() : place())}>
                  <span className="relative"><MessageSquare className="w-4 h-4" />{count > 0 && <span className="absolute -top-2 -right-2.5 min-w-[15px] h-[15px] px-0.5 rounded-full bg-[#9db8d4] text-[color:var(--ink)] text-[9.5px] font-semibold grid place-items-center">{count}</span>}</span>
                </ToolbarButton>
                <ToolbarButton testid="reader-save-btn" title={saved ? "Saved to your desk. Click to remove" : "Save this page to your desk"} onClick={() => {
                  if (!desk.ok) return desk.need("save");
                  if (saved) desk.remove(saved.id); else desk.add({ kind: "page", flipbook_id: item.flipbook_id, page, title: headlineAt(item, page)?.title || "" }, "Page saved to your desk");
                }}>{saved ? <BookmarkCheck className="w-4 h-4" style={{ color: "#9db8d4" }} /> : <Bookmark className="w-4 h-4" />}</ToolbarButton>
                <ToolbarButton testid="reader-note-btn" title={noted ? "Your note on this page" : "Add a private note to this page"} onClick={() => (desk.ok ? setNoteOpen((v) => !v) : desk.need("note"))}>
                  <StickyNote className="w-4 h-4" style={{ color: noted ? "#9db8d4" : undefined }} />
                </ToolbarButton>
              </>;
            })()}
            <ToolbarButton onClick={() => setReadText(true)} testid="reader-text-btn" title="Read as text"><AlignLeft className="w-4 h-4" /></ToolbarButton>
            <ToolbarButton testid="reader-download-btn" title={reader ? "Download PDF" : "Download PDF"} onClick={() => {
              const go = (r) => { const a = document.createElement("a"); a.href = `${API}/public/libraries/${slug}/pdf/${item.flipbook_id}?t=${encodeURIComponent(r.token)}`; a.rel = "noopener"; document.body.appendChild(a); a.click(); a.remove(); };
              if (reader) go(reader); else onNeedReader?.(go);
            }}><Download className="w-4 h-4" /></ToolbarButton>
            {fine && <ToolbarButton onClick={() => setLensOn((v) => { try { localStorage.setItem("fc_magnifier2", v ? "0" : "1"); } catch { /* private mode */ } return !v; })} testid="reader-lens-btn" title={lensOn ? "Reading magnifier on: move over the text to enlarge it. Click to turn off" : "Reading magnifier: enlarge the line under the pointer"}><SearchCheck className="w-4 h-4" style={{ color: lensOn ? "#9db8d4" : undefined }} /></ToolbarButton>}
          </>} />
      </div>
      </>}
      <Sheet open={contents} onOpenChange={setContents}>
        <SheetContent side={portrait ? "bottom" : "left"} className={`lib bg-[#0f1f33] border-white/10 text-white p-0 ${portrait ? "h-[75vh]" : "w-full sm:max-w-md"}`} data-testid="contents-sheet">
          <div className="h-full overflow-y-auto lib-scroll px-6 pt-8 pb-6">
            <IssuePanel item={item} lib={lib} slug={slug} onShareHead={(h) => { setContents(false); shareHead(h); }} onGo={(p) => { if (page > 0) setReturnTo(page); const r = flipRef.current?.go(p); if (r != null) setPage(r); setContents(false); setTimeout(measure, 60); }} onStart={() => { if (page > 0) setReturnTo(page); goTo(1); setContents(false); }} />
          </div>
        </SheetContent>
      </Sheet>
      {readText && (() => {
        const vis = portrait ? [page] : page === 0 ? [0] : [page, page + 1].filter((p) => p < n);
        return <ReadText slug={slug} item={item} pages={vis} side={portrait ? "bottom" : "right"} onClose={() => setReadText(false)}
          onComment={(p, quote) => { setReadText(false); openTalk({ draft: { page: p, quote } }); }}
          canPrev={page > 0} canNext={vis[vis.length - 1] < n - 1}
          onPrev={() => { flipRef.current?.prev(); }} onNext={() => { flipRef.current?.next(); }} />;
      })()}
      <Sheet open={thumbs} onOpenChange={setThumbs}>
        <SheetContent side="bottom" className="bg-[#0f1f33] border-white/10 max-h-[60vh] text-white">
          <SheetHeader><SheetTitle className="text-white font-normal">{item.label}, all pages</SheetTitle></SheetHeader>
          <div className="flex gap-3 overflow-x-auto lib-scroll py-4">
            {book.thumbs.map((t, i) => (
              <button key={t} onClick={() => { setPage(flipRef.current.go(i)); setThumbs(false); setTimeout(measure, 60); }} className={`shrink-0 w-24 rounded overflow-hidden ring-2 ${i === page ? "ring-[color:var(--mist)]" : "ring-transparent hover:ring-white/30"}`}>
                <img src={fileUrl(t)} alt="" className="w-full" /><span className="block lib-cond text-[11px] py-1 text-white/60">{i + 1}</span>
              </button>
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
  // in a fold pose the reader takes the whole screen, above the library's own header
  if (book2 || desk2) return createPortal(view, document.body);
  return (
    <div className="h-full min-h-0 flex">
      <div className="flex-1 min-w-0 h-full">{view}</div>
      <div className="lib-ask shrink-0 min-h-0 overflow-hidden" style={{ width: docked ? 372 : 0 }} aria-hidden={!docked}>
        {(docked || railUp) && <div className="w-[372px] h-full pt-5 pb-9 pr-5 lib-ask-inner" data-open={docked ? "1" : "0"} data-testid={docked ? "comments-docked" : undefined}>
          <CommentsPanel key={item.flipbook_id} docked slug={slug} lib={lib} item={item} pages={shownPages} comments={comments} draft={talkOn ? talk.draft : null} focus={(talkOn && talk.focus) || ""} onSent={sent} onPlace={place} onDirty={setDirty} onShow={(c) => setTalk({ draft: null, focus: c.id, page: c.page })} onClose={closeRail} />
        </div>}
      </div>
    </div>
  );
}

/* Left rail while reading: every issue, labelled, magnifying under the pointer
   like the Mac dock, with the full name shown beside the one you're on. */
/* ------------------------------------------------------------------ shelves
   A small round button in the corner. Hover (or tap) and the library's shelves fan
   out as a stack of cards, each topped by its latest cover. Pick one and it turns,
   drops into the stack under the button, and the library switches to that shelf. */
const SHELF_WORD = { monthly: "issue", special: "edition", articles: "article", presentations: "item" };
const shelfCount = (s) => `${s.count} ${SHELF_WORD[s.id] || "item"}${s.count === 1 ? "" : "s"}`;

function ShelfSwitcher({ shelves, current, items, onPick, dir = "up", className = "" }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(null);
  const timer = useRef(0);
  const pickTimer = useRef(0);
  const root = useRef(null);
  const cur = shelves.find((x) => x.id === current) || shelves[0];
  const cover = (id) => items.find((i) => i.shelf === id)?.thumb;
  // the current shelf sits on top of the stack; the others fan out behind it in order
  const order = [cur, ...shelves.filter((x) => x.id !== cur.id)];
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!root.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away); window.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); window.removeEventListener("keydown", esc); };
  }, [open]);
  useEffect(() => () => { clearTimeout(timer.current); clearTimeout(pickTimer.current); }, []);
  const enter = () => { clearTimeout(timer.current); if (window.matchMedia("(hover: hover)").matches) setOpen(true); };
  const leave = () => { if (picked) return; clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(false), 280); };
  const pick = (id) => {
    if (picked) return;
    if (id === cur.id) { setOpen(false); return; }
    setPicked(id);
    clearTimeout(timer.current);
    pickTimer.current = setTimeout(() => { setPicked(null); setOpen(false); onPick(id); }, reduceMotion() ? 0 : 430);
  };
  return (
    <div ref={root} className={`lib-shelfsw ${className}`} data-dir={dir} data-open={open ? "1" : "0"} onMouseEnter={enter} onMouseLeave={leave} data-testid="shelf-switcher">
      <button onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`Shelf: ${cur.name}. Show other shelves`} className="lib-shelfsw-btn" data-testid="shelf-button">
        <span className="lib-shelfsw-glyph" aria-hidden="true"><i /><i /><i /></span>
      </button>
      <div className="lib-shelfsw-fan" role="menu" aria-label="Shelves" style={{ "--n": order.length }}>
        {order.map((x, i) => (
          <button key={x.id} role="menuitemradio" aria-checked={x.id === cur.id} tabIndex={open ? 0 : -1} onClick={() => pick(x.id)}
            className={`lib-shelfcard ${x.id === cur.id ? "is-current" : ""} ${picked === x.id ? "is-picked" : picked ? "is-other" : ""}`}
            style={{ "--i": i, "--n": order.length, zIndex: picked === x.id ? 50 : order.length - i }} data-testid={`shelf-card-${x.id}`}>
            <span className="lib-shelfcard-cover">{cover(x.id) ? <img src={fileUrl(cover(x.id))} alt="" /> : null}</span>
            <span className="lib-shelfcard-text">
              <span className="block text-[14px] font-medium leading-tight">{x.name}</span>
              <span className="lib-cond block text-[12px] text-white/55 mt-0.5">{shelfCount(x)}{x.id === cur.id ? ", showing" : ""}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function DockRail({ items, current, onOpen, switcher = null }) {
  const ref = useRef(null);
  const [tip, setTip] = useState(null);
  const move = (e) => {
    if (reduceMotion()) return;
    ref.current?.querySelectorAll("[data-dock]").forEach((el) => {
      const r = el.getBoundingClientRect();
      const d = Math.abs(e.clientY - (r.top + r.height / 2));
      const s = 1 + Math.max(0, 1 - d / 140) * 0.45;
      el.style.transform = `scale(${s})`;
      el.style.marginBlock = `${(s - 1) * 30}px`;
    });
  };
  const leave = () => { setTip(null); ref.current?.querySelectorAll("[data-dock]").forEach((el) => { el.style.transform = ""; el.style.marginBlock = ""; }); };
  const show = (it, el) => { const r = el.getBoundingClientRect(); setTip({ it, top: r.top + r.height / 2 }); };
  useEffect(() => {
    // scroll only the rail itself; scrollIntoView would also scroll the page and hide the header
    const nav = ref.current, el = nav?.querySelector('[aria-current="true"]');
    if (nav && el) nav.scrollTo({ top: el.offsetTop - nav.clientHeight / 2 + el.offsetHeight / 2, behavior: reduceMotion() ? "auto" : "smooth" });
  }, [current]);
  return (
    <>
      {switcher && <div className="relative z-30 pt-4 pl-4 pb-1">{switcher}</div>}
      <nav ref={ref} onMouseMove={move} onMouseLeave={leave} onScroll={() => setTip(null)} className={`${switcher ? "h-[calc(100%-64px)]" : "h-full"} overflow-y-auto overflow-x-hidden lib-noscroll py-5 pl-4 pr-2 flex flex-col gap-3 items-start`} aria-label="All issues">
        {items.map((it) => {
          const on = it.flipbook_id === current;
          return (
            <button key={it.flipbook_id} data-dock onClick={() => onOpen(it, 0)} onMouseEnter={(e) => { show(it, e.currentTarget); prefetch(it); }} onFocus={(e) => show(it, e.currentTarget)} onBlur={() => setTip(null)}
              className={`lib-dock-item shrink-0 w-12 text-center group ${on ? "" : "opacity-75 hover:opacity-100"}`} aria-current={on ? "true" : undefined} aria-label={issueName(it)}>
              <img src={fileUrl(it.thumb)} alt="" className={`w-full block rounded-[2px] shadow-lg ring-2 ${on ? "ring-white" : "ring-transparent"}`} />
              <span className={`lib-cond block mt-1 text-[10.5px] leading-none whitespace-nowrap ${on ? "text-white" : "text-white/60"}`}>{shortLabel(it)}</span>
            </button>
          );
        })}
      </nav>
      {tip && createPortal(
        <div className="lib-tipwrap" style={{ left: 104, top: tip.top }} role="tooltip">
         <div className="lib lib-tip" style={{ background: "transparent" }}>
          <div className="lib-glass rounded-xl px-3.5 py-2 bg-[#0f1f33]/85 shadow-2xl">
            <div className="text-[15px] font-medium whitespace-nowrap">{tip.it.special ? tip.it.kind : tip.it.label}</div>
            <div className="lib-cond text-[12px] text-white/55 whitespace-nowrap">{tip.it.special ? tip.it.label : `${tip.it.page_count} pages`}{tip.it.toc?.length ? `, ${topicsOf(tip.it).slice(0, 3).join(", ")}` : ""}</div>
          </div>
         </div>
        </div>, document.body
      )}
    </>
  );
}

/* ------------------------------------------------------------------ add to home screen
   On phones, offer to save the library as an app icon. Android/Chrome gets a real
   one-tap install; iPhone needs Share > Add to Home Screen, so we show those steps. */
function InstallPrompt({ slug, lib, embed, ready = false, lift = false }) {
  const [deferred, setDeferred] = useState(null);
  const [show, setShow] = useState(false);
  const [done, setDone] = useState(false);
  const key = `flipcraft_install_${slug}`;
  const title = `${shortName(lib.brand?.name) ? shortName(lib.brand?.name) + " " : ""}${lib.title.split(" ").slice(-1)[0]}`;
  const mono = (shortName(lib.brand?.name) || lib.title.slice(0, 1)).slice(0, 3);
  const fill = /^#[0-9a-f]{6}$/i.test(lib.brand?.color || "") ? lib.brand.color : "#204262";
  useEffect(() => {
    const head = document.head;
    const add = (tag, attrs) => { const el = document.createElement(tag); Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v)); el.dataset.lib = "1"; head.appendChild(el); return el; };
    add("link", { rel: "manifest", href: `${API}/manifest/${slug}.webmanifest`, crossorigin: "anonymous" });
    add("link", { rel: "apple-touch-icon", href: `${API}/icon/${slug}/180.png` });
    // the tab icon: the firm's initials on its colour, which stays readable at 16 pixels
    const fs = mono.length >= 3 ? 26 : mono.length === 2 ? 32 : 40;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${fill}"/><text x="32" y="33" font-family="Arial,Helvetica,sans-serif" font-weight="700" font-size="${fs}" fill="#fff" text-anchor="middle" dominant-baseline="central" letter-spacing="-0.5">${mono.replace(/[<&>"]/g, "")}</text></svg>`;
    add("link", { rel: "icon", type: "image/svg+xml", href: `data:image/svg+xml,${encodeURIComponent(svg)}` });
    add("link", { rel: "alternate icon", type: "image/png", href: `${API}/icon/${slug}/192.png` });
    add("meta", { name: "apple-mobile-web-app-capable", content: "yes" });
    add("meta", { name: "mobile-web-app-capable", content: "yes" });
    add("meta", { name: "apple-mobile-web-app-title", content: title });
    add("meta", { name: "apple-mobile-web-app-status-bar-style", content: "black-translucent" });
    add("meta", { name: "theme-color", content: "#0a1626" });
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
    const onPrompt = (e) => { e.preventDefault(); setDeferred(e); };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", () => setDone(true));
    return () => { window.removeEventListener("beforeinstallprompt", onPrompt); head.querySelectorAll("[data-lib]").forEach((n) => n.remove()); };
  }, [slug, title, mono, fill]);
  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
    const phone = window.matchMedia("(max-width: 820px) and (pointer: coarse)").matches;
    let snoozed = false;
    try { snoozed = Number(localStorage.getItem(key) || 0) > Date.now(); } catch { /* private mode */ }
    // Never on a first visit before anything is read: only once a reader has finished an
    // issue, or comes back another day.
    const vk = `flipcraft_visits_${slug}`;
    let visits = 1;
    try {
      visits = Number(localStorage.getItem(vk) || 0);
      if (!sessionStorage.getItem(vk)) { visits += 1; localStorage.setItem(vk, String(visits)); sessionStorage.setItem(vk, "1"); }
    } catch { /* private mode */ }
    if (embed || standalone || !phone || snoozed || (visits < 2 && !ready)) return;
    const t = setTimeout(() => setShow(true), ready ? 1500 : 8000);
    return () => clearTimeout(t);
  }, [embed, key, slug, ready]);
  const later = () => { setShow(false); try { localStorage.setItem(key, String(Date.now() + 21 * 864e5)); } catch { /* private mode */ } };
  if (!show || done) return null;
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const install = async () => { deferred.prompt(); const r = await deferred.userChoice.catch(() => null); setDeferred(null); if (r?.outcome === "accepted") setDone(true); else later(); };
  const shareGlyph = <svg viewBox="0 0 24 24" className="inline w-[18px] h-[18px] -mt-1 mx-0.5 stroke-current fill-none" strokeWidth="1.8" aria-label="Share"><path d="M12 3v12M8 7l4-4 4 4M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1" /></svg>;
  return (
    <div className={`fixed inset-x-3 z-[70] lib-install ${lift ? "bottom-[76px]" : "bottom-3"}`} role="dialog" aria-label="Add to home screen" data-testid="install-prompt">
      <div className="lib-glass bg-[#0f1f33]/95 rounded-3xl p-4 shadow-2xl">
        <div className="flex items-center gap-3.5">
          <img src={`${API}/icon/${slug}/192.png`} alt="" className="w-12 h-12 rounded-[13px] shadow-lg shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-[15.5px] font-medium leading-tight">Add {lib.title} to your home screen</p>
            <p className="text-[13px] text-white/60 leading-snug mt-0.5">One tap to every issue, like an app.</p>
          </div>
          <button onClick={later} className="w-8 h-8 grid place-items-center rounded-full text-white/60 shrink-0 -mt-5" aria-label="Not now"><X className="w-4 h-4" /></button>
        </div>
        {deferred ? (
          <div className="mt-3.5 flex gap-2">
            <button onClick={later} className="flex-1 h-11 rounded-full bg-white/[0.08] text-[14.5px]">Not now</button>
            <button onClick={install} className="flex-1 h-11 rounded-full bg-white text-[color:var(--ink)] text-[14.5px] font-medium" data-testid="install-add">Add</button>
          </div>
        ) : (
          <p className="mt-3 rounded-2xl bg-black/25 px-3.5 py-3 text-[14px] text-white/85 leading-relaxed">
            {ios ? <>Tap {shareGlyph} <b className="font-medium">Share</b> {/CriOS/i.test(navigator.userAgent) ? "at the top" : "at the bottom of Safari"}, then <b className="font-medium">Add to Home Screen</b>.</>
              : <>Open your browser menu <b className="font-medium">⋮</b>, then tap <b className="font-medium">Add to Home screen</b>.</>}
          </p>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ page */
export default function Library({ embed = false }) {
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const [lib, setLib] = useState(null);
  const [error, setError] = useState("");
  const [waking, setWaking] = useState(false);
  const [hl, setHl] = useState(null); // search terms to mark on the page that opens
  const [reader, setReader] = useState(() => { const r = readReader(slug); setReaderToken(r?.token); return r; });
  const [gate, setGate] = useState(null); // { it, page, terms, then } waiting for name and email
  const [listen, setListen] = useState(null); // { it, autoplay }
  const [focus, setFocus] = useState(null);
  const [open, setOpen] = useState(null);
  const [startPage, setStartPage] = useState(0);
  const [searchSheet, setSearchSheet] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const [askMounted, setAskMounted] = useState(false);
  const phone = useIsMobile();
  const [spot, setSpot] = useState(null); // null | "open" | "closing"
  const [readPage, setReadPage] = useState(null);
  const [topic, setTopic] = useState("all");
  const [shelf, setShelf] = useState(() => params.get("shelf") || "");
  const [view, setViewState] = useState(() => (params.get("view") === "spots" ? "spots" : params.get("view") === "issues" || (params.get("shelf") && !params.get("issue")) ? "issues" : "home")); // home | spots | issues; a shelf link lands on Past issues
  const [spotsFrom, setSpotsFrom] = useState(0);
  const [spotsRun, setSpotsRun] = useState(0); // a new run of the Spots tab (tapping Spots again starts from the first)
  const spotsLast = useRef(0); // where the reader left Spots, so coming back resumes there
  const [readOnce, setReadOnce] = useState(false); // finished an issue this visit
  const [leaving, setLeaving] = useState(false);
  const [subOpen, setSubOpen] = useState(false); // false | "subscribe" | "credentials"
  const [shareOf, setShareOf] = useState(null); // null | { item, page, head }
  const [channel] = useState(() => channelOf(params.get("via"), embed));
  const [sharedH, setSharedH] = useState(() => { const v = parseInt(params.get("h"), 10); return Number.isFinite(v) ? v : null; });
  const [subscribed, setSubscribed] = useState(() => readSubscribed(slug));
  const [profile, setProfile] = useState(null);
  const [resetAsk, setResetAsk] = useState(() => !!(params.get("k") && params.get("reset"))); // arrived from "Forgot password"
  const [pwLater, setPwLater] = useState(false);
  const [tune, setTune] = useState(false); // choosing topics
  const [profileOpen, setProfileOpen] = useState(false);
  const [profileWant, setProfileWant] = useState(false); // just registered from "Your own edition": pick topics next
  useEffect(() => { if (profileWant && profile?.own) { setProfileWant(false); setProfileOpen(true); } }, [profileWant, profile]);
  const fromEmail = useRef(false);
  const [tourWant, setTourWant] = useState(false);
  const [tour, setTour] = useState(false);
  const [invite] = useState(() => ({ code: params.get("invite") || "", shared: params.get("s") || "", set: params.get("set") === "1" })); // an invitation, or the code of a shared item
  const [myInvites, setMyInvites] = useState(null);
  const [invitesOpen, setInvitesOpen] = useState(false);
  const [talkAt, setTalkAt] = useState(null); // the conversation a notification or the bell opened
  const signOut = useCallback(async () => {
    await pushOff(`/public/libraries/${slug}/push`);
    try { localStorage.removeItem(READER_KEY(slug)); localStorage.removeItem(SUB_KEY(slug)); } catch { /* private mode */ }
    setReaderToken(""); setReader(null); setProfile(null); setProfileOpen(false); setSubscribed(false);
    toast.success("Signed out on this device. Sign in again whenever you like.");
  }, [slug]);
  const remember = useCallback((r) => {
    try { localStorage.setItem(READER_KEY(slug), JSON.stringify(r)); } catch { /* private mode */ }
    setReaderToken(r.token); setReader(r);
  }, [slug]);
  // Their profile, asked for again by itself after a short failure (the server restarting, a weak signal).
  // meState: loading | ready | failed | ended (this device's sign-in no longer matches a reader).
  const [meState, setMeState] = useState("loading");
  const [meTry, setMeTry] = useState(0);
  const profileTap = useRef(false); // they tapped their initials before the profile was here
  useEffect(() => {
    if (!reader?.token) { setProfile(null); return; }
    let live = true, timer = 0;
    const load = (waits) => {
      setMeState("loading");
      publicApi.get(`/public/libraries/${slug}/me`, { timeout: 70000 }).then((r) => {
        if (!live) return;
        setProfile(r.data); setMeState("ready");
        if (profileTap.current) { profileTap.current = false; toast.dismiss("profile"); setProfileOpen(true); }
      }).catch((e) => {
        if (!live) return;
        setProfile(null);
        const ended = e?.response?.status === 401;
        if (!ended && waits.length) { timer = setTimeout(() => load(waits.slice(1)), waits[0]); return; }
        setMeState(ended ? "ended" : "failed");
        if (!profileTap.current) return;
        profileTap.current = false; toast.dismiss("profile");
        if (ended) setGate({ why: "again" }); else toast.error("Your profile couldn't be opened. Please check your connection and tap again.");
      });
    };
    load([3000, 8000]);
    return () => { live = false; clearTimeout(timer); };
  }, [reader?.token, slug, meTry]);
  const openProfile = () => {
    if (profile) { setProfileOpen(true); return; }
    if (meState === "ended") { setGate({ why: "again" }); return; }
    profileTap.current = true;
    toast.loading("Opening your profile…", { id: "profile" });
    if (meState === "failed") setMeTry((n) => n + 1);
  };
  const mine = useMemo(() => ({ industry: profile?.industry || "", words: profile?.words || [], topics: profile ? [...new Set([...(profile.interests || []), ...(profile.also || [])])] : [] }), [profile]);
  // my desk: theirs once this device has their own sign-in
  const [deskItems, setDeskItems] = useState([]);
  const [deskOpen, setDeskOpen] = useState(false);
  const [deskJoin, setDeskJoinWhy] = useState(false);
  const [joinGiven, setJoinGiven] = useState(null); // name and email already typed beside a prompt
  const setDeskJoin = useCallback((why, given = null) => { setDeskJoinWhy(why); setJoinGiven(given); }, []);
  const deskOk = !!(reader?.token && profile?.own);
  useEffect(() => {
    if (!deskOk) { setDeskItems([]); return; }
    publicApi.get(`/public/libraries/${slug}/desk`).then((r) => setDeskItems(r.data)).catch(() => {});
  }, [deskOk, slug]);
  useEffect(() => {
    if (!deskOk || !lib?.invite_only || lib.locked) { setMyInvites(null); return; }
    publicApi.get(`/public/libraries/${slug}/invites`).then((r) => setMyInvites(r.data)).catch(() => {});
  }, [deskOk, lib?.invite_only, lib?.locked, slug, invitesOpen, profileOpen]);
  const desk = useMemo(() => ({
    ok: deskOk, items: deskItems,
    open: () => (deskOk ? setDeskOpen(true) : setDeskJoin("desk")),
    known: { name: profile?.name || reader?.name || "", email: profile?.own && !profile?.has_password ? profile?.email || "" : "" },
    need: (why, given = null) => setDeskJoin(typeof why === "string" ? why : "desk", given),
    add: async (body, msg) => {
      if (!deskOk) { setDeskJoin(body?.kind === "answer" ? "save" : body?.kind === "highlight" ? "highlight" : "save"); return false; }
      try {
        const { data } = await publicApi.post(`/public/libraries/${slug}/desk`, body);
        setDeskItems((l) => [data, ...l.filter((d) => d.id !== data.id)]);
        if (msg) toast.success(msg, { action: { label: "Open desk", onClick: () => setDeskOpen(true) } });
        return true;
      } catch (e) { toast.error(errMsg(e)); return false; }
    },
    remove: async (id) => {
      setDeskItems((l) => l.filter((d) => d.id !== id));
      try { await publicApi.delete(`/public/libraries/${slug}/desk/${id}`); } catch (e) { toast.error(errMsg(e)); }
    },
    edit: async (id, note) => {
      setDeskItems((l) => l.map((d) => (d.id === id ? { ...d, note } : d)));
      try { await publicApi.put(`/public/libraries/${slug}/desk/${id}`, { note }); } catch (e) { toast.error(errMsg(e)); }
    },
  }), [deskOk, deskItems, slug, setDeskJoin, profile, reader]);
  const hero = useTilt(7);
  const mobile = useIsMobile();
  const focusTimer = useRef(0);
  const ghost = useRef(null);
  const browseRef = useRef(null);
  const latestRef = useRef(null);
  const stackY = useScrollOf(browseRef);

  useEffect(() => {
    // The free server sleeps when idle; the first visitor can wait up to a minute while it
    // wakes. Keep trying, and tell them what's happening, instead of showing an error.
    let live = true, tries = 0;
    // a colleague's notification: the comment may be SDU's own, so they sign in first
    if (params.get("team") && !getToken()) { window.location.replace(loginFor()); return undefined; }
    const slow = setTimeout(() => live && setWaking(true), 2500);
    const get = () => publicApi.get(`/public/libraries/${slug}`, { timeout: 70000, headers: staffHeaders() });
    // The firm's issue email can carry the reader's address (?e=). If the mailing tool filled
    // it in, the reader is recognised; if not, the library just opens as usual.
    const e = params.get("e");
    const k = params.get("k");
    if (e) fromEmail.current = true;
    if (e || k) setParams((p) => { p.delete("e"); p.delete("k"); p.delete("reset"); return p; }, { replace: true });
    // a desk link from another device, or from the sign-in email: always opens the desk
    const handed = k ? publicApi.post(`/public/libraries/${slug}/handoff`, { k }, { timeout: 70000 })
      .then(({ data }) => { if (data?.token && live) { remember({ token: data.token, name: data.name || "" }); setDeskOpen(true); } })
      .catch((err) => toast.error(errMsg(err))) : null;
    const linked = handed || (e && !getReaderToken())
      ? publicApi.post(`/public/libraries/${slug}/link`, { e }, { timeout: 70000 }).then(({ data }) => { if (data?.token && live) remember({ token: data.token, name: data.name || "" }); }).catch(() => {})
      : Promise.resolve();
    const attempt = () => get().catch((e) => {
      if (!live || e?.response?.status === 404 || ++tries > 4) throw e;
      return new Promise((r) => setTimeout(r, 4000)).then(attempt);
    });
    Promise.all([attempt(), linked]).then(([r]) => r).finally(() => clearTimeout(slow)).then((r) => {
      if (!live) return;
      r.data.items = r.data.items.map((i) => (undated(i) && !i.special ? { ...i, special: true, kind: i.kind || "Special edition" } : i));
      readAsStaff(r.data.invite_only);
      setLib(r.data);
      if (r.data.locked) { document.title = r.data.title + (r.data.brand.name ? ` | ${r.data.brand.name}` : ""); return; }
      if (invite.code || invite.shared) setParams((p) => { p.delete("invite"); p.delete("s"); p.delete("set"); return p; }, { replace: true });
      document.title = r.data.title + (r.data.brand.name ? ` | ${r.data.brand.name}` : "");
      const want = params.get("issue");
      const it = r.data.items.find((i) => i.flipbook_id === want);
      if (it && r.data.archive_gate && it.flipbook_id !== r.data.public_fid && !getReaderToken() && !r.data.invite_only) {
        if (params.get("team") && getToken()) { window.location.replace(`/libraries/${r.data.id}?tab=conversations&c=${encodeURIComponent(params.get("c") || "")}`); return; }
        setGate({ it, page: Math.max(0, (parseInt(params.get("page"), 10) || 1) - 1) });
      } else if (it) { if (params.get("listen") && it.audio) setListen({ it, autoplay: false }); setOpen(it); setShelf(it.shelf || "monthly"); setStartPage(Math.max(0, (parseInt(params.get("page"), 10) || 1) - 1));
        if (params.get("talk")) { setTalkAt({ fid: it.flipbook_id, page: Math.max(0, (parseInt(params.get("page"), 10) || 1) - 1), c: params.get("c") || "" }); setParams((p) => { p.delete("talk"); p.delete("c"); p.delete("team"); return p; }, { replace: true }); } }
    }).catch((e) => live && setError(e?.response?.status === 404 ? "This library isn't available. Check the link, or ask the publisher for a new one." : "The library couldn't be reached. Please check your connection and try again."));
    return () => { live = false; clearTimeout(slow); };
  }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps

  const all = useMemo(() => lib?.items || [], [lib]);
  const shelfList = useMemo(() => (lib?.shelves || []).filter((x) => x.count > 0), [lib]);
  const curShelf = shelfList.find((x) => x.id === shelf)?.id || shelfList[0]?.id || "monthly";
  const items = useMemo(() => (shelfList.length ? all.filter((i) => (i.shelf || "monthly") === curShelf) : all), [all, curShelf, shelfList.length]);
  const pickShelf = (id) => {
    setShelf(id); setTopic("all"); setFocus(null);
    setParams((p) => { if (id === shelfList[0]?.id) p.delete("shelf"); else p.set("shelf", id); return p; }, { replace: true });
    browseRef.current?.scrollTo({ top: 0, behavior: reduceMotion() ? "auto" : "smooth" });
  };
  const tuneIt = () => (reader && profile ? setProfileOpen(true) : setTune(true));
  const setView = (v) => {
    setViewState(v);
    if (v === "home") setFocus(null);
    setParams((p) => { if (v === "issues" || v === "spots") p.set("view", v); else p.delete("view"); return p; }, { replace: true });
    browseRef.current?.scrollTo({ top: 0, behavior: "auto" });
  };
  // This month is always the monthly issue: other shelves (special editions, articles) live
  // under Past issues, so coming home from one of them goes back to the monthly shelf.
  const homeShelf = shelfList[0]?.id;
  useEffect(() => {
    if ((view === "home" || view === "spots") && !open && homeShelf && curShelf !== homeShelf) pickShelf(homeShelf);
  }, [view, open, homeShelf, curShelf]); // eslint-disable-line react-hooks/exhaustive-deps
  const switcher = (dir, cls) => (shelfList.length > 1 ? <ShelfSwitcher key={curShelf} shelves={shelfList} current={curShelf} items={all} onPick={(id) => { pickShelf(id); if (open) { const first = all.find((i) => i.shelf === id); if (first) openIssue(first, 0); } }} dir={dir} className={cls} /> : null);
  const topics = useMemo(() => {
    const c = {};
    items.forEach((it) => topicsOf(it).forEach((t) => { c[t] = (c[t] || 0) + 1; }));
    const order = TOPIC_RULES.map(([t]) => t);
    return Object.entries(c).filter(([t, n]) => t !== "Special editions" && (n >= 2 || order.includes(t)))
      .sort((a, b) => {
        const ia = a[0] === "Special editions" ? 99 : order.indexOf(a[0]), ib = b[0] === "Special editions" ? 99 : order.indexOf(b[0]);
        return (ia < 0 ? 50 : ia) - (ib < 0 ? 50 : ib) || b[1] - a[1];
      });
  }, [items]);
  const shown = useMemo(() => (topic === "all" ? items : items.filter((it) => topicsOf(it).includes(topic))), [items, topic]);

  const [askAbout, setAskAbout] = useState(null); // the Spot an Ask conversation started from
  const openSpot = useCallback((a) => { setAskAbout(a && a.headline ? a : null); setSpot("open"); }, []);
  const closeSpot = useCallback(() => { setSpot((s) => (s ? "closing" : s)); setTimeout(() => setSpot((s) => (s === "closing" ? null : s)), 260); }, []);
  const toggleAsk = useCallback(() => {
    if (!open) return spot === "open" ? closeSpot() : openSpot();
    return isWide() ? setAskOpen((v) => !v) : setSearchSheet(true);
  }, [open, spot, openSpot, closeSpot]);
  useEffect(() => {
    const k = (e) => {
      if (e.key !== "/" || /INPUT|TEXTAREA/.test(document.activeElement?.tagName || "")) return;
      e.preventDefault();
      if (open && isWide()) {
        // straight into the search box: open the panel if needed, never close it
        const wasOpen = askOpen;
        setAskOpen(true);
        setTimeout(() => window.dispatchEvent(new Event("lib-ask-focus")), wasOpen ? 0 : 380);
      } else toggleAsk();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [toggleAsk, open, askOpen]);

  // The side panel slides; the book re-fits on every frame of the slide instead of jumping at the end.
  useEffect(() => {
    if (askOpen) setAskMounted(true);
    let raf = 0;
    const t0 = performance.now();
    const step = (t) => { window.dispatchEvent(new Event("lib-relayout")); if (t - t0 < 560) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step);
    const unmount = !askOpen ? setTimeout(() => setAskMounted(false), 520) : 0;
    return () => { cancelAnimationFrame(raf); clearTimeout(unmount); };
  }, [askOpen]);

  const latest = useMemo(() => items[0], [items]);
  // phone home as stacked panels; the issue card's height sets how soon the bar takes over
  const stack = PHONE_STACK && mobile && view === "home" && curShelf === "monthly" && !!latest;
  const cardH = latestRef.current?.offsetHeight || 260;
  const barP = stack ? Math.max(0, Math.min(1, (stackY - cardH * 0.55) / (cardH * 0.3))) : 0;
  const featured = focus || latest;
  useEffect(() => { prefetch(featured); }, [featured]);
  const shelves = useMemo(() => {
    // every shelf is laid out by year; anything without a date goes last
    const years = {};
    shown.forEach((i) => { const y = undated(i) ? "Other" : yearOf(i) || "Other"; (years[y] = years[y] || []).push(i); });
    return Object.entries(years).sort((a, b) => (a[0] === "Other") - (b[0] === "Other") || b[0].localeCompare(a[0]))
      .map(([y, list]) => ({ key: y, title: y === "Other" && Object.keys(years).length === 1 ? (shelfList.find((x) => x.id === curShelf)?.name || "All") : y, list }));
  }, [shown, shelfList, curShelf]);

  const pickTopic = (t) => {
    setTopic(t);
    const first = t === "all" ? null : items.find((it) => topicsOf(it).includes(t));
    if (first) setFocus(first);
    if (spot) closeSpot();
    setView("issues");
  };

  const onFocus = (it) => { clearTimeout(focusTimer.current); focusTimer.current = setTimeout(() => setFocus(it), 90); };
  const isLocked = (it) => !!(lib?.archive_gate && it && it.flipbook_id !== lib.public_fid && !reader && !lib.invite_only);
  // a whole-issue reading opens the book and turns its pages as it goes; a briefing just plays
  const listenTo = (it) => {
    if (!it?.audio) return;
    const go = () => { setListen({ it, autoplay: true }); if (it.audio.kind === "reading" && open?.flipbook_id !== it.flipbook_id) openIssue(it, it.audio.chapters?.[0]?.page || 0); };
    if (isLocked(it)) setGate({ it, page: 0, then: go }); else go();
  };
  const openIssue = (it, page = 0, terms = null) => {
    if (isLocked(it)) { setGate({ it, page, terms }); if (spot) setSpot(null); setSearchSheet(false); return; }
    setSharedH(null);
    setHl(Array.isArray(terms) && terms.length ? { fid: it.flipbook_id, page, terms, at: Date.now() } : null);
    if (it.shelf && it.shelf !== curShelf) setShelf(it.shelf);
    setOpen(it); setStartPage(page); setSearchSheet(false); setReadPage(page); setLeaving(false);
    // Ask stays beside the page only for someone who was already asking
    if (spot) { setSpot(null); if (isWide()) setAskOpen(true); }
    setParams((p) => { p.set("issue", it.flipbook_id); if (page) p.set("page", String(page + 1)); else p.delete("page"); return p; }, { replace: true });
  };

  /* Opening an issue: the page behind dims and the
     cover lifts out and grows to where the open book will sit. The reader mounts under
     it, and the cover only fades once the real page has painted in the same spot. */
  const fly = (it, el, page = 0) => {
    if (isLocked(it)) return openIssue(it, page);
    if (!el || reduceMotion()) return openIssue(it, page);
    prefetch(it);
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth, vh = window.innerHeight;
    const phone = vw < 768;
    const aspect = it.aspect || 0.707;
    let H = vh - 64 - 150, W = H * aspect;
    if (phone && W > vw - 32) { W = vw - 32; H = W / aspect; }
    const railL = phone ? 0 : 84;
    const mid = railL + (vw - railL) / 2;
    const left = phone ? (vw - W) / 2 : mid;
    const top = 64 + (vh - 64 - 110 - H) / 2;
    const g = document.createElement("div");
    g.className = "lib-ghost";
    Object.assign(g.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, backgroundImage: `url(${fileUrl(it.cover || it.thumb)})` });
    document.body.appendChild(g);
    const s = H / r.height;
    setLeaving(true);
    const anim = g.animate([
      { transform: "translate(0px, 0px) scale(1)", offset: 0 },
      { transform: `translate(${(left - r.left) * 0.5}px, ${(top - r.top) * 0.5 - 24}px) scale(${1 + (s - 1) * 0.55})`, offset: 0.5 },
      { transform: `translate(${left - r.left}px, ${top - r.top}px) scale(${s})`, offset: 1 },
    ], { duration: 680, easing: "cubic-bezier(0.32, 0.72, 0, 1)", fill: "forwards" });
    const cleanup = () => { if (ghost.current?.el === g) ghost.current = null; g.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, easing: "ease-out", fill: "forwards" }).onfinish = () => g.remove(); };
    ghost.current = { el: g, from: r, ready: false, target: null, cleanup };
    anim.onfinish = () => {
      openIssue(it, page);
      const cur = ghost.current;
      if (cur?.el === g) { cur.ready = true; if (cur.target) land(cur.target); }
    };
    setTimeout(() => { if (ghost.current?.el === g) cleanup(); }, 3200);
  };
  // Settle the flown cover exactly onto the rendered cover page, then dissolve it.
  const land = (to) => {
    const cur = ghost.current;
    if (!cur) return;
    if (!to) return cur.cleanup();
    if (!cur.ready) { cur.target = to; return; }
    const { el, from } = cur;
    const end = `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.height / from.height})`;
    const a = el.animate([{ transform: getComputedStyle(el).transform }, { transform: end }], { duration: 220, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" });
    a.onfinish = cur.cleanup;
  };
  const back = () => { setReadOnce(true); setOpen(null); setReadPage(null); setAskOpen(false); setLeaving(false); setParams((p) => { p.delete("issue"); p.delete("page"); return p; }, { replace: true }); };

  // the tour: once after registering, or the first time a signed-in reader sees their space,
  // but never straight off the issue email (they came to read, not to be shown round)
  useEffect(() => {
    if (reader?.token && profile && !fromEmail.current && !toured(slug)) setTourWant(true);
  }, [reader?.token, profile, slug]);
  const busyUi = !!(invitesOpen || open || gate || tune || deskJoin || deskOpen || profileOpen || spot || subOpen || shareOf);
  useEffect(() => {
    if (!tourWant || tour || busyUi || view !== "home") return undefined;
    // wait for the space to be on screen before starting
    let n = 0;
    // wait until the cards are on screen (the first write can take a minute), so the tour
    // never opens over a half-made page; if the reader has no space at all, start anyway
    const t = setInterval(() => {
      n++;
      const ready = findStop("space-front");
      const none = !findStop("space") && n > 10;
      if (ready || none || n > 225) { clearInterval(t); setTourWant(false); setTour(true); }
    }, 400);
    return () => clearInterval(t);
  }, [tourWant, tour, busyUi, view]);
  const endTour = useCallback(() => { setTour(false); try { localStorage.setItem(TOUR_KEY(slug), new Date().toISOString()); } catch { /* private mode */ } }, [slug]);
  const tabNow = spot ? "ask" : (deskOpen || deskJoin === "desk") ? "desk" : view;
  const swipe = useTabSwipe(mobile && !open && !spot && !!lib && !tour && !shareOf && !tune && !profileOpen, tabNow, (to) => {
    if (spot) closeSpot();
    if (to === "desk") { desk.open(); return; }
    setDeskOpen(false); if (deskJoin === "desk") setDeskJoin(false); setView(to);
  }, browseRef);
  const toSpots = (j = 0) => { setSpotsFrom(j); setSpotsRun((n) => n + 1); if (mobile) swipe.tapTo("spots"); else setView("spots"); };
  // a tab: tapping the one you're on takes you to its top (or back to the first Spot); Spots resumes where you left it
  const pickTab = (v) => {
    if (spot) closeSpot();
    if (v === view && !deskOpen && !spot) {
      if (v === "spots") { setSpotsFrom(0); setSpotsRun((n) => n + 1); spotsLast.current = 0; }
      else browseRef.current?.scrollTo({ top: 0, behavior: reduceMotion() ? "auto" : "smooth" });
      tick(6); return;
    }
    if (v === "spots") setSpotsFrom(spotsLast.current);
    if (mobile) swipe.tapTo(v); else setView(v);
  };
  if (error) return <div className="lib min-h-screen grid place-items-center px-6 text-center text-white/70">{error}</div>;
  if (!lib) return (
    <div className="lib min-h-screen grid place-items-center px-6 text-center" data-testid="library-loading">
      <div className="flex flex-col items-center">
        <Barcode count={9} active={4} height={22} className="lib-wake" />
        {waking && <p className="mt-6 text-[15px] text-white/70 lib-swap">Getting the library ready for you.</p>}
      </div>
    </div>
  );

  if (lib.locked || (invite.set && invite.code)) return (
    <InviteDoor slug={slug} lib={lib} firm={shortName(lib.brand.name) || lib.brand.name || "the firm"} reader={reader} profile={profile} code={invite.code} shared={invite.shared}
      onSignOut={signOut} onIn={(r) => { if (r) remember(r); const u = new URL(window.location.href); u.searchParams.delete("invite"); u.searchParams.delete("s"); u.searchParams.delete("set"); window.location.replace(u.toString()); }} />
  );

  const { brand } = lib;
  const ask = `Ask ${shortName(brand.name) || "the archive"}`;
  const logo = brand.logo ? <img src={fileUrl(brand.logo)} alt={brand.name || "Home"} className="h-6 sm:h-7 w-auto max-w-[140px] object-contain brightness-0 invert" /> : <BookOpen className="w-5 h-5" />;
  const backdrop = (open || featured)?.cover;

  return (
    <Mine.Provider value={mine}>
    <Desk.Provider value={desk}>
    <div className="lib relative h-screen w-full overflow-hidden flex flex-col" data-testid="library-root">
      {backdrop && <div key={backdrop} className="lib-backdrop lib-swap" style={{ backgroundImage: `url(${fileUrl(backdrop)})` }} aria-hidden="true" />}
      <div className="lib-veil" aria-hidden="true" />

      {/* header */}
      {/* Spots on a phone have the whole screen; the other tabs bring the header back */}
      <header className={`relative z-30 shrink-0 ${mobile && !open && view === "spots" && items.length > 0 ? "hidden" : ""}`}>
        <div className="lib-headrow h-16 px-4 sm:px-8 flex items-center gap-3 sm:gap-4">
          {brand.website ? <LeaveSite href={brand.website} name={shortName(brand.name) || "the firm"}>{logo}</LeaveSite> : <span className="shrink-0">{logo}</span>}
          <span className="w-px h-6 bg-white/20 shrink-0" aria-hidden="true" />
          <button onClick={back} className="text-[16px] sm:text-[17px] font-normal tracking-[-0.01em] truncate hover:text-white text-white/90 min-w-0" data-testid="library-title">{lib.title}</button>
          {shelfList.length > 1 && curShelf !== shelfList[0].id && <span className="hidden sm:inline text-[15px] text-white/50 truncate shrink-0 -ml-1" data-testid="shelf-name">/ {shelfList.find((x) => x.id === curShelf)?.name}</span>}

          {!open && items.length > 0 && !mobile && (
            <button onClick={toggleAsk} aria-expanded={!!spot} className={`lib-askpill mx-auto h-10 w-[min(440px,34vw)] rounded-full hidden lg:flex items-center gap-3 pl-4 pr-2 text-left transition-all duration-300 ${spot ? "opacity-0 scale-95 pointer-events-none" : "lib-glass hover:bg-white/[0.14]"}`} data-testid="ask-pill">
              <Search className="w-4 h-4 text-white/70 shrink-0" />
              <span className="text-[14.5px] text-white/60 truncate flex-1">{ask}: search every issue</span>
              <kbd className="lib-cond text-[11px] text-white/45 border border-white/15 rounded px-1.5 py-0.5">/</kbd>
            </button>
          )}

          <div className={`${!open && items.length > 0 && !mobile ? "ml-auto lg:ml-0" : "ml-auto"} flex items-center gap-2 shrink-0`}>
            {items.length > 1 && open && (
              <Barcode className="hidden lg:flex mr-2" count={items.length} height={20}
                active={items.findIndex((x) => x.flipbook_id === open.flipbook_id)}
                onPick={(i) => openIssue(items[i], 0)} labels={items.map(issueName)} />
            )}
            {open && <button onClick={back} className="h-9 px-3 sm:px-4 rounded-full text-[14px] text-white/80 hover:bg-white/10 flex items-center gap-2" data-testid="library-back"><ArrowLeft className="w-4 h-4" /><span className="hidden sm:inline">All issues</span></button>}
            {items.length > 0 && open && (
              <button onClick={toggleAsk} aria-expanded={askOpen || !!spot} className={`h-9 rounded-full flex items-center gap-2 transition-colors duration-300 ${askOpen ? "bg-white text-[color:var(--ink)] px-4" : "hover:bg-white/10 px-2.5 sm:px-4"}`} data-testid="ask-toggle">
                <Search className="w-4 h-4" /><span className="hidden sm:inline text-[14px]">{ask}</span>
              </button>
            )}
            {!embed && myInvites?.codes?.length > 0 && <InviteButton n={myInvites.codes.filter((c) => c.state === "open").length} onClick={() => setInvitesOpen(true)} />}
            {items.length > 0 && !embed && !reader && !lib.invite_only && (
              <button onClick={() => setGate({ why: "welcome" })} className="h-9 rounded-full flex items-center gap-2 text-[14px] px-2.5 sm:px-3.5 hover:bg-white/10 text-[color:var(--mist)]" title={`Register free: ${lib.archive_gate ? "every past issue, " : ""}your own edition, Ask and your desk`} data-testid="join-open">
                <UserPlus className="w-4 h-4" /><span className={mobile && !open ? "" : "hidden sm:inline"}>{mobile ? "Register" : "Register free"}</span>
              </button>
            )}
            {items.length > 0 && !embed && (reader || getToken()) && <ReaderBell slug={slug} items={all} reader={!!reader} onOpen={(it, p, c) => { if (c && isLocked(it) && getToken()) { window.location.assign(`/libraries/${lib.id}?tab=conversations&c=${c}`); return; } openIssue(it, p); if (c) setTalkAt({ fid: it.flipbook_id, page: p, c: c === true ? "" : c }); }} />}
            {items.length > 0 && !embed && reader && (
              <button onClick={openProfile} className={`h-9 rounded-full flex items-center gap-2 text-[14px] pl-1 pr-1 sm:pr-3.5 hover:bg-white/10 ${profileOpen ? "bg-white/10" : ""}`} title="Your profile: topics, industries and account" data-testid="profile-open">
                <ReaderMark name={profile?.name || reader?.name} look={profile?.look} size={30} />
                <span className="hidden sm:inline max-w-[110px] truncate">{(profile?.name || reader?.name || "Profile").split(" ")[0]}</span>
              </button>
            )}
            {items.length > 0 && !embed && open && (
              <button onClick={desk.open} className={`h-9 rounded-full flex items-center gap-2 text-[14px] px-2.5 sm:px-3.5 hover:bg-white/10 ${deskOpen ? "bg-white/10" : ""}`} title="Your saved pages, notes and answers" data-testid="desk-open">
                <NotebookPen className="w-4 h-4" /><span className="hidden sm:inline">My desk</span>{deskOk && deskItems.length > 0 && <span className="lib-cond text-[11.5px] min-w-[18px] h-[18px] px-1 rounded-full bg-[rgba(157,184,212,0.25)] text-white grid place-items-center">{deskItems.length}</span>}
              </button>
            )}
            {items.length > 0 && !mobile && (
              <button onClick={() => setSubOpen("subscribe")} className={`h-9 rounded-full flex items-center gap-2 text-[14px] transition-colors ${subscribed ? "px-3 text-white/70 hover:bg-white/10" : "px-3 sm:px-4 bg-white/[0.12] hover:bg-white/20 border border-white/15"}`} data-testid="subscribe-open">
                {subscribed ? <Check className="w-4 h-4" /> : <MailPlus className="w-4 h-4" />}<span className="hidden sm:inline">{subscribed ? "Subscribed" : "Subscribe"}</span>
              </button>
            )}
          </div>
        </div>
        {brand.stripe ? <div className="h-[8px] w-full opacity-40 brightness-0 invert" style={{ backgroundImage: `url(${fileUrl(brand.stripe)})`, backgroundRepeat: "repeat-x", backgroundSize: "auto 100%" }} aria-hidden="true" /> : <div className="h-px bg-white/10" />}
      </header>

      {/* body */}
      <div className={`relative z-10 flex-1 min-h-0 flex ${askOpen ? "xl:pr-6" : ""} ${listen ? "pb-[68px]" : ""} transition-[padding] duration-500`}>
        <div className="flex-1 min-w-0 min-h-0 grid">
          {items.length === 0 ? (
            <main className="min-h-0 grid place-items-center px-6 text-center" data-testid="library-empty">
              <div className="max-w-md lib-swap">
                <p className="text-[15px] text-white/55">{lib.title}</p>
                <h1 className="mt-2 text-[clamp(32px,4vw,48px)] font-light leading-tight tracking-[-0.02em]">No issues published yet</h1>
                <p className="mt-4 text-[15px] text-white/60 leading-relaxed">Issues appear here as soon as they're added to this library.</p>
              </div>
            </main>
          ) : !open && mobile ? (
            <main ref={browseRef} className={`min-h-0 ${view === "spots" ? "overflow-hidden" : "overflow-y-auto pb-24"} lib-noscroll transition-opacity duration-300 ${leaving ? "opacity-0" : ""}`} data-testid="library-mobile">
              {view === "spots" ? (
                <div key="spots" className="h-full" style={{ paddingBottom: "calc(57px + env(safe-area-inset-bottom))" }}>
                  <div className="relative h-full">
                    <SpotsTab key={spotsRun} slug={slug} lib={lib} items={items} profile={profile} who={reader?.token || ""} start={spotsFrom} onAt={(j) => { spotsLast.current = j; }} onOpen={(x, p) => openIssue(x, p)} onAsk={openSpot} onJoin={() => desk.need("lens")} onTune={tuneIt}
                      onSide={(dir) => { const i = TAB_ORDER.indexOf("spots") + (dir === "left" ? 1 : -1); if (TAB_ORDER[i]) swipe.slideTo(TAB_ORDER[i], dir); }} />
                  </div>
                </div>
              ) : view === "home" ? (
                <div key="home" className={`lib-swap ${stack ? "relative" : ""}`}>
                  {stack && <IssueBar item={latest} p={barP} shelf={curShelf} onRead={(el) => fly(latest, el)} onListen={() => listenTo(latest)} />}
                  <div ref={latestRef} style={stack ? { transform: `scale(${(1 - 0.08 * barP).toFixed(3)})`, opacity: (1 - barP).toFixed(2), transformOrigin: "50% 0" } : undefined}>
                  <LatestCard item={latest} latest={latest} shelf={curShelf} locked={isLocked(latest)}
                    onRead={(el) => fly(latest, el)} onShare={() => setShareOf({ item: latest, page: 0 })}
                    onListen={() => listenTo(latest)} />
                  </div>
                  {curShelf === "monthly" && <TodayDeck slug={slug} lib={lib} items={items} profile={profile} who={reader?.token || ""} onJoin={() => desk.need("lens")} onOpen={(x, p) => openIssue(x, p)} onTune={tuneIt} onAsk={openSpot} onSpots={toSpots} compact />}
                  {upcoming(latest).length > 0 && <div className="px-4 pt-6"><DatesToAct lib={lib} item={latest} slug={slug} compact max={3} /></div>}
                  {careersOf(lib) && <div className="px-4 pt-8"><a href={careersOf(lib)} target="_blank" rel="noopener noreferrer" className="block rounded-2xl border border-white/10 px-4 py-3.5 text-[14px] text-white/65 hover:text-white" data-testid="careers-link">Enjoy how {shortName(brand.name) || "we"} {shortName(brand.name) ? "thinks" : "think"}? <span className="text-[color:var(--mist)]">Careers at {shortName(brand.name) || "the firm"} →</span></a></div>}
                </div>
              ) : (
                <div key="issues" className="lib-swap">
                  <ShelfTabs shelves={shelfList} current={curShelf} onPick={pickShelf} className="px-4 pt-4" />
                  <TopicBar topics={topics} topic={topic} onTopic={pickTopic} total={items.length} className="px-4 pt-4" />
                  <IssueGrid slug={slug} key={`${curShelf}-${topic}`} rows={shelves} locked={isLocked} featured={null} onFocus={() => {}} onOpen={(x, el) => fly(x, el)} compact pinAt={PHONE_STACK ? 0 : null} />
                </div>
              )}
            </main>
          ) : !open ? (
            <main ref={browseRef} className={`min-h-0 overflow-y-auto lib-scroll transition-[opacity,filter] duration-300 ${leaving ? "opacity-0 blur-[2px]" : ""}`} data-testid="library-browse">
              <ViewTabs view={view} askLabel={ask} deskCount={deskOk ? deskItems.length : 0} onView={pickTab} onAsk={openSpot} onDesk={desk.open}>
                {view === "issues" && (
                  <div className="pt-3 pb-3 space-y-3">
                    <ShelfTabs shelves={shelfList} current={curShelf} onPick={pickShelf} className="px-4 sm:px-8 lg:px-12" />
                    <TopicBar topics={topics} topic={topic} onTopic={pickTopic} total={items.length} className="px-4 sm:px-8 lg:px-12" />
                  </div>
                )}
              </ViewTabs>
              {view === "home" ? (
              <div className={curShelf === "monthly" ? "md:grid md:grid-cols-2 md:gap-6 lg:gap-8 md:pr-8 lg:pr-12" : ""} data-testid="home-view">
              <div className="min-w-0">
              {/* hero: the one bold moment. Laptop: words beside the cover. Tablet: cover above, in its own column. */}
              <section className={`px-4 sm:px-8 lg:px-12 pt-6 pb-8 grid gap-8 items-center [--hero-w:clamp(150px,14vw,250px)] xl:[--hero-w:clamp(200px,min(19.5vw,46vh),400px)] ${curShelf === "monthly" ? "xl:pr-0 xl:grid-cols-[minmax(0,1fr)_auto] xl:gap-9" : "md:grid-cols-[minmax(0,1fr)_auto] md:gap-10"}`} {...hero.bind}>
                <div key={featured?.flipbook_id} className={`lib-swap max-w-xl order-2 ${curShelf === "monthly" ? "xl:order-1" : "md:order-1"}`}>
                  <p className="text-[15px] text-white/60">{featured?.special ? featured.kind : featured?.flipbook_id === latest?.flipbook_id ? "Latest issue" : "From the archive"}</p>
                  <h1 className="mt-2 leading-[0.92] tracking-[-0.035em]">
                    {undated(featured) || curShelf === "articles" || curShelf === "presentations" ? <>
                      <span className="block text-[clamp(36px,4.6vw,64px)] font-light leading-[1.05] tracking-[-0.02em]">{featured.label}</span>
                      {!undated(featured) && <span className="block mt-3 text-[clamp(18px,1.8vw,24px)] font-light tracking-normal text-[color:var(--mist)]">{new Date(featured.date + "-01T00:00:00").toLocaleDateString("en-GB", { month: "long", year: "numeric" })}</span>}</> : <>
                    <span className="block text-[52px] xl:text-[clamp(50px,4vw,84px)] font-light">{monthOf(featured)}</span>
                    <span className="block text-[28px] xl:text-[clamp(26px,2.2vw,42px)] font-light text-[color:var(--mist)]">{yearOf(featured)}</span></>}
                  </h1>
                  {featured?.toc?.length > 0 && (
                    <div className="mt-5 xl:mt-7 space-y-3">
                      <div className="flex flex-wrap gap-2">
                        {topicsOf(featured).filter((t) => t !== "Special editions").map((t) => (
                          <button key={t} onClick={() => pickTopic(t)} title={`Show every issue covering ${t}`} className={`lib-cond h-7 px-3 rounded-full border text-[13px] inline-flex items-center transition-colors ${topic === t ? "bg-white text-[color:var(--ink)] border-white" : "bg-white/[0.08] border-white/10 text-white/80 hover:bg-white/[0.18] hover:text-white"}`}>{t}</button>
                        ))}
                      </div>
                      <ul className="space-y-1.5 text-[15px] text-white/75 leading-snug max-w-lg">
                        {heroHeads(featured).map((h, i) => <li key={i} className="line-clamp-1">{h.title}</li>)}
                      </ul>
                    </div>
                  )}
                  {upcoming(featured).length > 0 && <div className="mt-6 max-w-lg"><DatesToAct lib={lib} item={featured} slug={slug} max={3} /></div>}
                  <div className="mt-6 xl:mt-8 flex flex-wrap items-center gap-x-4 gap-y-3">
                    <button onClick={() => fly(featured, hero.target.current)} className="h-12 px-7 shrink-0 whitespace-nowrap rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium hover:bg-[color:var(--paper)] active:scale-[0.98] transition" data-testid="library-read">{curShelf === "articles" ? "Read article" : curShelf === "presentations" ? "Open" : featured?.special ? "Read edition" : `Read ${monthOf(featured)}`}</button>
                    {featured?.audio && <button onClick={() => listenTo(featured)} className="h-12 pl-4 pr-5 shrink-0 whitespace-nowrap rounded-full lib-glass flex items-center gap-2 hover:bg-white/15 transition-colors text-[14.5px]" data-testid="hero-listen"><Headphones className="w-[18px] h-[18px]" />Listen<span className="lib-cond text-[12.5px] text-white/55">{Math.max(1, Math.round(featured.audio.duration / 60))} min</span></button>}
                    <button onClick={() => setShareOf({ item: featured, page: 0 })} className="h-12 w-12 shrink-0 rounded-full lib-glass grid place-items-center hover:bg-white/15 transition-colors" aria-label={`Share ${issueName(featured)}`} title="Share" data-testid="hero-share"><Share2 className="w-[18px] h-[18px]" /></button>
                    <span className="lib-cond text-[13px] text-white/50 whitespace-nowrap">{featured?.page_count} pages{isLocked(featured) ? ", free with your email" : ""}</span>
                  </div>
                </div>
                <div className={`lib-tilt order-1 justify-self-center lib-enter ${curShelf === "monthly" ? "xl:order-2 xl:justify-self-end" : "md:order-2 md:justify-self-end"}`}>
                  <button onClick={(e) => fly(featured, e.currentTarget.querySelector(".lib-cover"))} aria-label={`Open ${featured?.label}`} className="block focus:outline-none">
                    <Cover key={featured?.flipbook_id} src={featured?.cover} aspect={featured?.aspect} width="var(--hero-w)" coverRef={hero.target} eager />
                  </button>
                </div>
              </section>
              {curShelf === "monthly" && (
                <footer className="hidden md:flex px-8 lg:px-12 pb-10 xl:pb-4 xl:fixed xl:z-10 xl:bottom-0 xl:left-0 xl:w-[46vw] flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-white/45" data-testid="home-footer">
                {brand.footer && <span>{brand.footer}</span>}
                {brand.website && <a href={brand.website} target="_blank" rel="noopener noreferrer" className="hover:text-white">{brand.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a>}
                {!subscribed && <button onClick={() => setSubOpen("subscribe")} className="hover:text-white underline-offset-4 hover:underline">Subscribe to updates</button>}
                {lib.offer_credentials && <button onClick={() => setSubOpen("credentials")} className="hover:text-white underline-offset-4 hover:underline" data-testid="request-credentials">Request {shortName(brand.name) || "our"} credentials</button>}
                <button onClick={() => setShareOf({ item: null, page: 0 })} className="hover:text-white underline-offset-4 hover:underline">Share this library</button>
                {careersOf(lib) && <a href={careersOf(lib)} target="_blank" rel="noopener noreferrer" className="hover:text-white underline-offset-4 hover:underline" data-testid="careers-link">Careers at {shortName(brand.name) || "the firm"}</a>}
              </footer>
              )}
              </div>
              {curShelf === "monthly" && (
                <aside className="min-w-0 px-4 sm:px-8 md:px-0 pb-8 md:pt-8 md:sticky md:top-14 md:self-start lg:pt-4 lg:top-12" data-testid="deck-side">
                  <TodayDeck slug={slug} lib={lib} items={items} profile={profile} who={reader?.token || ""} onJoin={() => desk.need("lens")} onOpen={(x, p) => openIssue(x, p)} onTune={tuneIt} onAsk={openSpot} onSpots={toSpots} narrow />
                </aside>
              )}
              </div>
              ) : view === "spots" ? (
                <div className="relative h-[calc(100dvh-122px)] min-h-[520px]" data-testid="spots-view">
                  <SpotsTab key={spotsRun} slug={slug} lib={lib} items={items} profile={profile} who={reader?.token || ""} start={spotsFrom} onAt={(j) => { spotsLast.current = j; }} onOpen={(x, p) => openIssue(x, p)} onAsk={openSpot} onJoin={() => desk.need("lens")} onTune={tuneIt} />
                </div>
              ) : (
                <IssueGrid slug={slug} key={`${curShelf}-${topic}`} rows={shelves} locked={isLocked} featured={featured} onFocus={onFocus} onOpen={(x, el) => fly(x, el)} />
              )}

              <footer className={`px-4 sm:px-8 lg:px-12 pb-10 pt-2 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-white/45 ${view === "home" && curShelf === "monthly" ? "md:hidden" : ""} ${view === "spots" ? "hidden" : ""}`}>
                {brand.footer && <span>{brand.footer}</span>}
                {brand.website && <a href={brand.website} target="_blank" rel="noopener noreferrer" className="hover:text-white">{brand.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</a>}
                {!subscribed && <button onClick={() => setSubOpen("subscribe")} className="hover:text-white underline-offset-4 hover:underline">Subscribe to updates</button>}
                {lib.offer_credentials && <button onClick={() => setSubOpen("credentials")} className="hover:text-white underline-offset-4 hover:underline" data-testid="request-credentials">Request {shortName(brand.name) || "our"} credentials</button>}
                <button onClick={() => setShareOf({ item: null, page: 0 })} className="hover:text-white underline-offset-4 hover:underline">Share this library</button>
                {careersOf(lib) && <a href={careersOf(lib)} target="_blank" rel="noopener noreferrer" className="hover:text-white underline-offset-4 hover:underline" data-testid="careers-link">Careers at {shortName(brand.name) || "the firm"}</a>}
              </footer>
            </main>
          ) : (
            <main className="min-h-0 grid grid-cols-1 md:grid-cols-[84px_minmax(0,1fr)]" data-testid="library-reading">
              <div className="hidden md:block min-h-0 border-r border-white/[0.06]"><DockRail items={items} current={open.flipbook_id} onOpen={openIssue} switcher={switcher("down", "")} /></div>
              <Reader slug={slug} talkAt={talkAt} askOpen={askOpen} onCloseAsk={() => setAskOpen(false)} item={open} items={items} startPage={startPage} embed={embed} onOpen={openIssue} onBack={back} onPage={setReadPage}
                onShown={land} onSubscribe={() => setSubOpen("subscribe")} subscribed={subscribed} onShare={(it, p, head) => setShareOf({ item: it, page: p, head: head || null })}
                lib={lib} channel={channel} onListen={(it) => listenTo(it)} reader={reader} onNeedReader={(then) => setGate({ it: open, page: readPage || 0, then, why: "pdf" })} highlight={hl && hl.fid === open.flipbook_id ? hl : null} sharedHead={sharedH != null && open ? flatHeads(open)[sharedH] || null : null}
                onClearShared={() => { setSharedH(null); setParams((p) => { p.delete("h"); p.delete("via"); return p; }, { replace: true }); }} />
            </main>
          )}
        </div>
        {items.length > 0 && (
          <div className="hidden xl:block min-h-0 py-6 overflow-hidden lib-ask shrink-0" style={{ width: askOpen ? 384 : 0 }} aria-hidden={!askOpen}>
            <div className="w-[360px] ml-6 h-full lib-ask-inner" data-open={askOpen ? "1" : "0"}>
              {askMounted && <SearchPanel slug={slug} lib={lib} current={open} readPage={readPage} onOpen={openIssue} onClose={() => setAskOpen(false)} autoFocus={false} />}
            </div>
          </div>
        )}
      </div>

      {open && <BrandBars className="hidden md:block absolute right-6 bottom-3 z-20" />}

      {spot && !open && (phone && lib.ask_ai
        ? <AskChat slug={slug} lib={lib} about={askAbout} onClearAbout={() => setAskAbout(null)} onOpen={(it, p, t) => openIssue(it, p, t)} onClose={() => setSpot(null)} />
        : <Spotlight slug={slug} lib={lib} topics={topics} closing={spot === "closing"} about={askAbout} onClearAbout={() => setAskAbout(null)} onOpen={(it, p, t) => openIssue(it, p, t)} onTopic={pickTopic} onClose={closeSpot} />)}

      {searchSheet && (
        <div className="xl:hidden fixed inset-0 z-50 bg-[#0a1626]/80 backdrop-blur-sm p-3 sm:p-6 lib-spot-in" role="dialog" aria-modal="true">
          <div className="h-full max-w-lg ml-auto"><SearchPanel slug={slug} lib={lib} current={open} readPage={readPage} onOpen={openIssue} onClose={() => setSearchSheet(false)} autoFocus /></div>
        </div>
      )}

      {listen && <AudioBar key={listen.it.flipbook_id} item={listen.it} autoplay={listen.autoplay} onClose={() => setListen(null)} firm={lib.brand?.name || ""}
        follow={open?.flipbook_id === listen.it.flipbook_id} page={open?.flipbook_id === listen.it.flipbook_id ? readPage : null}
        onChapter={(p) => { if (open?.flipbook_id === listen.it.flipbook_id) { setStartPage(p); } else openIssue(listen.it, p); }} />}
      {gate && <DeskJoin slug={slug} lib={lib} reason={gate.why || "issue"} item={gate.why === "welcome" ? null : gate.it} name={profile?.name || ""} email={profile?.own && !profile?.has_password ? profile?.email || "" : ""} onClose={() => setGate(null)} onDone={(r, news, joined) => {
        remember(r); if (news) setSubscribed(true); if (joined && !toured(slug)) setTourWant(true);
        const g = gate; setGate(null);
        if (g.why === "again" && !joined) setProfileWant(true);
        if (g.then) g.then(r); else if (g.it) setTimeout(() => { setSharedH(null); setOpen(g.it); setStartPage(g.page || 0); setReadPage(g.page || 0); if (g.it.shelf && g.it.shelf !== curShelf) setShelf(g.it.shelf); setParams((p) => { p.set("issue", g.it.flipbook_id); if (g.page) p.set("page", String(g.page + 1)); else p.delete("page"); return p; }, { replace: true }); }, 0);
      }} />}
      {subOpen && <SubscribeDialog slug={slug} lib={lib} topics={topics} issue={open} credentials={subOpen === "credentials"} onClose={() => setSubOpen(false)} onDone={(r) => { setSubscribed(true); if (r && !reader) remember(r); }} />}
      <InstallPrompt slug={slug} lib={lib} embed={embed} ready={readOnce} lift={mobile && !open} />
      {mobile && !open && !profileOpen && items.length > 0 && (
        <BottomBar view={view} askOn={!!spot} deskOn={deskOpen || deskJoin === "desk"} deskCount={deskOk ? deskItems.length : 0} lift={!!listen}
          onView={pickTab} onAsk={() => (spot ? closeSpot() : openSpot())} onDesk={() => { if (spot) closeSpot(); swipe.tapTo("desk"); }} />
      )}
      {mobile && !open && !spot && !deskOpen && !invitesOpen && !profileOpen && view !== "spots" && items.length > 0 && <AskBubble firm={shortName(lib.brand?.name) || "SDU"} lift={!!listen} onAsk={openSpot} />}
      {shareOf && <ShareSheet slug={slug} lib={lib} item={shareOf.item} page={shareOf.page} head={shareOf.head} onClose={() => setShareOf(null)} />}
      {tune && (reader
        ? <PrefsDialog slug={slug} lib={lib} topics={topics} profile={profile} onClose={() => setTune(false)} onSaved={setProfile} />
        : <DeskJoin slug={slug} lib={lib} reason="edition" onClose={() => setTune(false)} onDone={(r, news, joined) => { remember(r); setTune(false); if (joined) setProfileWant(true); }} />)}
      {invitesOpen && myInvites && <InvitePanel slug={slug} lib={lib} firm={shortName(brand.name) || "SDU"} data={myInvites} onClose={() => setInvitesOpen(false)} />}
      {profileOpen && profile && <ProfilePanel logo={logo} invites={myInvites?.codes} onInvites={() => { setProfileOpen(false); setInvitesOpen(true); }} slug={slug} lib={lib} profile={profile} topics={topics} onSaved={(p) => { setProfile(p); if (typeof p.newsletter === "boolean") { setSubscribed(p.newsletter); try { localStorage.setItem(SUB_KEY(slug), p.newsletter ? "1" : "0"); } catch { /* private mode */ } } }}
        onClose={() => setProfileOpen(false)} onSignOut={signOut} onJoin={() => { setProfileOpen(false); setDeskJoin("desk"); }}
        onTour={() => { setProfileOpen(false); setView("home"); setTourWant(true); }} />}
      {deskOpen && <DeskPanel slug={slug} lib={lib} profile={profile} onOpen={(it, p) => openIssue(it, p)} onClose={() => setDeskOpen(false)} onEdge={mobile ? (dir) => swipe.slideTo("issues", dir) : null} onPassword={() => setProfile((p) => ({ ...p, has_password: true }))} />}
      {profile?.own && (resetAsk || profile.must_change) && !pwLater && (
        <NewPassword slug={slug} onClose={() => { setPwLater(true); setResetAsk(false); }} onDone={() => { setResetAsk(false); setProfile((p) => ({ ...p, has_password: true, must_change: false })); }} />
      )}
      {deskJoin && <DeskJoin slug={slug} lib={lib} reason={deskJoin} given={joinGiven} name={profile?.name || reader?.name || ""} email={profile?.own && !profile?.has_password ? profile?.email || "" : ""} onClose={() => setDeskJoin(false)} onDone={(r, news, joined) => { remember(r); if (news) setSubscribed(true); setDeskJoin(false); if (joined && !toured(slug)) setTourWant(true); }} />}
      {tour && <Tour lib={lib} phone={mobile} describes={profile?.describes} onDone={endTour} />}
    </div>
    </Desk.Provider>
    </Mine.Provider>
  );
}
