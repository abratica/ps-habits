import test from "node:test";
import assert from "node:assert/strict";
import { addDays, buildState, dueEvents, localNow } from "../supabase/functions/habits/logic.js";

const D = "2026-12-22";
const nag = { id: "c", name: "Creatine", note: "", kind: "nag", start: "07:00", created_on: addDays(D, -60) };
const floss = { id: "f", name: "Floss", note: "When you're done with dinner", kind: "nag", start: "20:00", created_on: D };
const yoga = { id: "y", name: "Yoga", note: "", kind: "plan", start: null, created_on: addDays(D, -60) };
const e = (habit_id, back, time = null, done = true) => ({ habit_id, day: addDays(D, -back), time, done_at: done ? "x" : null });
const run = (from, to) => Array.from({ length: from - to + 1 }, (_, i) => e("c", from - i));
const st = (habits, entries, min, plans = []) => buildState({ habits, entries, plans }, { day: D, min });

test("streak counts back from yesterday while today is open", () => {
  const s = st([nag], run(12, 1), 750);
  assert.equal(s.habits[0].streak, 12);
  assert.equal(st([nag], run(12, 0), 750).habits[0].streak, 13);
});
test("a miss resets after noon, and is fixable before", () => {
  const am = st([nag], run(12, 2), 700), pm = st([nag], run(12, 2), 720);
  assert.equal(am.habits[0].streak, 11);
  assert.deepEqual(am.yesterday.open.map((x) => x.name), ["Creatine"]);
  assert.equal(pm.habits[0].streak, 0);
  assert.equal(pm.habits[0].best, 11);
});
test("30 in a row banks exactly one save", () => {
  const one = [...run(40, 6), ...run(4, 1)];
  assert.equal(st([nag], one, 750).habits[0].streak, 39);
  const two = [...run(40, 6), ...run(4, 4), ...run(2, 1)];
  assert.equal(st([nag], two, 750).habits[0].streak, 2);
});
test("habits without a time are still due every day", () => {
  const s = st([yoga], [e("y", 3), e("y", 2), e("y", 1, "07:00")], 750);
  assert.equal(s.habits[0].streak, 3);
  assert.equal(s.today[0].time, null);
  assert.equal(st([yoga], [e("y", 3), e("y", 1)], 750).habits[0].streak, 1);
  assert.equal(dueEvents(st([yoga], [], 930)).length, 0);
  assert.equal(dueEvents(st([yoga], [], 1020))[0].payload.title, "Yoga");
});
test("perfect days need everything", () => {
  const s = st([nag, yoga], [...run(5, 1), ...[5, 4, 2, 1].map((d) => e("y", d))], 750);
  assert.equal(s.perfect.now, 2);
});
test("28 day grid starts on a Monday and ends in the future", () => {
  const l = st([nag], run(12, 1), 750).habits[0].log;
  assert.equal(l.length, 28);
  assert.equal(l[22], "t");
  assert.equal(l.slice(23), "     ");
});
test("nag slots fire once open, floss joins at 8 with the planner", () => {
  assert.equal(dueEvents(st([nag, floss], run(12, 1), 7 * 60))[0].payload.title, "Creatine");
  assert.equal(dueEvents(st([nag, floss], run(12, 1), 8 * 60)).length, 0);
  assert.equal(dueEvents(st([nag, floss], run(12, 0), 14 * 60)).length, 0);
  const eight = dueEvents(st([nag, floss], run(12, 0), 20 * 60 + 5))[0].payload;
  assert.equal(eight.title, "Floss, then set up tomorrow");
  assert.deepEqual(eight.actions.map((a) => a.title), ["Done", "Plan tomorrow"]);
  assert.equal(dueEvents(st([nag, floss], run(12, 1), 20 * 60))[0].payload.actions.length, 1);
});
test("a start between shared pings gets its own ping, then joins them", () => {
  const f = { ...floss, start: "17:15" };
  assert.deepEqual(dueEvents(st([f], [], 1035)).map((x) => x.payload.title), ["Floss"]);
  assert.equal(dueEvents(st([f], [], 1020)).length, 0);
  assert.equal(dueEvents(st([f], [], 1080))[0].payload.title, "FLOSS. NOW.");
  assert.equal(dueEvents(st([floss], [], 1200)).length, 1);
});
test("10pm reminder only when tomorrow isn't planned", () => {
  assert.equal(dueEvents(st([nag], run(1, 0), 22 * 60)).length, 1);
  assert.equal(dueEvents(st([nag], run(1, 0), 22 * 60, [{ day: addDays(D, 1) }])).length, 0);
});
test("planned habit: 30 minute heads-up, go, then joins the nag pings", () => {
  const at = (m, done = false) => dueEvents(st([yoga], [e("y", 0, "12:30", done)], m));
  assert.equal(at(720)[0].payload.title, "Yoga in 30 minutes");
  assert.deepEqual(at(750).map((x) => x.payload.title), ["Yoga. Go."]);
  assert.equal(at(810).length, 0);
  assert.equal(at(840)[0].payload.title, "Yoga");
  assert.equal(at(1080)[0].payload.title, "YOGA. NOW.");
  assert.equal(at(840, true).length + at(720, true).length + at(750, true).length, 0);
  assert.equal(dueEvents(st([nag, yoga], [...run(12, 1), e("y", 0, "12:30", false)], 840))[0].payload.title, "Creatine and Yoga");
});
test("local day follows the time zone", () => {
  assert.deepEqual(localNow("America/New_York", new Date("2026-12-22T04:30:00Z")), { day: "2026-12-21", min: 1410 });
});
test("the day ends at 2 AM", () => {
  const at = (z) => localNow("America/New_York", new Date(z));
  assert.deepEqual(at("2026-12-22T05:30:00Z"), { day: "2026-12-21", min: 1470 });
  assert.deepEqual(at("2026-12-22T06:59:00Z"), { day: "2026-12-21", min: 1559 });
  assert.deepEqual(at("2026-12-22T07:00:00Z"), { day: "2026-12-22", min: 120 });
  assert.equal(st([nag, floss], run(12, 0), 1470).today.find((x) => x.name === "Floss").done, false);
  assert.equal(st([nag], run(12, 1), 1470).habits[0].streak, 12);
  assert.equal(dueEvents(st([nag, floss], run(12, 1), 1470)).length, 0);
});
test("hourly through 11 PM, one combined ping at 10", () => {
  const ten = dueEvents(st([nag, floss], run(12, 0), 1320)), eleven = dueEvents(st([nag, floss], run(12, 0), 1380));
  assert.equal(ten.length, 1);
  assert.equal(ten[0].payload.title, "Floss, then set up tomorrow");
  assert.equal(eleven[0].payload.title, "FLOSS. NOW.");
  assert.match(eleven[0].payload.body, /LAST CALL/);
});
