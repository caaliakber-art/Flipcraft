import { useEffect, useState } from "react";
import { Bell, BellRing } from "lucide-react";
import { toast } from "sonner";
import { errMsg } from "../lib/api";
import { pushOff, pushOn, pushStatus, pushSupport } from "../lib/push";

function useNotify(path) {
  const [support, setSupport] = useState(pushSupport);
  const [on, setOn] = useState(null); // null while checking
  const [busy, setBusy] = useState(false);
  useEffect(() => { let live = true; pushStatus(path).then((v) => live && setOn(v)).catch(() => live && setOn(false)); return () => { live = false; }; }, [path]);
  const toggle = async () => {
    setBusy(true);
    try {
      if (on) { if (await pushOff(path)) setOn(false); else toast.error("That didn't go through. Please try again."); }
      else setOn(await pushOn(path));
    } catch (e) { toast.error(errMsg(e, "Notifications couldn't be switched on in this browser.")); }
    setSupport(pushSupport()); setBusy(false);
  };
  return { support, on, busy, toggle };
}

/* In the dashboard bell: a colleague switches notifications on for the device in their hand. */
export function TeamNotify({ owner = false }) {
  const { support, on, busy, toggle } = useNotify("/team/push");
  const why = {
    home: "To get notifications on this iPhone or iPad, tap Share, then Add to Home Screen, and open the dashboard from there.",
    app: "The Android app can't show notifications. Open the dashboard in Chrome to switch them on.",
    blocked: "Notifications are blocked for this site. Allow them in the browser's site settings, then reload.",
    no: "This browser can't show notifications. Chrome, Edge, Firefox and Safari can.",
  }[support];
  const what = owner ? "comments, requests and milestones" : "comments";
  return (
    <div className="border-t border-white/10 pt-2.5 flex items-center gap-3" data-testid="team-notify">
      <p className="flex-1 text-xs text-slate-400">{why || (on ? `This device tells you about ${what}.` : `Hear about ${what} on this device, even when this page is closed.`)}</p>
      {!why && on !== null && <button onClick={toggle} disabled={busy} className={`h-8 px-3 rounded-md text-xs shrink-0 disabled:opacity-50 ${on ? "border border-white/15 text-slate-300" : "bg-blue-500 text-white"}`} data-testid="team-notify-toggle">{on ? "Turn off" : "Turn on notifications"}</button>}
    </div>
  );
}

/* On the reader's site, beside their own comments: be told when SDU replies. */
export function ReaderNotify({ slug }) {
  const { support, on, busy, toggle } = useNotify(`/public/libraries/${slug}/push`);
  if (support === "home") return <p className="text-[12px] text-white/50 leading-snug">To hear about replies on this device, add the Communique to your Home Screen and open it from there.</p>;
  if (support !== "ok" || on === null) return null;
  return (
    <button type="button" onClick={toggle} disabled={busy} className="flex items-center gap-1.5 text-[12.5px] text-[color:var(--mist)] hover:text-white disabled:opacity-50" data-testid="reader-notify">
      {on ? <BellRing className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}{on ? "We'll tell you on this device when SDU replies. Turn off" : "Tell me on this device when SDU replies"}
    </button>
  );
}
