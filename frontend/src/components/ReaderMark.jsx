import { useId } from "react";
import { Badges } from "./InviteDoor";
import { PRIME, SDUER, STANDARD } from "../lib/prime";

/* How a reader's own profile looks: the round mark with their initials, and the leadership
   group's card. The server names the look (reader_look in backend/server.py) and tells it only
   to the reader themselves, so nobody sees another person's. */

// The names themselves live in lib/prime.js.
export const PERSONAL_NAME = PRIME;

// A leader's card speaks for itself: it says SDUer, as for any colleague, and never names the group.
const CAPTION = { reader: STANDARD, personal: PERSONAL_NAME, colleague: SDUER, leader: SDUER };
// What stands beside the name, and Prime too for an SDUer who has it. Nothing until they sign in:
// someone known only from an emailed link may well be Prime, and shouldn't be told otherwise.
const captionOf = (p) => p?.own !== false && [CAPTION[p?.look], p?.look !== "personal" && p?.look !== "reader" && p?.edition === "personal" && PERSONAL_NAME].filter(Boolean).join(" · ");

const METAL = {
  personal: ["#f6e3ae", "#c79a3f", "#f0d48c"],
  leader: ["#ffffff", "#8fa6bd", "#e6eef6"],
};
const initialsOf = (name) => (name || "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";

export function ReaderMark({ name, look = "reader", size = 28 }) {
  const id = useId();
  const metal = METAL[look];
  const small = size < 40;
  const stroke = `url(#${id}m)`;
  const text = { reader: "#ffffff", colleague: "#204262", personal: "#f3dc9f", leader: "#ffffff" }[look];
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className="shrink-0 block" aria-hidden="true" data-testid="reader-mark" data-look={look}>
      {metal && (
        <defs>
          <linearGradient id={`${id}m`} x1="0" y1="0" x2="1" y2="1">{metal.map((c, i) => <stop key={c} offset={i / 2} stopColor={c} />)}</linearGradient>
          <linearGradient id={`${id}f`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2b5580" /><stop offset="1" stopColor="#0f2236" /></linearGradient>
        </defs>
      )}
      {look === "reader" && <circle cx="24" cy="24" r="24" fill="rgba(157,184,212,0.24)" />}
      {look === "colleague" && <><circle cx="24" cy="24" r="23" fill="none" stroke="#9db8d4" strokeWidth={small ? 2 : 1.4} /><circle cx="24" cy="24" r={small ? 20 : 20.4} fill="#f4f6f8" /></>}
      {look === "personal" && <><circle cx="24" cy="24" r="22.6" fill="#14283f" stroke={stroke} strokeWidth={small ? 2.8 : 2} />{!small && <circle cx="24" cy="24" r="19.8" fill="none" stroke={stroke} strokeWidth="0.5" opacity="0.7" />}</>}
      {/* the leader's rim is the firm's barcode, bent into a circle */}
      {look === "leader" && <><circle cx="24" cy="24" r="21.6" fill="none" stroke={stroke} strokeWidth="4.4" pathLength="120" strokeDasharray={small ? "3.4 1.6 1.8 1.7 3.4 1.6 1 1.5" : "1.4 0.9 0.6 0.9 2 0.9 0.6 0.8 1 0.9"} /><circle cx="24" cy="24" r="17.8" fill={`url(#${id}f)`} stroke={stroke} strokeWidth="0.8" /></>}
      <text x="24" y="24" dy="0.355em" textAnchor="middle" fill={text} fontSize={look === "leader" ? 15 : 17} fontWeight={look === "reader" ? 400 : 500} letterSpacing="0.2">{initialsOf(name)}</text>
    </svg>
  );
}

/* Name, group and badges at the top of the profile. */
export function ReaderHead({ profile }) {
  const caption = captionOf(profile);
  return (
    <>
      <ReaderMark name={profile?.name} look={profile?.look} size={52} />
      <div className="min-w-0 flex-1">
        <p className="lib-cond text-[13px] text-[color:var(--mist)]">Your profile</p>
        <h2 className="text-[22px] font-light leading-tight truncate">{profile?.name || "Reader"}</h2>
        {caption && <p className={`text-[13.5px] mt-0.5 ${profile.look === "personal" ? "text-[#f0d48c]" : "text-white/80"}`} data-testid="reader-look">{caption}</p>}
        {profile?.email && <p className="text-[13px] text-white/50 truncate">{profile.email}</p>}
        <Badges list={profile?.badges} />
      </div>
    </>
  );
}

const monthYear = (iso) => { const d = new Date(iso || ""); return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { month: "long", year: "numeric" }); };

/* The leadership group's card, in place of the plain heading. */
export function LeaderCard({ profile, title, logo }) {
  const since = monthYear(profile.since);
  return (
    <div className="lib-leadercard relative overflow-hidden rounded-2xl p-5" data-testid="leader-card">
      <div className="flex items-start justify-between gap-4">
        <ReaderMark name={profile.name} look="leader" size={64} />
        <span className="pt-1 opacity-90">{logo}</span>
      </div>
      <h2 className="mt-4 text-[24px] font-light leading-tight break-words">{profile.name}</h2>
      {profile.designation && <p className="text-[14px] text-white/75 mt-0.5 break-words">{profile.designation}</p>}
      <p className="text-[14px] text-white mt-3" data-testid="reader-look">{captionOf(profile)}</p>
      {since && <p className="text-[13px] text-white/60">With the {title} since {since}</p>}
      <Badges list={profile.badges} />
      <div className="lib-leaderbars" aria-hidden="true" />
    </div>
  );
}
