import { useEffect, useRef, useState } from "react";
import { ArrowRight, Award, Check, Copy, Loader2, MailOpen, Play, Share2, Ticket, X } from "lucide-react";
import { toast } from "sonner";
import { copyText, errMsg, fileUrl, publicApi, pulse } from "../lib/api";
import { nudgeIn, nudgeInvalid } from "../lib/nudge";

/* The welcome page of a library that is open by invitation, the one item a shared link opens,
   and the codes a colleague has to pass on. The rules live on the server (backend/invites.py). */

const field = "w-full h-12 rounded-xl bg-black/25 border border-white/15 px-4 text-[16px] placeholder:text-white/40 focus:outline-none focus:border-[color:var(--mist)]";
const primary = "w-full h-12 rounded-full bg-white text-[color:var(--ink)] text-[15px] font-medium disabled:opacity-60 flex items-center justify-center gap-2";
const first = (n = "") => n.trim().split(/\s+/)[0] || "";

function Shared({ x, lib, firm }) {
  const [paused, setPaused] = useState(true);
  const v = useRef(null);
  if (x.kind === "video") {
    const play = () => { const el = v.current; if (!el) return; if (el.paused) el.play().catch(() => {}); else el.pause(); };
    return (
      <div className="relative w-full max-w-[380px] mx-auto rounded-[24px] overflow-hidden bg-black shadow-[0_30px_60px_-30px_rgba(0,0,0,0.9)]" style={{ aspectRatio: x.video.width && x.video.height ? `${x.video.width} / ${x.video.height}` : "9 / 16" }} data-testid="shared-video">
        <video ref={v} src={fileUrl(x.video.video)} poster={x.video.poster ? fileUrl(x.video.poster) : undefined} playsInline controls={!paused} preload="metadata"
          onPlay={() => { setPaused(false); pulse(lib.slug, [{ reel: x.video.id }]); }} onEnded={() => setPaused(true)} className="absolute inset-0 w-full h-full object-contain" />
        {paused && (
          <button onClick={play} className="absolute inset-0 w-full flex flex-col justify-end text-left bg-gradient-to-t from-black/85 via-black/20 to-transparent p-5" aria-label={`Play ${x.video.title}`} data-testid="shared-play">
            <span className="absolute inset-0 grid place-items-center"><span className="w-16 h-16 rounded-full bg-black/50 grid place-items-center"><Play className="w-7 h-7 ml-1" fill="currentColor" /></span></span>
            <span className="text-[19px] font-medium leading-snug">{x.video.title}</span>
            {x.video.caption && <span className="mt-1 text-[14.5px] text-white/80 line-clamp-2">{x.video.caption}</span>}
          </button>
        )}
      </div>
    );
  }
  if (x.kind === "card") {
    return (
      <article className="w-full rounded-[24px] bg-[color:var(--paper)] text-[color:var(--ink)] p-6 sm:p-8 shadow-[0_30px_60px_-30px_rgba(0,0,0,0.9)]" data-testid="shared-card">
        <p className="lib-cond text-[13.5px] text-[color:var(--steel)]">{[x.card.section, x.card.issue].filter(Boolean).join(" · ")}</p>
        <h2 className="mt-3 text-[clamp(24px,3.2vw,34px)] font-light leading-[1.15] tracking-[-0.015em]">{x.card.headline}</h2>
        {x.card.summary && <p className="mt-4 text-[17px] leading-relaxed text-[#2b3a4d]">{x.card.summary}</p>}
        <p className="mt-6 text-[13.5px] text-[color:var(--steel)]">From the {firm} {lib.title}</p>
      </article>
    );
  }
  return (
    <div className="flex items-center gap-6 w-full" data-testid="shared-issue">
      {x.issue.cover && <img src={fileUrl(x.issue.cover)} alt="" className="w-[132px] sm:w-[190px] rounded-[3px] shadow-2xl shrink-0" />}
      <div className="min-w-0">
        <h2 className="text-[clamp(24px,3vw,34px)] font-light leading-tight">{x.issue.label}</h2>
        <ul className="mt-3 space-y-1 text-[15px] text-white/75">{x.issue.sections.map((s) => <li key={s}>{s}</li>)}</ul>
      </div>
    </div>
  );
}

