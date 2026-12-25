import axios from "axios";

export const API = `${process.env.REACT_APP_BACKEND_URL}/api`;
const TOKEN = "flipcraft_token";

export const getToken = () => {
  try { return localStorage.getItem(TOKEN); } catch { return null; }
};
/* On the reader's site a colleague signed in to the dashboard is recognised too. */
export const staffHeaders = () => { const t = getToken(); return t ? { Authorization: `Bearer ${t}` } : {}; };
export const setToken = (t) => {
  try { t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN); } catch { /* storage blocked */ }
};

export const api = axios.create({ baseURL: API });
api.interceptors.request.use((c) => {
  const t = getToken();
  if (t) c.headers.Authorization = `Bearer ${t}`;
  return c;
});
/* The sign-in page, coming back afterwards to the page (and the comment) that asked for it. */
export const loginFor = (to = window.location.pathname + window.location.search) => (to === "/" ? "/login" : `/login?next=${encodeURIComponent(to)}`);
export const afterLogin = () => {
  const to = new URLSearchParams(window.location.search).get("next") || "/";
  try { const u = new URL(to, window.location.origin); return u.origin === window.location.origin && to.startsWith("/") ? u.pathname + u.search : "/"; } catch { return "/"; }
};
api.interceptors.response.use(
  (r) => r,
  (e) => {
    if (e?.response?.status === 401 && !/\/auth\//.test(e.config?.url || "")) {
      setToken(null);
      if (!/^\/(login|signup)/.test(window.location.pathname)) window.location.assign(loginFor());
    }
    return Promise.reject(e);
  }
);

export const publicApi = axios.create({ baseURL: API });
// Archive readers: the token from "read older issues with your email" rides on every public call.
let readerToken = "";
export const setReaderToken = (t) => { readerToken = t || ""; };
export const getReaderToken = () => readerToken;
// In a library open by invitation, a colleague signed in to the dashboard is let in by that sign-in.
let asStaff = false;
export const readAsStaff = (on) => { asStaff = !!on; };
publicApi.interceptors.request.use((cfg) => {
  if (readerToken) cfg.headers = { ...cfg.headers, "X-Reader": readerToken };
  if (asStaff && !cfg.headers?.Authorization) cfg.headers = { ...cfg.headers, ...staffHeaders() };
  return cfg;
});

export function visitorId() {
  let v = localStorage.getItem("flipcraft_visitor");
  if (!v) {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    v = Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("flipcraft_visitor", v);
  }
  return v;
}

// Phone, tablet or laptop, from the screen's shorter side and touch: counted per issue, never stored with a name.
function deviceKind() {
  try {
    const short = Math.min(window.screen.width, window.screen.height);
    const touch = navigator.maxTouchPoints > 0 || "ontouchstart" in window;
    if (touch && short < 600) return "phone";
    if (touch && short < 1100) return "tablet";
    return "laptop";
  } catch { return ""; }
}

export function track(id, body) {
  try {
    const t = getToken();
    publicApi.post(`/flipbooks/${id}/track`, { visitor: visitorId(), reader: readerToken || "", ...(body?.open ? { device: deviceKind() } : {}), ...body }, { headers: t ? { Authorization: `Bearer ${t}` } : {} }).catch(() => {});
  } catch {
    /* storage blocked in some embeds */
  }
}

// A Spot, video or page that held a reader's attention: sent once per visit. It decides which updates earn a label.
const pulsed = new Set();
export function pulse(slug, items) {
  try {
    if (document.visibilityState !== "visible") return;
    const fresh = items.filter((x) => !pulsed.has(JSON.stringify(x))).slice(0, 2);
    if (!fresh.length) return;
    fresh.forEach((x) => pulsed.add(JSON.stringify(x)));
    publicApi.post(`/public/libraries/${slug}/pulse`, { visitor: visitorId(), items: fresh }, { headers: staffHeaders() }).catch(() => {});
  } catch { /* storage blocked in some embeds */ }
}

export const fileUrl = (p) => (!p ? "" : /^https?:\/\//.test(p) ? p : `${API}/files/${p}`);

export function errMsg(e, fallback = "Something went wrong") {
  const d = e?.response?.data?.detail;
  if (Array.isArray(d)) return d.map((x) => x.msg?.replace("Value error, ", "")).join(", ");
  return d || fallback;
}

export const uploadMedia = (file, onProgress) => {
  const fd = new FormData();
  fd.append("file", file);
  return api
    .post("/media", fd, { onUploadProgress: (e) => onProgress?.(Math.round((e.loaded / (e.total || 1)) * 100)) })
    .then((r) => r.data);
};

export function toEmbed(url = "") {
  const yt = url.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/);
  if (yt) return `https://www.youtube.com/embed/${yt[1]}?rel=0&playsinline=1`;
  const vm = url.match(/vimeo\.com\/(?:video\/|channels\/[\w-]+\/)?(\d+)/);
  if (vm) return `https://player.vimeo.com/video/${vm[1]}`;
  return null;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = document.createElement("textarea");
    t.value = text;
    document.body.appendChild(t);
    t.select();
    document.execCommand("copy");
    t.remove();
  }
}

/* What the owner sends someone who can now respond for SDU: the tool itself sends no email. */
export const teamInvite = ({ name, email, pw }) => `Hi ${name.split(" ")[0]}, you can now answer comments on our Monthly Communique.\nSign in: ${window.location.origin}/login\nEmail: ${email}\nTemporary password: ${pw}\nYou'll be asked to choose your own password.`;
