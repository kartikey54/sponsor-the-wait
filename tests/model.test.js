const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const STW = require("../web/model.js");
const model = require("../web/data/model.json");
const parity = require("./parity.json");
const feed = require("../web/data/feed.json");

test("JS trees match sklearn predict_proba on 500 rows", () => {
  let worst = 0;
  parity.X.forEach((x, i) => {
    const P = STW.predictProba(model, x);
    P.forEach((p, k) => (worst = Math.max(worst, Math.abs(p - parity.P[i][k]))));
  });
  assert.ok(worst < 1e-5, "max abs diff " + worst);
});

test("JS text score matches sklearn decision_function", () => {
  let worst = 0;
  parity.desc.forEach((d, i) => (worst = Math.max(worst, Math.abs(STW.textScore(model, d) - parity.text[i]))));
  assert.ok(worst < 1e-3, "max abs diff " + worst);
});

test("analyse works on every feed pet and on an empty listing", () => {
  for (const p of feed.concat([{}])) {
    const a = STW.analyse(model, p);
    assert.strictEqual(a.P.length, 5);
    assert.ok(Math.abs(a.P.reduce((s, v) => s + v, 0) - 1) < 1e-9);
    assert.ok(a.days >= 0.5 && a.days <= 120);
    assert.ok(a.budget >= 150);
  }
});

test("garbage input does not break the model", () => {
  const a = STW.analyse(model, { Age: "abc", PhotoAmt: -4, Fee: 1e9, Quantity: 0, Description: null, Name: undefined });
  assert.ok(Number.isFinite(a.days));
});

test("fixes only ever lower the predicted wait", () => {
  for (const p of feed) for (const f of STW.analyse(model, p).fixes) assert.ok(f.daysSaved >= 1);
});

test("goal guard flags inflated goals", () => {
  assert.strictEqual(STW.goalCheck(model, 500, 400).ok, true);
  assert.strictEqual(STW.goalCheck(model, 5000, 400).ok, false);
  assert.strictEqual(STW.goalCheck(model, 0, 400).ok, false);
});

test("campaign links round-trip and reject tampering", () => {
  const c = { name: "Mochi", goal: 420, pet: { Type: 2, Age: 4 } };
  const tok = STW.encodeCampaign(c);
  assert.deepStrictEqual(STW.decodeCampaign(tok), c);
  const bad = tok.replace(/^./, (ch) => (ch === "A" ? "B" : "A"));
  assert.strictEqual(STW.decodeCampaign(bad), null);
  assert.strictEqual(STW.decodeCampaign("nonsense"), null);
});

test("bot signals", () => {
  assert.strictEqual(STW.botSignals({ honeypot: "", msOnPage: 9000, donationsLastMinute: 0 }).bot, false);
  assert.strictEqual(STW.botSignals({ honeypot: "x", msOnPage: 9000, donationsLastMinute: 0 }).bot, true);
  assert.strictEqual(STW.botSignals({ honeypot: "", msOnPage: 500, donationsLastMinute: 0 }).bot, true);
  // a person clicking a few gifts in a row is not held
  assert.strictEqual(STW.botSignals({ honeypot: "", msOnPage: 3000, donationsLastMinute: 4 }).bot, false);
  assert.strictEqual(STW.botSignals({ honeypot: "", msOnPage: 3000, donationsLastMinute: 8 }).bot, true);
});

