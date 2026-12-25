import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, Download, Loader2, Ticket, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Switch } from "./ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { api, copyText, errMsg } from "../lib/api";
import { PRIME } from "../lib/prime";

const day = (iso) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const Card = ({ title, note, children, ...p }) => (
  <section className="rounded-xl border border-white/10 p-5 space-y-4" {...p}>
    <div><h2 className="font-display font-semibold">{title}</h2>{note && <p className="text-sm text-slate-400 mt-1">{note}</p>}</div>
    {children}
  </section>
);
const copyMsg = async (t) => { await copyText(t); toast.success("Message copied. Paste it into WhatsApp or email."); };

/* Before switching on: exactly who keeps reading and what happens to links already out there. */
function SwitchOn({ d, onClose, onDone }) {
  const [keep, setKeep] = useState(d.settings.keep);
  const [busy, setBusy] = useState(false);
  const go = async () => { setBusy(true); if (await onDone({ on: true, keep })) onClose(); else setBusy(false); };
  const opt = (k, title, note) => (
    <label className={`flex gap-3 rounded-lg border p-3 cursor-pointer ${keep === k ? "border-blue-400 bg-blue-400/5" : "border-white/10"}`}>
      <input type="radio" name="keep" checked={keep === k} onChange={() => setKeep(k)} className="mt-1" data-testid={`keep-${k}`} />
      <span><span className="block text-sm font-medium">{title}</span><span className="block text-xs text-slate-400 mt-0.5">{note}</span></span>
    </label>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg bg-[#0B0F17] border-white/10 text-slate-50">
        <DialogHeader>
          <DialogTitle>Open by invitation only?</DialogTitle>
          <DialogDescription className="text-slate-400">The latest issue stops being open to everyone. You can switch this off again at any time.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <p className="text-sm">Who keeps reading without a code?</p>
          {opt("all", `Everyone already on your readers list (${d.before.all})`, "Nobody who has given their email so far is locked out.")}
          {opt("registered", `Only those who registered with a password (${d.before.registered})`, "Readers who came through the issue email or only gave their email will need an invitation.")}
        </div>
        <ul className="text-sm text-slate-300 list-disc pl-5 space-y-1">
          <li>Someone who only ever opened the link, without giving an email, sees the welcome page and can ask for an invitation.</li>
          {d.settings.colleagues_only && <li>Colleagues' codes work only with an email at {d.domain || "the firm"}. Clients come in only when you invite them personally.</li>}
          <li>Shared videos and cards still open, that one item only. A shared issue shows its cover and headings.</li>
          <li>Ask SDU: {d.settings.ask} questions a month for each reader, {d.settings.ask_personal} for {PRIME} readers, no monthly limit for the leadership group.</li>
          <li>Your team, signed in to the dashboard, reads as before.</li>
          <li>Codes you have already made start their {d.settings.days} days now.</li>
        </ul>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Not yet</Button><Button onClick={go} disabled={busy} data-testid="invites-confirm">{busy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Switch on invitations</Button></div>
      </DialogContent>
    </Dialog>
  );
}

function Numbers({ d, onSave }) {
  const [f, setF] = useState(d.settings);
  useEffect(() => setF(d.settings), [d.settings]);
  const num = (k, label, min, max) => <label className="space-y-1.5"><span className="block text-xs text-slate-400">{label}</span><Input type="number" min={min} max={max} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value === "" ? "" : Number(e.target.value) })} data-testid={`set-${k}`} /></label>;
  const dirty = ["leader", "joiner", "days", "spare", "ask", "ask_personal", "colleagues_only"].some((k) => f[k] !== d.settings[k]);
  return (
    <Card title="The numbers" note="New codes follow these. People keep the codes they already have; the days apply to every unused code. The leadership group has no monthly limit on Ask SDU.">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 items-end">
        {num("leader", "Codes for each leader", 0, 20)}{num("joiner", "Codes for each person who joins", 0, 20)}{num("days", "Days before a code runs out", 1, 90)}{num("spare", "Spare codes you hold", 0, 500)}
        {num("ask", "Ask SDU questions a month, each reader", 0, 1000)}{num("ask_personal", `The same, for ${PRIME} readers`, 0, 1000)}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-3 text-sm flex-1 min-w-[260px]"><Switch checked={f.colleagues_only} onCheckedChange={(v) => setF({ ...f, colleagues_only: v })} />SDU colleagues only: codes work only with an email at {d.domain || "the firm"}</label>
        <Button size="sm" disabled={!dirty} onClick={() => onSave({ leader: f.leader || 0, joiner: f.joiner || 0, days: f.days || 1, spare: f.spare || 0, ask: f.ask || 0, ask_personal: f.ask_personal || 0, colleagues_only: f.colleagues_only })} data-testid="invites-save">Save</Button>
      </div>
    </Card>
  );
}

