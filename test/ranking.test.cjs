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

// Punkt 2: resor som är sämre på alla sätt visas inte
test("resa som går tidigare, kommer fram senare och har lika många byten tas bort", () => {
  const gang = resa(["gå", "08:19", "08:39", "Bromma flygplats", "Karlsbodavägen"], ["TRAM", "30", "Karlsbodavägen", "Sickla kaj", "08:39", "09:20"]);
  const sparv = resa(["gå", "08:27", "08:30", "Bromma flygplats", "Bromma flygplats"], ["TRAM", "30", "Alvik", "Sickla kaj", "08:35", "09:13"]);
  assert.deepEqual(R.mix([gang, sparv]).map(kort), ["08:27–09:13 30"]);
});
test("en resa med färre byten är inte sämre på alla sätt", () => {
  const direkt = resa(["gå", "08:19", "08:39"], ["TRAM", "30", "Karlsbodavägen", "Sickla kaj", "08:39", "09:20"]);
  const byte = resa(["TRAM", "31", "Bromma flygplats", "Alvik", "08:27", "08:40"], ["TRAM", "30", "Alvik", "Sickla kaj", "08:42", "09:13"]);
  assert.deepEqual(R.mix([direkt, byte]).map(kort), ["08:19–09:20 30", "08:27–09:13 31>30"]);
});
test("nästa avgångar på samma väg påverkas inte", () => {
  const t = ["08:17", "08:22", "08:27"].map((s, i) => resa(["SUBWAY", "13", "Bredäng", "Mariatorget", s, ["08:31", "08:36", "08:41"][i]]));
  assert.deepEqual(R.mix(t).map(kort), ["08:17–08:31 13", "08:22–08:36 13", "08:27–08:41 13"]);
});
test("samma påstigning, senare framme, fler byten och lika mycket gång tas bort", () => {
  const t13 = resa(["SUBWAY", "13", "Bredäng", "Mariatorget", "08:19", "08:33"], ["gå", "08:33", "08:40"]);
  const b57 = resa(["SUBWAY", "13", "Bredäng", "Hornstull", "08:19", "08:30"], ["BUS", "57", "Hornstull", "Eriksdal", "08:34", "08:41"], ["gå", "08:41", "08:46"]);
  assert.deepEqual(R.mix([t13, b57]).map(kort), ["08:19–08:40 13"]);
});

// Mindre gång: ett alternativ med klart mindre gång lyfts in om det är skapligt i övrigt
test("resa med klart mindre gång tas med fast den är framme lite senare (R1: T13 → buss 4)", () => {
  const t13 = resa(["SUBWAY", "13", "Bredäng", "Mariatorget", "08:19", "08:33"], ["gå", "08:33", "08:50"]);
  const b4 = resa(["SUBWAY", "13", "Bredäng", "Hornstull", "08:19", "08:30"], ["gå", "08:30", "08:35"], ["BUS", "4", "Hornstull", "Eriksdal", "08:39", "08:51"], ["gå", "08:51", "08:56"]);
  assert.deepEqual(R.mix([t13, b4]).map(kort), ["08:19–08:50 13", "08:19–08:56 13>4"]);
});
test("resa med mindre gång men två byten till tas inte med", () => {
  const top = resa(["RAIL", "43", "Barkarby", "Sundbyberg", "08:24", "08:33"], ["gå", "08:33", "08:38"], ["BUS", "605", "Sundbybergs station", "Täby centrum", "08:40", "09:21"], ["gå", "09:21", "09:30"]);
  const buss = resa(["BUS", "518", "A", "B", "08:19", "08:35"], ["BUS", "514", "B", "C", "08:39", "08:47"], ["BUS", "612", "C", "D", "08:47", "09:09"], ["BUS", "684", "D", "Täby", "09:09", "09:31"]);
  const R1 = Ranking.create({ ...config.ranking, minRoutes: 1, minCards: 1 });   // bara regeln om mindre gång prövas
  assert.deepEqual(R1.mix([top, buss]).map(kort), ["08:24–09:30 43>605"]);
});

// Punkt 3: avgång precis på den valda tiden
test("avgång på söktiden kommer med när resan börjar med kort gång före söktiden", () => {
  const sok = new Date("2027-01-12T08:15:00+01:00").getTime();
  const b579 = resa(["gå", "08:14", "08:15", "Märsta", "Märsta station"], ["BUS", "579", "Märsta station", "Sigtuna busstation", "08:15", "08:32"]);
  const b570 = resa(["gå", "08:26", "08:27", "Märsta", "Märsta station"], ["BUS", "570", "Märsta station", "Sigtuna busstation", "08:27", "08:44"]);
  const tidig = resa(["gå", "08:11", "08:12", "Märsta", "Märsta station"], ["BUS", "570", "Märsta station", "Sigtuna busstation", "08:12", "08:29"]);
  const lang = resa(["gå", "08:05", "08:16", "Märsta", "Märsta station"], ["BUS", "583", "Märsta station", "Sigtuna busstation", "08:16", "08:40"]);
  const gang = resa(["gå", "08:13", "08:20", "Märsta", "Märsta station"], ["BUS", "575", "Märsta station", "Sigtuna busstation", "08:20", "08:38"]);
  const val = R.mix([b579, b570, tidig, lang, gang], { searchTime: sok, startEarlier: 3 * 60000 }).map(kort);
  assert.ok(!val.includes("08:13–08:38 575"), "7 min gång: får inte börja före söktiden");
  assert.ok(val.includes("08:14–08:32 579"), "579 kl. 08:15 ska komma med");
  assert.ok(!val.includes("08:11–08:29 570"), "bussen 08:12 går före söktiden");
  assert.ok(!val.includes("08:05–08:40 583"), "11 min gång före påstigningen");
});

// Punkt 4: minst fyra kort när det finns få olika vägar
test("få olika vägar: fyll på med nästa avgångar upp till minCards", () => {
  const t = ["08:19", "08:24", "08:29", "08:34", "08:39", "08:44"].map(s => {
    const [h, m] = s.split(":").map(Number); const e = `${String(h).padStart(2, "0")}:${String(m + 7).padStart(2, "0")}`;
    return resa(["SUBWAY", "14", "Västertorp", "Liljeholmen", s, e]);
  });
  const val = R.mix(t);
  assert.equal(val.length, config.ranking.minCards);
  assert.deepEqual(val.map(kort), ["08:19–08:26 14", "08:24–08:31 14", "08:29–08:36 14", "08:34–08:41 14"]);
  assert.equal(R.needsMore(R.mix(t.slice(0, 3))), true);
  assert.equal(R.needsMore(val), false);
});
test("många olika vägar: ingen påfyllning", () => {
  const vag = (linje, a, b, s, e) => resa(["BUS", linje, a, b, s, e]);
  const t = [vag("1", "A", "B", "08:20", "08:40"), vag("2", "C", "B", "08:21", "08:41"), vag("3", "D", "B", "08:22", "08:42"),
    vag("1", "A", "B", "08:30", "08:50"), vag("1", "A", "B", "08:40", "09:00"), vag("1", "A", "B", "08:50", "09:10")];
  assert.equal(R.needsMore(R.mix(t)), false);
  assert.ok(!R.mix(t).map(kort).includes("08:50–09:10 1"));
});
