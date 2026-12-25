import { api, publicApi } from "./api";

// Notifications for this browser. `path` is /team/push for a colleague or
// /public/libraries/<slug>/push for a reader; both can be on in the same browser.
const client = (path) => (path.startsWith("/public/") ? publicApi : api);
const inApp = () => /SDUCommuniqueApp/.test(navigator.userAgent);
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const installed = () => window.matchMedia("(display-mode: standalone)").matches || !!window.navigator.standalone;

/* ok | home (an iPhone or iPad, which only allows it from the Home Screen) | app (our Android
   app, which has no notifications of its own) | no | blocked (refused in the browser) */
export function pushSupport() {
  if (inApp()) return "app";
  if (isApple() && !installed()) return "home";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "no";
  return Notification.permission === "denied" ? "blocked" : "ok";
}

const current = async () => (await navigator.serviceWorker?.getRegistration("/"))?.pushManager?.getSubscription() || null;
const toBytes = (k) => Uint8Array.from(atob(k.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export async function pushStatus(path) {
  if (pushSupport() !== "ok" || Notification.permission !== "granted") return false;
  const sub = await current();
  if (!sub) return false;
  return (await client(path).post(`${path}/status`, { endpoint: sub.endpoint })).data.on;
}

export async function pushOn(path) {
  if ((await Notification.requestPermission()) !== "granted") return false; // first, while the tap still counts
  await navigator.serviceWorker.register("/sw.js");
  const reg = await navigator.serviceWorker.ready;
  const { data } = await publicApi.get("/push/key");
  const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(data.key) }));
  const { keys } = sub.toJSON();
  await client(path).post(path, { endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth });
  return true;
}

/* Also called on signing out, so a shared computer stops showing the last person's messages.
   It never holds up the sign-out itself. */
export async function pushOff(path) {
  try {
    const sub = await current();
    if (sub) await client(path).post(`${path}/off`, { endpoint: sub.endpoint }, { timeout: 4000 });
    return true;
  } catch { return false; }
}
