// Viktningspanel: reglage för OTP:s kostnadsparametrar. Varje parameter vet hur den
// skickas i GraphQL-frågan (req) och vad den heter i router-config.json (cfg).
"use strict";
(() => {
const setPath = (o, path, v) => {
  const ks = path.split("."); let x = o;
  for (const k of ks.slice(0, -1)) x = x[k] ??= {};
  x[ks.at(-1)] = v;
};
const secs = v => v >= 60 ? `${v} s (${+(v / 60).toFixed(1)} min)` : `${v} s`;
const times = v => `${(+v).toFixed(2).replace(/0$/, "")}×`;
const pct = v => `${Math.round(v * 100)} %`;
const MODES = [["SUBWAY", "Tunnelbana"], ["RAIL", "Pendeltåg/tåg"], ["TRAM", "Spårvagn/lokalbana"], ["BUS", "Buss"], ["FERRY", "Båt"]];
const DEBUG_CFG = { OFF: "off", LIST_ALL: "list-all", LIMIT_TO_SEARCH_WINDOW: "limit-to-search-window", LIMIT_TO_NUMBER_OF_ITINERARIES: "limit-to-num-of-itineraries" };

const GROUPS = [
  { name: "Gång", items: [
    { id: "walkReluctance", label: "Motvilja mot gång", help: "Hur mycket värre en minut gång är än en minut ombord. Högre värde ger kortare gångavstånd.",
      min: 0.5, max: 10, step: 0.1, def: 2.5, fmt: times, req: "prefs.street.walk.reluctance", cfg: "walk.reluctance" },
    { id: "walkSpeed", label: "Gånghastighet", min: 0.6, max: 2.4, step: 0.05, def: 1.35,
      fmt: v => `${(+v).toFixed(2)} m/s (${(v * 3.6).toFixed(1)} km/h)`, req: "prefs.street.walk.speed", cfg: "walk.speed" },
    { id: "boardCost", label: "Kostnad per påstigning", help: "Fast tillägg för varje påstigning. Högre värde ger färre påstigningar, och därmed färre byten.",
      min: 0, max: 1800, step: 30, def: 600, fmt: secs, int: true, req: "prefs.street.walk.boardCost", cfg: "walk.boardCost" },
  ] },
  { name: "Väntan och byten", items: [
    { id: "waitReluctance", label: "Motvilja mot väntan", help: "Hur mycket värre en minut väntan på hållplats är än en minut ombord.",
      min: 0, max: 3, step: 0.1, def: 1.0, fmt: times, req: "prefs.transit.board.waitReluctance", cfg: "waitReluctance" },
    { id: "transferCost", label: "Straff per byte", help: "Läggs på för varje byte, ovanpå påstigningskostnaden. Påverkar vilka resor OTP hittar; själva rangordningen i listan styrs av ranking i config.json.",
      min: 0, max: 3600, step: 60, def: 420, fmt: secs, int: true, req: "prefs.transit.transfer.cost", cfg: "transferPenalty" },
    { id: "maxAdd", type: "select", label: "Max extra byten", help: "Jämfört med den resa som har färst byten.",
      options: [["", "Standard"], ...[0, 1, 2, 3, 4, 5].map(n => [String(n), String(n)])], def: "", int: true,
      req: "prefs.transit.transfer.maximumAdditionalTransfers" },
  ] },
  { name: "Trafikslag", help: "Multiplikator för tid ombord. Under 1× gynnar trafikslaget, över 1× missgynnar det.",
    items: MODES.map(([m, label]) => ({ id: "rel" + m, label, mode: m, min: 0.5, max: 3, step: 0.05, def: m === "SUBWAY" ? 0.9 : 1, fmt: times, cfg: `transitReluctanceForMode.${m}` })) },
  { name: "Realtid", items: [
    { id: "ignoreRt", type: "check", label: "Ignorera realtid (sök bara på tidtabellen)", def: false,
      req: "prefs.transit.timetable.excludeRealTimeUpdates", cfg: "ignoreRealtimeUpdates" },
    { id: "inclCancel", type: "check", label: "Ta med inställda turer", def: false,
      req: "prefs.transit.timetable.includeRealTimeCancellations" },
  ] },
  { name: "Resultat och filter", items: [
    { id: "first", label: "Antal resor per sökning", min: 1, max: 12, step: 1, def: 5, int: true, fmt: v => String(v) },
    { id: "window", type: "select", label: "Sökfönster", help: "Hur långt tidsintervall OTP letar resor i. Automatiskt anpassas efter avståndet.",
      options: [["", "Automatiskt"], ["PT30M", "30 min"], ["PT1H", "1 tim"], ["PT2H", "2 tim"], ["PT4H", "4 tim"]], def: "",
      req: "searchWindow", cfg: "searchWindow" },
    { id: "keepOne", label: "Likhetsgräns, behåll en", help: "Resor som till minst så här stor del går med samma fordon räknas som varianter av varandra, och bara den bästa visas.",
      min: 0.5, max: 1, step: 0.01, def: 0.85, fmt: pct, req: "filter.groupSimilarityKeepOne", cfg: "itineraryFilters.groupSimilarityKeepOne" },
    { id: "keepThree", label: "Likhetsgräns, behåll tre", min: 0.5, max: 1, step: 0.01, def: 0.68, fmt: pct,
      req: "filter.groupSimilarityKeepThree", cfg: "itineraryFilters.groupSimilarityKeepThree" },
    { id: "otherLegs", label: "Kostnadsfaktor för avvikande delsträckor", help: "Hur mycket dyrare de delsträckor som skiljer sig får vara inom en grupp av liknande resor.",
      min: 1, max: 5, step: 0.1, def: 2.0, fmt: times, req: "filter.groupedOtherThanSameLegsMaxCostMultiplier", cfg: "itineraryFilters.groupedOtherThanSameLegsMaxCostMultiplier" },
    { id: "debug", type: "select", label: "Felsök filtren", help: "Visar resor som annars filtreras bort, med en etikett som anger vilket filter som tog bort dem.",
      options: [["OFF", "Av"], ["LIST_ALL", "Visa alla bortfiltrerade"], ["LIMIT_TO_SEARCH_WINDOW", "Bortfiltrerade inom sökfönstret"], ["LIMIT_TO_NUMBER_OF_ITINERARIES", "Bortfiltrerade upp till antal resor"]],
      def: "OFF", req: "filter.itineraryFilterDebugProfile", cfg: "itineraryFilters.debug", cfgMap: v => DEBUG_CFG[v] },
  ] },
];
const ITEMS = GROUPS.flatMap(g => g.items);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

class Weights {
  constructor(root) {
    this.root = root; this.listeners = [];
    root.innerHTML = GROUPS.map(g => `<fieldset class="wgroup"><legend>${esc(g.name)}</legend>
      ${g.help ? `<p class="help">${esc(g.help)}</p>` : ""}
      ${g.items.map(it => this.row(it)).join("")}</fieldset>`).join("");
    for (const it of ITEMS) {
      const el = this.el(it);
      el.addEventListener(it.type === "check" || it.type === "select" ? "change" : "input", () => this.changed(it));
      root.querySelector(`[data-reset="${it.id}"]`)?.addEventListener("click", () => { this.set(it, it.def); this.changed(it); });
      this.paint(it);
    }
  }
  row(it) {
    const id = `w-${it.id}`;
    const reset = `<button type="button" class="wreset" data-reset="${it.id}" hidden aria-label="Återställ ${esc(it.label)}" title="Återställ">↺</button>`;
    if (it.type === "check") return `<div class="wrow check-row"><label class="check"><input type="checkbox" id="${id}"><span>${esc(it.label)}</span></label>${reset}</div>`;
    const ctl = it.type === "select"
      ? `<select id="${id}">${it.options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")}</select>`
      : `<input type="range" id="${id}" min="${it.min}" max="${it.max}" step="${it.step}" value="${it.def}"><output for="${id}" id="${id}-out"></output>`;
    return `<div class="wrow"><div class="wlabel"><label for="${id}">${esc(it.label)}</label>${reset}</div>
      <div class="wctl${it.type === "select" ? " sel" : ""}">${ctl}</div>${it.help ? `<p class="whelp">${esc(it.help)}</p>` : ""}</div>`;
  }
  el(it) { return this.root.querySelector(`#w-${it.id}`); }
  get(it) {
    const el = this.el(it);
    if (it.type === "check") return el.checked;
    if (it.type === "select") return el.value;
    return +el.value;
  }
  set(it, v) {
    const el = this.el(it);
    if (it.type === "check") el.checked = !!v; else el.value = v;
    this.paint(it);
  }
  isChanged(it) {
    const v = this.get(it);
    return it.type === "range" || !it.type ? Math.abs(v - it.def) > 1e-9 : v !== it.def;
  }
  paint(it) {
    const out = this.root.querySelector(`#w-${it.id}-out`);
    if (out) out.textContent = it.fmt ? it.fmt(this.get(it)) : this.get(it);
    const ch = this.isChanged(it);
    this.el(it).closest(".wrow").classList.toggle("changed", ch);
    const r = this.root.querySelector(`[data-reset="${it.id}"]`); if (r) r.hidden = !ch;
  }
  changed(it) { this.paint(it); for (const f of this.listeners) f(); }
  onChange(f) { this.listeners.push(f); }
  count() { return ITEMS.filter(it => this.isChanged(it)).length; }
  reset() { for (const it of ITEMS) this.set(it, it.def); for (const f of this.listeners) f(); }

  page() { return this.get(ITEMS.find(i => i.id === "first")); }
  modeCosts() {
    return Object.fromEntries(ITEMS.filter(it => it.mode && this.isChanged(it)).map(it => [it.mode, this.get(it)]));
  }
  /** Lägg in ändrade värden i GraphQL-variablerna (vars.prefs, vars.filter, vars.searchWindow). */
  apply(vars) {
    for (const it of ITEMS) {
      if (!it.req || !this.isChanged(it)) continue;
      let v = this.get(it);
      if (it.int) v = Math.round(+v);
      setPath(vars, it.req, v);
    }
    return vars;
  }
  /** routingDefaults för router-config.json, plus lista över sådant som bara går att sätta per sökning. */
  toConfig(extra = {}) {
    const rd = {}, onlyReq = [];
    for (const it of ITEMS) {
      if (!this.isChanged(it)) continue;
      if (!it.cfg) { onlyReq.push(it.label); continue; }
      const v = this.get(it);
      setPath(rd, it.cfg, it.cfgMap ? it.cfgMap(v) : it.int ? Math.round(+v) : v);
    }
    for (const [k, v] of Object.entries(extra)) setPath(rd, k, v);
    return { config: { routingDefaults: rd }, onlyReq };
  }
  toParams(p) { for (const it of ITEMS) if (this.isChanged(it)) p.set(`w.${it.id}`, it.type === "check" ? "1" : this.get(it)); }
  fromParams(p) {
    let n = 0;
    for (const it of ITEMS) {
      const v = p.get(`w.${it.id}`);
      if (v == null) continue;
      this.set(it, it.type === "check" ? v === "1" : it.type === "select" ? v : +v); n++;
    }
    return n;
  }
}
window.Weights = Weights;
})();
