// @ts-nocheck
import { db } from "./db.js";
import { addDays, buildState, dueEvents, localNow } from "./logic.js";
import { newVapid, okEndpoint, send } from "./push.js";
import { buildMessage, doneCode, sendNtfy } from "./ntfy.js";

const SUBJECT = "https://abratica.github.io/ps-habits/";
const API = Deno.env.get("SUPABASE_URL") + "/functions/v1/habits";
const MAX_PEOPLE = 25;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, x-habits-token", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });
class Bad extends Error { constructor(m, s = 400) { super(m); this.status = s; } }
const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };

const hash = async (t) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t))), (b) => b.toString(16).padStart(2, "0")).join("");
const isTime = (t) => typeof t === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

let vapidCache;
async function vapid() {
  if (vapidCache) return vapidCache;
  const read = async () => ok(await db.from("config").select("value").eq("key", "vapid").maybeSingle());
  let row = await read();
  if (!row) {
    ok(await db.from("config").upsert({ key: "vapid", value: JSON.stringify(await newVapid()) }, { onConflict: "key", ignoreDuplicates: true }));
    row = await read();
  }
  return (vapidCache = JSON.parse(row.value));
}

async function allEntries(pid) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const page = ok(await db.from("entries").select("habit_id,day,time,done_at").eq("person_id", pid).order("day").order("habit_id").range(from, from + 999));
    out.push(...page);
    if (page.length < 1000) return out;
  }
}
async function stateOf(p) {
  const now = localNow(p.tz);
  const [habits, entries, plans] = await Promise.all([
    db.from("habits").select("*").eq("person_id", p.id).order("sort").order("name").then(ok),
    allEntries(p.id),
    db.from("plans").select("day").eq("person_id", p.id).gte("day", now.day).then(ok),
  ]);
  return { ...buildState({ habits, entries, plans }, now), via: p.ntfy_topic ? "ntfy" : "push" };
}

const cronSecret = async () => ok(await db.from("config").select("value").eq("key", "cron_secret").single()).value;
async function deliver(p, payload, loud = false) {
  if (p.ntfy_topic) {
    try {
      if (await sendNtfy(await buildMessage(p.ntfy_topic, p.id, payload, { app: SUBJECT, api: API, secret: await cronSecret(), loud }))) return 1;
    } catch (e) { console.error("ntfy failed", e.message); }
  }
  return await pushTo(p, payload);
}
async function pushTo(p, payload) {
  const subs = ok(await db.from("subs").select("*").eq("person_id", p.id));
  const v = await vapid();
  const res = await Promise.all(subs.map(async (s) => {
    try {
      const status = await send(s, payload, v, SUBJECT);
      if (status === 404 || status === 410) await db.from("subs").delete().eq("endpoint", s.endpoint);
      return status;
    } catch (e) { console.error("push failed", e.message); return 0; }
  }));
  return res.filter((s) => s >= 200 && s < 300).length;
}

async function tick() {
  const people = ok(await db.from("people").select("id,tz,ntfy_topic,subs(endpoint)")).filter((p) => p.ntfy_topic || p.subs.length);
  let sent = 0;
  for (const p of people) {
    try {
      const s = await stateOf(p);
      for (const e of dueEvents(s)) {
        const claimed = ok(await db.from("sent").upsert({ person_id: p.id, day: s.day, key: e.key }, { onConflict: "person_id,day,key", ignoreDuplicates: true }).select());
        if (!claimed.length) continue;
        const n = await deliver(p, e.payload, s.min >= 18 * 60);
        sent += n;
        // Nothing got through: release the claim so the next run, 5 minutes later, tries again.
        if (!n) await db.from("sent").delete().eq("person_id", p.id).eq("day", s.day).eq("key", e.key);
      }
    } catch (e) { console.error("tick", p.id, e.message); }
  }
  return sent;
}

