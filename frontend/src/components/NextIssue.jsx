import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Check, Loader2, MessageSquare, PenLine, Send, Sparkles } from "lucide-react";
import { api, errMsg } from "../lib/api";
import { RemoveQuestion } from "./RemoveQuestion";

/* Before the next issue: what readers asked, commented on, read and follow, for the
   communique team to weigh; and, for Personal edition readers, a short monthly note that a
   colleague drafts, edits, signs and then shows at the top of that reader's space. */
const BLUE = "#338ced";
const fmtDay = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }); } catch { return iso; } };

function Card({ title, hint, children, className = "", testid, action }) {
  return (
    <section className={`rounded-xl border border-white/10 bg-white/[0.015] p-4 ${className}`} data-testid={testid}>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium text-slate-100">{title}</h3>
          {hint && <p className="text-xs text-slate-500 mt-0.5">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Bars({ rows, label, value, unit }) {
  const max = Math.max(1, ...rows.map((r) => r[value]));
  if (!rows.length) return <p className="text-xs text-slate-500">Nothing yet.</p>;
  return (
    <ul className="space-y-2">
      {rows.map((r) => (
        <li key={r[label]} className="text-xs">
          <div className="flex justify-between text-slate-300"><span className="truncate pr-2">{r[label]}</span><span className="text-slate-400 tabular-nums">{r[value]} {unit}</span></div>
          <div className="mt-1 h-1.5 rounded-full bg-white/5"><div className="h-1.5 rounded-full" style={{ width: `${(100 * r[value]) / max}%`, background: BLUE }} /></div>
        </li>
      ))}
    </ul>
  );
}

function Brief({ id }) {
  const [b, setB] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.get(`/libraries/${id}/brief`).then((r) => setB(r.data)).catch(() => setB(false)), [id]);
  useEffect(() => { load(); }, [load]);
  if (b === null) return <div className="h-40 grid place-items-center text-slate-500"><Loader2 className="w-5 h-5 animate-spin" /></div>;
  if (!b) return <p className="text-sm text-slate-400">Couldn't load the brief. Try again in a minute.</p>;
  const draft = async () => {
    setBusy(true);
    try { const { data } = await api.post(`/libraries/${id}/brief/themes`); setB({ ...b, ...data }); } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  };
  const open = b.questions.filter((q) => !q.answered);
  return (
    <div className="space-y-4" data-testid="next-brief">
      <p className="text-sm text-slate-400">What readers asked, said and read in the last {b.days} days{b.issue ? `, since ${b.issue} went out` : ""}. Counts only: no reader is named here.</p>
      <Card title="Themes for the next issue" testid="brief-themes"
        hint={b.themes_at ? `Drafted ${fmtDay(b.themes_at)} from the questions and reading below. Weigh them; nothing here is published.` : "A first list, drafted from the questions and reading below, for the team to weigh."}
        action={b.can_draft && (
          <button onClick={draft} disabled={busy} className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 h-8 text-xs text-slate-200 hover:bg-white/5 disabled:opacity-50" data-testid="brief-draft">
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}{b.themes.length ? "Draft again" : "Draft themes"}
          </button>)}>
        {b.themes.length ? (
          <ol className="space-y-3">
            {b.themes.map((t, i) => (
              <li key={i} className="flex gap-3">
                <span className="text-xs tabular-nums text-slate-500 pt-0.5 w-4">{i + 1}</span>
                <div><p className="text-sm text-slate-100">{t.title}</p><p className="text-xs text-slate-400 mt-0.5">{t.why}</p></div>
              </li>))}
          </ol>
        ) : <p className="text-xs text-slate-500">No themes drafted yet.</p>}
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="What readers asked" hint={`${open.length} the issues didn't answer. Asked more than once comes first.`} testid="brief-questions">
          {b.questions.length ? (
            <ul className="divide-y divide-white/5">
              {b.questions.map((q, i) => (
                <li key={i} className="py-2 flex items-start gap-3 text-sm">
                  <span className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${q.answered ? "bg-slate-600" : "bg-amber-300"}`} title={q.answered ? "The issues answered this" : "Not in the issues yet"} />
                  <span className="flex-1 text-slate-200">{q.question}</span>
                  <span className="text-xs text-slate-500 tabular-nums shrink-0">{q.times > 1 ? `${q.times} times` : fmtDay(q.last)}</span>
                  <RemoveQuestion id={id} question={q.question} onRemoved={load} />
                </li>))}
            </ul>
          ) : <p className="text-xs text-slate-500">No questions yet.</p>}
          <p className="mt-3 text-[11px] text-slate-500 flex items-center gap-3"><span className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-amber-300" />Not in the issues yet</span><span className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-slate-600" />Answered</span></p>
        </Card>
        <Card title="What readers said on the pages" hint="Comments and private questions, with the part of the issue they were on." testid="brief-comments">
          {b.comments.length ? (
            <ul className="divide-y divide-white/5">
              {b.comments.map((c, i) => (
                <li key={i} className="py-2 text-sm">
                  <p className="text-[11px] uppercase tracking-wider text-slate-500">{c.area || "Other"}{c.topic ? ` · ${c.topic}` : ""}{c.answered ? " · replied" : ""}</p>
                  <p className="text-slate-200 mt-0.5">{c.text}</p>
                </li>))}
            </ul>
          ) : <p className="text-xs text-slate-500">No comments yet.</p>}
        </Card>
        <Card title={`Read most${b.issue ? ` in ${b.issue}` : ""}`} hint="Page views by part of the issue." testid="brief-read">
          <Bars rows={b.read_most} label="section" value="views" unit="views" />
        </Card>
        <Card title="What readers follow" hint={`Topics readers chose, and their industries. ${b.personal_readers} on the Personal edition.`} testid="brief-follow">
          <div className="grid gap-5 sm:grid-cols-2">
            <div><p className="text-[10px] uppercase tracking-wider text-slate-500 mb-2">Topics</p><Bars rows={b.follows} label="name" value="readers" unit="" /></div>
            <div><p className="text-[10px] uppercase tracking-wider text-slate-500 mb-2">Industries</p><Bars rows={b.industries} label="name" value="readers" unit="" /></div>
          </div>
        </Card>
      </div>
    </div>
  );
}

function NoteRow({ id, r, canDraft, onSaved }) {
  const [text, setText] = useState(r.note?.text || "");
  const [busy, setBusy] = useState("");
  const status = r.note?.status;
  const draft = async () => {
    setBusy("draft");
    try { const { data } = await api.post(`/libraries/${id}/notes/${r.sid}/draft`); setText(data.draft); toast.success("Draft ready. Make it yours before showing it."); } catch (e) { toast.error(errMsg(e)); }
    setBusy("");
  };
  const save = async (publish) => {
    setBusy(publish ? "pub" : "save");
    try { const { data } = await api.put(`/libraries/${id}/notes/${r.sid}`, { text, publish }); onSaved(r.sid, data.note); toast.success(publish ? `Shown to ${r.name.split(" ")[0]}` : "Saved as a draft"); } catch (e) { toast.error(errMsg(e)); }
    setBusy("");
  };
  const ctx = r.context;
  const who = [r.designation, r.organisation].filter(Boolean).join(", ");
  return (
    <li className="rounded-xl border border-white/10 bg-white/[0.015] p-4" data-testid={`note-${r.sid}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="text-sm text-slate-100 font-medium">{r.name || "Reader"}</p>
          <p className="text-xs text-slate-500">{[who, (r.industries || []).join(", ")].filter(Boolean).join(" · ")}</p>
        </div>
        <span className={`text-[11px] rounded-full px-2 py-0.5 ${status === "published" ? "bg-emerald-400/10 text-emerald-300" : status === "draft" ? "bg-amber-300/10 text-amber-200" : "bg-white/5 text-slate-400"}`}>
          {status === "published" ? `Showing since ${fmtDay(r.note.published_at)}, signed ${r.note.by_name}` : status === "draft" ? "Draft, not shown" : "No note yet"}
        </span>
      </div>
      <div className="mt-3 grid gap-4 lg:grid-cols-[1fr_1.2fr]">
        <div className="text-xs text-slate-400 space-y-2">
          <div><p className="text-slate-500 uppercase tracking-wider text-[10px] mb-0.5">Asked</p>{ctx.asked.length ? <ul className="list-disc pl-4 space-y-0.5">{ctx.asked.slice(0, 5).map((q, i) => <li key={i}>{q}</li>)}</ul> : "Nothing this month"}</div>
          <div><p className="text-slate-500 uppercase tracking-wider text-[10px] mb-0.5">Read</p>{ctx.read.length ? ctx.read.slice(0, 4).join(", ") : "Nothing yet"}</div>
          {!!ctx.commented.length && <div><p className="text-slate-500 uppercase tracking-wider text-[10px] mb-0.5">Said</p><ul className="list-disc pl-4 space-y-0.5">{ctx.commented.slice(0, 3).map((q, i) => <li key={i}>{q}</li>)}</ul></div>}
          {!!ctx.cards.length && <div><p className="text-slate-500 uppercase tracking-wider text-[10px] mb-0.5">Their cards this month</p>{ctx.cards.slice(0, 3).join(" · ")}</div>}
        </div>
        <div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={1200} placeholder={`A few lines to ${r.name.split(" ")[0] || "them"}, in your own words.`}
            className="w-full rounded-lg bg-black/20 border border-white/10 p-3 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-white/30" data-testid={`note-text-${r.sid}`} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {canDraft && <button onClick={draft} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 h-8 text-xs text-slate-200 hover:bg-white/5 disabled:opacity-50" data-testid={`note-draft-${r.sid}`}>
              {busy === "draft" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}Draft from what they read</button>}
            <button onClick={() => save(false)} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 h-8 text-xs text-slate-200 hover:bg-white/5 disabled:opacity-50">
              {busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PenLine className="w-3.5 h-3.5" />}Save draft</button>
            <button onClick={() => save(true)} disabled={!!busy || !text.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-white text-slate-900 px-3 h-8 text-xs font-medium hover:bg-slate-200 disabled:opacity-50" data-testid={`note-publish-${r.sid}`}>
              {busy === "pub" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : status === "published" ? <Check className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}{status === "published" ? "Update what they see" : "Sign and show"}</button>
          </div>
        </div>
      </div>
    </li>
  );
}

function Notes({ id }) {
  const [d, setD] = useState(null);
  useEffect(() => { api.get(`/libraries/${id}/notes`).then((r) => setD(r.data)).catch((e) => setD(e?.response?.status === 403 ? "denied" : false)); }, [id]);
  if (d === null) return null;
  if (d === "denied") return <p className="text-sm text-slate-400">Notes to readers are written by the workspace owner and colleagues at Manager or Senior leadership access.</p>;
  if (!d) return <p className="text-sm text-slate-400">Couldn't load the notes. Try again in a minute.</p>;
  const saved = (sid, note) => setD({ ...d, readers: d.readers.map((r) => (r.sid === sid ? { ...r, note } : r)) });
  const shown = d.readers.filter((r) => r.note?.status === "published").length;
  return (
    <div className="space-y-3" data-testid="next-notes">
      <p className="text-sm text-slate-400">
        A short note from one of you to each Personal edition reader, shown at the top of their space for {d.issue || "this issue"}, signed with your name and designation.
        Nothing reaches them until you press Sign and show. {d.readers.length ? `${shown} of ${d.readers.length} written.` : ""}
      </p>
      {d.readers.length ? <ul className="space-y-3">{d.readers.map((r) => <NoteRow key={r.sid} id={id} r={r} canDraft={d.can_draft} onSaved={saved} />)}</ul>
        : <p className="text-sm text-slate-500 flex items-center gap-2"><MessageSquare className="w-4 h-4" />No reader is on the Personal edition yet. Switch it on for a reader in Readers.</p>}
    </div>
  );
}

export function NextIssue({ id }) {
  const [part, setPart] = useState("brief");
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg border border-white/10 p-0.5" role="tablist">
        {[["brief", "Before the next issue"], ["notes", "Notes to Personal edition readers"]].map(([k, n]) => (
          <button key={k} role="tab" aria-selected={part === k} onClick={() => setPart(k)} data-testid={`next-${k}-tab`}
            className={`h-8 px-3 rounded-md text-xs ${part === k ? "bg-white/10 text-white" : "text-slate-400 hover:text-slate-200"}`}>{n}</button>
        ))}
      </div>
      {part === "brief" ? <Brief id={id} /> : <Notes id={id} />}
    </div>
  );
}
