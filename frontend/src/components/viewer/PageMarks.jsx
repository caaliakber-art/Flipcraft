import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Highlighter, MessageSquare, MessageSquarePlus, StickyNote, X } from "lucide-react";
import { findRun, lineBoxes, paragraphAt, quoteOf, wordAt } from "../../lib/pageText";

const pageEl = (root, p) => root?.querySelector(`[data-testid=flipbook-page-${p}]`);
const place = ([x0, y0, x1, y1]) => ({ left: `${x0 / 10 - 0.3}%`, top: `${y0 / 10 - 0.25}%`, width: `${(x1 - x0) / 10 + 0.6}%`, height: `${(y1 - y0) / 10 + 0.5}%` });

/* What sits on one page: the reader's own highlights, the passages people commented on, and a
   small sticky note in the margin for each comment. It is drawn inside the page, so it turns and
   zooms with it. A comment about the whole page has its note at the top.
   `marks`: [{ id, quote, spot, about, tint, label, own, plain }]; `plain` is a highlight only. */
export function PageMarks({ root, page, data, marks, sel, active, side, onOpen }) {
  const el = pageEl(root, page);
  if (!el) return null;
  const placed = marks.map((m) => {
    const run = findRun(data, m.quote, m.spot), head = run ? null : findRun(data, m.about);
    return { ...m, run, y: run ? data.boxes[run[0]][1] : head ? data.boxes[head[0]][1] : 15 };
  });
  const notes = [];
  placed.filter((m) => !m.plain).sort((a, b) => a.y - b.y).forEach((m) => {
    const last = notes[notes.length - 1];
    if (last && m.y - last.y < 34) last.of.push(m); else notes.push({ y: m.y, of: [m] });
  });
  return createPortal(
    <div className="fc-marks" data-testid={`page-marks-${page}`}>
      {placed.filter((m) => m.run).map((m) => lineBoxes(data, m.run).map((b, k) => (
        <span key={`${m.id}-${k}`} className={m.plain ? "fc-ink" : "fc-ink fc-ink-said"} data-on={m.id === active || undefined} style={{ ...place(b), "--tint": m.tint }} />
      )))}
      {sel?.page === page && lineBoxes(data, sel.run).map((b, k) => <span key={`s${k}`} className="fc-ink fc-ink-sel" style={place(b)} data-testid="page-selection" />)}
      {notes.map(({ y, of }) => {
        const at = of.findIndex((m) => m.id === active), m = of[Math.max(at, 0)], Icon = m.own ? StickyNote : MessageSquare;
        return (
          <button key={of[0].id} type="button" className="fc-note" data-side={side} data-on={at >= 0 || undefined} style={{ top: `${y / 10}%`, "--tint": m.tint }}
            onClick={() => onOpen(of[(at + 1) % of.length])} title={of.length > 1 ? `${of.length} comments here` : m.label} aria-label={of.length > 1 ? `Open ${of.length} comments here` : `Open: ${m.label}`} data-testid="page-note">
            <i>{of.length > 1 ? <b>{of.length}</b> : <Icon />}</i>
          </button>
        );
      })}
    </div>, el);
}

/* Selecting words on the page image, as with a marker on paper: drag over them with a mouse, or
   press and hold a paragraph on a touch screen and slide to change it. Dragging the margins, a
   swipe and a click still turn the page.
   `placing` is on after Comment was pressed: the pointer is a comment, the paragraph under it is
   marked, and one click or tap on it (or a drag over some words) calls `onPlace` with that spot. */
