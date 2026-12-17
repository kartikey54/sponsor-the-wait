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
  const raised = (id) => (ledger()[id] || []).reduce((s, d) => s + d.amount, 0);
  function record(id, amount) {
    const l = ledger();
    (l[id] = l[id] || []).push({ amount, t: Date.now() });
    localStorage.setItem(LKEY, JSON.stringify(l));
  }
  const recentCount = () => Object.values(ledger()).flat().filter((d) => Date.now() - d.t < 60000).length;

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
  function renderFeed() {
    const sp = Number(document.querySelector("input[name=sp]:checked").value);
    const sort = $("#sort").value;
    let list = scored.filter((x) => !sp || x.p.Type === sp);
    list.sort(sort === "budget" ? (a, b) => b.a.budget - a.a.budget : sort === "name" ? (a, b) => a.p.Name.localeCompare(b.p.Name) : (a, b) => b.a.pLong - a.a.pLong);
    $("#cards").innerHTML = list.map(({ p, a }) => {
      const got = raised(p.PetID);
      const pct = Math.min(100, Math.round((100 * got) / a.budget));
      return `<article class="card">
        <div class="ph t${p.Type}" aria-hidden="true">${p.Type === 1 ? "&#128021;" : "&#128008;"}<span>${p.PhotoAmt} photo${p.PhotoAmt === 1 ? "" : "s"} in listing</span></div>
        <div class="body">
          <h3>${esc(p.Name)} <small>${p.Type === 1 ? "dog" : "cat"}, ${p.Age} mo</small></h3>
          <p class="wait"><b>${Math.round(a.pLong * 100)}%</b> chance of waiting 100+ days. Likely wait: ${esc(a.label)}.</p>
          <div class="bar"><span style="width:${pct}%"></span></div>
          <p class="goal">${rm(got)} of ${rm(a.budget)} care budget</p>
          <p class="desc">${esc(String(p.Description).length > 140 ? String(p.Description).slice(0, 140) + "..." : p.Description)}</p>
          <div class="give">${[5, 10, 25].map((n) => `<button data-pet="${esc(p.PetID)}" data-amt="${n}">${rm(n)}</button>`).join("")}</div>
        </div></article>`;
    }).join("");
  }
  document.querySelectorAll("input[name=sp]").forEach((r) => r.addEventListener("change", renderFeed));
  $("#sort").addEventListener("change", renderFeed);
  const pageStart = Date.now();
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-amt]");
    if (!b) return;
    const sig = STW.botSignals({ honeypot: ($("#hp") || {}).value || "", msOnPage: Date.now() - pageStart, donationsLastMinute: recentCount() });
    if (sig.bot) { toast("Held for review: " + sig.reasons.join(", ") + ". Please try again shortly."); return; }
    record(b.dataset.pet, Number(b.dataset.amt));
    toast(`Thank you. ${rm(b.dataset.amt)} simulated donation recorded (demo, no payment taken).`);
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
    for (const el of form.elements) if (el.name) p[el.name] = el.tagName === "TEXTAREA" || el.name === "Name" ? el.value : Number(el.value);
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
      <label class="goalin">Goal (RM) <input id="goal" type="number" min="1" value="${a.budget}"></label>
      <p id="guard" class="guard"></p>
      <button id="publish" class="primary">Create share link</button>
      <p class="fine">Model estimates are rough (typical error about a month). Use them as a starting point.</p>` : ""}`;
  }
  function renderEstimate() {
    const p = readPet();
    const a = STW.analyse(model, p, costOpts());
    $("#estimate").innerHTML = estimateHTML(p, a, true);
    const check = () => {
      const g = STW.goalCheck(model, $("#goal").value, a.budget);
      $("#guard").textContent = g.reason;
      $("#guard").className = "guard " + (g.ok ? "good" : "warn");
      return g;
    };
    $("#goal").addEventListener("input", check);
    check();
    $("#publish").addEventListener("click", () => {
      const g = check();
      const c = { v: 1, pet: p, goal: Math.round(Number($("#goal").value)), budget: a.budget, held: !g.ok, costs: costOpts(), id: "c" + Date.now().toString(36) };
      location.hash = "c=" + STW.encodeCampaign(c);
    });
  }
  form.addEventListener("input", renderEstimate);

  // ---------- campaign page ----------
  function renderCampaign(token) {
    const c = STW.decodeCampaign(token);
    const el = $("#campaign");
    if (!c || !c.pet) { el.innerHTML = `<h1>Campaign link not valid</h1><p>This link is damaged or was edited. Ask the rescuer for a fresh link.</p>`; return; }
    const cc = c.costs || {};
    const clamp = (n, d, lo, hi) => (Number.isFinite(Number(n)) ? Math.min(Math.max(Number(n), lo), hi) : d);
    const costs = { dailyDog: clamp(cc.dailyDog, 6, 1, 30), dailyCat: clamp(cc.dailyCat, 4, 1, 30), vetOnce: clamp(cc.vetOnce, 150, 0, 1000) };
    const a = STW.analyse(model, c.pet, costs);
    c.held = !STW.goalCheck(model, c.goal, a.budget).ok;
    const got = raised(c.id);
    const pct = Math.min(100, Math.round((100 * got) / Math.max(c.goal, 1)));
    el.innerHTML = `<div class="two"><div>
        <p class="kicker">Care campaign</p>
        <h1>Help ${esc(c.pet.Name || "this pet")} through the wait</h1>
        <p class="lead">${esc(c.pet.Description || "")}</p>
        ${c.held ? `<p class="guard warn">This goal is above 2.5x the model's care estimate, so it is held for a quick check before donations open.</p>` : ""}
        <div class="bar big"><span style="width:${pct}%"></span></div>
        <p class="goal">${rm(got)} raised of ${rm(c.goal)}</p>
        <div class="give">${[5, 10, 25, 50].map((n) => `<button data-pet="${esc(c.id)}" data-amt="${n}" ${c.held ? "disabled" : ""}>${rm(n)}</button>`).join("")}</div>
        <p class="fine">RM 5 covers about a day of food. Demo: donations are simulated and stored only in this browser.</p>
        <p><button id="copy" class="ghost">Copy share link</button></p>
      </div><aside class="panel">${estimateHTML(c.pet, a, false)}</aside></div>`;
    $("#copy").addEventListener("click", () => { navigator.clipboard && navigator.clipboard.writeText(location.href); toast("Link copied"); });
  }

  function route() {
    const h = location.hash.slice(1);
    if (h.startsWith("c=")) { renderCampaign(h.slice(2)); show("campaign"); return; }
    const v = ["feed", "create", "how"].includes(h) ? h : "feed";
    if (v === "feed") renderFeed();
    if (v === "create") renderEstimate();
    show(v);
  }
  route();
})();
