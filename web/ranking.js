// Rangordning och blandning av resor i läget "Olika vägar" (som Google). Ingen DOM: används av app.js i
// webbläsaren (window.Ranking) och av enhetstesterna i Node (require). Viktningen kommer från config.json → ranking.
//
// Poäng (minuter, lägre är bättre): restid per delsträcka × vikt per trafikslag, gång × walkWeight, väntan vid
// byten × waitWeight och ett bytesstraff per par av trafikslag (transferMinutes). Rangordning = poäng +
// departureDelayWeight × minuter till påstigning. Blandning: se mix().
(function (root) {
  "use strict";
  const isObj = o => o && typeof o === "object" && !Array.isArray(o);
  const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b || {})) o[k] = isObj(v) && isObj(o[k]) ? merge(o[k], v) : v; return o; };
  const modeGroup = m => ({ MONORAIL: "RAIL", COACH: "BUS", TROLLEYBUS: "BUS" }[m] || m);
  const realTime = lt => lt.estimated?.time || lt.scheduledTime;
  const ms = iso => new Date(iso).getTime();
  const start = t => ms(realTime(t.legs[0].start));
  const end = t => ms(realTime(t.legs.at(-1).end));
  const boardTime = t => ms(realTime((t.legs.find(l => l.transitLeg) || t.legs[0]).start));
  const transfers = t => Math.max(0, t.legs.filter(l => l.transitLeg).length - 1);
  const walkMin = t => t.legs.filter(l => !l.transitLeg).reduce((s, l) => s + (ms(realTime(l.end)) - ms(realTime(l.start))), 0) / 60000;
  // En "väg" = samma sträckor med samma trafikslag (17/18/19 Alvik–Gullmarsplan är samma väg; nästa avgångar)
  const routeSig = t => t.legs.filter(l => l.transitLeg).map(l => `${modeGroup(l.mode)}:${l.from.name}>${l.to.name}`).join("+") || "gång";
  const tripKey = t => t.legs.map(l => `${l.mode}${l.route?.shortName ?? ""}@${l.start.scheduledTime}`).join("|");

  const DEFAULTS = { modeWeight: {}, walkWeight: 1.3, waitWeight: 1, transferMinutes: { default: 6 },
    routeSlackMinutes: 12, maxRoutes: 5, nextDepartures: 2, max: 8 };

  function create(cfg) {
    const RK = merge(DEFAULTS, cfg);

    function transferMin(a, b) {
      const [x, y] = [modeGroup(a), modeGroup(b)].sort();
      const T = RK.transferMinutes;
      if (T[`${x}-${y}`] != null) return T[`${x}-${y}`];
      if ((x === "BUS") !== (y === "BUS") && T["BUS-*"] != null) return T["BUS-*"];
      return T.default ?? 6;
    }

    /** Poäng i minuter, lägre är bättre. Väntan före första påstigningen räknas inte. */
    function score(t, { wheelchair = false } = {}) {
      let sc = 0, prevTransit = null, prevEnd = null;
      // Stegfritt: gång/rullning väger mer, så att byte med hiss slår en lång promenad
      const walkWeight = wheelchair ? (RK.stegfrittWalkWeight ?? 3) : RK.walkWeight;
      for (const l of t.legs) {
        const s = ms(realTime(l.start)), e = ms(realTime(l.end)), min = (e - s) / 60000;
        if (prevTransit && prevEnd != null && s > prevEnd)
          sc += (s - prevEnd) / 60000 * RK.waitWeight;     // väntan vid byten (inte före första påstigningen)
        if (l.transitLeg) {
          sc += min * (RK.modeWeight[modeGroup(l.mode)] ?? 1);
          if (prevTransit) sc += transferMin(prevTransit.mode, l.mode);
          prevTransit = l;
        } else sc += min * walkWeight;
        prevEnd = e;
      }
      return Math.round(sc * 10) / 10;
    }

    /** o är minst lika bra som t: går samma tid eller senare, är framme samma tid eller tidigare, lika många
     *  eller färre byten, och t har inte klart mindre gång (lessWalkMinutes). Är de lika i allt behålls den med
     *  lägst poäng (sedan den första). */
    const mindreGang = (t, o) => walkMin(t) <= walkMin(o) - (RK.lessWalkMinutes ?? Infinity);
    const battre = (o, t, i, j) => start(o) >= start(t) && end(o) <= end(t) && transfers(o) <= transfers(t) && !mindreGang(t, o) &&
      (start(o) > start(t) || end(o) < end(t) || transfers(o) < transfers(t) || o._score < t._score || (o._score === t._score && j < i));
    /** Tar bort resor som är sämre på alla sätt än en annan. Nästa avgångar (går senare, framme senare) påverkas inte. */
    const utanSamre = cands => cands.filter((t, i) => !cands.some((o, j) => j !== i && battre(o, t, i, j)));

    /** Väljer resorna som visas bland kandidaterna från alla sökprofiler. */
    //   searchTime: vald avgångstid (ms). Resor som stiger på före den tas bort.
    //   startEarlier: en resa får börja före searchTime bara om vägen fram till påstigningen tar högst så här
    //   lång tid (ms), t.ex. 10 m till bussen som går precis på den valda tiden (se startEarlierMinutes).
    function mix(cands, { wheelchair = false, searchTime = null, startEarlier = 0 } = {}) {
      if (searchTime != null) cands = cands.filter(t => boardTime(t) >= searchTime && (start(t) >= searchTime || boardTime(t) - start(t) <= startEarlier));
      for (const t of cands) t._score = score(t, { wheelchair });
      if (RK.removeDominated !== false) cands = utanSamre(cands);
      // Rangordning = poäng + vikt × minuter till påstigning (räknat från tidigaste påstigning bland kandidaterna)
      const t0 = Math.min(...cands.map(boardTime));
      for (const t of cands) t._rank = t._score + (RK.departureDelayWeight ?? 0.5) * (boardTime(t) - t0) / 60000;
      const bySig = new Map();
      for (const t of cands) { const k = routeSig(t); (bySig.get(k) || bySig.set(k, []).get(k)).push(t); }
      // bästa avgång per väg = lägst poäng, sedan tidigast ankomst
      const best = [...bySig.values()].map(ts => ts.sort((a, b) => a._rank - b._rank)[0])
        .sort((a, b) => a._rank - b._rank);
      if (!best.length) return [];
      const top = best[0];
      // Alla vägar inom marginalen, och minst minRoutes vägar om de finns inom den större marginalen
      let routes = best.filter(t => t._rank <= top._rank + RK.routeSlackMinutes);
      if (routes.length < (RK.minRoutes ?? 3))
        routes = best.filter(t => t._rank <= top._rank + (RK.routeSlackMaxMinutes ?? 25)).slice(0, RK.minRoutes ?? 3);
      routes = routes.slice(0, RK.maxRoutes);
      // Färre byten väger tungt: den bästa resan med minst antal byten tas alltid med (om den är inom den
      // större marginalen), så att den inte försvinner bara för att ett buss–spår-byte straffas hårdare
      if (RK.keepFewestTransfers !== false) {
        const minTr = Math.min(...cands.map(transfers));
        const f = cands.filter(t => transfers(t) === minTr).sort((a, b) => a._rank - b._rank)[0];
        if (!routes.some(t => transfers(t) === minTr) && f._rank <= top._rank + (RK.routeSlackMaxMinutes ?? 25)) routes.push(f);
      }
      // Mindre gång: den bästa resan med klart mindre gång (lessWalkMinutes) än den bästa resan tas med, om den
      // annars är skaplig: högst ett byte till och inom routeSlackMaxMinutes
      if (RK.lessWalkMinutes != null && !routes.some(t => mindreGang(t, top))) {
        const g = cands.filter(t => mindreGang(t, top) && transfers(t) <= transfers(top) + 1 && t._rank <= top._rank + (RK.routeSlackMaxMinutes ?? 25))
          .sort((a, b) => a._rank - b._rank)[0];
        if (g) routes.push(g);
      }
      const next = bySig.get(routeSig(top)).filter(t => start(t) > start(top))
        .sort((a, b) => start(a) - start(b)).slice(0, RK.nextDepartures);
      // i prioritetsordning: vägarna, sedan nästa avgångar; max kort, sedan i tidsordning
      const pick = new Map();
      for (const t of [...routes, ...next]) if (pick.size < RK.max) pick.set(tripKey(t), t);
      // Få olika vägar (färre än minRoutes): fyll på med nästa avgångar upp till minCards kort,
      // först på den bästa vägen, sedan på de andra valda vägarna (i tidsordning)
      if (fewRoutes([...pick.values()])) {
        const valda = new Set([...pick.values()].map(routeSig));
        const fler = cands.filter(t => !pick.has(tripKey(t)) && valda.has(routeSig(t)))
          .sort((a, b) => (routeSig(b) === routeSig(top)) - (routeSig(a) === routeSig(top)) || start(a) - start(b));
        for (const t of fler) { if (pick.size >= (RK.minCards ?? 4)) break; pick.set(tripKey(t), t); }
      }
      return [...pick.values()].sort((a, b) => start(a) - start(b) || end(a) - end(b));
    }

    /** Få olika vägar och färre än minCards kort: då fylls listan på (och app.js söker längre fram). */
    const fewRoutes = list => new Set(list.map(routeSig)).size < (RK.minRoutes ?? 3);
    const needsMore = list => fewRoutes(list) && list.length < (RK.minCards ?? 4);

    return { RK, transferMin, score, mix, needsMore };
  }

  const api = { create, merge, modeGroup, routeSig, tripKey, transfers, walkMin, realTime };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Ranking = api;
})(typeof self !== "undefined" ? self : this);