test("raising daily costs cannot unlock a padded goal", () => {
  const bruno = feed.find((p) => p.Name === "Bruno");
  const honest = STW.analyse(model, bruno);
  const padded = STW.analyse(model, bruno, { dailyDog: 30, dailyCat: 30, vetOnce: 1000 });
  assert.ok(padded.budget > 3 * honest.budget);
  assert.strictEqual(padded.refBudget, honest.budget);
  // 10x the honest budget is held even with maxed-out costs
  assert.strictEqual(STW.goalCheck(model, 10 * honest.budget, padded.budget, padded.refBudget).ok, false);
  // the most custom costs can lift the ceiling is 1.5x
  const max = STW.goalCheck(model, 1, padded.budget, padded.refBudget).max;
  assert.ok(max <= Math.ceil(2.5 * (1.5 * honest.budget + 0.5))); // +0.5: the guard base is rounded to whole ringgit
  // modest custom costs still work normally
  const mild = STW.analyse(model, bruno, { dailyDog: 7 });
  assert.strictEqual(STW.goalCheck(model, mild.budget, mild.budget, mild.refBudget).ok, true);
});

test("sponsor match only for long-wait pets and never beyond the pool", () => {
  assert.strictEqual(STW.sponsorMatch(0.75, 10, 1000), 10);
  assert.strictEqual(STW.sponsorMatch(0.30, 10, 1000), 0);
  assert.strictEqual(STW.sponsorMatch(0.75, 10, 4), 4);
  assert.strictEqual(STW.sponsorMatch(0.75, 10, 0), 0);
  assert.strictEqual(STW.sponsorMatch(0.75, -5, 100), 0);
});

test("care days and payment links", () => {
  assert.strictEqual(STW.careDays(12, 1), 2);
  assert.strictEqual(STW.careDays(12, 2), 3);
  assert.strictEqual(STW.safePayLink("https://toyyibpay.com/shelter"), "https://toyyibpay.com/shelter");
  assert.strictEqual(STW.safePayLink("javascript:alert(1)"), null);
  assert.strictEqual(STW.safePayLink("http://example.com"), null);
  assert.strictEqual(STW.safePayLink(""), null);
});

test("payment pages: known gateways pass, look-alikes are flagged unverified", () => {
  assert.ok(STW.knownGateway("https://toyyibpay.com/abc123"));
  assert.ok(STW.knownGateway("https://www.billplz.com/bills/x"));
  assert.ok(!STW.knownGateway("https://evil.example/pay"));
  assert.ok(!STW.knownGateway("https://toyyibpay.com.evil.example/pay"));
  assert.ok(!STW.knownGateway("http://toyyibpay.com/abc"));
});

test("goal guard: tiny goals are rejected and the suggested goal always passes the guard", () => {
  assert.ok(!STW.goalCheck(model, 1, 500, 500).ok);
  const pet = { Type: 2, Age: 14, Breed1: 266, PhotoAmt: 1, Description: "shy tabby" };
  const a = STW.analyse(model, pet, { dailyCat: 30, dailyDog: 30, vetOnce: 150 });
  const suggested = Math.min(a.budget, STW.goalCheck(model, a.budget, a.budget, a.refBudget).max);
  assert.ok(STW.goalCheck(model, suggested, a.budget, a.refBudget).ok);
});

test("look-alike gateway subdomains and multi-pet campaigns are not trusted", () => {
  assert.ok(!STW.knownGateway("https://attacker.toyyibpay.com/mine"));
  assert.ok(STW.knownGateway("https://www.toyyibpay.com/abc"));
  assert.ok(STW.goalCheck(model, 300, 500, 500, 1).ok);
  assert.ok(!STW.goalCheck(model, 300, 500, 500, 3).ok);
});

