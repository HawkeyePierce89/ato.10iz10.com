/* Across the Obelisk 1.8 — game-rules engine: seed logic, node assignment and a route simulator.
   Data: window.ATO_RULES (rules.js, compiled from the game data by build/rules_export.py).
   Ported from the decompiled game code (AtOManager.AssignSingleGameNode, MapManager.CanTravelToThisNode,
   EventManager reply validators / Finish, MapManager.CloseEventFromEvent, MatchManager boss kills). */
window.ATO_ENGINE_FACTORY = function (window) {
  "use strict";
  const R = window.ATO_RULES;

  // ------------------------------------------------------------------ hash + Unity RNG
  /** Functions.GetDeterministicHashCode (int32 arithmetic). */
  function detHash(s) {
    let a = 352654597, b = a;
    for (let i = 0; i < s.length; i += 2) {
      a = (((a << 5) + a) | 0) ^ s.charCodeAt(i);
      if (i === s.length - 1) break;
      b = (((b << 5) + b) | 0) ^ s.charCodeAt(i + 1);
    }
    return (a + Math.imul(b, 1566083941)) | 0;
  }
  /** UnityEngine.Random: Xorshift128 seeded like InitState. */
  function URand(seed) {
    const s0 = seed >>> 0;
    const s1 = (Math.imul(s0, 0x6C078965) + 1) >>> 0;
    const s2 = (Math.imul(s1, 0x6C078965) + 1) >>> 0;
    const s3 = (Math.imul(s2, 0x6C078965) + 1) >>> 0;
    this.s = [s0, s1, s2, s3];
  }
  URand.prototype.next = function () {
    const [x, y, z, w] = this.s;
    const t = (x ^ (x << 11)) >>> 0;
    const nw = (w ^ (w >>> 19) ^ (t ^ (t >>> 8))) >>> 0;
    this.s = [y, z, w, nw];
    return nw;
  };
  URand.prototype.range = function (a, b) {
    if (b > a) return a + (this.next() % (b - a));
    if (b < a) return a - (this.next() % (a - b));
    return a;
  };

  // ------------------------------------------------------------------ node assignment
  /** AtOManager.AssignSingleGameNode. ctx = {held:Set(reqId), team:Set(subclass), owned:Set(sku)|null}.
      Returns {k:'absent'|'town'|'dest'|'event'|'combat'|'none', id}. owned null = every DLC owned.
      A node whose DLC nobody owns is removed (the data has no fallback event/fight for these nodes).
      The White Lion's hidden "Trail's end" is handled by the simulator (it depends on the path walked). */
  function assign(seed, nid, ctx) {
    const n = R.nodes[nid];
    if (!n) return { k: "absent" };
    const exists = n.dis && ctx.team.has(n.dis) ? 0 : n.x;
    const rnd = new URand(detHash(nid + seed + "AssignSingleGameNode"));
    if (rnd.range(0, 100) >= exists) return { k: "absent" };
    if (n.sku && ctx.owned && !ctx.owned.has(n.sku)) return { k: "absent", why: "DLC " + n.sku };
    let evOk = true, cbOk = true;
    if (n.e.length && n.c.length) {
      if (rnd.range(0, 100) < n.cp) evOk = false; else cbOk = false;
    }
    if (n.town) return { k: "town" };
    if (n.dest) return { k: "dest" };
    if (evOk && n.e.length) {
      const cand = [];
      n.e.forEach((e, i) => {
        if (!e[0]) return;
        const ev = R.events[e[0]];
        if (!ev) return;
        let ok = !ev.req || ctx.held.has(ev.req);
        if (ev.cls && !ctx.team.has(ev.cls)) ok = false;
        if (ok && !cand.some((c) => c.id === e[0])) cand.push({ id: e[0], p: e[1], pct: e[2], i });
      });
      if (!cand.length) return { k: "absent", why: "no event qualifies" };
      cand.sort((a, b) => a.p - b.p);   // stable, like OrderBy
      let j = 1;
      while (j < cand.length && cand[j].p === cand[0].p) j++;
      if (j === 1) return { k: "event", id: cand[0].id };
      let text = "";
      if (n.pctOk) {
        const r = rnd.range(0, 100); let acc = 0;
        for (let q = 0; q < j; q++) { acc += cand[q].pct; if (r < acc) { text = cand[q].id; break; } }
      }
      if (!text) text = cand[rnd.range(0, j)].id;
      return { k: "event", id: text };
    }
    if (cbOk && n.c.length) return { k: "combat", id: n.c[0] };
    return { k: "none" };
  }

  // ------------------------------------------------------------------ goals index
  const GOAL = { reply: {}, combat: {}, loot: {}, item: {} };
  for (const t in R.goals) {
    for (const g of R.goals[t].g) {
      let key, tab;
      if (g.k === "a" || g.k === "cls") { tab = GOAL.reply; key = g.ev + "#" + g.r + "#" + g.o; }
      else if (g.k === "item") { tab = GOAL.item; key = g.ev + "#" + g.r + "#" + g.o; }
      else if (g.k === "boss") { tab = GOAL.combat; key = g.c; }
      else if (g.k === "loot") { tab = GOAL.loot; key = g.lt; }
      (tab[key] = tab[key] || []).push({ t, g });
    }
  }
  // requirements every party holds at the start (EventRequirementData.assignToPlayerAtBegin);
  // "_demo" is the demo build's end marker and is not given in the full game (special case).
  const BEGIN = Object.keys(R.reqs).filter((k) => R.reqs[k].begin && k !== "_demo");

  // ------------------------------------------------------------------ text matching
  const alnum = (s) => String(s || "").toLowerCase().replace(/<[^>]+>/g, "").normalize("NFD").replace(/[^a-z0-9]/g, "");
  const norm = (s) => String(s || "").toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  function textMatches(reply, quoted) {
    if (alnum(reply) && alnum(reply) === alnum(quoted)) return true;
    const a = norm(reply).replace(/[.!?]+$/, ""), q0 = norm(quoted);
    const trunc = /(\.\.\.|…)$/.test(q0);
    const q = q0.replace(/(\.\.\.|…)$/, "").replace(/[.!?]+$/, "").trim();
    if (!q) return false;
    return a === q || (trunc && a.startsWith(q)) || (q.length > 25 && a.startsWith(q));
  }
  /** Split a route step's bracket text into choice blocks: [{title|null, quotes:[...]}] in text order. */
  function parseChoices(detail) {
    const out = [];
    if (!detail) return out;
    const re = /event "([^"]+)"/g;
    const marks = []; let m;
    while ((m = re.exec(detail))) marks.push({ at: m.index, end: re.lastIndex, title: m[1] });
    const quotes = (s) => {
      const q = []; const r2 = /"([^"]+)"/g; let x;
      while ((x = r2.exec(s))) q.push(x[1]);
      return q;
    };
    const head = detail.slice(0, marks.length ? marks[0].at : detail.length);
    const hq = quotes(head);
    if (hq.length) out.push({ title: null, quotes: hq });
    marks.forEach((mk, i) => {
      const seg = detail.slice(mk.end, i + 1 < marks.length ? marks[i + 1].at : detail.length);
      out.push({ title: mk.title, quotes: quotes(seg) });
    });
    return out;
  }

  // ------------------------------------------------------------------ simulator
  // ------------------------------------------------------------------ heroes, reply templates
  const reqName = (id) => (R.reqs[id] ? R.reqs[id].n : id);
  const HERO_OF = {}; for (const h in R.heroClass) HERO_OF[R.heroClass[h]] = h;
  const heroOf = (cls) => HERO_OF[cls] || (R.sub[cls] && R.sub[cls].h) || cls;
  /** Main playable subclasses (the ones class templates expand to). */
  const MAIN = Object.keys(R.sub).filter((c) => R.sub[c].main);
  const MAIN_HEROES = [...new Set(MAIN.map((c) => heroOf(c)))];
  const OUTS = ["ss", "ssc", "fl", "flc"];
  /** 1 if the hero needs a DLC to be picked (HeroSelection.SetDlcBlock). */
  const heroSku = (cls) => (cls && R.sub[cls] && R.sub[cls].sku ? 1 : 0);
  // neutral base-game fillers, tried first when any hero of a group will do
  const PREF = ["Mercenary", "Ranger", "Elementalist", "Cleric"];
  const prefRank = (cls) => { const i = PREF.indexOf(cls); return i < 0 ? 9 : i; };
  /** Plain-language roll kind (EventManager / RollManager / CharRollData). */
  function rollKind(roll) {
    const cmp = roll.m ? "≤" : "≥";
    const ct = roll.card ? R.cardTypes[roll.card] : null;
    if (roll.tg === 1) return { kind: "competition", text: "competition: every hero draws, the highest result wins, ties draw again" };
    if (roll.tg === 3) return { kind: "character", text: ct ? `the hero draws one card: success on a ${ct} card (any cost)` : `the hero draws one card: success if its cost is ${cmp} ${roll.n}` };
    if (roll.tg === 0) return { kind: "single", text: ct ? `each hero draws one card: success on a ${ct} card` : `each hero draws one card: success for a hero whose card costs ${cmp} ${roll.n}` };
    return { kind: "group", text: ct ? `group: success on a ${ct} card` : `group: the costs of all drawn cards are summed, success if the total is ${cmp} ${roll.n}` +
      (roll.cr !== -1 ? `, critical success at ${cmp} ${roll.cr}` : "") + (roll.cf !== -1 ? `, critical failure at ${roll.m ? "≥" : "≤"} ${roll.cf}` : "") };
  }
  const EXP = {};
  /** EventData.Init: replies with a class template (repeatForAll*) become one copy per main subclass whose
      primary or secondary class matches, except subclasses that already have an explicit reply in the event.
      Every variant keeps the original reply index `ri`. */
  function expand(eid) {
    if (EXP[eid]) return EXP[eid];
    const ev = R.events[eid];
    const explicit = new Set(ev.r.filter((r) => r.cls).map((r) => r.cls));
    const out = [];
    ev.r.forEach((r, i) => {
      if (!r.tpl) { out.push(Object.assign({ ri: i }, r)); return; }
      for (const c of MAIN) {
        if (explicit.has(c)) continue;
        const sc = R.sub[c];
        if (r.tpl.includes("all") || r.tpl.includes(sc.c1) || r.tpl.includes(sc.c2)) out.push(Object.assign({ ri: i, fromTpl: 1 }, r, { cls: c }));
      }
    });
    return (EXP[eid] = out);
  }

  /** Where a reply text is quoted in a step's bracket text: position or -1. Long replies are found as a
      substring (robust against nested quotes and punctuation), short ones only as a whole quote,
      replies the plan shortens with "..." by their quoted beginning. */
  function quotePos(detailAl, quotes, replyText) {
    const a = alnum(replyText);
    if (!a) return -1;
    if (a.length >= 12) { const p = detailAl.indexOf(a); if (p >= 0) return p; }
    for (const q of quotes) if (textMatches(replyText, q.t)) return q.pos;
    return -1;
  }
  function quotesOf(detail) {
    const out = []; const re = /"([^"]+)"/g; let m;
    while ((m = re.exec(detail))) out.push({ t: m[1], pos: alnum(detail.slice(0, m.index)).length, raw: m.index });
    return out;
  }
  /** Hero named just before a quoted reply ("Navalea chooses ...", "Rhonan's ..."), for identical texts. */
  function heroBefore(detail, replyText) {
    const al = alnum(replyText).slice(0, 20);
    const q = quotesOf(detail).find((x) => alnum(x.t).startsWith(al));
    if (!q) return null;
    const before = detail.slice(Math.max(0, q.raw - 60), q.raw);
    let best = null, at = -1;
    for (const h of MAIN_HEROES) { const k = before.lastIndexOf(h); if (k > at) { at = k; best = h; } }
    return best;
  }

  // ------------------------------------------------------------------ simulator
  /** Simulate a run.
      input = {seed, heroes:[names] (party), forbid:[names], freeSlots:n (0 = party fixed),
               visits:[{zone, steps:[{id, detail, back, force:{eventId: replyIndex|"index:Subclass"}}]}],
               owned:[sku]|null (DLC; null = all), caravan:bool, multiplayer:bool (default true),
               forceOutcome:{"v.s.eventId": "fl"|"flc"|...}, banned:["eventId#index"], partial:bool}
      Replies: a forced index, else the first quoted reply the party can take (roll-free and party-only first),
      else a neutral one. Rolls resolve as success unless forced. Returns {obtained, errors, risks, log, costs,
      dlc, heroes, addedHeroes, oneOf, items}. */
  function simulate(input, opts) {
    opts = opts || {};
    const team = new Set((input.heroes || []).map((h) => R.heroClass[h] || h));
    const forbid = new Set((input.forbid || []).map((h) => R.heroClass[h] || h));
    const owned = input.owned ? new Set(input.owned) : null;
    const multiplayer = input.multiplayer !== false;
    const banned = new Set(input.banned || []);
    const anyEv = new Set(input.anyLines || []);   // events where "any hero's line" was established (pass 1)
    const st = {
      seed: input.seed, team, held: new Set(BEGIN), items: new Set(), visited: new Set(), path: [],
      obtained: {}, errors: [], risks: [], log: [], costs: [], dlc: new Set(), oneOf: [], added: [],
      free: Math.max(0, input.freeSlots != null ? input.freeSlots : 4 - team.size), zoneTeam: null, backup: null,
      lionDone: false, cumGold: 0, cumDust: 0,
    };
    if (input.caravan) st.held.add("caravan");     // host's town upgrade 6_4 (AtOManager.AssignGlobalEventRequirements)
    st.curTeam = () => (st.zoneTeam ? new Set(st.zoneTeam.filter(Boolean)) : st.team);
    const canAdd = (cls) => !st.zoneTeam && st.free > 0 && !forbid.has(cls) && R.sub[cls] && R.sub[cls].main;
    const ctx = () => ({ held: st.held, team: st.curTeam(), owned });
    let pending = null, prev = null, vi = 0, si = 0, step = null;
    const err = (msg, node) => st.errors.push({ v: vi, s: si, node, msg });
    const gain = (tab, key, how) => {
      for (const x of tab[key] || []) if (!st.obtained[x.t]) st.obtained[x.t] = { v: vi, s: si, how: x.g.id === "MISC_HERO" ? "adventure finished" : how };
    };
    const exists = (n) => assign(st.seed, n, ctx()).k !== "absent";

    function blockers(rep) {
      const why = [];
      const tm = st.curTeam();
      if (rep.req && !st.held.has(rep.req)) why.push("needs requirement " + reqName(rep.req));
      if (rep.blk && st.held.has(rep.blk)) why.push("hidden while holding " + reqName(rep.blk));
      if (rep.cls && !tm.has(rep.cls) && !canAdd(rep.cls) && !anyEv.has(st.curEv)) why.push("needs hero " + heroOf(rep.cls));
      if (rep.clsBlk && tm.has(rep.clsBlk)) why.push("hidden with hero " + heroOf(rep.clsBlk));
      if (rep.item && (st.zoneTeam || !st.items.has(rep.item))) why.push("needs item " + rep.item + " equipped (granted earlier in this run)");
      if (rep.items && (st.zoneTeam || !rep.items.some((x) => st.items.has(x)))) why.push("needs one of " + rep.items.length + " items equipped");
      if (rep.card) why.push("needs a specific card in a deck");
      if (rep.repl) why.push("hero replacement reply");
      if (rep.mp && !multiplayer) why.push("multiplayer only");
      if (rep.sku && owned && !owned.has(rep.sku)) why.push("needs DLC " + (R.dlc[rep.sku] || rep.sku));
      if (banned.has(st.curEv + "#" + rep.ri)) why.push("excluded by the planner");
      if ((rep.gold || rep.dust) && st.noPay) why.push("costs gold");
      return why;
    }

    function pickReply(eid, hint) {
      const ev = R.events[eid];
      st.curEv = eid;
      const vars = expand(eid);
      const detail = (step && step.detail) || "";
      const detailAl = alnum(detail), quotes = quotesOf(detail);
      const av = vars.map((rep) => {
        const why = blockers(rep);
        return { rep, i: rep.ri, why, pos: quotePos(detailAl, quotes, rep.t), needsAdd: !!(rep.cls && !st.curTeam().has(rep.cls)) };
      });
      // forced choice (computed routes carry the reply index, optionally with the subclass)
      const f = step && step.force && step.force[eid];
      if (f != null) {
        const [fi, fc] = String(f).split(":");
        const hit = av.find((a) => a.i === +fi && (!fc || a.rep.cls === fc));
        if (!hit) return { err: `forced reply #${f} does not exist` };
        if (hit.why.length) return { err: `reply "${hit.rep.t.slice(0, 70)}" not available (${hit.why.join("; ")})` };
        return { a: hit, via: "forced" };
      }
      const quoted = av.filter((a) => a.pos >= 0 && !st.usedPos.has(a.pos));
      const okq = quoted.filter((a) => !a.why.length);
      if (okq.length) {
        const named = heroBefore(detail, okq[0].rep.t);
        const rank = (a) => (a.rep.roll ? 4 : 0) + (a.needsAdd ? 2 : 0) + (a.rep.gold || a.rep.dust ? 1 : 0);
        okq.sort((x, y) => rank(x) - rank(y) || x.pos - y.pos ||
          ((y.rep.cls && heroOf(y.rep.cls) === named) - (x.rep.cls && heroOf(x.rep.cls) === named)) || (x.needsAdd - y.needsAdd) ||
          (heroSku(x.rep.cls) - heroSku(y.rep.cls)) || (prefRank(x.rep.cls) - prefRank(y.rep.cls)));
        st.usedPos.add(okq[0].pos);
        return { a: okq[0], via: "text" };
      }
      if (quoted.length && !input.lenient) return { err: `reply "${quoted[0].rep.t.slice(0, 70)}" not available (${quoted[0].why.join("; ")})` };
      if (quoted.length) st.errors.push({ v: vi, s: si, node: st.cur, msg: `${ev.n}: reply "${quoted[0].rep.t.slice(0, 70)}" not available (${quoted[0].why.join("; ")})`, soft: 1 });
      const ok = av.filter((a) => !a.why.length);
      if (!ok.length) return { err: `no reply of "${ev.n}" is available` };
      if (hint) {
        const t = ok.filter((a) => a.rep.ss && a.rep.ss.t === hint).sort((x, y) => (!!x.rep.roll - !!y.rep.roll) || (x.needsAdd - y.needsAdd))[0];
        if (t) return { a: t, via: "travel" };
      }
      const needNext = new Set();
      if (hint && st.cur && R.nodes[st.cur]) {
        const l = R.nodes[st.cur].l.find((x) => x[0] === hint);
        if (l) for (const [rq] of l[1]) if (rq && !st.held.has(rq)) needNext.add(rq);
        const hn = R.nodes[hint]; if (hn && hn.req && !st.held.has(hn.req)) needNext.add(hn.req);
      }
      const unlocksNext = (a) => a.rep.ss && (a.rep.ss.u || []).some((u) => needNext.has(u));
      const locksHeld = (a) => a.rep.ss && (a.rep.ss.k || []).some((k) => st.held.has(k));
      const score = (a) => (unlocksNext(a) ? -64 : 0) + (a.needsAdd ? 16 : 0) + (a.rep.ss && a.rep.ss.t ? 8 : 0) +
        (a.rep.roll ? 4 : 0) + (a.rep.gold || a.rep.dust ? 6 : 0) + (locksHeld(a) ? 2 : 0);
      ok.sort((x, y) => score(x) - score(y));
      return { a: ok[0], via: "default" };
    }

    function runEvent(eid, hint, depth) {
      if (depth > 12) { err("event chain too deep at " + eid); return null; }
      const ev = R.events[eid];
      if (!ev) { err("unknown event " + eid); return null; }
      const pick = pickReply(eid, hint);
      if (pick.err) { err(`${ev.n}: ${pick.err}`); return null; }
      const rep = pick.a.rep, i = pick.a.i;
      let anyHero = false;
      if (pick.a.needsAdd) {
        // the same line for several heroes ("any hero's line"): record the candidates instead of one hero
        // lines with the same text, or (when the route does not quote one) with the same effect, are equivalent
        const sig = (x) => JSON.stringify([x.ss, x.ssc, x.fl, x.flc, x.roll || null, x.req || null, x.blk || null, x.gold || 0]);
        const same = expand(eid).filter((x) => x.cls && !forbid.has(x.cls) &&
          (alnum(x.t) === alnum(rep.t) || (pick.via !== "text" && sig(x) === sig(rep)))).map((x) => heroOf(x.cls));
        const cand = [...new Set(same)];
        if (anyEv.has(eid) && !canAdd(rep.cls)) {
          anyHero = true; st.oneOf.push({ v: vi, s: si, ev: ev.n, eid, ri: i, heroes: cand, any: true });
        } else if (cand.length >= 3 && pick.via !== "forced") {
          // a 4-hero party always has someone with the line if at most 3 heroes lack it (pigeonhole)
          anyHero = MAIN_HEROES.filter((h) => !cand.includes(h)).length <= 3;
          st.oneOf.push({ v: vi, s: si, ev: ev.n, eid, ri: i, heroes: cand, any: anyHero });
        } else { st.team.add(rep.cls); st.free--; st.added.push(heroOf(rep.cls)); }
      }
      const key = `${vi}.${si}.${eid}`;
      const o = (input.forceOutcome && input.forceOutcome[key]) || "ss";
      if (rep.roll) st.risks.push({ v: vi, s: si, ev: ev.n, eid, ri: i, reply: rep.t, roll: rep.roll, key });
      if (ev.rnd) st.risks.push({ v: vi, s: si, ev: ev.n, eid, ri: i, reply: rep.t, randomReplies: ev.rnd });
      if (rep.gold || rep.dust) {
        st.cumGold += rep.gold || 0; st.cumDust += rep.dust || 0;
        st.costs.push({ v: vi, s: si, node: st.cur, gold: rep.gold || 0, dust: rep.dust || 0, cumGold: st.cumGold, cumDust: st.cumDust });
      }
      if (rep.sku) st.dlc.add(rep.sku);
      const oc = rep[o] || {};
      st.log.push({ v: vi, s: si, ev: ev.n, eid, ri: i, cls: rep.cls || null, anyHero, reply: rep.t, via: pick.via, out: o,
        roll: rep.roll || null, uses: [rep.req, rep.blk && "not:" + rep.blk, rep.item && "item:" + rep.item, rep.items && "one item of " + rep.items.length].filter(Boolean),
        unlock: oc.u || [], lock: oc.k || [], gold: rep.gold || 0, dust: rep.dust || 0 });
      gain(GOAL.reply, eid + "#" + i + "#" + o, "reply");
      gain(GOAL.item, eid + "#" + i + "#" + o, "item");
      for (const u of oc.u || []) st.held.add(u);
      for (const k of oc.k || []) st.held.delete(k);
      if (oc.it && !st.zoneTeam) st.items.add(oc.it);
      if (oc.rep) {   // AtOManager.SwapCharacter: the hero in that slot is replaced
        if (st.zoneTeam) st.zoneTeam[oc.repPos || 0] = oc.rep; else st.team.add(oc.rep);
      }
      if (oc.lt) {
        gain(GOAL.loot, oc.lt, "loot");
        const L = R.loot[oc.lt]; if (L && !st.zoneTeam) for (const p of L.sure) st.items.add(p);
      }
      let t = oc.t || null;
      if (oc.c) { const t2 = runCombat(oc.c, hint, depth + 1); if (!t) t = t2; }
      if (oc.e) { const t2 = runEvent(oc.e, hint, depth + 1); if (!t) t = t2; }
      return t;
    }
    function runCombat(cid, hint, depth) {
      const c = R.combats[cid];
      if (!c) { err("unknown combat " + cid); return null; }
      st.log.push({ v: vi, s: si, combat: cid, npcs: c.npc });
      gain(GOAL.combat, cid, "fight");
      if (c.next) return runCombat(c.next, hint, depth + 1);
      if (c.ev && (!c.evReq || st.held.has(c.evReq))) return runEvent(c.ev, hint, depth + 1);
      return null;
    }
    /** MapManager.SetPositionInCurrentNode / ChangeZoneBecauseStuck: forced moves when standing on a node. */
    function scripted(nid) {
      if (nid === "aqua_16") return "spider_1";
      if (nid === "spider_8" && st.held.has("spidercaveout") && !exists("spider_9")) return "aqua_32";
      if (nid === "secta_5" && st.held.has("belphyordead") && !exists("secta_8")) return "sen_12";
      return null;
    }
    function arrive(nid, hint) {
      const n = R.nodes[nid];
      // zones that swap the party (Wolf Wars): AtOManager.TravelBetweenZones, restored on exit
      if (n.team && !st.zoneTeam) st.zoneTeam = n.team.slice();
      if (!n.team && st.zoneTeam) st.zoneTeam = null;
      st.cur = nid;
      if (n.sku) st.dlc.add(n.sku);
      if (n.zsku) st.dlc.add(n.zsku);
      if (n.zsku && owned && !owned.has(n.zsku)) err(`needs DLC ${R.dlc[n.zsku] || n.zsku}`, nid);
      if (st.visited.has(nid)) return scripted(nid);
      st.visited.add(nid); st.path.push(nid);
      st.usedPos = new Set();
      // White Lion: "Trail's end" only at the end of the exact trail, once (AtOManager.TryAssignHiddenAdventureEvent)
      const hid = R.hidden && R.hidden[nid.split("_")[0]];
      let a;
      if (hid && hid.trail && hid.trail[st.seed] && hid.trail[st.seed][hid.trail[st.seed].length - 1] === nid && !st.lionDone &&
          st.path.join(">") === hid.trail[st.seed].join(">")) { a = { k: "event", id: hid.ev }; st.lionDone = true; }
      else a = assign(st.seed, nid, ctx());
      const m = /^[^"]*?event "([^"]+)"/.exec((step && step.detail) || "");
      if (m && a.k === "event" && norm(R.events[a.id].n) !== norm(m[1]) && !(step.detail || "").includes('"' + R.events[a.id].n + '"'))
        err(`the model shows event "${R.events[a.id].n}" here, the route expects "${m[1]}"`, nid);
      if (m && a.k !== "event") err(`the model shows ${a.k === "combat" ? "a fight" : a.k} here, the route expects event "${m[1]}"`, nid);
      let t = null;
      if (a.k === "event") t = runEvent(a.id, hint, 0);
      else if (a.k === "combat") t = runCombat(a.id, hint, 0);
      return t || scripted(nid);
    }
    function canTravel(a, b) {
      const n = R.nodes[a];
      const l = n && n.l.find((x) => x[0] === b);
      if (!l) return "no link from " + (n ? n.n : a);
      for (const [rq, ifn] of l[1]) {     // every condition row of this destination must hold
        if (rq && !st.held.has(rq)) return "link needs requirement " + reqName(rq);
        if (ifn) { const yn = R.nodes[ifn]; if (exists(ifn) && (!yn.req || st.held.has(yn.req))) return "link closed because " + yn.n + " is on the map"; }
      }
      const bn = R.nodes[b];
      if (!exists(b)) return bn.n + " is not on the map";
      if (bn.req && !st.held.has(bn.req)) return bn.n + " needs requirement " + reqName(bn.req);
      return null;
    }

    const visits = input.visits;
    if (!input.partial && visits.length) {
      const first = visits[0].steps.find((x) => x.kind !== "portal");
      const z = R.zones[visits[0].zone];
      if (!first || !z || first.id !== z.start) { vi = 0; si = 0; err("a run must start at " + (z ? R.nodes[z.start].n : "the zone start")); }
    }
    for (vi = 0; vi < visits.length; vi++) {
      const steps = visits[vi].steps.filter((x) => x.kind !== "portal");
      for (si = 0; si < steps.length; si++) {
        step = steps[si];
        const nid = step.id;
        const nextStep = steps[si + 1] || (visits[vi + 1] && visits[vi + 1].steps.find((x) => x.kind !== "portal"));
        const hint = nextStep ? nextStep.id : null;
        if (pending) {
          if (pending !== nid) err(`the party was moved to ${R.nodes[pending] ? R.nodes[pending].n : pending}, the route continues at ${R.nodes[nid] ? R.nodes[nid].n : nid}`, nid);
          pending = null;
        } else if (prev) {
          const bad = canTravel(prev, nid);
          if (bad) err(bad, nid);
        }
        if (step.back && !st.visited.has(nid)) err("'back to' a node not visited before", nid);
        const t = arrive(nid, hint);
        if (t) pending = t;
        prev = nid;
      }
    }
    return { obtained: st.obtained, errors: st.errors, risks: st.risks, log: st.log, held: [...st.held], costs: st.costs,
      dlc: [...st.dlc], addedHeroes: st.added, oneOf: st.oneOf, items: [...st.items],
      heroes: [...st.team].map(heroOf), gold: -st.cumGold };
  }

  /** B6: solve the run against one concrete party of at most 4 heroes and replay it with that party fixed.
      Pass 1 lets quoted hero lines add heroes; lines several heroes share get one concrete hero when nobody in
      the party has one (unless every hero has such a line). Pass 2 replays with the party fixed (no additions). */
  function simulateFixed(input, opts) {
    const r1 = simulate(input, opts);
    const party = new Set((input.heroes || []).concat(r1.addedHeroes));
    const forbid = new Set(input.forbid || []);
    // shared lines nobody in the party has: add the hero who covers the most of them (greedy)
    let open = r1.oneOf.filter((o) => !o.any && !o.heroes.some((h) => party.has(h)));
    while (open.length) {
      const cnt = {};
      for (const o of open) for (const h of o.heroes) if (!forbid.has(h)) cnt[h] = (cnt[h] || 0) + 1;
      const sc = (h) => cnt[h] * 100 - heroSku(R.heroClass[h]) * 10 - prefRank(R.heroClass[h]);
      const pickH = Object.keys(cnt).sort((a, b) => sc(b) - sc(a))[0];
      if (!pickH) break;
      party.add(pickH);
      open = open.filter((o) => !o.heroes.includes(pickH));
    }
    const heroes = [...party];
    if (heroes.length > 4) return Object.assign(r1, { consistent: false, heroes, errors: r1.errors.concat([{ v: 0, s: 0, msg: "needs more than 4 heroes: " + heroes.join(", ") }]) });
    const anyLines = [...new Set(r1.oneOf.filter((o) => o.any).map((o) => o.eid))];
    const r2 = simulate(Object.assign({}, input, { heroes, freeSlots: 0, anyLines }), opts);
    // callers check their own entries against r2.obtained; here only the replay itself must be clean
    const consistent = !r2.errors.length;
    return Object.assign(r2, { consistent, heroes, addedHeroes: r1.addedHeroes, anyLines });
  }

  /** For every hero outside the party (and not forbidden): would adding them break the route (must not include)
      or only change events on the way (incidental)? A hero whose unlock the run gives is always excluded. */
  function heroImpact(input, res, need) {
    const base = res.log.filter((l) => l.ev).map((l) => l.v + "." + l.s + ":" + l.eid).join("|");
    const mustNot = [], changes = [];
    for (const t of need || []) for (const g of (R.goals[t] || { g: [] }).g) if (g.k === "cls") { const h = heroOf(g.cls); if (!mustNot.includes(h)) mustNot.push(h); }
    if ((res.heroes || []).length >= 4) return { mustNot, changes, full: true };
    for (const h of MAIN_HEROES) {
      if ((res.heroes || []).includes(h) || mustNot.includes(h)) continue;
      const r = simulate(Object.assign({}, input, { heroes: (res.heroes || []).concat([h]), freeSlots: 0 }));
      const lost = (need || []).filter((t) => !r.obtained[t]);
      if (r.errors.length || lost.length) mustNot.push(h);
      else if (r.log.filter((l) => l.ev).map((l) => l.v + "." + l.s + ":" + l.eid).join("|") !== base) changes.push(h);
    }
    return { mustNot, changes };
  }

  /** What a failed roll does. Every roll on the route is replayed with its failure outcome (and the critical
      failure where the game has one: group and character rolls). After the roll the replay may choose other
      replies than the route (the party adapts): "breaks" if the route can no longer be followed, "entry" if
      entries are lost, else "none". `recovery` lists the replies that differ after the failure; `onCrit` marks
      losses that only happen on a critical failure. */
  function classifyRolls(input, res, need) {
    const out = [];
    for (const r of res.risks.filter((x) => x.roll)) {
      const ro = r.roll;
      const critFail = ro.cf !== -1 && (ro.tg === 2 || ((ro.tg === 3 || (ro.tg === 0 && !ro.card)) && ro.flcT));
      const fails = ["fl"].concat(critFail ? ["flc"] : []);
      let kind = "none", lost = [], why = "", recovery = [], onCrit = false;
      const [rv, rs] = r.key.split(".").map(Number);
      // drop forced reply choices after the roll so the replay can adapt
      const visits = input.visits.map((v, vi) => ({ zone: v.zone, steps: v.steps.map((st, si) => {
        if (vi > rv || (vi === rv && si > rs)) { const c = Object.assign({}, st); delete c.force; return c; }
        return st;
      }) }));
      for (const f of fails) {
        const fo = Object.assign({}, input.forceOutcome || {}); fo[r.key] = f;
        // after a failure the party adapts: a quoted reply that is gone gives way to another one
        const sim = simulate(Object.assign({}, input, { visits, forceOutcome: fo, lenient: true }));
        const l = (need || []).filter((t) => res.obtained[t] && !sim.obtained[t]);
        const hard = sim.errors.filter((e) => !e.soft && !/: reply ".*" not available/.test(e.msg));
        if (hard.length) { kind = "breaks"; why = hard[0].msg; lost = l; onCrit = f === "flc"; break; }
        if (sim.errors.length && !why) why = sim.errors[0].msg;
        // a quoted reply that is gone but replaced by another one (recovery) loses nothing
        if (l.length) { if (kind !== "entry") onCrit = f === "flc"; kind = "entry"; lost = [...new Set(lost.concat(l))]; }
        if (f === "fl") {
          const key = (x) => x.v + "." + x.s + ":" + x.eid;
          const base = new Map(res.log.filter((x) => x.ev).map((x) => [key(x), x]));
          recovery = sim.log.filter((x) => x.ev && (x.v > rv || (x.v === rv && x.s > rs)) && base.has(key(x)) && base.get(key(x)).ri !== x.ri)
            .map((x) => ({ v: x.v, s: x.s, ev: x.ev, reply: x.reply, cls: x.cls }));
        }
      }
      out.push(Object.assign({}, r, { kind, lost, why, onCrit, recovery, desc: rollKind(r.roll).text, cardType: r.roll.card ? R.cardTypes[r.roll.card] : null }));
    }
    return out;
  }

  /** A hero who, added to the party, turns every route-breaking roll into a recoverable one (e.g. Nenukil at
      Portside Cannons). Returns {hero, rolls, sim} or null. */
  function rescueHero(input, res, need, exclude) {
    const party = res.heroes || [];
    if (party.length >= 4) return null;
    const cand = MAIN_HEROES.filter((h) => !party.includes(h) && !(exclude || []).includes(h))
      .sort((a, b) => heroSku(R.heroClass[a]) - heroSku(R.heroClass[b]));
    for (const h of cand) {
      const inp = Object.assign({}, input, { heroes: party.concat([h]), freeSlots: 0 });
      const sim = simulate(inp);
      if (sim.errors.length || (need || []).some((t) => res.obtained[t] && !sim.obtained[t])) continue;
      const rolls = classifyRolls(inp, sim, need);
      if (!rolls.some((x) => x.kind === "breaks")) return { hero: h, rolls, sim, input: inp };
    }
    return null;
  }

  /** A complete 4-hero example party: required heroes plus base-game fillers that change nothing on the route. */
  function exampleParty(input, res, need, impact) {
    const party = (res.heroes || []).slice();
    const avoid = new Set((impact.mustNot || []).concat(impact.changes || []).concat(input.forbid || []));
    const pool = MAIN_HEROES.filter((h) => !party.includes(h) && !avoid.has(h))
      .sort((a, b) => heroSku(R.heroClass[a]) - heroSku(R.heroClass[b]) || prefRank(R.heroClass[a]) - prefRank(R.heroClass[b]));
    for (const h of pool) { if (party.length >= 4) break; party.push(h); }
    const inp = Object.assign({}, input, { heroes: party, freeSlots: 0 });
    const sim = simulate(inp);
    const ok = !sim.errors.length && (need || []).every((t) => sim.obtained[t]);
    return { party, ok, sim, input: inp };
  }
  /** DLCs a run relies on: zones, nodes and replies used, plus heroes of the party. */
  function runDlc(sim, heroes) {
    const out = new Set(sim.dlc || []);
    for (const h of heroes || []) { const c = R.heroClass[h]; if (c && R.sub[c] && R.sub[c].sku) out.add(R.sub[c].sku); }
    return [...out];
  }

  return { detHash, URand, assign, simulate, simulateFixed, heroImpact, classifyRolls, rescueHero, exampleParty, runDlc, rollKind, expand, parseChoices, textMatches, GOAL, alnum, heroOf, reqName, MAIN_HEROES };
};
window.ATO_ENGINE = window.ATO_ENGINE_FACTORY(window);
