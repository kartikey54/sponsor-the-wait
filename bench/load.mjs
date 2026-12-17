// Measured cost run: N simulated users against the live Cloudflare Workers deployment.
// Each user loads the app (every static file, no browser cache), 40% open a signed campaign link (1 verify call),
// 10% are rescuers who create a campaign (1 sign call). Run: node bench/load.mjs https://... 1000
const BASE = process.argv[2] || "https://sponsor-the-wait.sharmakartikey54.workers.dev";
const N = Number(process.argv[3] || 1000);
const ASSETS = ["/", "/style.css", "/model.js", "/app.js", "/data/model.json", "/data/feed.json", "/data/labels.json"];
const pet = { Type: 2, Name: "Mochi", Age: 14, Breed1: 266, Gender: 2, Color1: 1, MaturitySize: 2, FurLength: 1, PhotoAmt: 1, Description: "Mochi is a shy tabby who loves sunny windows." };

const stats = { users: N, assetReq: 0, apiReq: 0, wireBytes: 0, errors: 0, limited: 0, apiMs: [], pageMs: [] };
async function get(path, opts = {}) {
  const t = performance.now();
  const r = await fetch(BASE + path, Object.assign({ headers: { "accept-encoding": "br, gzip" } }, opts));
  const buf = await r.arrayBuffer();
  const len = Number(r.headers.get("content-length")) || buf.byteLength; // decoded size if CF streamed it
  return { r, buf, ms: performance.now() - t, len };
}
async function user(i, signed) {
  const t = performance.now();
  for (const a of ASSETS) {
    const { r } = await get(a);
    stats.assetReq++;
    if (!r.ok) stats.errors++;
  }
  stats.pageMs.push(performance.now() - t);
  if (i % 10 === 0) {
    const { r, buf, ms } = await get("/api/campaign", { method: "POST", body: JSON.stringify({ v: 1, pet, goal: 400, id: "load" + i }) });
    stats.apiReq++; stats.apiMs.push(ms);
    if (r.status === 429) stats.limited++; else if (!r.ok) stats.errors++;
  }
  if (i % 10 < 4) {
    const { r, ms } = await get(`/api/verify?t=${encodeURIComponent(signed.token)}&s=${encodeURIComponent(signed.sig)}`);
    stats.apiReq++; stats.apiMs.push(ms);
    if (!r.ok) stats.errors++;
  }
}
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.floor(p * (s.length - 1))]); };
const start = new Date();
const signed = await (await fetch(BASE + "/api/campaign", { method: "POST", body: JSON.stringify({ v: 1, pet, goal: 400, id: "seed" }) })).json();
// 20 users at a time; campaign creation is rate limited at 20/min per IP, so pace runs over several minutes.
const CONC = 10;
for (let i = 0; i < N; i += CONC) {
  await Promise.all(Array.from({ length: Math.min(CONC, N - i) }, (_, k) => user(i + k, signed)));
  await new Promise((r) => setTimeout(r, 3100));
}
const end = new Date();
console.log(JSON.stringify({ base: BASE, start: start.toISOString(), end: end.toISOString(), users: N, assetRequests: stats.assetReq,
  workerRequests: stats.apiReq + 1, errors: stats.errors, rateLimited: stats.limited,
  pageLoadMs: { p50: q(stats.pageMs, 0.5), p95: q(stats.pageMs, 0.95) }, apiMs: { p50: q(stats.apiMs, 0.5), p95: q(stats.apiMs, 0.95) } }, null, 1));
