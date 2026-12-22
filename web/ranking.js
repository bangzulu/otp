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
  // längsta väntan vid ett byte (minuter): tid mellan två fordon minus gången däremellan
  const transferWaitMin = t => {
    let max = 0, prevEnd = null, walk = 0;
    for (const l of t.legs) {
      if (!l.transitLeg) { if (prevEnd != null) walk += ms(realTime(l.end)) - ms(realTime(l.start)); continue; }
      if (prevEnd != null) max = Math.max(max, (ms(realTime(l.start)) - prevEnd - walk) / 60000);
      prevEnd = ms(realTime(l.end)); walk = 0;
    }
    return max;
  };
  const walkMin = t => t.legs.filter(l => !l.transitLeg).reduce((s, l) => s + (ms(realTime(l.end)) - ms(realTime(l.start))), 0) / 60000;
  // En "väg" = samma sträckor med samma trafikslag (17/18/19 Alvik–Gullmarsplan är samma väg; nästa avgångar)
  const routeSig = t => t.legs.filter(l => l.transitLeg).map(l => `${modeGroup(l.mode)}:${l.from.name}>${l.to.name}`).join("+") || "gång";
  const tripKey = t => t.legs.map(l => `${l.mode}${l.route?.shortName ?? ""}@${l.start.scheduledTime}`).join("|");

  const DEFAULTS = { modeWeight: {}, walkWeight: 1.3, waitWeight: 1, transferMinutes: { default: 6 },
    routeSlackMinutes: 12, maxRoutes: 4, targetCards: 5, minCards: 4, fillerSlowMinutes: 15, max: 8 };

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

    // stegfri: inga trappor eller rulltrappor och ingen entré som inte går med rullstol (enligt OTP:s gångsteg)
    const stegfri = t => !t.legs.some(l => (l.steps || []).some(st => {
      const f = st.feature || {};
      return f.__typename === "StairsUse" || f.__typename === "EscalatorUse" || (f.__typename === "Entrance" && f.wheelchairAccessible === "NOT_POSSIBLE");
    }));
    /** o är minst lika bra som t: går samma minut eller senare, är framme samma minut eller tidigare, lika många
     *  eller färre byten, och t har inte klart mindre gång (minst lessWalkShare och lessWalkMinMinutes) och är inte
     *  stegfri när o inte är det (Bredäng–Alvik: T13 > T18 utan trappor ska finnas kvar bredvid tvärbanan). En promenad
     *  som är walkAsTransferMinutes längre räknas som ett byte (R16: 20 min gång till spårvagn 30 i stället för byte
     *  till 30 i Alvik). Är de lika i allt behålls den med lägst poäng (sedan den första). */
    const mindreGang = (t, o) => { const wt = walkMin(t), wo = walkMin(o); return wo - wt >= (RK.lessWalkMinMinutes ?? 3) && wt <= wo * (1 - (RK.lessWalkShare ?? 0.3)); };
    const minut = x => Math.round(x / 60000);
    const gangByte = (t, o) => walkMin(t) - walkMin(o) >= (RK.walkAsTransferMinutes ?? Infinity) ? 1 : 0;
    const byten = (t, o) => transfers(t) + gangByte(t, o);   // t:s byten, med lång extra gång jämfört med o som ett byte
    const battre = (o, t, i, j) => minut(start(o)) >= minut(start(t)) && minut(end(o)) <= minut(end(t)) && transfers(o) <= byten(t, o) && !mindreGang(t, o) && !(stegfri(t) && !stegfri(o)) &&
      (minut(start(o)) > minut(start(t)) || minut(end(o)) < minut(end(t)) || transfers(o) < byten(t, o) || o._score < t._score || (o._score === t._score && j < i));
    /** Tar bort resor som är sämre på alla sätt än en annan. Nästa avgångar (går senare, framme senare) påverkas inte. */
    const utanSamre = cands => cands.filter((t, i) => !cands.some((o, j) => j !== i && battre(o, t, i, j)));

    // ---- fördelar mot den bästa resan (etiketter på alternativa kort) ----
    const SPAR = new Set(["SUBWAY", "RAIL", "TRAM"]);
    const transitModes = t => t.legs.filter(l => l.transitLeg).map(l => modeGroup(l.mode));
    /** Den tydligaste fördelen t har mot den bästa resan, eller null. jamfor: den bästa vägens avgång närmast t i tid
     *  (för "Snabbare": tvärbanan 10:48–11:19 mot tunnelbanan 10:48–11:27, inte mot den bästa resan 10:28–11:04). */
    function fordel(t, top, jamfor = top) {
      if (byten(t, top) < transfers(top)) return "Färre byten";   // inte om bytet ersätts av en lång promenad
      // övriga fördelar räknas inte om de kostar mer än ett byte till
      if (transfers(t) > transfers(top) + 1) return null;
      // snabbare: kortare restid (från start till framme), t.ex. tvärbanan när bästa resan är stegfri tunnelbana
      const dt = (end(t) - start(t)) / 60000, db = (end(jamfor) - start(jamfor)) / 60000;
      if (db - dt >= Math.max(RK.fasterMinutes ?? 5, (RK.fasterShare ?? 0.1) * db)) return "Snabbare";
      if (mindreGang(t, top)) return "Mindre gång";
      if (stegfri(t) && !stegfri(top)) return "Stegfritt";
      const mt = transitModes(t), mb = transitModes(top);
      if (mt.length && mt.every(m => SPAR.has(m)) && mb.includes("BUS")) return "Spårtrafik";
      return null;
    }

    /** Väljer resorna som visas bland kandidaterna från alla sökprofiler. */
    //   searchTime: vald avgångstid (ms). Resor som stiger på före den tas bort.
    //   startEarlier: en resa får börja före searchTime bara om vägen fram till påstigningen tar högst så här
    //   lång tid (ms), t.ex. 10 m till bussen som går precis på den valda tiden (se startEarlierMinutes).
    // Urval: a) bästa vägen, b) högst maxRoutes − 1 andra vägar inom routeSlackMinutes eller med en tydlig
    // fördel (inom routeSlackMaxMinutes), c) avgångar på de valda vägarna i rangordning upp till targetCards,
    // d) inga resor som är sämre på alla sätt, e) i tidsordning.
    function mix(cands, { wheelchair = false, searchTime = null, startEarlier = 0 } = {}) {
      if (searchTime != null) cands = cands.filter(t => boardTime(t) >= searchTime && (start(t) >= searchTime || boardTime(t) - start(t) <= startEarlier));
      for (const t of cands) { t._score = score(t, { wheelchair }); delete t._fordel; }
      if (RK.removeDominated !== false) cands = utanSamre(cands);
      if (!cands.length) return [];
      // Rangordning = poäng + vikt × minuter till påstigning (räknat från tidigaste påstigning bland kandidaterna)
      const t0 = Math.min(...cands.map(boardTime));
      for (const t of cands) t._rank = t._score + (RK.departureDelayWeight ?? 0.5) * (boardTime(t) - t0) / 60000;
      const bySig = new Map();
      for (const t of cands) { const k = routeSig(t); (bySig.get(k) || bySig.set(k, []).get(k)).push(t); }
      for (const ts of bySig.values()) ts.sort((a, b) => a._rank - b._rank);
      const best = [...bySig.values()].map(ts => ts[0]).sort((a, b) => a._rank - b._rank);
      const top = best[0];
      // den bästa vägens avgång närmast t i tid
      const narmast = t => bySig.get(routeSig(top)).reduce((a, b) => Math.abs(start(b) - start(t)) < Math.abs(start(a) - start(t)) ? b : a);
      const fordelMot = t => fordel(t, top, narmast(t));
      const target = RK.targetCards ?? 5, minCards = RK.minCards ?? 4, slow = RK.fillerSlowMinutes ?? 15;
      const inomSlack = t => t._rank <= top._rank + RK.routeSlackMinutes && t._score <= top._score + slow;
      // a + b: bästa vägen och högst maxRoutes − 1 andra
      const routes = [top];
      for (const b of best.slice(1)) {
        if (routes.length >= (RK.maxRoutes ?? 4)) break;
        if (inomSlack(b)) { const f = fordelMot(b); if (f) b._fordel = f; routes.push(b); continue; }
        // vägens bästa avgång har ingen fördel: kanske en annan avgång på samma väg har det (tvärbanan
        // 10:48 är snabbare än tunnelbanan 10:28 även om 10:38 inte är det)
        const t = bySig.get(routeSig(b)).find(x => x._rank <= top._rank + (RK.routeSlackMaxMinutes ?? 25) && fordelMot(x));
        if (t) { t._fordel = fordelMot(t); routes.push(t); }
      }
      const pick = new Map(routes.map(t => [tripKey(t), t]));
      // c: avgångar på de valda vägarna (senare eller tidigare än vägens bästa), i rangordning, upp till targetCards.
      // En avgång som är mer än fillerSlowMinutes sämre än den bästa resan (poäng) blir inget kort.
      const valda = new Set(routes.map(routeSig));
      const fler = cands.filter(t => !pick.has(tripKey(t)) && valda.has(routeSig(t)) && t._score <= top._score + slow)
        .sort((a, b) => a._rank - b._rank);
      for (const t of fler) { if (pick.size >= Math.min(target, RK.max ?? 8)) break; pick.set(tripKey(t), t); }
      // för få kort: app.js söker först längre fram (fillWindow, se needsMore), sedan tas fler vägar med
      // som inte är dåliga omvägar (inom fillerSlowMinutes)
      const fore = pick.size;
      // (vägarnas avgångar i rangordning, upp till targetCards och högst maxRoutes vägar; Bredäng–Alvik sent på kvällen:
      // tunnelbanan via Slussen är bäst men har bara en avgång som inte är sämre än tvärbanan)
      if (pick.size < minCards) {
        const vagar = new Set([...pick.values()].map(routeSig));
        const andra = cands.filter(t => !pick.has(tripKey(t)) && !valda.has(routeSig(t)) && t._score <= top._score + slow)
          .sort((a, b) => a._rank - b._rank);
        for (const t of andra) {
          if (pick.size >= Math.min(target, RK.max ?? 8)) break;
          if (!vagar.has(routeSig(t)) && vagar.size >= (RK.maxRoutes ?? 4)) continue;
          vagar.add(routeSig(t)); pick.set(tripKey(t), t);
        }
      }
      // d: inga kort som är sämre på alla sätt än ett annat kort (samma regel som för kandidaterna)
      const lista = RK.removeDominated !== false ? utanSamre([...pick.values()]) : [...pick.values()];
      lista.sort((a, b) => start(a) - start(b) || end(a) - end(b));
      Object.defineProperty(lista, "farreAnMal", { value: fore < target });
      Object.defineProperty(lista, "farreAnMin", { value: fore < minCards });
      return lista;
    }

    /** Färre än targetCards kort (utan andra vägar som fyller ut): app.js söker då med fillWindow. */
    const needsMore = list => list.farreAnMal ?? list.length < (RK.targetCards ?? 5);
    /** Fortfarande färre än minCards (glest trafikerat): app.js söker med sparseFillWindow. */
    const needsMin = list => list.farreAnMin ?? list.length < (RK.minCards ?? 4);

    return { RK, transferMin, score, mix, needsMore, needsMin, fordel, stegfri };
  }

  const api = { create, merge, modeGroup, routeSig, tripKey, transfers, walkMin, transferWaitMin, realTime };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.Ranking = api;
})(typeof self !== "undefined" ? self : this);
