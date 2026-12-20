// Enhetstester för web/ranking.js: node --test test/
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Ranking = require("../web/ranking.js");
const config = require("../web/config.json");
const { resa, kort } = require("./hjalp.cjs");

const R = Ranking.create(config.ranking);

test("bytesstraff per par av trafikslag", () => {
  assert.equal(R.transferMin("SUBWAY", "SUBWAY"), config.ranking.transferMinutes["SUBWAY-SUBWAY"]);
  assert.equal(R.transferMin("MONORAIL", "SUBWAY"), config.ranking.transferMinutes["RAIL-SUBWAY"]);
  assert.equal(R.transferMin("BUS", "SUBWAY"), R.transferMin("SUBWAY", "BUS"));
});

test("poäng: restid × vikt + gång, väntan före första påstigningen räknas inte", () => {
  const t = resa(["gå", "08:15", "08:20"], ["SUBWAY", "13", "Bredäng", "Mariatorget", "08:25", "08:35"]);
  const w = config.ranking;
  assert.equal(R.score(t), Math.round((5 * w.walkWeight + 10 * w.modeWeight.SUBWAY) * 10) / 10);
});

test("samma väg med olika linjer räknas som en väg", () => {
  const a = resa(["SUBWAY", "17", "Alvik", "Gullmarsplan", "08:20", "08:40"]);
  const b = resa(["SUBWAY", "18", "Alvik", "Gullmarsplan", "08:24", "08:44"]);
  assert.equal(Ranking.routeSig(a), Ranking.routeSig(b));
  assert.deepEqual(R.mix([a, b]).map(kort), ["08:20–08:40 17", "08:24–08:44 18"]);
});

// Punkt 1: en resa med färre byten ska inte försvinna bara för att bytet är buss–spår
test("bästa resan med minst antal byten tas alltid med inom routeSlackMaxMinutes", () => {
  // tre vägar med två byten (spår–spår, billiga byten) och en med ett byte pendeltåg → buss (dyrt byte)
  const tva = (s, a, b, c) => resa(["RAIL", "43", "Barkarby", "Stockholm City", s, a], ["SUBWAY", "14", "T-Centralen", "Tekniska högskolan", a, b],
    ["TRAM", "28", "Stockholms östra", "Täby centrum", b, c]);
  const kand = [tva("08:20", "08:45", "09:00", "09:20"),
    resa(["RAIL", "43", "Barkarby", "Karlberg", "08:21", "08:40"], ["SUBWAY", "17", "Odenplan", "Östermalmstorg", "08:42", "08:50"], ["TRAM", "27", "Stockholms östra", "Täby centrum", "08:58", "09:21"]),
    resa(["RAIL", "43", "Barkarby", "Solna", "08:22", "08:35"], ["TRAM", "30", "Solna station", "Alvik", "08:37", "08:50"], ["TRAM", "28", "Stockholms östra", "Täby centrum", "09:00", "09:22"]),
    resa(["RAIL", "43", "Barkarby", "Sundbyberg", "08:24", "08:33"], ["BUS", "605", "Sundbybergs station", "Täby centrum", "08:40", "09:23"])];
  const utan = Ranking.create({ ...config.ranking, keepFewestTransfers: false, routeSlackMinutes: 3, minRoutes: 3 }).mix(kand.map(t => ({ ...t })));
  assert.ok(!utan.map(kort).includes("08:24–09:23 43>605"), "förutsättning: utan regeln faller bussresan bort");
  const med = Ranking.create({ ...config.ranking, routeSlackMinutes: 3, minRoutes: 3 }).mix(kand.map(t => ({ ...t })));
  assert.ok(med.map(kort).includes("08:24–09:23 43>605"));
});

test("resan med minst antal byten tas inte med om den är långt sämre", () => {
  const snabb = resa(["SUBWAY", "13", "A", "B", "08:20", "08:30"], ["SUBWAY", "19", "B", "C", "08:31", "08:40"]);
  const seg = resa(["BUS", "1", "A", "C", "08:20", "09:40"]);
  assert.deepEqual(R.mix([snabb, seg]).map(kort), ["08:20–08:40 13>19"]);
});
