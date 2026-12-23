/* global STW */
(async function () {
  "use strict";
  const $ = (s, el) => (el || document).querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rm = (n) => "RM " + Math.round(n).toLocaleString("en-MY");

  const [model, feed, labels] = await Promise.all(
    ["data/model.json", "data/feed.json", "data/labels.json"].map((u) => fetch(u).then((r) => r.json()))
  );

  // ---------- cost settings ----------
  function costOpts() {
    const v = (id, d, lo, hi) => { const raw = $("#" + id).value; const n = Number(raw); return raw === "" || !Number.isFinite(n) ? d : Math.min(Math.max(n, lo), hi); };
    return { dailyDog: v("dailyDog", 6, 1, 30), dailyCat: v("dailyCat", 4, 1, 30), vetOnce: v("vetOnce", 150, 0, 1000) };
  }

  // ---------- simulated ledger (localStorage) ----------
  const LKEY = "stw-ledger-v1";
  const ledger = () => { try { return JSON.parse(localStorage.getItem(LKEY)) || {}; } catch (e) { return {}; } };
  const gifts = (id) => ledger()[id] || [];
  const raised = (id) => gifts(id).reduce((s, d) => s + d.amount + (d.match || 0), 0);
  function record(id, amount, match, monthly) {
    const l = ledger();
    (l[id] = l[id] || []).push({ amount, match: match || 0, monthly: !!monthly, t: Date.now() });
    localStorage.setItem(LKEY, JSON.stringify(l));
  }
  const recentCount = () => Object.values(ledger()).flat().filter((d) => Date.now() - d.t < 60000).length;

  // ---------- sponsor match pool (demo partner, illustrative) ----------
  const POOL = 2000;
  const seededMatch = feed.reduce((s, p) => s + (p.seedMatched || 0), 0);
  const poolLeft = () => Math.max(0, POOL - seededMatch - Object.values(ledger()).flat().reduce((s, d) => s + (d.match || 0), 0));

  // ---------- illustrated pet (no real photos in the demo) ----------
  const FUR = { 1: "#2b2622", 2: "#8a5a3b", 3: "#d39b45", 4: "#e7c45a", 5: "#efdcb8", 6: "#9a9a9a", 7: "#f4f1ea" };
  function petArt(p) {
    const c = FUR[p.Color1] || "#c9a27a";
    const c2 = FUR[p.Color2] || c;
    const eye = p.Color1 === 1 ? "#f2d45c" : "#2b2622";
    const ears = p.Type === 2
      ? `<path d="M58 70 L70 30 L92 62 Z M142 70 L130 30 L108 62 Z" fill="${c}"/>`
      : `<ellipse cx="62" cy="78" rx="16" ry="30" fill="${c2}" transform="rotate(18 62 78)"/><ellipse cx="138" cy="78" rx="16" ry="30" fill="${c2}" transform="rotate(-18 138 78)"/>`;
    const muzzle = p.Type === 2
      ? `<path d="M94 104 L106 104 L100 111 Z" fill="#c9776b"/><path d="M70 110 H50 M70 115 H52 M130 110 H150 M130 115 H148" stroke="#6b645c" stroke-width="2"/>`
      : `<ellipse cx="100" cy="112" rx="24" ry="17" fill="${c2 === c ? "#f4ead9" : c2}" opacity=".9"/><ellipse cx="100" cy="104" rx="9" ry="6" fill="#2b2622"/>`;
    return `<svg viewBox="0 0 200 150" role="img" aria-label="Illustration of ${esc(p.Name)}"><circle cx="100" cy="88" r="46" fill="${c}"/>${ears}<circle cx="100" cy="88" r="46" fill="${c}"/>
      <circle cx="84" cy="82" r="5" fill="${eye}"/><circle cx="116" cy="82" r="5" fill="${eye}"/>${muzzle}${p.Color2 && p.Color2 !== p.Color1 ? `<ellipse cx="118" cy="64" rx="14" ry="10" fill="${c2}" opacity=".85"/>` : ""}</svg>`;
  }

  // ---------- views ----------
  function show(view) {
    document.querySelectorAll(".view").forEach((v) => v.classList.toggle("hidden", v.id !== view));
    document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("on", a.dataset.view === view));
    window.scrollTo(0, 0);
  }
  document.querySelectorAll("[data-view]").forEach((a) =>
    a.addEventListener("click", (e) => { e.preventDefault(); history.pushState(null, "", "#" + a.dataset.view); route(); })
  );
  window.addEventListener("popstate", route);
  window.addEventListener("hashchange", route);

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg; t.classList.remove("hidden");
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add("hidden"), 3500);
  }

  // ---------- donor feed ----------
  const scored = feed.map((p) => ({ p, a: STW.analyse(model, p) }));
  const byId = {};
  scored.forEach((x) => (byId[x.p.PetID] = x));
  const totalRaised = (x) => (x.p.seedRaised || 0) + raised(x.p.PetID);
  const monthlyCount = (x) => (x.p.seedMonthly || 0) + gifts(x.p.PetID).filter((d) => d.monthly).length;

  function renderImpact() {
    const all = scored.reduce((s, x) => s + totalRaised(x), 0);
    const days = scored.reduce((s, x) => s + STW.careDays(totalRaised(x), x.p.Type), 0);
    const mine = Object.entries(ledger());
    const myDays = mine.reduce((s, [id, ds]) => s + ds.reduce((t, d) => t + STW.careDays(d.amount + (d.match || 0), (byId[id] || { p: { Type: 1 } }).p.Type), 0), 0);
    $("#impact").innerHTML = `<div><b>${rm(all)}</b><span>raised across these pets (demo data)</span></div>
      <div><b>${Math.round(days).toLocaleString("en-MY")}</b><span>days of care funded</span></div>
      <div><b>${rm(poolLeft())}</b><span>left in the sponsor match pool (demo)</span></div>
      <div class="you"><b>${Math.round(myDays)}</b><span>${myDays ? `days of care you funded for ${mine.length} pet${mine.length === 1 ? "" : "s"}` : "days of care you funded so far"}</span></div>`;
  }

  function renderFeed() {
    const sp = Number(document.querySelector("input[name=sp]:checked").value);
    const sort = $("#sort").value;
    let list = scored.filter((x) => !sp || x.p.Type === sp);
    list.sort(sort === "budget" ? (a, b) => b.a.budget - a.a.budget : sort === "name" ? (a, b) => a.p.Name.localeCompare(b.p.Name) : (a, b) => b.a.pLong - a.a.pLong);
    const left = poolLeft();
    $("#cards").innerHTML = list.map((x) => {
      const { p, a } = x;
      const got = totalRaised(x);
      const pct = Math.min(100, Math.round((100 * got) / a.budget));
      const matched = STW.sponsorMatch(a.pLong, 1, left) > 0;
      const monthly = monthlyCount(x);
      return `<article class="card">
        <div class="ph t${p.Type}">${petArt(p)}${matched ? `<em class="match">Gifts matched 1:1</em>` : ""}<span>${p.PhotoAmt} photo${p.PhotoAmt === 1 ? "" : "s"} in listing</span></div>
        <div class="body">
          <h3>${esc(p.Name)} <small>${p.Type === 1 ? "dog" : "cat"}, ${p.Age} mo</small></h3>
          <p class="wait"><b>${Math.round(a.pLong * 100)}%</b> chance of waiting 100+ days. Likely wait: ${esc(a.label)}.</p>
          <div class="bar"><span style="width:${pct}%"></span></div>
          <p class="goal">${rm(got)} of ${rm(a.budget)} care budget</p>
          <p class="sub">${Math.round(STW.careDays(got, p.Type))} of ${Math.round(a.days)} days funded${monthly ? ` &middot; ${monthly} monthly sponsor${monthly === 1 ? "" : "s"}` : ""}</p>
          <p class="desc">${esc(String(p.Description).length > 140 ? String(p.Description).slice(0, 140) + "..." : p.Description)}</p>
          <div class="give">${[5, 10, 25].map((n) => `<button data-pet="${esc(p.PetID)}" data-amt="${n}">${rm(n)}</button>`).join("")}<button class="month" data-pet="${esc(p.PetID)}" data-amt="30" data-monthly="1">RM 30/mo</button></div>
        </div></article>`;
    }).join("");
    renderImpact();
  }
  document.querySelectorAll("input[name=sp]").forEach((r) => r.addEventListener("change", renderFeed));
  $("#sort").addEventListener("change", renderFeed);
  const pageStart = Date.now();
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-amt]");
    if (!b) return;
    const sig = STW.botSignals({ honeypot: ($("#hp") || {}).value || "", msOnPage: Date.now() - pageStart, donationsLastMinute: recentCount() });
    if (sig.bot) { toast("Held for review: " + sig.reasons.join(", ") + ". Please try again shortly."); return; }
    const id = b.dataset.pet, amt = Number(b.dataset.amt), monthly = !!b.dataset.monthly;
    const x = byId[id];
    const camp = currentCampaign && currentCampaign.c.id === id ? currentCampaign : null;
    if (camp) { campaignGift(camp, amt, monthly); return; }
    const pLong = x ? x.a.pLong : camp ? camp.a.pLong : 0;
    const type = x ? x.p.Type : camp ? Number(camp.c.pet.Type) : 1;
    const name = x ? x.p.Name : camp ? camp.c.pet.Name || "this pet" : "this pet";
    const match = camp && camp.pay && !STW.knownGateway(camp.pay) ? 0 : STW.sponsorMatch(pLong, amt, poolLeft());
    record(id, amt, match, monthly);
    const days = STW.careDays(amt + match, type, camp ? camp.costs : undefined);
    const d = days >= 1.5 ? `${Math.round(days)} days` : "about a day";
    toast(`Thank you. ${rm(amt)}${monthly ? " a month" : ""}${match ? ` + ${rm(match)} sponsor match` : ""} = ${d} of care for ${name}. ${camp && camp.pay ? "Opening the rescuer's payment page." : "Demo: no payment taken."}`);
    if (camp && camp.pay) window.open(camp.pay, "_blank", "noopener");
    if (!$("#feed").classList.contains("hidden")) renderFeed(); else route();
  });

  // ---------- campaign builder ----------
  const form = $("#pet");
  function fillSelect(name, items, selected) {
    const s = form.elements[name];
    s.innerHTML = items.map(([id, n]) => `<option value="${id}"${id === selected ? " selected" : ""}>${esc(n)}</option>`).join("");
  }
  function breedsFor(type) {
    const list = labels.breeds[String(type)].filter(([id]) => id !== 307);
    return [[307, "Mixed / not sure"]].concat(list);
  }
  fillSelect("Breed1", breedsFor(2), 266);
  fillSelect("Color1", labels.colors, 1);
  fillSelect("State", labels.states, 41326);
  form.elements.Type.addEventListener("change", () => fillSelect("Breed1", breedsFor(Number(form.elements.Type.value)), 307));

  function readPet() {
    const p = {};
    for (const el of form.elements) {
      if (!el.name) continue;
      if (el.tagName === "TEXTAREA" || el.name === "Name") { p[el.name] = el.value; continue; }
      let v = Number(el.value);
      // A blank number field is "not known": leave it out so the model uses its default (never 0 months old).
      if (el.type === "number" && el.value.trim() === "") continue;
      // Keep numbers inside the field's range and show the corrected value, so -3 photos never scores.
      if (el.type === "number") {
        const lo = Number(el.min), hi = Number(el.max);
        const fixed = Math.round(Math.min(Math.max(Number.isFinite(v) ? v : lo, lo), hi));
        if (el.value !== "" && fixed !== v) el.value = fixed;
        v = fixed;
      }
      p[el.name] = v;
    }
    return p;
  }
  function estimateHTML(p, a, editable) {
    const fixes = a.fixes.length
      ? `<ul class="fixes">${a.fixes.map((f) => `<li><b>${esc(f.label)}</b><br>listings like this tend to wait about ${f.daysSaved} fewer day${f.daysSaved === 1 ? "" : "s"}, saving about ${rm(f.rmSaved)} of care.</li>`).join("")}</ul>`
      : `<p class="ok">This listing already has what the model looks for. Nice work.</p>`;
    return `<h2>${esc(p.Name || "This pet")}</h2>
      <div class="stat"><span>${Math.round(a.pLong * 100)}%</span> chance of a 100+ day wait</div>
      <div class="stat"><span>${Math.round(a.days)} days</span> expected time in care (${esc(a.label)})</div>
      <div class="stat"><span>${rm(a.budget)}</span> estimated care budget</div>
      <h3>Listing fixes</h3>${fixes}
      ${editable ? `<h3>Campaign goal</h3>
      <label class="goalin">Goal (RM) <input id="goal" type="number" min="10" value="${typedGoal !== null ? esc(typedGoal) : Math.min(a.budget, STW.goalCheck(model, a.budget, a.budget, a.refBudget, p.Quantity).max || a.budget)}"></label>
      <p class="fine">${typedGoal !== null ? `Your goal is kept while you edit the pet. <a href="#" id="suggest">Use the suggested goal</a>.` : "Suggested from the estimate. Type your own if you like."}</p>
      <p id="guard" class="guard"></p>
      <button id="publish" class="primary">Create share link</button>
      <p class="fine">Model estimates are rough (typical error about a month). Use them as a starting point.</p>` : ""}`;
  }
  function renderEstimate() {
    const p = readPet();
    const a = STW.analyse(model, p, costOpts());
    $("#estimate").innerHTML = estimateHTML(p, a, true);
    const check = () => {
      const g = STW.goalCheck(model, $("#goal").value, a.budget, a.refBudget, p.Quantity);
      $("#guard").textContent = g.reason;
      $("#guard").className = "guard " + (g.ok ? "good" : "warn");
      return g;
    };
    $("#goal").addEventListener("input", () => { typedGoal = $("#goal").value; check(); });
    const sug = $("#suggest");
    if (sug) sug.addEventListener("click", (e) => { e.preventDefault(); typedGoal = null; renderEstimate(); });
    check();
    $("#publish").addEventListener("click", () => {
      const g = check();
      if (!(Number($("#goal").value) >= 10)) { toast("Enter a goal of at least RM 10."); return; }
      const pay = STW.safePayLink($("#payLink").value);
      if ($("#payLink").value.trim() && !pay) { toast("Payment page must be a full https:// link."); return; }
      const c = { v: 1, pet: p, goal: Math.round(Number($("#goal").value)), budget: a.budget, held: !g.ok, costs: costOpts(), pay: pay || undefined, id: "c" + Date.now().toString(36) };
      // On Cloudflare Workers the server re-checks the goal with the same model and signs the link.
      // On a plain static host (GitHub Pages) there is no /api, so the link keeps only its checksum.
      fetch("api/campaign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(c) })
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((j) => { location.hash = "c=" + j.token + "&s=" + j.sig; })
        .catch((status) => {
          // No signature means the link opens with donations held. Say so, so the rescuer can retry.
          location.hash = "c=" + STW.encodeCampaign(c);
          toast((status === 429 ? "The server is busy" : "The server could not sign this link") + ": it opens with donations held. Try Create share link again in a minute.");
        });
    });
  }
  // A goal the rescuer typed stays put while other fields change (pet details, costs, payment link).
  let typedGoal = null;
  form.addEventListener("input", (e) => { if (e.target.id !== "payLink") renderEstimate(); });

  // ---------- campaign page ----------
  let currentCampaign = null;
  function renderCampaign(token) {
    currentCampaign = null;
    const c = STW.decodeCampaign(token);
    const el = $("#campaign");
    if (!c || !c.pet) { el.innerHTML = `<h1>Campaign link not valid</h1><p>This link is damaged or was edited. Ask the rescuer for a fresh link.</p>`; return; }
    const cc = c.costs || {};
    const clamp = (n, d, lo, hi) => (Number.isFinite(Number(n)) ? Math.min(Math.max(Number(n), lo), hi) : d);
    const costs = { dailyDog: clamp(cc.dailyDog, 6, 1, 30), dailyCat: clamp(cc.dailyCat, 4, 1, 30), vetOnce: clamp(cc.vetOnce, 150, 0, 1000) };
    const a = STW.analyse(model, c.pet, costs);
    const g = STW.goalCheck(model, c.goal, a.budget, a.refBudget, c.pet.Quantity);
    c.held = !g.ok;
    const pay = STW.safePayLink(c.pay);
    currentCampaign = { c, a, costs, pay, open: false };
    const got = 0; // confirmed total comes from the server ledger once the link is checked
    const matched = STW.sponsorMatch(a.pLong, 1, poolLeft()) > 0 && (!pay || STW.knownGateway(pay)); // no match for unverified pages
    const daily = Number(c.pet.Type) === 2 ? costs.dailyCat : costs.dailyDog;
    const msg = `${c.pet.Name || "This pet"} will likely wait ${a.label} for a home. RM ${Math.round(daily * 2)} pays for 2 days of care.`;
    const pct = Math.min(100, Math.round((100 * got) / Math.max(c.goal, 1)));
    el.innerHTML = `<div class="two"><div>
        <div class="ph camp t${Number(c.pet.Type) === 2 ? 2 : 1}">${petArt(Object.assign({}, c.pet, { Type: Number(c.pet.Type) === 2 ? 2 : 1, Color1: Number(c.pet.Color1), Color2: Number(c.pet.Color2) }))}</div>
        <p class="kicker">Care campaign</p>
        <h1>Help ${esc(c.pet.Name || "this pet")} through the wait</h1>
        <p class="lead">${esc(c.pet.Description || "")}</p>
        <p class="guard verify checking">Checking this link with the server. Gift buttons stay off until it answers.</p>
        ${c.held ? `<p class="guard warn">${esc(g.reason)} Donations open after a person checks it.</p>` : ""}
        <div class="bar big"><span style="width:${pct}%"></span></div>
        <p class="goal"><span id="raised">${rm(got)}</span> confirmed of ${rm(c.goal)}<span id="giftcount"></span></p>
        <p class="sub"><span id="cdays">${Math.round(STW.careDays(got, c.pet.Type, costs))}</span> of ${Math.round(a.days)} expected days funded${matched && !c.held ? " &middot; a sponsor matches gifts 1:1 for this pet" : ""}</p>
        <div class="give">${[5, 10, 25, 50].map((n) => `<button data-pet="${esc(c.id)}" data-amt="${n}" disabled>${rm(n)}</button>`).join("")}<button class="month" data-pet="${esc(c.id)}" data-amt="30" data-monthly="1" disabled>RM 30/mo</button></div>
        <div id="checkout" class="checkout hidden"></div>
        ${pay ? `<p class="payto">Gifts go straight to the rescuer's payment page: <b>${esc(new URL(pay).hostname)}</b>. This app never holds the money.</p>${STW.knownGateway(pay) ? `<p class="fine">${esc(new URL(pay).hostname)} is a known payment gateway.</p>` : `<p class="guard warn">Unverified payment page: not a gateway we recognise. Give only if you know this rescuer. On PetFinder.my, only a verified listing owner could set it.</p>`}` : `<p class="fine">This campaign has no payment page yet, so gifts are recorded as pledges only.</p>`}
        <p class="fine">RM 5 covers about a day of food. The total counts only gifts a payment gateway has confirmed, and every visitor sees the same total.</p>
        <p class="testmode">Test mode: no live payment gateway is connected, so no money moves. Gifts go through a test checkout that sends the same signed confirmation a gateway would.</p>
        <div class="share"><p class="sharemsg">${esc(msg)}</p><button id="copy" class="ghost">Copy share message and link</button></div>
      </div><aside class="panel">${estimateHTML(c.pet, a, false)}</aside></div>`;
    $("#copy").addEventListener("click", () => { navigator.clipboard && navigator.clipboard.writeText(msg + " " + location.href); toast("Message and link copied"); });
  }

  // Server check of a signed link. Fail closed: gift buttons were rendered disabled and open only when the server
  // says the link is signed and its goal is within the guard. A tampered link, a held goal, a 429, a server error or
  // no server at all (offline, static mirror) all keep them disabled, with a notice saying why.
  function setRaised(camp, j) {
    if (!camp || typeof j.raised !== "number") return;
    camp.raised = j.raised;
    $("#raised").textContent = rm(j.raised);
    $("#giftcount").textContent = j.gifts ? ` (${j.gifts} gift${j.gifts === 1 ? "" : "s"})` : "";
    $("#cdays").textContent = Math.round(STW.careDays(j.raised, camp.c.pet.Type, camp.costs));
    const pct = Math.min(100, Math.round((100 * j.raised) / Math.max(camp.c.goal, 1)));
    const bar = $("#campaign .bar span");
    if (bar) bar.style.width = pct + "%";
  }
  function verifyLink(tok, sig) {
    const camp = currentCampaign;
    const apply = (res) => {
      if (camp !== currentCampaign) return; // the visitor moved on
      const gate = STW.linkGate(res);
      const el = $("#campaign .verify");
      if (el) { el.className = "guard verify " + (gate.open ? "good" : "warn"); el.textContent = gate.notice; }
      camp.open = gate.open;
      document.querySelectorAll("#campaign .give button").forEach((b) => (b.disabled = !gate.open));
      if (res.body) setRaised(camp, res.body);
    };
    fetch("api/verify?t=" + encodeURIComponent(tok) + "&s=" + encodeURIComponent(sig))
      .then((r) => r.json().then((body) => ({ ok: r.ok, status: r.status, body }), () => ({ ok: false, status: r.status })))
      .then(apply, (e) => apply({ error: String(e) }));
  }

  // A gift on a campaign: the server creates a pending payment, the donor pays, the gateway confirms it, and only then
  // does the shared total move. In test mode the checkout below stands in for the gateway's page.
  function campaignGift(camp, amt, monthly) {
    if (!camp.open) { toast("Donations are held for this link."); return; }
    const box = $("#checkout");
    const [tok, sig] = location.hash.slice(3).split("&s=");
    fetch("api/gift", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ t: tok, s: sig || "", amount: amt, monthly }) })
      .then((r) => r.json().then((j) => (r.ok ? j : Promise.reject(j.error || "Gift could not start (" + r.status + ")."))))
      .then((j) => {
        if (j.mode === "live" && j.checkout) { window.open(j.checkout, "_blank", "noopener"); toast("Opening the payment page. The total updates when the gateway confirms."); return; }
        const days = STW.careDays(amt, camp.c.pet.Type, camp.costs);
        box.classList.remove("hidden");
        box.innerHTML = `<p class="kicker">Test checkout (no money moves)</p>
          <p><b>${rm(amt)}${monthly ? " a month" : ""}</b> for ${esc(camp.c.pet.Name || "this pet")}: about ${Math.max(1, Math.round(days))} day${Math.round(days) > 1 ? "s" : ""} of care.</p>
          <p class="fine">In a live deployment this is the gateway's page (FPX, card or DuitNow). Here you choose the outcome.</p>
          <button class="primary" data-sim="1">Simulate a successful payment</button> <button class="ghost" data-sim="0">Simulate a failed payment</button>
          ${camp.pay ? `<p class="fine">Or give on the rescuer's own page, <a href="${esc(camp.pay)}" target="_blank" rel="noopener">${esc(new URL(camp.pay).hostname)}</a>. Gifts there are not counted here.</p>` : ""}`;
        box.querySelectorAll("button[data-sim]").forEach((btn) => btn.addEventListener("click", () => {
          box.querySelectorAll("button").forEach((x) => (x.disabled = true));
          fetch("api/test/pay", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ payment: j.payment, paid: btn.dataset.sim === "1" }) })
            .then((r) => r.json())
            .then((res) => {
              box.classList.add("hidden");
              if (res.state === "paid") { setRaised(camp, res); toast(`Thank you. The gateway confirmed ${rm(amt)}: the shared total now shows it.`); }
              else toast(res.state === "failed" ? "Payment failed, so nothing was added to the total." : res.error || "Payment not confirmed.");
            }, () => toast("Could not reach the server. Nothing was added."));
        }));
      })
      .catch((e) => toast(typeof e === "string" ? e : "Could not reach the server. No gift was started."));
  }

  function route() {
    const h = location.hash.slice(1);
    if (h.startsWith("c=")) {
      const [tok, sig] = h.slice(2).split("&s=");
      renderCampaign(tok);
      show("campaign");
      verifyLink(tok, sig || "");
      return;
    }
    const v = ["feed", "create", "how"].includes(h) ? h : "feed";
    if (v === "feed") renderFeed();
    if (v === "create") renderEstimate();
    show(v);
  }
  route();
})();
