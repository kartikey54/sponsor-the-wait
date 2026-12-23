// End-to-end checks in a real browser, against a running copy of the app (local `wrangler dev` or the live site).
//
//   BASE=http://localhost:8787/ node tests/e2e/app.e2e.mjs
//   BASE=https://sponsor-the-wait.sharmakartikey54.workers.dev/ SHOTS=judge/round4 node tests/e2e/app.e2e.mjs
//
// Needs playwright-core (PW_CORE=/path/to/node_modules/playwright-core) and a Chromium (CHROME=/path/to/binary).
// Not part of CI: CI runs the unit tests in tests/*.test.js.
import { createRequire } from "node:module";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE || "playwright-core");
const BASE = (process.env.BASE || "http://localhost:8787/").replace(/\/?$/, "/");
const SHOTS = process.env.SHOTS || "";
const results = [];

async function check(name, fn) {
  const t = Date.now();
  try { await fn(); results.push({ name, ok: true }); console.log(`ok   ${name} (${Date.now() - t} ms)`); }
  catch (e) { results.push({ name, ok: false }); console.log(`FAIL ${name}\n     ${String(e && e.message).split("\n").slice(0, 4).join("\n     ")}`); }
}
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + ".png"), fullPage: false });
}
const giftButtons = (page) => page.locator("#campaign .give button");
async function allDisabled(page) {
  const n = await giftButtons(page).count();
  assert.ok(n >= 5, "gift buttons rendered: " + n);
  for (let i = 0; i < n; i++) assert.ok(await giftButtons(page).nth(i).isDisabled(), "button " + i + " should be disabled");
}
async function verifyNotice(page, re) {
  await page.waitForFunction(() => { const el = document.querySelector("#campaign .verify"); return el && !el.classList.contains("checking"); }, null, { timeout: 15000 });
  const text = await page.locator("#campaign .verify").innerText();
  assert.match(text, re);
  return text;
}
// Create a signed campaign through the real API and return its link hash.
async function signedLink(page, campaign) {
  return page.evaluate(async (c) => {
    const r = await fetch("api/campaign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(c) });
    const j = await r.json();
    return "#c=" + j.token + "&s=" + j.sig;
  }, campaign);
}
const MOCHI = { v: 1, pet: { Name: "Mochi", Type: 2, Age: 14, Breed1: 266, PhotoAmt: 1, Quantity: 1, Description: "Mochi is a shy tabby who loves sunny windows." }, goal: 300 };

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(BASE + "#feed");
  await page.waitForSelector("#cards article");

  await check("1. valid signed link opens gift buttons; a confirmed test payment moves the shared total", async () => {
    const hash = await signedLink(page, MOCHI);
    await page.goto(BASE + hash);
    await verifyNotice(page, /Server-checked: signed link/);
    assert.ok(!(await giftButtons(page).first().isDisabled()));
    await page.waitForTimeout(1100); // the bot check rejects clicks in the first second on a page
    await page.locator('#campaign .give button[data-amt="10"]').click();
    await page.waitForSelector("#checkout:not(.hidden)");
    await shot(page, "1-valid-test-checkout");
    await page.locator('#checkout button[data-sim="1"]').click();
    await page.waitForFunction(() => (document.querySelector("#raised") || { textContent: "" }).textContent.includes("10"), null, { timeout: 15000 });
    // A second visitor (fresh browser profile) sees the same total.
    const other = await (await browser.newContext()).newPage();
    await other.goto(BASE + hash);
    await other.waitForFunction(() => (document.querySelector("#raised") || { textContent: "" }).textContent.includes("10"), null, { timeout: 15000 });
    await shot(other, "1-valid-second-visitor-sees-total");
    await other.context().close();
  });

  await check("2. tampered link (goal edited, old signature) keeps gift buttons disabled", async () => {
    const hash = await signedLink(page, MOCHI);
    const tampered = await page.evaluate((h) => {
      const [tok, sig] = h.slice(3).split("&s=");
      const c = STW.decodeCampaign(tok);
      c.goal = 2400;
      return "#c=" + STW.encodeCampaign(c) + "&s=" + sig;
    }, hash);
    await page.goto(BASE + tampered);
    await verifyNotice(page, /changed after it was signed, so donations are held/);
    await allDisabled(page);
    await shot(page, "2-tampered-link-held");
  });

  await check("3. verify API returns 429: gift buttons stay disabled with a notice", async () => {
    const hash = await signedLink(page, MOCHI);
    await page.route("**/api/verify**", (r) => r.fulfill({ status: 429, contentType: "application/json", body: '{"error":"Too many requests."}' }));
    await page.goto(BASE + "#feed"); await page.goto(BASE + hash);
    await verifyNotice(page, /Could not check this link \(the server is busy\), so donations are held/);
    await allDisabled(page);
    await shot(page, "3-api-429-held");
    await page.unroute("**/api/verify**");
  });

  await check("4. verify API unreachable: gift buttons stay disabled with a notice", async () => {
    const hash = await signedLink(page, MOCHI);
    await page.route("**/api/verify**", (r) => r.abort("internetdisconnected"));
    await page.goto(BASE + "#feed"); await page.goto(BASE + hash);
    await verifyNotice(page, /could not be reached\), so donations are held/);
    await allDisabled(page);
    await shot(page, "4-api-unreachable-held");
    await page.unroute("**/api/verify**");
  });

  await check("5. held link (two pets) keeps gift buttons disabled and gives the real reason", async () => {
    const hash = await signedLink(page, Object.assign({}, MOCHI, { pet: Object.assign({}, MOCHI.pet, { Quantity: 2 }) }));
    await page.goto(BASE + "#feed"); await page.goto(BASE + hash);
    await verifyNotice(page, /more than one pet/);
    await allDisabled(page);
    const body = await page.locator("#campaign").innerText();
    assert.ok(!/above 2\.5x/.test(body), "multi-pet hold must not claim the goal is too high");
    await shot(page, "5-multi-pet-held");
  });

  await check("6. the writeup's 60-second walk-through, step by step", async () => {
    await page.goto(BASE + "#create");
    await page.waitForSelector("#goal");
    // Step 1: change a detail and the estimate updates.
    const before = await page.locator("#estimate .stat").nth(2).innerText();
    await page.fill('input[name="Age"]', "60");
    await page.waitForFunction((b) => document.querySelectorAll("#estimate .stat")[2].innerText !== b, before);
    // Step 2: Photos 6 moves the fixes and the budget.
    const b2 = await page.locator("#estimate").innerText();
    await page.fill('input[name="PhotoAmt"]', "6");
    await page.waitForFunction((b) => document.querySelector("#estimate").innerText !== b, b2);
    // Step 3: a RM 4,000 goal is held, and still held (and still RM 4,000) after maxing the daily costs.
    await page.fill("#goal", "4000");
    assert.match(await page.locator("#guard").innerText(), /held for a quick check/);
    await page.locator("details.costs summary").click();
    await page.fill("#dailyCat", "30");
    await page.fill("#dailyDog", "30");
    await page.fill("#vetOnce", "1000");
    assert.strictEqual(await page.inputValue("#goal"), "4000", "typed goal must survive cost changes");
    assert.match(await page.locator("#guard").innerText(), /held for a quick check/);
    await page.fill('input[name="Name"]', "Mochi B");
    assert.strictEqual(await page.inputValue("#goal"), "4000", "typed goal must survive pet edits");
    await shot(page, "6-walkthrough-goal-4000-still-held");
    // Step 4: a fair goal, create the link, give RM 10, confirm it.
    await page.fill("#goal", "300");
    assert.match(await page.locator("#guard").innerText(), /in line/);
    await page.click("#publish");
    await page.waitForURL(/#c=.*&s=/, { timeout: 15000 });
    await verifyNotice(page, /Server-checked/);
    await page.waitForTimeout(1100);
    await page.locator('#campaign .give button[data-amt="10"]').click();
    await page.locator('#checkout button[data-sim="1"]').click();
    await page.waitForFunction(() => (document.querySelector("#raised") || { textContent: "" }).textContent.includes("10"), null, { timeout: 15000 });
    await shot(page, "6-walkthrough-gift-confirmed");
  });

  await check("7. a failed payment adds nothing", async () => {
    const hash = await signedLink(page, MOCHI);
    await page.goto(BASE + "#feed"); await page.goto(BASE + hash);
    await verifyNotice(page, /Server-checked/);
    await page.waitForTimeout(1100);
    await page.locator('#campaign .give button[data-amt="25"]').click();
    await page.locator('#checkout button[data-sim="0"]').click();
    await page.waitForSelector("#checkout.hidden", { state: "attached" });
    assert.match(await page.locator("#raised").innerText(), /RM 0/);
  });

  await check("8. empty goal: no link is created", async () => {
    await page.goto(BASE + "#create");
    await page.waitForSelector("#goal");
    await page.fill("#goal", "");
    await page.click("#publish");
    await page.waitForTimeout(500);
    assert.ok(!/#c=/.test(page.url()));
    assert.match(await page.locator("#toast").innerText(), /at least RM 10/);
  });

  await check("9. GitHub Pages mirror redirects to the Workers site", async () => {
    const p = await ctx.newPage();
    const html = await (await fetch(BASE)).text();
    await p.route("https://kartikey54.github.io/**", (r) => r.fulfill({ status: 200, contentType: "text/html", body: html }));
    let landed = "";
    await p.route("https://sponsor-the-wait.sharmakartikey54.workers.dev/**", (r) => { landed = r.request().url(); r.fulfill({ status: 200, contentType: "text/html", body: "<p>workers</p>" }); });
    await p.goto("https://kartikey54.github.io/sponsor-the-wait/#c=abc&s=def").catch(() => {});
    await p.waitForTimeout(1000);
    assert.strictEqual(landed, "https://sponsor-the-wait.sharmakartikey54.workers.dev/#c=abc&s=def".replace(/#.*/, ""), "landed: " + landed);
    assert.match(p.url(), /workers\.dev\/#c=abc&s=def$/);
    await p.close();
  });
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
