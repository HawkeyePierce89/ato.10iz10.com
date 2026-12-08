/* Across the Obelisk 1.8 — run planner on top of the rules engine.
   Every run it returns has been replayed by the simulator and obtains all of its entries in the model.
   Candidates: (1) the 18 verified plan runs, (2) runs it builds itself: for a frame (seed, act 2 zone,
   act 3 zone, final zone) it takes the choice steps each entry needs (from the entry's reference route or
   from its verified run), orders them along the zone maps, connects them with shortest forward paths and
   lets the simulator decide; entries are added greedily while the simulated run still obtains them all.
   A set cover then picks the fewest runs. Runs as a factory so it can live in a web worker. */
window.ATO_PLANNER_FACTORY = function (window) {
  "use strict";
  const R = window.ATO_RULES, D = window.ATO_DATA, E = window.ATO_ENGINE;
  const ACT = ["aqua", "faen", "velka", "ulmin", "sahti", "sav"];
  const FINALS = ["void", "woods"];
  const SEEDS0 = ["UK6XE5E", "LDDWRXW", "4XMVS7M"];
  const top = (nid) => {
    const p = nid.slice(0, nid.lastIndexOf("_"));
    for (const z in D.groups) if (D.groups[z].includes(p)) return z;
    return p;
  };
  const RUN = {}; D.runs.forEach((r) => (RUN[r.num] = r));
  const ENTRY = {}; D.entries.forEach((e) => (ENTRY[e.t] = e));
  const SHORT = new Set(D.runs.filter((r) => r.short).flatMap((r) => r.gets));

  // ------------------------------------------------------------------ entry variants (choice steps per zone)
  function variantsOf(t) {
    const out = [];
    const mk = (visits, src) => {
      const z = {};
      for (const v of visits) for (const st of v.steps) {
        if (!st.id || !st.detail || !/"/.test(st.detail)) continue;
        const zz = top(st.id);
        (z[zz] = z[zz] || []).push({ id: st.id, detail: st.detail });
      }
      if (Object.keys(z).length) out.push({ src, z });
    };
    const e = ENTRY[t];
    mk(e.visits, "reference");
    const r = RUN[e.run];
    if (r && !r.short) mk(r.visits.map((v) => ({ steps: v.steps.filter((st) => (st.tags || []).includes(t)) })), "verified run " + r.num);
    return out;
  }
  const VAR = {}; for (const e of D.entries) if (!SHORT.has(e.t)) VAR[e.t] = variantsOf(e.t);

  // ------------------------------------------------------------------ static map graph per seed
  const GCACHE = {};
  function graph(seed) {
    if (GCACHE[seed]) return GCACHE[seed];
    const exists = {};
    const ex = (n) => {
      if (!(n in exists)) {
        const nd = R.nodes[n];
        const r = new E.URand(E.detHash(n + seed + "AssignSingleGameNode"));
        exists[n] = !!nd && r.range(0, 100) < nd.x;
      }
      return exists[n];
    };
    const adj = {};     // a -> [[b, linkReq|null, isTravel]]
    for (const a in R.nodes) {
      if (!ex(a)) continue;
      const out = adj[a] = [];
      for (const [b, conds] of R.nodes[a].l) {
        if (!ex(b)) continue;
        if (conds.some(([, ifn]) => ifn && ex(ifn) && !R.nodes[ifn].req)) continue;
        out.push([b, conds.map(([rq]) => rq).filter(Boolean), false]);
      }
    }
    for (const [a, b] of R.tedges) if (adj[a] && ex(b) && !adj[a].some((x) => x[0] === b)) adj[a].push([b, [], true]);
    return (GCACHE[seed] = { adj, ex, seed });
  }
  /** Shortest forward path inside one zone. held = requirements the party holds (null: static, gated links
      and quest nodes avoided unless they are the target). */
  function bfs(G, from, to, zone, held, team, banned, strict) {
    if (from === to) return [from];
    const okNode = (v, u, av) => {
      if (v === to) return true;
      const nd = R.nodes[v];
      if (held) {
        if (nd.req && !held.has(nd.req) && !av.has(nd.req)) return false;
        if (nd.req) return true;
        return E.assign(G.seed, v, { held, team: team || new Set(), owned: G.owned }).k !== "absent";
      }
      if (nd.req) return false;
      return E.assign(G.seed, v, { held: EMPTY, team: EMPTY, owned: G.owned }).k !== "absent";
    };
    // optimistic lookahead: a requirement counts as available if some node earlier on the path can unlock it
    const prev = { [from]: null }; const q = [from];
    const acc = { [from]: strict ? EMPTY : UNLOCK[from] };
    const has = (u, r) => held && (held.has(r) || acc[u].has(r));
    while (q.length) {
      const u = q.shift();
      for (const [v, req] of G.adj[u] || []) {
        if (v in prev || top(v) !== zone) continue;
        if (banned && banned.has(u + ">" + v)) continue;
        if (req.some((r) => !has(u, r))) continue;
        if (!okNode(v, u, acc[u])) continue;
        prev[v] = u;
        acc[v] = strict ? EMPTY : new Set([...acc[u], ...UNLOCK[v]]);
        if (v === to) { const p = [v]; let x = u; while (x !== null) { p.push(x); x = prev[x]; } return p.reverse(); }
        q.push(v);
      }
    }
    return null;
  }
  const EMPTY = new Set();
  const UNLOCK = {};   // node -> requirements some reply of its possible events (and their chains) can unlock
  (function () {
    const evU = (eid, seen, out) => {
      if (!eid || seen.has(eid) || !R.events[eid]) return; seen.add(eid);
      for (const r of R.events[eid].r) for (const o of ["ss", "ssc", "fl", "flc"]) {
        const oc = r[o]; if (!oc) continue;
        (oc.u || []).forEach((u) => out.add(u));
        if (oc.e) evU(oc.e, seen, out);
        if (oc.c) cbU(oc.c, seen, out);
      }
    };
    const cbU = (cid, seen, out) => { const c = R.combats[cid]; if (!c) return; if (c.next) cbU(c.next, seen, out); if (c.ev) evU(c.ev, seen, out); };
    for (const n in R.nodes) {
      const out = new Set(), seen = new Set();
      for (const e of R.nodes[n].e) evU(e[0], seen, out);
      for (const c of R.nodes[n].c) cbU(c, seen, out);
      UNLOCK[n] = out;
    }
  })();
  function reach(G, from, zone) {
    const seen = new Set([from]); const q = [from];
    while (q.length) { const u = q.pop(); for (const [v] of G.adj[u] || []) if (!seen.has(v) && top(v) === zone) { seen.add(v); q.push(v); } }
    return seen;
  }

  // ------------------------------------------------------------------ build + simulate one run
  function orderTargets(G, zone, ids) {
    const R0 = {}; for (const t of ids) R0[t] = reach(G, t, zone);
    return ids.slice().sort((a, b) => ids.filter((x) => R0[b].has(x)).length - ids.filter((x) => R0[a].has(x)).length);
  }
  let CFG = {};   // run settings for the simulator: owned DLC, caravan, multiplayer
  const simIn = (o) => Object.assign({ owned: CFG.owned || null, caravan: !!CFG.caravan, multiplayer: CFG.multiplayer !== false }, o);
  const unlockHeroes = (picks) => [...new Set(picks.flatMap((p) => (R.goals[p.t] || { g: [] }).g.filter((g) => g.k === "cls").map((g) => E.heroOf(g.cls))))];

  /** buildRun, and if it fails, again with the required heroes of the picked entries' verified runs. */
  function buildRunH(frame, picks, forbid, dbg) {
    const r = buildRun(frame, picks, [], forbid, dbg);
    if (r) return r;
    const hs = [...new Set(picks.flatMap((p) => (RUN[ENTRY[p.t].run] || { req: [] }).req))].filter((h) => !forbid.includes(h));
    if (!hs.length || hs.length > 4) return null;
    return buildRun(frame, picks, hs, forbid, dbg);
  }
  /** Steps of a zone path: the instruction goes to the first visit of a node only (a revisit fires no event). */
  function stepsOf(path, targets) {
    const seen = new Set();
    return path.map((id) => { const first = !seen.has(id); seen.add(id); return { id, name: R.nodes[id].n, detail: first ? targets[id] || "" : "" }; });
  }
  /** frame = {seed, z2, z3, fin}; picks = [{t, v}] (entry + variant index).
      Path: static shortest paths first (gated links avoided), else segment by segment with the requirements
      the simulated party holds (strict first, then with an unlock lookahead). The run is accepted only if the
      simulator, with one concrete party, gets every picked entry with no error. Rolls whose failure breaks the
      route are avoided by excluding that reply and rebuilding; if no alternative exists the run is kept and the
      roll is reported as critical. */
  function buildRun(frame, picks, heroes, forbid, dbg) {
    forbid = [...new Set((forbid || []).concat(unlockHeroes(picks)))];
    let banned = [];
    let best = null;
    for (let round = 0; round < 4; round++) {
      const r = buildOnce(frame, picks, heroes, forbid, banned, dbg);
      if (!r) break;
      r.rolls = E.classifyRolls(r.input, r.sim, picks.map((p) => p.t));
      const breaking = r.rolls.filter((x) => x.kind === "breaks");
      if (!best || breaking.length < best.rolls.filter((x) => x.kind === "breaks").length) best = r;
      if (!breaking.length) break;
      banned = banned.concat(breaking.map((x) => x.eid + "#" + x.ri));
    }
    if (!best) return null;
    // carry the chosen reply (index, subclass) in every step so a replay cannot pick a twin text (B7)
    best.visits.forEach((v, vi) => v.steps.forEach((st, si) => {
      const f = {};
      for (const l of best.sim.log) if (l.v === vi && l.s === si && l.ev) f[l.eid] = l.ri + (l.cls && !l.anyHero ? ":" + l.cls : "");
      if (Object.keys(f).length) st.force = f;
    }));
    best.input.visits = best.visits;
    return best;
  }
  function buildOnce(frame, picks, heroes, forbid, banned, dbg) {
    const G = graph(frame.seed); G.owned = CFG.owned ? new Set(CFG.owned) : null;
    const zones = ["sen", frame.z2, frame.z3, frame.fin];
    const tz = zones.map((z) => {
      const targets = {};
      for (const p of picks) for (const st of (VAR[p.t][p.v].z[z] || [])) {
        targets[st.id] = targets[st.id] ? targets[st.id] + " ; " + st.detail : st.detail;
      }
      return targets;
    });
    for (const targets of tz) if (Object.keys(targets).some((t) => !G.ex(t))) return null;
    const finish = (visits) => {
      const input = simIn({ seed: frame.seed, heroes, forbid, visits, banned });
      const sim = E.simulateFixed(input);
      if (sim.errors.length || !sim.consistent || !picks.every((p) => sim.obtained[p.t])) return { fail: sim };
      return { frame, visits, sim, input: Object.assign({}, input, { heroes: sim.heroes, freeSlots: 0, anyLines: sim.anyLines }) };
    };
    // pass 1: static
    const visits = [];
    let ok = true;
    zones.forEach((z, zi) => {
      if (!ok) return;
      const zd = R.zones[z]; const targets = tz[zi];
      let cur = zd.start; const path = [cur];
      for (const t of orderTargets(G, z, Object.keys(targets)).concat([zd.exits[0]])) {
        if (t === cur) continue;
        const p = bfs(G, cur, t, z, null);
        if (!p) { ok = false; return; }
        path.push(...p.slice(1)); cur = t;
      }
      visits.push({ zone: z, head: z, steps: stepsOf(path, targets) });
    });
    if (ok) { const r = finish(visits); if (!r.fail) return r; if (dbg) dbg.p1 = r.fail; } else if (dbg) dbg.p1 = "static path not found";
    // pass 2: dynamic gates; failed event-travel shortcuts are banned and retried
    const bannedEdges = new Set();
    for (let attempt = 0; attempt < 4; attempt++) {
      const v2 = [];
      let failed = null;
      for (let zi = 0; zi < zones.length && !failed; zi++) {
        const z = zones[zi], zd = R.zones[z], targets = tz[zi];
        const path = [zd.start];
        let cur = zd.start;
        for (const t of orderTargets(G, z, Object.keys(targets)).concat([zd.exits[0]])) {
          if (t === cur) continue;
          const vis = v2.concat([{ zone: z, steps: stepsOf(path, targets) }]);
          const pre = E.simulate(simIn({ seed: frame.seed, heroes, forbid, visits: vis, banned }));
          if (pre.errors.length) { failed = { pre, steps: vis }; break; }
          const team = new Set((heroes || []).concat(pre.addedHeroes || []).map((h) => R.heroClass[h] || h));
          const held = new Set(pre.held);
          const p = bfs(G, cur, t, z, held, team, bannedEdges, true) || bfs(G, cur, t, z, held, team, bannedEdges, false);
          if (!p) { if (dbg) dbg.p2 = "no path " + cur + " -> " + t; return null; }
          path.push(...p.slice(1)); cur = t;
        }
        if (!failed) v2.push({ zone: z, head: z, steps: stepsOf(path, targets) });
      }
      let res = null;
      if (!failed) { res = finish(v2); if (!res.fail) return res; failed = { pre: res.fail, steps: v2 }; }
      if (dbg) dbg.p2 = failed.pre;
      const e0 = failed.pre.errors[0];
      if (!e0) return null;
      const vs = failed.steps[e0.v]; if (!vs) return null;
      const a = vs.steps[e0.s - 1], b = vs.steps[e0.s];
      if (!a || !b) return null;
      const key = a.id + ">" + b.id;
      if (bannedEdges.has(key)) return null;
      bannedEdges.add(key);
    }
    return null;
  }
  function framesFor(t, seeds) {
    const out = [];
    VAR[t].forEach((vr, vi) => {
      const zs = Object.keys(vr.z).filter((z) => z !== "sen");
      for (const seed of seeds) for (const z2 of ACT) for (const z3 of ACT) if (z2 !== z3) for (const fin of FINALS) {
        const set = new Set([z2, z3, fin]);
        if (zs.every((z) => set.has(z))) out.push({ frame: { seed, z2, z3, fin }, v: vi });
      }
    });
    return out;
  }

  // ------------------------------------------------------------------ verified candidates (B3: same acceptance)
  const VCACHE = {};
  function verifiedCandidate(num) {
    const key = num + JSON.stringify(CFG);
    if (VCACHE[key]) return VCACHE[key];
    const r = RUN[num];
    const input = simIn({ seed: r.seed || "UK6XE5E", heroes: r.req, forbid: r.forb, visits: r.visits });
    const sim = E.simulateFixed(input);
    const fin = Object.assign({}, input, { heroes: sim.heroes, freeSlots: 0, anyLines: sim.anyLines });
    const rolls = E.classifyRolls(fin, sim, r.gets);
    return (VCACHE[key] = { kind: "verified", num, sim, rolls, input: fin, ok: !sim.errors.length && sim.consistent,
      obtained: r.gets.filter((t) => sim.obtained[t]) });
  }

  /** Plan runs for the selected entries.
      opts: {unlocked: Set(hero names), seeds, budgetMs, onProgress, owned:[sku]|null, caravan, multiplayer}
      -> {items, stats}. Every item has passed the simulator (verified runs too); failing verified runs are
      listed in stats.verifiedFailed. */
  function plan(selected, opts) {
    opts = opts || {};
    CFG = { owned: opts.owned || null, caravan: !!opts.caravan, multiplayer: opts.multiplayer !== false };
    const t0 = Date.now(); const budget = opts.budgetMs || 15000;
    const seeds = opts.seeds && opts.seeds.length ? opts.seeds : SEEDS0;
    const unlocked = opts.unlocked || new Set(Object.keys(R.heroClass));
    const forbid = Object.keys(R.heroClass).filter((h) => !unlocked.has(h));
    const sel = [...selected];
    const cands = [];
    const verifiedFailed = [];
    // 1. verified runs: accepted only if they replay without error; they cover what the simulator obtains
    for (const r of D.runs) {
      const need = r.gets.filter((t) => selected.has(t));
      if (!need.length) continue;
      const v = verifiedCandidate(r.num);
      const covers = need.filter((t) => v.sim.obtained[t]);
      if (!v.ok || covers.length < need.length) verifiedFailed.push({ num: r.num, errors: v.sim.errors.slice(0, 3), missing: need.filter((t) => !v.sim.obtained[t]) });
      if (!v.ok || !covers.length) continue;
      cands.push({ kind: "verified", num: r.num, covers, risks: v.sim.risks.length, sim: v.sim, rolls: v.rolls, input: v.input,
        breaks: v.rolls.some((x) => x.kind === "breaks") });
    }
    // 2. computed runs, greedy per hardest remaining entry
    let rest = sel.filter((t) => VAR[t] && VAR[t].length);
    const fcount = {}; for (const t of rest) fcount[t] = framesFor(t, seeds).length;
    rest.sort((a, b) => fcount[a] - fcount[b] || a.localeCompare(b));
    let built = 0, tried = 0, timedOut = false;
    const total = rest.length;
    const nBreak = (run) => run.rolls.filter((x) => x.kind === "breaks").length;
    while (rest.length) {
      if (Date.now() - t0 > budget) { timedOut = true; break; }
      const e = rest[0];
      let best = null;
      for (const fv of framesFor(e, seeds)) {
        if (Date.now() - t0 > budget) { timedOut = true; break; }
        tried++;
        const base = buildRunH(fv.frame, [{ t: e, v: fv.v }], forbid);
        if (!base) continue;
        let picks = [{ t: e, v: fv.v }], run = base;
        const zset = new Set(["sen", fv.frame.z2, fv.frame.z3, fv.frame.fin]);
        for (const t of rest.slice(1)) {
          if (Date.now() - t0 > budget) { timedOut = true; break; }
          for (let vi = 0; vi < VAR[t].length; vi++) {
            if (!Object.keys(VAR[t][vi].z).every((z) => zset.has(z))) continue;
            tried++;
            const r2 = buildRun(fv.frame, picks.concat([{ t, v: vi }]), run.sim.heroes, forbid);
            if (r2 && nBreak(r2) <= nBreak(run)) { picks = picks.concat([{ t, v: vi }]); run = r2; break; }
          }
        }
        const score = picks.length * 100 - nBreak(run) * 1000 - run.sim.risks.length - run.sim.heroes.length * 3 - (run.sim.costs.length ? 1 : 0);
        if (!best || score > best.score) best = { run, picks, score };
      }
      if (best) {
        built++;
        const covers = best.picks.map((p) => p.t);
        cands.push({ kind: "computed", covers, risks: best.run.sim.risks.length, run: best.run, picks: best.picks, rolls: best.run.rolls,
          input: best.run.input, breaks: nBreak(best.run) > 0 });
        rest = rest.filter((t) => !covers.includes(t));
      } else rest = rest.slice(1);
      if (opts.onProgress) opts.onProgress(1 - rest.length / Math.max(1, total));
    }
    // 3. set cover, twice: avoiding candidates with a route-breaking roll, and without that restriction.
    //    The roll-safe cover is used unless it needs more runs; ties -> verified, then fewer rolls.
    function cover(allowBreakFirst) {
      const unc = new Set(sel), ch = [];
      for (const allowBreak of allowBreakFirst ? [true] : [false, true]) {
        while (unc.size) {
          let best = null;
          for (const c of cands) {
            if (c.breaks && !allowBreak) continue;
            const gain = c.covers.filter((t) => unc.has(t)).length;
            if (!gain) continue;
            const sc = gain * 1000 - (c.breaks ? 50 : 0) + (c.kind === "verified" ? 5 : 0) - c.risks;
            if (!best || sc > best.sc) best = { c, sc };
          }
          if (!best) break;
          ch.push(best.c);
          best.c.covers.filter((t) => unc.has(t)).forEach((t) => unc.delete(t));
        }
      }
      return { ch, unc };
    }
    const safe = cover(false), plain = cover(true);
    const pickC = safe.ch.length <= plain.ch.length ? safe : plain;
    const chosen = pickC.ch, uncovered = pickC.unc;
    const items = chosen.map((c) => {
      const sim = c.sim || c.run.sim;
      const need = c.covers.filter((t) => selected.has(t));
      const it = { kind: c.kind, num: c.num, need, frame: c.run ? c.run.frame : null, visits: c.run ? c.run.visits : null, sim,
        picks: c.picks || null, rolls: c.rolls || [], costs: sim.costs };
      let input = c.input;
      if (c.kind === "computed") {
        it.heroes = E.heroImpact(input, it.sim, need);
        // a route-breaking roll: try a hero who makes the failure recoverable (e.g. Nenukil for the purser's tip)
        if (it.rolls.some((x) => x.kind === "breaks")) {
          const rs = E.rescueHero(input, it.sim, need, it.heroes.mustNot.concat(forbid));
          if (rs) { it.rescued = rs.hero; it.sim = rs.sim; it.rolls = rs.rolls; input = rs.input; it.heroes = E.heroImpact(input, it.sim, need); }
        }
        // a complete 4-hero party the final simulation runs with
        const ex = E.exampleParty(input, it.sim, need, it.heroes);
        if (ex.ok) { it.example = ex.party; it.sim = ex.sim; it.rolls = E.classifyRolls(ex.input, ex.sim, need); }
        it.costs = it.sim.costs;
        it.required = (input.heroes || []).slice();
      } else if (it.rolls.some((x) => x.kind === "breaks")) {
        const rs = E.rescueHero(c.input, it.sim, need, (RUN[c.num].forb || []).concat(forbid));
        if (rs) it.rescue = rs.hero;
      }
      it.dlc = E.runDlc(it.sim, it.example || it.sim.heroes);
      return it;
    });
    for (const it of items) if (it.kind === "computed") {
      const vr = D.runs.find((r) => it.need.every((t) => r.gets.includes(t)));
      if (vr) it.sameAsVerified = vr.num;
    }
    return { items, stats: { ms: Date.now() - t0, tried, built, timedOut, uncovered: [...uncovered], verifiedFailed } };
  }

  return { plan, buildRun, buildRunH, variantsOf, VAR, graph, framesFor };
};
if (window.ATO_ENGINE && window.ATO_RULES && window.ATO_DATA) window.ATO_PLANNER = window.ATO_PLANNER_FACTORY(window);
