import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Loader2, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Switch } from "./ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { api, copyText, errMsg } from "../lib/api";
import { PRIME } from "../lib/prime";

// Access to internal comments, separate from anyone's job title.
const LEVELS = [["comments", "Answers comments only"], ["preparer", "Preparer"], ["staff", "Team member"], ["manager", "Manager"], ["partner", "Senior leadership"]];

const levelOf = (m) => (m.comments_only ? "comments" : m.preparer ? "preparer" : m.level);
const asLevel = (k) => (k === "comments" ? { comments_only: true, preparer: false, level: "staff" } : k === "preparer" ? { preparer: true, comments_only: false, level: "staff" } : { level: k, comments_only: false, preparer: false });

/* A designation typed once and saved when the field is left. */
function TitleField({ m, onSave }) {
  const [v, setV] = useState(m.title || "");
  return <Input value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== (m.title || "") && onSave(v)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    placeholder="Designation, e.g. Director" maxLength={60} className="h-9 w-[190px] text-xs" aria-label={`${m.name}'s designation`} data-testid={`title-${m.email}`} />;
}

/* The owner adds colleagues and resets their passwords here; nobody can sign up alone. */
export function PasswordShown({ who, pw, onClose, where = "" }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md bg-[#0B0F17] border-white/10 text-slate-50">
        <DialogHeader>
          <DialogTitle>Temporary password for {who}</DialogTitle>
          <DialogDescription className="text-slate-400">Share it with them directly (Teams or WhatsApp). It's shown only once. They'll be asked to choose their own password after signing in.</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <code className="flex-1 rounded-md bg-white/5 border border-white/10 px-3 py-2.5 font-mono text-[15px]" data-testid="temp-password">{pw}</code>
          <Button variant="secondary" onClick={() => copyText(pw).then(() => toast.success("Copied"))}><Copy className="w-4 h-4 mr-2" />Copy</Button>
        </div>
        <p className="text-xs text-slate-500">Sign-in page: {where || `${window.location.origin}/login`}</p>
      </DialogContent>
    </Dialog>
  );
}