// Fail-closed gift buttons on shared links: only a signed, unheld link opens them.
test("link gate: tampered, held, busy (429), server error and unreachable links stay closed", () => {
  const tampered = STW.linkGate({ ok: true, status: 200, body: { valid: false, signed: true, held: false } });
  assert.strictEqual(tampered.open, false);
  assert.strictEqual(tampered.kind, "tampered");
  assert.match(tampered.notice, /changed after it was signed/);
  const unsigned = STW.linkGate({ ok: true, status: 200, body: { valid: false, signed: false } });
  assert.strictEqual(unsigned.open, false);
  assert.match(unsigned.notice, /not signed/);
  const held = STW.linkGate({ ok: true, status: 200, body: { valid: true, held: true, reason: "Campaigns for more than one pet are checked by a person before going live." } });
  assert.strictEqual(held.open, false);
  assert.match(held.notice, /more than one pet/);
  const busy = STW.linkGate({ ok: false, status: 429, body: { error: "Too many requests." } });
  assert.strictEqual(busy.open, false);
  assert.match(busy.notice, /Could not check this link \(the server is busy\), so donations are held/);
  const err = STW.linkGate({ ok: false, status: 500 });
  assert.strictEqual(err.open, false);
  const down = STW.linkGate({ error: "TypeError: Failed to fetch" });
  assert.strictEqual(down.open, false);
  assert.match(down.notice, /could not be reached/);
  // A 200 that is not a verify answer (for example an HTML page from a static host) is not a pass.
  assert.strictEqual(STW.linkGate({ ok: true, status: 200, body: "<html>" }).open, false);
  assert.strictEqual(STW.linkGate({ ok: true, status: 200, body: { valid: "yes" } }).open, false);
  assert.strictEqual(STW.linkGate(undefined).open, false);
});

test("link gate: a signed link within the guard opens the gift buttons", () => {
  const g = STW.linkGate({ ok: true, status: 200, body: { valid: true, held: false, maxGoal: 1234 } });
  assert.strictEqual(g.open, true);
  assert.match(g.notice, /RM 1234/);
});

test("goal guard gives the real reason: empty goal and multi-pet campaigns", () => {
  assert.match(STW.goalCheck(model, "", 500, 500, 1).reason, /at least RM 10/);
  assert.match(STW.goalCheck(model, 300, 500, 500, 2).reason, /more than one pet/);
});

test("a blank age is not scored as 0 months", () => {
  const base = { Type: 2, Breed1: 266, PhotoAmt: 1, Description: "shy tabby" };
  const blank = STW.featurize(model, base);
  const zero = STW.featurize(model, Object.assign({ Age: 0 }, base));
  const i = model.features.indexOf("Age");
  assert.notStrictEqual(blank[i], 0);
  assert.strictEqual(zero[i], 0);
});

// Gateway callbacks (worker/gateway.js): Billplz-style X-Signature over sorted key+value pairs.
test("gateway callback signature: valid passes, any edit or wrong key fails", async () => {
  const gw = await import("../worker/gateway.js");
  assert.strictEqual(gw.xSignatureSource({ paid: "true", amount: "1000", id: "b1", x_signature: "zz" }), "amount1000|idb1|paidtrue");
  const env = { TEST_XSIG_KEY: "k-test" };
  const f = await gw.simulatedCallback(env, { ref: "test_abc", amountSen: 1000, paid: true });
  assert.ok(await gw.verifyXSignature(f, "k-test"));
  assert.ok(!(await gw.verifyXSignature(Object.assign({}, f, { paid_amount: "100000" }), "k-test")));
  assert.ok(!(await gw.verifyXSignature(f, "other-key")));
  assert.ok(!(await gw.verifyXSignature(Object.assign({}, f, { x_signature: undefined }), "k-test")));
  assert.ok(!(await gw.verifyXSignature(f, "")));
  assert.strictEqual(gw.gatewayMode(env), "test");
  assert.strictEqual(gw.gatewayMode({ BILLPLZ_API_KEY: "a", BILLPLZ_COLLECTION: "b", BILLPLZ_XSIG_KEY: "c" }), "live");
  // Test callbacks are signed with the test key, so they can never pass as live ones.
  assert.strictEqual(gw.callbackKey({ BILLPLZ_API_KEY: "a", BILLPLZ_COLLECTION: "b", BILLPLZ_XSIG_KEY: "c", TEST_XSIG_KEY: "k-test" }), "c");
  assert.strictEqual(gw.callbackKey({}), "");
});
