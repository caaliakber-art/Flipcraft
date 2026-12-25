import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, FileText, Loader2, PenLine, Plus, Send, ShieldAlert, Sparkles, Trash2, Upload } from "lucide-react";
import { api, errMsg } from "../lib/api";
import { PRIME } from "../lib/prime";

/* Personal edition, team side: what the communique team knows about a reader's business (a few
   lines, plus papers it uploads, for that reader or for a whole industry), and the "Prepared for
   you" piece drafted from it, which a colleague edits and approves before the reader sees it. */
const kb = (n) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const label = "text-slate-500 uppercase tracking-wider text-[10px]";
const field = "w-full rounded-lg bg-black/20 border border-white/10 p-3 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-white/30";
const ghost = "inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 h-8 text-xs text-slate-200 hover:bg-white/5 disabled:opacity-50";
const solid = "inline-flex items-center gap-1.5 rounded-lg bg-white text-slate-900 px-3 h-8 text-xs font-medium hover:bg-slate-200 disabled:opacity-50";

export function FreePlanWarning({ paid }) {
  if (paid) return null;
  return (
    <p className="flex items-start gap-2 rounded-lg border border-amber-300/20 bg-amber-300/[0.06] px-3 py-2 text-[12px] leading-relaxed text-amber-100/90" data-testid="material-warning">
      <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0 text-amber-300" />
      <span>Drafts are written with Google Gemini on its free plan, where Google may use what is sent to improve its products. Don't upload or paste confidential
        client papers (accounts, contracts, tax workings, anything under NDA). Use your own notes on the business and public or industry material until a paid key is set.</span>
    </p>
  );
}

/* What may go in and what never does. Shown beside every form and upload. */
export function ConfidentialRules({ rules }) {
  if (!rules) return null;
  return (
    <div className="rounded-lg border border-white/10 bg-black/20 px-3 py-2.5 text-[11.5px] leading-relaxed grid gap-3 sm:grid-cols-2" data-testid="confidential-rules">
      <div><p className="text-emerald-300/90 font-medium mb-0.5">Fine to add</p><ul className="list-disc pl-4 text-slate-400 space-y-0.5">{rules.ok.map((x) => <li key={x}>{x}</li>)}</ul></div>
      <div><p className="text-rose-300/90 font-medium mb-0.5">Never add</p><ul className="list-disc pl-4 text-slate-400 space-y-0.5">{rules.never.map((x) => <li key={x}>{x}</li>)}</ul></div>
    </div>
  );
}

// Typed but unsaved text survives switching steps or closing a client's row, until it is saved or the page reloads.
const kept = new Map();
function useKept(key, init) {
  const [v, setV] = useState(() => (kept.has(key) ? kept.get(key) : init));
  const set = (x) => setV((old) => { const n = typeof x === "function" ? x(old) : x; kept.set(key, n); return n; });
  const clear = () => kept.delete(key);
  return [v, set, clear];
}

// shown where the team types about a client, company or industry; a tick is asked only for files and approvals
export const REMINDER = "Public facts and general lines only. Nothing confidential.";

export function Confirm({ on, set, children, testid }) {
  return (
    <label className="flex items-start gap-2 text-[11.5px] text-slate-300 cursor-pointer select-none">
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} className="mt-0.5 accent-white" data-testid={testid} />
      <span>{children}</span>
    </label>
  );
}