export function ChangePassword({ open, onClose, forced = false }) {
  const [f, setF] = useState({ current: "", a: "", b: "" });
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (f.a !== f.b) return toast.error("The two new passwords don't match");
    setBusy(true);
    try { await api.post("/auth/password", { current: f.current, new: f.a }); toast.success("Password changed"); onClose(true); }
    catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !forced && onClose(false)}>
      <DialogContent className="max-w-md bg-[#0B0F17] border-white/10 text-slate-50">
        <DialogHeader>
          <DialogTitle>{forced ? "Choose your own password" : "Change password"}</DialogTitle>
          <DialogDescription className="text-slate-400">{forced ? "You signed in with a temporary password. Please replace it with one only you know." : "Use at least 8 characters."}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          <Input type="password" required placeholder={forced ? "Temporary password" : "Current password"} value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} autoComplete="current-password" data-testid="pw-current" />
          <Input type="password" required minLength={8} placeholder="New password" value={f.a} onChange={(e) => setF({ ...f, a: e.target.value })} autoComplete="new-password" data-testid="pw-new" />
          <Input type="password" required minLength={8} placeholder="New password again" value={f.b} onChange={(e) => setF({ ...f, b: e.target.value })} autoComplete="new-password" data-testid="pw-new2" />
          <Button type="submit" className="w-full" disabled={busy} data-testid="pw-save">{busy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save password</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function Team({ account }) {
  const [t, setT] = useState(null);
  const [f, setF] = useState({ name: "", email: "" });
  const [busy, setBusy] = useState(false);
  const [shown, setShown] = useState(null);
  const [pwOpen, setPwOpen] = useState(false);
  const [requests, setRequests] = useState(null);
  const load = useCallback(() => api.get("/team").then((r) => setT(r.data)).catch(() => setT(false)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (account?.user?.is_admin) api.get("/admin/requests").then((r) => setRequests(r.data)).catch(() => {}); }, [account]);
  // a notification about a login request opens the dashboard on it
  useEffect(() => { if (requests?.length && window.location.hash === "#access-requests") document.getElementById("access-requests")?.scrollIntoView({ block: "center" }); }, [requests, t]);
  const add = async (e) => {
    e.preventDefault();
    setBusy(true);
    try { const { data } = await api.post("/team", f); setShown({ who: f.name, pw: data.password }); setF({ name: "", email: "" }); load(); }
    catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  };
  const reset = async (m) => {
    if (!window.confirm(`Give ${m.name} a new temporary password? Their current password stops working.`)) return;
    try { const { data } = await api.post(`/team/${m.user_id}/reset`); setShown({ who: m.name, pw: data.password }); } catch (err) { toast.error(errMsg(err)); }
  };
  const setTitle = async (m, title) => {
    try {
      if (m.user_id === t.me) await api.put("/team/me", { title }); else await api.put(`/team/${m.user_id}`, { title });
      setT((x) => ({ ...x, members: x.members.map((y) => (y.user_id === m.user_id ? { ...y, title } : y)) }));
      toast.success("Designation saved");
    } catch (err) { toast.error(errMsg(err)); }
  };
  const setRole = async (m, patch) => {
    setT((x) => ({ ...x, members: x.members.map((y) => (y.user_id === m.user_id ? { ...y, ...patch } : y)) }));
    try { const { role, ...send } = patch; await api.put(`/team/${m.user_id}`, send); if (role) load(); toast.success("Saved"); } catch (err) { toast.error(errMsg(err)); load(); }
  };
  const remove = async (m) => {
    if (!window.confirm(`Remove ${m.name}? They won't be able to sign in any more.`)) return;
    try { await api.delete(`/team/${m.user_id}`); load(); } catch (err) { toast.error(errMsg(err)); }
  };
  const switchPreparers = async (on) => {
    if (!on && t.members.some((m) => m.preparer) && !window.confirm(`Switch preparers off? The ${PRIME} clients close for every preparer. They keep the issues and comments.`)) return;
    try { await api.put("/team/preparers", { on }); toast.success(on ? "Preparers are on. Choose the level for each person below." : "Preparers are off"); load(); } catch (err) { toast.error(errMsg(err)); }
  };
  if (t === false) return null;
  return (
    <section className="space-y-4" data-testid="team-section">
      <div className="flex items-end justify-between gap-3">
        <h2 className="font-display text-base md:text-lg font-semibold">Team <span className="text-slate-500 font-mono text-sm ml-2">{t?.members.length ?? 0}</span></h2>
        <Button variant="ghost" size="sm" onClick={() => setPwOpen(true)} data-testid="change-password"><KeyRound className="w-4 h-4 mr-2" />Change my password</Button>
      </div>
      {!t ? <p className="text-sm text-slate-500">Loading...</p> : (
        <div className="rounded-xl border border-white/10 divide-y divide-white/5">
          {t.can_switch_preparers && (
            <label className="p-3 flex items-start gap-3 cursor-pointer" data-testid="preparers-switch">
              <Switch checked={t.preparers_on} onCheckedChange={switchPreparers} aria-label="Preparers" />
              <span><span className="block text-sm font-medium">Preparers {t.preparers_on ? "on" : "off"}</span>
                <span className="block text-xs text-slate-400 max-w-[80ch]">A preparer uploads and edits issues, answers comments, and writes {PRIME} pieces for the clients you give them. They never see the reader list, the full {PRIME} list, downloads or settings, and can't delete an issue. {t.preparers_on ? "" : "While this is off, nobody can be given the level."}</span></span>
            </label>
          )}
          {t.members.map((m) => (
            <div key={m.user_id} className="p-3 flex items-center gap-3">
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium">{m.name} {m.role === "owner" && <span className="text-[11px] rounded-full bg-blue-400/15 text-blue-300 px-2 py-0.5 ml-1">Owner</span>}</div>
                <div className="text-xs text-slate-400">{m.email}</div>
              </div>
              {t.can_manage || m.user_id === t.me ? <TitleField m={m} onSave={(v) => setTitle(m, v)} /> : m.title ? <span className="text-xs text-slate-300">{m.title}</span> : null}
              {m.role === "owner" ? <span className="text-xs text-slate-500">Full access, moderator</span> : t.can_manage ? <>
                <select value={levelOf(m)} onChange={(e) => setRole(m, asLevel(e.target.value))} className="h-9 rounded-md bg-black/30 border border-white/10 px-2 text-xs" aria-label={`${m.name}'s level`} data-testid={`level-${m.email}`}>
                  {LEVELS.filter(([k]) => k !== "preparer" || t.preparers_on || m.preparer).map(([k, n]) => <option key={k} value={k}>{n}</option>)}
                </select>
                <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer" title="Moderators approve reader comments before everyone can see them">
                  <input type="checkbox" checked={!!m.moderator} onChange={(e) => setRole(m, { moderator: e.target.checked })} data-testid={`mod-${m.email}`} />Moderator
                </label>
              </> : <span className="text-xs text-slate-500">{LEVELS.find(([k]) => k === levelOf(m))?.[1]}{m.moderator ? ", moderator" : ""}</span>}
              {t.can_manage && m.user_id !== t.me && (
                <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer" title="Owners add and remove people, reset passwords and download backups. Have at least two.">
                  <input type="checkbox" checked={m.role === "owner"} onChange={(e) => { if (window.confirm(e.target.checked ? `Make ${m.name} an owner? They will be able to add and remove people and download backups.` : `Make ${m.name} a regular member again?`)) setRole(m, { owner: e.target.checked, role: e.target.checked ? "owner" : "member" }); }} data-testid={`owner-${m.email}`} />Owner
                </label>
              )}
              {t.can_grant_prime && (m.user_id === t.me ? <span className="text-xs text-slate-500">Sees {PRIME}</span> : m.preparer ? (
                <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer" title={`Can approve ${PRIME} pieces for the clients they look after, without waiting for you.`}>
                  <input type="checkbox" checked={!!m.approves_prime} onChange={(e) => { if (window.confirm(e.target.checked ? `Let ${m.name} approve pieces for their own clients? They will reach the client without you seeing them first.` : `Stop ${m.name} approving pieces?`)) setRole(m, { approves_prime: e.target.checked }); }} data-testid={`approves-${m.email}`} />Approves their own clients
                </label>) : (
                <label className="flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer" title={`Sees which readers are ${PRIME} clients and prepares their pieces. Everyone else sees them as ordinary readers.`}>
                  <input type="checkbox" checked={!!m.sees_prime} onChange={(e) => { if (window.confirm(e.target.checked ? `Let ${m.name} see which readers are ${PRIME} clients?` : `Stop ${m.name} seeing which readers are ${PRIME} clients?`)) setRole(m, { sees_prime: e.target.checked }); }} data-testid={`prime-${m.email}`} />Sees {PRIME}
                </label>))}
              {t.can_manage && m.role !== "owner" && <>
                <Button variant="secondary" size="sm" onClick={() => reset(m)} data-testid={`reset-${m.email}`}>Reset password</Button>
                <Button variant="ghost" size="icon" onClick={() => remove(m)} aria-label={`Remove ${m.name}`}><Trash2 className="w-4 h-4" /></Button>
              </>}
            </div>
          ))}
          {t.can_manage && (
            <form onSubmit={add} className="p-3 flex flex-wrap items-center gap-2" data-testid="team-add">
              <Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Name" className="w-[180px]" data-testid="team-name" />
              <Input required type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} placeholder="Work email" className="flex-1 min-w-[200px]" data-testid="team-email" />
              <Button type="submit" disabled={busy} data-testid="team-add-btn">{busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <UserPlus className="w-4 h-4 mr-2" />}Add person</Button>
            </form>
          )}
        </div>
      )}
      {t?.can_manage && <p className="text-xs text-slate-500">People you add share this workspace: its libraries, flipbooks and brand. Nobody else can create a FlipCraft account; others can only request access. The designation is shown beside a person's comments, for example "SDU, Director". The access level is separate. Someone who answers comments only can reply as SDU but can't open or change an issue. {t.preparers_on ? "A preparer works on issues, comments and their own clients only. " : ""}Team members also work on the issues, the settings and the rest of the dashboard. Managers and senior leadership also see readers' details and comments for "Managers and above". Moderators approve reader comments before every reader sees them. Keep at least two owners, so the workspace never depends on one login.</p>}
      {requests && requests.length > 0 && (
        <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 space-y-2" id="access-requests" data-testid="access-requests">
          <p className="text-sm font-medium text-amber-200">Access requests</p>
          {requests.map((r) => (
            <div key={r.id} className="text-sm flex items-start gap-3">
              <div className="flex-1"><span className="font-medium">{r.name}</span>{r.organisation && <span className="text-slate-400">, {r.organisation}</span>} <a href={`mailto:${r.email}`} className="text-blue-300 hover:underline">{r.email}</a>{r.message && <div className="text-xs text-slate-400 italic">"{r.message}"</div>}</div>
              <Button variant="ghost" size="sm" onClick={() => api.delete(`/admin/requests/${r.id}`).then(() => setRequests((l) => l.filter((x) => x.id !== r.id)))}>Dismiss</Button>
            </div>
          ))}
        </div>
      )}
      {shown && <PasswordShown who={shown.who} pw={shown.pw} onClose={() => setShown(null)} />}
      <ChangePassword open={pwOpen} onClose={() => setPwOpen(false)} />
    </section>
  );
}
