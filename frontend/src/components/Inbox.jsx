import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { ReplyBox } from "./ReplyBox";
import { Tagged } from "./TagBox";
import { api, errMsg } from "../lib/api";

const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const PILL = {
  approve: ["Needs approval", "bg-amber-400/15 text-amber-300"], waiting: ["Waiting for a reply", "bg-amber-400/15 text-amber-300"],
  answered: ["Answered", "bg-emerald-400/15 text-emerald-300"], done: ["Done", "bg-white/10 text-slate-300"], team: ["Team only", "bg-blue-400/15 text-blue-300"],
};
const SEEN_BY = { firm: "Private to SDU", managers: "Managers and above", public: "For all readers" };
const todo = (t) => t.state === "approve" || t.state === "waiting";

function Message({ c, reply, onModerate }) {
  return (
    <div className={reply ? "mt-2.5 pl-3 border-l border-white/10" : ""}>
      <div className="text-xs text-slate-500"><span className="text-slate-300">{c.author_name}</span>{c.internal && <span className="ml-1.5 text-[11px] rounded-full px-2 py-0.5 bg-blue-400/15 text-blue-300">SDU only</span>}{[c.author_kind === "staff" ? "SDU" : "", c.author_title || c.author_role, c.author_sector, c.author_company].filter(Boolean).map((x) => `, ${x}`).join("")} · {day(c.created_at)}</div>
      {c.quote && <div className="mt-1 text-xs text-slate-400 border-l-2 border-amber-300/50 pl-2 italic">"{c.quote}"</div>}
      <div className="mt-0.5 text-sm whitespace-pre-line break-words"><Tagged text={c.body} names={c.mentions} /></div>
      {c.status === "pending" && (onModerate ? (
        <div className="mt-2 flex gap-2">
          <Button size="sm" onClick={() => onModerate(c, "approve")} data-testid={`approve-${c.id}`}>Publish</Button>
          <Button size="sm" variant="ghost" onClick={() => onModerate(c, "reject")}>Decline</Button>
        </div>
      ) : <p className="mt-1 text-xs text-amber-300">Waiting for a moderator</p>)}
    </div>
  );
}

/* Every conversation on the Communique in one list: what waits, who is answering, and the
   reply box. `focus` is the conversation a notification or the bell points at. */
