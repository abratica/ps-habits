const API = "https://juoozlvjigzcatjlyorj.supabase.co/functions/v1/habits";
const TOKEN = "ps-habits-token", CACHE = "ps-habits-state";
const $app = document.getElementById("app"), $toast = document.getElementById("toast");
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// Days run 2 AM to 2 AM, so 12:30 AM counts as late the night before.
const toMin = (t) => { const m = +t.slice(0, 2) * 60 + +t.slice(3); return m < 120 ? m + 1440 : m; };
const pretty = (t) => { const h = +t.slice(0, 2); return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? "AM" : "PM"}`; };
const dateOf = (d, o = { weekday: "long", month: "short", day: "numeric" }) => new Date(d + "T12:00:00").toLocaleDateString("en-US", o);
const LATE = 18 * 60; // blue and calm until the pings go hourly, then red
const days = (n) => `${n} day${n === 1 ? "" : "s"}`;

let token = store.get(TOKEN), S = null, vapid = store.get("ps-habits-vapid"), install = null, subscribed = null;
try { S = JSON.parse(store.get(CACHE)); } catch { S = null; }
let screen = "today", openTime = null, openStreak = null, editing = null, draft = null, popped = null, busy = false;

// ── Server ────────────────────────────────
async function call(op, body = {}) {
  let r;
  try {
    r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { "x-habits-token": token } : {}) }, body: JSON.stringify({ op, ...body }) });
  } catch { throw new Error("No connection. Nothing was saved."); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || "Something broke on the server."), { status: r.status });
  if (j.state) { S = j.state; store.set(CACHE, JSON.stringify(S)); }
  if (j.vapid) { vapid = j.vapid; store.set("ps-habits-vapid", vapid); }
  return j;
}
async function act(op, body, after) {
  if (busy) return false;
  busy = true;
  try { await call(op, body); after?.(); return true; }
  catch (e) { toast(e.message); return false; }
  finally { busy = false; render(); }
}
async function saveToken(t) {
  token = t;
  store.set(TOKEN, t);
  if ("caches" in window) await (await caches.open("ps-habits-auth")).put("token", new Response(t));
}
async function refresh() {
  if (!token || busy) return;
  const day = S?.day;
  try { await call("state"); if (S.day !== day) draft = null; if (!typing()) render(); }
  catch (e) { if (e.status === 401) { token = null; render(); } }
}
const typing = () => /^INPUT$/.test(document.activeElement?.tagName || "");
let toastTimer;
function toast(m) {
  $toast.textContent = m;
  $toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $toast.classList.remove("show"), 3200);
}

// ── Notifications ─────────────────────────
const canPush = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
async function checkSub() {
  if (!canPush) { subscribed = false; return; }
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  subscribed = !!sub && Notification.permission === "granted";
  if (sub && subscribed && token) call("subscribe", { sub: sub.toJSON() }).catch(() => {});
}
async function enablePush() {
  if (!canPush) return toast("This browser can't do notifications. Open it in Chrome.");
  if (await Notification.requestPermission() !== "granted") return toast("Notifications are blocked. Turn them on in Chrome's settings for this site.");
  try {
    const reg = await navigator.serviceWorker.ready;
    if (!vapid) await call("state");
    const key = Uint8Array.from(atob(vapid.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await call("subscribe", { sub: sub.toJSON() });
    subscribed = true;
    await call("test");
    toast("Notifications are on. A test ping is on its way.");
  } catch (e) { toast(e.message); }
  render();
}

// ── Pieces ────────────────────────────────
const check = `<svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="12.5"/><path d="M8.5 14.5l3.8 3.8 7.4-8"/></svg>`;
const CHIPS = ["07:00", "12:00", "17:30", "20:00"];
function times(id, value, canDrop) {
  return `<div class="times">${CHIPS.map((t) => `<button data-a="time" data-id="${id}" data-v="${t}" class="${t === value ? "on" : ""}" aria-pressed="${t === value}">${pretty(t)}</button>`).join("")}
  <label>Another time <input type="time" step="300" data-c="time" data-id="${id}" value="${value || ""}"></label>
  ${canDrop ? `<button class="drop" data-a="drop" data-id="${id}">Take it off the plan</button>` : ""}</div>`;
}
// Scheduled habits join the nag card an hour after their time. Nothing joins after the last ping.
const joinsAt = (i) => toMin(i.time) + (i.kind === "plan" ? 60 : 0);
const nagging = (i) => !i.done && joinsAt(i) <= S.min && joinsAt(i) <= toMin(S.slots.at(-1));
const mover = (i) => (i.kind !== "plan" ? "" : `<button class="move" data-a="toggle" data-id="${i.id}" aria-expanded="${openTime === i.id}">Move ${esc(i.name)} to later</button>${openTime === i.id ? times(i.id, i.time) : ""}`);
function nagCard(open) {
  const first = Math.min(...open.map(joinsAt));
  const slots = S.slots.filter((t) => toMin(t) >= first), sent = slots.filter((t) => toMin(t) <= S.min).length;
  const next = slots.find((t) => toMin(t) > S.min);
  const a = toMin(slots[0]), z = toMin(slots.at(-1)), x = (t) => (z === a ? 160 : 7 + (toMin(t) - a) / (z - a) * 306);
  const top = Math.max(...open.map((i) => i.streak));
  const size = (n) => (n.length > 18 ? "small" : n.length > 9 ? "mid" : "");
  return `<section class="nag ${S.min >= LATE ? "late" : ""}">
  <div class="top"><span>${top ? `${top}-day streak on the line` : "Start the streak today"}</span><span>${next ? "Next ping " + pretty(next) : "Counts until 2 AM"}</span></div>
  ${open.length === 1 ? `<div class="big ${size(open[0].name)}">${esc(open[0].name)}</div>` : open.map((i) => `<div class="one"><div><div class="big ${i.name.length > 12 ? "small" : "mid"}">${esc(i.name)}</div><small>${i.streak ? days(i.streak) + " in a row" : "No streak yet"}</small></div><button class="white" data-a="done" data-id="${i.id}" aria-label="Done: ${esc(i.name)}">Done</button></div>${mover(i)}`).join("")}
  <div><svg viewBox="0 0 320 14" role="img" aria-label="${sent} of ${slots.length} pings so far"><line x1="7" y1="7" x2="313" y2="7" stroke="#fff" stroke-opacity=".4" stroke-width="2"/>${slots.map((t, i) => `<circle cx="${x(t).toFixed(1)}" cy="7" r="${i < sent ? 6 : 5}" style="fill:${i < sent ? "#fff" : "var(--bg)"}" stroke="#fff" stroke-width="${i < sent ? 0 : 2}"/>`).join("")}</svg>
  <div class="ends"><span>${pretty(slots[0])}</span><span>${sent ? `Ping ${sent} of ${slots.length}` : "Pings start soon"}</span><span>${pretty(slots.at(-1))}</span></div></div>
  ${open.length === 1 ? `<button class="white" data-a="done" data-id="${open[0].id}">Done</button>${mover(open[0])}` : ""}</section>`;
}
function setupCard() {
  if (subscribed !== false) return "";
  const standalone = matchMedia("(display-mode: standalone)").matches;
  return `<section class="note"><strong>Turn on the yelling</strong><p>${standalone || !install ? "Without notifications, this is just a list." : "Put it on your home screen first, then turn on notifications."}</p>
  ${install && !standalone ? `<button class="plain" data-a="install">Add to home screen</button>` : ""}<button class="cta" data-a="push">Turn on notifications</button></section>`;
}

// ── Screens ───────────────────────────────
function today() {
  const nag = S.today.filter(nagging);
  const rest = S.today.filter((i) => !nag.includes(i));
  const left = S.today.filter((i) => !i.done).length;
  const p = S.perfect;
  return `<header><h1><span>PS</span> Habit</h1><div class="date">${dateOf(S.day, { weekday: "short", month: "short", day: "numeric" })}</div>
  <button class="gear" data-a="go" data-v="settings" aria-label="Settings"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/></svg></button></header>
  <main>${setupCard()}
  ${S.yesterday.open.length ? `<section class="note"><strong>Yesterday, before it counts as a miss</strong><p>Did you do it and forget to tap? This closes at noon.</p>${S.yesterday.open.map((i) => `<button class="plain" data-a="yday" data-id="${i.id}">I did it: ${esc(i.name)}</button>`).join("")}</section>` : ""}
  ${nag.length ? nagCard(nag) : ""}
  <section><h2 class="h2row"><span>Today's plan</span>${rest.length ? "<small>Streak</small>" : ""}</h2><div class="card">
  ${rest.map((i) => `<div><div class="row ${i.done ? "done on" : ""}"><button class="t" ${i.kind === "plan" && !i.done ? `data-a="toggle" data-id="${i.id}" aria-label="Move ${esc(i.name)}, now ${pretty(i.time)}"` : "disabled"}>${pretty(i.time)}</button>
  <div class="n">${esc(i.name)}<small>${i.done ? "Done" : i.kind === "nag" ? esc(i.note || "Nagging starts then") : toMin(i.time) < S.min ? "Late. Tap the time to move it" : "Tap the time to move it"}</small></div>
  <div class="s" aria-label="${days(i.streak)} in a row">${i.streak}</div>
  <button class="tick ${popped === i.id ? "pop" : ""}" data-a="done" data-id="${i.id}" aria-pressed="${i.done}" aria-label="${i.done ? "Undo" : "Done"}: ${esc(i.name)}">${check}</button></div>
  ${openTime === i.id && !i.done ? times(i.id, i.time) : ""}</div>`).join("") || `<div class="empty">${nag.length ? "Nothing else planned." : "Nothing planned today."}</div>`}
  </div><button class="link" data-a="addtoday">+ Add something to today</button></section>
  <section class="perfect push"><b>${p.now}</b><div><strong>Perfect ${p.now === 1 ? "day" : "days"} in a row</strong><span>${!S.today.length ? "Nothing due today." : left ? `Finish everything today to make it ${p.now + 1}.` : "Today's done. That one counts."} Your best is ${p.best}.</span></div></section></main>`;
}
function planner() {
  const forToday = draft?.day === S.day;
  if (!draft) draft = { day: S.plan.day, items: Object.fromEntries(S.plan.items.map((i) => [i.id, i.time])), dirty: !S.plan.locked };
  const fixed = forToday ? new Set(S.today.map((i) => i.id)) : new Set();
  const plans = S.habits.filter((h) => h.kind === "plan" && !fixed.has(h.id)), nags = S.habits.filter((h) => h.kind === "nag");
  const set = !draft.dirty, hint = !forToday && !S.plan.locked && S.plan.items.length;
  return `<header><h1>${forToday ? "Add to today" : "Tomorrow"}</h1><div class="date" style="padding-right:8px">${dateOf(draft.day)}</div></header><main>
  ${forToday || !nags.length ? "" : `<section><h2>Nagging you no matter what</h2><div class="pair">${nags.map((h) => `<div>${esc(h.name)}<small>From ${pretty(h.start)}</small></div>`).join("")}</div></section>`}
  <section><h2>What else are you doing?</h2><div class="card">${plans.map((h) => {
    const t = draft.items[h.id];
    return `<div><button class="pick ${t ? "on" : ""}" data-a="pick" data-id="${h.id}" aria-expanded="${openTime === h.id}"><span class="tick">${check}</span><span>${esc(h.name)}</span><em>${t ? pretty(t) : ""}</em></button>${t && openTime === h.id ? times(h.id, t, true) : ""}</div>`;
  }).join("") || `<div class="empty">${forToday ? "Everything's already on today." : "No habits to schedule yet."}</div>`}</div>
  <button class="link" data-a="newhabit">+ Add a habit</button></section>
  <div class="push"><button class="cta ${set ? "set" : ""}" data-a="lock">${set ? "Tomorrow is set" : forToday ? "Add to today" : "Lock it in"}</button>
  <p class="under">${forToday ? "Once it's on today, it counts." : set ? "You can change it until 2 AM." : hint ? "Filled in from last " + dateOf(draft.day, { weekday: "long" }) + ". Change anything." : "Skip it and you get one reminder at 10:00 PM."}</p></div></main>`;
}
function streaks() {
  const p = S.perfect, rows = [...S.habits].sort((a, b) => b.streak - a.streak || b.best - a.best);
  const tag = (h) => {
    if (h.status === "x") return ["Done today"];
    if (h.status === "t") return h.streak ? ["On the line today", 1] : ["Due today"];
    return h.streak ? ["Off today, streak is safe"] : ["Not on today"];
  };
  const cls = { x: "x", m: "m", s: "s", p: "t", t: "t", "-": "off", " ": "" }, mark = { m: "×", s: "S" };
  return `<header><h1 style="padding:10px 0">Streaks</h1></header><main>
  <section class="perfect xl"><b>${p.now}</b><div><strong>Perfect ${p.now === 1 ? "day" : "days"} in a row</strong><span>Everything you planned, done.<br>Your best is ${p.best}.</span></div></section>
  <section><div class="sthead"><span>Habit</span><span>Streak</span><span>Best</span></div><div class="card">${rows.map((h) => {
    const [text, hot] = tag(h), open = openStreak === h.id;
    return `<div><button class="strow" data-a="streak" data-id="${h.id}" aria-expanded="${open}"><span>${esc(h.name)}<span class="tag ${hot ? "hot" : ""} ${S.min >= LATE ? "late" : ""}">${text}${h.save ? " · 1 save banked" : ""}</span></span><b>${h.streak}</b><i>${h.best}</i></button>
    ${open ? `<div class="grid" role="img" aria-label="Last four weeks">${[...h.log].map((c) => `<i class="${cls[c]}">${mark[c] || ""}</i>`).join("")}</div><p>Four weeks, Monday to Sunday. × is a miss${h.log.includes("-") ? ", gray is a day off" : ""}${h.log.includes("s") ? ", S is a save" : ""}.</p>` : ""}</div>`;
  }).join("")}</div></section></main>`;
}
function settings() {
  const f = editing;
  const form = f && `<div class="form">${f.id ? "" : `<div class="seg"><button data-a="kind" data-v="nag" class="${f.kind === "nag" ? "on" : ""}" aria-pressed="${f.kind === "nag"}">Nag me daily</button><button data-a="kind" data-v="plan" class="${f.kind === "plan" ? "on" : ""}" aria-pressed="${f.kind === "plan"}">Schedule it</button></div>`}
  <label>Name<input type="text" data-c="name" maxlength="40" value="${esc(f.name)}" autocomplete="off"></label>
  ${f.kind === "nag" ? `<label>Start nagging at<input type="time" data-c="start" value="${f.start}"></label><label>What the first ping says (optional)<input type="text" data-c="note" maxlength="80" value="${esc(f.note)}" autocomplete="off"></label>` : ""}
  <div class="two"><button class="plain" data-a="cancel">Cancel</button><button class="white" style="height:48px;font-size:16px" data-a="save">Save</button></div>
  ${f.id ? `<button class="link" data-a="archive">${f.sure ? "Tap again to retire it and its streak" : "Retire this habit"}</button>` : ""}</div>`;
  return `<header><h1 style="padding:10px 0">Settings</h1></header><main>
  <section><h2>Habits</h2><div class="card">${S.habits.map((h) => (f?.id === h.id ? form : `<button class="hrow" data-a="edit" data-id="${h.id}"><span>${esc(h.name)}</span><small>${h.kind === "nag" ? "Nags from " + pretty(h.start) : "Scheduled"}</small></button>`)).join("")}${f && !f.id ? form : ""}</div>
  ${f ? "" : `<button class="link" data-a="newhabit">+ Add a habit</button>`}</section>
  <section class="note"><strong>Notifications</strong><p>${subscribed ? "On for this phone." : "Off for this phone."}</p><button class="plain" data-a="${subscribed ? "test" : "push"}">${subscribed ? "Send a test ping" : "Turn on notifications"}</button></section>
  <section class="note"><strong>Backup code</strong><p>This code is your login. Keep a copy somewhere private, so a new phone or a cleared browser doesn't cost you your streaks.</p><button class="plain" data-a="copy">Copy my code</button></section></main>`;
}
function welcome() {
  return `<header><h1 style="padding:10px 0"><span>PS</span> Habit</h1></header><main class="welcome"><div class="big">Do what you said you'd do.</div><p style="color:var(--soft)">Plan tomorrow tonight. Get yelled at until it's done. Build the streak.</p>
  <button class="cta" data-a="join">Get started</button>
  <form class="note" data-f="restore"><label for="code"><strong>Already have a backup code?</strong></label><input type="text" id="code" name="code" autocomplete="off" autocapitalize="off" spellcheck="false"><button class="plain">Bring back my streaks</button></form></main>`;
}
function render() {
  if (!token) { $app.innerHTML = welcome(); return; }
  if (!S) { $app.innerHTML = `<header><h1 style="padding:10px 0"><span>PS</span> Habit</h1></header><main><p>Loading your habits…</p></main>`; return; }
  const y = scrollY;
  const tab = (id, label) => `<button data-a="go" data-v="${id}" ${screen === id ? 'aria-current="page"' : ""}>${label}</button>`;
  $app.innerHTML = { today, tomorrow: planner, streaks, settings }[screen]() + `<nav aria-label="Screens">${tab("today", "Today")}${tab("tomorrow", "Tomorrow")}${tab("streaks", "Streaks")}</nav>`;
  popped = null;
  scrollTo(0, y);
}
function go(id) {
  id = id.replace("#", "");
  if (!["today", "tomorrow", "streaks", "settings"].includes(id)) id = "today";
  screen = id; openTime = null; editing = null; draft = null;
  if (location.hash !== "#" + id) history.pushState(null, "", "#" + id);
  render(); scrollTo(0, 0);
}

