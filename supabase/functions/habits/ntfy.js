import { db } from "./db.js";
// Delivery through the ntfy app, which keeps its own connection and does not depend on Chrome.
const enc = new TextEncoder();
// A code that can do exactly one thing: mark one habit done on one day. The login code never leaves the app.
export async function doneCode(secret, person, habit, day) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${person}|${habit}|${day}`)));
  return Array.from(sig.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function buildMessage(topic, person, e, { app, api, secret, loud }) {
  const actions = [];
  for (const a of e.actions || []) {
    if (a.action.startsWith("done:")) {
      const habit = a.action.slice(5), code = await doneCode(secret, person, habit, e.day);
      actions.push({ action: "http", label: a.title, url: api, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "quick", person, habit, day: e.day, code }), clear: true });
    } else actions.push({ action: "view", label: a.title, url: app + (a.action === "plan" ? "#tomorrow" : "#today"), clear: true });
  }
  return { topic, title: e.title, message: e.body, priority: loud ? 4 : 3, click: app + (e.url || "#today"), icon: app + "icons/icon-192.png", sequence_id: `habit-${e.tag}`.replace(/[^-_A-Za-z0-9]/g, "-").slice(0, 64), actions };
}
// Sent from the database: ntfy limits messages per IP address, and Edge Functions share theirs with strangers.
export async function sendNtfy(message) {
  const { data: id, error } = await db.rpc("ntfy_send", { message });
  if (error) { console.error("ntfy", error.message); return false; }
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const { data: status } = await db.rpc("ntfy_status", { request: id });
    if (status === null || status === undefined) continue;
    if (status < 200 || status > 299) console.error("ntfy", status);
    return status >= 200 && status < 300;
  }
  console.error("ntfy gave no answer");
  return false;
}
