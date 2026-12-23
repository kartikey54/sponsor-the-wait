// Sponsor the Wait on Cloudflare Workers (free plan).
// Static files (the app, the model JSON) are served as Workers static assets, which are free and do not run this code.
// This Worker only answers /api/*: it re-scores the pet with the same model.js the browser uses, applies the goal guard
// on the server, and signs the campaign link with HMAC-SHA256, so a goal edited in the link no longer verifies.
import STW from "../web/model.js";
import model from "../web/data/model.json";
import { gatewayMode, callbackKey, verifyXSignature, createBill, simulatedCallback } from "./gateway.js";

const MAX_BODY = 8192;
const enc = new TextEncoder();

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

let keyPromise = null;
function hmacKey(env) {
  if (!keyPromise) {
    if (!env.SIGN_KEY && !env.DEV) throw new Error("SIGN_KEY not set"); // fail closed: never sign with a default key
    keyPromise = crypto.subtle.importKey("raw", enc.encode(env.SIGN_KEY || "dev-only-key"), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  }
  return keyPromise;
}
function b64url(buf) {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function sign(env, token) {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(token));
  return b64url(sig.slice(0, 16));
}
function sameString(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const clamp = (n, d, lo, hi) => (Number.isFinite(Number(n)) ? Math.min(Math.max(Number(n), lo), hi) : d);
function cleanCosts(cc) {
  cc = cc || {};
  return { dailyDog: clamp(cc.dailyDog, 6, 1, 30), dailyCat: clamp(cc.dailyCat, 4, 1, 30), vetOnce: clamp(cc.vetOnce, 150, 0, 1000) };
}

// Server-side check of a campaign: the same model and guard as the browser, so the two can never disagree.
function review(c) {
  const costs = cleanCosts(c.costs);
  const a = STW.analyse(model, c.pet, costs);
  const g = STW.goalCheck(model, c.goal, a.budget, a.refBudget, c.pet.Quantity);
  return { held: !g.ok, budget: a.budget, maxGoal: g.max, pLong: Math.round(a.pLong * 1000) / 1000, days: Math.round(a.days), reason: g.reason };
}

async function limited(env, req) {
  if (!env.LIMITER) return false;
  const ip = req.headers.get("cf-connecting-ip") || "unknown";
  const { success } = await env.LIMITER.limit({ key: ip });
  return !success;
}

const randomId = (p) => p + [...crypto.getRandomValues(new Uint8Array(9))].map((b) => b.toString(36).padStart(2, "0")).join("").slice(0, 14);

// Check a signed link. Returns the campaign and the review, or an error object.
async function checkLink(env, token, sig) {
  if (token.length > MAX_BODY * 2) return { error: "Link too long.", status: 413 };
  const c = STW.decodeCampaign(token);
  if (!c || !c.pet) return { error: "Link damaged.", status: 200 };
  const valid = sig.length > 0 && sameString(await sign(env, token), sig);
  return { c, valid, r: review(c) };
}

async function campaignTotal(env, id) {
  if (!env.DB) return { raised: 0, gifts: 0 };
  const row = await env.DB.prepare("SELECT COALESCE(SUM(amount_sen),0) AS sen, COUNT(*) AS n FROM payments WHERE campaign = ? AND status = 'paid'").bind(String(id)).first();
  return { raised: Math.round(row.sen) / 100, gifts: row.n };
}

// One path for every gateway callback, live or test: signature first, then amount, then a one-way pending -> paid/failed.
async function handleCallback(env, f) {
  if (!(await verifyXSignature(f, callbackKey(env)))) return { status: 401, body: { error: "Bad signature." } };
  const p = await env.DB.prepare("SELECT * FROM payments WHERE gateway_ref = ?").bind(String(f.id || "")).first();
  if (!p) return { status: 404, body: { error: "Unknown bill." } };
  if (p.mode !== gatewayMode(env)) return { status: 409, body: { error: "Mode mismatch." } };
  const paid = f.paid === "true" && f.state === "paid" && Number(f.paid_amount) === p.amount_sen;
  if (p.status === "pending") {
    await env.DB.prepare("UPDATE payments SET status = ?, paid_at = ? WHERE id = ? AND status = 'pending'")
      .bind(paid ? "paid" : "failed", paid ? new Date().toISOString() : null, p.id).run();
  }
  const fresh = await env.DB.prepare("SELECT status FROM payments WHERE id = ?").bind(p.id).first();
  return { status: 200, body: Object.assign({ payment: p.id, state: fresh.status }, await campaignTotal(env, p.campaign)) };
}

async function readJson(req) {
  const text = await req.text();
  if (text.length > MAX_BODY * 3) return null;
  try { return JSON.parse(text); } catch (e) { return null; }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);

    if (url.pathname === "/api/health") return json({ ok: true, model: model.version || "gb-120x3", features: model.features.length, gateway: gatewayMode(env) });

    if (url.pathname === "/api/campaign" && req.method === "POST") {
      if (await limited(env, req)) return json({ error: "Too many requests. Try again in a minute." }, 429);
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: "Campaign too large." }, 413);
      let c;
      try { c = JSON.parse(text); } catch (e) { return json({ error: "Not JSON." }, 400); }
      if (!c || typeof c !== "object" || Array.isArray(c) || !c.pet || typeof c.pet !== "object" || Array.isArray(c.pet)) return json({ error: "Missing pet." }, 400);
      if (c.pay && !STW.safePayLink(c.pay)) return json({ error: "Payment page must be a full https:// link." }, 400);
      const r = review(c);
      // The server picks the campaign id, so nobody can sign a second link that adds to another campaign's total.
      const camp = Object.assign({}, c, { id: randomId("c"), budget: r.budget, held: r.held, costs: cleanCosts(c.costs) });
      const token = STW.encodeCampaign(camp);
      return json(Object.assign({ token, sig: await sign(env, token) }, r));
    }

    if (url.pathname === "/api/verify" && req.method === "GET") {
      const k = await checkLink(env, url.searchParams.get("t") || "", url.searchParams.get("s") || "");
      if (k.error) return json({ valid: false, signed: false, error: k.error }, k.status);
      const total = await campaignTotal(env, k.c.id);
      return json(Object.assign({ valid: k.valid, signed: (url.searchParams.get("s") || "").length > 0, gateway: gatewayMode(env) }, k.r, total));
    }

    if (url.pathname === "/api/total" && req.method === "GET") {
      return json(Object.assign({ gateway: gatewayMode(env) }, await campaignTotal(env, url.searchParams.get("id") || "")));
    }

    // A donor starts a gift. Only signed links whose goal is within the guard can take gifts.
    if (url.pathname === "/api/gift" && req.method === "POST") {
      if (!env.DB) return json({ error: "Ledger not configured." }, 503);
      if (await limited(env, req)) return json({ error: "Too many requests. Try again in a minute." }, 429);
      const b = await readJson(req);
      if (!b) return json({ error: "Not JSON." }, 400);
      const k = await checkLink(env, String(b.t || ""), String(b.s || ""));
      if (k.error || !k.valid) return json({ error: "This link is not signed or was changed, so it cannot take gifts." }, 403);
      if (k.r.held) return json({ error: "This campaign is held for a check, so it cannot take gifts yet." }, 403);
      const amount = Number(b.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > 5000) return json({ error: "Gift must be RM 1 to RM 5,000." }, 400);
      // A campaign never takes more than its goal, and at most 8 gifts a minute (bot-like bursts are held).
      const goal = Math.round(Number(k.c.goal) || 0);
      const { raised } = await campaignTotal(env, k.c.id);
      if (raised >= goal) return json({ error: "This campaign is fully funded. Thank you." }, 409);
      if (amount > goal - raised) return json({ error: `This campaign needs only RM ${Math.ceil(goal - raised)} more.` }, 400);
      const burst = await env.DB.prepare("SELECT COUNT(*) AS n FROM payments WHERE campaign = ? AND created_at > ?").bind(String(k.c.id), new Date(Date.now() - 60000).toISOString()).first();
      if (burst.n >= 8) return json({ error: "Too many gifts to this campaign in a minute. Try again shortly." }, 429);
      const mode = gatewayMode(env);
      const id = randomId("p");
      let ref = randomId("test_"), checkout = null;
      if (mode === "live") {
        const origin = url.origin;
        const bill = await createBill(env, { amountRM: amount, description: "Care for " + String(k.c.pet.Name || "a pet"), callbackUrl: origin + "/api/webhook/billplz", redirectUrl: origin + "/" });
        ref = bill.ref; checkout = bill.url;
      }
      await env.DB.prepare("INSERT INTO payments (id, campaign, amount_sen, monthly, mode, gateway_ref, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)")
        .bind(id, String(k.c.id), amount * 100, b.monthly ? 1 : 0, mode, ref, new Date().toISOString()).run();
      return json({ payment: id, mode, checkout });
    }

    // Gateway callback (Billplz posts form fields with an X-Signature).
    if (url.pathname === "/api/webhook/billplz" && req.method === "POST") {
      if (!env.DB) return json({ error: "Ledger not configured." }, 503);
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: "Too large." }, 413);
      const f = Object.fromEntries(new URLSearchParams(text));
      const out = await handleCallback(env, f);
      return json(out.body, out.status);
    }

    // Test mode only: the test checkout's buttons. The server builds the callback a gateway would send and runs it
    // through the same signature check as a real one. Off when a live gateway is configured.
    if (url.pathname === "/api/test/pay" && req.method === "POST") {
      if (gatewayMode(env) !== "test" || !env.DB) return json({ error: "Test checkout is off." }, 404);
      if (await limited(env, req)) return json({ error: "Too many requests. Try again in a minute." }, 429);
      const b = await readJson(req);
      const p = b && (await env.DB.prepare("SELECT * FROM payments WHERE id = ? AND mode = 'test'").bind(String(b.payment || "")).first());
      if (!p) return json({ error: "Unknown payment." }, 404);
      const f = await simulatedCallback(env, { ref: p.gateway_ref, amountSen: p.amount_sen, paid: !!b.paid });
      const out = await handleCallback(env, f);
      return json(out.body, out.status);
    }

    return json({ error: "Not found." }, 404);
  },
};
