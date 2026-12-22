// Pure rules: days, streaks, and which pings are due. No I/O, so it can be tested in Node.
export const SLOTS = ["07:00", "09:00", "11:00", "12:30", "14:00", "15:30", "17:00", "18:00", "19:00", "20:00", "21:00", "22:00", "23:00"];
const PLAN_AT = 20 * 60, PLAN_REMIND = 22 * 60, WINDOW = 15, SAVE_EVERY = 30, NOON = 720, HEADS_UP = 30, GRACE = 60;
export const OPEN_AT = "17:00"; // habits with no time picked join the pings here

// A day runs 2 AM to 2 AM. 12:30 AM belongs to the night before, as minute 1470.
const CUTOFF = 120;
const late = (m) => (m < CUTOFF ? m + 1440 : m);
export const toMin = (t) => late(+t.slice(0, 2) * 60 + +t.slice(3));
export const pretty = (t) => {
  const h = +t.slice(0, 2);
  return `${h % 12 || 12}:${t.slice(3)} ${h < 12 ? "AM" : "PM"}`;
};
export function addDays(day, n) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function localNow(tz, at = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at).map((x) => [x.type, x.value]));
  const day = `${p.year}-${p.month}-${p.day}`, min = +p.hour * 60 + +p.minute;
  return { day: min < CUTOFF ? addDays(day, -1) : day, min: late(min) };
}
const mondayOf = (day) => addDays(day, -((new Date(day + "T12:00:00Z").getUTCDay() + 6) % 7));

// Every habit is due every day. For "plan" habits the time is optional.
// Codes: x done, m missed, s missed but saved, p yesterday and still fixable, t today and open, - not due
function walk(h, byDay, now) {
  const yesterday = addDays(now.day, -1);
  let streak = 0, best = 0, save = false;
  const log = new Map();
  for (let d = h.created_on; d <= now.day; d = addDays(d, 1)) {
    if (h.archived_on && d >= h.archived_on) break;
    const e = byDay.get(d);
    if (e && e.done_at) {
      streak++;
      best = Math.max(best, streak);
      if (streak % SAVE_EVERY === 0) save = true;
      log.set(d, "x");
    } else if (d === now.day) log.set(d, "t");
    else if (d === yesterday && now.min < NOON && d !== h.created_on) log.set(d, "p");
    else if (d === h.created_on) log.set(d, "-");
    else if (save) { save = false; log.set(d, "s"); }
    else { streak = 0; log.set(d, "m"); }
  }
  return { streak, best, save, log };
}

export function buildState({ habits, entries, plans }, now) {
  const tomorrow = addDays(now.day, 1), yesterday = addDays(now.day, -1);
  const idx = new Map(habits.map((h) => [h.id, new Map()]));
  for (const e of entries) idx.get(e.habit_id)?.set(e.day, e);
  const locked = new Set(plans.map((p) => p.day));
  const all = habits.map((h) => ({ h, by: idx.get(h.id), w: walk(h, idx.get(h.id), now) }));

  let pNow = 0, pBest = 0;
  const first = habits.reduce((a, h) => (h.created_on < a ? h.created_on : a), now.day);
  for (let d = first; d <= now.day; d = addDays(d, 1)) {
    const c = all.map((x) => x.w.log.get(d)).filter((v) => v && v !== "-");
    if (!c.length) continue;
    if (c.every((v) => v === "x")) pBest = Math.max(pBest, ++pNow);
    else if (c.some((v) => v === "m" || v === "s")) pNow = 0;
  }

  const start = addDays(mondayOf(now.day), -21);
  const live = all.filter((x) => !x.h.archived_on);
  const out = live.map(({ h, by, w }) => {
    let log = "";
    for (let i = 0; i < 28; i++) log += w.log.get(addDays(start, i)) || " ";
    return { id: h.id, name: h.name, note: h.note, kind: h.kind, start: h.start, streak: w.streak, best: w.best, save: w.save, log, status: w.log.get(now.day) || "-" };
  });
  const today = live.flatMap(({ h, by, w }) => {
    const e = by.get(now.day);
    const time = h.kind === "nag" ? h.start : (e && e.time) || null;
    return [{ id: h.id, name: h.name, note: h.note, kind: h.kind, time, done: !!(e && e.done_at), streak: w.streak }];
  }).sort((a, b) => toMin(a.time || OPEN_AT) - toMin(b.time || OPEN_AT));
  const onDay = (day) => live.filter((x) => x.h.kind === "plan").flatMap(({ h, by }) => {
    const e = by.get(day);
    return e && e.time ? [{ id: h.id, time: e.time }] : [];
  });
  const isLocked = locked.has(tomorrow);
  return {
    day: now.day, min: now.min, slots: SLOTS, habits: out, today,
    yesterday: { day: yesterday, open: live.filter((x) => x.w.log.get(yesterday) === "p").map((x) => ({ id: x.h.id, name: x.h.name })) },
    perfect: { now: pNow, best: pBest },
    plan: { day: tomorrow, locked: isLocked, items: isLocked ? onDay(tomorrow) : onDay(addDays(tomorrow, -7)) },
  };
}

