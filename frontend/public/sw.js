// Minimal service worker so the library can be added to a phone's home screen.
// It does not cache anything: every visit loads the latest issues from the network.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});

// Notifications a person switched on: a new comment for the team, or SDU's reply for a reader.
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* shown with the default words below */ }
  e.waitUntil(self.registration.showNotification(m.title || "SDU Monthly Communique", {
    body: m.body || "", tag: m.tag || undefined, icon: "/notify-192.png", data: { url: m.url || "/" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "/", self.location.origin);
  if (url.origin === self.location.origin) e.waitUntil(self.clients.openWindow(url.href));
});
