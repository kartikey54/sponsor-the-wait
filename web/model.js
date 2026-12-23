// Sponsor the Wait: browser-side model and fundraising math. No network calls, no dependencies.
(function (root) {
  "use strict";

  const TOKEN_RE = /[a-z]+/g;

  function tokens(text) {
    return new Set(String(text || "").toLowerCase().match(TOKEN_RE) || []);
  }

  function textScore(model, text) {
    const t = model.text;
    if (!t._idx) t._idx = new Map(t.vocab.map((w, i) => [w, i]));
    let s = t.intercept;
    for (const w of tokens(text)) {
      const j = t._idx.get(w);
      if (j !== undefined) s += t.coef[j];
    }
    return s;
  }

  function treeValue(tree, x) {
    let n = 0;
    while (tree.l[n] !== -1) {
      n = x[tree.f[n]] <= tree.t[n] ? tree.l[n] : tree.r[n];
    }
    return tree.v[n];
  }

  // x: array of numbers in model.features order. Returns 5 class probabilities.
  function predictProba(model, x) {
    const raw = model.init.slice();
    for (const stage of model.trees) {
      for (let k = 0; k < stage.length; k++) raw[k] += model.lr * treeValue(stage[k], x);
    }
    const m = Math.max(...raw);
    const e = raw.map((r) => Math.exp(r - m));
    const z = e.reduce((a, b) => a + b, 0);
    return e.map((v) => v / z);
  }

  function num(v, d) {
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  }

  // pet: plain object with PetFinder-style fields + Description. Missing values get safe defaults.
  // over: optional feature overrides used only by the what-if fixes (never read from a campaign link).
  function featurize(model, pet, over) {
    const breed1 = num(pet.Breed1, 307);
    const breed2 = num(pet.Breed2, 0);
    const desc = String(pet.Description || "");
    const name = String(pet.Name || "").trim();
    const f = {
      Type: num(pet.Type, 1) === 2 ? 2 : 1,
      Age: Math.min(Math.max(num(pet.Age, 3), 0), 255),
      Breed1: breed1,
      is_mixed: breed1 === 307 || (breed2 !== 0 && breed2 !== breed1) ? 1 : 0,
      Gender: num(pet.Gender, 1),
      Color1: num(pet.Color1, 1),
      Color2: num(pet.Color2, 0),
      MaturitySize: num(pet.MaturitySize, 2),
      FurLength: num(pet.FurLength, 1),
      Vaccinated: num(pet.Vaccinated, 3),
      Dewormed: num(pet.Dewormed, 3),
      Sterilized: num(pet.Sterilized, 3),
      Health: num(pet.Health, 1),
      Quantity: Math.min(Math.max(num(pet.Quantity, 1), 1), 20),
      Fee: Math.min(Math.max(num(pet.Fee, 0), 0), 3000),
      State: num(pet.State, 41326),
      VideoAmt: Math.min(Math.max(num(pet.VideoAmt, 0), 0), 10),
      PhotoAmt: Math.min(Math.max(num(pet.PhotoAmt, 0), 0), 30),
      desc_words: [...tokens(desc)].filter((w) => w.length > 1).length, // distinct real words, so filler does not count
      has_name: name.length > 0 && !/no name/i.test(name) ? 1 : 0,
      text_score: textScore(model, desc),
    };
    if (over) for (const k of Object.keys(over)) if (k in f) f[k] = Math.max(f[k], over[k]);
    return model.features.map((k) => f[k]);
  }

  function expectedDays(model, P) {
    return P.reduce((s, p, k) => s + p * model.class_days[k], 0);
  }

  function speedClass(model, days) {
    let c = 0;
    for (const cut of model.cuts) if (days > cut) c++;
    return c;
  }

  const CLASS_LABEL = ["same day", "within a week", "within a month", "1 to 3 months", "100+ days"];
  function waitLabel(days) {
    if (days < 10) return "about a week";
    if (days < 35) return "a few weeks";
    if (days < 70) return "1 to 2 months";
    return "2 months or more";
  }

  // Care budget: predicted days x daily cost x pets, plus a one-off vet check. All inputs editable in the UI.
  function careBudget(days, opts) {
    const o = Object.assign({ dailyDog: 6, dailyCat: 4, vetOnce: 150, type: 1, quantity: 1 }, opts || {});
    const q = Math.min(Math.max(o.quantity || 1, 1), 5);
    const daily = (o.type === 2 ? o.dailyCat : o.dailyDog) * q;
    return Math.round(days * daily + o.vetOnce);
  }

  // Goal guard: goals far above the model's budget are held for a human check.
  // The guard base is the budget at the rescuer's costs, but custom daily costs can lift it to at most
  // COST_LIFT x the budget at default costs. So raising the daily cost cannot unlock a padded goal.
  const DEFAULT_COSTS = { dailyDog: 6, dailyCat: 4, vetOnce: 150 };
  const COST_LIFT = 1.5;
  function guardBase(budget, refBudget) {
    const b = num(budget, 0);
    const r = num(refBudget, b);
    return Math.min(b, Math.round(COST_LIFT * r));
  }
  function goalCheck(model, goal, budget, refBudget, quantity) {
    const g = num(goal, 0);
    const base = guardBase(budget, refBudget === undefined ? budget : refBudget);
    if (!(g >= 10)) return { ok: false, max: Math.floor(model.guard * base), reason: "Enter a goal of at least RM 10." };
    // Several pets multiply the budget, so multi-pet campaigns always get a quick human check.
    if (num(quantity, 1) > 1) return { ok: false, max: Math.floor(model.guard * base), reason: "Campaigns for more than one pet are checked by a person before going live." };
    if (g > model.guard * base) {
      const capped = base < num(budget, 0) ? ` Custom daily costs count up to ${COST_LIFT}x the defaults; above that, a receipt is needed.` : "";
      return { ok: false, max: Math.floor(model.guard * base), reason: `Goal is more than ${model.guard}x the estimated care budget (RM ${base}). It will be held for a quick check before going live.${capped}` };
    }
    return { ok: true, max: Math.floor(model.guard * base), reason: "Goal is in line with the estimated care budget." };
  }

  // Days of care a gift pays for, at the pet's daily cost.
  function careDays(amount, type, opts) {
    const o = Object.assign({}, DEFAULT_COSTS, opts || {});
    const daily = num(type, 1) === 2 ? o.dailyCat : o.dailyDog;
    return Math.max(0, num(amount, 0)) / Math.max(daily, 1);
  }

  // Sponsor matching: a partner pool matches gifts 1:1 for pets with a high chance of a long wait,
  // until the pool runs out. Pure function so the rule is testable and the same everywhere.
  function sponsorMatch(pLong, amount, poolLeft, rule) {
    const r = Object.assign({ minPLong: 0.5, ratio: 1 }, rule || {});
    const a = Math.max(0, num(amount, 0));
    if (!(num(pLong, 0) >= r.minPLong) || !(poolLeft > 0)) return 0;
    return Math.min(Math.round(a * r.ratio * 100) / 100, poolLeft);
  }

  // Only https links can be used as a rescuer's payment page.
  function safePayLink(url) {
    try {
      const u = new URL(String(url || "").trim());
      return u.protocol === "https:" && u.hostname.includes(".") ? u.href : null;
    } catch (e) {
      return null;
    }
  }

  // Payment gateways used by Malaysian rescuers and shelters. Any other https page is shown with an "unverified" warning.
  const GATEWAYS = ["toyyibpay.com", "billplz.com", "billplz-sandbox.com", "senangpay.my", "ipay88.com", "paypal.com", "paypal.me",
    "stripe.com", "petfinder.my", "kitabisa.com", "gofundme.com", "simplygiving.com", "maybank2u.com.my", "duitnow.my"];
  function knownGateway(url) {
    const u = safePayLink(url);
    if (!u) return false;
    const h = new URL(u).hostname.toLowerCase();
    return GATEWAYS.some((g) => h === g || h === "www." + g); // exact hosts only: no look-alike subdomains
  }

  // Suggestions the model agrees with: only fixes a rescuer can make today, kept only if they lower the wait.
  const FIXES = [
    { key: "photos", label: "Add photos (at least 5)", over: { PhotoAmt: 5 } },
    { key: "desc", label: "Write a fuller description (80+ different words: personality, habits, who they suit)", over: { desc_words: 80 } },
    { key: "video", label: "Add a short video", over: { VideoAmt: 1 } },
  ];

  function analyse(model, pet, opts) {
    const P = predictProba(model, featurize(model, pet));
    const days = expectedDays(model, P);
    const budget = careBudget(days, Object.assign({ type: num(pet.Type, 1), quantity: num(pet.Quantity, 1) }, opts));
    const fixes = [];
    const x0 = featurize(model, pet);
    for (const fx of FIXES) {
      const x2 = featurize(model, pet, fx.over);
      if (x2.every((v, i) => v === x0[i])) continue;
      const P2 = predictProba(model, x2);
      const d2 = expectedDays(model, P2);
      const saved = days - d2;
      if (saved >= 1) {
        const b2 = careBudget(d2, Object.assign({ type: num(pet.Type, 1), quantity: num(pet.Quantity, 1) }, opts));
        fixes.push({ key: fx.key, label: fx.label, daysSaved: Math.round(saved), rmSaved: budget - b2 });
      }
    }
    fixes.sort((a, b) => b.daysSaved - a.daysSaved);
    const refBudget = careBudget(days, Object.assign({ type: num(pet.Type, 1), quantity: num(pet.Quantity, 1) }, DEFAULT_COSTS));
    return { P, pLong: P[4], days, cls: speedClass(model, days), label: waitLabel(days), budget, refBudget, fixes };
  }

  // Campaign details live in the share link (base64url JSON with a short checksum; the server signs it). The server keeps only confirmed gifts.
  function checksum(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36).slice(0, 5);
  }
  function b64e(s) {
    const b = typeof Buffer !== "undefined" ? Buffer.from(s, "utf8").toString("base64") : btoa(unescape(encodeURIComponent(s)));
    return b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function b64d(s) {
    const t = s.replace(/-/g, "+").replace(/_/g, "/");
    return typeof Buffer !== "undefined" ? Buffer.from(t, "base64").toString("utf8") : decodeURIComponent(escape(atob(t)));
  }
  function encodeCampaign(c) {
    const s = JSON.stringify(c);
    return b64e(s) + "." + checksum(s);
  }
  function decodeCampaign(token) {
    try {
      const [body, sum] = String(token).split(".");
      const s = b64d(body);
      if (checksum(s) !== sum) return null;
      const c = JSON.parse(s);
      return c && typeof c === "object" ? c : null;
    } catch (e) {
      return null;
    }
  }

  // Should a shared campaign link open with live gift buttons? Fail closed: buttons stay disabled unless the
  // server answered and said the link is signed (valid) and its goal is within the guard (not held).
  // res: { ok, status, body } from fetch, or { error } when the call never came back (offline, static mirror).
  function linkGate(res) {
    const r = res || {};
    const j = r.body && typeof r.body === "object" ? r.body : null;
    if (r.error || !r.ok || !j || typeof j.valid !== "boolean") {
      const why = r.status === 429 ? "the server is busy" : r.status ? "the server returned an error" : "the server could not be reached";
      return { open: false, kind: "unchecked", notice: `Could not check this link (${why}), so donations are held. Reload in a minute to try again.` };
    }
    if (!j.valid) return { open: false, kind: "tampered", notice: (j.signed === false ? "This link is not signed" : "This link was changed after it was signed") + ", so donations are held until the rescuer shares a fresh link." };
    if (j.held) return { open: false, kind: "held", notice: (j.reason || "This goal needs a quick check.") + " Donations open after a person checks it." };
    return { open: true, kind: "ok", notice: `Server-checked: signed link, goal within the guard limit of RM ${j.maxGoal}.` };
  }

  // Simple client-side bot signals for the simulated donate form (the payment processor does the real fraud checks).
  function botSignals(ev) {
    const reasons = [];
    if (ev.honeypot) reasons.push("hidden field filled");
    if (ev.msOnPage < 1000) reasons.push("submitted too fast");
    if (ev.donationsLastMinute >= 8) reasons.push("too many donations in a minute");
    return { bot: reasons.length > 0, reasons };
  }

  const api = { tokens, textScore, predictProba, featurize, expectedDays, speedClass, careBudget, goalCheck, guardBase, analyse,
    careDays, sponsorMatch, safePayLink, knownGateway, DEFAULT_COSTS,
    encodeCampaign, decodeCampaign, botSignals, linkGate, waitLabel, CLASS_LABEL };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.STW = api;
})(typeof window !== "undefined" ? window : globalThis);
