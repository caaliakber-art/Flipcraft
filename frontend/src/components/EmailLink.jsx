import { useState } from "react";
import { CheckCircle2, Copy, Mail, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { api, copyText, errMsg } from "../lib/api";

/* One link for the monthly issue email. Whoever sends the email pastes the same link every
   month: the mailing tool fills in each reader's address, the library recognises them and
   opens with their topics first. If the tool doesn't fill it in, the link still opens the
   latest issue for everyone, so a mistake never breaks the email. */
export const MAIL_TOOLS = [
  { id: "mailchimp", name: "Mailchimp", tag: "*|EMAIL|*" },
  { id: "zoho", name: "Zoho Campaigns", tag: "$[LI:EMAIL]$" },
  { id: "brevo", name: "Brevo (Sendinblue)", tag: "{{ contact.EMAIL }}" },
  { id: "sheet", name: "Gmail or Outlook mail merge from a sheet (column called Email)", tag: "{{Email}}" },
  { id: "other", name: "Something else", tag: "" },
];

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

export function checkLink(text, slug) {
  let u;
  try { u = new URL(String(text || "").trim()); } catch { return { ok: false, why: "That doesn't look like a link. Copy the whole link from the test email and paste it here." }; }
  if (!u.pathname.includes(`/library/${slug}`)) return { ok: false, why: "This link points somewhere else. Paste the link from the issue email itself." };
  const e = u.searchParams.get("e");
  if (!e) return { ok: false, why: "The link has no reader address in it. Copy the link again with the Copy button above, and paste it into the email as it is." };
  if (!EMAIL_RE.test(e.trim()) || /[|{}[\]$%<>«»*]/.test(e)) return { ok: false, why: `The mailing tool didn't fill in the address: the link still says "${e}". Check that the right mailing tool is picked above, then send yourself another test.` };
  return { ok: true, email: e.trim().toLowerCase() };
}

export default function EmailLink({ lib, base, onSaved }) {
  const known = MAIL_TOOLS.find((t) => t.tag && t.tag === lib.email_tag);
  const [tool, setTool] = useState(known?.id || (lib.email_tag ? "other" : ""));
  const [custom, setCustom] = useState(known ? "" : lib.email_tag || "");
  const [test, setTest] = useState("");
  const tag = tool === "other" ? custom.trim() : MAIL_TOOLS.find((t) => t.id === tool)?.tag || "";
  const link = tag ? `${base}?e=${tag}` : "";
  const result = test.trim() ? checkLink(test, lib.slug) : null;

  const pick = async (id, typed = custom) => {
    setTool(id);
    const t = id === "other" ? typed.trim() : MAIL_TOOLS.find((x) => x.id === id)?.tag || "";
    if (t === (lib.email_tag || "")) return;
    try { const { data } = await api.put(`/libraries/${lib.id}`, { email_tag: t }); onSaved?.(data); } catch (e) { toast.error(errMsg(e)); }
  };

  return (
    <div className="rounded-xl border border-white/10 p-5 space-y-4" data-testid="email-link">
      <div>
        <h2 className="font-semibold flex items-center gap-2"><Mail className="w-4 h-4" />Link for the issue email</h2>
        <p className="text-sm text-slate-400 mt-1">Use this link as the "Read this issue" button in the monthly email. Each reader lands on their own topics. It's the same link every month.</p>
      </div>

      <div className="space-y-2">
        <div className="text-xs font-medium text-slate-300">1. Which tool sends the email? <span className="text-slate-500 font-normal">(set once)</span></div>
        <select value={tool} onChange={(e) => pick(e.target.value)} className="w-full h-10 rounded-md bg-black/30 border border-white/10 px-2 text-sm" data-testid="email-tool">
          <option value="">Choose...</option>
          {MAIL_TOOLS.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        {tool === "other" && (
          <div className="space-y-1">
            <Input value={custom} onChange={(e) => setCustom(e.target.value)} onBlur={() => pick("other", custom)} placeholder="Your tool's tag for the email address" className="font-mono text-xs" />
            <p className="text-xs text-slate-500">Your mailing tool's help pages call this a "merge tag", "personalisation tag" or "placeholder" for the email address.</p>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="text-xs font-medium text-slate-300">2. Copy the link into the email</div>
        <Input readOnly value={link || "Choose the mailing tool first"} className="font-mono text-xs" onFocus={(e) => e.target.select()} data-testid="email-link-value" />
        <Button className="w-full" disabled={!link} onClick={async () => { await copyText(link); toast.success("Link copied. Paste it as the link on the email's Read button."); }} data-testid="email-link-copy"><Copy className="w-4 h-4 mr-2" />Copy email link</Button>
        <p className="text-xs text-slate-500">Paste it exactly as it is. Don't type over the part after <span className="font-mono">?e=</span>; the mailing tool fills it in for each person.</p>
      </div>

      <div className="space-y-2">
        <div className="text-xs font-medium text-slate-300">3. Check it <span className="text-slate-500 font-normal">(first time, or if the tool changes)</span></div>
        <p className="text-xs text-slate-500">Send a test email to yourself, open it, right-click the Read button, choose "Copy link", and paste it here.</p>
        <Input value={test} onChange={(e) => setTest(e.target.value)} placeholder="Paste the link from your test email" className="text-xs" data-testid="email-link-test" />
        {result && (result.ok
          ? <p className="text-sm text-emerald-300 flex gap-2" data-testid="email-link-ok"><CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />Working. This link opens the library for {result.email}. You can send the email.</p>
          : <p className="text-sm text-amber-300 flex gap-2" data-testid="email-link-bad"><XCircle className="w-4 h-4 shrink-0 mt-0.5" />{result.why}</p>)}
      </div>

      <p className="text-xs text-slate-500 border-t border-white/5 pt-3">If anything goes wrong with the tag, readers still land on the latest issue as usual. Nobody sees an error.</p>
    </div>
  );
}
