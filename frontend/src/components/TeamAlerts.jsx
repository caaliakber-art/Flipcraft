import { useEffect, useRef, useState } from "react";
import { Bell, Check, Flag, MessageCircleQuestion, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { api, errMsg } from "../lib/api";
import { TeamNotify } from "./Notify";

const ago = (iso) => { const m = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000)); return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

const STATE = { approve: "to approve", waiting: "waiting for a reply", answered: "answered", done: "done" };

/* For owners: a milestone, a busy day on Ask, or someone asking for credentials, a conversation or a login. */
function News({ rows }) {
  return (
    <ul className="max-h-[30vh] overflow-y-auto divide-y divide-white/5 border-b border-white/10 pb-1" data-testid="team-news">
      {rows.map((x) => {
        const Icon = x.kind === "milestone" ? Flag : x.kind === "ask" ? MessageCircleQuestion : UserPlus;
        return (
          <li key={x.id}>
            <a href={x.url} className="flex gap-2.5 py-2 px-1 rounded hover:bg-white/5">
              <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${x.new ? "text-blue-400" : "text-slate-500"}`} />
              <span className="min-w-0 flex-1"><span className="block text-sm text-slate-100">{x.title}</span><span className="block text-xs text-slate-500 truncate">{x.body}</span></span>
              <span className="text-xs text-slate-500 shrink-0">{ago(x.at)}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/* A colleague's bell: comments on pages in the areas they look after until someone replies,
   anything given to them or tagging them, and new team comments. Each person picks their own
   areas; none picked means all. */
export function TeamAlerts({ me, onWaiting }) {
  const [d, setD] = useState({ items: [], unread: 0, areas: [] });
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(null);
  const box = useRef(null);
  const load = () => api.get("/team/alerts").then((r) => { setD(r.data); onWaiting?.(r.data.waiting || {}); }).catch(() => {});
  useEffect(() => { load(); const t = setInterval(load, 3 * 60 * 1000); return () => clearInterval(t); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { window.addEventListener("comments-changed", load); return () => window.removeEventListener("comments-changed", load); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // lets a colleague add the dashboard to a phone's Home Screen, which iPhones need for notifications
  useEffect(() => {
    const els = [["manifest", "/team.webmanifest"], ["apple-touch-icon", "/notify-192.png"]].map(([rel, href]) => { const l = document.createElement("link"); l.rel = rel; l.href = href; document.head.appendChild(l); return l; });
    return () => els.forEach((l) => l.remove());
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    const off = (e) => { if (!box.current?.contains(e.target)) { setOpen(false); setPick(null); } };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [open]);
  const toggle = () => {
    setOpen((o) => !o);
    if (!open && d.unread) { api.post("/team/alerts/seen").catch(() => {}); setTimeout(() => setD((x) => ({ ...x, unread: 0 })), 1500); }
  };
  const choose = async () => {
    if (pick) return setPick(null);
    try { const r = await api.get("/team/areas"); setPick({ all: r.data.areas, mine: r.data.mine || [] }); } catch (e) { toast.error(errMsg(e)); }
  };
  const save = async (mine) => {
    try { await api.put(`/team/${me}/areas`, { areas: mine }); setPick(null); load(); toast.success(mine.length ? "Areas saved" : "You'll see every area"); } catch (e) { toast.error(errMsg(e)); }
  };
  return (
    <div ref={box} className="relative">
      <button onClick={toggle} aria-expanded={open} aria-label={d.unread ? `Notifications, ${d.unread} new` : "Notifications"} className={`relative w-10 h-10 rounded-md grid place-items-center hover:bg-white/10 ${open ? "bg-white/10" : ""}`} data-testid="team-bell">
        <Bell className="w-4 h-4" />
        {d.unread > 0 && <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-blue-500 text-white text-[10px] grid place-items-center">{d.unread}</span>}
      </button>
      {open && (
        <div className="fixed inset-x-3 top-16 sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-[400px] rounded-xl border border-white/10 bg-[#111827] shadow-2xl p-3 z-50 space-y-2" data-testid="team-bell-panel">
          {!pick && d.news?.length > 0 && <News rows={d.news} />}
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium">Comments for you</p>
            <span className="text-xs text-slate-500 truncate">{d.areas?.length ? d.areas.join(", ") : "All areas"}</span>
            <button onClick={choose} className="ml-auto text-xs text-blue-400 hover:underline shrink-0" data-testid="team-areas-open">{pick ? "Close" : "My areas"}</button>
          </div>
          {pick ? (
            <div className="space-y-2">
              <p className="text-xs text-slate-400">Pick the areas you look after. You'll see readers' comments on those pages. Anything given to you or tagging you always shows.</p>
              <div className="flex flex-wrap gap-1.5">
                {pick.all.map((a) => {
                  const on = pick.mine.includes(a);
                  return <button key={a} onClick={() => setPick({ ...pick, mine: on ? pick.mine.filter((x) => x !== a) : [...pick.mine, a] })} className={`h-8 px-3 rounded-full text-xs border flex items-center gap-1 ${on ? "bg-blue-500/20 border-blue-400/50 text-blue-200" : "border-white/15 text-slate-300"}`}>{on && <Check className="w-3 h-3" />}{a}</button>;
                })}
                {!pick.all.length && <p className="text-xs text-slate-500">Areas come from the contents pages of your issues.</p>}
              </div>
              <button onClick={() => save(pick.mine)} className="h-8 px-3 rounded-md bg-blue-500 text-white text-xs" data-testid="team-areas-save">Save</button>
            </div>
          ) : !d.items.length ? <p className="text-sm text-slate-400 py-2">No comments yet. Readers' comments in your areas show here.</p> : (
            <ul className="max-h-[60vh] overflow-y-auto divide-y divide-white/5">
              {d.items.map((x) => (
                <li key={x.id}>
                  <a href={`/libraries/${x.library_id}?tab=conversations&c=${x.id}`} className={`block py-2 px-1 rounded hover:bg-white/5 ${x.past ? "opacity-60" : ""}`}>
                    <span className="flex items-center gap-2 text-xs text-slate-400">
                      {x.new && <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />}
                      <span className="truncate">{[x.place, x.topic || x.area].filter(Boolean).join(" · ")}</span>
                      <span className="ml-auto shrink-0">{ago(x.at)}</span>
                    </span>
                    <span className="block text-sm text-slate-100 mt-0.5 line-clamp-2">{x.text}</span>
                    <span className="block text-xs text-slate-500 mt-0.5">{[x.who, x.team ? "team comment" : x.audience === "public" ? "for all readers" : "private question", STATE[x.state], x.for_me ? "for you" : x.assigned && `with ${x.assigned}`].filter(Boolean).join(" · ")}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          <TeamNotify owner={d.owner} />
        </div>
      )}
    </div>
  );
}
