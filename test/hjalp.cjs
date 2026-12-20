// Små resor för testerna: resa("08:15", ["gå", "08:15", "08:17"], ["SUBWAY", "13", "Bredäng", "Mariatorget", "08:17", "08:31"], …)
const DAG = "2027-01-12";
const tid = hhmm => `${DAG}T${hhmm}:00+01:00`;
function resa(...ben) {
  let forra = null;
  const legs = ben.map(b => {
    if (b[0] === "gå") {
      const [, s, e, fran = forra || "A", till = "B"] = b;
      return { mode: "WALK", transitLeg: false, start: { scheduledTime: tid(s) }, end: { scheduledTime: tid(e) }, from: { name: fran }, to: { name: till }, distance: 100 };
    }
    const [mode, linje, fran, till, s, e] = b;
    forra = till;
    return { mode, transitLeg: true, route: { shortName: linje }, start: { scheduledTime: tid(s) }, end: { scheduledTime: tid(e) }, from: { name: fran }, to: { name: till } };
  });
  return { legs };
}
const kort = t => `${t.legs[0].start.scheduledTime.slice(11, 16)}–${t.legs.at(-1).end.scheduledTime.slice(11, 16)} ` +
  t.legs.filter(l => l.transitLeg).map(l => l.route.shortName).join(">");
module.exports = { resa, kort, tid };
