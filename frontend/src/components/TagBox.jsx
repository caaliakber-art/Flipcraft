import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { UserPlus } from "lucide-react";
import { api } from "../lib/api";
import { AddColleague } from "./AddColleague";

/* The keys of the people still named in the text; a tag deleted from the text is dropped. */
export const tagKeys = (text, tags) => tags.filter((t) => text.includes(`@${t.name}`)).map((t) => t.key).slice(0, 10);

/* A comment with the people it tags picked out. */
export function Tagged({ text, names = [] }) {
  if (!names?.length) return text;
  const esc = [...names].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return text.split(new RegExp(`(@(?:${esc.join("|")}))`)).map((p, i) => (i % 2 ? <span key={i} className="text-[#9db8d4] font-medium">{p}</span> : p));
}

/* A text box where typing @ offers people to tag. `people` comes from the server, which only
   lists those the writer may tag in this conversation. `canAdd`: the owner can also give a
   colleague access from here. */
export function TagBox({ value, onChange, tags, onTags, people: listed, canAdd = false, className, testid, ...rest }) {
  const people = listed || []; // null while the list is on its way
  const ref = useRef(null);
  const [at, setAt] = useState(null); // { start, q }
  const [i, setI] = useState(0);
  const [down, setDown] = useState(false); // the list opens below when there is no room above
  const [adding, setAdding] = useState(null); // { start, q } while the owner adds someone
  const room = (el) => setDown(el.getBoundingClientRect().top - (el.closest(".lib-scroll")?.getBoundingClientRect().top || 0) < 270);
  // after inserting text the cursor goes back in the same paint, before the next key arrives
  const caret = useRef(null);
  useLayoutEffect(() => { if (caret.current === null) return; ref.current?.focus(); ref.current?.setSelectionRange(caret.current, caret.current); caret.current = null; }, [value]);
  const look = (el) => {
    room(el);
    const m = /(?:^|\s)@([^@\n]{0,40})$/.exec(el.value.slice(0, el.selectionStart));
    setAt(m ? { start: el.selectionStart - m[1].length - 1, q: m[1].toLowerCase() } : null); setI(0);
  };
  const found = at ? people.filter((p) => p.name.toLowerCase().startsWith(at.q) || p.name.toLowerCase().includes(` ${at.q}`)).slice(0, 6) : [];
  // offered while a name is being typed, not while the sentence goes on after a tag
  const offer = canAdd && listed && at && at.q.split(" ").length < 3 && !tags.some((t) => at.q.startsWith(t.name.toLowerCase()));
  // colleagues who read the Communique but aren't on the team yet: tagging one asks to give access first
  const [readers, setReaders] = useState({ q: null, list: [] });
  const ask = offer ? at.q.trim() : null;
  useEffect(() => {
    if (ask === null) return undefined;
    let live = true;
    const t = setTimeout(() => api.get("/team/candidates", { params: { q: ask } }).then((r) => r.data, () => []).then((list) => live && setReaders({ q: ask, list })), ask ? 200 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [ask]);
  const known = offer && readers.q === ask ? readers.list : [];
  const options = [...found, ...known];
  const add = (person) => { setAdding({ ...at, person, name: value.slice(at.start + 1, at.start + 1 + at.q.length).trim() }); setAt(null); };
  const pick = (p, from = at) => {
    const end = from.start + 1 + from.q.length, before = `${value.slice(0, from.start)}@${p.name} `;
    caret.current = before.length;
    onChange(before + value.slice(end).replace(/^ /, "")); onTags([...tags.filter((t) => t.key !== p.key), p]); setAt(null);
  };
  const key = (e) => {
    if (!options.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setI((n) => (n + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length); }
    else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); const o = options[i]; if (o.key) pick(o); else add(o); }
    else if (e.key === "Escape") { e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); setAt(null); }
  };
  const start = () => {
    room(ref.current);
    const el = ref.current, c = el.selectionStart ?? value.length, gap = c && !/\s/.test(value[c - 1]) ? " " : "";
    caret.current = c + gap.length + 1;
    onChange(`${value.slice(0, c)}${gap}@${value.slice(c)}`); setAt({ start: c + gap.length, q: "" }); setI(0);
  };
  return (
    <div className="relative">
      {(found.length > 0 || offer) && (
        <ul className={`absolute ${down ? "top-full mt-1" : "bottom-full mb-1"} left-0 w-[min(300px,100%)] rounded-xl border border-white/15 bg-[#14263b] shadow-2xl p-1 z-20`} role="listbox" aria-label="People to tag" data-testid="tag-list">
          {found.map((p, n) => (
            <li key={p.key} role="option" aria-selected={n === i}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)} className={`w-full text-left rounded-lg px-2.5 py-1.5 text-[13.5px] text-white ${n === i ? "bg-white/10" : "hover:bg-white/5"}`}>
                {p.name}<span className="ml-2 text-[12px] text-white/50">{[p.title, p.team ? "SDU" : "Reader"].filter(Boolean).join(", ")}</span>
              </button>
            </li>
          ))}
          {known.length > 0 && <li role="presentation" className={`px-2.5 pt-1.5 pb-0.5 text-[11.5px] text-white/50 ${found.length ? "border-t border-white/10 mt-1" : ""}`}>Registered as readers</li>}
          {known.map((p, n) => (
            <li key={p.email} role="option" aria-selected={found.length + n === i}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(p)} className={`w-full text-left rounded-lg px-2.5 py-1.5 text-[13.5px] text-white ${found.length + n === i ? "bg-white/10" : "hover:bg-white/5"}`} data-testid="tag-registered">
                {p.name}<span className="block text-[12px] text-white/50 truncate">{[p.email, p.organisation].filter(Boolean).join(", ")}</span>
              </button>
            </li>
          ))}
          {offer && readers.q === ask && <li role="option" aria-selected="false" className={options.length ? "border-t border-white/10 mt-1 pt-1" : ""}>
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(null)} className="w-full text-left rounded-lg px-2.5 py-1.5 text-[13px] text-[#9db8d4] hover:bg-white/5 flex items-center gap-2" data-testid="tag-add"><UserPlus className="w-3.5 h-3.5 shrink-0" />{options.length ? "Not listed? Add by email" : at.q ? `Add ${value.slice(at.start + 1, at.start + 1 + at.q.length).trim()} by email` : "Add a colleague by email"}</button>
          </li>}
        </ul>
      )}
      <textarea ref={ref} value={value} maxLength={2000} onChange={(e) => { onChange(e.target.value); look(e.target); }} onKeyDown={key} onClick={(e) => look(e.target)} onBlur={() => setAt(null)} className={className} data-testid={testid} {...rest} />
      {(people.length > 0 || canAdd) && <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={start} className="absolute right-2 top-2 w-7 h-7 rounded-full text-[14px] text-white/60 hover:bg-white/10 hover:text-white" aria-label="Tag someone" title="Tag someone" data-testid="tag-open">@</button>}
      {adding && <AddColleague start={adding.name} person={adding.person} onClose={() => setAdding(null)} onDone={(p) => pick(p, adding)} />}
    </div>
  );
}
