import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { toast } from "sonner";
import { api, copyText, errMsg } from "../lib/api";
import { showIn } from "../lib/scroll";

/* The owner tags someone who isn't on the team yet: pick them from the registered readers, or
   type their work email. They get a temporary password, which the owner sends on. */
export function AddColleague({ start, onDone, onClose }) {
  const [f, setF] = useState({ name: start, email: "" });
  const [found, setFound] = useState([]);
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState(null);
  const box = useRef(null);
  useEffect(() => { showIn(box.current); }, [made, found.length]);
  useEffect(() => {
    if (f.email || f.name.trim().length < 2) { setFound([]); return undefined; }
    let live = true;
    const t = setTimeout(() => api.get("/team/candidates", { params: { q: f.name } }).then((r) => live && setFound(r.data)).catch(() => {}), 250);
    return () => { live = false; clearTimeout(t); };
  }, [f.name, f.email]);
  const ok = f.name.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim());
  const add = async () => {
    if (!ok || busy) return;
    setBusy(true);
    try {
      const { data } = await api.post("/team", { name: f.name.trim(), email: f.email.trim() });
      setMade({ name: f.name.trim(), email: data.email, pw: data.password });
      onDone({ key: `s:${data.user_id}`, name: f.name.trim(), title: "", team: true });
    } catch (e) { toast.error(errMsg(e)); }
    setBusy(false);
  };
  const enter = (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }; // this sits inside the comment's own form
  const field = "w-full h-9 rounded-lg bg-black/25 border border-white/15 px-3 text-[13.5px] text-white placeholder:text-white/35 focus:outline-none focus:border-[#9db8d4]";
  const btn = "h-8 px-3.5 rounded-full bg-white text-[#0f1f33] text-[12.5px] font-medium disabled:opacity-50";
  return (
    <div ref={box} className="mt-2 rounded-xl border border-white/15 bg-black/20 p-3 space-y-2 text-white" data-testid="add-colleague">
      <div className="flex items-start gap-2">
        <p className="flex-1 text-[13px] leading-snug">{made ? `${made.name} is on the team and tagged` : "Give a colleague access"}
          <span className="block text-[12px] text-white/55">{made ? "No email goes out, so please send them this. The password is shown only once." : "They can see SDU's comments and answer readers. For SDU colleagues only."}</span></p>
        <button type="button" onClick={onClose} className="text-white/45 hover:text-white" aria-label="Close"><X className="w-3.5 h-3.5" /></button>
      </div>
      {made ? <>
        <p className="rounded-lg bg-black/25 px-3 py-2 text-[12.5px] leading-relaxed break-words" data-testid="colleague-login">{window.location.origin}/login<br />{made.email}<br /><span className="font-mono">{made.pw}</span></p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-8 px-3 rounded-full text-[12.5px] text-white/70 hover:bg-white/10">Done</button>
          <button type="button" className={btn} onClick={() => copyText(`Hi ${made.name.split(" ")[0]}, you can now answer comments on our Monthly Communique.\nSign in: ${window.location.origin}/login\nEmail: ${made.email}\nTemporary password: ${made.pw}\nYou'll be asked to choose your own password.`).then(() => toast.success("Copied. Send it to them directly."))}>Copy message</button>
        </div>
      </> : <>
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} onKeyDown={enter} placeholder="Name" aria-label="Name" maxLength={80} className={field} data-testid="colleague-name" />
        {found.length > 0 && <div className="space-y-1">
          <p className="text-[11.5px] text-white/50">Already registered as readers</p>
          {found.map((x) => <button type="button" key={x.email} onClick={() => setF({ name: x.name, email: x.email })} className="block w-full text-left rounded-lg px-2.5 py-1.5 text-[13px] bg-white/[0.05] hover:bg-white/10" data-testid="colleague-found">{x.name}<span className="block text-[11.5px] text-white/55 truncate">{[x.email, x.organisation].filter(Boolean).join(", ")}</span></button>)}
        </div>}
        <input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} onKeyDown={enter} type="email" placeholder="Work email" aria-label="Work email" maxLength={200} className={field} data-testid="colleague-email" />
        <div className="flex justify-end"><button type="button" onClick={add} disabled={!ok || busy} className={btn} data-testid="colleague-add">Give access and tag</button></div>
      </>}
    </div>
  );
}
