import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { api, copyText, errMsg, teamInvite } from "../lib/api";
import { showIn } from "../lib/scroll";

/* The owner tags someone who isn't on the team yet. `person` is someone already registered as a
   reader, so there is only a confirmation; otherwise their name and work email are typed. They get
   a separate team sign-in with a temporary password, which the owner sends on: a reader's own
   sign-in is never turned into a team one, because nobody has checked who registered it. */
export function AddColleague({ start, person = null, onDone, onClose }) {
  const [f, setF] = useState({ name: start, email: "" });
  const [who, setWho] = useState(person);
  const [found, setFound] = useState([]);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState(null);
  const box = useRef(null);
  useEffect(() => { showIn(box.current); }, [made, who, found.length]);
  useEffect(() => {
    if (who || f.email) { setFound([]); return undefined; }
    let live = true;
    const t = setTimeout(() => api.get("/team/candidates", { params: { q: f.name } }).then((r) => live && setFound(r.data)).catch(() => {}), 250);
    return () => { live = false; clearTimeout(t); };
  }, [f.name, f.email, who]);
  const ok = !!who || f.name.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim());
  const add = async () => {
    if (!ok || busy) return;
    setBusy(true);
    const { name, email } = who || { name: f.name.trim(), email: f.email.trim() };
    try {
      const { data } = await api.post("/team", { name, email, comments_only: true });
      setMade({ name, email: data.email, pw: data.password });
      onDone({ key: `s:${data.user_id}`, name, title: "", team: true });
    } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  };
  const enter = (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }; // this sits inside the comment's own form
  const field = "w-full h-9 rounded-lg bg-black/25 border border-white/15 px-3 text-[13.5px] text-white placeholder:text-white/35 focus:outline-none focus:border-[#9db8d4]";
  const btn = "h-8 px-3.5 rounded-full bg-white text-[#0f1f33] text-[12.5px] font-medium disabled:opacity-50";
  return (
    <div ref={box} className="mt-2 rounded-xl border border-white/15 bg-black/20 p-3 space-y-2 text-white" data-testid="add-colleague">
      <div className="flex items-start gap-2">
        <p className="flex-1 text-[13px] leading-snug">{made ? `${made.name} can now respond for SDU and is tagged` : who ? `Let ${who.name} respond for SDU?` : "Let a colleague respond for SDU"}
          <span className="block text-[12px] text-white/55">{made ? "No email goes out, so please send them this. The password is shown only once." : "They will see readers' questions and the team's notes, and answer as SDU. They can't change any issue."}</span></p>
        <button type="button" onClick={onClose} className="text-white/45 hover:text-white" aria-label="Close"><X className="w-3.5 h-3.5" /></button>
      </div>
      {made ? <>
        <p className="rounded-lg bg-black/25 px-3 py-2 text-[12.5px] leading-relaxed break-words" data-testid="colleague-login">{window.location.origin}/login<br />{made.email}<br /><span className="font-mono">{made.pw}</span></p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-8 px-3 rounded-full text-[12.5px] text-white/70 hover:bg-white/10">Done</button>
          <button type="button" className={btn} onClick={() => copyText(teamInvite(made)).then(() => toast.success("Copied. Send it to them directly."))}>Copy message</button>
        </div>
      </> : who ? <>
        <p className="rounded-lg bg-white/[0.05] px-2.5 py-1.5 text-[12.5px] text-white/75 break-words" data-testid="colleague-who">{[who.email, who.organisation].filter(Boolean).join(", ")}</p>
        {!who.colleague && <p className="text-[12.5px] leading-snug text-amber-200" data-testid="colleague-outside">This isn't an SDU email address. Please make sure {who.name} works at SDU and isn't a client.</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => (person ? onClose() : setWho(null))} className="h-8 px-3 rounded-full text-[12.5px] text-white/70 hover:bg-white/10">Not now</button>
          <button type="button" onClick={add} disabled={busy} className={btn} data-testid="colleague-add">Allow and tag</button>
        </div>
      </> : <>
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} onKeyDown={enter} placeholder="Name" aria-label="Name" maxLength={80} className={field} data-testid="colleague-name" />
        {found.length > 0 && <div className="space-y-1">
          <p className="text-[11.5px] text-white/50">Already registered as readers</p>
          {found.map((x) => <button type="button" key={x.email} onClick={() => setWho(x)} className="block w-full text-left rounded-lg px-2.5 py-1.5 text-[13px] bg-white/[0.05] hover:bg-white/10" data-testid="colleague-found">{x.name}<span className="block text-[11.5px] text-white/55 truncate">{[x.email, x.organisation].filter(Boolean).join(", ")}</span></button>)}
        </div>}
        <input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} onKeyDown={enter} type="email" placeholder="Work email" aria-label="Work email" maxLength={200} className={field} data-testid="colleague-email" />
        <div className="flex justify-end"><button type="button" onClick={add} disabled={!ok || busy} className={btn} data-testid="colleague-add">Allow and tag</button></div>
      </>}
    </div>
  );
}
