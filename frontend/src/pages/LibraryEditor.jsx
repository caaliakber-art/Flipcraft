import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, CalendarPlus, Code2, Download, ExternalLink, Factory, FileUp, Headphones, Link2, Loader2, LogOut, MessageCircleQuestion, Trash2 } from "lucide-react";
import { useAuth } from "../lib/auth";
import { TeamAlerts } from "../components/TeamAlerts";
import { Inbox } from "../components/Inbox";
import { toast } from "sonner";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { api, copyText, errMsg, fileUrl } from "../lib/api";
import { Comments, Questions, Subscribers } from "../components/LibraryInsights";
import { Insights } from "../components/Insights";
import { Invites } from "../components/Invites";
import { NextIssue, PrimeClients } from "../components/NextIssue";
import { SpotVideos } from "../components/SpotVideos";
import { PRIME } from "../lib/prime";
import { RemoveLibrary } from "../components/RemoveLibrary";
import EmailLink from "../components/EmailLink";
import { AudioDialog, AudioQueueDialog, DatesDialog, LensDialog, datesLabel } from "../components/IssueTools";

const Field = ({ label, children }) => (
  <label className="block space-y-1.5">
    <span className="text-xs font-medium text-slate-400">{label}</span>
    {children}
  </label>
);

/* Issues converted before pages were made sharper can be re-created here, ten at a
   time, so the storage provider's daily download allowance is never strained. */
function SharpenPages({ id }) {
  const [st, setSt] = useState(null);
  const load = useCallback(() => api.get(`/libraries/${id}/refresh`).then((r) => setSt(r.data)).catch(() => {}), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (!st?.running) return undefined; const t = setInterval(load, 4000); return () => clearInterval(t); }, [st?.running, load]);
  if (!st || (!st.pending && !st.running)) return null;
  const start = async () => { try { const { data } = await api.post(`/libraries/${id}/refresh`, null, { params: { limit: 10 } }); setSt(data); } catch (e) { toast.error(errMsg(e)); } };
  return (
    <section className="rounded-xl border border-blue-400/30 bg-blue-400/5 p-4 flex flex-wrap items-center gap-3" data-testid="sharpen-pages">
      <div className="flex-1 min-w-[220px]">
        <p className="font-medium text-sm">Sharper pages for older issues</p>
        <p className="text-xs text-slate-400 mt-0.5">{st.running ? `Re-creating ${st.done} of ${st.total}... Readers can keep reading meanwhile.` : `${st.pending} issue${st.pending === 1 ? "" : "s"} still use the older, softer page images. They're re-created ten at a time; doing a batch a day keeps storage use low.`}</p>
      </div>
      {!st.running && <Button size="sm" onClick={start} data-testid="sharpen-start">Re-create {Math.min(10, st.pending)} issue{Math.min(10, st.pending) === 1 ? "" : "s"}</Button>}
      {st.running && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
    </section>
  );
}

const SHELF_OPTS = [["monthly", "Monthly Communique"], ["special", "Special Communiques"], ["articles", "Articles"], ["presentations", "Presentations & Budget"]];
const shelfOf = (i) => i.shelf || (i.special ? "special" : "monthly");

const TABS = [["issues", "Issues"], ["readers", "Readers"], ["invites", "Invitations"], ["stats", "Insights"], ["next", "Next issue"], ["videos", "Spots videos"], ["conversations", "Questions and comments"], ["settings", "Settings and sharing"]];

// a preparer's small dashboard: the same tab names in the address, so links on the bell open the right one
const prepTabs = (prime) => [["issues", "Issues"], ...(prime ? [["next", `My ${PRIME} clients`]] : []), ["conversations", "Comments"]];