export function usePageSelect({ stage, root, flip, book, pages, data, off, sel, setSel, placing, onPlace }) {
  const now = useRef({});
  now.current = { pages, data, off, sel, placing, onPlace };
  useEffect(() => { stage.current?.classList.toggle("fc-placing", placing); }, [placing, book, stage]);
  useEffect(() => {
    const el = stage.current;
    if (!el) return undefined;
    let drag = null, hold = 0;
    const find = (x, y, reach, only = null) => {
      for (const p of only == null ? now.current.pages : [only]) {
        const d = now.current.data[p], b = pageEl(root.current, p)?.getBoundingClientRect();
        if (!d?.boxes?.length || !b?.width || (only == null && (x < b.left || x > b.right || y < b.top || y > b.bottom))) continue;
        const i = wordAt(d, ((x - b.left) / b.width) * 1000, ((y - b.top) / b.height) * 1000, reach);
        if (i != null) return { page: p, i };
      }
      return null;
    };
    const mark = (page, a, b, done) => {
      const run = [Math.min(a, b), Math.max(a, b)], d = now.current.data[page];
      setSel({ page, run, quote: quoteOf(d, run), spot: run[0], done });
    };
    // the paragraph under a point, or the page itself where there are no words
    const spotAt = (x, y) => {
      const w = find(x, y, 25);
      if (w) { const d = now.current.data[w.page], run = paragraphAt(d, w.i); return { page: w.page, run, quote: quoteOf(d, run), spot: run[0], done: false }; }
      const p = now.current.pages.find((q) => { const b = pageEl(root.current, q)?.getBoundingClientRect(); return b && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom; });
      return p == null ? null : { page: p, quote: "", about: "The whole page" };
    };
    const ours = (t) => t.closest?.("button, a, input, textarea");
    const down = (e) => {
      if (e.button !== 0 || now.current.off || ours(e.target)) return;
      const had = !!now.current.sel?.done, w = find(e.clientX, e.clientY, 7);
      if (now.current.placing) {
        e.stopPropagation(); e.preventDefault();
        drag = { ...(w || {}), x: e.clientX, y: e.clientY, moved: false, place: true };
        return;
      }
      if (had) setSel(null);
      if (!w) { if (had) { e.stopPropagation(); e.preventDefault(); } return; }
      e.stopPropagation(); e.preventDefault(); // the book would take this as the start of a page turn
      document.activeElement?.blur?.();
      drag = { ...w, x: e.clientX, y: e.clientY, moved: false, had };
    };
    const move = (e) => {
      if (!drag && now.current.placing) {
        const s = el.contains(e.target) && !now.current.off && !ours(e.target) ? spotAt(e.clientX, e.clientY) : null;
        setSel((x) => (s?.run ? (x?.page === s.page && x.run[0] === s.run[0] && x.run[1] === s.run[1] ? x : s) : null));
        return;
      }
      if (!drag) { if (e.buttons === 0 && el.contains(e.target)) el.classList.toggle("fc-over-text", !now.current.off && !ours(e.target) && !!find(e.clientX, e.clientY, 7)); return; }
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
      drag.moved = true;
      if (drag.page == null) return;
      const w = find(e.clientX, e.clientY, Infinity, drag.page);
      if (w) mark(drag.page, drag.i, w.i, false);
      e.stopPropagation();
    };
    const up = (e) => {
      if (!drag) return;
      const d = drag; drag = null;
      if (d.place) {
        const s = d.moved && d.page != null ? now.current.sel : spotAt(d.x, d.y);
        if (s) now.current.onPlace(s);
        return;
      }
      if (d.moved) setSel((s) => s && { ...s, done: true }); else if (!d.had) flip.current?.tap(e.clientX, e.clientY);
    };
    // touch
    let touch = null;
    const tstart = (e) => {
      clearTimeout(hold); touch = null;
      if (e.touches.length !== 1 || now.current.off || ours(e.target)) return;
      const t = e.touches[0];
      if (now.current.sel?.done) setSel(null);
      touch = { x: t.clientX, y: t.clientY, w: null };
      hold = setTimeout(() => {
        const w = touch && find(touch.x, touch.y, 25);
        if (!w) return;
        flip.current?.letGo();
        touch.w = w;
        const run = paragraphAt(now.current.data[w.page], w.i);
        mark(w.page, run[0], run[1], false);
        navigator.vibrate?.(12);
      }, 420);
    };
    const tmove = (e) => {
      if (!touch) return;
      const t = e.touches[0], far = Math.hypot(t.clientX - touch.x, t.clientY - touch.y);
      if (!touch.w) { if (far > 8 || e.touches.length > 1) { clearTimeout(hold); touch = null; } return; }
      e.stopPropagation(); e.preventDefault();
      if (far < 14 && !touch.slid) return;
      touch.slid = true;
      const w = find(t.clientX, t.clientY, Infinity, touch.w.page);
      if (w) mark(touch.w.page, touch.w.i, w.i, false);
    };
    const tend = (e) => {
      clearTimeout(hold);
      if (touch && now.current.placing && e.type === "touchend") {
        const s = touch.w ? now.current.sel : spotAt(touch.x, touch.y);
        e.stopPropagation(); e.preventDefault();
        flip.current?.letGo();
        if (s) now.current.onPlace(s);
      } else if (touch?.w) { e.stopPropagation(); e.preventDefault(); setSel((s) => s && { ...s, done: true }); }
      touch = null;
    };
    const menu = (e) => { if (touch?.w) e.preventDefault(); };
    const esc = (e) => { if (e.key === "Escape") setSel(null); };
    el.addEventListener("mousedown", down, true);
    window.addEventListener("mousemove", move, true); window.addEventListener("mouseup", up, true); window.addEventListener("keydown", esc);
    el.addEventListener("touchstart", tstart, { capture: true, passive: true });
    el.addEventListener("touchmove", tmove, { capture: true, passive: false });
    el.addEventListener("touchend", tend, { capture: true }); el.addEventListener("touchcancel", tend, { capture: true });
    el.addEventListener("contextmenu", menu);
    return () => {
      clearTimeout(hold);
      el.removeEventListener("mousedown", down, true);
      window.removeEventListener("mousemove", move, true); window.removeEventListener("mouseup", up, true); window.removeEventListener("keydown", esc);
      el.removeEventListener("touchstart", tstart, true); el.removeEventListener("touchmove", tmove, true);
      el.removeEventListener("touchend", tend, true); el.removeEventListener("touchcancel", tend, true);
      el.removeEventListener("contextmenu", menu);
    };
  }, [book, stage, root, flip, setSel]); // eslint-disable-line react-hooks/exhaustive-deps
}

