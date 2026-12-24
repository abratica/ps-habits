const VERSION = "ps-habits-v5";
const AUTH = "ps-habits-auth"; // holds the private code so the Done button works with the app closed
const API = "https://juoozlvjigzcatjlyorj.supabase.co/functions/v1/habits";
const SHELL = ["./", "index.html", "style.css?v=5", "app.js?v=5", "manifest.webmanifest", "icons/icon-192.png", "icons/logo.png?v=4", "icons/badge.png",
  "fonts/archivo-black-latin-400-normal.woff2", "fonts/barlow-condensed-latin-500-normal.woff2", "fonts/barlow-condensed-latin-600-normal.woff2",
  "fonts/barlow-condensed-latin-700-normal.woff2", "fonts/manrope-latin-500-normal.woff2", "fonts/manrope-latin-600-normal.woff2",
  "fonts/manrope-latin-700-normal.woff2", "fonts/manrope-latin-800-normal.woff2"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  // This origin is shared with other apps, so only ever remove our own old caches.
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("ps-habits-v") && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).catch(() => caches.match("index.html", { cacheName: VERSION })));
    return;
  }
  e.respondWith(caches.match(e.request, { cacheName: VERSION }).then((r) => r || fetch(e.request)));
});

const show = (p) => self.registration.showNotification(p.title, {
  body: p.body, tag: p.tag, renotify: true, icon: "icons/icon-192.png", badge: "icons/badge.png",
  vibrate: [120, 60, 120], actions: p.actions || [], data: { day: p.day, url: p.url },
});
self.addEventListener("push", (e) => {
  let p;
  try { p = e.data.json(); } catch { p = { title: "PS Habit", body: "Something needs doing.", tag: "nag", url: "#today" }; }
  e.waitUntil(show(p));
});

async function openApp(hash) {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const c = all.find((x) => x.url.startsWith(self.registration.scope));
  if (c) { c.postMessage({ go: hash }); return c.focus(); }
  return self.clients.openWindow("./" + hash);
}
async function markDone(habit, day) {
  const r = await caches.match("token", { cacheName: AUTH });
  if (!r) throw new Error("no code");
  const res = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json", "x-habits-token": await r.text() }, body: JSON.stringify({ op: "done", habit, day, done: true }) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "failed");
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  all.filter((c) => c.url.startsWith(self.registration.scope)).forEach((c) => c.postMessage({ refresh: true }));
}
// The browser replaced or expired our subscription: sign up again without waiting for the app to be opened.
self.addEventListener("pushsubscriptionchange", (e) => e.waitUntil((async () => {
  const r = await caches.match("token", { cacheName: AUTH });
  if (!r) return;
  const headers = { "Content-Type": "application/json", "x-habits-token": await r.text() };
  const post = (body) => fetch(API, { method: "POST", headers, body: JSON.stringify(body) });
  const { vapid } = await (await post({ op: "state" })).json();
  const key = Uint8Array.from(atob(vapid.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const sub = e.newSubscription || await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await post({ op: "subscribe", sub: sub.toJSON() });
})()));
self.addEventListener("notificationclick", (e) => {
  const { action, notification: n } = e;
  n.close();
  if (action.startsWith("done:")) {
    e.waitUntil(markDone(action.slice(5), n.data.day).catch(() => show({ title: "That didn't save", body: "Tap to open the app and hit Done there.", tag: n.tag, day: n.data.day, url: "#today" })));
  } else e.waitUntil(openApp(action === "plan" ? "#tomorrow" : n.data?.url || "#today"));
});
