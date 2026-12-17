// Sponsor the Wait on Cloudflare Workers (free plan).
// Static files (the app, the model JSON) are served as Workers static assets, which are free and do not run this code.
// This Worker only answers /api/*: it re-scores the pet with the same model.js the browser uses, applies the goal guard
// on the server, and signs the campaign link with HMAC-SHA256, so a goal edited in the link no longer verifies.
import STW from "../web/model.js";
import model from "../web/data/model.json";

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

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);

    if (url.pathname === "/api/health") return json({ ok: true, model: model.version || "gb-120x3", features: model.features.length });

    if (url.pathname === "/api/campaign" && req.method === "POST") {
      if (await limited(env, req)) return json({ error: "Too many requests. Try again in a minute." }, 429);
      const text = await req.text();
      if (text.length > MAX_BODY) return json({ error: "Campaign too large." }, 413);
      let c;
      try { c = JSON.parse(text); } catch (e) { return json({ error: "Not JSON." }, 400); }
      if (!c || typeof c !== "object" || !c.pet || typeof c.pet !== "object") return json({ error: "Missing pet." }, 400);
      if (c.pay && !STW.safePayLink(c.pay)) return json({ error: "Payment page must be a full https:// link." }, 400);
      const r = review(c);
      const camp = Object.assign({}, c, { budget: r.budget, held: r.held, costs: cleanCosts(c.costs) });
      const token = STW.encodeCampaign(camp);
      return json(Object.assign({ token, sig: await sign(env, token) }, r));
    }

    if (url.pathname === "/api/verify" && req.method === "GET") {
      const token = url.searchParams.get("t") || "";
      const sig = url.searchParams.get("s") || "";
      if (token.length > MAX_BODY * 2) return json({ valid: false, error: "Link too long." }, 413);
      const c = STW.decodeCampaign(token);
      if (!c || !c.pet) return json({ valid: false, error: "Link damaged." });
      const valid = sig.length > 0 && sameString(await sign(env, token), sig);
      return json(Object.assign({ valid }, review(c)));
    }

    return json({ error: "Not found." }, 404);
  },
};