/* After Comment is pressed, until a spot is chosen. It lies over the toolbar, never over the page. */
export function PlaceHint({ count, onRead, onWhole, onCancel }) {
  const mouse = window.matchMedia?.("(hover: hover)").matches;
  useEffect(() => { const k = (e) => e.key === "Escape" && onCancel(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onCancel]);
  const btn = "h-9 px-3 rounded-full text-[13px] text-[color:var(--mist)] hover:bg-white/10 hover:text-white whitespace-nowrap";
  return (
    <div className="absolute z-[25] bottom-[max(10px,env(safe-area-inset-bottom))] inset-x-2 sm:mx-auto sm:w-fit lib-solid rounded-[24px] pl-4 pr-1.5 py-1.5 grid grid-cols-[auto_1fr_auto] sm:flex items-center gap-x-1.5 shadow-2xl" role="status" data-testid="place-hint">
      <MessageSquarePlus className="w-4 h-4 text-[#ffdd57] shrink-0" />
      <span className="text-[15px] pr-2">{mouse ? "Click the part you mean" : "Tap the part you mean"}</span>
      <span className="col-span-3 row-start-2 -ml-2 flex">
        <button type="button" onClick={onWhole} className={btn} data-testid="place-page">The whole page</button>
        {count > 0 && <button type="button" onClick={onRead} className={btn} data-testid="place-read">Read {count === 1 ? "the comment" : `${count} comments`}</button>}
      </span>
      <button type="button" onClick={onCancel} className="row-start-1 col-start-3 w-9 h-9 grid place-items-center rounded-full hover:bg-white/10 text-white/70" aria-label="Cancel" data-testid="place-cancel"><X className="w-4 h-4" /></button>
    </div>
  );
}

/* What to do with the words just selected, shown beside them. */
export function SelectionBar({ root, sel, data, onComment, onHighlight }) {
  const [at, setAt] = useState(null);
  useLayoutEffect(() => {
    const put = () => {
      const p = pageEl(root, sel.page)?.getBoundingClientRect(), r = root?.getBoundingClientRect();
      if (!p || !r) return;
      const ls = lineBoxes(data, sel.run), top = p.top - r.top + (Math.min(...ls.map((l) => l[1])) / 1000) * p.height, end = p.top - r.top + (Math.max(...ls.map((l) => l[3])) / 1000) * p.height;
      const x = p.left - r.left + ((Math.min(...ls.map((l) => l[0])) + Math.max(...ls.map((l) => l[2]))) / 2000) * p.width;
      setAt({ left: Math.max(118, Math.min(r.width - 118, x)), top: top > 60 ? top - 52 : Math.min(end + 10, r.height - 60) });
    };
    put();
    window.addEventListener("resize", put); window.addEventListener("lib-relayout", put); document.addEventListener("scroll", put, true);
    return () => { window.removeEventListener("resize", put); window.removeEventListener("lib-relayout", put); document.removeEventListener("scroll", put, true); };
  }, [root, sel, data]);
  if (!at) return null;
  const btn = "h-9 px-3.5 rounded-full hover:bg-white/10 text-[13.5px] flex items-center gap-2 whitespace-nowrap";
  return (
    <div className="absolute z-[25] -translate-x-1/2 lib-solid rounded-full p-1 flex items-center gap-0.5 shadow-2xl" style={at} data-testid="page-selection-bar">
      <button type="button" onClick={onComment} className={btn} data-testid="page-sel-comment"><MessageSquarePlus className="w-4 h-4" />Comment</button>
      <span className="w-px h-5 bg-white/15" />
      <button type="button" onClick={onHighlight} className={btn} data-testid="page-sel-highlight"><Highlighter className="w-4 h-4 text-[#ffdd57]" />Highlight</button>
    </div>
  );
}
