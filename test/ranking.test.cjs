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
