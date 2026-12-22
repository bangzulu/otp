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
test("alternativ med färre byten tas med och får etiketten Färre byten", () => {
  // tre vägar med två byten (spår–spår, billiga byten) och en med ett byte pendeltåg → buss (dyrt byte)
  const tva = (s, a, b, c) => resa(["RAIL", "43", "Barkarby", "Stockholm City", s, a], ["SUBWAY", "14", "T-Centralen", "Tekniska högskolan", a, b],
    ["TRAM", "28", "Stockholms östra", "Täby centrum", b, c]);
  const kand = [tva("08:20", "08:45", "09:00", "09:20"),
    resa(["RAIL", "43", "Barkarby", "Karlberg", "08:21", "08:40"], ["SUBWAY", "17", "Odenplan", "Östermalmstorg", "08:42", "08:50"], ["TRAM", "27", "Stockholms östra", "Täby centrum", "08:58", "09:21"]),
    resa(["RAIL", "43", "Barkarby", "Solna", "08:22", "08:35"], ["TRAM", "30", "Solna station", "Alvik", "08:37", "08:50"], ["TRAM", "28", "Stockholms östra", "Täby centrum", "09:00", "09:22"]),
    resa(["RAIL", "43", "Barkarby", "Sundbyberg", "08:24", "08:33"], ["BUS", "605", "Sundbybergs station", "Täby centrum", "08:40", "09:23"])];
  const R3 = Ranking.create({ ...config.ranking, routeSlackMinutes: 3 });
  const val = R3.mix(kand.map(t => ({ ...t })));
  const buss = val.find(t => kort(t) === "08:24–09:23 43>605");
  assert.ok(buss, "resan med ett byte ska vara med fast den ligger utanför routeSlackMinutes");
  assert.equal(buss._fordel, "Färre byten");
  assert.equal(val.find(t => kort(t) === "08:20–09:20 43>14>28")._fordel, undefined, "bästa vägen har ingen etikett");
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
  const direkt = resa(["gå", "08:19", "08:22"], ["TRAM", "30", "Karlsbodavägen", "Sickla kaj", "08:22", "09:20"]);
  const byte = resa(["TRAM", "31", "Bromma flygplats", "Alvik", "08:27", "08:40"], ["TRAM", "30", "Alvik", "Sickla kaj", "08:42", "09:13"]);
  assert.deepEqual(R.mix([direkt, byte]).map(kort), ["08:19–09:20 30", "08:27–09:13 31>30"]);
  // men inte om bytet ersätts av en lång promenad (walkAsTransferMinutes): då är den sämre på alla sätt (R16)
  const gang = resa(["gå", "08:19", "08:39"], ["TRAM", "30", "Karlsbodavägen", "Sickla kaj", "08:39", "09:20"]);
  assert.deepEqual(R.mix([gang, byte]).map(kort), ["08:27–09:13 31>30"]);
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
test("få olika vägar: fyll på med nästa avgångar upp till targetCards", () => {
  const t = ["08:19", "08:24", "08:29", "08:34", "08:39", "08:44"].map(s => {
    const [h, m] = s.split(":").map(Number); const e = `${String(h).padStart(2, "0")}:${String(m + 7).padStart(2, "0")}`;
    return resa(["SUBWAY", "14", "Västertorp", "Liljeholmen", s, e]);
  });
  const val = R.mix(t);
  assert.equal(val.length, config.ranking.targetCards);
  assert.deepEqual(val.map(kort), ["08:19–08:26 14", "08:24–08:31 14", "08:29–08:36 14", "08:34–08:41 14", "08:39–08:46 14"]);
  assert.equal(R.needsMore(R.mix(t.slice(0, 3))), true, "tre kort: app.js söker med fillWindow");
  assert.equal(R.needsMore(val), false);
  assert.equal(R.needsMore(R.mix(t.slice(0, 4))), true, "fyra kort: fillWindow för att nå targetCards");
  assert.equal(R.needsMin(R.mix(t.slice(0, 4))), false, "men ingen sökning med sparseFillWindow");
  assert.equal(R.needsMin(R.mix(t.slice(0, 2))), true, "två kort: glest trafikerat");
});
test("många olika vägar: ingen påfyllning", () => {
  const vag = (linje, a, b, s, e) => resa(["BUS", linje, a, b, s, e]);
  const t = [vag("1", "A", "B", "08:20", "08:40"), vag("2", "C", "B", "08:21", "08:41"), vag("3", "D", "B", "08:22", "08:42"),
    vag("1", "A", "B", "08:30", "08:50"), vag("1", "A", "B", "08:40", "09:00"), vag("1", "A", "B", "08:50", "09:10")];
  assert.equal(R.needsMore(R.mix(t)), false);
  assert.ok(!R.mix(t).map(kort).includes("08:50–09:10 1"));
});

// Nytt urval: mål targetCards kort, minst minCards, inga dåliga omvägar
const SOK = new Date("2027-01-12T08:15:00+01:00").getTime();
const plus = (hhmm, min) => { const [h, m] = hhmm.split(":").map(Number), x = h * 60 + m + min; return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; };
test("fyller med en tidigare avgång på samma väg om den går efter söktiden (R15: 579 kl. 08:15)", () => {
  const b = (linje, s, e) => resa(["gå", s, s, "Märsta", "Märsta station"], ["BUS", linje, "Märsta station", "Sigtuna busstation", s, e]);
  const kand = [b("579", "08:15", "08:32"), b("570", "08:26", "08:44"), b("579", "08:44", "09:02"), b("570", "08:56", "09:13"),
    b("579", "09:14", "09:32"), b("570", "08:10", "08:28")];
  const val = R.mix(kand, { searchTime: SOK, startEarlier: 180000 }).map(kort);
  assert.ok(val.includes("08:15–08:32 579"));
  assert.ok(!val.includes("08:10–08:28 570"), "går före söktiden");
  assert.equal(val.length, 5);
});
test("ingen utfyllnad med dålig omväg", () => {
  const snabb = ["08:20", "08:30", "08:40"].map(s => resa(["SUBWAY", "13", "A", "B", s, plus(s, 15)]));
  const omvag = resa(["BUS", "1", "A", "C", "08:21", "08:50"], ["BUS", "2", "C", "B", "08:52", "09:20"]);
  const val = R.mix([...snabb, omvag]);
  assert.ok(!val.map(kort).includes("08:21–09:20 1>2"), "omvägen är mer än fillerSlowMinutes sämre och har ingen fördel");
  assert.equal(val.length, 3, "bara de bra avgångarna");
  assert.equal(R.needsMore(val), true, "app.js söker då med fillWindow");
});
test("dominerat kort tas bort (R16: gå till Karlsbodavägen 08:19–09:20)", () => {
  const gang = resa(["gå", "08:19", "08:39", "Bromma flygplats", "Karlsbodavägen"], ["TRAM", "30", "Karlsbodavägen", "Sickla kaj", "08:39", "09:20"]);
  const sparv = ["08:27", "08:42", "08:57"].map(s => resa(["gå", s, s, "Bromma flygplats", "Alvik"], ["TRAM", "30", "Alvik", "Sickla kaj", s, plus(s, 38)]));
  const val = R.mix([gang, ...sparv]).map(kort);
  assert.ok(!val.includes("08:19–09:20 30"));
  assert.ok(val.includes("08:27–09:05 30"));
});
test("minCards uppfylls med en annan väg inom fillerSlowMinutes när de valda vägarna har få avgångar", () => {
  const a = ["08:20", "08:50"].map(s => resa(["RAIL", "40", "A", "B", s, plus(s, 20)]));
  const b = ["08:25", "08:55"].map(s => resa(["BUS", "5", "A", "C", s, plus(s, 25)]));
  const c = ["08:27", "08:57"].map(s => resa(["BUS", "6", "A", "D", s, plus(s, 30)]));
  const R2 = Ranking.create({ ...config.ranking, routeSlackMinutes: 0 });   // bara bästa vägen väljs i steg b
  const val = R2.mix([...a, ...b, ...c]);
  assert.ok(val.length >= config.ranking.minCards && val.length <= config.ranking.targetCards);
  assert.ok(val.every(t => t._score <= val[0]._score + config.ranking.fillerSlowMinutes + 0.01 || t._fordel));
  assert.equal(R2.needsMin(val), true, "app.js söker först längre fram innan andra vägar fyller ut");
});
test("spårtrafik i stället för buss och mindre gång ger etikett", () => {
  const buss = resa(["gå", "08:15", "08:25"], ["BUS", "4", "A", "B", "08:25", "08:40"]);
  const spar = resa(["gå", "08:15", "08:18"], ["SUBWAY", "13", "C", "B", "08:20", "08:45"]);
  assert.equal(R.fordel(spar, buss), "Mindre gång");
  const spar2 = resa(["gå", "08:15", "08:25"], ["SUBWAY", "13", "C", "B", "08:26", "08:50"]);
  assert.equal(R.fordel(spar2, buss), "Spårtrafik");
  assert.equal(R.fordel(buss, spar2), "Snabbare", "bussen är framme 10 min tidigare");
});
test("stegfritt: trappor i bästa resan ger etikett på den stegfria", () => {
  const trappa = resa(["gå", "08:15", "08:20"], ["SUBWAY", "13", "A", "B", "08:20", "08:30"]);
  trappa.legs[0].steps = [{ feature: { __typename: "StairsUse" } }];
  const hiss = resa(["gå", "08:15", "08:20"], ["SUBWAY", "14", "C", "B", "08:21", "08:32"]);
  hiss.legs[0].steps = [{ feature: { __typename: "ElevatorUse" } }];
  assert.equal(R.fordel(hiss, trappa), "Stegfritt");
  assert.equal(R.fordel(trappa, hiss), null);
});

// Gles trafik (Sandhamn): lång väntan vid byte, och en senare avgång som är framme lika tidigt
test("väntan vid byte räknas utan gången däremellan", () => {
  const t = resa(["BUS", "433", "Slussen", "Stavsnäs", "11:36", "12:40"], ["gå", "12:40", "12:45"], ["FERRY", "16", "Stavsnäs", "Sandhamn", "15:00", "15:45"]);
  assert.equal(Ranking.transferWaitMin(t), 135);
});
test("tidig avgång med lång väntan tas bort när en senare är framme lika tidigt", () => {
  const tidig = resa(["BUS", "433", "Slussen", "Stavsnäs", "11:36", "12:40"], ["FERRY", "16", "Stavsnäs", "Sandhamn", "15:00", "15:45"]);
  const sen = resa(["BUS", "434", "Slussen", "Stavsnäs", "13:20", "14:40"], ["FERRY", "16", "Stavsnäs", "Sandhamn", "15:00", "15:45"]);
  assert.deepEqual(R.mix([tidig, sen]).map(kort), ["13:20–15:45 434>16"]);
});
test("få kort på bästa vägen: en annan väg fyller ut med sina avgångar (Bredäng–Alvik kl. 23)", () => {
  const t19 = resa(["SUBWAY", "13", "Bredäng", "Slussen", "22:11", "22:25"], ["SUBWAY", "19", "Slussen", "Alvik", "22:30", "22:49"]);
  const l30 = ["22:26", "22:46", "23:06"].map(s => resa(["SUBWAY", "13", "Bredäng", "Liljeholmen", s, plus(s, 6)], ["TRAM", "30", "Liljeholmen", "Alvik", plus(s, 12), plus(s, 37)]));
  assert.deepEqual(R.mix([t19, ...l30]).map(kort), ["22:11–22:49 13>19", "22:26–23:03 13>30", "22:46–23:23 13>30", "23:06–23:43 13>30"]);
});
test("Bredäng–Alvik: stegfri tunnelbana och tvärbanan finns båda med", () => {
  const l30 = [["10:28", 33], ["10:38", 34], ["10:48", 31]].map(([s, d]) => { const t = resa(["SUBWAY", "13", "Bredäng", "Liljeholmen", s, plus(s, 6)], ["gå", plus(s, 6), plus(s, 13)], ["TRAM", "30", "Liljeholmen", "Alvik", plus(s, 14), plus(s, d)]); t.legs[1].steps = [{ feature: { __typename: "StairsUse" } }]; return t; });
  const t18 = ["10:28", "10:38"].map(s => resa(["SUBWAY", "13", "Bredäng", "Gamla stan", s, plus(s, 17)], ["gå", plus(s, 17), plus(s, 20)], ["SUBWAY", "18", "Gamla stan", "Alvik", plus(s, 22), plus(s, 36)]));
  const val = R.mix([...l30, ...t18]).map(kort);
  assert.ok(val.includes("10:28–11:04 13>18"), "stegfri och mindre gång: inte sämre på alla sätt");
  assert.ok(val.includes("10:28–11:01 13>30"));
  // stegfritt: tunnelbanan bäst, tvärbanan finns kvar
  const sf = R.mix([...l30, ...t18], { wheelchair: true });
  assert.ok(sf.some(t => kort(t).endsWith("13>30")));
  // ligger tvärbanan utanför marginalen kommer den med via en avgång som är snabbare
  const R5 = Ranking.create({ ...config.ranking, routeSlackMinutes: 5 });
  const sf5 = R5.mix([...l30, ...t18], { wheelchair: true });
  assert.equal(sf5.find(t => kort(t) === "10:48–11:19 13>30")?._fordel, "Snabbare");
});