// ── Taps ──────────────────────────────────
async function clearPings(tag) {
  const reg = await navigator.serviceWorker?.getRegistration();
  (await reg?.getNotifications({ tag }))?.forEach((n) => n.close());
}
const on = {
  go: (d) => go(d.v),
  async join() { try { const j = await call("join", { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }); await saveToken(j.token); await checkSub(); go("today"); } catch (e) { toast(e.message); } },
  async done({ id }) {
    const i = S.today.find((x) => x.id === id), done = !i.done;
    if (busy) return;
    const before = JSON.stringify(S);
    i.done = done; i.streak += done ? 1 : -1; popped = done ? id : null;
    if (done) navigator.vibrate?.([18, 40, 30]);
    render();
    if (!await act("done", { habit: id, day: S.day, done })) { S = JSON.parse(before); render(); return; }
    if (done) { clearPings("plan-" + id); if (!S.today.some(nagging)) clearPings("nag"); }
  },
  yday: ({ id }) => act("done", { habit: id, day: S.yesterday.day, done: true }),
  toggle({ id }) { openTime = openTime === id ? null : id; render(); },
  addtoday() { screen = "tomorrow"; openTime = null; draft = { day: S.day, items: {}, dirty: true }; render(); scrollTo(0, 0); },
  pick({ id }) {
    if (!draft.items[id]) { draft.items[id] = CHIPS[0]; draft.dirty = true; openTime = id; }
    else openTime = openTime === id ? null : id;
    render();
  },
  drop({ id }) { delete draft.items[id]; draft.dirty = true; openTime = null; render(); },
  time: ({ id, v }) => setTime(id, v),
  async lock() {
    if (!draft.dirty) return;
    const d = draft, items = Object.entries(d.items).map(([id, time]) => ({ id, time })), isToday = d.day === S.day;
    if (isToday && !items.length) return toast("Pick something first.");
    if (await act("plan", { day: d.day, items })) { if (isToday) go("today"); else { draft = null; openTime = null; navigator.vibrate?.(30); clearPings("nag"); render(); } }
  },
  streak({ id }) { openStreak = openStreak === id ? null : id; render(); },
  newhabit() { go("settings"); editing = { name: "", note: "", kind: "plan", start: "07:00" }; render(); document.querySelector("[data-c=name]").focus(); },
  edit({ id }) { const h = S.habits.find((x) => x.id === id); editing = { ...h, start: h.start || "07:00" }; render(); },
  kind({ v }) { editing.kind = v; render(); },
  cancel() { editing = null; render(); },
  save() { const { id, name, note, kind, start } = editing; act("habit", { id, name, note, kind, start }, () => { editing = null; }); },
  archive() { if (!editing.sure) { editing.sure = true; render(); } else act("archive", { id: editing.id }, () => { editing = null; }); },
  push: enablePush,
  test: () => act("test", {}, () => toast("Test ping sent.")),
  async copy() { try { await navigator.clipboard.writeText(token); toast("Copied. Paste it somewhere private."); } catch { toast("Couldn't copy it on this browser."); } },
  async install() { install.prompt(); await install.userChoice; install = null; render(); },
};
function setTime(id, v) {
  if (!v) return;
  if (screen === "tomorrow") { draft.items[id] = v; draft.dirty = true; render(); }
  else act("plan", { day: S.day, items: [{ id, time: v }] }, () => { openTime = null; });
}
$app.addEventListener("click", (e) => { const b = e.target.closest("[data-a]"); if (b) on[b.dataset.a](b.dataset); });
$app.addEventListener("change", (e) => { if (e.target.dataset.c === "time") setTime(e.target.dataset.id, e.target.value); });
$app.addEventListener("input", (e) => { const c = e.target.dataset.c; if (c && c !== "time") editing[c] = e.target.value; });
$app.addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = new FormData(e.target).get("code").trim();
  if (!code) return;
  token = code;
  try { await call("state"); await saveToken(code); await checkSub(); go("today"); }
  catch (x) { token = null; toast(x.status === 401 ? "That code didn't match anything." : x.message); }
});
addEventListener("popstate", () => go(location.hash || "#today"));
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); install = e; if (S && !typing()) render(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden) refresh(); }, 60000);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js");
  navigator.serviceWorker.addEventListener("message", (e) => { if (e.data.go) { go(e.data.go); refresh(); } if (e.data.refresh) refresh(); });
}
screen = ["tomorrow", "streaks", "settings"].find((x) => "#" + x === location.hash) || "today";
render();
refresh();
checkSub().then(() => { if (S && !typing()) render(); });