export function MaterialBox({ id, scope, k, material, onChange, placeholder, testid }) {
  const [about, setAbout, forget] = useKept(`lines:${scope}:${k}`, material?.about || "");
  const [busy, setBusy] = useState("");
  const [ok, setOk] = useState(false);
  const pick = useRef(null);
  const base = `/libraries/${id}/material/${scope}/${encodeURIComponent(k)}`;
  const files = material?.files || [];
  const dirty = about.trim() !== (material?.about || "").trim();
  const save = async () => {
    setBusy("save");
    try { const { data } = await api.put(base, { about }); forget(); onChange(data.material); toast.success("Saved. Their next drafts will use it."); } catch (e) { toast.error(errMsg(e)); }
    setBusy("");
  };
  const upload = async (f) => {
    if (!f) return;
    setBusy("up");
    const fd = new FormData();
    fd.append("file", f);
    fd.append("confirmed", ok ? "1" : "");
    try { const { data } = await api.post(`${base}/files`, fd); onChange(data.material); toast.success(`${f.name} added`); } catch (e) { toast.error(errMsg(e)); }
    setBusy("");
    if (pick.current) pick.current.value = "";
  };
  const drop = async (fid, name) => {
    setBusy(fid);
    try { const { data } = await api.delete(`${base}/files/${fid}`); onChange(data.material); toast.success(`${name} removed`); } catch (e) { toast.error(errMsg(e)); }
    setBusy("");
  };
  return (
    <div className="space-y-2" data-testid={testid}>
      <textarea value={about} onChange={(e) => setAbout(e.target.value)} rows={3} maxLength={3000} placeholder={placeholder} className={field} data-testid={`${testid}-about`} />
      {!!files.length && (
        <ul className="space-y-1">
          {files.map((f) => (
            <li key={f.id} className="flex items-center gap-2 text-xs text-slate-300">
              <FileText className="w-3.5 h-3.5 text-slate-500 shrink-0" /><span className="truncate">{f.name}</span>
              <span className="text-slate-500 shrink-0">{kb(f.size)}</span>
              <button onClick={() => drop(f.id, f.name)} disabled={!!busy} aria-label={`Remove ${f.name}`} className="ml-auto p-1 rounded text-slate-500 hover:text-rose-300 hover:bg-white/5">
                {busy === f.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}</button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-slate-500" data-testid={`${testid}-reminder`}>{REMINDER}</p>
      <Confirm on={ok} set={setOk} testid={`${testid}-ok`}>Before uploading a file: nothing in it is confidential, no working papers, unpublished figures, notices, disputes or deals.</Confirm>
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={save} disabled={!!busy || !dirty} className={ghost} data-testid={`${testid}-save`}>
          {busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}Save lines</button>
        <button onClick={() => pick.current?.click()} disabled={!!busy || files.length >= 6 || !ok} className={ghost} data-testid={`${testid}-upload`}>
          {busy === "up" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}Upload a file</button>
        <span className="text-[11px] text-slate-500">PDF, Word or text, up to 10 MB</span>
        <input ref={pick} type="file" hidden accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
          onChange={(e) => upload(e.target.files?.[0])} data-testid={`${testid}-file`} />
      </div>
    </div>
  );
}

const blank = { title: "", intro: "", points: [{ head: "", body: "", page: null }] };

export function PreparedEditor({ id, r, canDraft, canApprove = true, hasMaterial, onSaved, missing = [], onSetup }) {
  const [p, setP] = useState(r.prepared?.title ? { title: r.prepared.title, intro: r.prepared.intro || "", points: r.prepared.points || [] } : blank);
  const [busy, setBusy] = useState("");
  const [peek, setPeek] = useState(false);
  const [clean, setClean] = useState(false);
  const status = r.prepared?.status;
  const first = (r.name || "").split(" ")[0] || "them";
  const set = (k, v) => setP((x) => ({ ...x, [k]: v }));
  const setPt = (i, k, v) => setP((x) => ({ ...x, points: x.points.map((pt, j) => (j === i ? { ...pt, [k]: v } : pt)) }));
  const draft = async () => {
    setBusy("draft");
    try { const { data } = await api.post(`/libraries/${id}/prepared/${r.sid}/draft`); setP(data.draft); onSaved(r.sid, data.prepared); toast.success("Draft ready. Check every point against your material before approving."); } catch (e) { toast.error(errMsg(e)); }
    setBusy("");
  };
  const locked = !canApprove && status === "published"; // only whoever approves changes what the client sees
  const save = async (publish, ask = false) => {
    setBusy(publish ? "pub" : ask ? "ask" : "save");
    try { const { data } = await api.put(`/libraries/${id}/prepared/${r.sid}`, { ...p, publish, ask_approval: ask, nothing_confidential: publish && clean }); onSaved(r.sid, data.prepared); toast.success(publish ? `Approved. ${first} sees it in their space now.` : ask ? "Sent for approval" : "Saved as a draft"); } catch (e) { toast.error(errMsg(e)); }
    setBusy("");
  };
  const ready = p.title.trim() && p.points.some((x) => x.head.trim() && x.body.trim());
  return (
    <div className="space-y-2" data-testid={`prep-${r.sid}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={`text-[11px] rounded-full px-2 py-0.5 ${status === "published" ? "bg-emerald-400/10 text-emerald-300" : status === "draft" ? "bg-amber-300/10 text-amber-200" : "bg-white/5 text-slate-400"}`}>
          {status === "published" ? `Approved by ${r.prepared.by_name}, showing` : status === "draft" ? (r.prepared.asked_at ? `Sent for approval by ${r.prepared.asked_by}, not shown yet` : "Draft, not shown") : "Not prepared yet"}
        </span>
        {!!r.prepared?.sources?.length && <span className="text-[11px] text-slate-500 truncate">From: {r.prepared.sources.join(", ")}</span>}
      </div>
      <fieldset disabled={locked} className="space-y-2 min-w-0">
      <input value={p.title} onChange={(e) => set("title", e.target.value)} maxLength={160} placeholder={`Title, for example: December for ${r.organisation || "their business"}`} className={field} data-testid={`prep-title-${r.sid}`} />
      <textarea value={p.intro} onChange={(e) => set("intro", e.target.value)} rows={2} maxLength={600} placeholder="One or two lines on what you looked at for them" className={field} />
      {p.points.map((pt, i) => (
        <div key={i} className="rounded-lg border border-white/10 p-2 space-y-1.5">
          <div className="flex items-center gap-2">
            <input value={pt.head} onChange={(e) => setPt(i, "head", e.target.value)} maxLength={160} placeholder={`Point ${i + 1}`} className={`${field} py-2 flex-1 min-w-0`} />
            <input value={pt.page || ""} onChange={(e) => setPt(i, "page", parseInt(e.target.value, 10) || null)} inputMode="numeric" placeholder="Page" aria-label="Issue page" className={`${field.replace("w-full", "")} py-2 w-20 shrink-0`} />
            <button onClick={() => set("points", p.points.filter((_, j) => j !== i))} aria-label="Remove point" className="p-2 rounded text-slate-500 hover:text-rose-300 hover:bg-white/5"><Trash2 className="w-3.5 h-3.5" /></button>
          </div>
          <textarea value={pt.body} onChange={(e) => setPt(i, "body", e.target.value)} rows={3} maxLength={900} placeholder="What changes for their business, and the first thing their team could check" className={field} />
        </div>
      ))}
      {p.points.length < 5 && <button onClick={() => set("points", [...p.points, { head: "", body: "", page: null }])} className="text-xs text-slate-400 hover:text-slate-200 inline-flex items-center gap-1"><Plus className="w-3.5 h-3.5" />Add a point</button>}
      </fieldset>
      {canApprove && <Confirm on={clean} set={setClean} testid={`prep-clean-${r.sid}`}>Before approving: I have checked every point, and it reveals nothing {first} or their company told us in confidence.</Confirm>}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {canDraft && !locked && <button onClick={draft} disabled={!!busy || !hasMaterial} title={hasMaterial ? "" : "Add your lines or a file first"} className={ghost} data-testid={`prep-draft-${r.sid}`}>
          {busy === "draft" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}Draft from our material</button>}
        <button onClick={() => setPeek(true)} disabled={!ready} className={ghost} data-testid={`prep-preview-${r.sid}`}><FileText className="w-3.5 h-3.5" />Preview as {first}</button>
        {!locked && <button onClick={() => save(false)} disabled={!!busy} className={ghost}>{busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <PenLine className="w-3.5 h-3.5" />}Save draft</button>}
        {!canApprove && !locked && <button onClick={() => save(false, true)} disabled={!!busy || !ready} className={solid} data-testid={`prep-ask-${r.sid}`}>
          {busy === "ask" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}{r.prepared?.asked_at ? "Send again" : "Send for approval"}</button>}
        {canApprove && <button onClick={() => save(true)} disabled={!!busy || !ready || !clean} className={solid} data-testid={`prep-publish-${r.sid}`}>
          {busy === "pub" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : status === "published" ? <Check className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}{status === "published" ? "Update what they see" : "Approve and show"}</button>}
      </div>
      {locked && <p className="text-[11px] text-slate-500">This is with the client now. Ask {r.prepared.by_name} if it needs a change.</p>}
      {!hasMaterial && <p className="text-[11px] text-slate-500" data-testid={`prep-missing-${r.sid}`}>
        The draft is built from the client profile. Still needed{missing.length ? `: ${missing.join("; ")}` : ""}.
        {onSetup && <button onClick={onSetup} className="ml-1.5 text-sky-300 hover:text-sky-200 underline underline-offset-2">Go to step 1</button>} You can also write it by hand.</p>}
      {status === "published" && <p className="text-[11px] text-slate-500">{r.prepared.seen_at ? `${first} opened it on ${new Date(r.prepared.seen_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}${r.prepared.opens > 1 ? `, ${r.prepared.opens} times so far` : ""}.` : `${first} hasn't opened it yet.`}</p>}
      {peek && <ClientPreview p={p} name={first} by={r.prepared?.by_name} onClose={() => setPeek(false)} />}
    </div>
  );
}

export function IndustryMaterial({ id, d, onChange }) {
  const [add, setAdd] = useState("");
  const shown = d.industries.map((x) => x.key);
  const list = [...d.industries, ...(add && !shown.includes(add) ? [{ key: add, material: null }] : [])];
  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.015] p-4 space-y-3" data-testid="industry-material">
      <div>
        <h3 className="text-sm font-medium text-slate-100">What we know about an industry</h3>
        <p className="text-xs text-slate-500 mt-0.5">Shared by every {PRIME} reader in that industry, alongside what you add for each reader.</p>
      </div>
      {list.map((x) => (
        <div key={x.key} className="space-y-1.5">
          <p className="text-xs text-slate-300 font-medium">{x.key}</p>
          <MaterialBox id={id} scope="industry" k={x.key} material={x.material} onChange={(m) => onChange(x.key, m)} testid={`ind-${x.key.replace(/\W+/g, "-")}`}
            placeholder={`How ${x.key.toLowerCase()} businesses work, what they watch each month, terms the team uses with them.`} />
        </div>
      ))}
      <label className="flex items-center gap-2 text-xs text-slate-400">Add an industry
        <select value="" onChange={(e) => setAdd(e.target.value)} className="h-8 rounded-lg bg-black/20 border border-white/10 px-2 text-xs text-slate-200" data-testid="industry-add">
          <option value="">Choose</option>
          {d.all_industries.filter((k) => !shown.includes(k) && k !== add).map((k) => <option key={k} value={k}>{k}</option>)}
        </select>
      </label>
    </section>
  );
}

export { label };

/* Set up once per Prime client: what quick sign-up left out (company, role, industries), who looks
   after them, and a short guided profile in the team's own words. */
const COMPANY_KEYS = ["earns", "operates"];

export function ClientSetup({ id, r, d, onReader, onMaterial, onChanged, saver }) {
  const [who, setWho, forgetWho] = useKept(`who:${r.sid}`, { organisation: r.organisation || "", designation: r.designation || "", industries: r.industries || [] });
  const [owner, setOwner, forgetOwner] = useKept(`owner:${r.sid}`, r.material?.owner_uid || "");
  // what is saved for this client and their company; the form shows it, and only answers someone typed are sent back
  const saved = () => {
    const mine = r.material?.profile || {}, co = r.company?.profile || {};
    return Object.fromEntries(d.questions.map((q) => [q.key, (COMPANY_KEYS.includes(q.key) && r.company_key ? co[q.key] || mine[q.key] : mine[q.key]) || ""]));
  };
  const [prof, setProf, forgetProf] = useKept(`prof:${r.sid}`, saved());
  const [dirty, setDirty, forgetDirty] = useKept(`dirty:${r.sid}`, new Set());
  const savedKey = JSON.stringify([r.company_key, r.company?.profile, r.material?.profile]);
  // after Save details puts them in a company that already has answers, or a colleague saves, show what is saved
  useEffect(() => {
    const now = saved();
    setProf((p) => Object.fromEntries(Object.keys(now).map((k) => [k, dirty.has(k) ? p[k] : now[k]])));
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState("");
  const inds = d.all_industries_for_setup || [];
  const toggle = (i) => setWho((w) => ({ ...w, industries: w.industries.includes(i) ? w.industries.filter((x) => x !== i) : w.industries.length < 3 ? [...w.industries, i] : w.industries }));
  // one Save for the whole step: details first (the company decides where company answers go), then the answers typed
  const whoDirty = who.organisation !== (r.organisation || "") || who.designation !== (r.designation || "") || JSON.stringify(who.industries) !== JSON.stringify(r.industries || []);
  const ownerDirty = owner !== (r.material?.owner_uid || "");
  const unsaved = whoDirty || ownerDirty || dirty.size > 0;
  const saveAll = async ({ quiet = false } = {}) => {
    setBusy("save");
    try {
      if (whoDirty) { const { data } = await api.put(`/libraries/${id}/prime/${r.sid}/reader`, who); onReader(r.sid, data.reader); }
      if (ownerDirty) { const m = await api.put(`/libraries/${id}/material/reader/${r.sid}`, { owner_uid: owner }); onMaterial(r.sid, m.data.material); }
      if (dirty.size) {
        // only the answers typed here: a blank form never wipes what a colleague saved; the server files company answers with the company
        const typed = Object.fromEntries(Object.entries(prof).filter(([k]) => dirty.has(k)));
        const { data } = await api.put(`/libraries/${id}/material/reader/${r.sid}`, { profile: typed });
        onMaterial(r.sid, data.material);
        setDirty(new Set());
      }
      forgetWho(); forgetOwner(); forgetProf(); forgetDirty();
      if (!quiet) toast.success("Saved. Every draft from now on uses it.");
      await onChanged?.();
      setBusy("");
      return true;
    } catch (e) { toast.error(errMsg(e)); setBusy(""); return false; }
  };
  // the row asks before leaving this step, so typed answers are never lost
  if (saver) saver.current = { unsaved, save: () => saveAll({ quiet: true }) };
  const mate = d.colleagues.find((c) => c.uid === owner);
  const need = ["earns", "decides"].filter((k) => !(prof[k] || "").trim());
  return (
    <div className="space-y-4" data-testid={`setup-${r.sid}`}>
      {d.own_only ? (
        <div className="text-xs text-slate-400" data-testid={`setup-facts-${r.sid}`}>
          <p className="text-sm text-slate-200">{[r.designation, r.organisation].filter(Boolean).join(", ") || "Company and role not set yet"}</p>
          <p className="mt-0.5">{(r.industries || []).join(", ") || "Industry not set yet"}. Ask the owner if any of this needs a change.</p>
        </div>
      ) : <>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-xs text-slate-400 space-y-1"><span>Company</span><input value={who.organisation} onChange={(e) => setWho({ ...who, organisation: e.target.value })} className={`${field} py-2`} data-testid={`setup-org-${r.sid}`} /></label>
        <label className="text-xs text-slate-400 space-y-1"><span>Their role</span><input value={who.designation} onChange={(e) => setWho({ ...who, designation: e.target.value })} placeholder="As they describe it, for example CFO" className={`${field} py-2`} /></label>
      </div>
      <div className="text-xs text-slate-400">
        <p className="mb-1">Industries, up to three</p>
        <div className="flex flex-wrap gap-1.5">
          {inds.map((i) => <button key={i} onClick={() => toggle(i)} className={`h-7 px-2.5 rounded-full border text-[11.5px] ${who.industries.includes(i) ? "bg-white text-slate-900 border-white" : "border-white/15 text-slate-300 hover:bg-white/5"}`}>{i}</button>)}
        </div>
      </div>
      <label className="text-xs text-slate-400 flex flex-wrap items-center gap-2">Looked after by
        <select value={owner} onChange={(e) => setOwner(e.target.value)} className="h-8 rounded-lg bg-black/20 border border-white/10 px-2 text-xs text-slate-200" data-testid={`setup-owner-${r.sid}`}>
          <option value="">Choose a colleague</option>
          {d.colleagues.map((c) => <option key={c.uid} value={c.uid}>{c.name}{c.title ? `, ${c.title}` : ""}</option>)}
        </select>
        {mate && !mate.can_open && <span className="text-amber-200/80">Gets the reminders. They can open this client once the Team page gives them the Preparer level.</span>}
      </label>
      </>}
      <div className="pt-1 space-y-2">
        <p className={label}>Client profile, in your own words</p>
        <ConfidentialRules rules={d.rules} />
        {d.questions.map((q, qi) => (
          <label key={q.key} className="block text-xs space-y-1">
            {qi === 0 && r.company_key && <span className="block text-[11px] text-slate-500 pb-1">About {r.organisation}{r.company_shared_with?.length ? `, shared with ${r.company_shared_with.join(", ")}` : ", shared with anyone else you add from the same company"}</span>}
            {qi === COMPANY_KEYS.length && r.company_key && <span className="block text-[11px] text-slate-500 pt-2 pb-1">About {(r.name || "").split(" ")[0] || "them"} in particular</span>}
            <span className={`text-slate-200 ${q.key === "never" ? "text-rose-200/90" : ""}`}>{q.q}{["earns", "decides"].includes(q.key) && <span className="text-slate-500"> (needed)</span>}</span>
            <textarea value={prof[q.key] || ""} onChange={(e) => { setProf({ ...prof, [q.key]: e.target.value }); setDirty((x) => new Set(x).add(q.key)); }} rows={2} maxLength={600} placeholder={q.hint} className={field} data-testid={`prof-${q.key}-${r.sid}`} />
          </label>
        ))}
        <p className="text-[11px] text-slate-500" data-testid={`prof-reminder-${r.sid}`}>{REMINDER}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={() => saveAll()} disabled={!!busy || !unsaved} className={solid} data-testid={`prof-save-${r.sid}`}>{busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}{unsaved ? "Save" : "Saved"}</button>
          {unsaved && <span className="text-[11px] text-amber-200/80">Not saved yet. Moving to step 2 saves it too.</span>}
          {!unsaved && !!need.length && <span className="text-[11px] text-slate-500">Drafts can start once "{d.questions.find((q) => q.key === need[0])?.q}" is answered{need.length > 1 ? `, and "${d.questions.find((q) => q.key === need[1])?.q}"` : ""}, or a file is added.</span>}
        </div>
      </div>
    </div>
  );
}

/* The piece as the client will see it, before anyone approves it. */
export function ClientPreview({ p, name, by, onClose }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" onClick={onClose} role="dialog" aria-modal="true" style={{ fontFamily: "Roboto, system-ui, sans-serif" }} data-testid="client-preview">
      <article onClick={(e) => e.stopPropagation()} className="relative w-full max-w-[620px] max-h-[88vh] overflow-y-auto rounded-3xl bg-[#fbf8f2] text-[#1b2f45] px-8 pt-7 pb-7">
        <p className="text-[11px] uppercase tracking-[0.16em] text-[#8a6d2f]">Preview: what {name} sees</p>
        <h3 className="mt-2 text-[24px] font-light leading-tight">{p.title || "Title"}</h3>
        {p.intro && <p className="mt-3 text-[15px] leading-relaxed text-[#2c4158]">{p.intro}</p>}
        <ol className="mt-5 space-y-4">
          {p.points.filter((x) => x.head || x.body).map((pt, i) => (
            <li key={i} className="border-t border-[#1b2f45]/10 pt-4 flex gap-3.5">
              <span className="text-[13px] text-[#8a6d2f] w-5 shrink-0 pt-0.5">{String(i + 1).padStart(2, "0")}</span>
              <div><h4 className="text-[16px] font-medium leading-snug">{pt.head}</h4><p className="mt-1 text-[14.5px] leading-relaxed text-[#2c4158] whitespace-pre-line">{pt.body}</p>
                {pt.page && <p className="mt-1.5 text-[12.5px] font-medium text-[#204262]">Page {pt.page} of the issue</p>}</div>
            </li>
          ))}
        </ol>
        <p className="mt-6 pt-4 border-t border-[#1b2f45]/10 text-[12.5px] text-[#44546a]">{by || "Your name"} · signed when approved</p>
        <button onClick={onClose} className="mt-5 h-9 px-4 rounded-full bg-[#1b2f45] text-white text-sm">Close preview</button>
      </article>
    </div>
  );
}

/* What the colleague who knows the client wants to tell them this month. Optional, kept with the issue,
   and the first thing the draft builds on. Typed lines need no tick; a file does. */
export function MonthBox({ id, r, onChange }) {
  const [text, setText, forget] = useKept(`month:${r.sid}:${r.month?.updated_at || ""}`, r.month?.text || "");
  const [busy, setBusy] = useState("");
  const [ok, setOk] = useState(false);
  const pick = useRef(null);
  const first = (r.name || "").split(" ")[0] || "them";
  const base = `/libraries/${id}/prime/${r.sid}/month`;
  const dirty = text.trim() !== (r.month?.text || "").trim();
  const files = r.month?.files || [];
  const save = async () => {
    setBusy("save");
    try { const { data } = await api.put(base, { text }); forget(); onChange(data.month); toast.success("Saved. The next draft starts from it."); } catch (e) { toast.error(errMsg(e)); }
    setBusy("");
  };
  const upload = async (f) => {
    if (!f) return;
    setBusy("up");
    const fd = new FormData();
    fd.append("file", f);
    fd.append("confirmed", ok ? "1" : "");
    try { const { data } = await api.post(`${base}/files`, fd); onChange(data.month); toast.success("Added"); } catch (e) { toast.error(errMsg(e)); }
    if (pick.current) pick.current.value = "";
    setBusy("");
  };
  const drop = async (fid) => {
    setBusy(fid);
    try { const { data } = await api.delete(`${base}/files/${fid}`); onChange(data.month); } catch (e) { toast.error(errMsg(e)); }
    setBusy("");
  };
  return (
    <div className="rounded-xl border border-[#c79a3f]/25 bg-[#c79a3f]/[0.04] p-3 space-y-2" data-testid={`month-${r.sid}`}>
      <div>
        <p className="text-sm text-slate-100">What do we want to tell {first} this month?</p>
        <p className="text-[11px] text-slate-500">Two or three lines from whoever knows them best: which updates matter to them and why. The draft leads with this. Optional, but a piece without it reads more general.</p>
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={3000} className={field} data-testid={`month-text-${r.sid}`}
        placeholder="For example: lead with the export refund change, they file in January; skip the TDS item, their team has it covered." />
      {r.last_month?.text && !text && <p className="text-[11px] text-slate-500">Last time{r.last_month.issue ? ` (${r.last_month.issue})` : ""}: {r.last_month.text}</p>}
      {!!files.length && (
        <ul className="space-y-1">{files.map((f) => (
          <li key={f.id} className="flex items-center gap-2 text-xs text-slate-300"><FileText className="w-3.5 h-3.5 text-slate-500" />{f.name}
            <button onClick={() => drop(f.id)} disabled={!!busy} aria-label={`Remove ${f.name}`} className="ml-auto p-1 rounded text-slate-500 hover:text-rose-300">
              {busy === f.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}</button></li>))}</ul>
      )}
      <p className="text-[11px] text-slate-500">{REMINDER}</p>
      <Confirm on={ok} set={setOk} testid={`month-ok-${r.sid}`}>Before uploading a file: nothing in it is confidential.</Confirm>
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={save} disabled={!!busy || !dirty} className={ghost} data-testid={`month-save-${r.sid}`}>
          {busy === "save" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}Save</button>
        <button onClick={() => pick.current?.click()} disabled={!!busy || files.length >= 2 || !ok} className={ghost}>
          {busy === "up" ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}Upload a short note</button>
        {r.month?.by_name && <span className="text-[11px] text-slate-500">By {r.month.by_name}</span>}
        <input ref={pick} type="file" hidden accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain" onChange={(e) => upload(e.target.files?.[0])} />
      </div>
    </div>
  );
}