export function Inbox({ id, lib, focus }) {
  const [d, setD] = useState(null);
  const [tab, setTab] = useState(focus ? "all" : "waiting");
  const [replying, setReplying] = useState(null);
  const at = useRef(null);
  const load = useCallback(() => api.get(`/libraries/${id}/threads`).then((r) => setD(r.data)).catch(() => setD((o) => o || false)), [id]);
  useEffect(() => {
    load();
    const t = setInterval(load, 60 * 1000);
    window.addEventListener("focus", load);
    return () => { clearInterval(t); window.removeEventListener("focus", load); };
  }, [load]);
  const ready = !!d;
  useEffect(() => { if (focus) setTab("all"); }, [focus]);
  useEffect(() => { if (ready && focus) at.current?.scrollIntoView({ block: "center" }); }, [ready, focus]);
  if (d === false) return <p className="text-sm text-slate-400">Comments couldn't be loaded. <button onClick={load} className="text-blue-400 hover:underline">Try again</button></p>;
  if (!d) return <p className="text-sm text-slate-500">Loading comments...</p>;
  const act = async (path, body, said) => {
    try { await api.post(`/libraries/${id}/comments/${path}`, body); if (said) toast.success(said); } catch (err) { toast.error(errMsg(err)); }
    load(); window.dispatchEvent(new Event("comments-changed"));
  };
  const moderate = d.viewer.moderator ? (c, action) => act(`${c.id}/moderate`, { action }, action === "approve" ? "Published for all readers" : "Declined. It stays hidden.") : null;
  const has = { waiting: todo, me: (t) => t.for_me, team: (t) => t.root.author_kind === "staff" && t.root.audience !== "public", all: () => true };
  const rows = d.threads.filter(has[tab]);
  const empty = { waiting: "Nothing waiting. Every reader has an answer.", me: "Nothing for you right now. Comments given to you or tagging you show here.", team: "No team comments yet.", all: "No comments yet. When someone comments on a page, it appears here." }[tab];
  return (
    <div className="space-y-3" data-testid="inbox">
      {focus && !d.threads.some((t) => t.root.id === focus) && <p className="text-sm text-amber-300">That comment isn't here any more. It may have been deleted.</p>}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {[["waiting", "Waiting"], ["me", "For me"], ["team", "Team comments"], ["all", "All"]].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} aria-pressed={tab === k} data-testid={`inbox-${k}`} className={`h-8 px-3 rounded-full ${tab === k ? "bg-white text-slate-900" : "border border-white/10 text-slate-300 hover:bg-white/5"}`}>{l} {d.threads.filter(has[k]).length}</button>
        ))}
      </div>
      {!rows.length ? <p className="text-sm text-slate-500 rounded-xl border border-dashed border-white/10 p-6 text-center">{empty}</p> : (
        <div className="divide-y divide-white/5 rounded-xl border border-white/10">
          {rows.map((t) => {
            const r = t.root, [label, tone] = PILL[t.state];
            const team = r.audience === "managers" ? d.team.filter((x) => x.senior) : d.team;
            return (
              <div key={r.id} ref={r.id === focus ? at : null} className={`p-4 ${r.id === focus ? "bg-blue-400/[0.07]" : ""}`} data-testid={`thread-${r.id}`}>
                <div className="flex flex-wrap items-center gap-2 mb-2 text-xs text-slate-500">
                  <span className={`text-[11px] rounded-full px-2 py-0.5 ${tone}`} data-testid="thread-state">{label}</span>
                  <span className="min-w-0">{[SEEN_BY[r.audience], t.place, t.topic || t.area].filter(Boolean).join(" · ")}</span>
                  {t.closed && <span>· marked done by {t.closed.by}</span>}
                </div>
                <Message c={r} onModerate={moderate} />
                {t.replies.map((c) => <Message key={c.id} c={c} reply onModerate={moderate} />)}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {r.status === "live" && <Button size="sm" variant="secondary" onClick={() => setReplying(replying === r.id ? null : r.id)} data-testid={`open-reply-${r.id}`}>Reply</Button>}
                  <a className="h-8 px-3 inline-flex items-center rounded-md text-xs text-slate-300 hover:bg-white/5" href={t.url} target="_blank" rel="noreferrer">{r.reel ? "Open the video" : "Open the page"}</a>
                  {r.status === "live" && (t.state === "done"
                    ? <Button size="sm" variant="ghost" onClick={() => act(`${r.id}/done`, { done: false })}>Reopen</Button>
                    : <Button size="sm" variant="ghost" onClick={() => act(`${r.id}/done`, { done: true }, "Marked done")} title="Nothing more to say here. A new message from the reader opens it again." data-testid={`done-${r.id}`}>Mark done</Button>)}
                  <label className="ml-auto flex items-center gap-2 text-xs text-slate-400">Answering
                    <select value={t.assigned?.uid || ""} onChange={(e) => act(`${r.id}/assign`, { uid: e.target.value }, e.target.value && e.target.value !== d.me ? "They'll see it in their bell" : "")} className="h-8 rounded-md bg-[#111827] border border-white/10 px-2 text-xs text-slate-200 max-w-[180px]" data-testid={`assign-${r.id}`}>
                      <option value="">No one yet</option>
                      {t.assigned && !team.some((x) => x.uid === t.assigned.uid) && <option value={t.assigned.uid}>{t.assigned.name}</option>}
                      {team.map((x) => <option key={x.uid} value={x.uid}>{x.name}{x.uid === d.me ? " (me)" : ""}</option>)}
                    </select>
                  </label>
                </div>
                {replying === r.id && <ReplyBox slug={lib.slug} root={r} viewer={d.viewer} onCancel={() => setReplying(null)} onDone={() => { setReplying(null); load(); window.dispatchEvent(new Event("comments-changed")); }} />}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
