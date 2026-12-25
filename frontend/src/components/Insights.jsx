import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Camera, Flag, Mail, Minus } from "lucide-react";
import { api } from "../lib/api";
import { RemoveQuestion } from "./RemoveQuestion";
import { SnapshotDialog } from "./InsightsSnapshot";
import { PRIME } from "../lib/prime";

/* The library's insights: is each issue landing, who reads, what they care about,
   and who to talk to next. One hue (the dashboard's blue) for every magnitude;
   numbers and labels stay in the text inks. The headline fits one laptop screen; the
   detail sits behind three tabs. */
const BLUE = "#338ced";
const CHANNEL_NAMES = { linkedin: "LinkedIn", whatsapp: "WhatsApp", email: "Email", copy: "Copied link", share: "Phone share menu", website: "Your website", search: "Search engines", x: "X (Twitter)", facebook: "Facebook", direct: "Direct or bookmarked", other: "Other" };
const DESCRIBES = { one: "Their own company", group: "A group of companies", adviser: "Advisers (CAs, lawyers, CFOs)" };
const fmtTime = (s) => (!s ? "0s" : s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`);
const fmtDay = (iso) => { try { return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }); } catch { return iso; } };
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
export const short = (label) => (label || "").replace(/\s*20(\d\d)$/, " ’$1").replace(/^(\w{3})\w*/, "$1");

function Card({ title, hint, children, className = "", testid }) {
  return (
    <section className={`rounded-xl border border-white/10 bg-white/[0.015] p-3.5 min-w-0 ${className}`} data-testid={testid}>
      <div className="mb-2">
        <h3 className="text-sm font-medium text-slate-100">{title}</h3>
        {hint && <p className="text-xs text-slate-500 truncate" title={hint}>{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function Delta({ now, before, unit = "", invert = false }) {
  if (before === null || before === undefined) return <span className="text-xs text-slate-500">First issue tracked</span>;
  const d = now - before;
  if (!d) return <span className="text-xs text-slate-400 flex items-center gap-1"><Minus className="w-3 h-3" />Same as before</span>;
  const up = d > 0;
  const good = invert ? !up : up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return <span className={`text-xs flex items-center gap-1 ${good ? "text-emerald-300" : "text-amber-300"}`}><Icon className="w-3.5 h-3.5" />{up ? "+" : ""}{d}{unit} vs before</span>;
}

function Kpi({ label, value, sub, testid }) {
  return (
    <div className="px-4 py-3 bg-[#0B0F17]" data-testid={testid}>
      <div className="text-xs text-slate-400 truncate" title={label}>{label}</div>
      <div className="flex items-baseline gap-2.5 flex-wrap"><span className="text-2xl font-semibold tabular-nums text-slate-50">{value}</span>{sub}</div>
    </div>
  );
}

function Tabs({ tabs, tab, onTab }) {
  return (
    <div className="flex gap-4 border-b border-white/10 mb-3 overflow-x-auto" role="tablist" aria-label="Insights detail">
      {tabs.map(([k, n]) => (
        <button key={k} role="tab" aria-selected={tab === k} onClick={() => onTab(k)} data-testid={`insights-tab-${k}`}
          className={`relative h-8 text-sm whitespace-nowrap ${tab === k ? "text-white font-medium" : "text-slate-400 hover:text-slate-200"}`}>
          {n}<span className={`absolute inset-x-0 bottom-0 h-0.5 rounded-full ${tab === k ? "bg-white" : ""}`} />
        </button>
      ))}
    </div>
  );
}

const Sub = ({ title, children }) => <div className="min-w-0"><h4 className="text-xs text-slate-500 mb-1.5">{title}</h4>{children}</div>;

/* Horizontal bars: one hue, value text in the text ink, a shared max. */
function Bars({ rows, label = (r) => r.name, value = (r) => r.n, fmt = (v) => v, empty, max }) {
  if (!rows?.length) return <p className="text-sm text-slate-500">{empty}</p>;
  const top = max || Math.max(1, ...rows.map(value));
  return (
    <ul className="space-y-1.5">
      {rows.map((r) => (
        <li key={label(r)} className="text-sm group" title={`${label(r)}: ${fmt(value(r))}`}>
          <div className="flex justify-between gap-3"><span className="truncate text-slate-200">{label(r)}</span><span className="tabular-nums text-slate-400 shrink-0">{fmt(value(r))}</span></div>
          <div className="h-1 mt-0.5 rounded-full bg-white/[0.06]"><div className="h-1 rounded-full group-hover:brightness-125" style={{ width: `${Math.max(2, (value(r) / top) * 100)}%`, background: BLUE }} /></div>
        </li>
      ))}
    </ul>
  );
}

/* Readers per monthly issue, as columns with a hover readout. */
function IssueColumns({ issues }) {
  const [hover, setHover] = useState(null);
  const rows = issues.filter((i) => i.shelf === "monthly").slice(-12);
  if (!rows.length) return <p className="text-sm text-slate-500">No monthly issues yet.</p>;
  const top = Math.max(1, ...rows.map((r) => r.readers));
  const h = hover !== null ? rows[hover] : rows[rows.length - 1];
  return (
    <div>
      <div className="h-5 text-xs text-slate-300 tabular-nums truncate" aria-live="polite">
        <span className="font-medium text-slate-100">{h.label}</span>: {h.readers} {h.readers === 1 ? "reader" : "readers"} · {h.readthrough}% read · {fmtTime(h.avg_seconds)}
      </div>
      <div className="flex items-end gap-1 h-24 border-b border-white/10" onMouseLeave={() => setHover(null)}>
        {rows.map((r, i) => (
          <button key={r.flipbook_id} type="button" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
            className="flex-1 h-full flex items-end justify-center group focus:outline-none" aria-label={`${r.label}: ${r.readers} readers, ${r.readthrough}% read-through`}>
            <span className="w-full max-w-[36px] rounded-t-[4px] transition-[filter]" style={{ height: `${Math.max(2, (r.readers / top) * 100)}%`, background: BLUE, filter: hover === i ? "brightness(1.25)" : hover !== null ? "brightness(0.7)" : "none" }} />
          </button>
        ))}
      </div>
      <div className="flex justify-between mt-1 text-[10.5px] text-slate-500"><span>{short(rows[0].label)}</span>{rows.length > 1 && <span>{short(rows[rows.length - 1].label)}</span>}</div>
    </div>
  );
}

/* Opens per day: a 2px line with a soft area, crosshair and readout on hover. */
function OpensLine({ days }) {
  const [hover, setHover] = useState(null);
  const W = 720, H = 120, P = 4;
  const top = Math.max(1, ...days.map((d) => d.opens));
  const x = (i) => P + (i * (W - 2 * P)) / Math.max(1, days.length - 1);
  const y = (v) => H - P - (v / top) * (H - 2 * P);
  const line = days.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.opens).toFixed(1)}`).join("");
  const total = days.reduce((a, d) => a + d.opens, 0);
  const h = hover !== null ? days[hover] : null;
  const move = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (days.length - 1));
    setHover(Math.max(0, Math.min(days.length - 1, i)));
  };
  return (
    <div>
      <div className="h-5 text-xs text-slate-300 tabular-nums" aria-live="polite">{h ? `${fmtDay(h.date)}: ${h.opens} ${h.opens === 1 ? "open" : "opens"}` : `${total} opens · busiest day ${top}`}</div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-24 cursor-crosshair" preserveAspectRatio="none" onMouseMove={move} onMouseLeave={() => setHover(null)} role="img" aria-label={`Issue opens per day over the last 90 days, ${total} in all`}>
        <line x1={0} x2={W} y1={H - P} y2={H - P} stroke="rgba(255,255,255,0.1)" />
        <path d={`${line}L${x(days.length - 1)},${H - P}L${x(0)},${H - P}Z`} fill={BLUE} opacity="0.14" />
        <path d={line} fill="none" stroke={BLUE} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        {h && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} stroke="rgba(255,255,255,0.35)" vectorEffect="non-scaling-stroke" />}
      </svg>
      <div className="flex justify-between text-[10.5px] text-slate-500 mt-1"><span>{fmtDay(days[0]?.date)}</span><span>Today</span></div>
    </div>
  );
}