/* The leadership group: named by the owner, already registered, each with their own link to choose a password. */
function Leaders({ id, d, act, title }) {
  const [text, setText] = useState("");
  const [skipped, setSkipped] = useState([]);
  const waiting = d.mine.filter((m) => m.kind === "lead" && m.state !== "used").sort((a, b) => a.name.localeCompare(b.name));
  const inside = d.people.filter((p) => p.leader).sort((a, b) => a.name.localeCompare(b.name));
  const msg = (m) => `Dear ${m.name},\nYour place in the SDU ${title} is ready. Open this link and choose a password, that's all. The link is only for you:\n${m.link}`;
  const add = async (e) => {
    e.preventDefault();
    const r = await act(() => api.post(`/libraries/${id}/invites/leaders`, { people: text }));
    if (!r) return;
    setSkipped(r.skipped); setText("");
    if (r.links || r.ready) toast.success([r.links && `${r.links} link${r.links === 1 ? "" : "s"} ready to send`, r.ready && `${r.ready} already had a password`].filter(Boolean).join(", "));
  };
  const again = (m) => act(() => api.post(`/libraries/${id}/invites/leaders`, { people: `${m.name}, ${m.email}` }), "New link ready");
  return (
    <Card title={`Leadership group (${waiting.length + inside.length})`} note={`They are registered already and only choose a password. No code, no monthly limit on Ask SDU, and ${d.settings.leader} codes each to give.`} data-testid="leaders">
      <form onSubmit={add} className="space-y-3">
        <textarea required value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={8000} placeholder={`One person a line: name, email\nMeera Rao, meera@${d.domain || "sdu.works"}`} aria-label="Names and emails" className="w-full rounded-md bg-transparent border border-white/10 px-3 py-2 text-sm placeholder:text-slate-500 focus:outline-none focus:border-blue-400" data-testid="leaders-paste" />
        <Button type="submit" size="sm" disabled={!text.trim()} data-testid="leaders-add"><UserPlus className="w-4 h-4 mr-1.5" />Add to the group</Button>
      </form>
      {skipped.length > 0 && <p className="text-sm text-amber-200" data-testid="leaders-skipped">Not added: {skipped.join("; ")}. Each line needs an email at {d.domain}.</p>}
      {waiting.length + inside.length > 0 && (
        <ul className="divide-y divide-white/5">
          {waiting.map((m) => (
            <li key={m.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="leader-waiting">
              <div className="flex-1 min-w-[180px]"><p className="truncate">{m.name}</p><p className="text-xs text-slate-500 truncate">{m.email}, {m.state === "open" ? "hasn't chosen a password yet" : "link ran out"}</p></div>
              {m.state === "open" ? <Button variant="ghost" size="sm" onClick={() => copyMsg(msg(m))}><Copy className="w-4 h-4 mr-1.5" />Copy message</Button> : <Button variant="ghost" size="sm" onClick={() => again(m)}>Make a new link</Button>}
              <Button variant="ghost" size="icon" aria-label={`Remove ${m.name}`} onClick={() => act(() => api.delete(`/libraries/${id}/invites/${m.id}`), "Removed. Their link no longer works.")}><Trash2 className="w-4 h-4" /></Button>
            </li>
          ))}
          {inside.map((p) => (
            <li key={p.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="leader-in">
              <div className="flex-1 min-w-[180px]"><p className="truncate">{p.name}</p><p className="text-xs text-slate-500 truncate">{p.email}</p></div>
              <span className="text-xs text-emerald-300">Registered</span>
              <Button variant="ghost" size="icon" aria-label={`Take ${p.name} out of the group`} onClick={() => act(() => api.put(`/libraries/${id}/invites/people/${p.id}`, { leader: false }), `${p.name} is an ordinary reader again`)}><Trash2 className="w-4 h-4" /></Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* People in the order they came in, each under whoever invited them. */
function treeOf(people) {
  const ids = new Set(people.map((p) => p.id));
  const kids = {};
  people.forEach((p) => { const k = ids.has(p.by) && p.by !== p.id ? p.by : ""; (kids[k] = kids[k] || []).push(p); });
  const out = [];
  const seen = new Set();
  const walk = (k, depth) => (kids[k] || []).sort((a, b) => (b.leader - a.leader) || a.at.localeCompare(b.at)).forEach((p) => { if (seen.has(p.id)) return; seen.add(p.id); out.push({ ...p, depth }); walk(p.id, depth + 1); });
  walk("", 0);
  people.forEach((p) => { if (!seen.has(p.id)) out.push({ ...p, depth: 0 }); });
  return out;
}

function Tracker({ d, title, onPerson }) {
  const [only, setOnly] = useState("colleagues");
  const names = useMemo(() => ({ ...d.users, ...Object.fromEntries(d.people.map((p) => [p.id, p.name])) }), [d]);
  const rows = useMemo(() => treeOf(d.people.filter((p) => only === "all" || p.colleague)), [d, only]);
  const from = (p) => (p.by ? names[p.by] || "Someone no longer here" : p.in ? "Already reading" : "");
  const csv = () => {
    const cell = (v) => { const s = String(v ?? ""); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
    const lines = [["Name", "Email", "Invited by", "Joined on", "People they brought in", "Codes still to give", "Codes that ran out", "Leader", "Can read", "Badges"],
      ...rows.map((p) => [p.name, p.email, from(p), day(p.at), p.joined, p.open, p.expired, p.leader ? "Yes" : "", p.in ? "Yes" : "No", p.badges.join(", ")])];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["\ufeff" + lines.map((l) => l.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
    a.download = `${title} invitations.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  return (
    <Card title="Who invited whom" note="Each person sits under the colleague whose code they used." data-testid="invite-tracker">
      <div className="flex flex-wrap items-center gap-2">
        {[["colleagues", "Colleagues"], ["all", "Everyone"]].map(([k, n]) => <button key={k} onClick={() => setOnly(k)} aria-pressed={only === k} className={`h-8 px-3 rounded-full text-sm ${only === k ? "bg-white text-slate-900" : "border border-white/10 text-slate-300 hover:bg-white/5"}`}>{n}</button>)}
        <Button variant="secondary" size="sm" className="ml-auto" onClick={csv} disabled={!rows.length}><Download className="w-4 h-4 mr-1.5" />Export CSV</Button>
      </div>
      {!rows.length ? <p className="text-sm text-slate-400">Nobody yet. Colleagues appear here as they register or join with a code.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-[720px]">
            <thead><tr className="text-left text-xs text-slate-400 border-b border-white/10"><th className="py-2 font-medium">Person</th><th className="font-medium">Invited by</th><th className="font-medium">Joined</th><th className="font-medium">Brought in</th><th className="font-medium">To give</th><th /></tr></thead>
            <tbody className="divide-y divide-white/5">
              {rows.map((p) => (
                <tr key={p.id} data-testid="tracker-row" className={p.in ? "" : "text-slate-500"}>
                  <td className="py-2 pr-3"><div style={{ paddingLeft: Math.min(p.depth, 6) * 18 }} className="flex items-center gap-2">{p.depth > 0 && <span className="w-2.5 h-3 -mt-2 border-l border-b border-white/25 shrink-0" aria-hidden="true" />}<div className="min-w-0"><p className="truncate">{p.name}{p.leader && <span className="ml-2 text-xs text-blue-300">Leader</span>}</p><p className="text-xs text-slate-500 truncate">{p.email}</p>{p.badges.length > 0 && <p className="text-xs text-amber-200/80">{p.badges.join(", ")}</p>}</div></div></td>
                  <td className="pr-3">{from(p)}</td><td className="pr-3 whitespace-nowrap">{day(p.at)}</td><td>{p.joined || ""}</td><td>{p.open || ""}</td>
                  <td className="text-right whitespace-nowrap">{d.owner && <>
                    {p.colleague && p.in && !p.leader && <Button variant="ghost" size="sm" onClick={() => onPerson(p, { leader: true })} data-testid={`leader-${p.email}`}>Add to leadership</Button>}
                    {d.on && <Button variant="ghost" size="sm" onClick={() => onPerson(p, { access: !p.in })}>{p.in ? "Stop access" : "Let in"}</Button>}
                  </>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function Invites({ id, lib }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState("");
  const [ask, setAsk] = useState(false);
  const [sp, setSp] = useState({ n: 1, note: "" });
  const [g, setG] = useState({ name: "", email: "" });
  const load = useCallback(() => api.get(`/libraries/${id}/invites`).then((r) => setD(r.data)).catch((e) => setErr(errMsg(e))), [id]);
  useEffect(() => { load(); }, [load]);
  if (err) return <p className="text-sm text-slate-400">{err}</p>;
  if (!d) return <Loader2 className="w-5 h-5 animate-spin text-slate-500" />;
  const act = async (fn, ok) => { try { const r = await fn(); if (ok) toast.success(ok); await load(); return r?.data || true; } catch (e) { toast.error(errMsg(e)); return null; } };
  const save = async (body) => { try { const { data } = await api.put(`/libraries/${id}/invites`, body); setD(data); toast.success(body.on === true ? "Invitations are on" : body.on === false ? "Open to everyone again" : "Saved"); return true; } catch (e) { toast.error(errMsg(e)); return false; } };
  const codeMsg = (c) => `You're invited to the SDU ${lib.title}. One place, one person.${d.settings.colleagues_only ? ` For SDU colleagues only: use your ${d.domain || "SDU"} email and please don't forward it.` : ""}\nCode: ${c.code}\n${c.link}`;
  const guestMsg = (c) => `Dear ${c.name},\nWe'd like you to have the SDU ${lib.title}. This link is yours, it opens straight away:\n${c.link}`;
  const guest = async (name, email) => { const r = await act(() => api.post(`/libraries/${id}/invites/guest`, { name, email })); if (r) { await copyMsg(guestMsg(r)); return true; } return false; };
  const spare = async (body) => { const r = await act(() => api.post(`/libraries/${id}/invites/spare`, body)); if (r) await copyMsg(r.codes.map(codeMsg).join("\n\n")); return r; };
  const ours = (e) => d.domain && e.toLowerCase().endsWith(`@${d.domain}`);
  const answer = async (r) => { if (ours(r.email)) { if (await spare({ n: 1, note: r.name })) act(() => api.delete(`/libraries/${id}/invites/requests/${r.id}`)); } else guest(r.name, r.email); };
  const STATE = { open: "Not used yet", used: "Joined", expired: "Ran out" };
  const mine = (kind) => d.mine.filter((m) => m.kind === kind);
  const joined = d.people.filter((p) => p.by && p.in).length;
  const list = (kind) => mine(kind).length > 0 && (
    <ul className="divide-y divide-white/5 max-h-72 overflow-y-auto">
      {mine(kind).map((m) => (
        <li key={m.id} className="py-2 flex items-center gap-3 text-sm" data-testid={`mine-${kind}`}>
          <div className="flex-1 min-w-0"><p className="truncate">{kind === "guest" ? m.name : <span className="font-mono">{m.code}</span>}{m.leader && <span className="ml-2 text-xs text-blue-300">Leader</span>}</p><p className="text-xs text-slate-500 truncate">{[kind === "guest" ? m.email : m.note, m.state === "used" ? d.people.find((p) => p.id === m.used_by)?.name || STATE.used : STATE[m.state], m.state === "open" && m.until ? `until ${day(m.until)}` : ""].filter(Boolean).join(", ")}</p></div>
          {m.state === "open" && <Button variant="ghost" size="sm" onClick={() => copyMsg(kind === "guest" ? guestMsg(m) : codeMsg(m))}><Copy className="w-4 h-4 mr-1.5" />Copy message</Button>}
          {m.state === "open" && d.owner && <Button variant="ghost" size="icon" aria-label="Withdraw" onClick={() => act(() => api.delete(`/libraries/${id}/invites/${m.id}`), "Withdrawn")}><Trash2 className="w-4 h-4" /></Button>}
        </li>
      ))}
    </ul>
  );
  return (
    <div className="space-y-5" data-testid="invites-tab">
      <section className={`rounded-xl border p-5 flex flex-wrap items-center gap-4 ${d.on ? "border-emerald-400/30 bg-emerald-400/5" : "border-white/10"}`}>
        <Ticket className={`w-5 h-5 ${d.on ? "text-emerald-300" : "text-slate-400"}`} />
        <div className="flex-1 min-w-[240px]">
          <p className="font-medium">{d.on ? "Open by invitation only" : "Invitations are off. Readers see no change."}</p>
          <p className="text-sm text-slate-400 mt-0.5">{d.on ? `Since ${day(d.since)}. ${joined} joined by invitation, ${d.people.reduce((n, p) => n + p.open, 0)} codes with colleagues still to give.` : "Set up leaders and codes now, and switch on when you launch. The days on each code start only then."}</p>
        </div>
        {d.owner && (d.on ? <Button variant="secondary" onClick={() => save({ on: false })}>Open to everyone again</Button> : <Button onClick={() => setAsk(true)} data-testid="invites-switch">Switch on</Button>)}
      </section>

      {d.requests.length > 0 && (
        <Card title={`Asked to be invited (${d.requests.length})`} note="Inviting copies a personal message for you to send. The tool sends nothing itself.">
          <ul className="divide-y divide-white/5">{d.requests.map((r) => (
            <li key={r.id} className="py-2.5 flex flex-wrap items-center gap-3 text-sm" data-testid="invite-request"><div className="flex-1 min-w-[200px]"><p>{r.name}{r.organisation && <span className="text-slate-400">, {r.organisation}</span>}</p><p className="text-xs text-slate-500">{r.email}{r.knows && `, knows ${r.knows}`}</p></div>
              {(d.owner || !ours(r.email)) && <Button size="sm" onClick={() => answer(r)}>Invite</Button>}<Button size="sm" variant="ghost" onClick={() => act(() => api.delete(`/libraries/${id}/invites/requests/${r.id}`))}>Dismiss</Button></li>))}</ul>
        </Card>
      )}

      {d.owner && <Leaders id={id} d={d} act={act} title={lib.title} />}

      {d.owner && <Numbers d={d} onSave={save} />}

      <div className="grid lg:grid-cols-2 gap-5 items-start">
        {d.owner && (
          <Card title={`Your spare codes: ${d.spare.left} left`} note={d.spare.back ? `Includes ${d.spare.back} that colleagues didn't use in time.` : "Codes colleagues don't use in time come back here."}>
            <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await spare(sp)) setSp({ n: 1, note: "" }); }}>
              <div className="flex gap-2"><Input type="number" min={1} max={50} value={sp.n} onChange={(e) => setSp({ ...sp, n: Number(e.target.value) })} className="w-20" aria-label="How many" /><Input value={sp.note} maxLength={80} onChange={(e) => setSp({ ...sp, note: e.target.value })} placeholder="Who it's for (your own note)" aria-label="Note" /></div>
              <Button type="submit" size="sm" disabled={!d.spare.left || !(sp.n > 0)} data-testid="spare-make"><Ticket className="w-4 h-4 mr-1.5" />Make and copy</Button>
            </form>
            {list("spare")}
          </Card>
        )}
        <Card title="Invite a client personally" note="The only way in for clients: colleagues' codes don't work for them. A link opens for them in one tap, and waits 30 days.">
          <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); if (await guest(g.name, g.email)) setG({ name: "", email: "" }); }}>
            <div className="grid sm:grid-cols-2 gap-2"><Input required value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} placeholder="Name" aria-label="Client's name" data-testid="guest-name" /><Input required type="email" value={g.email} onChange={(e) => setG({ ...g, email: e.target.value })} placeholder="Email" aria-label="Client's email" data-testid="guest-email" /></div>
            <Button type="submit" size="sm" data-testid="guest-make"><UserPlus className="w-4 h-4 mr-1.5" />Make and copy the message</Button>
          </form>
          {list("guest")}
        </Card>
      </div>

      <Tracker d={d} title={lib.title} onPerson={(p, body) => act(() => api.put(`/libraries/${id}/invites/people/${p.id}`, body), body.leader ? `${p.name} is in the leadership group` : body.access ? `${p.name} can read again` : `${p.name} can no longer read`)} />
      {ask && <SwitchOn d={d} onClose={() => setAsk(false)} onDone={save} />}
    </div>
  );
}
