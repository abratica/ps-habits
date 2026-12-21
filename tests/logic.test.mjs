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
test("planned habits only count planned days", () => {
  const s = st([yoga], [e("y", 8, "07:00"), e("y", 5, "07:00"), e("y", 3, "07:00")], 750);
  assert.equal(s.habits[0].streak, 3);
  assert.equal(s.habits[0].status, "-");
  assert.equal(st([yoga], [e("y", 8, "07:00"), e("y", 5, "07:00", false), e("y", 3, "07:00")], 750).habits[0].streak, 1);
});
test("perfect days need everything", () => {
  const s = st([nag, yoga], [...run(5, 1), e("y", 3, "07:00", false)], 750);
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
test("10pm reminder only when tomorrow isn't planned", () => {
  assert.equal(dueEvents(st([nag], run(1, 0), 22 * 60)).length, 1);
  assert.equal(dueEvents(st([nag], run(1, 0), 22 * 60, [{ day: addDays(D, 1) }])).length, 0);
});
test("planned habit: heads-up, go, check, silent when done", () => {
  const at = (m, done) => dueEvents(st([yoga], [e("y", 0, "07:30", done)], m)).map((x) => x.key.split(":").at(-1));
  assert.deepEqual([at(440, false), at(450, false), at(510, false), at(450, true)], [["soon"], ["go"], ["check"], []]);
});
test("local day follows the time zone", () => {
  assert.deepEqual(localNow("America/New_York", new Date("2026-12-22T04:30:00Z")), { day: "2026-12-21", min: 1410 });
});
