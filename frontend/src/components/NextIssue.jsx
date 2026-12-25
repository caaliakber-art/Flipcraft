import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Loader2, MessageSquare, PenLine, Send, Sparkles } from "lucide-react";
import { api, errMsg } from "../lib/api";
import { ClientSetup, FreePlanWarning, IndustryMaterial, MaterialBox, MonthBox, PreparedEditor } from "./PersonalMaterial";
import { PRIME } from "../lib/prime";
import { useAuth } from "../lib/auth";
import { RemoveQuestion } from "./RemoveQuestion";

/* Before the next issue: what readers asked, commented on, read and follow, for the
   communique team to weigh; and, for Prime readers, a short monthly note that a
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
        <Card title="What readers follow" hint={`Topics readers chose, and their industries.${b.personal_readers != null ? ` ${b.personal_readers} on ${PRIME}.` : ""}`} testid="brief-follow">
          <div className="grid gap-5 sm:grid-cols-2">
            <div><p className="text-[10px] uppercase tracking-wider text-slate-500 mb-2">Topics</p><Bars rows={b.follows} label="name" value="readers" unit="" /></div>
            <div><p className="text-[10px] uppercase tracking-wider text-slate-500 mb-2">Industries</p><Bars rows={b.industries} label="name" value="readers" unit="" /></div>
          </div>
        </Card>
      </div>
    </div>
  );
}

const STATE = {
  setup: ["Set up the profile", "bg-white/5 text-slate-300"],
  draft: ["Ready to draft", "bg-sky-400/10 text-sky-200"],
  check: ["Draft to check", "bg-amber-300/10 text-amber-200"],
  shown: ["Approved, showing", "bg-emerald-400/10 text-emerald-300"],
  seen: ["Seen by the client", "bg-emerald-400/20 text-emerald-200"],
};
const STEPS = [["setup", "1. Client details and profile"], ["piece", "2. Prepared for you"], ["note", "3. Short note"]];

function NoteBox({ id, r, canDraft, canApprove, onSaved }) {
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
  const locked = !canApprove && status === "published"; // only whoever approves changes what the client sees
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
      <div className="text-xs text-slate-400 space-y-2">
        <div><p className="text-slate-500 uppercase tracking-wider text-[10px] mb-0.5">Asked</p>{ctx.asked.length ? <ul className="list-disc pl-4 space-y-0.5">{ctx.asked.slice(0, 5).map((q, i) => <li key={i}>{q}</li>)}</ul> : "Nothing this month"}</div>
        <div><p className="text-slate-500 uppercase tracking-wider text-[10px] mb-0.5">Read</p>{ctx.read.length ? ctx.read.slice(0, 4).join(", ") : "Nothing yet"}</div>
        {!!ctx.commented.length && <div><p className="text-slate-500 uppercase tracking-wider text-[10px] mb-0.5">Said</p><ul className="list-disc pl-4 space-y-0.5">{ctx.commented.slice(0, 3).map((q, i) => <li key={i}>{q}</li>)}</ul></div>}
      </div>
      <div>
        <p className="text-[11px] text-slate-500 mb-1.5">{status === "published" ? `Showing since ${fmtDay(r.note.published_at)}, signed ${r.note.by_name}` : status === "draft" ? "Draft, not shown" : "Optional. A few lines from you, shown above their piece."}</p>
        <textarea value={text} readOnly={locked} onChange={(e) => setText(e.target.value)} rows={4} maxLength={1200} placeholder={`A few lines to ${r.name.split(" ")[0] || "them"}, in your own words.`}
          className="w-full rounded-lg bg-black/20 border border-white/10 p-3 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-white/30" data-testid={`note-text-${r.sid}`} />
        {!canApprove && <p className="mt-1.5 text-[11px] text-slate-500">{locked ? "Ask whoever signed it if it needs a change." : "Save it as a draft. Whoever approves the piece signs this and shows it."}</p>}
        {!locked && <div className="mt-2 flex flex-wrap items-center gap-2">
          {canDraft && <button onClick={draft} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 h-8 text-xs text-slate-200 hover:bg-white/5 disabled:opacity-50" data-testid={`note-draft-${r.sid}`}>
            {busy === "draft" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}Draft a note</button>}
          <button onClick={() => save(false)} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 h-8 text-xs text-slate-200 hover:bg-white/5 disabled:opacity-50">
            {busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PenLine className="w-3.5 h-3.5" />}Save draft</button>
          {canApprove && <button onClick={() => save(true)} disabled={!!busy || !text.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-white text-slate-900 px-3 h-8 text-xs font-medium hover:bg-slate-200 disabled:opacity-50" data-testid={`note-publish-${r.sid}`}>
            {busy === "pub" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : status === "published" ? <Check className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}{status === "published" ? "Update what they see" : "Sign and show"}</button>}
        </div>}
      </div>
    </div>
  );
}

function ClientRow({ id, r, d, open, onOpen, patch, industries, reload }) {
  const [step, setStep] = useState(r.state === "setup" ? "setup" : "piece");
  const saver = useRef(null);
  // leaving step 1 with answers typed saves them first, so nothing is lost on the way to the draft
  const go = async (k) => {
    if (step === "setup" && k !== "setup" && saver.current?.unsaved && !(await saver.current.save())) return;
    setStep(k);
  };
  const q = (key) => d.questions.find((x) => x.key === key)?.q || key;
  const has = (key) => ((r.company?.profile || {})[key] || (r.material?.profile || {})[key] || "").trim();
  const missing = ["earns", "decides"].filter((k) => !has(k)).map((k) => `"${q(k)}"`);
  const [label, cls] = r.state === "check" && r.prepared?.asked_at ? [d.can_approve ? `Sent by ${r.prepared.asked_by} to approve` : "Waiting for approval", "bg-violet-400/15 text-violet-200"] : STATE[r.state] || STATE.setup;
  const who = [r.designation, r.organisation].filter(Boolean).join(", ");
  return (
    <li className={`rounded-xl border ${r.overdue ? "border-rose-400/30" : "border-white/10"} bg-white/[0.015]`} data-testid={`note-${r.sid}`}>
      <button onClick={onOpen} className="w-full text-left px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-1" aria-expanded={open} data-testid={`client-${r.sid}`}>
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-slate-100 font-medium truncate">{r.name || "Reader"}</span>
          <span className="block text-xs text-slate-500 truncate">{[who, (r.industries || []).join(", ")].filter(Boolean).join(" · ") || "Company, role and industry not set yet"}</span>
        </span>
        {!d.own_only && <span className="text-xs text-slate-400">{r.owner_name ? r.owner_name : <span className="text-amber-200/80">Nobody assigned</span>}</span>}
        {!r.month && ["draft", "check"].includes(r.state) && <span className="text-[11px] rounded-full px-2 py-0.5 bg-white/5 text-slate-400" data-testid={`no-input-${r.sid}`}>No word from the team yet</span>}
        {r.overdue && <span className="text-[11px] rounded-full px-2 py-0.5 bg-rose-400/10 text-rose-200">Overdue</span>}
        <span className={`text-[11px] rounded-full px-2 py-0.5 ${cls}`} data-testid={`state-${r.sid}`}>{label}</span>
      </button>
      {open && (
        <div className="px-4 pb-4 border-t border-white/10">
          <div className="flex flex-wrap gap-1 pt-3 pb-4" role="tablist">
            {STEPS.map(([k, n]) => <button key={k} role="tab" aria-selected={step === k} onClick={() => go(k)} data-testid={`step-${k}-${r.sid}`}
              className={`h-8 px-3 rounded-md text-xs ${step === k ? "bg-white/10 text-white" : "text-slate-400 hover:text-slate-200"}`}>{n}</button>)}
          </div>
          {step === "setup" && (
            <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr]">
              <ClientSetup id={id} r={r} d={d} onReader={(sid, b) => patch(sid, b)} onMaterial={(sid, m) => patch(sid, { material: m })} onChanged={reload} saver={saver} />
              <div>
                <p className="text-slate-500 uppercase tracking-wider text-[10px] mb-1.5">Anything else, and files</p>
                <MaterialBox id={id} scope="reader" k={r.sid} material={r.material} onChange={(m) => { patch(r.sid, { material: m }); reload(); }} testid={`mat-${r.sid}`}
                  placeholder="Other notes: recent conversations, what the team has learned about them, links to public sources." />
                {!!industries.length && <p className="mt-2 text-[11px] text-slate-500">Drafts also use what you keep for {industries.join(", ")}{d.own_only ? "." : " at the bottom of this page."}</p>}
              </div>
            </div>
          )}
          {step === "piece" && <div className="mb-4"><MonthBox id={id} r={r} onChange={(m) => patch(r.sid, { month: m })} /></div>}
          {step === "piece" && <PreparedEditor id={id} r={r} canDraft={d.can_draft} canApprove={d.can_approve} hasMaterial={r.state !== "setup"} missing={missing} onSetup={() => setStep("setup")} onSaved={(sid, p) => { patch(sid, { prepared: p }); reload(); }} />}
          {step === "note" && <NoteBox id={id} r={r} canDraft={d.can_draft} canApprove={d.can_approve} onSaved={(sid, note) => patch(sid, { note })} />}
        </div>
      )}
    </li>
  );
}

export function PrimeClients({ id }) {
  const [d, setD] = useState(null);
  const [open, setOpen] = useState("");
  const [only, setOnly] = useState("all");
  const [bulk, setBulk] = useState(null);
  const [running, setRunning] = useState(false);
  const load = () => api.get(`/libraries/${id}/notes`).then((r) => setD(r.data)).catch((e) => setD(e?.response?.status === 403 ? "denied" : false));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (d === null) return null;
  if (d === "denied") return <p className="text-sm text-slate-400">{PRIME} work is open only to the colleagues chosen on the Team page.</p>;
  if (!d) return <p className="text-sm text-slate-400">Couldn't load the list. Try again in a minute.</p>;
  const patch = (sid, v) => setD((x) => ({ ...x, readers: x.readers.map((r) => (r.sid === sid ? { ...r, ...v } : r)) }));
  const indMat = (key, m) => setD((x) => ({ ...x, industries: x.industries.some((i) => i.key === key) ? x.industries.map((i) => (i.key === key ? { ...i, material: m } : i)) : [...x.industries, { key, material: m }] }));
  const has = (k) => d.industries.some((i) => i.key === k && (i.material?.about || i.material?.files?.length));
  const keysOf = (r) => (r.describes === "adviser" ? ["Advisers"] : (r.industries || []).filter((i) => i !== "Other").slice(0, 3));
  const count = (k) => d.readers.filter((r) => r.state === k).length;
  const late = d.readers.filter((r) => r.overdue).length;
  const owners = [...new Set(d.readers.map((r) => r.owner_name).filter(Boolean))];
  const list = d.readers.filter((r) => only === "all" || (only === "late" ? r.overdue : only === "none" ? !r.owner_name : r.owner_name === only));
  const waiting = count("draft");
  const draftAll = async () => {
    setRunning(true); setBulk({ done: 0, failed: [] });
    let done = 0, quiet = 0; const failed = [];
    try {
      for (let k = 0; k < 20; k++) {
        // the ones that failed are passed back so the next clients get their turn
        const { data } = await api.post(`/libraries/${id}/prepared/draft-waiting`, { skip: failed.map((f) => f.sid) });
        done += data.done.length; quiet += (data.no_input || []).length; failed.push(...data.failed); setBulk({ done, failed: [...failed] });
        if (!data.left || data.stop || (!data.done.length && !data.failed.length)) break;
      }
    } catch (e) { toast.error(errMsg(e)); }
    toast.success(`${done} ${done === 1 ? "draft" : "drafts"} ready to check${quiet ? `, ${quiet} without a word from the team this month` : ""}${failed.length ? `, ${failed.length} need a hand` : ""}`);
    await load();
    setRunning(false);
  };
  return (
    <div className="space-y-3" data-testid="next-notes">
      <div className="rounded-xl border border-white/10 bg-white/[0.015] p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-slate-100">{d.own_only ? `Your ${PRIME} clients` : `${PRIME} clients`} for {d.issue || "this issue"}</h3>
            <p className="text-xs text-slate-500 mt-0.5 max-w-[70ch]">{d.own_only ? `The clients you look after. Say what matters to them this month, draft their piece, check it${d.can_approve ? ", then approve it" : " and send it for approval. Nothing reaches a client before that"}${d.due ? `. Due by ${fmtDay(d.due)}` : ""}.`
              : `Each month: draft every client's piece from their profile and the new issue, check it, approve it. The colleague who looks after a client hears on the bell when an issue is out${d.due ? `, and again if it isn't approved by ${fmtDay(d.due)}` : ""}.`}</p>
          </div>
          {d.can_draft && <button onClick={draftAll} disabled={!waiting || running} className="inline-flex items-center gap-1.5 rounded-lg bg-white text-slate-900 px-3 h-8 text-xs font-medium hover:bg-slate-200 disabled:opacity-50" data-testid="draft-all">
            {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}{running ? `Drafting, ${bulk?.done || 0} done` : `Draft all ${waiting ? `${waiting} ready` : "ready"}`}</button>}
        </div>
        <div className="flex flex-wrap gap-2 text-xs" data-testid="prime-counts">
          {Object.entries(STATE).map(([k, [n, c]]) => <span key={k} className={`rounded-full px-2.5 py-1 ${c}`}>{count(k)} {n.toLowerCase()}</span>)}
          {!!late && <span className="rounded-full px-2.5 py-1 bg-rose-400/10 text-rose-200">{late} overdue</span>}
        </div>
        {!!bulk?.failed?.length && <ul className="text-xs text-amber-200/90 space-y-0.5">{bulk.failed.map((f) => <li key={f.sid}>{f.name}: {f.why}</li>)}</ul>}
        {d.readers.length > 1 && !d.own_only && (
          <label className="text-xs text-slate-400 flex items-center gap-2">Show
            <select value={only} onChange={(e) => setOnly(e.target.value)} className="h-8 rounded-lg bg-black/20 border border-white/10 px-2 text-xs text-slate-200" data-testid="prime-filter">
              <option value="all">Everyone</option>{!!late && <option value="late">Overdue</option>}<option value="none">Nobody assigned</option>
              {owners.map((o) => <option key={o} value={o}>Looked after by {o}</option>)}
            </select>
          </label>
        )}
      </div>
      <FreePlanWarning paid={d.paid_ai} />
      {list.length ? <ul className="space-y-2">{list.map((r) => <ClientRow key={r.sid} id={id} r={r} d={d} open={open === r.sid} onOpen={() => setOpen(open === r.sid ? "" : r.sid)} patch={patch} industries={keysOf(r).filter(has)} reload={load} />)}</ul>
        : <p className="text-sm text-slate-500 flex items-center gap-2"><MessageSquare className="w-4 h-4" />{d.readers.length ? "Nobody matches." : d.own_only ? "No client is with you yet. They show here once you are given one." : `No reader is on ${PRIME} yet. Switch it on for a reader in Readers.`}</p>}
      {!d.own_only && <IndustryMaterial id={id} d={d} onChange={indMat} />}
    </div>
  );
}

export function NextIssue({ id }) {
  // the Prime reminders on the bell link here with part=prime
  const prime = !!useAuth()?.account?.user?.sees_prime; // only colleagues chosen on the Team page see the Prime clients
  const [part, setPart] = useState(() => (new URLSearchParams(window.location.search).get("part") === "prime" ? "notes" : "brief"));
  return (
    <div className="space-y-4">
      <div className="inline-flex rounded-lg border border-white/10 p-0.5" role="tablist">
        {[["brief", "Before the next issue"], ...(prime ? [["notes", `${PRIME} clients`]] : [])].map(([k, n]) => (
          <button key={k} role="tab" aria-selected={part === k} onClick={() => setPart(k)} data-testid={`next-${k}-tab`}
            className={`h-8 px-3 rounded-md text-xs ${part === k ? "bg-white/10 text-white" : "text-slate-400 hover:text-slate-200"}`}>{n}</button>
        ))}
      </div>
      {part === "brief" || !prime ? <Brief id={id} /> : <PrimeClients id={id} />}
    </div>
  );
}
