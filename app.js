/* Across the Obelisk 1.8 — achievement run planner. No dependencies, works from file://. */
(function () {
  "use strict";
  const D = window.ATO_DATA;
  const LS_KEY = "ato-planner-v1";
  const LANG_KEY = "ato-planner-lang";
  let LANG = (function () {
    try { const v = localStorage.getItem(LANG_KEY); if (v === "ru" || v === "en") return v; } catch (e) { /* ignore */ }
    const q = location.search.match(/[?&]lang=(ru|en)/); if (q) return q[1];
    return /^ru\b/i.test(navigator.language || "") ? "ru" : "en";
  })();
  const L = (ru, en) => (LANG === "ru" ? ru : en);
  const SEEDS = Object.keys(D.seeds);

  // ------------------------------------------------------------------ helpers
  const $ = (s, el) => (el || document).querySelector(s);
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k === "html") el.innerHTML = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const SVGNS = "http://www.w3.org/2000/svg";
  function s(tag, attrs, ...kids) {
    const el = document.createElementNS(SVGNS, tag);
    if (attrs) for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") el.setAttribute("class", v);
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat(Infinity)) if (kid) el.append(kid);
    return el;
  }
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  /** In-game text in English; quoted replies get a subtle colour. */
  function richText(t) {
    return esc(t).replace(/event &quot;([^&]*?)&quot;/g, 'event <span class="ev">&quot;$1&quot;</span>')
      .replace(/(&quot;)(?!<\/span>)([^&]{2,}?)(&quot;)/g, '<span class="q">$1$2$3</span>');
  }
  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 1800);
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast(L("Скопировано", "Copied")); return; } catch (e) { /* file:// fallback */ }
    const ta = h("textarea", { style: "position:fixed;left:-9999px" }); ta.value = text; document.body.append(ta);
    ta.select(); try { document.execCommand("copy"); toast(L("Скопировано", "Copied")); } catch (e) { toast(L("Не удалось скопировать", "Copy failed")); }
    ta.remove();
  }
  const plural = (n, one, few, many) => {
    const a = n % 10, b = n % 100;
    return (a === 1 && b !== 11) ? one : (a >= 2 && a <= 4 && (b < 10 || b >= 20)) ? few : many;
  };

  // ------------------------------------------------------------------ static data
  const ENTRIES = D.entries;                       // reference order (alphabetical)
  const ENTRY = Object.fromEntries(ENTRIES.map((e) => [e.t, e]));
  const RUN = Object.fromEntries(D.runs.map((r) => [r.num, r]));
  const COLOUR = {
    red: { zone: "Velkarath", css: "var(--red)", z: "velka" }, green: { zone: "Aquarfall", css: "var(--green)", z: "aqua" },
    blue: { zone: "Faeborg", css: "var(--blue)", z: "faen" }, yellow: { zone: "Ulminin", css: "var(--yellow)", z: "ulmin" },
    turquoise: { zone: "Sahti", css: "var(--turquoise)", z: "sahti" }, orange: { zone: "Zambora Plains", css: "var(--orange)", z: "sav" },
    white: { zone: "The Void", css: "var(--white)", z: "void" }, black: { zone: "Witch Woods", css: "var(--black)", z: "woods" },
  };
  const ZONE_COLOUR = {}; for (const c in COLOUR) ZONE_COLOUR[COLOUR[c].z] = c;
  const ZONE_NAME = { sen: "Senenthia", aqua: "Aquarfall", faen: "Faeborg", velka: "Velkarath", ulmin: "Ulminin", sahti: "Sahti",
    sav: "Zambora Plains", void: "The Void", woods: "Witch Woods", nsav: "Zambora Nights", jad: "Jadespire Peaks" };
  const KIND = () => ({ ach: L("достижение", "achievement"), pet: L("питомец", "pet"), both: L("питомец + дост.", "pet + ach.") });
  const HERO_ENTRY = new Set(D.heroes.filter((x) => ENTRY[x] && x !== "Yogger")); // hero-unlock entries
  const SEEDDATA = {};
  for (const sd of SEEDS) SEEDDATA[sd] = { absent: new Set(D.seeds[sd].absent), closed: new Set(D.seeds[sd].closed.map((p) => p[0] + ">" + p[1])) };
  const MAPOF = (id) => id.slice(0, id.lastIndexOf("_"));

  // ------------------------------------------------------------------ state
  const state = {
    sel: new Set(), heroOv: {}, randSeeds: 0, budget: 8, search: "", kind: "all",
    view: null,          // {type:'run'|'computed'|'entry', id, zi, map}
  };
  function save() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ sel: [...state.sel], heroOv: state.heroOv, randSeeds: state.randSeeds || 0, budget: state.budget || 8,
        notOwned: state.notOwned || [], caravan: !!state.caravan, multiplayer: state.multiplayer !== false }));
    } catch (e) { /* storage may be disabled on file:// */ }
  }
  function loadState() {
    let ok = false;
    try {
      const o = JSON.parse(localStorage.getItem(LS_KEY) || "null");
      if (o) {
        state.sel = new Set((o.sel || []).filter((t) => ENTRY[t]));
        state.heroOv = o.heroOv || {}; state.randSeeds = o.randSeeds || 0; state.budget = o.budget || 8;
        state.notOwned = o.notOwned || []; state.caravan = !!o.caravan; state.multiplayer = o.multiplayer !== false; ok = true;
      }
    } catch (e) { /* ignore */ }
    if (!ok) state.sel = new Set(ENTRIES.map((e) => e.t));   // first visit: everything still needed
  }

  // heroes: unlocked unless the user says otherwise; default derived from the checklist
  function heroDefault(hero) {
    if (HERO_ENTRY.has(hero)) return !state.sel.has(hero);  // a hero whose unlock entry is still needed is locked
    if (hero === "Yogger") return false;                    // unlocked only by the optional Wolf Wars detour (run 1)
    return true;
  }
  const heroUnlocked = (hero) => (hero in state.heroOv ? state.heroOv[hero] : heroDefault(hero));

  // ------------------------------------------------------------------ export / import
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  function bitsToStr(bits) {
    let out = "";
    for (let i = 0; i < bits.length; i += 6) {
      let v = 0; for (let j = 0; j < 6; j++) v |= (bits[i + j] ? 1 : 0) << j;
      out += B64[v];
    }
    return out;
  }
  function strToBits(str, n) {
    const bits = [];
    for (const ch of str) {
      const v = B64.indexOf(ch); if (v < 0) throw new Error("bad char");
      for (let j = 0; j < 6; j++) bits.push((v >> j) & 1);
    }
    return bits.slice(0, n);
  }
  function encodeState(sel, heroFn) {
    const eb = ENTRIES.map((e) => sel.has(e.t));
    const hb = D.heroes.map((x) => heroFn(x));
    return "A1" + bitsToStr(eb) + "." + bitsToStr(hb);
  }
  function decodeState(code) {
    code = String(code || "").trim();
    const m = code.match(/(?:#s=|^)(A1[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)/) || code.match(/s=(A1[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*)/);
    if (!m) throw new Error(L("Код не распознан", "Code not recognised"));
    const [a, b] = m[1].slice(2).split(".");
    if (a.length !== Math.ceil(ENTRIES.length / 6)) throw new Error(L("Код от другой версии списка", "Code is from another version of the list"));
    const eb = strToBits(a, ENTRIES.length), hb = strToBits(b, D.heroes.length);
    const sel = new Set(ENTRIES.filter((e, i) => eb[i]).map((e) => e.t));
    const heroes = {}; D.heroes.forEach((x, i) => (heroes[x] = !!hb[i]));
    return { sel, heroes };
  }
  function shareUrl(code) { return location.href.split("#")[0] + "#s=" + code; }

  // ------------------------------------------------------------------ verified tier
  /** Verified runs that contain a selected entry, plus runs needed to unlock a required hero; ordered. */
  function planVerified(sel, isUnlocked) {
    const chosen = new Map(); // num -> {num, need, extra, reasons}
    for (const r of D.runs) {
      const need = r.gets.filter((t) => sel.has(t));
      if (need.length) chosen.set(r.num, { num: r.num, need, extra: r.gets.filter((t) => !sel.has(t)), reasons: [] });
    }
    const warnings = [];
    const edges = [];     // [before, after]
    const deps = D.header.deps;
    let changed = true;
    while (changed) {
      changed = false;
      for (const hero in deps) {
        if (isUnlocked(hero)) continue;
        const dp = deps[hero];
        const needing = dp.needRuns.filter((n) => chosen.has(n));
        if (!needing.length) continue;
        if (!chosen.has(dp.unlockRun)) {
          const r = RUN[dp.unlockRun];
          chosen.set(dp.unlockRun, { num: dp.unlockRun, need: [], extra: r.gets.slice(), reasons: [] });
          changed = true;
        }
        const c = chosen.get(dp.unlockRun);
        const why = L(`открывает героя ${hero}, нужного в забеге ${needing.join(", ")}`, `unlocks ${hero}, required in run ${needing.join(", ")}`);
        if (!c.reasons.includes(why)) c.reasons.push(why);
        c.unlocks = c.unlocks || []; if (!c.unlocks.includes(hero)) c.unlocks.push(hero);
        for (const n of needing) edges.push([dp.unlockRun, n]);
      }
    }
    for (const c of chosen.values()) {
      const r = RUN[c.num];
      for (const hero of r.req) {
        if (!isUnlocked(hero) && !(deps[hero])) warnings.push(L(`Забегу ${c.num} нужен герой ${hero}: отметьте его как открытого (этот план его не открывает).`, `Run ${c.num} needs ${hero}: mark the hero as unlocked (this plan does not unlock him/her).`));
      }
    }
    const order = topo([...chosen.keys()].sort((a, b) => a - b), edges);
    return { runs: order.map((n) => chosen.get(n)), warnings, edges };
  }
  function topo(nodes, edges) {
    const indeg = new Map(nodes.map((n) => [n, 0])); const out = new Map(nodes.map((n) => [n, []]));
    for (const [a, b] of edges) if (indeg.has(a) && indeg.has(b)) { out.get(a).push(b); indeg.set(b, indeg.get(b) + 1); }
    const res = []; const ready = nodes.filter((n) => indeg.get(n) === 0);
    while (ready.length) {
      ready.sort((a, b) => (typeof a === "number" ? a - b : 0));
      const n = ready.shift(); res.push(n);
      for (const m of out.get(n)) { indeg.set(m, indeg.get(m) - 1); if (indeg.get(m) === 0) ready.push(m); }
    }
    for (const n of nodes) if (!res.includes(n)) res.push(n);   // cycle (should not happen)
    return res;
  }

  // ------------------------------------------------------------------ rules-based planner (worker)
  const PSTATE = { key: null, status: "idle", progress: 0, result: null, worker: null, workerFailed: false, seq: 0 };
  function planKey() {
    return [...state.sel].sort().join("|") + "#" + D.heroes.filter(heroUnlocked).join(",") + "#" + (state.randSeeds || 0) + "#" + (state.budget || 8) +
      "#" + JSON.stringify(ownedList()) + "#" + !!state.caravan + "#" + (state.multiplayer !== false);
  }
  /** DLC the group owns: null = all (default). */
  function ownedList() {
    if (!state.notOwned || !state.notOwned.length) return null;
    return Object.keys(window.ATO_RULES.dlc).filter((k) => !state.notOwned.includes(k));
  }
  function randomSeeds(n) {
    const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"; const out = [];
    let x = 1234567;
    for (let i = 0; i < n; i++) { let sd = ""; for (let k = 0; k < 7; k++) { x = (Math.imul(x, 1103515245) + 12345) >>> 0; sd += A[(x >>> 8) % 36]; } out.push(sd); }
    return out;
  }
  function makeWorker() {
    if (PSTATE.worker || PSTATE.workerFailed) return PSTATE.worker;
    try {
      const src = "self.window = self;\n" +
        "self.ATO_ENGINE_FACTORY = " + window.ATO_ENGINE_FACTORY.toString() + ";\n" +
        "self.ATO_PLANNER_FACTORY = " + window.ATO_PLANNER_FACTORY.toString() + ";\n" +
        "self.onmessage = function (m) { var d = m.data;\n" +
        "  if (d.init) { self.ATO_RULES = d.rules; self.ATO_DATA = d.data; self.ATO_ENGINE = self.ATO_ENGINE_FACTORY(self); self.P = self.ATO_PLANNER_FACTORY(self); return; }\n" +
        "  var res = self.P.plan(new Set(d.sel), { unlocked: new Set(d.unlocked), seeds: d.seeds, budgetMs: d.budget, owned: d.owned, caravan: d.caravan, multiplayer: d.multiplayer, onProgress: function (f) { self.postMessage({ seq: d.seq, progress: f }); } });\n" +
        "  self.postMessage({ seq: d.seq, done: true, res: res }); };";
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
      w.postMessage({ init: true, rules: window.ATO_RULES, data: D });
      w.onmessage = (m) => onPlanMessage(m.data);
      w.onerror = () => { PSTATE.workerFailed = true; PSTATE.worker = null; startPlan(true); };
      PSTATE.worker = w;
    } catch (e) { PSTATE.workerFailed = true; }
    return PSTATE.worker;
  }
  function onPlanMessage(m) {
    if (m.seq !== PSTATE.seq) return;
    if (m.progress != null) { PSTATE.progress = m.progress; renderPlanStatus(); }
    if (m.done) {
      PSTATE.status = "done"; PSTATE.result = m.res; renderPlan();
      if (/[?&]log=1/.test(location.search)) console.log("PLANLOG " + JSON.stringify({ items: PLAN.items.map((x) => x.kind + ":" + (x.num || x.frame.seed + " " + x.frame.z2 + ">" + x.frame.z3) + ":" + x.need.join("+")), ms: m.res.stats.ms, worker: !!PSTATE.worker }));
      if (state.pendingView) { const pv = state.pendingView; state.pendingView = null; openView(pv); renderDetail(); }
      else if (!state.view || !currentItem()) { const it = PLAN.items[0]; if (it) openView({ type: it.kind === "verified" ? "run" : "computed", id: itemKey(it) }); else renderDetail(); }
      else renderDetail();
    }
  }
  let planTimer = null;
  function startPlan(force) {
    const key = planKey();
    if (!force && key === PSTATE.key) return;
    PSTATE.key = key; PSTATE.seq++; PSTATE.result = null; PSTATE.progress = 0;
    if (!state.sel.size) { PSTATE.status = "done"; PSTATE.result = { items: [], stats: {} }; return; }
    PSTATE.status = "running";
    const seeds = ["UK6XE5E", "LDDWRXW", "4XMVS7M"].concat(randomSeeds(state.randSeeds || 0));
    const msg = { seq: PSTATE.seq, sel: [...state.sel], unlocked: D.heroes.filter(heroUnlocked), seeds, budget: (state.budget || 8) * 1000,
      owned: ownedList(), caravan: !!state.caravan, multiplayer: state.multiplayer !== false };
    clearTimeout(planTimer);
    planTimer = setTimeout(() => {
      const onPage = () => setTimeout(() => {   // no worker (blocked or silent): run on the page, the UI pauses briefly
        if (msg.seq !== PSTATE.seq || PSTATE.status === "done") return;
        const res = window.ATO_PLANNER.plan(new Set(msg.sel), { unlocked: new Set(msg.unlocked), seeds: msg.seeds, budgetMs: Math.min(msg.budget, 6000),
          owned: msg.owned, caravan: msg.caravan, multiplayer: msg.multiplayer });
        onPlanMessage({ seq: msg.seq, done: true, res });
      }, 30);
      const w = makeWorker();
      if (w) {
        w.postMessage(msg);
        // watchdog: a worker that never answers (some browsers block workers on file://) -> plan on the page
        setTimeout(() => { if (msg.seq === PSTATE.seq && PSTATE.status === "running" && PSTATE.progress === 0) onPage(); }, msg.budget + 4000);
      } else onPage();
    }, 250);
  }

  // ------------------------------------------------------------------ plan = planner result (or the verified plan while it runs)
  let PLAN = null;
  function computePlan() {
    startPlan(false);
    const v = planVerified(state.sel, heroUnlocked);
    const verifiedItems = v.runs.map((r) => ({ kind: "verified", ...r }));
    if (PSTATE.status !== "done" || !PSTATE.result) {
      PLAN = { items: verifiedItems, warnings: v.warnings, pending: true };
      return PLAN;
    }
    const res = PSTATE.result;
    // verified items of the planner keep the hero-unlock dependencies of the plan
    const vnums = new Set(res.items.filter((x) => x.kind === "verified").map((x) => x.num));
    const vsel = new Set(res.items.filter((x) => x.kind === "verified").flatMap((x) => x.need));
    const vp = planVerified(vsel, heroUnlocked);
    const items = [];
    let ci = 0;
    for (const r of vp.runs) items.push({ kind: "verified", ...r });
    for (const x of res.items) if (x.kind === "computed") items.push(Object.assign({}, x, { id: "c" + (++ci), label: String(ci) }));
    PLAN = { items: items.length <= verifiedItems.length ? items : verifiedItems, warnings: vp.warnings, stats: res.stats };
    return PLAN;
  }

  // ------------------------------------------------------------------ checklist UI
  function entryMatches(e, q) {
    if (!q) return true;
    const hay = (e.t + " " + e.desc + " " + e.typeline + " " + e.route.join(" ")).toLowerCase();
    return q.split(/\s+/).every((w) => hay.includes(w));
  }
  function renderChecklist() {
    const ul = $("#entryList"); ul.textContent = "";
    const q = state.search.trim().toLowerCase();
    let shown = 0;
    for (const e of ENTRIES) {
      if (state.kind === "ach" && e.kind === "pet") continue;
      if (state.kind === "pet" && e.kind === "ach") continue;
      if (state.kind === "sel" && !state.sel.has(e.t)) continue;
      if (!entryMatches(e, q)) continue;
      shown++;
      const on = state.sel.has(e.t);
      const cb = h("input", { type: "checkbox", "aria-label": e.t, checked: on, onchange: () => {
        if (cb.checked) state.sel.add(e.t); else state.sel.delete(e.t);
        changed();
      } });
      ul.append(h("li", { class: on ? "on" : "" },
        cb,
        h("span", { class: "nm", title: L("Показать маршрут только для этой записи", "Show the route for this entry only"), onclick: () => openView({ type: "entry", id: e.t, scroll: true }) }, e.t),
        h("span", { class: "meta" }, h("span", { class: "kind " + e.kind }, KIND()[e.kind]), h("span", { class: "runno", title: L("проверенный забег", "verified run") }, "#" + e.run)),
        h("span", { class: "ds" }, e.desc || e.typeline)));
    }
    if (!shown) ul.append(h("li", { class: "empty" }, L("Ничего не найдено", "Nothing found")));
    $("#selCount").textContent = L(`отмечено ${state.sel.size} из ${ENTRIES.length}`, `${state.sel.size} of ${ENTRIES.length} ticked`);
  }
  function renderHeroes() {
    const g = $("#heroGrid"); g.textContent = "";
    const relevant = new Set();
    D.runs.forEach((r) => r.req.forEach((x) => relevant.add(x)));
    Object.keys(D.header.deps).forEach((x) => relevant.add(x));
    const list = D.heroes.slice().sort((a, b) => (relevant.has(b) - relevant.has(a)) || a.localeCompare(b));
    let n = 0;
    for (const hero of list) {
      const on = heroUnlocked(hero); if (on) n++;
      const cb = h("input", { type: "checkbox", checked: on, onchange: () => { state.heroOv[hero] = cb.checked; changed(); } });
      g.append(h("label", { class: relevant.has(hero) ? "rel" : "", title: relevant.has(hero) ? L("обязателен в каком-то забеге плана", "required in some run of the plan") : "" }, cb, hero));
    }
    $("#heroCount").textContent = L(`${n} из ${D.heroes.length}`, `${n} of ${D.heroes.length}`);
  }

  function renderSettings() {
    const g = $("#setGrid"); if (!g) return; g.textContent = "";
    const RR = window.ATO_RULES;
    g.append(h("div", { class: "set-h" }, L("DLC, которые есть хотя бы у одного игрока", "DLC owned by at least one player")));
    for (const k of Object.keys(RR.dlc)) {
      const cb = h("input", { type: "checkbox", checked: !(state.notOwned || []).includes(k), onchange: () => {
        const s2 = new Set(state.notOwned || []); if (cb.checked) s2.delete(k); else s2.add(k); state.notOwned = [...s2]; changed(); } });
      g.append(h("label", null, cb, RR.dlc[k]));
    }
    g.append(h("div", { class: "set-h" }, L("Прочее", "Other")));
    const cv = h("input", { type: "checkbox", checked: !!state.caravan, onchange: () => { state.caravan = cv.checked; changed(); } });
    g.append(h("label", null, cv, L("у хоста есть улучшение города «Караван» (townUpgrade 6_4)", "the host has the Caravan town upgrade (townUpgrade 6_4)")));
    const mp = h("input", { type: "checkbox", checked: state.multiplayer !== false, onchange: () => { state.multiplayer = mp.checked; changed(); } });
    g.append(h("label", null, mp, L("кооператив (мультиплеер)", "co-op (multiplayer)")));
  }

  // ------------------------------------------------------------------ plan UI
  function portalChip(colour, label) {
    const c = COLOUR[colour];
    return h("span", { class: "portal " + colour }, h("i", { style: "background:" + c.css }), label || c.zone);
  }
  function portalsOf(item) {
    if (item.kind === "computed") return [item.frame.z2, item.frame.z3, item.frame.fin].map((z) => ZONE_COLOUR[z]);
    return RUN[item.num].portals.map((p) => p.colour);
  }
  function portalRow(item) {
    if (item.kind === "verified" && RUN[item.num].short) {
      return h("div", { class: "portals" }, h("span", { class: "portal" }, (RUN[item.num].adventure || "").split(" (")[0]));
    }
    const cols = portalsOf(item); const row = h("div", { class: "portals" });
    cols.forEach((c, i) => { if (i) row.append(h("span", { class: "arrow" }, "→")); row.append(portalChip(c)); });
    return row;
  }
  function itemKey(it) { return it.kind === "verified" ? "v" + it.num : it.id; }
  function renderPlanStatus() {
    const el = $("#planStatus"); if (!el) return;
    el.textContent = "";
    if (PSTATE.status === "running") {
      el.append(h("span", { class: "spin" }), L(`Ищу забеги по правилам игры… ${Math.round(PSTATE.progress * 100)}%`, `Searching runs with the game rules… ${Math.round(PSTATE.progress * 100)}%`));
    } else if (PLAN && PLAN.stats && PLAN.stats.ms != null) {
      el.append(L(`Поиск: ${(PLAN.stats.ms / 1000).toFixed(1)} с, проверено вариантов: ${PLAN.stats.tried}${PLAN.stats.timedOut ? " (лимит времени)" : ""}`,
        `Search: ${(PLAN.stats.ms / 1000).toFixed(1)} s, ${PLAN.stats.tried} candidates simulated${PLAN.stats.timedOut ? " (time limit)" : ""}`));
    }
  }
  function renderPlan() {
    const P = computePlan();
    const sum = $("#planSum"); sum.textContent = "";
    const n = P.items.length;
    if (!state.sel.size) sum.append(L("Ничего не отмечено", "Nothing ticked"));
    else sum.append(h("b", null, n), " ", L(plural(n, "забег", "забега", "забегов"), n === 1 ? "run" : "runs"), L(` для ${state.sel.size} ${plural(state.sel.size, "записи", "записей", "записей")}`, ` for ${state.sel.size} ${state.sel.size === 1 ? "entry" : "entries"}`));
    renderPlanStatus();
    const warn = $("#planWarn"); warn.textContent = "";
    if (P.pending && state.sel.size) warn.append(h("div", { class: "warn info" }, L("Пока идёт поиск, показаны проверенные забеги плана.", "While the search runs, the verified plan runs are shown.")));
    if (!P.pending && P.items.some((x) => x.kind === "computed")) warn.append(h("div", { class: "warn unverified" }, h("b", null, L("Расчётные забеги ", "Computed runs ")),
      L("составлены и проверены симулятором по данным игры (узлы, связи, события, ответы, требования, сид). Бои считаются выигранными, броски — успешными (риски указаны). Вживую они не пройдены.",
        "were assembled and checked by the simulator against the game data (nodes, links, events, replies, requirements, seed). Fights count as won and rolls as successful (risks are listed). They were not play-tested.")));
    for (const w of P.warnings || []) warn.append(h("div", { class: "warn" }, w));
    if (P.stats && P.stats.verifiedFailed && P.stats.verifiedFailed.length) warn.append(h("div", { class: "warn" },
      L("Проверенные забеги, которые симулятор не принял при этих настройках: ", "Verified runs the simulator rejects with these settings: ") +
      P.stats.verifiedFailed.map((f) => f.num + (f.errors[0] ? " (" + f.errors[0].msg + ")" : "")).join("; ")));
    const ol = $("#runList"); ol.textContent = "";
    if (!state.sel.size) {
      ol.append(h("li", { class: "empty", style: "grid-column:1/-1" }, L("Отметьте слева достижения и питомцев, которых у вас ещё нет — здесь появятся забеги.", "Tick the achievements and pets you still need on the left; the runs to play appear here.")));
    }
    P.items.forEach((it, i) => {
      const key = itemKey(it);
      const type = it.kind === "verified" ? "run" : "computed";
      const isOn = state.view && state.view.type === type && state.view.id === key;
      const seed = it.kind === "verified" ? RUN[it.num].seed : it.frame.seed;
      ol.append(h("li", { class: "runcard" + (isOn ? " on" : "") + (it.kind === "computed" ? " unv" : ""), tabindex: 0,
        onclick: () => openView({ type, id: key, scroll: true }),
        onkeydown: (ev) => { if (ev.key === "Enter") openView({ type, id: key }); } },
        h("div", { class: "rc-top" }, h("span", { class: "rc-title" }, runTitle(it)), h("span", { class: "ord" }, L(`#${i + 1} по порядку`, `play #${i + 1}`))),
        portalRow(it),
        h("div", null, L("сид ", "seed "), h("span", { class: "seed" }, seed || L("любой", "any"))),
        it.kind === "verified" ? h("div", { class: "badge ok" }, L("проверенный забег плана", "verified plan run")) : h("div", { class: "badge calc" }, L("рассчитан по правилам игры", "computed from the game rules")),
        it.need.length ? h("div", { class: "rc-need" }, L("нужно: ", "needed: ") + it.need.join(", ")) : null,
        it.extra && it.extra.length ? h("div", { class: "rc-extra" }, L("уже есть: ", "already have: ") + it.extra.join(", ")) : null,
        it.kind === "computed" && it.sim.risks.length ? h("div", { class: "rc-why" }, L(`бросков: ${it.sim.risks.length}`, `rolls: ${it.sim.risks.length}`)) : null,
        (it.reasons || []).map((r) => h("div", { class: "rc-why" }, r))));
    });
  }

  // ------------------------------------------------------------------ views
  function openView(v) {
    state.view = Object.assign({ zi: 0, map: null }, v);
    renderPlan(); renderDetail();
    if (v.scroll) { const d = $("#detail"); if (d.getBoundingClientRect().top > window.innerHeight * 0.6 || d.getBoundingClientRect().top < 0) d.scrollIntoView({ behavior: "smooth", block: "start" }); }
  }
  function currentItem() {
    if (!state.view || !PLAN) return null;
    if (state.view.type === "run") {
      const n = +state.view.id.slice(1);
      return PLAN.items.find((it) => it.kind === "verified" && it.num === n) ||
        { kind: "verified", num: n, need: RUN[n].gets.filter((t) => state.sel.has(t)), extra: RUN[n].gets.filter((t) => !state.sel.has(t)), reasons: [] };
    }
    if (state.view.type === "computed") return PLAN.items.find((it) => it.id === state.view.id) || null;
    return null;
  }
  function renderDetail() {
    const d = $("#detail"); d.textContent = "";
    if (!state.view) return;
    if (state.view.type === "entry") return renderEntry(d, ENTRY[state.view.id]);
    const it = currentItem();
    if (!it) { state.view = null; return; }
    if (it.kind === "verified") renderRun(d, it); else renderComputed(d, it);
  }

  function heroChips(req, forb, rec) {
    const row = h("div", { class: "party-chips" });
    req.forEach((x) => row.append(h("span", { class: "hchip req" + (heroUnlocked(x) ? "" : " warnh"), title: heroUnlocked(x) ? L("обязателен", "required") : L("обязателен, но не отмечен как открытый", "required, but not marked as unlocked") }, "✓ " + x)));
    forb.forEach((x) => row.append(h("span", { class: "hchip forb", title: L("не брать в отряд", "must not be in the party") }, x)));
    (rec || []).forEach((x) => row.append(h("span", { class: "hchip rec", title: L("рекомендуется", "recommended") }, "☆ " + x)));
    return row;
  }
  function getsChips(need, extra) {
    return h("div", { class: "gets" }, need.map((t) => h("span", { class: "get need", title: ENTRY[t].desc }, t)),
      extra.map((t) => h("span", { class: "get", title: L("уже есть: ", "already have: ") + ENTRY[t].desc }, t)));
  }

  function renderRun(d, it) {
    const r = RUN[it.num]; const need = new Set(it.need);
    const yogNeeded = !heroUnlocked("Yogger") && PLAN.items.some((x) => x.kind === "verified" && (D.header.deps.Yogger.needRuns.includes(x.num)));
    d.append(h("div", { class: "d-head" },
      h("div", null, h("h2", null, runTitle(it)),
        h("div", { class: "unv-tag", style: "color:var(--ok)" }, L("проверенный маршрут", "verified route"))),
      h("div", { class: "d-tools" },
        h("button", { class: "btn primary", onclick: () => copyText(runText(it, false)) }, L("Копировать кратко (Discord)", "Copy short (Discord)")),
        h("button", { class: "btn", onclick: () => copyText(runText(it, true)) }, L("Копировать полностью", "Copy full")),
        h("button", { class: "btn", onclick: () => printText(runText(it, true)) }, L("Печать", "Print")))));
    const facts = h("dl", { class: "facts" });
    facts.append(h("dt", null, r.short ? L("Приключение", "Adventure") : L("Порталы", "Portals")), h("dd", null, portalRow(it)));
    facts.append(h("dt", null, L("Сид", "Seed")), h("dd", null, r.seed ? h("span", { class: "seed" }, r.seed) : null, " ", h("span", { class: "party-text" }, r.seedRaw.replace(/^`[A-Z0-9]+`\s*/, "")),
      r.seed && !r.short ? h("div", { class: "party-text" }, seedNote()) : null));
    facts.append(h("dt", null, L("Отряд", "Party")), h("dd", null, heroChips(r.req, r.forb, r.rec), h("div", { class: "party-text" }, r.party)));
    facts.append(h("dt", null, L("Записи", "Entries")), h("dd", null, getsChips(it.need, it.extra)));
    if (it.reasons && it.reasons.length) facts.append(h("dt", null, L("Зачем", "Why")), h("dd", { style: "color:var(--orange)" }, it.reasons.join("; ")));
    d.append(facts);
    const visits = r.visits.map((v) => ({
      zone: v.zone, head: v.head,
      steps: v.steps.map((st) => Object.assign({}, st, { optNeeded: !!st.optional && yogNeeded })),
    }));
    const pi = PSTATE.result && PSTATE.result.items.find((x) => x.kind === "verified" && x.num === r.num);
    if (pi) for (const rr of (pi.rolls || []).filter((x) => x.kind === "breaks")) d.append(h("div", { class: "warn crit" }, h("b", null, L("Критический бросок: ", "Critical roll: ")),
      `${rr.ev} — "${rr.reply}" (${rollText(rr)}). ` + L("При неудаче маршрут ломается: ", "On failure the route breaks: ") + rr.why +
      (pi.rescue ? L(` С ${pi.rescue} в отряде неудача не ломает маршрут.`, ` With ${pi.rescue} in the party a failure no longer breaks the route.`) : "")));
    d.append(zoneView(visits, r.seed, need, { runNum: r.num }));
    d.append(h("div", { class: "notes" }, h("h3", null, L("Заметки забега (из плана)", "Run notes (from the plan)")), h("div", { class: "txt" }, r.notes)));
  }

  function rollText(r) {
    const k = window.ATO_ENGINE.rollKind(r.roll);
    if (LANG === "en") return k.text;
    const cmp = r.roll.m ? "≤" : "≥", ct = r.roll.card ? window.ATO_RULES.cardTypes[r.roll.card] : null;
    if (k.kind === "competition") return "состязание: тянут все герои, выигрывает наибольшая карта, при ничьей тянут снова";
    if (k.kind === "character") return ct ? `герой тянет карту: успех, если это карта типа ${ct} (стоимость не важна)` : `герой тянет карту: успех при стоимости ${cmp} ${r.roll.n}`;
    if (k.kind === "single") return ct ? `каждый герой тянет карту: успех на карте типа ${ct}` : `каждый герой тянет карту: успех у героя, чья карта стоит ${cmp} ${r.roll.n}`;
    return `групповой: стоимости всех карт складываются, успех при сумме ${cmp} ${r.roll.n}` + (r.roll.cr !== -1 ? `, критический успех при ${cmp} ${r.roll.cr}` : "") + (r.roll.cf !== -1 ? `, критическая неудача при ${r.roll.m ? "≥" : "≤"} ${r.roll.cf}` : "");
  }
  /** Steps of a computed run with the reply the simulator chose at every event (log), and entry tags. */
  function seedNote() {
    return L("Введённый сид работает до NG+6; с NG+7 игра в начале забега назначает случайный сид.", "A typed seed works up to NG+6; from NG+7 the game assigns a random seed at the start.");
  }
  function computedVisits(it) {
    const tags = {};
    for (const p of it.picks || []) {
      const vr = window.ATO_PLANNER ? window.ATO_PLANNER.VAR[p.t][p.v] : null;
      if (!vr) continue;
      for (const z in vr.z) for (const st of vr.z[z]) (tags[st.id] = tags[st.id] || new Set()).add(p.t);
    }
    return it.visits.map((v, vi) => ({
      zone: v.zone, head: zoneHeadOf(v.zone, it),
      steps: v.steps.map((st, si) => {
        const logs = it.sim.log.filter((l) => l.v === vi && l.s === si && l.ev);
        const model = logs.map((l) => `event "${l.ev}": ` + (l.anyHero ? L("реплика любого героя", "any hero's line") : `"${l.reply}"`)).join("; then ");
        const detail = st.detail ? st.detail + (model ? L(" — модель: ", " — model: ") + model : "") : model;
        const t = tags[st.id] ? [...tags[st.id]].filter((x) => it.need.includes(x)) : [];
        return { id: st.id, name: st.name, detail, tags: t };
      }),
    }));
  }
  function zoneHeadOf(z, it) {
    if (z === "sen") return "Start, Senenthia";
    const c = ZONE_COLOUR[z]; return `${c[0].toUpperCase() + c.slice(1)} portal, ${ZONE_NAME[z]}`;
  }
  function renderComputed(d, it) {
    const need = new Set(it.need);
    d.append(h("div", { class: "d-head" },
      h("div", null, h("h2", null, runTitle(it)),
        h("div", { class: "unv-tag" }, L("рассчитан и проверен симулятором по правилам игры; вживую не пройден", "computed and checked by the simulator with the game rules; not play-tested"))),
      h("div", { class: "d-tools" },
        h("button", { class: "btn primary", onclick: () => copyText(computedText(it)) }, L("Копировать (Discord)", "Copy (Discord)")),
        h("button", { class: "btn", onclick: () => printText(computedText(it)) }, L("Печать", "Print")))));
    const facts = h("dl", { class: "facts" });
    facts.append(h("dt", null, L("Порталы", "Portals")), h("dd", null, portalRow(it)));
    facts.append(h("dt", null, L("Сид", "Seed")), h("dd", null, h("span", { class: "seed" }, it.frame.seed), " ", h("span", { class: "party-text" }, seedNote())));
    const oneOf = (it.sim.oneOf || []).filter((o) => !o.any).map((o) => L(`${o.ev}: реплика у ${o.heroes.length} героев`, `${o.ev}: line of ${o.heroes.length} heroes`));
    const hi = it.heroes || { mustNot: [], changes: [] };
    facts.append(h("dt", null, L("Отряд", "Party")), h("dd", null, heroChips(it.required || it.sim.heroes || [], hi.mustNot, []),
      it.example ? h("div", { class: "party-text" }, L("Пример полного отряда (с ним проведена симуляция): ", "Example full party (the simulation ran with it): ") + it.example.join(", ")) : null,
      h("div", { class: "party-text" }, (it.sim.heroes || []).length ? L("✓ — нужны в отряде (их реплики используются). ", "✓ must be in the party (their lines are used). ") : "",
        hi.mustNot.length ? L("Зачёркнутых не брать: с ними маршрут ломается или запись теряется. ", "Struck-out heroes must not be in the party: with them the route breaks or an entry is lost. ") : "",
        L("Остальные места свободны.", "Other slots free.")),
      hi.changes.length ? h("div", { class: "party-text" }, L("С этими героями по пути будут другие события (маршрут работает): ", "With these heroes some events on the way differ (the route still works): ") + hi.changes.join(", ")) : null,
      oneOf.length ? h("div", { class: "party-text" }, oneOf.join("; ")) : null));
    facts.append(h("dt", null, L("Записи", "Entries")), h("dd", null, getsChips(it.need, [])));
    if (it.sameAsVerified) facts.append(h("dt", null, L("План", "Plan")), h("dd", null, L(`все записи этого забега есть и в проверенном забеге ${it.sameAsVerified}`, `all entries of this run are also in verified run ${it.sameAsVerified}`)));
    if (it.need.includes("White Lion")) d.append(h("div", { class: "warn" }, L("White Lion: отключите искажение Random Combats и идите точно по следу.", "White Lion: turn the Random Combats corruptor off and follow the trail exactly.")));
    const rolls = it.rolls || [];
    for (const r of rolls.filter((x) => x.kind === "breaks")) d.append(h("div", { class: "warn crit" }, h("b", null, L("Критический бросок: ", "Critical roll: ")),
      `${r.ev} — "${r.reply}" (${rollText(r)}). ` + L("При неудаче маршрут ломается: ", "On failure the route breaks: ") + r.why));
    if (it.rescued) d.append(h("div", { class: "warn info" }, L(`В отряд добавлен ${it.rescued}: с ним неудачный бросок не ломает маршрут.`, `${it.rescued} was added to the party: with them a failed roll no longer breaks the route.`)));
    facts.append(h("dt", null, L("Броски", "Rolls")), h("dd", null, rolls.length ? h("ul", { class: "refbullets" }, rolls.map((r) => h("li", null,
      h("span", { class: "ev" }, r.ev), ": ", h("span", { class: "q" }, `"${r.reply}"`), " — ", rollText(r), " — ",
      r.kind === "breaks" ? h("b", { style: "color:var(--danger)" }, L("неудача ломает маршрут", "failure breaks the route")) :
      r.kind === "entry" ? (r.onCrit ? L("при критической неудаче теряется: ", "a critical failure loses: ") : L("при неудаче теряется: ", "failure loses: ")) + r.lost.join(", ") : L("неудача не мешает", "failure does no harm"),
      r.recovery && r.recovery.length ? h("div", { class: "party-text" }, L("После неудачи: ", "After a failure: ") + r.recovery.map((x) => `${x.ev}: "${x.reply}"`).join("; ")) : null))) :
      L("бросков нет; бои нужно выиграть", "no rolls; fights must be won"),
      h("div", { class: "party-text" }, L("Пороги базовые; на NG+4 и выше или с Unlucky на один пункт строже.", "Base thresholds; at NG+4 or higher, or with Unlucky, one point harder."))));
    const costs = it.sim.costs || [];
    if (costs.length) facts.append(h("dt", null, L("Золото", "Gold")), h("dd", null, h("ul", { class: "refbullets" }, costs.map((c) => h("li", null,
      L(`иметь на руках ${c.gold}g${c.dust ? " и " + c.dust + " осколков" : ""} на узле ${window.ATO_RULES.nodes[c.node].n}`, `have ${c.gold}g${c.dust ? " and " + c.dust + " shards" : ""} on hand at ${window.ATO_RULES.nodes[c.node].n}`)))),
      h("div", { class: "party-text" }, L(`Всего потрачено за забег: ${costs[costs.length - 1].cumGold}g`, `Total spending in the run: ${costs[costs.length - 1].cumGold}g`) +
        (costs[costs.length - 1].cumDust ? L(` и ${costs[costs.length - 1].cumDust} осколков`, ` and ${costs[costs.length - 1].cumDust} shards`) : ""))));
    if ((it.dlc || []).length) facts.append(h("dt", null, "DLC"), h("dd", null, it.dlc.map((x) => window.ATO_RULES.dlc[x] || x).join(", ")));
    d.append(facts);
    d.append(zoneView(computedVisits(it), it.frame.seed, need, { computed: true }));
  }
  function stepText(st) {
    return (st.lead ? st.lead + ": " : "") + (st.back ? "back to " : "") + st.name + (st.detail ? " (" + st.detail + ")" : "");
  }

  function renderEntry(d, e) {
    d.append(h("div", { class: "d-head" },
      h("div", null, h("h2", null, e.t), h("div", { class: "party-text" }, e.typeline)),
      h("div", { class: "d-tools" },
        h("button", { class: "btn", onclick: () => openView({ type: "run", id: "v" + e.run }) }, L(`Открыть проверенный забег ${e.run}`, `Open verified run ${e.run}`)),
        h("button", { class: "btn", onclick: () => copyText(entryText(e)) }, L("Копировать маршрут", "Copy route")))));
    d.append(h("div", { class: "warn info" }, L("Маршрут только для этой записи, из справочника. Он не привязан к сиду: на карте показаны все узлы зоны, пунктиром — узлы, которые есть не на каждом сиде.", "The route for this entry alone, from the reference. It is not tied to a seed: the map shows every node of the zone, dashed ones are not on every seed.")));
    const facts = h("dl", { class: "facts" });
    facts.append(h("dt", null, L("Маршрут", "Route")), h("dd", null, h("ul", { class: "refbullets" }, e.route.map((b) => h("li", { html: richText(b) })))));
    if (e.seed) facts.append(h("dt", null, L("Сид", "Seed")), h("dd", { html: richText(e.seed) }));
    if (e.hero) facts.append(h("dt", null, L("Герой", "Hero")), h("dd", { html: richText(e.hero) }));
    facts.append(h("dt", null, L("Забег", "Run")), h("dd", null, L(`входит в проверенный забег ${e.run}`, `part of verified run ${e.run}`)));
    d.append(facts);
    const visits = e.visits.filter((v) => v.zone && v.steps.some((st) => st.id)).map((v) => ({
      zone: v.zone, head: v.head, steps: v.steps.filter((st) => st.id).map((st) => Object.assign({ tags: st.detail && /"/.test(st.detail) ? [e.t] : [] }, st)),
    }));
    if (visits.length) d.append(zoneView(visits, null, new Set([e.t]), { single: true }));
    if (e.notes) d.append(h("div", { class: "notes" }, h("h3", null, L("Заметки (справочник)", "Notes (reference)")), h("div", { class: "txt" }, e.notes)));
  }

  // ------------------------------------------------------------------ zone view: tabs + map + steps
  function stepClass(st, need) {
    if (st.kind === "portal") return "portal";
    const tags = st.tags || [];
    if (st.optional) return st.optNeeded ? "need opt" : "opt";
    if (tags.some((t) => need.has(t))) return "need";
    if (tags.length) return "have";
    if (st.detail) return "neutral";
    return "travel";
  }
  function zoneView(visits, seed, need, ctx) {
    const wrap = h("div");
    const v = state.view; if (v.zi >= visits.length) v.zi = 0;
    const tabs = h("div", { class: "zonetabs", role: "tablist" });
    visits.forEach((vis, i) => {
      const col = ZONE_COLOUR[vis.zone];
      const cnt = vis.steps.filter((st) => stepClass(st, need) === "need" || stepClass(st, need) === "need opt").length;
      tabs.append(h("button", { class: "zonetab" + (i === v.zi ? " on" : ""), role: "tab", onclick: () => { v.zi = i; v.map = null; v.node = null; renderDetail(); } },
        col ? h("i", { style: "background:" + COLOUR[col].css + (col === "black" ? ";box-shadow:0 0 0 1px #999" : "") }) : h("i", { style: "background:#8c8578" }),
        ZONE_NAME[vis.zone] || vis.head, cnt ? h("span", { class: "n" }, "★" + cnt) : null));
    });
    wrap.append(tabs);
    const vis = visits[v.zi];
    const body = h("div", { class: "zone-body" });
    wrap.append(body);
    if (!vis) return wrap;
    body.append(h("div", { class: "party-text", style: "margin-bottom:8px" }, vis.head));
    // maps involved: the zone's main map first, then sub-maps in order of appearance
    const group = D.groups[vis.zone] || [vis.zone];
    const used = [];
    for (const st of vis.steps) if (st.id) { const m = MAPOF(st.id); if (!used.includes(m)) used.push(m); }
    const mapsList = [group[0]].concat(used.filter((m) => m !== group[0]));
    if (!v.map || !mapsList.includes(v.map)) v.map = mapsList[0];
    const grid = h("div", { class: "zone-grid" });
    const mapcol = h("div", { class: "mapcol" });
    const mt = h("div", { class: "maptabs" });
    mapsList.forEach((m) => mt.append(h("button", { class: "maptab" + (m === v.map ? " on" : "") + (m !== group[0] ? " sub" : ""),
      onclick: () => { v.map = m; v.node = null; renderDetail(); } }, D.maps[m].title)));
    if (mapsList.length > 1) mapcol.append(mt);
    const info = h("div", { class: "nodeinfo" });
    const stepsUl = h("ol", { class: "steps" });
    const mapApi = drawMap(mapcol, v.map, seed, vis, need, {
      onNode: (id) => { v.node = id; showNode(info, id, vis, need, seed); markSteps(); mapApi.select(id); },
      onXlink: (m) => { v.map = m; v.node = null; renderDetail(); },
    });
    grid.append(mapcol);
    const side = h("div");
    vis.steps.forEach((st, i) => {
      const cls = stepClass(st, need);
      const li = h("li", { class: cls, "data-id": st.id || "", onclick: () => {
        if (!st.id) return;
        if (MAPOF(st.id) !== v.map) { v.map = MAPOF(st.id); v.node = st.id; renderDetail(); return; }
        v.node = st.id; showNode(info, st.id, vis, need, seed); markSteps(); mapApi.select(st.id, true);
      }, onmouseenter: () => st.id && mapApi.hover(st.id, true), onmouseleave: () => st.id && mapApi.hover(st.id, false) });
      if (st.lead) li.append(h("div", { class: "lead" }, (st.optNeeded ? L("нужно вам: ", "you need this: ") : L("необязательно: ", "optional: ")) + st.lead));
      if (cls === "portal") {
        li.append(h("span", { class: "no" }, i + 1), h("span", { class: "portalstep" }, "→ ", st.name));
      } else {
        li.append(h("span", { class: "no" }, i + 1), h("span", { class: "sn" }, (st.back ? "↩ " : "") + st.name));
        if (st.id && MAPOF(st.id) !== group[0]) li.append(h("span", { class: "tg", style: "border-color:#5b4b85;color:#c5a6ff" }, D.maps[MAPOF(st.id)].title));
        if (st.detail) li.append(h("div", { class: "sd", html: richText(st.detail) }));
        const tags = st.tags || [];
        if (tags.length) li.append(h("div", null, tags.map((t) => h("span", { class: "tg" + (need.has(t) ? " need" : "") }, need.has(t) ? t : t + L(" · есть", " · have")))));
      }
      stepsUl.append(li);
    });
    if (!vis.steps.length) stepsUl.append(h("li", { class: "travel" }, h("span", { class: "sd" }, ctx.computed ? L("В этой зоне нет выбранных записей: любой путь до обелиска.", "No selected entries in this zone: any route to the obelisk.") : L("Шагов нет.", "No steps."))));
    side.append(stepsUl, info);
    grid.append(side);
    body.append(grid);
    function markSteps() {
      stepsUl.querySelectorAll("li").forEach((li) => li.classList.toggle("sel", !!v.node && li.dataset.id === v.node));
    }
    if (v.node) { showNode(info, v.node, vis, need, seed); markSteps(); mapApi.select(v.node, true); }
    else info.append(h("div", { class: "party-text" }, L("Нажмите на узел карты или на шаг списка, чтобы увидеть событие и нужный ответ.", "Click a map node or a step to see the event and the reply to choose.")));
    return wrap;
  }
  function showNode(info, id, vis, need, seed) {
    info.textContent = "";
    const m = D.maps[MAPOF(id)]; const n = m.nodes[id];
    const meta = [];
    if (n[3] < 100) meta.push(L(`есть на ${n[3]}% карт`, `on ${n[3]}% of maps`));
    if (seed && SEEDDATA[seed].absent.has(id)) meta.push(L("на этом сиде отсутствует", "absent on this seed"));
    if (n[4].includes("q")) meta.push(L("появляется только по условию (квест / вход в подзону)", "appears only with a requirement (quest / sub-zone entry)"));
    if (n[4].includes("d")) meta.push(L("узел из DLC", "DLC node"));
    info.append(h("h3", null, n[0]), h("div", { class: "ni-meta" }, m.title + (meta.length ? " · " + meta.join(" · ") : "")));
    const idxs = []; vis.steps.forEach((st, i) => { if (st.id === id) idxs.push(i); });
    if (!idxs.length) info.append(h("div", { class: "party-text" }, L("Этого узла нет на маршруте.", "This node is not on the route.")));
    for (const i of idxs) {
      const st = vis.steps[i];
      const div = h("div", { class: "ni-step" }, h("b", null, L(`Шаг ${i + 1}. `, `Step ${i + 1}. `)));
      if (st.detail) div.append(h("span", { html: richText(st.detail) })); else div.append(h("span", { class: "party-text" }, L("проход без выбора", "pass through, no choice")));
      if (st.tags && st.tags.length) div.append(h("div", null, st.tags.map((t) => h("span", { class: "tg" + (need.has(t) ? " need" : ""), style: "font-size:11px;padding:0 6px;border:1px solid var(--line2);border-radius:4px;margin-right:3px" }, need.has(t) ? L("для: ", "for: ") + t : t + L(" (уже есть)", " (already have)")))));
      if (st.explained) div.append(h("div", { class: "party-text" }, L("Переход: ", "Transition: ") + st.explained));
      info.append(div);
    }
  }

  // ------------------------------------------------------------------ map drawing
  const UNIT = 62;    // svg units per Unity unit (labels keep a readable size when the map is fitted)
  function drawMap(container, mapId, seed, vis, need, cb) {
    const M = D.maps[mapId];
    const sd = seed ? SEEDDATA[seed] : null;
    const wrap = h("div", { class: "mapwrap" });
    container.append(wrap);
    const showAbsent = drawMap.showAbsent || false;
    const ids = Object.keys(M.nodes);
    const present = (id) => !sd || !sd.absent.has(id);
    const visible = ids.filter((id) => present(id) || showAbsent);
    const P = {}; for (const id of ids) { const n = M.nodes[id]; P[id] = [n[1] * UNIT, -n[2] * UNIT]; }
    // path in this map: ordered steps with their indices
    const stepsHere = []; vis.steps.forEach((st, i) => { if (st.id && MAPOF(st.id) === mapId) stepsHere.push([i, st]); });
    const onPath = new Map(); for (const [i, st] of stepsHere) { if (!onPath.has(st.id)) onPath.set(st.id, []); onPath.get(st.id).push(i); }
    const choiceCls = {};
    for (const [, st] of stepsHere) {
      const c = stepClass(st, need);
      if (c === "need" || c === "need opt") choiceCls[st.id] = "choice";
      else if ((c === "have" || c === "neutral" || c === "opt") && !choiceCls[st.id] && st.detail && /"/.test(st.detail)) choiceCls[st.id] = "choice have";
    }
    // bounds
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const id of visible) { const [x, y] = P[id]; x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    if (!isFinite(x0)) { x0 = y0 = 0; x1 = y1 = 100; }
    const pad = 115; const full = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
    const svg = s("svg", { viewBox: `${full.x} ${full.y} ${full.w} ${full.h}`, role: "img", "aria-label": L("Карта зоны ", "Zone map ") + M.title });
    const defs = s("defs");
    defs.append(s("marker", { id: "ar-" + mapId, viewBox: "0 0 10 10", refX: 5, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, s("path", { d: "M0,1 L9,5 L0,9 z", class: "m-arrow" })));
    defs.append(s("marker", { id: "arp-" + mapId, viewBox: "0 0 10 10", refX: 5, refY: 5, markerWidth: 4.2, markerHeight: 4.2, orient: "auto" }, s("path", { d: "M0,1 L9,5 L0,9 z", class: "m-arrow p" })));
    svg.append(defs);
    const gEdges = s("g"), gPath = s("g"), gNodes = s("g"), gLabels = s("g"), gTop = s("g");
    svg.append(gEdges, gPath, gNodes, gLabels, gTop);
    const R = 10;
    // edges (midpoint arrow shows direction)
    const xlinks = {};
    for (const [a, b, k] of M.edges) {
      if (!M.nodes[a]) continue;
      if (!M.nodes[b]) {   // link into another map (sub-zone): remember for a small label
        const mb = MAPOF(b); if (D.maps[mb] && D.maps[mb].group === M.group && present(a)) (xlinks[a] = xlinks[a] || new Set()).add(mb);
        continue;
      }
      if (!(visible.includes(a) && visible.includes(b))) continue;
      if (sd && sd.closed.has(a + ">" + b)) continue;
      const [ax, ay] = P[a], [bx, by] = P[b];
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const ux = (bx - ax) / len, uy = (by - ay) / len;
      const sx = ax + ux * R, sy = ay + uy * R, ex = bx - ux * R, ey = by - uy * R;
      const mx = (sx + ex) / 2, my = (sy + ey) / 2;
      gEdges.append(s("path", { d: `M${sx},${sy} L${mx},${my} L${ex},${ey}`, class: "m-edge " + k, "marker-mid": `url(#ar-${mapId})`,
        opacity: present(a) && present(b) ? 1 : 0.3 }));
    }
    // sub-zone travel edges (from the plan's travel list) in this map
    for (const [a, b] of D.travel) {
      if (M.nodes[a] && !M.nodes[b] && present(a) && D.maps[MAPOF(b)] && D.maps[MAPOF(b)].group === M.group) (xlinks[a] = xlinks[a] || new Set()).add(MAPOF(b));
    }
    // path polyline segments
    for (let k = 1; k < stepsHere.length; k++) {
      const [ia, sa] = stepsHere[k - 1], [ib, sb] = stepsHere[k];
      if (ib !== ia + 1 && !(vis.steps.slice(ia + 1, ib).every((x) => x.kind === "portal"))) continue; // left the map in between
      if (sa.id === sb.id) continue;
      const [ax, ay] = P[sa.id], [bx, by] = P[sb.id];
      const len = Math.hypot(bx - ax, by - ay) || 1; const ux = (bx - ax) / len, uy = (by - ay) / len;
      const sx = ax + ux * (R + 2), sy = ay + uy * (R + 2), ex = bx - ux * (R + 4), ey = by - uy * (R + 4);
      gPath.append(s("path", { d: `M${sx},${sy} L${(sx + ex) / 2},${(sy + ey) / 2} L${ex},${ey}`, class: "m-path" + (sb.back ? " back" : ""), "marker-mid": `url(#arp-${mapId})`, "marker-end": `url(#arp-${mapId})` }));
    }
    // nodes
    const nodeEls = {};
    for (const id of visible) {
      const n = M.nodes[id]; const [x, y] = P[id];
      let cls = "m-node";
      if (onPath.has(id)) cls += " onpath";
      if (choiceCls[id]) cls += " " + choiceCls[id];
      if (n[3] < 100) cls += " chance";
      if (n[4].includes("q")) cls += " q";
      if (!present(id)) cls += " absent";
      const g = s("g", { class: cls, transform: `translate(${x},${y})`, tabindex: 0, onclick: (ev) => { ev.stopPropagation(); cb.onNode(id); } },
        s("title", { text: n[0] + (n[3] < 100 ? ` (${n[3]}%)` : "") }),
        s("circle", { class: "c", r: onPath.has(id) ? R + 1 : R - 1 }),
        s("circle", { class: "ring", r: R + 6, fill: "none", stroke: "none" }));
      if (onPath.has(id)) {
        const nums = onPath.get(id).map((i) => i + 1).join(",");
        const w = Math.max(16, nums.length * 6.4 + 8);
        g.append(s("rect", { class: "m-badge", x: -w / 2, y: -R - 17, width: w, height: 13, rx: 6.5 }),
          s("text", { class: "m-num", x: 0, y: -R - 7, "text-anchor": "middle", text: nums }));
      }
      if (choiceCls[id] === "choice") g.append(s("path", { d: "M0,-5 L5,0 L0,5 L-5,0 z", fill: "#f0c75e" }));
      nodeEls[id] = g; gNodes.append(g);
    }
    // labels with simple collision avoidance: path nodes first
    const boxes = [];
    for (const id of visible) boxes.push({ x: P[id][0] - R - 2, y: P[id][1] - R - (onPath.has(id) ? 18 : 2), w: 2 * R + 4, h: 2 * R + (onPath.has(id) ? 18 : 4), fixed: true });
    const order = visible.slice().sort((a, b) => (onPath.has(b) - onPath.has(a)) || (!!choiceCls[b] - !!choiceCls[a]));
    const overlaps = (b) => boxes.some((o) => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y);
    for (const id of order) {
      const name = M.nodes[id][0]; const [x, y] = P[id];
      const big = onPath.has(id);
      const w = name.length * (big ? 6.9 : 6.3) + 4, hh = 14;
      const cands = [[x - w / 2, y + R + 3, "middle", x, y + R + 14], [x + R + 4, y - hh / 2, "start", x + R + 5, y + 4],
        [x - R - 4 - w, y - hh / 2, "end", x - R - 5, y + 4], [x - w / 2, y - R - 18 - hh - (big ? 2 : -14), "middle", x, y - R - 8 - (big ? 13 : -2)]];
      let placed = null;
      for (const c of cands) { const b = { x: c[0], y: c[1], w, h: hh }; if (!overlaps(b)) { placed = c; boxes.push(b); break; } }
      if (!placed && !big && !choiceCls[id]) continue;   // drop crowded labels of off-path nodes (hover shows the name)
      if (!placed) { placed = cands[0]; }
      gLabels.append(s("text", { class: "m-label" + (big ? " on" : "") + (choiceCls[id] === "choice" ? " choice" : ""), x: placed[3], y: placed[4], "text-anchor": placed[2], text: name, opacity: present(id) ? 1 : 0.4 }));
    }
    // start / exit flags and sub-zone links
    if (stepsHere.length) {
      const first = stepsHere[0][1].id, last = stepsHere[stepsHere.length - 1][1].id;
      const [fx, fy] = P[first]; gTop.append(s("text", { class: "m-flag start", x: fx - R - 6, y: fy - R - 6, "text-anchor": "end", text: L("СТАРТ", "START") }));
      const [lx, ly] = P[last]; gTop.append(s("text", { class: "m-flag exit", x: lx + R + 6, y: ly - R - 6, text: L("ВЫХОД", "EXIT") }));
    }
    for (const a in xlinks) {
      if (!visible.includes(a)) continue;
      const [x, y] = P[a]; let k = 0;
      for (const mb of xlinks[a]) {
        if (!D.maps[mb]) continue;
        const inRoute = vis.steps.some((st) => st.id && MAPOF(st.id) === mb);
        gTop.append(s("text", { class: "m-xlink", x: x + R + 6, y: y + R + 30 + k * 13, text: "⇢ " + D.maps[mb].title, opacity: inRoute ? 1 : 0.55,
          onclick: (ev) => { ev.stopPropagation(); cb.onXlink(mb); } }));
        k++;
      }
    }
    // controls, legend, pan/zoom
    let vb = { ...full };
    const setVB = () => svg.setAttribute("viewBox", `${vb.x} ${vb.y} ${vb.w} ${vb.h}`);
    const zoom = (f, cx, cy) => {
      const nw = Math.min(full.w * 2.5, Math.max(full.w / 8, vb.w * f)); const k = nw / vb.w;
      cx = cx == null ? vb.x + vb.w / 2 : cx; cy = cy == null ? vb.y + vb.h / 2 : cy;
      vb = { x: cx - (cx - vb.x) * k, y: cy - (cy - vb.y) * k, w: vb.w * k, h: vb.h * k }; setVB();
    };
    const toSvg = (ev) => { const r = svg.getBoundingClientRect(); const sc = Math.max(vb.w / r.width, vb.h / r.height);
      const ox = (r.width * sc - vb.w) / 2, oy = (r.height * sc - vb.h) / 2;
      return [vb.x - ox + (ev.clientX - r.left) * sc, vb.y - oy + (ev.clientY - r.top) * sc, sc]; };
    svg.addEventListener("wheel", (ev) => { ev.preventDefault(); const [x, y] = toSvg(ev); zoom(ev.deltaY > 0 ? 1.15 : 1 / 1.15, x, y); }, { passive: false });
    let drag = null; const pts = new Map();
    svg.addEventListener("pointerdown", (ev) => { if (ev.target.closest(".m-node,.m-xlink")) return; pts.set(ev.pointerId, [ev.clientX, ev.clientY]); svg.setPointerCapture(ev.pointerId); drag = { x: ev.clientX, y: ev.clientY, vb: { ...vb } }; svg.classList.add("drag"); });
    svg.addEventListener("pointermove", (ev) => {
      if (!drag || !pts.has(ev.pointerId)) return;
      if (pts.size === 2) {   // pinch
        const prev = [...pts.values()]; pts.set(ev.pointerId, [ev.clientX, ev.clientY]); const cur = [...pts.values()];
        const d0 = Math.hypot(prev[0][0] - prev[1][0], prev[0][1] - prev[1][1]), d1 = Math.hypot(cur[0][0] - cur[1][0], cur[0][1] - cur[1][1]);
        if (d0 && d1) zoom(d0 / d1); return;
      }
      pts.set(ev.pointerId, [ev.clientX, ev.clientY]);
      const r = svg.getBoundingClientRect(); const sc = Math.max(drag.vb.w / r.width, drag.vb.h / r.height);
      vb = { ...drag.vb, x: drag.vb.x - (ev.clientX - drag.x) * sc, y: drag.vb.y - (ev.clientY - drag.y) * sc }; setVB();
    });
    const end = (ev) => { pts.delete(ev.pointerId); if (!pts.size) { drag = null; svg.classList.remove("drag"); } };
    svg.addEventListener("pointerup", end); svg.addEventListener("pointercancel", end);
    wrap.append(svg);
    wrap.append(h("div", { class: "mapctl" },
      h("button", { title: L("Приблизить", "Zoom in"), onclick: () => zoom(1 / 1.3) }, "+"),
      h("button", { title: L("Отдалить", "Zoom out"), onclick: () => zoom(1.3) }, "−"),
      h("button", { title: L("Вписать", "Fit"), onclick: () => { vb = { ...full }; setVB(); } }, "⤢"),
      h("button", { title: L("К маршруту", "Fit route"), onclick: () => fitPath() }, "◎")));
    if (seed) {
      const cb2 = h("input", { type: "checkbox", checked: showAbsent, onchange: () => { drawMap.showAbsent = cb2.checked; renderDetail(); } });
      wrap.append(h("label", { class: "mapopts" }, cb2, L(" узлы, которых нет на сиде ", " nodes absent on seed ") + seed));
    }
    wrap.append(h("div", { class: "maplegend" },
      h("span", null, h("i", { style: "background:#4a3b16;box-shadow:0 0 0 2px #f0c75e" }), L("выбор для нужной записи", "choice for a needed entry")),
      h("span", null, h("i", { style: "background:#3b3322;box-shadow:0 0 0 2px #d8b25a" }), L("маршрут (номер шага)", "route (step number)")),
      h("span", null, h("i", { style: "background:#2c2f36;box-shadow:0 0 0 2px #8b8f98" }), L("выбор для того, что уже есть", "choice for something you have")),
      h("span", null, h("i", { style: "background:#2a303a;box-shadow:0 0 0 1.5px #6c7584" }), L("узел", "node")),
      h("span", null, L("пунктир — по условию / не на каждом сиде", "dashed: conditional / not on every seed"))));
    function fitPath() {
      const ids2 = stepsHere.map(([, st]) => st.id); if (!ids2.length) return;
      let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
      for (const id of ids2) { a = Math.min(a, P[id][0]); b = Math.min(b, P[id][1]); c = Math.max(c, P[id][0]); d = Math.max(d, P[id][1]); }
      vb = { x: a - pad, y: b - pad, w: c - a + 2 * pad, h: d - b + 2 * pad }; setVB();
    }
    if (window.innerWidth < 760 && stepsHere.length) fitPath();   // phones: start on the route
    let selId = null;
    return {
      svg, nodeCount: visible.length, pathCount: stepsHere.length,
      select(id, center) {
        if (selId && nodeEls[selId]) nodeEls[selId].classList.remove("sel");
        selId = id; if (nodeEls[id]) nodeEls[id].classList.add("sel");
        if (center && P[id]) { const [x, y] = P[id]; if (x < vb.x || x > vb.x + vb.w || y < vb.y || y > vb.y + vb.h) { vb.x = x - vb.w / 2; vb.y = y - vb.h / 2; setVB(); } }
      },
      hover(id, on) { if (nodeEls[id]) nodeEls[id].querySelector("circle.c").style.stroke = on ? "#fff" : ""; },
    };
  }

  // ------------------------------------------------------------------ text export
  function runText(it, full) {
    const r = RUN[it.num]; const need = new Set(it.need); const T = [];
    T.push(`**AtO 1.8 · ${runTitle(it)}**`);
    T.push(r.short ? `Adventure: ${r.adventure}` : `Portals: ${r.portalsRaw}`);
    T.push(`Seed: ${r.seed || r.seedRaw || "any"}`);
    T.push(`Party: ${r.party}`);
    T.push(`${L("Нужно", "Needed")}: ${it.need.join(", ") || "—"}${it.extra.length ? "  ·  " + L("уже есть", "already have") + ": " + it.extra.join(", ") : ""}`);
    if (it.reasons && it.reasons.length) T.push(`${L("Зачем", "Why")}: ${it.reasons.join("; ")}`);
    T.push("");
    if (full) {
      T.push("Route:");
      r.route.forEach((b) => T.push("- " + b));
      T.push(""); T.push("Notes: " + r.notes);
    } else {
      for (const v of r.visits) {
        T.push(`__${v.head}__: ` + v.steps.map((st) => (st.kind === "portal" ? st.name : (stepClass(st, need).startsWith("need") ? "★" : "") + st.name)).join(" → "));
        for (const st of v.steps) if (stepClass(st, need).startsWith("need") && st.detail) T.push(`  ★ ${st.name}: ${st.detail}`);
      }
    }
    return T.join("\n");
  }
  function computedText(it) {
    const T = [];
    T.push(`**AtO 1.8 · ${runTitle(it)} (${L("рассчитан по правилам игры, вживую не пройден", "computed from the game rules, not play-tested")})**`);
    T.push(`Portals: ` + [it.frame.z2, it.frame.z3, it.frame.fin].map((z) => `${ZONE_COLOUR[z]} (${ZONE_NAME[z]})`).join(" → "));
    T.push(`Seed: ${it.frame.seed}`);
    T.push(`Party: ${(it.sim.heroes || []).join(", ") || "any"}`);
    T.push(`${L("Нужно", "Needed")}: ${it.need.join(", ")}`); T.push("");
    for (const v of computedVisits(it)) {
      T.push(`__${v.head}__: ` + v.steps.map((st) => (st.tags.length ? "★" : "") + st.name).join(" → "));
      for (const st of v.steps) if (st.tags.length && st.detail) T.push(`  ★ ${st.name}: ${st.detail}`);
    }
    return T.join("\n");
  }
  function entryText(e) {
    return [`**${e.t}** — ${e.typeline}`, ...e.route.map((b) => "- " + b), e.seed ? "Seed: " + e.seed : "", e.hero ? "Hero: " + e.hero : "", e.notes ? "Notes: " + e.notes : ""].filter(Boolean).join("\n");
  }
  function printText(text) {
    let pa = $("#printArea"); if (!pa) { pa = h("pre", { id: "printArea" }); document.body.append(pa); }
    pa.textContent = text.replace(/\*\*|__/g, "");
    window.print();
  }

  // ------------------------------------------------------------------ help
  function renderHelp() {
    const b = $("#helpBox"); b.textContent = "";
    const items = LANG === "ru" ? [
      "Слева отметьте достижения и питомцев, которых у вас ещё нет (при первом открытии отмечено всё). Название записи открывает её собственный маршрут из справочника.",
      "Забеги считаются по правилам игры: симулятор знает узлы, связи, события, ответы, требования и сид. Планировщик укладывает нужные записи в как можно меньше забегов и проверяет каждый забег симулятором. Пока он считает, показаны проверенные забеги плана.",
      "«Проверенный забег плана» — один из 18 забегов, пройденных по узлам вручную. «Рассчитан по правилам игры» — забег, который собрал и проверил симулятор: бои считаются выигранными, броски — успешными (риски перечислены). Лимит поиска и случайные сиды настраиваются над списком.",
      "Откройте забег: порталы, сид (хост вводит его в выборе героев, «modify seed»), отряд, маршрут по зонам. Жёлтым выделены шаги для нужных записей, серым — для того, что уже есть.",
      "На карте зоны: номер над узлом — шаг маршрута, ромб — здесь нужно выбрать ответ. Колесо мыши или два пальца — масштаб, перетаскивание — сдвиг, ◎ — показать маршрут. Подзоны открываются вкладками над картой.",
      "«Поделиться выбором» даёт короткий код или ссылку для друзей; «Копировать кратко» — текст забега для Discord.",
      "В «Открытые герои» отметьте, кто уже открыт: забег, который открывает героя, ставится перед забегами, где этот герой обязателен.",
      "Сид вводит хост в выборе героев («modify seed»). Он работает до NG+6: начиная с NG+7 игра сама назначает случайный сид, и маршруты по сиду не воспроизводятся.",
    ] : [
      "Tick on the left the achievements and pets you still need (everything is ticked on the first visit). Click an entry name to see its own route from the reference.",
      "Runs are computed from the game rules: the simulator knows the nodes, links, events, replies, requirements and the seed. The planner fits the needed entries into as few runs as it can and checks every run with the simulator. While it searches, the verified plan runs are shown.",
      "\u201cVerified plan run\u201d marks one of the 18 runs checked node by node by hand. \u201cComputed from the game rules\u201d marks a run the simulator assembled and checked: fights count as won and rolls as successful (the risks are listed). The search limit and extra random seeds are set above the list.",
      "Open a run: portals, seed (the host types it in hero selection, \u201cmodify seed\u201d), party, route per zone. Yellow steps serve entries you need, grey ones serve entries you already have.",
      "On a zone map the number above a node is the route step, a diamond marks a node where a reply must be chosen. Mouse wheel or pinch zooms, drag pans, \u25ce fits the route. Sub-zones open as tabs above the map.",
      "\u201cShare selection\u201d gives a short code or link for friends; \u201cCopy short\u201d gives a run summary for Discord.",
      "Under \u201cUnlocked heroes\u201d mark who you already have: a run that unlocks a hero is placed before runs that require that hero.",
      "The host types the seed in hero selection (“modify seed”). It works up to NG+6: from NG+7 the game assigns a random seed itself, so seed-based routes cannot be reproduced.",
    ];
    b.append(h("h2", null, L("Как пользоваться", "How to use")), h("ol", null, items.map((x) => h("li", null, x))),
      h("p", null, L("Важно из плана (оригинал на английском):", "Important, from the plan:")),
      h("div", { class: "eng", html: richText("Important: " + D.header.warning.replace(/\*\*/g, "")) }),
      h("div", { class: "eng", html: richText(D.header.rolls) }),
      h("div", { class: "eng", html: richText(D.header.dlcs) }),
      h("p", null, L(`Данные для версии игры ${D.version}, собраны ${D.built}. Карты — схема, нарисованная по координатам узлов из данных игры.`,
        `Data for game version ${D.version}, built ${D.built}. Maps are schematics drawn from the node coordinates in the game data.`)));
  }
  function runTitle(it) {
    if (it.kind !== "verified") return L("Расчётный забег ", "Computed run ") + it.label;
    const r = RUN[it.num];
    return (L("Забег ", "Run ") + r.num) + (r.short ? L(" · короткое приключение", " · short adventure") : "");
  }
  function applyStatic() {
    document.documentElement.lang = LANG;
    const set = (sel, ru, en, attr) => { const el = $(sel); if (!el) return; if (attr) el.setAttribute(attr, L(ru, en)); else el.textContent = L(ru, en); };
    set("#tTitle", "Планировщик забегов", "Run planner");
    set("#tSub", "Across the Obelisk 1.8 · достижения карты и питомцы", "Across the Obelisk 1.8 · map achievements and pets");
    set("#btnHelp", "Как пользоваться", "How to use");
    set("#btnShare", "Поделиться выбором", "Share selection");
    set("#btnLang", "English", "Русский");
    set("#btnLang", "Switch to English", "Переключить на русский", "title");
    set("#tNeed", "Что ещё нужно", "Still needed");
    set("#search", "Поиск: название, описание, зона…", "Search: name, description, zone…", "placeholder");
    const chips = { all: ["Все", "All"], ach: ["Достижения", "Achievements"], pet: ["Питомцы", "Pets"], sel: ["Только отмеченные", "Ticked only"] };
    document.querySelectorAll("#kindFilter .chip").forEach((c) => (c.textContent = L(...chips[c.dataset.k])));
    set("#selAll", "Выбрать всё", "Select all"); set("#selNone", "Очистить", "Clear"); set("#selInv", "Инвертировать", "Invert");
    set("#tHeroes", "Открытые герои", "Unlocked heroes");
    set("#tSettings", "Настройки забега", "Run settings");
    set("#tHeroHint", "Влияет на порядок забегов: забег, который открывает героя, идёт раньше забегов, где этот герой обязателен. Отметьте тех, кто у вас уже открыт.",
      "Affects the run order: a run that unlocks a hero comes before the runs that require that hero. Tick the heroes you already have.");
    set("#heroAuto", "Определить по чек-листу", "Derive from the checklist");
    set("#tModeTitle", "Забеги по правилам игры", "Runs from the game rules");
    set("#tRand", "ещё случайных сидов", "extra random seeds");
    set("#tBudget", "лимит поиска, с", "search limit, s");
    set("#shareTitle", "Поделиться выбором", "Share selection");
    set("#tShareP", "Код содержит отмеченные записи и открытых героев. Отправьте друзьям код или ссылку целиком.", "The code holds the ticked entries and unlocked heroes. Send the code or the whole link to your friends.");
    set("#lCode", "Код", "Code"); set("#lUrl", "Ссылка", "Link"); set("#lImport", "Вставить код или ссылку друга", "Paste a friend's code or link");
    set("#copyCode", "Копировать код", "Copy code"); set("#copyUrl", "Копировать ссылку", "Copy link");
    set("#doImport", "Загрузить", "Load"); set("#closeShare", "Закрыть", "Close");
    set("#fDisc", "Неофициальный фанатский инструмент, не связан с Dreamsite Games и Paradox Interactive и не одобрен ими. Across the Obelisk и связанные названия принадлежат их владельцам.",
      "Unofficial fan-made tool, not affiliated with or endorsed by Dreamsite Games or Paradox Interactive. Across the Obelisk and related names belong to their owners.");
    set("#fData", `Данные для версии игры ${D.version}. Маршруты получены из данных игры (data mining); не все пройдены вживую. Сборка ${D.built}.`,
      `Data for game version ${D.version}. Routes come from data mining of the game files and were not all play-tested. Built ${D.built}.`);
    document.title = L("Across the Obelisk 1.8 — планировщик забегов за достижениями", "Across the Obelisk 1.8 — achievement run planner");
  }
  // ------------------------------------------------------------------ wiring
  function changed() { save(); renderChecklist(); renderHeroes(); renderSettings(); renderPlan(); renderDetail(); }
  function openShare() {
    const code = encodeState(state.sel, heroUnlocked);
    $("#shareCode").value = code; $("#shareUrl").value = shareUrl(code); $("#importMsg").textContent = "";
    $("#shareModal").hidden = false;
  }
  function applyImport(text) {
    const r = decodeState(text);
    state.sel = r.sel; state.heroOv = r.heroes; changed();
    return r;
  }
  function init() {
    loadState();
    if (location.hash.startsWith("#s=")) {
      try { applyImport(location.hash); toast(L("Выбор загружен из ссылки", "Selection loaded from the link")); } catch (e) { toast(L("Ссылка не распознана", "Link not recognised")); }
      history.replaceState(null, "", location.href.split("#")[0]);
    }
    $("#search").addEventListener("input", (ev) => { state.search = ev.target.value; renderChecklist(); });
    $("#kindFilter").addEventListener("click", (ev) => {
      const b = ev.target.closest("button"); if (!b) return;
      state.kind = b.dataset.k; document.querySelectorAll("#kindFilter .chip").forEach((x) => x.classList.toggle("on", x === b)); renderChecklist();
    });
    const visibleTitles = () => [...document.querySelectorAll("#entryList input[type=checkbox]")].map((x) => x.getAttribute("aria-label"));
    $("#selAll").onclick = () => { visibleTitles().forEach((t) => state.sel.add(t)); changed(); };
    $("#selNone").onclick = () => { visibleTitles().forEach((t) => state.sel.delete(t)); changed(); };
    $("#selInv").onclick = () => { visibleTitles().forEach((t) => (state.sel.has(t) ? state.sel.delete(t) : state.sel.add(t))); changed(); };
    $("#heroAuto").onclick = () => { state.heroOv = {}; changed(); };
    $("#optRand").value = String(state.randSeeds || 0);
    $("#optBudget").value = String(state.budget || 8);
    $("#optRand").onchange = () => { state.randSeeds = +$("#optRand").value; changed(); };
    $("#optBudget").onchange = () => { state.budget = +$("#optBudget").value; changed(); };
    $("#btnHelp").onclick = () => { const b = $("#helpBox"); b.hidden = !b.hidden; };
    $("#btnShare").onclick = openShare;
    $("#closeShare").onclick = () => ($("#shareModal").hidden = true);
    $("#shareModal").addEventListener("click", (ev) => { if (ev.target.id === "shareModal") $("#shareModal").hidden = true; });
    $("#copyCode").onclick = () => copyText($("#shareCode").value);
    $("#copyUrl").onclick = () => copyText($("#shareUrl").value);
    $("#doImport").onclick = () => {
      try { const r = applyImport($("#importCode").value); $("#importMsg").textContent = L(`Загружено: ${r.sel.size} записей.`, `Loaded: ${r.sel.size} entries.`); $("#importMsg").style.color = "var(--ok)"; openShare(); }
      catch (e) { $("#importMsg").textContent = e.message; $("#importMsg").style.color = "var(--danger)"; }
    };
    const qlang = location.search.match(/[?&]lang=(ru|en)/); if (qlang) LANG = qlang[1];
    applyStatic(); renderHelp();
    $("#btnLang").onclick = () => {
      LANG = LANG === "ru" ? "en" : "ru";
      try { localStorage.setItem(LANG_KEY, LANG); } catch (e) { /* ignore */ }
      applyStatic(); renderHelp(); changed();
    };
    if (!safeGet()) $("#helpBox").hidden = false;
    changed();
    const P = PLAN; if (P.items.length && !state.view) openView({ type: P.items[0].kind === "verified" ? "run" : "computed", id: itemKey(P.items[0]) });
    if (/[?&]selftest=1/.test(location.search)) selftest();
    if (/[?&]view=/.test(location.search)) {
      const m = location.search.match(/view=([^&]+)/)[1].split(":");
      const zi = +(m[2] || 0); const map = m[3] || null;
      if (m[0] === "run") openView({ type: "run", id: "v" + m[1] });
      if (m[0] === "entry") openView({ type: "entry", id: decodeURIComponent(m[1]) });
      if (m[0] === "computed") { state.pendingView = { type: "computed", id: "c" + (m[1] || 1), zi: +(m[2] || 0), map: m[3] || null }; }
      if (state.view) { state.view.zi = zi; state.view.map = map; renderDetail(); }
      if (/node=/.test(location.search) && state.view) { state.view.node = location.search.match(/node=([^&]+)/)[1]; renderDetail(); }
      if (/solo=1/.test(location.search)) document.body.classList.add("solo");   // screenshot/test aid: detail only
      if (/help=1/.test(location.search)) $("#helpBox").hidden = false; else if (/help=0/.test(location.search)) $("#helpBox").hidden = true;
    }
  }
  function safeGet() { try { return localStorage.getItem(LS_KEY + "-seen") || (localStorage.setItem(LS_KEY + "-seen", "1"), null); } catch (e) { return "x"; } }

  // ------------------------------------------------------------------ self-test (?selftest=1)
  function selftest() {
    const out = []; let fails = 0;
    const ok = (cond, msg) => { out.push((cond ? "PASS " : "FAIL ") + msg); if (!cond) fails++; };
    const allUnlocked = () => true;
    const all = new Set(ENTRIES.map((e) => e.t));
    // 1. all entries -> the 18 verified runs
    const pa = planVerified(all, allUnlocked);
    ok(pa.runs.length === 18 && pa.runs.map((r) => r.num).sort((a, b) => a - b).join() === Array.from({ length: 18 }, (_, i) => i + 1).join(), "select all -> 18 verified runs");
    const pd = planVerified(all, (x) => heroDefaultFor(all, x));
    const pos = Object.fromEntries(pd.runs.map((r, i) => [r.num, i]));
    let ordOk = true;
    for (const hero in D.header.deps) for (const n of D.header.deps[hero].needRuns) if (pos[D.header.deps[hero].unlockRun] > pos[n]) ordOk = false;
    ok(ordOk && pd.runs.length === 18, "select all, nothing unlocked -> unlock runs ordered before the runs that need the hero");
    // 2. each run's entries -> exactly that run
    for (const r of D.runs) {
      const p = planVerified(new Set(r.gets), allUnlocked);
      ok(p.runs.length === 1 && p.runs[0].num === r.num && p.runs[0].need.length === r.gets.length, `entries of run ${r.num} -> run ${r.num} only`);
    }
    // every entry belongs to exactly one run
    const cnt = {}; D.runs.forEach((r) => r.gets.forEach((t) => (cnt[t] = (cnt[t] || 0) + 1)));
    ok(ENTRIES.every((e) => cnt[e.t] === 1), "every entry in exactly one verified run");
    // 3. export/import round trip
    let rt = true; let rng = 12345; const rnd = () => ((rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let k = 0; k < 200; k++) {
      const sel = new Set(ENTRIES.filter(() => rnd() < 0.4).map((e) => e.t));
      const hs = {}; D.heroes.forEach((x) => (hs[x] = rnd() < 0.5));
      const code = encodeState(sel, (x) => hs[x]);
      const back = decodeState(code); const back2 = decodeState(shareUrl(code));
      if ([...sel].sort().join() !== [...back.sel].sort().join() || D.heroes.some((x) => back.heroes[x] !== hs[x]) || [...back2.sel].sort().join() !== [...sel].sort().join()) rt = false;
    }
    const codeAll = encodeState(all, allUnlocked);
    ok(rt, `selection round-trips through export/import (200 random selections; code length ${codeAll.length})`);
    // 4. every run renders every zone and every map without errors
    const saveView = state.view; let mapsDrawn = 0, mapErr = 0, pathMiss = 0;
    const host = h("div", { style: "position:absolute;left:-5000px;width:1200px" }); document.body.append(host);
    for (const r of D.runs) {
      const need = new Set(r.gets);
      r.visits.forEach((vis, zi) => {
        const group = D.groups[vis.zone] || [vis.zone];
        const maps = new Set([group[0]]); vis.steps.forEach((st) => st.id && maps.add(MAPOF(st.id)));
        for (const m of maps) {
          try {
            state.view = { type: "run", id: "v" + r.num, zi, map: m };
            const c = h("div"); host.append(c);
            const api = drawMap(c, m, r.seed, vis, need, { onNode() {}, onXlink() {} });
            mapsDrawn++;
            const want = vis.steps.filter((st) => st.id && MAPOF(st.id) === m).length;
            if (api.pathCount !== want || !api.nodeCount) pathMiss++;
            const drawnPath = c.querySelectorAll(".m-node.onpath").length;
            const uniq = new Set(vis.steps.filter((st) => st.id && MAPOF(st.id) === m).map((st) => st.id)).size;
            if (drawnPath !== uniq) { pathMiss++; out.push(`  run ${r.num} ${m}: path nodes drawn ${drawnPath} of ${uniq}`); }
            c.remove();
          } catch (e) { mapErr++; out.push(`  error run ${r.num} zone ${vis.zone} map ${m}: ${e.message}`); }
        }
      });
      try { state.view = { type: "run", id: "v" + r.num, zi: 0 }; const d = h("div"); host.append(d); renderRun(d, { kind: "verified", num: r.num, need: r.gets, extra: [], reasons: [] }); d.remove(); }
      catch (e) { mapErr++; out.push(`  error rendering run ${r.num}: ${e.message}`); }
    }
    ok(mapErr === 0 && pathMiss === 0, `every run renders a map for every zone/sub-zone: ${mapsDrawn} maps, ${mapErr} errors, ${pathMiss} path mismatches`);
    // every route node exists on the run's seed and is drawn
    let absent = 0; D.runs.forEach((r) => r.seed && r.visits.forEach((v) => v.steps.forEach((st) => { if (st.id && SEEDDATA[r.seed].absent.has(st.id)) absent++; })));
    ok(absent === 0, "every route node exists on its run's seed");
    // 5. single-entry views
    let entErr = 0; for (const e of ENTRIES) { try { state.view = { type: "entry", id: e.t, zi: 0 }; const d = h("div"); host.append(d); renderEntry(d, e); d.remove(); } catch (err) { entErr++; out.push(`  entry ${e.t}: ${err.message}`); } }
    ok(entErr === 0, "every entry's single view renders");
    // 6. rules engine + planner (window.ATO_ENGINE / ATO_PLANNER, synchronous here)
    const EN = window.ATO_ENGINE, PL = window.ATO_PLANNER;
    let repErr = 0, repMiss = 0, repSteps = 0;
    for (const r of D.runs) {
      const res = EN.simulateFixed({ seed: r.seed || "UK6XE5E", heroes: r.req, forbid: r.forb, visits: r.visits });
      repSteps += r.visits.reduce((n, v) => n + v.steps.filter((x) => x.kind !== "portal").length, 0);
      repErr += res.errors.length; repMiss += r.gets.filter((t) => !res.obtained[t]).length;
    }
    ok(repMiss === 0 && repErr <= 1, `simulator replays the 18 verified runs: ${repSteps} steps, ${repErr} step error(s) (known: run 17 omits the nodes between Golden Pavilion and Sanctuary Peak), ${repMiss} missing entries`);
    const bad = [["Untrustworthy", "Belphyor"], ["Trustworthy", "Malukah"], ["Untrustworthy", "Flamy"], ["Trustworthy", "Dark offerings"]];
    let badOk = true;
    for (const [a, b] of bad) for (const fa of PL.framesFor(a, ["UK6XE5E", "4XMVS7M"]).slice(0, 40)) for (let vb = 0; vb < PL.VAR[b].length; vb++) if (PL.buildRun(fa.frame, [{ t: a, v: fa.v }, { t: b, v: vb }], [], [])) badOk = false;
    ok(badOk, "known false combinations are rejected (Untrustworthy/Trustworthy with Belphyor, Malukah, Flamy, Dark offerings)");
    const t1 = performance.now();
    const pa2 = PL.plan(new Set(["Ancient History", "Betty", "Air rats", "Mimy"]), { budgetMs: 4000 });
    let pOk = pa2.items.reduce((n, it) => n + it.need.length, 0) === 4;
    for (const it of pa2.items.filter((x) => x.kind === "computed")) {
      const re = EN.simulateFixed({ seed: it.frame.seed, heroes: it.sim.heroes, visits: it.visits });
      if (re.errors.length || !it.need.every((t) => re.obtained[t])) pOk = false;
      try { state.view = { type: "computed", id: "x", zi: 0 }; const d0 = h("div"); host.append(d0); renderComputed(d0, Object.assign({ label: "x" }, it)); if (!d0.querySelector(".m-node.onpath")) pOk = false; d0.remove(); }
      catch (e) { pOk = false; out.push("  render computed: " + e.message); }
    }
    ok(pOk, `planner: 4 entries from 4 different verified runs -> ${pa2.items.length} run(s) (${pa2.items.filter((x) => x.kind === "computed").length} computed, each replayed by the simulator and rendered) in ${Math.round(performance.now() - t1)} ms`);
    let oneOk = true;
    for (const r of D.runs.slice(0, 6)) { const p1 = PL.plan(new Set(r.gets), { budgetMs: 3000 }); if (p1.items.length !== 1) { oneOk = false; out.push(`  run ${r.num} entries -> ${p1.items.length} runs`); } }
    ok(oneOk, "planner: the entries of a verified run give one run (runs 1-6)");
    state.view = saveView; host.remove(); computePlan();
    out.unshift(fails ? `SELFTEST: ${fails} FAILED` : "SELFTEST: ALL PASSED");
    const pre = $("#selftest"); pre.hidden = false; pre.textContent = out.join("\n");
    document.title = fails ? "SELFTEST FAIL" : "SELFTEST PASS";
  }
  function heroDefaultFor(sel, hero) { if (HERO_ENTRY.has(hero)) return !sel.has(hero); if (hero === "Yogger") return false; return true; }

  window.ATO_APP = { planVerified, encodeState, decodeState, computePlan };
  init();
})();