export function Insights({ id, onOpenReaders }) {
  const [d, setD] = useState(null);
  const [tab, setTab] = useState("who");
  const [snap, setSnap] = useState(false);
  const load = useCallback(() => api.get(`/libraries/${id}/insights`).then((r) => setD(r.data)).catch((e) => setD(e?.response?.status === 403 ? "denied" : false)), [id]);
  useEffect(() => { load(); }, [load]);
  const issuesDesc = useMemo(() => (d && d.issues ? [...d.issues].reverse() : []), [d]);
  if (d === "denied") return <p className="text-sm text-slate-400">Insights are visible to the workspace owner and to colleagues with Manager or Senior leadership access.</p>;
  if (d === false) return <p className="text-sm text-slate-400">Insights couldn't be loaded. Refresh the page to try again.</p>;
  if (!d) return <p className="text-sm text-slate-500">Loading insights...</p>;
  const k = d.kpis;
  const first = d.funnel[0]?.n || 0;
  const m = d.milestones || {};
  const last = m.recent?.[0];
  return (
    <div className="space-y-3" data-testid="insights">
      <div className="flex items-center gap-3">
        <p className="flex-1 min-w-0 text-sm text-slate-300 flex items-start gap-2" data-testid="insights-milestones">
          <Flag className="w-4 h-4 mt-0.5 shrink-0 text-slate-400" />
          <span>{last ? <span title={fmtDay(last.at)}>{last.title}.</span> : "Milestones show here as the Communique reaches them."}{m.next && <span className="text-slate-500"> Next: {m.next.title.charAt(0).toLowerCase() + m.next.title.slice(1)} ({m.next.now} now).</span>}</span>
        </p>
        <button onClick={() => setSnap(true)} className="h-8 px-3 rounded-md border border-white/15 text-xs text-slate-200 hover:bg-white/5 flex items-center gap-1.5 shrink-0" data-testid="insights-snapshot"><Camera className="w-3.5 h-3.5" />Snapshot to share</button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-px rounded-xl border border-white/10 bg-white/10 overflow-hidden">
        <Kpi testid="kpi-readers" label={d.latest ? `Readers of ${d.latest.label}` : "Readers of the latest issue"} value={k.readers_latest} sub={<Delta now={k.readers_latest} before={k.readers_prev} />} />
        <Kpi testid="kpi-readthrough" label="Read-through, latest issue" value={`${k.readthrough_latest}%`} sub={<Delta now={k.readthrough_latest} before={k.readthrough_prev} unit=" pts" />} />
        <Kpi testid="kpi-registered" label="Registered readers" value={k.registered} sub={<span className="text-xs text-slate-400">{k.registered_new ? `+${k.registered_new} in 30 days` : "None new in 30 days"}{k.personal ? ` · ${k.personal} ${PRIME}` : ""}</span>} />
        <Kpi testid="kpi-questions" label="Questions asked, 30 days" value={k.questions_30} sub={<Delta now={k.questions_30} before={k.questions_prev} />} />
      </div>

      <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-3">
        <Card title="Readers, issue by issue" testid="insights-issues"><IssueColumns issues={d.issues} /></Card>
        <Card title="Opens a day, last 90 days"><OpensLine days={d.days} /></Card>
        <Card title="From opening an issue to talking to us" testid="insights-funnel" className="md:col-span-2 lg:col-span-1">
          <ul className="space-y-1">
            {d.funnel.map((f) => (
              <li key={f.step} className="text-xs flex items-center gap-2" title={`${f.step}: ${f.n}`}>
                <span className="w-[136px] shrink-0 truncate text-slate-200">{f.step}</span>
                <span className="flex-1 h-1.5 rounded-full bg-white/[0.06]"><span className="block h-1.5 rounded-full" style={{ width: `${first ? Math.min(100, Math.max(1.5, pct(f.n, first))) : 0}%`, background: BLUE }} /></span>
                <span className="w-[74px] text-right tabular-nums text-slate-400">{f.n}{first ? <span className="text-slate-500"> · {pct(f.n, first)}%</span> : null}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="grid lg:grid-cols-3 gap-3 items-start">
        <section className="lg:col-span-2 rounded-xl border border-white/10 bg-white/[0.015] px-3.5 pt-1.5 pb-3.5 min-w-0">
          <Tabs tabs={[["who", "Who reads"], ["what", "What they read and ask"], ["issues", "Every issue"]]} tab={tab} onTab={setTab} />
          {tab === "who" && (
            <div className="space-y-4">
              <WhoCame issues={d.issues} latest={d.latest} />
              <div className="grid sm:grid-cols-3 gap-5 pt-3 border-t border-white/10">
                <Sub title="Readers' industries, all issues">
                  <Bars rows={d.industries.slice(0, 5)} empty="No industries given yet." />
                  <div className="mt-2 space-y-0.5 text-xs text-slate-400" data-testid="insights-industries">
                    {Object.entries(d.describes).filter(([, n]) => n).map(([key, n]) => <div key={key} className="flex justify-between gap-2"><span className="truncate">{DESCRIBES[key]}</span><span className="tabular-nums">{n}</span></div>)}
                  </div>
                </Sub>
                <Sub title="Where they are, by time zone"><Bars rows={d.regions.slice(0, 5)} empty="No readers yet." /></Sub>
                <Sub title="How they arrived"><Bars rows={d.channels.slice(0, 6)} label={(r) => CHANNEL_NAMES[r.name] || r.name} empty="No visits yet." /></Sub>
              </div>
            </div>
          )}
          {tab === "what" && (
            <div className="grid sm:grid-cols-2 gap-5" data-testid="insights-read">
              <Sub title="Page views by section, every issue"><Bars rows={d.sections.slice(0, 6)} empty="No pages read yet." /></Sub>
              <Sub title="Most-read pages">
                {!d.top_pages.length && <p className="text-sm text-slate-500">No pages read yet.</p>}
                <ol className="space-y-1.5 text-sm">
                  {d.top_pages.slice(0, 6).map((p) => (
                    <li key={`${p.flipbook_id}-${p.page}`} className="flex gap-3"><span className="flex-1 min-w-0 truncate text-slate-200" title={p.title}>{p.title || `Page ${p.page + 1}`}<span className="text-slate-500"> · {short(p.issue)}, p{p.page + 1}</span></span><span className="tabular-nums text-slate-400">{p.views}</span></li>
                  ))}
                </ol>
              </Sub>
              <div data-testid="insights-gaps"><Sub title="Asked, but not answered in the issues: topics worth writing about">
          {!d.unanswered.length ? <p className="text-sm text-slate-500">Nothing yet. Every question so far found its answer in the issues.</p> : (
            <ul className="space-y-2 text-sm">
              {d.unanswered.map((u) => (
                <li key={u.question} className="flex gap-3"><span className="flex-1 text-slate-200">{u.question}</span>{u.times > 1 && <span className="shrink-0 text-xs text-slate-400 tabular-nums">asked {u.times}×</span>}<RemoveQuestion id={id} question={u.question} onRemoved={load} /></li>
              ))}
            </ul>
          )}
              </Sub></div>
              <Sub title="Topics readers chose to follow"><Bars rows={d.followed.slice(0, 6)} empty="No topics chosen yet." /></Sub>
            </div>
          )}
          {tab === "issues" && (
            <div data-testid="insights-table">
        <div className="overflow-auto max-h-[340px] -mx-3.5">
          <table className="w-full text-sm min-w-[560px]">
            <thead className="text-xs text-slate-500 sticky top-0 bg-[#0d121b]">
              <tr className="border-b border-white/10"><th className="text-left font-medium px-4 py-1.5">Issue</th><th className="text-right font-medium px-2 py-1.5">Readers</th><th className="text-right font-medium px-2 py-1.5">Opens</th><th className="text-left font-medium px-2 py-1.5 w-[28%]">Read-through</th><th className="text-right font-medium px-2 py-1.5">Finished</th><th className="text-right font-medium px-2 py-1.5">Avg. time</th><th className="text-right font-medium px-4 py-1.5">Useful</th></tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {issuesDesc.map((r) => (
                <tr key={r.flipbook_id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-1.5 text-slate-200">{r.label}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{r.readers}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-slate-400">{r.opens}</td>
                  <td className="px-2 py-1.5"><div className="flex items-center gap-2"><div className="flex-1 h-1.5 rounded-full bg-white/[0.06]"><div className="h-1.5 rounded-full" style={{ width: `${r.readthrough}%`, background: BLUE }} /></div><span className="tabular-nums text-xs text-slate-400 w-9 text-right">{r.readthrough}%</span></div></td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-slate-400">{r.finished}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums text-slate-400">{fmtTime(r.avg_seconds)}</td>
                  <td className="px-4 py-1.5 text-right tabular-nums text-slate-400">{r.useful}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
              <p className="text-xs text-slate-500 mt-2">Read-through is the average share of pages each reader got through. Finished means 80% or more.</p>
            </div>
          )}
        </section>
        <Card title="Worth a call" hint="Known readers outside the firm who come back or ask, not contacted yet." testid="insights-warm">
          {!d.warm.length ? <p className="text-sm text-slate-500">No one yet. Readers outside the firm who return or ask questions will show up here.</p> : (
            <ul className="divide-y divide-white/5 -my-1">
              {d.warm.map((w) => (
                <li key={w.id} className="py-1.5 flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm truncate"><span className="font-medium text-slate-100">{w.name || w.email}</span>{w.organisation && <span className="text-slate-400">, {w.organisation}</span>}</div>
                    <div className="text-xs text-slate-400 truncate">
                      {[w.wants_talk && "Asked to talk to the firm", w.issues && `Read ${w.issues} issue${w.issues === 1 ? "" : "s"}`, w.asked && `${w.asked} question${w.asked === 1 ? "" : "s"}`, w.industries?.[0]].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  {w.email && <a href={`mailto:${w.email}`} className="h-8 w-8 grid place-items-center rounded-md hover:bg-white/10 text-slate-300" title={`Email ${w.name || w.email}`} aria-label={`Email ${w.name || w.email}`}><Mail className="w-4 h-4" /></a>}
                </li>
              ))}
            </ul>
          )}
          {onOpenReaders && <button onClick={onOpenReaders} className="mt-3 text-xs text-sky-300 hover:text-sky-200">See everyone in Readers →</button>}
        </Card>
      </div>
      {snap && <SnapshotDialog d={d} onClose={() => setSnap(false)} />}
    </div>
  );
}

/* One issue's readers, each counted once: who they are to the firm, first visit or back again,
   the screen they read on, and the industries of the readers the firm knows by name. */
const KINDS = [["registered", "Registered"], ["named", "Gave their name"], ["anonymous", "Not signed in"]];
const DEVICES = [["phone", "Phone"], ["tablet", "Tablet"], ["laptop", "Laptop"]];
function WhoCame({ issues, latest }) {
  const list = (issues || []).filter((i) => i.readers || i.opens);
  const [fid, setFid] = useState(latest?.flipbook_id || list[0]?.flipbook_id || "");
  const it = list.find((i) => i.flipbook_id === fid) || list[0];
  if (!it) return null;
  const rows = (pairs, src) => pairs.map(([k, name]) => ({ name, n: src?.[k] || 0 }));
  const kinds = rows(KINDS, it.kinds);
  const counted = kinds.reduce((a, r) => a + r.n, 0);
  const back = [{ name: "First issue", n: it.first_time || 0 }, { name: "Back again", n: it.returning || 0 }];
  const dev = rows(DEVICES, it.devices);
  const sum = (all) => all.reduce((a, x) => a + x.n, 0) || 1;
  const share = (r, all) => { const t = all.reduce((a, x) => a + x.n, 0); return t ? `${r} (${Math.round((100 * r) / t)}%)` : r; };
  return (
    <div data-testid="insights-who">
      <div className="flex flex-wrap items-center gap-3 mb-3">
        <select value={it.flipbook_id} onChange={(e) => setFid(e.target.value)} className="h-8 rounded-md bg-black/30 border border-white/10 px-2 text-sm" aria-label="Issue" data-testid="who-issue">
          {list.map((i) => <option key={i.flipbook_id} value={i.flipbook_id}>{i.label}</option>)}
        </select>
        <span className="text-sm text-slate-400">{it.readers} readers, {it.opens} opens{it.known ? `, ${it.known} known by name` : ""}</span>
      </div>
      {!counted && <p className="text-sm text-slate-500 mb-3">The reader mix is counted from 21 December 2026, so earlier issues show readers and opens only.</p>}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <Sub title="Who they are"><Bars rows={kinds} max={sum(kinds)} fmt={(v) => share(v, kinds)} empty="Not counted yet" /></Sub>
        <Sub title="New or returning"><Bars rows={back} max={sum(back)} fmt={(v) => share(v, back)} empty="Not counted yet" /></Sub>
        <Sub title="Read on, each open"><Bars rows={dev} max={sum(dev)} fmt={(v) => share(v, dev)} empty="Not counted yet" /></Sub>
        <Sub title="Known readers' industries"><Bars rows={(it.industries || []).slice(0, 4)} empty="No known readers yet" /></Sub>
      </div>
    </div>
  );
}