export function InviteDoor({ slug, lib, firm, reader, profile, code: given = "", shared: sharedCode = "", onIn, onSignOut }) {
  const [code, setCode] = useState(given);
  const [look, setLook] = useState(null);
  const [shared, setShared] = useState(null);
  const [mode, setMode] = useState(given ? "look" : "code"); // look | code | join | lead | signin | forgot | ask | asked
  const [f, setF] = useState({ name: "", email: "", password: "", organisation: "", knows: "", website: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [step, setStep] = useState("who"); // joining: name and email first, then a password
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const go = (m) => { setMode(m); setErr(""); setNote(""); setStep("who"); };
  const domain = (lib.domain || "").toLowerCase().replace(/^@/, "");
  const toSecret = (e) => {
    e.preventDefault(); setErr("");
    const form = e.currentTarget;
    const em = f.email.trim().toLowerCase();
    if (!f.name.trim()) { setErr("Please tell us your name."); nudgeIn(form, "door-name"); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { setErr("That email doesn't look complete. Please check it."); nudgeIn(form, "door-email"); return; }
    if (lib.colleagues_only && domain && !em.endsWith(`@${domain}`)) { setErr(`This invitation is for ${firm} colleagues. Please use your ${domain} email.`); nudgeIn(form, "door-email"); return; }
    setF((x) => ({ ...x, email: em })); setStep("secret");
  };
  const known = !!(reader?.token && profile?.own); // has an account here, but isn't in

  const check = async (c) => {
    setBusy(true); setErr("");
    try {
      // a leader's personal link: they only choose a password, and later it leads to signing in
      const { data } = await publicApi.get(`/public/libraries/${slug}/invite/${encodeURIComponent(c.trim())}`).catch((e) => { if (known) return { data: {} }; throw e; });
      if (data.lead) {
        if (data.done && known) { onIn(null); return; }
        setLook(data); setCode(data.code); setF((x) => ({ ...x, name: data.name, email: data.email })); setMode(data.done ? "signin" : "lead"); setBusy(false);
        return;
      }
      if (known) { await publicApi.post(`/public/libraries/${slug}/invite`, { code: c }); onIn(null); return; }
      setLook(data); setCode(data.code); setMode("join");
    } catch (e) { if (!lib.locked) { onIn(null); return; } setErr(errMsg(e)); setMode("code"); }
    setBusy(false);
  };
  useEffect(() => { if (given) check(given); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (sharedCode) publicApi.get(`/public/libraries/${slug}/shared/${encodeURIComponent(sharedCode)}`).then((r) => setShared(r.data)).catch(() => {});
  }, [slug, sharedCode]);

  const run = (fn) => async (e) => {
    const form = e?.currentTarget;
    e?.preventDefault(); setBusy(true); setErr("");
    try { await fn(); } catch (x) {
      if (x?.response?.status === 409 && /Sign in/.test(x.response.data?.detail || "")) setMode("signin");
      setErr(x?.response ? errMsg(x) : x?.message || errMsg(x));
      if (x?.response?.status === 401) nudgeIn(form, "door-password");
    }
    setBusy(false);
  };
  const register = (m) => run(async () => {
    try {
      const { data } = await publicApi.post(`/public/libraries/${slug}/register`, { mode: m, name: f.name, email: f.email, password: f.password, website: f.website, ...(m === "join" ? { code } : {}) });
      onIn({ token: data.token, name: data.name });
    } catch (x) {
      if (m !== "join" || x?.response?.status !== 409 || !/Sign in/.test(x.response.data?.detail || "")) throw x;
      // already registered: the password they just typed may well be theirs
      const { data } = await publicApi.post(`/public/libraries/${slug}/register`, { mode: "signin", email: f.email, password: f.password, website: f.website })
        .catch(() => { setMode("signin"); setF((v) => ({ ...v, password: "" })); throw new Error("You're already registered with this email. Enter your password to sign in."); });
      onIn({ token: data.token, name: data.name });
    }
  });
  const choose = run(async () => { const { data } = await publicApi.post(`/public/libraries/${slug}/invite/${encodeURIComponent(code)}/password`, { password: f.password }); onIn({ token: data.token, name: data.name }); });
  const openGuest = run(async () => { const { data } = await publicApi.post(`/public/libraries/${slug}/invite/${encodeURIComponent(code)}/open`); onIn({ token: data.token, name: data.name }); });
  const ask = run(async () => { await publicApi.post(`/public/libraries/${slug}/invite-request`, { name: f.name, email: f.email, organisation: f.organisation, knows: f.knows, website: f.website }); setMode("asked"); });
  const forgot = run(async () => {
    try { await publicApi.post(`/public/libraries/${slug}/desk/email`, { email: f.email, website: f.website, reset: true }); setNote("If that address is registered with us, a link is on its way. It works once, for 30 minutes."); }
    catch (x) { if (x?.response?.status !== 503) throw x; setNote(`Please write to ${lib.brand?.contact || lib.brand?.name || firm} and we'll set up a new password for you straight away.`); }
  });

  const guest = look?.guest;
  const [title, line] = mode === "join" && guest ? [`${first(look.name)}, this is for you`, `${look.by || firm} would like you to have the ${firm} ${lib.title}: what changed this month, and what it means for you.`]
    : mode === "join" && step === "secret" ? [f.name.trim() ? `Nice to meet you, ${first(f.name)}` : "One last step", "Choose a password and you're in. It keeps your space yours on any device."]
    : mode === "join" ? [look?.by ? `${first(look.by)} has invited you in` : "You're invited", `${lib.colleagues_only ? `This invitation is for ${firm} colleagues only. Use your ${lib.domain || firm} email` : "Tell us who you are"} and choose a password. It opens your space on any device.`]
    : mode === "lead" ? [`Welcome, ${first(look.name)}`, "Your place is ready. Choose a password and start reading. It opens your space on any device."]
    : mode === "signin" ? ["Welcome back", "Sign in and pick up where you left off."]
    : mode === "forgot" ? ["Choose a new password", "Enter the email you registered with."]
    : mode === "ask" ? ["Ask for an invitation", `Tell us who you are and someone from ${firm} will be in touch.`]
    : mode === "asked" ? ["Thank you", `Your request is with ${firm}. We'll send your invitation personally.`]
    : [shared ? "There's more inside" : "Open by invitation", `Have a code? Enter it here. If not, ask anyone you know at ${firm} for one.`];
  const link = "text-[color:var(--mist)] hover:text-white font-medium";
  const secret = <input autoFocus={mode === "join" && step === "secret"} required minLength={8} type="password" value={f.password} onChange={set("password")} placeholder={["join", "lead"].includes(mode) ? "Choose a password (8 or more characters)" : "Password"} aria-label="Password" autoComplete={["join", "lead"].includes(mode) ? "new-password" : "current-password"} className={field} data-testid="door-password" />;
  const email = <input required type="email" value={f.email} onChange={set("email")} placeholder={mode === "join" && lib.colleagues_only ? `Your ${firm} email` : "Work email"} aria-label="Email" autoComplete="email" className={field} data-testid="door-email" />;
  const name = <input required value={f.name} onChange={set("name")} placeholder="Your name" aria-label="Your name" autoComplete="name" className={field} data-testid="door-name" />;
  const submit = (label) => <button disabled={busy} className={primary} data-testid="door-submit">{busy && <Loader2 className="w-4 h-4 animate-spin" />}{label}</button>;

  return (
    <div className="lib min-h-screen w-full text-white flex flex-col" data-testid="invite-door">
      <div className="lib-veil" aria-hidden="true" />
      <header className="relative z-10 h-16 px-5 sm:px-8 flex items-center gap-4 border-b border-white/10 shrink-0">
        {lib.brand?.logo && <img src={fileUrl(lib.brand.logo)} alt={lib.brand.name || firm} className="h-7 w-auto max-w-[140px] object-contain brightness-0 invert" />}
        <span className="text-[17px] text-white/90 truncate">{lib.title}</span>
      </header>
      <main className={`relative z-10 flex-1 w-full mx-auto px-5 sm:px-8 py-8 sm:py-12 grid gap-10 items-center ${shared ? "max-w-5xl lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-16" : "max-w-[440px]"}`}>
        {shared && <Shared x={shared} lib={lib} firm={firm} />}
        <section className="w-full" aria-live="polite" onInvalidCapture={(e) => nudgeInvalid({ target: e.target, currentTarget: e.target.form })}>
          {!shared && lib.pitch_title && ["code", "look"].includes(mode) && <p className="mb-3 text-[16px] text-[color:var(--mist)]">{lib.pitch_title}</p>}
          <h1 className={`font-light leading-[1.08] tracking-[-0.02em] ${shared ? "text-[30px]" : "text-[clamp(34px,8vw,46px)]"}`}>{mode === "look" ? "Opening your invitation" : title}</h1>
          {mode === "look" ? <Loader2 className="mt-6 w-6 h-6 animate-spin text-white/60" /> : <p className="mt-3 text-[16px] text-white/70 leading-relaxed">{line}</p>}

          {mode === "code" && (
            <form onSubmit={(e) => { e.preventDefault(); check(code); }} className="mt-6 space-y-3">
              {known && <p className="text-[14px] text-white/60">You're signed in as {profile.name || reader.name}. <button type="button" onClick={onSignOut} className={link}>Not you?</button></p>}
              <input required minLength={4} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="SDU-XXXX-XXXX" aria-label="Invitation code" autoCapitalize="characters" autoComplete="off" spellCheck={false} className={`${field} tracking-[0.08em]`} data-testid="door-code" />
              {submit("Continue")}
            </form>
          )}
          {mode === "join" && guest && <div className="mt-7"><button onClick={openGuest} disabled={busy} className={primary} data-testid="door-guest">{busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <MailOpen className="w-4 h-4" />}Open the {lib.title}</button></div>}
          {mode === "join" && !guest && step === "who" && <form onSubmit={toSecret} noValidate className="mt-6 space-y-3" data-step="who">{name}{email}{submit("Continue")}</form>}
          {mode === "join" && !guest && step === "secret" && (
            <form onSubmit={register("join")} className="mt-6 space-y-3" data-step="secret">
              <div className="flex items-center gap-2 h-11 px-4 rounded-xl bg-white/[0.07] text-[14px] text-white/70" data-testid="door-who">
                <span className="min-w-0 flex-1 truncate">{f.email}</span>
                <button type="button" onClick={() => { setStep("who"); setErr(""); }} className={`shrink-0 ${link}`} data-testid="door-change">Change</button>
                <input type="email" value={f.email} readOnly autoComplete="username" className="hidden" aria-hidden="true" tabIndex={-1} />
              </div>
              {secret}{submit("Start reading")}
            </form>
          )}
          {mode === "lead" && (
            <form onSubmit={choose} className="mt-6 space-y-3">
              <input readOnly type="email" value={f.email} aria-label="Your email" autoComplete="username" className={`${field} text-white/70`} data-testid="door-email" />
              {secret}{submit("Start reading")}
            </form>
          )}
          {mode === "signin" && <form onSubmit={register("signin")} className="mt-6 space-y-3">{email}{secret}{submit("Sign in")}<div className="text-right"><button type="button" onClick={() => go("forgot")} className={`text-[13.5px] ${link}`}>Forgot password?</button></div></form>}
          {mode === "forgot" && <form onSubmit={forgot} className="mt-6 space-y-3">{email}{submit("Email me a link")}</form>}
          {mode === "ask" && (
            <form onSubmit={ask} className="mt-6 space-y-3">
              {name}{email}
              <input value={f.organisation} onChange={set("organisation")} placeholder="Organisation" aria-label="Organisation" autoComplete="organization" className={field} />
              <input value={f.knows} onChange={set("knows")} placeholder={`Who do you know at ${firm}? (optional)`} aria-label={`Who do you know at ${firm}`} className={field} />
              <input tabIndex={-1} autoComplete="off" value={f.website} onChange={set("website")} className="hidden" aria-hidden="true" />
              {submit("Send my request")}
            </form>
          )}
          {err && <p className="mt-3 text-[14px] text-[#ffb4a8]" role="alert" data-testid="door-error">{err}</p>}
          {note && <p className="mt-3 text-[14px] text-white/80">{note}</p>}

          {mode !== "look" && (
            <div className="mt-6 pt-5 border-t border-white/10 space-y-2.5 text-[14.5px] text-white/60">
              {!["code", "asked", "lead"].includes(mode) && !look?.lead && !(mode === "join" && guest) && <p><button onClick={() => go("code")} className={link}>Enter an invitation code</button></p>}
              {mode === "asked" && <p><button onClick={() => go("code")} className={link}>Back</button></p>}
              {!["signin", "asked", "lead"].includes(mode) && !known && <p>Already reading with us? <button onClick={() => go("signin")} className={link} data-testid="door-signin">Sign in</button></p>}
              {mode === "join" && !guest && lib.colleagues_only && <p>Not at {firm}? <button onClick={() => go("ask")} className={link} data-testid="door-outsider">Ask for an invitation of your own</button></p>}
              {["code", "signin"].includes(mode) && !look?.lead && <p>No code? <button onClick={() => go("ask")} className={link} data-testid="door-ask">Ask {firm} for an invitation</button></p>}
              {["join", "ask", "lead"].includes(mode) && <p className="text-[12.5px] text-white/50 leading-relaxed">{lib.brand?.name || firm} uses your details only to run your reading space and never shares them outside the firm. <a href="/privacy" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-white">Privacy note</a></p>}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

const inviteLink = (slug, code) => `${window.location.origin}/library/${slug}?invite=${code}`;
const daysLeft = (iso) => Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000));

/* A colleague's codes: give one away in a tap, and see who came in with the rest. */
export function InvitePanel({ slug, lib, firm, data, onClose }) {
  useEffect(() => { const k = (e) => e.key === "Escape" && onClose(); window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k); }, [onClose]);
  const left = data.codes.filter((c) => c.state === "open");
  const used = data.codes.filter((c) => c.state === "used");
  const text = (c) => `I have an invitation to the ${firm} ${lib.title} and I'd like you to have it.${data.colleagues_only ? ` It is for ${firm} colleagues only, so use your ${data.domain || firm} email and please don't forward it.` : ""}\nCode: ${c.code}\n${inviteLink(slug, c.code)}`;
  const send = async (c) => {
    if (navigator.share) { try { await navigator.share({ text: text(c) }); } catch { /* closed the share sheet */ } return; }
    window.open(`https://wa.me/?text=${encodeURIComponent(text(c))}`, "_blank", "noopener,noreferrer");
  };
  return (
    <div className="absolute inset-0 z-50 flex justify-end lib-spot-in" role="dialog" aria-modal="true" aria-label="Your invitations" data-testid="invite-panel">
      <button className="absolute inset-0 w-full h-full bg-[#081320]/70 backdrop-blur-[2px] cursor-default" onClick={onClose} aria-label="Close" tabIndex={-1} />
      <aside className="lib-solid relative h-full w-[min(440px,100%)] flex flex-col rounded-l-3xl overflow-y-auto lib-scroll p-6">
        <div className="flex items-start gap-4">
          <h2 className="flex-1 text-[26px] font-light leading-tight">{left.length ? `You have ${left.length} invitation${left.length === 1 ? "" : "s"} to give` : "Your invitations are all given"}</h2>
          <button onClick={onClose} className="w-10 h-10 grid place-items-center rounded-full hover:bg-white/10 shrink-0" aria-label="Close"><X className="w-4 h-4" /></button>
        </div>
        {left.length > 0 && <p className="mt-2 text-[14.5px] text-white/65 leading-relaxed">{data.colleagues_only ? `For ${firm} colleagues only. Each one opens the ${lib.title} for one colleague, with their ${data.domain || firm} email.` : `Each one opens the ${lib.title} for one person. Pass them to people who will enjoy it.`}</p>}
        {data.colleagues_only && <p className="mt-3 rounded-2xl bg-white/[0.06] p-3.5 text-[14px] text-white/80 leading-relaxed" data-testid="invite-not-clients">Please don't send these to clients. {firm} invites clients personally, and anyone outside the firm can ask for an invitation on the welcome page.</p>}
        <ul className="mt-5 space-y-3">
          {left.map((c) => (
            <li key={c.code} className="rounded-2xl lib-glass p-4" data-testid="invite-code">
              <div className="flex items-baseline justify-between gap-3"><span className="text-[19px] tracking-[0.06em]">{c.code}</span>{c.until && <span className="text-[13px] text-white/60 shrink-0">{daysLeft(c.until)} day{daysLeft(c.until) === 1 ? "" : "s"} left</span>}</div>
              <div className="mt-3 flex gap-2">
                <button onClick={() => send(c)} className="flex-1 h-11 rounded-full bg-white text-[color:var(--ink)] text-[14.5px] font-medium flex items-center justify-center gap-2"><Share2 className="w-4 h-4" />Send</button>
                <button onClick={async () => { await copyText(text(c)); toast.success("Invitation copied"); }} className="h-11 px-5 rounded-full border border-white/20 text-[14.5px] flex items-center gap-2 hover:bg-white/10"><Copy className="w-4 h-4" />Copy</button>
              </div>
            </li>
          ))}
        </ul>
        {used.length > 0 && (
          <div className="mt-7">
            <p className="text-[14px] text-[color:var(--mist)]">Joined with you</p>
            <ul className="mt-2 divide-y divide-white/[0.07]">{used.map((c) => <li key={c.code} className="py-2.5 flex items-center gap-2.5 text-[15px]"><Check className="w-4 h-4 text-[color:var(--mist)]" />{c.who}</li>)}</ul>
          </div>
        )}
      </aside>
    </div>
  );
}

export function InviteButton({ n, onClick }) {
  return (
    <button onClick={onClick} className="h-9 rounded-full flex items-center gap-1.5 text-[14px] px-2.5 sm:px-3.5 bg-[rgba(255,221,87,0.14)] text-[#ffe48a] hover:bg-[rgba(255,221,87,0.22)]" title="Your invitations" aria-label={`Your invitations: ${n} to give`} data-testid="invites-open">
      <Ticket className="w-4 h-4" /><span className="hidden sm:inline">Invite</span>{n > 0 && <span className="text-[12.5px]">{n}</span>}
    </button>
  );
}

export function Badges({ list = [] }) {
  if (!list.length) return null;
  return <div className="mt-2 flex flex-wrap gap-1.5" data-testid="reader-badges">{list.map((b) => <span key={b} className="text-[12px] px-2 h-[22px] inline-flex items-center gap-1 rounded border border-white/15 bg-white/[0.06] text-white/85"><Award className="w-3 h-3 text-[color:var(--mist)]" />{b}</span>)}</div>;
}

export function InviteRow({ n, onClick }) {
  return <button onClick={onClick} className="w-full rounded-2xl lib-glass p-4 flex items-center gap-3 text-left hover:bg-white/10" data-testid="profile-invites"><Ticket className="w-5 h-5 text-[#ffe48a]" /><span className="flex-1 text-[14.5px]">{n ? `You have ${n} invitation${n === 1 ? "" : "s"} to give` : "See who joined with you"}</span><ArrowRight className="w-4 h-4 text-white/60" /></button>;
}