// When an open item joins the shared nag pings: daily habits at their start, timed ones an hour after their time, untimed ones at OPEN_AT.
const joinsAt = (i) => (i.time ? toMin(i.time) + (i.kind === "plan" ? GRACE : 0) : toMin(OPEN_AT));
const list = (a) => (a.length < 3 ? a.join(" and ") : a.slice(0, -1).join(", ") + " and " + a.at(-1));

// Every ping whose moment is within the last WINDOW minutes. `key` makes each one send once.
export function dueEvents(s) {
  const hit = (t) => s.min >= t && s.min < t + WINDOW;
  const ev = [];
  const slot = SLOTS.findIndex((t) => hit(toMin(t)));
  if (slot >= 0) {
    const at = toMin(SLOTS[slot]);
    const open = s.today.filter((i) => !i.done && joinsAt(i) <= at);
    const plan = (at === PLAN_AT || at === PLAN_REMIND) && !s.plan.locked;
    if (open.length || plan) {
      const names = open.map((i) => i.name);
      const top = Math.max(0, ...open.map((i) => i.streak));
      const stake = top > 1 ? `${top}-day streak on the line.` : "Get it done and keep the count going.";
      const fresh = open.length === 1 && open[0].kind === "nag" && toMin(open[0].time) === at && open[0].note;
      const tone = at < 12 * 60 ? "Quick one." : at < 18 * 60 ? "Whenever you get a minute." : at < 23 * 60 ? "Still not done. Every hour until you do it." : "LAST CALL. It counts until 2 AM.";
      const title = !open.length ? (at === PLAN_AT ? "Set up tomorrow" : "Tomorrow isn't set up") : plan ? `${list(names)}, then set up tomorrow` : at >= 18 * 60 && !fresh ? `${list(names).toUpperCase()}. NOW.` : list(names);
      const actions = [];
      if (open.length === 1) actions.push({ action: "done:" + open[0].id, title: "Done" });
      if (plan) actions.push({ action: "plan", title: "Plan tomorrow" });
      ev.push({ key: "slot:" + SLOTS[slot], payload: { title, body: open.length ? `${fresh ? open[0].note + "." : tone} ${stake}` : (at === PLAN_AT ? "Pick your times for tomorrow." : "Takes thirty seconds. This is the only reminder."), tag: "nag", day: s.day, url: open.length ? "#today" : "#tomorrow", actions } });
    }
  }
  // A daily habit that starts between the shared pings gets its own first one, right on time.
  for (const i of s.today) {
    if (i.kind !== "nag" || i.done || SLOTS.includes(i.time) || !hit(toMin(i.time))) continue;
    ev.push({ key: `start:${i.id}:${i.time}`, payload: { title: i.name, body: `${i.note || "Quick one"}. ${i.streak > 1 ? `${i.streak}-day streak on the line.` : "Get it done and keep the count going."}`, tag: "nag", day: s.day, url: "#today", actions: [{ action: "done:" + i.id, title: "Done" }] } });
  }
  for (const i of s.today) {
    if (i.kind !== "plan" || i.done || !i.time) continue;
    const t = toMin(i.time), done = { action: "done:" + i.id, title: "Done" }, move = { action: "move", title: "Move it" };
    const base = { tag: "plan-" + i.id, day: s.day, url: "#today" };
    if (s.min >= t - HEADS_UP && s.min < t) ev.push({ key: `p:${i.id}:${i.time}:soon`, payload: { ...base, title: `${i.name} in ${t - s.min} minutes`, body: `You said ${pretty(i.time)}.`, actions: [move] } });
    if (hit(t)) ev.push({ key: `p:${i.id}:${i.time}:go`, payload: { ...base, title: `${i.name}. Go.`, body: i.streak > 1 ? `${i.streak} in a row so far.` : "You planned it. Now do it.", actions: [done, move] } });
  }
  return ev;
}