const ops = {
  state: async () => {},
  async done(p, b, now) {
    const y = addDays(now.day, -1);
    if (b.day !== now.day && !(b.day === y && now.min < 720)) throw new Bad("That day is closed.");
    const h = await habit(p, b.habit);
    const done_at = b.done ? new Date().toISOString() : null;
    ok(await db.from("entries").upsert({ habit_id: h.id, person_id: p.id, day: b.day, done_at }));
  },
  async plan(p, b, now) {
    const isToday = b.day === now.day;
    if (!isToday && b.day !== addDays(now.day, 1)) throw new Bad("You can plan today or tomorrow.");
    if (!Array.isArray(b.items) || b.items.length > 30) throw new Bad("Bad plan.");
    const mine = new Set(ok(await db.from("habits").select("id").eq("person_id", p.id).eq("kind", "plan").is("archived_on", null)).map((h) => h.id));
    const rows = b.items.map((i) => {
      if (!mine.has(i.id) || !(isTime(i.time) || (isToday && i.time === null))) throw new Bad("Bad plan.");
      return { habit_id: i.id, person_id: p.id, day: b.day, time: i.time };
    });
    // Leaving a habit out of tomorrow only means it has no time yet. It is still due.
    if (!isToday) {
      const keep = new Set(rows.map((r) => r.habit_id));
      const drop = [...mine].filter((id) => !keep.has(id));
      if (drop.length) ok(await db.from("entries").delete().eq("day", b.day).in("habit_id", drop));
    }
    if (rows.length) ok(await db.from("entries").upsert(rows));
    if (!isToday) ok(await db.from("plans").upsert({ person_id: p.id, day: b.day }));
  },
  async habit(p, b, now) {
    const name = String(b.name || "").trim().slice(0, 40), note = String(b.note || "").trim().slice(0, 80);
    if (!name) throw new Bad("Give it a name.");
    if (b.id) {
      const h = await habit(p, b.id);
      ok(await db.from("habits").update({ name, note, ...(h.kind === "nag" && isTime(b.start) ? { start: b.start } : {}) }).eq("id", h.id));
      return;
    }
    const kind = b.kind === "nag" ? "nag" : "plan";
    if (kind === "nag" && !isTime(b.start)) throw new Bad("Pick a start time.");
    const { count } = await db.from("habits").select("id", { count: "exact", head: true }).eq("person_id", p.id);
    if (count >= 60) throw new Bad("That's a lot of habits.");
    ok(await db.from("habits").insert({ person_id: p.id, name, note, kind, start: kind === "nag" ? b.start : null, sort: count, created_on: now.day }));
  },
  async archive(p, b, now) {
    const h = await habit(p, b.id);
    ok(await db.from("habits").update({ archived_on: now.day }).eq("id", h.id));
    ok(await db.from("entries").delete().eq("habit_id", h.id).gt("day", now.day));
  },
  async subscribe(p, b) {
    const s = b.sub || {};
    if (!okEndpoint(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) throw new Bad("This browser's notifications aren't supported.");
    ok(await db.from("subs").upsert({ endpoint: s.endpoint, person_id: p.id, p256dh: s.keys.p256dh, auth: s.keys.auth }));
  },
  async test(p) {
    const n = await deliver(p, { title: "Pings are working", body: "This is how you'll get yelled at.", tag: "test", url: "#today", actions: [] });
    if (!n) throw new Bad("The test ping didn't go through.");
  },
};
async function habit(p, id) {
  const h = /^[0-9a-f-]{36}$/.test(id || "") && ok(await db.from("habits").select("*").eq("id", id).eq("person_id", p.id).is("archived_on", null).maybeSingle());
  if (!h) throw new Bad("Can't find that habit.", 404);
  return h;
}

async function join(b) {
  const { count } = await db.from("people").select("id", { count: "exact", head: true });
  if (count >= MAX_PEOPLE) throw new Bad("PS Habits is full.", 403);
  let tz = "America/New_York";
  try { new Intl.DateTimeFormat("en", { timeZone: b.tz }); if (b.tz) tz = b.tz; } catch { /* keep default */ }
  const token = Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => x.toString(16).padStart(2, "0")).join("");
  const p = ok(await db.from("people").insert({ token_hash: await hash(token), tz }).select().single());
  const created_on = localNow(tz).day;
  const seed = [["Creatine", "", "nag", "07:00"], ["Floss", "When you're done with dinner", "nag", "20:00"], ["Yoga", "", "plan", null], ["Walk", "", "plan", null], ["Meditate", "", "plan", null], ["Journal", "", "plan", null]];
  ok(await db.from("habits").insert(seed.map(([name, note, kind, start], sort) => ({ person_id: p.id, name, note, kind, start, sort, created_on }))));
  return { token, p };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const b = await req.json().catch(() => ({}));
    if (b.op === "tick" || b.op === "ping") {
      if (req.headers.get("x-cron-secret") !== await cronSecret()) return json({ error: "no" }, 401);
      if (b.op === "ping") return json({ sent: await deliver(ok(await db.from("people").select("id,tz,ntfy_topic").eq("id", b.person).single()), b.payload) });
      return json({ sent: await tick() });
    }
    if (b.op === "quick") {
      const p = /^[0-9a-f-]{36}$/.test(b.person || "") && ok(await db.from("people").select("id,tz").eq("id", b.person).maybeSingle());
      if (!p || b.code !== await doneCode(await cronSecret(), b.person, b.habit, b.day)) return json({ error: "Bad code" }, 401);
      await ops.done(p, { habit: b.habit, day: b.day, done: true }, localNow(p.tz));
      return json({ ok: true });
    }
    const pub = async () => (await vapid()).pub;
    if (b.op === "join") {
      const { token, p } = await join(b);
      return json({ token, state: await stateOf(p), vapid: await pub() });
    }
    const token = req.headers.get("x-habits-token") || "";
    const p = token && ok(await db.from("people").select("id,tz,ntfy_topic").eq("token_hash", await hash(token)).maybeSingle());
    if (!p) return json({ error: "Unknown code" }, 401);
    if (!Object.hasOwn(ops, b.op)) throw new Bad("Unknown action");
    await ops[b.op](p, b, localNow(p.tz));
    return json({ state: await stateOf(p), vapid: await pub() });
  } catch (e) {
    if (e instanceof Bad) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: "Something broke on the server." }, 500);
  }
});
