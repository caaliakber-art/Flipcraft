import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronRight, Download, EyeOff, Eye, KeyRound, Search, Sparkles, Trash2 } from "lucide-react";
import { PasswordShown } from "./Team";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { RemoveQuestion } from "./RemoveQuestion";
import { api, copyText, errMsg, teamInvite } from "../lib/api";
import { PRIME, SDUER, STANDARD } from "../lib/prime";
import { useAuth } from "../lib/auth";

const CHANNEL_NAMES = { linkedin: "LinkedIn", whatsapp: "WhatsApp", email: "Email", copy: "Copied link", share: "Phone share menu", website: "Your website", search: "Search engines", x: "X (Twitter)", facebook: "Facebook", direct: "Direct or bookmarked", other: "Other" };
const fmtTime = (s) => (!s ? "0s" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`);
const fmtDate = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); } catch { return iso; } };

function Tile({ label, value, hint }) {
  return (
    <div className="rounded-xl border border-white/10 p-4">
      <div className="text-xs text-slate-400">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
      {hint && <div className="text-xs text-slate-500 mt-0.5">{hint}</div>}
    </div>
  );
}

export function LibraryStats({ id }) {
  const [s, setS] = useState(null);
  useEffect(() => { api.get(`/libraries/${id}/stats`).then((r) => setS(r.data)).catch(() => setS(false)); }, [id]);
  if (s === false) return <p className="text-sm text-slate-400">Reader numbers couldn't be loaded.</p>;
  if (!s) return <p className="text-sm text-slate-500">Loading reader numbers...</p>;
  const peak = Math.max(1, ...s.days.map((d) => d.views));
  const regionMax = Math.max(1, ...s.regions.map((r) => r.views));
  return (
    <div className="space-y-5" data-testid="library-stats">
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <Tile label="Issue opens" value={s.views} />
        <Tile label="Readers" value={s.readers} hint="Distinct browsers" />
        <Tile label="Pages read" value={s.pages_read} />
        <Tile label="Avg. time per issue" value={fmtTime(s.avg_seconds)} />
        <Tile label="Marked useful" value={s.useful || 0} />
      </div>
      <div className="rounded-xl border border-white/10 p-4">
        <div className="text-xs text-slate-400 mb-3">Opens, last 30 days</div>
        <div className="flex items-end gap-[3px] h-20">
          {s.days.map((d) => <div key={d.date} title={`${d.date}: ${d.views}`} className="flex-1 rounded-t-sm bg-blue-400/70 min-h-[2px]" style={{ height: `${(d.views / peak) * 100}%` }} />)}
        </div>
      </div>
      <div className="grid md:grid-cols-[1fr_240px] gap-4">
        <div className="rounded-xl border border-white/10 overflow-hidden">
          <table className="w-full text-sm">
            <thead className="text-xs text-slate-400 bg-white/[0.03]">
              <tr><th className="text-left font-medium p-3">Issue</th><th className="text-right font-medium p-3">Opens</th><th className="text-right font-medium p-3">Readers</th><th className="text-right font-medium p-3 hidden sm:table-cell">Pages / reader</th><th className="text-right font-medium p-3 hidden sm:table-cell">Avg. time</th><th className="text-right font-medium p-3">Useful</th></tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {s.items.map((r) => (
                <tr key={r.flipbook_id}>
                  <td className="p-3">{r.label}{r.top_pages.length > 0 && <div className="text-xs text-slate-500">Most read: page {r.top_pages.map((p) => p.page + 1).join(", ")}</div>}</td>
                  <td className="p-3 text-right tabular-nums">{r.views}</td>
                  <td className="p-3 text-right tabular-nums">{r.readers}</td>
                  <td className="p-3 text-right tabular-nums hidden sm:table-cell">{r.avg_pages}</td>
                  <td className="p-3 text-right tabular-nums hidden sm:table-cell">{fmtTime(r.avg_seconds)}</td>
                  <td className="p-3 text-right tabular-nums">{r.useful || 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="rounded-xl border border-white/10 p-4">
          <div className="text-xs text-slate-400 mb-3">Where readers are</div>
          {s.regions.length === 0 ? <p className="text-sm text-slate-500">No readers yet.</p> : (
            <ul className="space-y-2">
              {s.regions.slice(0, 8).map((r) => (
                <li key={r.name} className="text-sm">
                  <div className="flex justify-between"><span>{r.name}</span><span className="tabular-nums text-slate-400">{r.views}</span></div>
                  <div className="h-1 mt-1 rounded bg-white/5"><div className="h-1 rounded bg-blue-400/70" style={{ width: `${(r.views / regionMax) * 100}%` }} /></div>
                </li>
              ))}
            </ul>
          )}
          <p className="text-[11px] text-slate-500 mt-3">From each reader's time zone. Your own visits while signed in aren't counted.</p>
        </div>
      </div>
      <div className="rounded-xl border border-white/10 p-4" data-testid="channels">
        <div className="text-xs text-slate-400 mb-3">How readers arrived</div>
        {!s.channels?.length ? <p className="text-sm text-slate-500">No visits yet. Links shared from the library's Share button are tagged, so LinkedIn, WhatsApp and email show up here.</p> : (
          <div className="grid sm:grid-cols-2 gap-x-8 gap-y-2">
            {s.channels.map((c) => {
              const max = Math.max(...s.channels.map((x) => x.views));
              return (
                <div key={c.name} className="text-sm">
                  <div className="flex justify-between"><span>{CHANNEL_NAMES[c.name] || c.name}</span><span className="tabular-nums text-slate-400">{c.views}</span></div>
                  <div className="h-1 mt-1 rounded bg-white/5"><div className="h-1 rounded bg-blue-400/70" style={{ width: `${(c.views / max) * 100}%` }} /></div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/* Every question asked through Ask, newest first: what readers want, and where
   the issues had no answer (a topic worth writing about). */
export function Questions({ id, lib }) {
  const [list, setList] = useState(null);
  const [open, setOpen] = useState(null);
  const [filter, setFilter] = useState("all");
  const load = useCallback(() => api.get(`/libraries/${id}/questions`).then((r) => setList(r.data)).catch(() => setList(false)), [id]);
  useEffect(() => { load(); }, [load]);
  if (list === false) return <p className="text-sm text-slate-400">Questions couldn't be loaded.</p>;
  if (!list) return <p className="text-sm text-slate-500">Loading questions...</p>;
  if (!list.length) return <p className="text-sm text-slate-500 rounded-xl border border-dashed border-white/10 p-6 text-center">No questions yet. They'll appear here when readers use Ask on the library.</p>;
  const label = (fid) => (lib?.items || []).find((i) => i.flipbook_id === fid)?.label || "Issue";
  const gaps = list.filter((q) => !q.covered).length;
  const shown = filter === "gaps" ? list.filter((q) => !q.covered) : filter === "talk" ? list.filter((q) => q.handover) : list;
  return (
    <div className="space-y-3" data-testid="library-questions">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {[["all", `All ${list.length}`], ["gaps", `Not covered ${gaps}`], ["talk", `Needs a conversation ${list.filter((q) => q.handover).length}`]].map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)} className={`h-8 px-3 rounded-full ${filter === k ? "bg-white text-slate-900" : "border border-white/10 text-slate-300 hover:bg-white/5"}`}>{l}</button>
        ))}
        <span className="text-xs text-slate-500 ml-auto">"Not covered" questions are ideas for the next issue.</span>
      </div>
      <div className="divide-y divide-white/5 rounded-xl border border-white/10">
        {shown.slice(0, 100).map((q) => (
          <div key={q.id} className="flex items-start hover:bg-white/[0.03]">
          <button onClick={() => setOpen(open === q.id ? null : q.id)} className="flex-1 min-w-0 text-left p-3">
            <div className="flex items-start gap-3">
              <div className="flex-1 min-w-0">
                <div className="text-sm">{q.question}</div>
                <div className="text-xs text-slate-500 mt-0.5">{fmtDate(q.created_at)}{q.follow_up ? " · follow-up" : ""}{q.sources?.length ? ` · ${q.sources.map(([f, p]) => `${label(f)} p${p + 1}`).join(", ")}` : ""}</div>
              </div>
              {!q.covered && <span className="shrink-0 text-[11px] rounded-full bg-amber-400/15 text-amber-300 px-2 py-0.5">Not covered</span>}
              {q.handover && <span className="shrink-0 text-[11px] rounded-full bg-blue-400/15 text-blue-300 px-2 py-0.5">Needs a conversation</span>}
            </div>
            {open === q.id && <p className="mt-2 text-sm text-slate-300 whitespace-pre-line rounded-lg bg-white/[0.03] p-3">{q.answer}</p>}
          </button>
          <div className="pt-3 pr-2"><RemoveQuestion id={id} question={q.question} onRemoved={load} /></div>
          </div>
        ))}
      </div>
    </div>
  );
}

const STATUS = { new: "New", contacted: "Contacted", added: "Added to list", unsubscribed: "Unsubscribed" };

// How strongly a person follows a topic: choosing it counts most, then what they read and ask.
const follows = (x, t) => {
  const low = t.toLowerCase();
  const chose = (x.interests || []).some((i) => i.toLowerCase() === low);
  const score = Object.entries(x.topic_scores || {}).find(([k]) => k.toLowerCase() === low)?.[1] || 0;
  return chose ? 100 + score : (x.follows || []).some((f) => f.toLowerCase() === low) ? score : 0;
};

const DESCRIBES = { one: "One business", group: "Group, several industries", adviser: "Adviser" };

/* Personal edition: the firm decides reader by reader who gets a space written to them by name,
   and caps how many such editions are written in a month (each one is a paid AI call). */
function PersonalMeter({ id, stamp }) {
  const [st, setSt] = useState(null);
  const [cap, setCap] = useState("");
  useEffect(() => { api.get(`/libraries/${id}/personal`).then((r) => { setSt(r.data); setCap(String(r.data.cap)); }).catch(() => setSt(false)); }, [id, stamp]);
  if (!st) return null;
  const pct = st.cap ? Math.min(100, Math.round((st.used / st.cap) * 100)) : 100;
  const save = async () => {
    const n = parseInt(cap, 10);
    if (Number.isNaN(n) || n < 0) { toast.error("Enter a number, 0 or more"); return; }
    try { const { data } = await api.put(`/libraries/${id}/personal`, { cap: n }); setSt(data); setCap(String(data.cap)); toast.success("Monthly limit saved"); } catch (e) { toast.error(errMsg(e)); }
  };
  return (
    <div className="rounded-xl border border-white/10 p-3 space-y-2" data-testid="personal-meter">
      <div className="flex flex-wrap items-center gap-2">
        <Sparkles className="w-4 h-4 text-sky-300" />
        <span className="text-sm font-medium">{PRIME}</span>
        <span className="text-xs text-slate-400">{st.readers} {st.readers === 1 ? "reader has" : "readers have"} it switched on</span>
        <span className="ml-auto flex items-center gap-2 text-sm text-slate-300">
          Monthly limit
          <input value={cap} onChange={(e) => setCap(e.target.value.replace(/[^0-9]/g, ""))} className="w-16 h-8 rounded-md bg-black/30 border border-white/10 px-2 text-sm" aria-label={`${PRIME} spaces written a month`} data-testid="personal-cap" />
          <Button size="sm" variant="secondary" onClick={save} disabled={cap === String(st.cap)}>Save</Button>
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-white/10 overflow-hidden"><div className={`h-full ${pct >= 100 ? "bg-amber-400" : "bg-sky-400"}`} style={{ width: `${pct}%` }} /></div>
      <p className="text-xs text-slate-400">{st.used} of {st.cap} written this month (one per reader per issue). Past the limit, readers see the standard space until next month.</p>
    </div>
  );
}

function PersonalCards({ id, sid }) {
  const [sets, setSets] = useState(null);
  const [edit, setEdit] = useState(null); // { fid, idx, headline, brief, act }
  useEffect(() => { api.get(`/libraries/${id}/subscribers/${sid}/personal`).then((r) => setSets(r.data.sets)).catch(() => setSets(false)); }, [id, sid]);
  const put = async (fid, body) => {
    try { const { data } = await api.put(`/libraries/${id}/subscribers/${sid}/personal/${fid}/card`, body); setSets((l) => l.map((x) => (x.flipbook_id === fid ? { ...data, label: x.label } : x))); setEdit(null); }
    catch (e) { toast.error(errMsg(e)); }
  };
  if (sets === null) return <p className="text-xs text-slate-500 mt-2">Loading...</p>;
  if (!sets || !sets.length) return <p className="text-xs text-slate-500 mt-2">Nothing written yet. Their space is written the first time they open an issue.</p>;
  const field = "w-full rounded-md bg-black/30 border border-white/10 px-2 py-1.5 text-sm";
  return (
    <div className="mt-2 space-y-3" data-testid={`personal-cards-${sid}`}>
      {sets.map((x) => (
        <div key={x.flipbook_id} className="rounded-lg bg-white/[0.03] p-3 space-y-2">
          <div className="text-xs text-slate-400">{x.label}{x.month ? ` · written ${x.month}` : ""}</div>
          {x.note && <p className="text-sm text-slate-300 italic">{x.note}</p>}
          {(x.cards || []).filter((c) => c.relevance !== "none").map((c) => (
            edit && edit.fid === x.flipbook_id && edit.idx === c.idx ? (
              <div key={c.idx} className="space-y-1.5">
                <input value={edit.headline} onChange={(e) => setEdit({ ...edit, headline: e.target.value })} className={field} aria-label="Headline" />
                <textarea value={edit.brief} onChange={(e) => setEdit({ ...edit, brief: e.target.value })} rows={3} className={field} aria-label="Brief" />
                <input value={edit.act} onChange={(e) => setEdit({ ...edit, act: e.target.value })} className={field} aria-label="What we'd do" placeholder="What we'd do" />
                <div className="flex gap-2"><Button size="sm" onClick={() => put(x.flipbook_id, { idx: c.idx, headline: edit.headline, brief: edit.brief, act: edit.act })}>Save</Button><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button></div>
              </div>
            ) : (
              <div key={c.idx} className={`text-sm ${c.hidden ? "opacity-50" : ""}`}>
                <div className="flex items-start gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="text-slate-200">{c.headline}{c.part ? <span className="text-xs text-slate-500 ml-2">{c.part}</span> : null}</div>
                    <div className="text-slate-400 text-xs mt-0.5">{c.brief}</div>
                    {c.act && <div className="text-slate-300 text-xs mt-0.5"><b>What we'd do:</b> {c.act}</div>}
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => setEdit({ fid: x.flipbook_id, idx: c.idx, headline: c.headline || "", brief: c.brief || "", act: c.act || "" })}>Edit</Button>
                  <Button size="icon" variant="ghost" onClick={() => put(x.flipbook_id, { idx: c.idx, hidden: !c.hidden })} aria-label={c.hidden ? "Show card" : "Hide card"} title={c.hidden ? "Show card" : "Hide card"}>{c.hidden ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}</Button>
                </div>
              </div>
            )
          ))}
        </div>
      ))}
    </div>
  );
}

const norm = (s) => (s || "").toLowerCase().replace(/[^a-z]/g, "");
const lastSeen = (x) => x.reads?.[0]?.last || x.updated_at || x.created_at;
const indsOf = (x) => (x.industries?.length ? x.industries : x.industry ? [x.industry] : []);
// The reader's group, worked out by the server (reader_group): the same four that decide how a reader's own
// profile looks. Shown only to the team.
const GROUP = {
  leader: ["Leadership", "bg-white/90 text-slate-900"],
  prime: [PRIME, "bg-[#c79a3f]/20 text-[#f0d48c]"],
  colleague: [SDUER, "bg-sky-400/15 text-sky-200"],
  client: [STANDARD, "bg-white/5 text-slate-400"],
};
const FILTERS = [
  ["all", "Everyone", () => true],
  ["leader", "Leadership", (x) => x.group === "leader"],
  ["colleague", `${SDUER}s`, (x) => x.group === "colleague"],
  ["client", STANDARD, (x) => x.group === "client"],
  ["registered", "Registered", (x) => x.has_password],
  ["personal", PRIME, (x) => x.personal],
  ["asked", "Asked questions", (x) => (x.asked?.length || 0) + (x.transcript?.length || 0) > 0],
  ["talk", "Want a conversation", (x) => x.source === "ask" || x.wants_credentials],
  ["dupes", "Possible duplicates", (x, d) => d.has(x.id)],
  ["responds", "Respond for SDU", (x) => !!x.member],
];

/* One reader's details, opened from their row: what they read and asked, and the actions. */
function ReaderDetail({ id, x, onReset, onRemove }) {
  const tag = "inline-block text-[11px] rounded-full bg-white/5 text-slate-300 px-2 py-0.5";
  return (
    <div className="px-3 pb-3 pt-1 grid md:grid-cols-2 gap-x-6 gap-y-2 text-sm bg-white/[0.02]" data-testid={`reader-detail-${x.id}`}>
      <div className="space-y-1.5">
        <div className="text-slate-300"><a href={`mailto:${x.email}`} className="hover:underline">{x.email}</a>{x.phone && <span className="text-slate-400">  ·  {x.phone}</span>}</div>
        <div className="flex flex-wrap gap-1">
          {x.source === "email" && <span className={tag}>From the issue email</span>}
          {x.newsletter === false && <span className={`${tag} text-slate-400`}>Not on the issue email</span>}
          {x.wants_credentials && <span className={`${tag} bg-amber-400/15 text-amber-300`}>Requested credentials</span>}
          {x.source === "ask" && <span className={`${tag} bg-blue-400/15 text-blue-300`}>Asked for a conversation{x.asked_at ? `, ${fmtDate(x.asked_at)}` : ""}</span>}
          {DESCRIBES[x.describes] && <span className={tag}>{DESCRIBES[x.describes]}</span>}
        </div>
        {x.interests?.length > 0 && <div className="text-xs text-slate-400">Chose {x.interests.join(", ")}</div>}
        {x.follows?.length > 0 && <div className="text-xs text-slate-400">Keeps reading about {x.follows.join(", ")}</div>}
        {x.reads?.length > 0 && <div className="text-xs text-slate-400">Read {x.reads.map((r) => `${r.label}${r.opens > 1 ? ` (${r.opens}×)` : ""}${r.downloads ? ", downloaded" : ""}`).join(" · ")}</div>}
        {x.message && <div className="text-slate-300 italic">“{x.message}”</div>}
        <div className="text-xs text-slate-500">Joined {fmtDate(x.created_at)}</div>
      </div>
      <div className="space-y-2">
        {[...(x.transcript || []).map((t) => ({ q: t.q, a: t.a })), ...(x.asked || [])].length > 0 && (
          <details className="text-sm" open>
            <summary className="cursor-pointer text-xs text-slate-400 hover:text-slate-200">Their questions ({(x.transcript?.length || 0) + (x.asked?.length || 0)})</summary>
            <ul className="mt-1 space-y-1.5 max-h-48 overflow-y-auto pr-1">
              {(x.transcript || []).map((t, i) => <li key={`t${i}`}><div className="text-slate-200">{t.q}</div><div className="text-slate-400 text-xs whitespace-pre-line">{t.a}</div></li>)}
              {(x.asked || []).map((q, i) => <li key={`a${i}`} className="text-slate-300">{q.q}<span className="text-xs text-slate-500 ml-2">{fmtDate(q.at)}</span></li>)}
            </ul>
          </details>
        )}
        {x.personal && (
          <details className="text-sm">
            <summary className="cursor-pointer text-xs text-sky-300 hover:text-sky-200">Their personal cards</summary>
            <PersonalCards id={id} sid={x.id} />
          </details>
        )}
        <div className="flex gap-2 pt-1">
          {x.has_password && <Button variant="secondary" size="sm" onClick={() => onReset(x)} data-testid={`reset-reader-${x.id}`}><KeyRound className="w-3.5 h-3.5 mr-1.5" />Reset password</Button>}
          <Button variant="ghost" size="sm" className="text-red-300 hover:text-red-200" onClick={() => { if (window.confirm(`Remove ${x.name || x.email}? Their desk, notes and comments go too.`)) onRemove(x.id); }}><Trash2 className="w-3.5 h-3.5 mr-1.5" />Remove</Button>
        </div>
      </div>
    </div>
  );
}

/* Who may answer comments as SDU. Everyone else, whatever their email address, is an ordinary
   reader. Switching someone on gives them a separate team sign-in, which the owner sends them:
   the reader's own sign-in stays as it is, since nobody has checked who registered it. */
function Responds({ x, can, busy, onSet }) {
  if (!can) return <span className="text-xs text-slate-400">{x.member ? "Yes" : "No"}</span>;
  const on = !!x.member, owner = x.member?.role === "owner";
  return (
    <span className="flex items-center gap-2 text-xs text-slate-300">
      <button type="button" role="switch" aria-checked={on} aria-label={`${x.name || x.email} can respond for SDU`} disabled={owner || busy} onClick={() => onSet(x, !on)} data-testid={`responds-${x.id}`}
        className={`relative w-8 h-[18px] rounded-full transition-colors shrink-0 disabled:opacity-60 ${on ? "bg-emerald-500" : "bg-white/15"}`}>
        <span className={`absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white transition-all ${on ? "left-[16px]" : "left-[2px]"}`} />
      </button>
      {owner ? "Owner" : !on ? "No" : x.member.comments_only ? "Yes" : <span className="leading-tight" title="Added on the Team page. Change it there.">Yes, and edits issues</span>}
    </span>
  );
}

export function Subscribers({ id, title, slug = "", start = "" }) {
  const prime = !!useAuth()?.account?.user?.sees_prime; // only colleagues chosen on the Team page see who is Prime
  const [rows, setList] = useState(null);
  const [team, setTeam] = useState({ members: [], can_manage: false });
  const [giving, setGiving] = useState(""); // the reader whose switch is being saved
  const [login, setLogin] = useState(null); // { name, email, pw } to send to someone just switched on
  const list = useMemo(() => (Array.isArray(rows) ? rows.map((x) => ({ ...x, member: team.members.find((m) => m.email.toLowerCase() === (x.email || "").toLowerCase()) })) : rows), [rows, team]);
  const [temp, setTemp] = useState(null); // { who, pw }
  const [topic, setTopic] = useState("");
  const [industry, setIndustry] = useState("");
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState(FILTERS.some(([k]) => k === start) ? start : "all");
  const [openId, setOpenId] = useState("");
  const [stamp, setStamp] = useState(0);
  const load = () => api.get(`/libraries/${id}/subscribers`).then((r) => setList(r.data)).catch((e) => setList(e?.response?.status === 403 ? "denied" : false));
  const loadTeam = () => api.get("/team").then((r) => setTeam(r.data)).catch(() => {});
  useEffect(() => { load(); loadTeam(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  const setResponds = async (x, on) => {
    const name = x.name || x.email;
    if (!window.confirm(on ? `Let ${name} (${x.email}) respond for SDU? They will see readers' questions to SDU and the team's notes, and their replies carry the SDU name. They can't open or change any issue.` : `Stop ${name} responding for SDU? Their team sign-in stops working. They can still read and comment as a reader.`)) return;
    setGiving(x.id);
    try {
      if (on) { const { data } = await api.post("/team", { name, email: x.email, comments_only: true }); setLogin({ name, email: data.email, pw: data.password }); }
      else { await api.delete(`/team/${x.member.user_id}`); setLogin(null); toast.success(`${name} is an ordinary reader now`); }
    } catch (e) { toast.error(errMsg(e)); }
    await loadTeam(); setGiving("");
  };
  const others = Array.isArray(list) ? team.members.filter((m) => !list.some((x) => x.member?.user_id === m.user_id)) : [];
  const setStatus = async (sid, status) => {
    setList((l) => l.map((x) => (x.id === sid ? { ...x, status } : x)));
    try { await api.put(`/libraries/${id}/subscribers/${sid}`, { status }); } catch (e) { toast.error(errMsg(e)); load(); }
  };
  const setPersonal = async (sid, on) => {
    setList((l) => l.map((x) => (x.id === sid ? { ...x, personal: on } : x)));
    try {
      const { data } = await api.put(`/libraries/${id}/subscribers/${sid}/personal`, { on }); setStamp((n) => n + 1);
      if (on && !data.proven) toast.success(`${PRIME} on. It shows once they open a personal invitation link from you, or sign in with a password you reset for them in Readers.`, { duration: 9000 });
      else toast.success(on ? `${PRIME} on. Their next visit is written to them.` : `${PRIME} off. They'll see the standard space.`);
    }
    catch (e) { toast.error(errMsg(e)); load(); }
  };
  const remove = async (sid) => {
    try { await api.delete(`/libraries/${id}/subscribers/${sid}`); setList((l) => l.filter((x) => x.id !== sid)); } catch (e) { toast.error(errMsg(e)); }
  };
  const resetPw = async (x) => {
    try { const { data } = await api.post(`/libraries/${id}/subscribers/${x.id}/reset`); setTemp({ who: x.name || x.email, pw: data.password }); setList((l) => l.map((y) => (y.id === x.id ? { ...y, has_password: true } : y))); }
    catch (e) { toast.error(errMsg(e)); }
  };
  const exportCsv = () => {
    const cols = ["name", "email", "organisation", "industry", "industries", "describes", ...(prime ? ["personal"] : []), "phone", "interests", "follows", "wants_credentials", "source", "newsletter", "reads", "message", "transcript", "status", "created_at"];
    const flat = (v) => (Array.isArray(v) ? v.map((t) => (t && typeof t === "object" ? (t.q ? `Q: ${t.q} A: ${t.a}` : `${t.label} (${t.opens || 0} opens${t.downloads ? `, ${t.downloads} downloads` : ""})`) : t)).join("; ") : v ?? "");
    const esc = (v) => `"${String(flat(v)).replace(/"/g, '""')}"`;
    const csv = [cols.join(","), ...list.map((x) => cols.map((c) => esc(x[c])).join(","))].join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `${title || "library"} subscribers.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const topicList = useMemo(() => {
    const c = {};
    (list || []).forEach((x) => [...(x.interests || []), ...(x.follows || [])].forEach((t) => { c[t] = (c[t] || 0) + 1; }));
    return Object.entries(c).sort((a, b) => b[1] - a[1]).map(([t]) => t);
  }, [list]);
  const industries = useMemo(() => [...new Set((list || []).flatMap(indsOf))].sort(), [list]);
  // the same person registered under different emails: same name, more than one row
  const dupes = useMemo(() => {
    const by = {};
    (Array.isArray(list) ? list : []).forEach((x) => { const k = norm(x.name); if (k.length > 2) (by[k] = by[k] || []).push(x.id); });
    return new Set(Object.values(by).filter((ids) => ids.length > 1).flat());
  }, [list]);
  const cols = prime ? "grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_70px_90px_96px_64px_112px]" : "grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_70px_90px_96px_112px]";
  const mdCols = prime ? "md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_70px_90px_96px_64px_112px]" : "md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_70px_90px_96px_112px]";
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(([k, , f]) => [k, (Array.isArray(list) ? list : []).filter((x) => f(x, dupes)).length])), [list, dupes]);
  const shown = useMemo(() => {
    let l = (Array.isArray(list) ? list : []).filter((x) => FILTERS.find(([k]) => k === filter)[2](x, dupes));
    if (industry) l = l.filter((x) => indsOf(x).includes(industry));
    if (q.trim()) { const s = q.trim().toLowerCase(); l = l.filter((x) => [x.name, x.email, x.organisation, x.phone].some((v) => (v || "").toLowerCase().includes(s))); }
    if (topic) l = l.filter((x) => follows(x, topic) > 0).sort((a, b) => follows(b, topic) - follows(a, topic));
    else if (filter === "dupes") l = [...l].sort((a, b) => norm(a.name).localeCompare(norm(b.name)));
    return l;
  }, [list, topic, industry, q, filter, dupes]);
  if (list === "denied") return <p className="text-sm text-slate-400" data-testid="subscribers-denied">Readers' details are visible to the workspace owner and to colleagues with Manager or Senior leadership access. Ask the owner if you need them.</p>;
  if (list === false) return <p className="text-sm text-slate-400">Subscribers couldn't be loaded.</p>;
  if (!list) return <p className="text-sm text-slate-500">Loading readers...</p>;
  const sel = "h-8 rounded-md bg-black/30 border border-white/10 px-2 text-sm";
  return (
    <div className="space-y-3" data-testid="library-subscribers">
      {temp && <PasswordShown who={temp.who} pw={temp.pw} where={slug ? `${window.location.origin}/library/${slug}` : ""} onClose={() => setTemp(null)} />}
      {login && (
        <div className="rounded-xl border border-emerald-400/30 bg-emerald-400/5 p-3 space-y-2 text-sm" data-testid="responds-login">
          <p>{login.name} can now respond for SDU. No email goes out, so please send them this sign-in yourself. The password is shown only once.</p>
          <p className="text-slate-300 break-words">{window.location.origin}/login<br />{login.email}<br /><span className="font-mono">{login.pw}</span></p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => copyText(teamInvite(login)).then(() => toast.success("Copied. Send it to them directly."))}>Copy message</Button>
            <Button size="sm" variant="ghost" onClick={() => setLogin(null)}>Done</Button>
          </div>
        </div>
      )}
      {prime && list.length > 0 && <PersonalMeter id={id} stamp={stamp} />}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email or company" className={`${sel} w-full pl-8`} data-testid="readers-search" />
        </div>
        {industries.length > 0 && (
          <select value={industry} onChange={(e) => setIndustry(e.target.value)} className={sel} aria-label="Industry">
            <option value="">Any industry</option>
            {industries.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        )}
        {topicList.length > 0 && (
          <select value={topic} onChange={(e) => setTopic(e.target.value)} className={sel} aria-label="Follows topic" title="Who to call about a new circular on this topic" data-testid="who-follows">
            <option value="">Any topic</option>
            {topicList.map((t) => <option key={t} value={t}>Follows {t}</option>)}
          </select>
        )}
        <Button variant="secondary" size="sm" onClick={exportCsv} disabled={!list.length}><Download className="w-4 h-4 mr-1.5" />CSV</Button>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show">
        {FILTERS.filter(([k]) => (k === "all" || counts[k] > 0) && (prime || k !== "personal")).map(([k, n]) => (
          <button key={k} onClick={() => setFilter(k)} aria-pressed={filter === k} data-testid={`readers-filter-${k}`}
            className={`h-7 px-3 rounded-full text-xs ${filter === k ? "bg-white text-slate-900" : "border border-white/10 text-slate-300 hover:bg-white/5"} ${k === "dupes" && filter !== k ? "border-amber-400/40 text-amber-200" : ""}`}>
            {n} <span className="opacity-60">{counts[k]}</span>
          </button>
        ))}
      </div>
      {list.length === 0 ? <p className="text-sm text-slate-500 rounded-xl border border-dashed border-white/10 p-6 text-center">No readers yet. They'll appear here as soon as someone registers or subscribes.</p> : (
        <div className="rounded-xl border border-white/10 overflow-hidden">
          <div className={`hidden md:grid ${cols} gap-3 px-3 py-2 text-[11px] uppercase tracking-wide text-slate-500 border-b border-white/10 bg-white/[0.02]`}>
            <span>Reader</span><span>Industries</span><span>Read</span><span>Last seen</span><span>Responds for SDU</span>{prime && <span>{PRIME}</span>}<span>Status</span>
          </div>
          {shown.length === 0 && <p className="p-4 text-sm text-slate-500">No one matches.</p>}
          {shown.map((x) => {
            const on = openId === x.id;
            const inds = indsOf(x);
            return (
              <div key={x.id} className="border-b border-white/5 last:border-0" data-testid={`reader-row-${x.id}`}>
                <div className={`grid grid-cols-[minmax(0,1fr)_auto] ${mdCols} gap-x-3 gap-y-1 items-center px-3 py-2 ${on ? "bg-white/[0.04]" : "hover:bg-white/[0.02]"}`}>
                  <button onClick={() => setOpenId(on ? "" : x.id)} className="min-w-0 text-left flex items-center gap-2" aria-expanded={on}>
                    <ChevronRight className={`w-3.5 h-3.5 text-slate-500 shrink-0 transition-transform ${on ? "rotate-90" : ""}`} />
                    <span className="min-w-0">
                      <span className="block truncate text-sm">
                        {GROUP[x.group] && <span className={`mr-1.5 text-[10px] rounded px-1.5 py-px align-middle ${GROUP[x.group][1]}`} data-testid={`group-${x.id}`}>{GROUP[x.group][0]}</span>}
                        <span className="font-medium">{x.name || x.email}</span>
                        {x.organisation && <span className="text-slate-400">, {x.organisation}</span>}
                        {x.has_password && <span className="ml-1.5 text-[10px] rounded bg-emerald-400/15 text-emerald-300 px-1 py-px align-middle">Registered</span>}
                        {dupes.has(x.id) && <span className="ml-1.5 text-[10px] rounded bg-amber-400/15 text-amber-300 px-1 py-px align-middle" title="Same name as another reader">Duplicate?</span>}
                      </span>
                      <span className="block truncate text-xs text-slate-500">{x.email}</span>
                    </span>
                  </button>
                  <span className="hidden md:block truncate text-xs text-slate-300" title={inds.join(", ")}>{inds.join(", ") || <span className="text-slate-600">None</span>}</span>
                  <span className="hidden md:block text-xs text-slate-400">{x.reads?.length ? `${x.reads.length} issue${x.reads.length === 1 ? "" : "s"}` : "None"}</span>
                  <span className="hidden md:block text-xs text-slate-400">{fmtDate(lastSeen(x))}</span>
                  <span className="hidden md:block"><Responds x={x} can={team.can_manage} busy={giving === x.id} onSet={setResponds} /></span>
                  {prime && <label className="hidden md:flex items-center gap-2 text-xs text-slate-300 cursor-pointer" title="Write this reader's space to them and their company">
                    <button type="button" role="switch" aria-checked={!!x.personal} onClick={() => setPersonal(x.id, !x.personal)} data-testid={`personal-${x.id}`}
                      className={`relative w-8 h-[18px] rounded-full transition-colors shrink-0 ${x.personal ? "bg-sky-500" : "bg-white/15"}`}>
                      <span className={`absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white transition-all ${x.personal ? "left-[16px]" : "left-[2px]"}`} />
                    </button>
                    {x.personal ? "On" : "Off"}
                  </label>}
                  <select value={x.status} onChange={(e) => setStatus(x.id, e.target.value)} className="h-8 rounded-md bg-black/30 border border-white/10 px-1.5 text-xs" aria-label="Status">
                    {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
                {on && (
                  <>
                    <div className="md:hidden px-3 pb-2 flex flex-wrap items-center gap-3 text-xs text-slate-300">
                      <span className="w-full flex items-center gap-2">Responds for SDU <Responds x={x} can={team.can_manage} busy={giving === x.id} onSet={setResponds} /></span>
                      {prime && <label className="flex items-center gap-2">
                        <button type="button" role="switch" aria-checked={!!x.personal} onClick={() => setPersonal(x.id, !x.personal)}
                          className={`relative w-8 h-[18px] rounded-full ${x.personal ? "bg-sky-500" : "bg-white/15"}`}><span className={`absolute top-[2px] w-[14px] h-[14px] rounded-full bg-white transition-all ${x.personal ? "left-[16px]" : "left-[2px]"}`} /></button>
                        {PRIME}
                      </label>}
                      {inds.length > 0 && <span className="truncate">{inds.join(", ")}</span>}
                    </div>
                    <ReaderDetail id={id} x={x} onReset={resetPw} onRemove={remove} />
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {others.length > 0 && <p className="text-xs text-slate-500" data-testid="responds-others">Also responding for SDU, from the Team page: {others.map((m) => m.name).join(", ")}.</p>}
    </div>
  );
}

/* Readers who spoke up, to follow up with, and who on the team is helping them. The
   conversations themselves are in Inbox. */
export function Comments({ id, lib }) {
  const [d, setD] = useState(null);
  const [tab, setTab] = useState("leads");
  useEffect(() => {
    const load = () => api.get(`/libraries/${id}/comments`).then((r) => setD(r.data)).catch(() => setD((o) => o || false));
    load(); window.addEventListener("comments-changed", load);
    return () => window.removeEventListener("comments-changed", load);
  }, [id]);
  if (d === false) return <p className="text-sm text-slate-400">This couldn't be loaded.</p>;
  if (!d) return <p className="text-sm text-slate-500">Loading...</p>;
  const leads = d.leads || [];
  const toCall = leads.filter((x) => !x.followed_up).length;
  const follow = async (x) => {
    try { const { data } = await api.post(`/libraries/${id}/comments/${x.id}/followup`, { done: !x.followed_up }); setD((o) => ({ ...o, leads: o.leads.map((y) => (y.id === x.id ? { ...y, followed_up: data.followed_up } : y)) })); }
    catch (err) { toast.error(errMsg(err)); }
  };
  return (
    <div className="space-y-3" data-testid="library-comments">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {[["leads", `Leads ${leads.length}${toCall ? ` (${toCall} to follow up)` : ""}`], ["team", "Team recognition"]].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`h-8 px-3 rounded-full ${tab === k ? "bg-white text-slate-900" : "border border-white/10 text-slate-300 hover:bg-white/5"}`}>{l}</button>
        ))}
      </div>
      {tab === "leads" ? <Leads leads={leads} lib={lib} onFollow={follow} denied={d.can_see_leads === false} /> : <Leaders rows={d.leaders || []} />}
    </div>
  );
}

/* Every reader who spoke up, with who they are and what they asked about: warm leads. */
function Leads({ leads, lib, onFollow, denied }) {
  const [only, setOnly] = useState("open");
  if (denied) return <p className="text-sm text-slate-500 rounded-xl border border-dashed border-white/10 p-6 text-center">Leads show readers' contact details, so they are visible to the workspace owner and to colleagues with Manager or Senior leadership access.</p>;
  if (!leads.length) return <p className="text-sm text-slate-500 rounded-xl border border-dashed border-white/10 p-6 text-center">Readers who comment or ask SDU about a page appear here, with their role, company and topic, so the right person at SDU can follow up.</p>;
  const shown = only === "open" ? leads.filter((x) => !x.followed_up) : only === "feature" ? leads.filter((x) => x.feature_ok) : leads;
  const csv = () => {
    const head = ["Date", "Name", "Designation", "Company", "Sector", "Email", "Topic", "Where", "Comment", "Seen by", "Answered", "OK to feature", "Followed up by"];
    const rows = leads.map((x) => [x.created_at.slice(0, 10), x.name, x.designation, x.organisation, x.industry, x.email, x.topic, x.label, x.body, x.audience === "public" ? "All readers" : "SDU only", x.answered ? "Yes" : "No", x.feature_ok ? "Yes" : "No", x.followed_up?.by || ""]);
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const blob = new Blob([[head, ...rows].map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "reader-leads.csv"; a.click();
  };
  return (
    <div className="space-y-2" data-testid="comment-leads">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {[["open", "To follow up"], ["feature", "OK to feature"], ["all", "All"]].map(([k, l]) => (
          <button key={k} onClick={() => setOnly(k)} className={`h-7 px-2.5 rounded-full ${only === k ? "bg-white/15 text-white" : "text-slate-400 hover:bg-white/5"}`}>{l}</button>
        ))}
        <Button variant="ghost" size="sm" className="ml-auto" onClick={csv}><Download className="w-4 h-4 mr-1.5" />Export CSV</Button>
      </div>
      <div className="divide-y divide-white/5 rounded-xl border border-white/10">
        {shown.slice(0, 200).map((x) => (
          <div key={x.id} className="p-3 flex items-start gap-3">
            <div className="flex-1 min-w-0">
              <div className="text-sm"><span className="font-medium">{x.name}</span>{x.designation && <span className="text-slate-400">, {x.designation}</span>}{x.organisation && <span className="text-slate-400">, {x.organisation}</span>}</div>
              <div className="text-xs text-slate-500">{[x.industry, x.email, x.label, fmtDate(x.created_at)].filter(Boolean).join(" · ")}</div>
              <div className="mt-1 text-sm text-slate-300 line-clamp-2">{x.body}</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
                {x.topic && <span className="rounded-full bg-blue-400/15 text-blue-300 px-2 py-0.5">{x.topic}</span>}
                <span className="rounded-full bg-white/5 text-slate-300 px-2 py-0.5">{x.audience === "public" ? "Shared with all readers" : "Asked SDU privately"}</span>
                {x.answered ? <span className="rounded-full bg-emerald-400/15 text-emerald-300 px-2 py-0.5">Answered</span> : <span className="rounded-full bg-amber-400/15 text-amber-300 px-2 py-0.5">Not answered yet</span>}
                {x.feature_ok && <span className="rounded-full bg-yellow-300/15 text-yellow-200 px-2 py-0.5">OK to feature</span>}
                {x.helpful > 0 && <span className="rounded-full bg-white/5 text-slate-300 px-2 py-0.5">{x.helpful} found it helpful</span>}
              </div>
            </div>
            <div className="shrink-0 flex flex-col items-end gap-1.5">
              <Button size="sm" variant={x.followed_up ? "ghost" : "secondary"} onClick={() => onFollow(x)} data-testid={`follow-${x.id}`}>{x.followed_up ? "Followed up" : "Mark followed up"}</Button>
              {x.followed_up && <span className="text-[11px] text-slate-500">by {x.followed_up.by}</span>}
              <a className="text-xs text-slate-400 hover:text-white" href={x.url} target="_blank" rel="noreferrer">{x.reel ? "Open the video" : "Open the page"}</a>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* Who on the team is helping readers most, over the last 30 days. */
function Leaders({ rows }) {
  if (!rows.length) return <p className="text-sm text-slate-500 rounded-xl border border-dashed border-white/10 p-6 text-center">When colleagues answer readers on the pages, their answers, "helpful" marks and endorsements are counted here for the month.</p>;
  return (
    <div className="space-y-2" data-testid="comment-leaders">
      <p className="text-xs text-slate-500">Last 30 days. Badges show on a colleague's replies to readers: "Most helpful this month" for the most helpful marks from readers, and "Top contributor this month" for the most answers (3 or more).</p>
      <div className="divide-y divide-white/5 rounded-xl border border-white/10">
        {rows.map((x, i) => (
          <div key={x.uid} className="p-3 flex items-center gap-3">
            <span className="w-6 text-center font-mono text-sm text-slate-500">{i + 1}</span>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium">{x.name} <span className="text-slate-400 font-normal">{x.title}</span></div>
              {x.badges.length > 0 && <div className="mt-1 flex flex-wrap gap-1.5">{x.badges.map((b) => <span key={b} className="text-[11px] rounded-full bg-yellow-300/15 text-yellow-200 px-2 py-0.5">{b}</span>)}</div>}
            </div>
            <div className="grid grid-cols-3 gap-4 text-right text-sm">
              <div><div className="font-mono">{x.answers}</div><div className="text-[11px] text-slate-500">answers</div></div>
              <div><div className="font-mono">{x.helpful}</div><div className="text-[11px] text-slate-500">helpful</div></div>
              <div><div className="font-mono">{x.endorsed}</div><div className="text-[11px] text-slate-500">endorsed</div></div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
