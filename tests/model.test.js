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
});