export default function LibraryEditor() {
  const { id } = useParams();
  const { account, logout } = useAuth();
  const prep = !!account?.preparer;
  const tabs = prep ? prepTabs(account.prepares_prime) : TABS;
  const nav = useNavigate();
  const [lib, setLib] = useState(null);
  const [form, setForm] = useState({ title: "", subtitle: "", pitch_title: "", pitch_text: "", offer_credentials: false });
  const [items, setItems] = useState([]);
  const [dirty, setDirty] = useState(false);
  const [waiting, setWaiting] = useState(0);
  const [queue, setQueue] = useState([]);
  const [datesFor, setDatesFor] = useState(null);
  const [audioFor, setAudioFor] = useState(null);
  const [audioQueue, setAudioQueue] = useState(false);
  const [lensFor, setLensFor] = useState(null);
  const [upShelf, setUpShelf] = useState("");
  const [view, setView] = useState("all");
  const [params, setParams] = useSearchParams();
  const tab = tabs.some(([k]) => k === params.get("tab")) ? params.get("tab") : "issues";
  const setTab = (k) => setParams((p) => { p.set("tab", k); return p; }, { replace: true });
  const fileRef = useRef(null);

  const apply = (data, keepEdits = false) => {
    setLib(data);
    if (!keepEdits) { setForm({ title: data.title, subtitle: data.subtitle, pitch_title: data.pitch_title || "", pitch_text: data.pitch_text || "", offer_credentials: !!data.offer_credentials, archive_gate: data.archive_gate !== false }); setItems(data.items); setDirty(false); }
    else setItems((cur) => data.items.map((i) => cur.find((c) => c.flipbook_id === i.flipbook_id) ? { ...i, ...pick(cur.find((c) => c.flipbook_id === i.flipbook_id)) } : i));
  };
  const pick = (i) => ({ label: i.label, date: i.date, special: i.special, kind: i.kind, shelf: i.shelf || "", deadlines: i.deadlines || [] });
  const load = useCallback((keep = false) => api.get(`/libraries/${id}`).then((r) => apply(r.data, keep)).catch((e) => { toast.error(errMsg(e)); nav("/"); }), [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const processing = items.some((i) => i.status === "processing") || queue.some((q) => q.state === "uploading");
  useEffect(() => { if (!processing) return; const t = setInterval(() => load(true), 2500); return () => clearInterval(t); }, [processing, load]);

  const addFiles = async (files) => {
    const pdfs = [...files].filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name));
    if (!pdfs.length) return toast.error("Choose PDF files");
    setQueue((q) => [...q, ...pdfs.map((f) => ({ name: f.name, state: "waiting" }))]);
    for (const f of pdfs) {
      setQueue((q) => q.map((x) => (x.name === f.name ? { ...x, state: "uploading" } : x)));
      // If the server is briefly unreachable (waking up or restarting), wait and try again
      // instead of giving up, so a long batch of uploads doesn't silently lose files.
      const transient = (e) => !e?.response || [502, 503, 504, 520, 521, 522, 524].includes(e.response.status);
      let book = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          if (!book) {
            const fd = new FormData();
            fd.append("file", f);
            book = (await api.post("/flipbooks", fd)).data;
          }
          const { data } = await api.post(`/libraries/${id}/items`, { flipbook_id: book.id, filename: f.name, shelf: upShelf });
          apply(data, true);
          setQueue((q) => q.map((x) => (x.name === f.name ? { ...x, state: "done" } : x)));
          break;
        } catch (e) {
          if (transient(e) && attempt < 4) {
            setQueue((q) => q.map((x) => (x.name === f.name ? { ...x, state: "retrying" } : x)));
            await new Promise((r) => setTimeout(r, [5000, 15000, 30000, 45000][attempt]));
            continue;
          }
          setQueue((q) => q.map((x) => (x.name === f.name ? { ...x, state: "failed", error: errMsg(e) } : x)));
          break;
        }
      }
    }
  };

  const setItem = (fid, patch) => { setItems((l) => l.map((i) => (i.flipbook_id === fid ? { ...i, ...patch } : i))); setDirty(true); };
  const remove = (fid) => { setItems((l) => l.filter((i) => i.flipbook_id !== fid)); setDirty(true); };
  const save = async () => {
    try {
      const { data } = await api.put(`/libraries/${id}`, { ...(prep ? {} : form), items: items.map((i) => ({ flipbook_id: i.flipbook_id, ...pick(i) })) });
      apply(data);
      toast.success(prep ? "Saved" : "Library saved");
    } catch (e) { toast.error(errMsg(e)); }
  };

  if (!lib) return <div className="min-h-screen bg-[#0B0F17] grid place-items-center"><Loader2 className="w-6 h-6 text-slate-500 animate-spin" /></div>;
  const url = `${window.location.origin}/library/${lib.slug}`;
  const embed = `<iframe src="${window.location.origin}/embed/library/${lib.slug}" title="${lib.title}" style="width:100%;height:90vh;min-height:640px;border:0;border-radius:12px" allow="fullscreen" loading="lazy"></iframe>`;

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-50">
      <header className="border-b border-white/10 sticky top-0 bg-[#0B0F17]/90 backdrop-blur z-10">
        <div className="max-w-6xl mx-auto px-6 h-16 flex items-center gap-3">
          {!prep && <Button asChild variant="ghost" size="icon"><Link to="/" aria-label="Back to dashboard"><ArrowLeft className="w-4 h-4" /></Link></Button>}
          <span className="font-display font-semibold truncate">{lib.title}</span>
          <div className="ml-auto flex gap-2">
            <EditorBell onWaiting={(w) => setWaiting(w[id] || 0)} />
            <Button variant="secondary" asChild><a href={url} target="_blank" rel="noopener noreferrer"><ExternalLink className="w-4 h-4 sm:mr-2" /><span className={prep ? "hidden sm:inline" : ""}>{prep ? "Read" : "Open library"}</span></a></Button>
            {(!prep || tab === "issues" || dirty) && <Button onClick={save} disabled={!dirty} data-testid="library-save">Save changes</Button>}
            {prep && <Button variant="ghost" size="icon" onClick={logout} title="Sign out" aria-label="Sign out"><LogOut className="w-4 h-4" /></Button>}
          </div>
        </div>
      </header>

      <nav className="border-b border-white/10 bg-[#0B0F17]">
        <div className="max-w-6xl mx-auto px-6 flex gap-6 overflow-x-auto" role="tablist" aria-label="Library sections">
          {tabs.map(([k, n]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} data-testid={`editor-tab-${k}`}
              className={`relative h-11 text-sm whitespace-nowrap shrink-0 transition-colors ${tab === k ? "text-white font-medium" : "text-slate-400 hover:text-slate-200"}`}>
              {n}{k === "issues" && <span className="ml-1.5 text-xs text-slate-500">{items.length}</span>}
              {k === "conversations" && waiting > 0 && <span className="ml-1.5 inline-grid place-items-center min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400/20 text-amber-300 text-[11px]" title="Waiting for a reply" data-testid="tab-waiting">{waiting}</span>}
              <span className={`absolute inset-x-0 bottom-0 h-0.5 rounded-full ${tab === k ? "bg-white" : "bg-transparent"}`} />
            </button>
          ))}
        </div>
      </nav>

      <main className="max-w-6xl mx-auto px-6 py-6">
        {tab === "issues" && (
        <div className="space-y-4">
          <section
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => { e.preventDefault(); addFiles(e.dataTransfer.files); }}
            className="rounded-xl border border-dashed border-white/20 px-4 py-3 hover:border-blue-400/60 transition-colors"
          >
            <div className="flex flex-wrap items-center gap-3">
            <FileUp className="w-5 h-5 text-slate-400 shrink-0" />
            <div className="flex-1 min-w-[220px]">
              <p className="text-sm font-medium">Drop PDFs here to add issues</p>
              <p className="text-xs text-slate-400">Month and year are read from the file name, e.g. “Monthly Communique_October 2026.pdf”.</p>
            </div>
            <input ref={fileRef} type="file" accept="application/pdf" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} data-testid="library-file-input" />
            <div className="flex flex-wrap items-center gap-2">
              <select value={upShelf} onChange={(e) => setUpShelf(e.target.value)} className="h-10 rounded-md bg-black/30 border border-white/10 px-2 text-sm" aria-label="Add to shelf" data-testid="upload-shelf">
                <option value="">Shelf: decide from file name</option>
                {SHELF_OPTS.map(([k, n]) => <option key={k} value={k}>Add to {n}</option>)}
              </select>
              <Button variant="secondary" size="sm" onClick={() => fileRef.current.click()}>Choose PDFs</Button>
            </div>
            </div>
            {queue.length > 0 && (
              <ul className="mt-3 text-left text-sm space-y-1 max-h-40 overflow-y-auto">
                {queue.map((q) => (
                  <li key={q.name} className="flex justify-between gap-3">
                    <span className="truncate text-slate-300">{q.name}</span>
                    <span className={q.state === "failed" ? "text-red-400" : q.state === "done" ? "text-emerald-400" : q.state === "retrying" ? "text-amber-300" : "text-slate-400"}>{q.state === "failed" ? q.error : q.state === "done" ? "Added" : q.state === "uploading" ? "Uploading" : q.state === "retrying" ? "Server busy, retrying..." : "Waiting"}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {!prep && <SharpenPages id={id} />}

          <section className="space-y-3">
            <div className="flex items-center gap-3">
              <h2 className="font-display font-semibold">Issues <span className="text-slate-500 text-sm ml-1">{items.length}</span></h2>
              {!prep && items.some((i) => i.status === "ready") && <Button variant="ghost" size="sm" onClick={() => setAudioQueue(true)} data-testid="audio-queue"><Headphones className="w-4 h-4 mr-1.5" />Read every issue aloud</Button>}
              {items.some((i) => i.status === "failed") && (
                <Button variant="secondary" size="sm" className="ml-auto" data-testid="remove-failed"
                  onClick={() => { setItems((l) => l.filter((i) => i.status !== "failed")); setDirty(true); toast.message("Interrupted uploads removed. Save changes, then upload those PDFs again."); }}>
                  Remove {items.filter((i) => i.status === "failed").length} interrupted upload{items.filter((i) => i.status === "failed").length === 1 ? "" : "s"}
                </Button>
              )}
            </div>
            {items.length === 0 && <p className="text-sm text-slate-400">No issues yet. Add PDFs above.</p>}
            {items.length > 0 && (
              <div className="flex flex-wrap gap-2 text-sm">
                {[["all", "All"], ...SHELF_OPTS].map(([k, n]) => {
                  const c = k === "all" ? items.length : items.filter((i) => shelfOf(i) === k).length;
                  return <button key={k} onClick={() => setView(k)} className={`h-8 px-3 rounded-full ${view === k ? "bg-white text-slate-900" : "border border-white/10 text-slate-300 hover:bg-white/5"}`}>{n} <span className="opacity-60">{c}</span></button>;
                })}
              </div>
            )}
            <div className="divide-y divide-white/5 rounded-xl border border-white/10">
              {items.filter((i) => view === "all" || shelfOf(i) === view).map((it) => (
                <div key={it.flipbook_id} className="flex items-center gap-4 p-3" data-testid={`library-item-${it.flipbook_id}`}>
                  <div className="w-12 shrink-0">{it.thumb ? <img src={fileUrl(it.thumb)} alt="" className="w-12 rounded-sm" /> : <div className="w-12 aspect-[3/4] rounded-sm bg-white/5 grid place-items-center"><Loader2 className="w-4 h-4 animate-spin text-slate-500" /></div>}</div>
                  <div className="flex-1 grid sm:grid-cols-[1fr_140px] gap-2 min-w-0">
                    <Input value={it.label} onChange={(e) => setItem(it.flipbook_id, { label: e.target.value })} aria-label="Label" />
                    <Input type="month" value={it.date} onChange={(e) => setItem(it.flipbook_id, { date: e.target.value })} aria-label="Issue month" />
                    {it.special && <Input value={it.kind} onChange={(e) => setItem(it.flipbook_id, { kind: e.target.value })} placeholder={shelfOf(it) === "articles" ? "Title, e.g. Taxing GCCs" : shelfOf(it) === "presentations" ? "Title, e.g. Union Budget 2026" : "Edition name, e.g. AIF edition"} className="sm:col-span-2" />}
                    {it.status === "processing" && <p className="text-xs text-slate-400 sm:col-span-2">Preparing pages {it.pages_done}/{it.page_count || "…"}</p>}
                    {it.status === "failed" && <p className="text-xs text-red-400 sm:col-span-2" data-testid={`failed-${it.flipbook_id}`}>{it.error || "This upload didn't finish. Remove it and upload the PDF again."}</p>}
                    {it.status === "ready" && (
                      <div className="sm:col-span-2 flex flex-wrap gap-2">
                        <Button variant="secondary" size="sm" onClick={() => setDatesFor(it)} data-testid={`dates-${it.flipbook_id}`}><CalendarPlus className="w-4 h-4 mr-1.5" />{datesLabel(it.deadlines)}</Button>
                        <Button variant="secondary" size="sm" onClick={() => setAudioFor(it)} data-testid={`audio-${it.flipbook_id}`}><Headphones className="w-4 h-4 mr-1.5" />{it.audio ? "Audio ready" : "Audio briefing"}</Button>
                        {shelfOf(it) === "monthly" && <Button variant="secondary" size="sm" onClick={() => setLensFor(it)} data-testid={`lens-${it.flipbook_id}`}><Factory className="w-4 h-4 mr-1.5" />Industry briefs</Button>}
                      </div>
                    )}
                  </div>
                  <select value={shelfOf(it)} onChange={(e) => { const v = e.target.value; setItem(it.flipbook_id, { shelf: v, special: v !== "monthly", kind: v === "monthly" ? "" : it.kind || { special: "Special edition", articles: "Article", presentations: "Presentation" }[v] }); }}
                    className="h-9 rounded-md bg-black/30 border border-white/10 px-2 text-xs shrink-0 max-w-[150px]" aria-label="Shelf" data-testid={`shelf-${it.flipbook_id}`}>
                    {SHELF_OPTS.map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                  </select>
                  {(!prep || it.status === "failed") && <Button variant="ghost" size="icon" onClick={() => remove(it.flipbook_id)} aria-label="Remove from library"><Trash2 className="w-4 h-4" /></Button>}
                </div>
              ))}
            </div>
          </section>
        </div>
        )}

        {tab === "readers" && (
        <Subscribers id={id} title={lib.title} slug={lib.slug} start={params.get("who")} />
        )}

        {tab === "invites" && <Invites id={id} lib={lib} />}
        {tab === "stats" && <Insights id={id} onOpenReaders={() => setTab("readers")} />}
        {tab === "next" && (prep ? <PrimeClients id={id} /> : <NextIssue id={id} />)}
        {tab === "videos" && <SpotVideos id={id} items={items} />}

        {tab === "conversations" && (
        <div className="space-y-8">
          <section className="space-y-3">
            <h2 className="font-display font-semibold">Comments</h2>
            <Inbox id={id} lib={lib} focus={params.get("c")} />
          </section>
          {!prep && <><section className="space-y-3">
            <h2 className="font-display font-semibold">Readers to follow up, and the team</h2>
            <Comments id={id} lib={lib} />
          </section>
          <section className="space-y-3">
            <h2 className="font-display font-semibold">Questions readers typed into Ask</h2>
            <Questions id={id} lib={lib} />
          </section></>}
        </div>
        )}

        {tab === "settings" && (
        <div className="grid lg:grid-cols-[1fr_340px] gap-6 items-start">
          <div className="space-y-5">
          <section className="grid sm:grid-cols-2 gap-4">
            <Field label="Library name"><Input value={form.title} onChange={(e) => { setForm({ ...form, title: e.target.value }); setDirty(true); }} data-testid="library-title-input" /></Field>
            <Field label="Short description (optional)"><Input value={form.subtitle} onChange={(e) => { setForm({ ...form, subtitle: e.target.value }); setDirty(true); }} placeholder="e.g. Monthly Communique" /></Field>
          </section>
          <section className="rounded-xl border border-white/10 p-5 space-y-4">
            <div>
              <h2 className="font-display font-semibold">Why read it</h2>
              <p className="text-sm text-slate-400 mt-1">The headline runs as a masthead above the latest issue; with the supporting line it also closes the page with a Subscribe button. Leave the headline empty to hide both.</p>
            </div>
            <Field label="Headline"><Input value={form.pitch_title} maxLength={80} onChange={(e) => { setForm({ ...form, pitch_title: e.target.value }); setDirty(true); }} placeholder="e.g. Know Early. Act Wisely." data-testid="pitch-title-input" /></Field>
            <Field label="Supporting line"><textarea value={form.pitch_text} maxLength={400} rows={2} onChange={(e) => { setForm({ ...form, pitch_text: e.target.value }); setDirty(true); }} placeholder="What readers get out of each issue" className="w-full rounded-md bg-transparent border border-input px-3 py-2 text-sm" /></Field>
            <label className="flex items-center gap-3 text-sm"><Switch checked={form.archive_gate} onCheckedChange={(v) => { setForm({ ...form, archive_gate: v }); setDirty(true); }} data-testid="archive-gate-switch" /><span>Ask readers to register before they open past issues<span className="block text-xs text-slate-400 mt-0.5">Switched off, anyone can read and search every issue. Ask SDU, all the industry briefs, My desk, comments and PDF downloads are for registered readers either way.</span></span></label>
            <label className="flex items-center gap-3 text-sm"><Switch checked={form.offer_credentials} onCheckedChange={(v) => { setForm({ ...form, offer_credentials: v }); setDirty(true); }} />Let readers request your firm's credentials (requests arrive as subscribers)</label>
          </section>
          </div>
          <aside className="space-y-4">
          <AskTotal id={id} />
          <BackupCard />
          <div className="rounded-xl border border-white/10 p-5 space-y-3">
            <h2 className="font-semibold flex items-center gap-2"><Link2 className="w-4 h-4" />Public link</h2>
            <p className="text-sm text-slate-400">{lib.invite_only ? "Invited readers browse and search the library here. Others see the welcome page." : "Anyone with this link can browse and search the library."}</p>
            <Input readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.target.select()} />
            <Button variant="secondary" className="w-full" onClick={async () => { await copyText(url); toast.success("Link copied"); }}>Copy link</Button>
          </div>
          <EmailLink lib={lib} base={url} onSaved={(d) => setLib((l) => ({ ...l, email_tag: d.email_tag }))} />
          <div className="rounded-xl border border-white/10 p-5 space-y-3">
            <h2 className="font-semibold flex items-center gap-2"><Code2 className="w-4 h-4" />Embed on your website</h2>
            <p className="text-sm text-slate-400">Give this code to your web team. Pasted into any page, it shows the full library with search.</p>
            <textarea readOnly value={embed} rows={5} className="w-full rounded-md bg-black/30 border border-white/10 p-2 font-mono text-[11px] text-slate-300" onFocus={(e) => e.target.select()} data-testid="library-embed-code" />
            <Button variant="secondary" className="w-full" onClick={async () => { await copyText(embed); toast.success("Embed code copied"); }}>Copy embed code</Button>
          </div>
          <RemoveLibrary id={id} onRemoved={() => nav("/")} />
          </aside>
        </div>
        )}
      </main>
      {datesFor && <DatesDialog libraryId={id} item={datesFor} onClose={() => setDatesFor(null)} onChange={(ds) => setItem(datesFor.flipbook_id, { deadlines: ds })} />}
      {lensFor && <LensDialog libraryId={id} item={lensFor} onClose={() => setLensFor(null)} />}
      {audioQueue && <AudioQueueDialog libraryId={id} onClose={() => { setAudioQueue(false); load(true); }} />}
      {audioFor && <AudioDialog libraryId={id} item={audioFor} canRemove={!prep} onClose={() => { setAudioFor(null); load(true); }} />}
    </div>
  );
}


/* How busy Ask is today, and the daily total its owners are alerted about. Readers aren't stopped at it. */
function AskTotal({ id }) {
  const user = useAuth()?.account?.user;
  const owner = user?.role === "owner";
  const [d, setD] = useState(null);
  const [n, setN] = useState("");
  useEffect(() => { if (owner) api.get(`/libraries/${id}/ask-total`).then((r) => { setD(r.data); setN(r.data.total); }).catch(() => {}); }, [id, owner]);
  if (!d) return null;
  const save = async (e) => {
    e.preventDefault();
    try { const r = await api.put(`/libraries/${id}/ask-total`, { total: Number(n) }); setD(r.data); toast.success("Saved. It applies straight away."); } catch (x) { toast.error(errMsg(x)); }
  };
  return (
    <form onSubmit={save} className="rounded-xl border border-white/10 p-5 space-y-3" data-testid="ask-total">
      <h2 className="font-semibold flex items-center gap-2"><MessageCircleQuestion className="w-4 h-4" />Ask SDU today</h2>
      <p className="text-sm" data-testid="ask-today">{d.today.toLocaleString("en-IN")} of {d.total.toLocaleString("en-IN")} questions</p>
      <div className="h-1.5 rounded-full bg-white/10 overflow-hidden"><div className={`h-full ${d.today >= d.total * 0.8 ? "bg-amber-300" : "bg-blue-400"}`} style={{ width: `${Math.min(100, (100 * d.today) / d.total)}%` }} /></div>
      {d.google_stopped && <p className="text-sm text-amber-200">Google stopped answering at some point today: the free plan or your spending limit there was used up. Turn on billing or raise the limit in Google AI Studio.</p>}
      <p className="text-sm text-slate-400">You're alerted at 80% and again at the total. Readers carry on, up to {d.stops_at.toLocaleString("en-IN")} in a day.</p>
      <div className="flex gap-2"><Input type="number" min={10} max={20000} required value={n} onChange={(e) => setN(e.target.value)} aria-label="Questions a day" data-testid="ask-total-input" /><Button type="submit" variant="secondary" disabled={!n || Number(n) === d.total} data-testid="ask-total-save">Save</Button></div>
    </form>
  );
}

/* Owners download everything the site knows as one zip, because the free database plan keeps no
   backups of its own. Passwords stay out of the file. */
function BackupCard() {
  const user = useAuth()?.account?.user;
  const [busy, setBusy] = useState(false);
  if (user?.role !== "owner") return null;
  const get = async () => {
    setBusy(true);
    try {
      const r = await api.get("/backup", { responseType: "blob" });
      const url = URL.createObjectURL(r.data);
      const a = document.createElement("a");
      a.href = url;
      a.download = `flipcraft-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast.success("Backup downloaded. Keep it in the firm's drive.");
    } catch (err) { toast.error(errMsg(err, "Could not make the backup")); } finally { setBusy(false); }
  };
  return (
    <div className="rounded-xl border border-white/10 p-5 space-y-3" data-testid="backup-card">
      <h2 className="font-semibold flex items-center gap-2"><Download className="w-4 h-4" />Backup</h2>
      <p className="text-sm text-slate-400">Download readers, comments, desks, questions, cards and reading history as one file. Do it once a month and keep it in the firm's drive. Passwords are not included.</p>
      <Button variant="secondary" onClick={get} disabled={busy} data-testid="backup-download">{busy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Download a backup</Button>
    </div>
  );
}

function EditorBell({ onWaiting }) {
  const id = useAuth()?.account?.user?.id;
  return id ? <TeamAlerts me={id} onWaiting={onWaiting} /> : null;
}
