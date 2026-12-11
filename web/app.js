// Resesök mot OpenTripPlanner (GTFS GraphQL-API, planConnection) i SL-stil.
"use strict";
(async () => {
const $ = id => document.getElementById(id);
const TZ = "Europe/Stockholm";
const cfg = await fetch("config.json").then(r => r.json()).catch(() => ({}));
const OTP = (cfg.otp ?? "").replace(/\/$/, "");
const PLACES = (cfg.places || "https://platsuppslag.fly.dev").replace(/\/$/, "");
const QUERY = await fetch("plan.graphql").then(r => r.text());
// Störningsmeddelanden som bara är avsedda för skyltar (config.json → hideAlerts) visas inte.
const HIDE = (cfg.hideAlerts || []).map(r => ({
  header: r.header ? new RegExp(r.header, "i") : null, text: r.text ? new RegExp(r.text, "i") : null }));
const visibleAlerts = alerts => {
  const seen = new Set();
  return (alerts || []).filter(a => {
    if (HIDE.some(r => (r.header || r.text) && (!r.header || r.header.test(a.alertHeaderText || "")) && (!r.text || r.text.test(a.alertDescriptionText || "")))) return false;
    const k = `${a.alertHeaderText}|${a.alertDescriptionText}`;
    return !seen.has(k) && seen.add(k);
  });
};

// ---------- GraphQL ----------
async function gql(query, variables) {
  const r = await fetch(`${OTP}/otp/gtfs/v1`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!r.ok) throw new Error(`OTP svarade ${r.status}`);
  const d = await r.json();
  if (d.errors?.length) throw new Error(d.errors.map(e => e.message).join("; "));
  return d.data;
}

// ---------- störningar från SL Deviations (via serve.py), reserv: OTP:s meddelanden ----------
let DEV = null;   // null = inte tillgängligt → OTP:s meddelanden används
async function loadDeviations() {
  try {
    const d = await fetch("api/deviations").then(r => r.json());
    DEV = d.ok ? d.messages : null;
  } catch { DEV = null; }
}
await loadDeviations();
setInterval(loadDeviations, 60_000);
const DEV_MODE = { SUBWAY: ["METRO"], RAIL: ["TRAIN"], MONORAIL: ["TRAIN"], TRAM: ["TRAM", "TRAIN"], BUS: ["BUS"], COACH: ["BUS"], TROLLEYBUS: ["BUS"], FERRY: ["SHIP", "FERRY"] };
const normStop = s => String(s || "").toLowerCase().replace(/\s+(station|stn)$/, "").replace(/[^a-zåäöéü0-9]+/g, " ").trim();
/** Meddelanden som gäller en delsträcka: linjens störningar på sträckan, och hissar/entréer där man kliver på eller av. */
function legMessages(l) {
  if (!l.transitLeg) return [];
  if (DEV === null) return visibleAlerts(l.alerts).map(a => ({ category: "otp", header: a.alertHeaderText || "", details: a.alertDescriptionText || "" }));
  const modes = DEV_MODE[l.mode] || [];
  const line = String(l.route?.shortName ?? "");
  const ends = new Set([normStop(l.from.name), normStop(l.to.name)]);
  const all = new Set([...ends, ...(l.intermediatePlaces || []).map(p => normStop(p.name))]);
  const onLine = d => d.lines.some(x => x.designation === line && modes.includes(x.mode));
  return DEV.filter(d => {
    if (d.category === "info") return false;
    const stops = d.stops.map(normStop);
    if (d.category === "access") return stops.some(x => ends.has(x));
    return onLine(d) && (!stops.length || stops.some(x => all.has(x)));
  }).map(d => d.category !== "access" ? d
    : { ...d, at: d.stops.map(normStop).includes(normStop(l.from.name)) ? "from" : "to" }).sort((a, b) => (a.category === "access") - (b.category === "access") || b.importance - a.importance);
}

// status i toppfältet: ansluten, och när grafen byggdes (varning om datan är nyare än grafen)
const statusInfo = await fetch("api/status").then(r => r.ok ? r.json() : null).catch(() => null);
const graphText = () => {
  if (!statusInfo?.graph) return "";
  const t = new Date(statusInfo.graph * 1000).toLocaleString("sv-SE", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return statusInfo.stale?.length ? ` · graf ${t} – äldre än ${statusInfo.stale.join(" och ").toUpperCase()}, kör make graph` : ` · graf ${t}`;
};
gql("{ __typename }").then(() => {
  $("otp-status").textContent = "OTP ansluten" + graphText();
  $("otp-status").className = statusInfo?.stale?.length ? "dot bad" : "dot ok";
})
  .catch(() => { $("otp-status").textContent = "OTP svarar inte – kör make serve"; $("otp-status").className = "dot bad"; });

// ---------- tid ----------
const fmtTime = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const fmtDay = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const fmtYmd = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const hhmm = iso => fmtTime.format(new Date(iso));
const ymd = d => fmtYmd.format(d);   // 2026-12-11
function offset(d) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" }).formatToParts(d).find(x => x.type === "timeZoneName").value;
  return p === "GMT" ? "+00:00" : p.replace("GMT", "");
}
const localIso = (date, time) => `${date}T${time}:00${offset(new Date(`${date}T${time}:00Z`))}`;
function nowParts() {
  const d = new Date();
  return { date: ymd(d), time: fmtTime.format(d) };
}
function dayLabel(iso) {
  const d = new Date(iso), today = ymd(new Date()), tomorrow = ymd(new Date(Date.now() + 864e5));
  const k = ymd(d);
  if (k === today) return "I dag";
  if (k === tomorrow) return "I morgon";
  const s = fmtDay.format(d);
  return s[0].toUpperCase() + s.slice(1);
}
const mins = s => Math.max(1, Math.round(s / 60));
function durText(s) {
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} tim${m % 60 ? ` ${m % 60} min` : ""}`;
}
const distText = m => m >= 1000 ? `${(m / 1000).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} km` : `${Math.round(m / 10) * 10} m`;

// ---------- linjer och trafikslag ----------
const LOKALBANA = { 12: "#778da7", 21: "#b76933", 25: "#00a6a6", 26: "#00a6a6", 27: "#a05ea8", 28: "#a05ea8", 29: "#a05ea8" };
function lineInfo(leg) {
  const n = String(leg.route?.shortName ?? ""), num = parseInt(n, 10), mode = leg.mode;
  const railish = mode === "RAIL" || mode === "TRAM" || mode === "MONORAIL";
  let bg = "#4c5157", fg = "#fff", icon = "?", name = "Linje";
  if (mode === "SUBWAY") {
    icon = "T"; name = "Tunnelbana";
    bg = num === 13 || num === 14 ? "#d71d24" : num >= 17 && num <= 19 ? "#179d4d" : "#0071bc";
  } else if (railish && LOKALBANA[num]) { icon = "L"; name = "Lokalbana"; bg = LOKALBANA[num]; }
  else if (railish && (num === 30 || num === 31)) { icon = "L"; name = "Spårväg"; bg = "#f08a00"; fg = "#12151a"; }
  else if (railish && (num === 7 || num === 22)) { icon = "L"; name = "Spårväg"; bg = "#878787"; }
  else if (mode === "RAIL") { icon = "J"; name = num >= 40 && num <= 48 ? "Pendeltåg" : "Tåg"; bg = num >= 40 && num <= 48 ? "#e5559a" : "#4c5157"; }
  else if (mode === "TRAM") { icon = "L"; name = "Spårväg"; bg = "#878787"; }
  else if (mode === "FERRY") { icon = "≈"; name = "Båt"; bg = "#00868f"; }
  else if (["BUS", "COACH", "TROLLEYBUS"].includes(mode)) { icon = "B"; name = "Buss"; bg = "var(--bus)"; fg = "var(--bus-ink)"; }
  return { n, bg, fg, icon, name };
}
const badge = leg => {
  const l = lineInfo(leg);
  return `<span class="badge" title="${esc(l.name)} ${esc(l.n)}"><span class="mi" aria-hidden="true">${l.icon}</span><span class="line" style="--lc:${l.bg};--lt:${l.fg}">${esc(l.n)}</span></span>`;
};
const WALK_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="13.5" cy="3.8" r="2.2" fill="currentColor"/><path d="M12.6 8.2 10.4 15l-2.9 6.2M12.6 8.2l3 3.2 3.1 1M12.6 8.2l-3.4 1.9-1.6 3.6M11.3 13.2l3.1 3 1.2 5" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const WARN_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 3 2 21h20L12 3z" fill="#f5b400" stroke="#12151a" stroke-width="1.2" stroke-linejoin="round"/><path d="M12 10v5M12 17.6v.1" stroke="#12151a" stroke-width="2.2" stroke-linecap="round"/></svg>`;
const LIFT_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3" fill="currentColor"/><path d="M9 7.5 7 10h4L9 7.5zM9 16.5 7 14h4l-2 2.5z" fill="var(--page)"/><path d="M14 6.5h4v11h-4z" fill="none" stroke="var(--page)" stroke-width="1.6"/></svg>`;
const MSG_ICON = { traffic: WARN_SVG, access: LIFT_SVG };
const INFO_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3" fill="currentColor"/><path d="M12 10.5v6M12 7.2v.1" stroke="var(--page)" stroke-width="2.4" stroke-linecap="round"/></svg>`;
const CHEV = `<svg class="chev" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Tid med realtid: ny tid i rött och tidtabellstiden överstruken när avvikelsen är minst en minut.
function timeHtml(lt, { block = false } = {}) {
  const sched = hhmm(lt.scheduledTime);
  const est = lt.estimated?.time ? hhmm(lt.estimated.time) : null;
  if (est && est !== sched) return `<span class="late">${est}</span><span class="sched${block ? " block" : ""}" aria-label="ordinarie tid ${sched}">${sched}</span>`;
  return sched;
}
const realTime = lt => lt.estimated?.time || lt.scheduledTime;

// ---------- formulär ----------
const from = new PlaceInput($("f-from"), { id: "from", api: PLACES });
const to = new PlaceInput($("f-to"), { id: "to", api: PLACES });
const via = new PlaceInput($("f-via"), { id: "via", api: PLACES });
const W = new Weights($("weights-groups"));

$("swap").addEventListener("click", () => {
  const a = from.value, b = to.value, ta = from.input.value, tb = to.input.value;
  from.set(b); to.set(a);
  if (!b) from.input.value = tb;
  if (!a) to.input.value = ta;
  from.updateClear(); to.updateClear();
});

const whenVal = () => document.querySelector("input[name=when]:checked").value;
for (const r of document.querySelectorAll("input[name=when]")) r.addEventListener("change", () => {
  $("datetime").hidden = whenVal() === "now";
  if (!$("date").value) { const n = nowParts(); $("date").value = n.date; $("time").value = n.time; }
});
$("filters-toggle").addEventListener("click", e => {
  const open = e.currentTarget.getAttribute("aria-expanded") !== "true";
  e.currentTarget.setAttribute("aria-expanded", String(open));
  e.currentTarget.querySelector("span").textContent = open ? "Stäng resefilter" : "Anpassa resefilter";
  $("filters").hidden = !open;
});
$("weights-toggle").addEventListener("click", e => {
  const open = e.currentTarget.getAttribute("aria-expanded") !== "true";
  e.currentTarget.setAttribute("aria-expanded", String(open));
  $("weights").hidden = !open;
  document.body.classList.toggle("wmode", open);
});
function weightsCount() {
  const n = W.count();
  $("weights-count").hidden = !n;
  $("weights-count").textContent = `${n} ändrade`;
}
let wTimer = null;
W.onChange(() => {
  weightsCount();
  if (!$("export").hidden) showExport();
  clearTimeout(wTimer);
  if (state.from && state.to) wTimer = setTimeout(run, 450);
});
$("weights-reset").addEventListener("click", () => W.reset());
function showExport() {
  const f = readForm();
  const extra = f.slack ? { transferSlack: f.slack } : {};
  const { config, onlyReq } = W.toConfig(extra);
  $("export-json").textContent = JSON.stringify(config, null, 2);
  $("export-note").textContent = (Object.keys(config.routingDefaults).length ? "Klistra in under routingDefaults i config/router-config.json och starta om OTP (ingen ny graf behövs)." : "Inga ändrade värden att exportera.")
    + (onlyReq.length ? ` Kan bara sättas per sökning: ${onlyReq.join(", ")}.` : "");
  $("export").hidden = false;
}
$("weights-export").addEventListener("click", () => $("export").hidden ? showExport() : ($("export").hidden = true));
$("export-copy").addEventListener("click", async e => {
  try { await navigator.clipboard.writeText($("export-json").textContent); e.target.textContent = "Kopierat"; }
  catch { e.target.textContent = "Markera och kopiera manuellt"; }
  setTimeout(() => e.target.textContent = "Kopiera", 2000);
});
for (const r of document.querySelectorAll("input[name=prio]")) r.addEventListener("change", () => state.from && run());
const ALT = cfg.alternatives || null;
if (ALT && ALT.default === false) document.querySelector("input[name=view][value=next]").checked = true;
if (!ALT) document.querySelector(".view").hidden = true;
for (const r of document.querySelectorAll("input[name=view]")) r.addEventListener("change", () => state.from && run());
const viewVal = () => ALT ? document.querySelector("input[name=view]:checked").value : "next";

const ALL_MODES = ["SUBWAY", "RAIL", "TRAM", "FERRY", "BUS"];
const EXTRA_MODES = { RAIL: ["MONORAIL"], BUS: ["COACH", "TROLLEYBUS"], FERRY: [] };
const checkedModes = () => [...document.querySelectorAll("input[name=mode]:checked")].map(i => i.value);

function readForm() {
  const when = whenVal();
  let dateTime;
  if (when === "now") dateTime = { earliestDeparture: localIso(...Object.values(nowParts())) };
  else {
    const iso = localIso($("date").value || nowParts().date, $("time").value || nowParts().time);
    dateTime = when === "dep" ? { earliestDeparture: iso } : { latestArrival: iso };
  }
  return {
    when, date: $("date").value, time: $("time").value, dateTime,
    modes: checkedModes(), wheelchair: $("wheelchair").checked,
    maxtr: $("maxtr").value, slack: $("slack").value,
    prio: document.querySelector("input[name=prio]:checked").value,
    view: viewVal(),
  };
}

function variables(s, page = {}) {
  const loc = v => ({ label: v.name, location: { coordinate: { latitude: v.lat, longitude: v.lon } } });
  const n = W.page();
  const vars = { from: loc(s.from), to: loc(s.to), dateTime: s.f.dateTime, first: n, ...page };
  if (page.before) { delete vars.first; vars.last = n; }
  const costs = W.modeCosts();
  if ((s.f.modes.length && s.f.modes.length < ALL_MODES.length) || Object.keys(costs).length) {
    const ms = s.f.modes.length ? s.f.modes : ALL_MODES;
    vars.modes = { transit: { transit: ms.flatMap(m => [m, ...(EXTRA_MODES[m] || [])].map(mode =>
      costs[m] != null ? { mode, cost: { reluctance: costs[m] } } : { mode })) } };
  }
  const transfer = {};
  if (s.f.maxtr !== "") transfer.maximumTransfers = +s.f.maxtr;
  if (s.f.slack) transfer.slack = s.f.slack;
  if (s.f.prio === "fewer") transfer.cost = 1200;
  const prefs = {};
  if (Object.keys(transfer).length) prefs.transit = { transfer };
  if (s.f.wheelchair) prefs.accessibility = { wheelchair: { enabled: true } };
  if (Object.keys(prefs).length) vars.prefs = prefs;
  if (s.via) vars.via = [{ visit: { label: s.via.name, coordinate: { latitude: s.via.lat, longitude: s.via.lon } } }];
  return W.apply(vars);
}

// ---------- sökning ----------
const state = { trips: [], page: null, open: null };
const ERRORS = {
  NO_TRANSIT_CONNECTION: "Vi hittade ingen resa med kollektivtrafik för din sökning.",
  NO_TRANSIT_CONNECTION_IN_SEARCH_WINDOW: "Inga resor i det här tidsintervallet. Prova en annan tid.",
  OUTSIDE_SERVICE_PERIOD: "Tidpunkten ligger utanför perioden som tidtabellen i grafen täcker.",
  OUTSIDE_BOUNDS: "Platsen ligger utanför kartområdet.",
  LOCATION_NOT_FOUND: "Platsen kunde inte kopplas till gatunätet.",
  NO_STOPS_IN_RANGE: "Det finns inga hållplatser nära platsen.",
  WALKING_BETTER_THAN_TRANSIT: "Det går fortare att gå hela vägen.",
};

$("search").addEventListener("submit", async e => {
  e.preventDefault();
  const err = $("formerror"); err.hidden = true;
  const btn = e.submitter || document.querySelector(".primary");
  btn.setAttribute("aria-busy", "true");
  try {
    const [a, b] = await Promise.all([from.resolve(), to.resolve()]);
    const v = via.input.value.trim() ? await via.resolve() : null;
    if (!a || !b) { err.textContent = !a ? "Välj var du vill åka från." : "Välj vart du vill åka."; err.hidden = false; return; }
    state.from = a; state.to = b; state.via = v;
    await run({ scroll: true });
  } catch (x) {
    err.textContent = x.message; err.hidden = false;
  } finally { btn.removeAttribute("aria-busy"); }
});

async function run({ scroll = false } = {}) {
  state.f = readForm();
  if (state.f.view === "routes") return runRoutes({ scroll });
  $("results").hidden = false;
  if (!state.trips.length) $("list").innerHTML = `<p class="loading">Söker resor …</p>`;
  else $("list").style.opacity = ".5";
  syncUrl();
  try {
    const d = (await gql(QUERY, variables(state))).planConnection;
    state.page = d.pageInfo;
    state.trips = d.edges.map(e => e.node);
    $("list").style.opacity = "";
    state.errors = d.routingErrors;
    render();
    if (scroll) $("results").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (x) {
    state.trips = []; $("list").style.opacity = "";
    $("list").innerHTML = `<div class="empty">Sökningen misslyckades: ${esc(x.message)}</div>`;
    $("earlier").disabled = $("later").disabled = true;
  }
}

const tripKey = t => t.legs.map(l => `${l.mode}${l.route?.shortName ?? ""}@${l.start.scheduledTime}`).join("|");
async function more(dir) {
  if (state.f?.view === "routes") return moreRoutes(dir);
  const btn = $(dir === "earlier" ? "earlier" : "later");
  const page = dir === "earlier" ? { before: state.page.startCursor } : { after: state.page.endCursor };
  btn.disabled = true;
  try {
    const d = (await gql(QUERY, variables(state, page))).planConnection;
    const seen = new Set(state.trips.map(tripKey));
    const fresh = d.edges.map(e => e.node).filter(t => !seen.has(tripKey(t)));
    if (dir === "earlier") { state.trips = [...fresh, ...state.trips]; state.page.startCursor = d.pageInfo.startCursor; state.page.hasPreviousPage = d.pageInfo.hasPreviousPage; }
    else { state.trips = [...state.trips, ...fresh]; state.page.endCursor = d.pageInfo.endCursor; state.page.hasNextPage = d.pageInfo.hasNextPage; }
    render();
  } finally { btn.disabled = false; render(); }
}
$("earlier").addEventListener("click", () => more("earlier"));
$("later").addEventListener("click", () => more("later"));

// ---------- läget "Olika vägar" (som Google) ----------
// Flera sökprofiler (config.json → alternatives.profiles) körs parallellt och slås ihop.
// En rad per väg (kombination av linjer), den med tidigast ankomst, sorterat på ankomst.
const isObj = o => o && typeof o === "object" && !Array.isArray(o);
const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b || {})) o[k] = isObj(v) && isObj(o[k]) ? merge(o[k], v) : v; return o; };
const routeSig = t => t.legs.filter(l => l.transitLeg).map(l => `${l.mode}:${l.route?.shortName ?? ""}`).join("+") || "gång";
async function routesBatch(dateTime) {
  const base = variables({ ...state, f: { ...state.f, dateTime } });
  delete base.after; delete base.before; delete base.last;
  base.first = ALT.perQuery || 12;
  if (!base.searchWindow && ALT.searchWindow) base.searchWindow = ALT.searchWindow;
  const sim = ALT.similarity ?? 0.99;
  base.filter = merge({ groupSimilarityKeepOne: sim, groupSimilarityKeepThree: sim }, base.filter);
  const res = await Promise.all((ALT.profiles || [{ prefs: {} }]).map(p =>
    gql(QUERY, { ...base, prefs: merge(base.prefs, p.prefs) }).then(d => d.planConnection).catch(() => null)));
  const ok = res.filter(Boolean);
  if (!ok.length) throw new Error("Ingen av sökprofilerna gav svar");
  const best = new Map();
  for (const t of ok.flatMap(r => r.edges.map(e => e.node))) {
    if ((t.systemNotices || []).length) continue;            // bortfiltrerade (felsökningsläget) visas inte här
    const k = routeSig(t), cur = best.get(k);
    if (!cur || realTime(t.legs.at(-1).end) < realTime(cur.legs.at(-1).end)) best.set(k, t);
  }
  const trips = [...best.values()].sort((a, b) => new Date(realTime(a.legs.at(-1).end)) - new Date(realTime(b.legs.at(-1).end)));
  return { trips: trips.slice(0, ALT.max || 8), errors: ok.flatMap(r => r.routingErrors) };
}
async function runRoutes({ scroll }) {
  $("results").hidden = false;
  if (!state.trips.length) $("list").innerHTML = `<p class="loading">Söker resor …</p>`; else $("list").style.opacity = ".5";
  syncUrl();
  try {
    const b = await routesBatch(state.f.dateTime);
    state.trips = b.trips; state.errors = b.errors; state.page = null;
    $("list").style.opacity = "";
    render();
    if (scroll) $("results").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (x) {
    state.trips = []; $("list").style.opacity = "";
    $("list").innerHTML = `<div class="empty">Sökningen misslyckades: ${esc(x.message)}</div>`;
  }
}
const isoPlus = (iso, min) => { const d = new Date(new Date(iso).getTime() + min * 60000); return localIso(ymd(d), fmtTime.format(d)); };
async function moreRoutes(dir) {
  const btn = $(dir === "earlier" ? "earlier" : "later");
  btn.disabled = true;
  try {
    const starts = state.trips.map(t => realTime(t.legs[0].start)).sort();
    const dateTime = dir === "later"
      ? { earliestDeparture: isoPlus(starts.at(-1), 1) }
      : { latestArrival: isoPlus(state.trips.map(t => realTime(t.legs.at(-1).end)).sort()[0], -1) };
    const b = await routesBatch(dateTime);
    const seen = new Set(state.trips.map(tripKey));
    const fresh = b.trips.filter(t => !seen.has(tripKey(t)));
    state.trips = dir === "later" ? [...state.trips, ...fresh] : [...fresh, ...state.trips];
  } finally { btn.disabled = false; render(); }
}

// ---------- resultatlista ----------
function render() {
  const list = $("list");
  $("earlier").disabled = state.f?.view === "routes" ? !state.trips.length : !state.page?.startCursor;
  $("later").disabled = state.f?.view === "routes" ? !state.trips.length : !state.page?.endCursor;
  if (!state.trips.length) {
    const msg = (state.errors || []).map(e => ERRORS[e.code] || e.description).filter(Boolean)[0] || "Vi hittade inga resor för din sökning.";
    list.innerHTML = `<div class="empty">${esc(msg)}</div>`;
    return;
  }
  const trips = state.f?.view === "routes" ? state.trips
    : [...state.trips].sort((a, b) => new Date(realTime(a.legs[0].start)) - new Date(realTime(b.legs[0].start)));
  let lastDay = null, html = "";
  trips.forEach((t, i) => {
    const day = dayLabel(t.legs[0].start.scheduledTime);
    if (day !== lastDay) { html += `<h2 class="day">${esc(day)}</h2>`; lastDay = day; }
    html += tripHtml(t, tripKey(t));
  });
  list.innerHTML = html;
  for (const el of list.querySelectorAll(".trip")) {
    el.querySelector(".head").addEventListener("click", () => toggle(el, trips.find(t => tripKey(t) === el.dataset.key)));
    if (el.dataset.key === state.open) toggle(el, trips.find(t => tripKey(t) === el.dataset.key), true);
  }
}

function tripHtml(t, key) {
  const first = t.legs[0], last = t.legs[t.legs.length - 1];
  const transit = t.legs.filter(l => l.transitLeg);
  const fromName = transit[0]?.from.name || first.from.name, toName = transit.at(-1)?.to.name || last.to.name;
  const legsRow = t.legs.map(l => l.transitLeg ? badge(l)
      : mins(l.duration) >= 2 || t.legs.length === 1 ? `<span class="walk" title="Gå ${distText(l.distance)}">${WALK_SVG}</span>` : "")
    .filter(Boolean).join(`<span class="sep" aria-hidden="true">›</span>`);
  const msgs = t.legs.flatMap(legMessages);
  const flag = msgs.some(m => m.category === "traffic") ? ["traffic", "Störning på resan"]
    : msgs.some(m => m.category === "access") ? ["access", "Avstängd hiss eller entré på resan"]
    : msgs.length ? ["otp", "Trafikinformation finns"] : null;
  const label = `${hhmm(realTime(first.start))} till ${hhmm(realTime(last.end))}, ${durText(t.duration)}, ${t.numberOfTransfers} byten`;
  return `<article class="trip" data-key="${esc(key)}">
    <button type="button" class="head" aria-expanded="false" aria-label="${esc(label)}">
      <span>
        <span class="times">${timeHtml(first.start)}<span class="arrow" aria-hidden="true">→</span>${timeHtml(last.end)}</span>
        <span class="route" style="display:block">${esc(fromName)} → ${esc(toName)}</span>
        <span class="legs">${legsRow}${flag ? `<span class="alertflag ${flag[0]}" title="${flag[1]}">${MSG_ICON[flag[0]] || INFO_SVG}<span class="sr">${flag[1]}</span></span>` : ""}</span>
        ${(t.systemNotices || []).map(n => `<span class="notice" title="${esc(n.text || "")}">Bortfiltrerad: ${esc(n.tag)}</span>`).join("")}
      </span>
      <span><span class="dur">${durText(t.duration)}</span><span class="cost" title="Generaliserad kostnad (lägre är bättre)">kostnad ${t.generalizedCost?.toLocaleString("sv-SE") ?? "–"}</span>${CHEV}</span>
    </button>
  </article>`;
}

// ---------- detaljvy ----------
let map = null;
function toggle(el, t, force = false) {
  const wasOpen = el.classList.contains("open");
  for (const o of document.querySelectorAll(".trip.open")) {
    o.classList.remove("open"); o.querySelector(".head").setAttribute("aria-expanded", "false"); o.querySelector(".detail")?.remove();
  }
  if (map) { map.remove(); map = null; }
  if (wasOpen && !force) { state.open = null; return; }
  state.open = el.dataset.key;
  el.classList.add("open");
  el.querySelector(".head").setAttribute("aria-expanded", "true");
  const d = document.createElement("div");
  d.className = "detail";
  d.innerHTML = `<div>${timelineHtml(t)}</div><div class="map" id="map" role="img" aria-label="Karta över resan"></div>`;
  el.append(d);
  drawMap(t);
}

function platform(place, leg) {
  const p = place.stop?.platformCode;
  if (!p) return "";
  return `<span class="chip">${leg.mode === "RAIL" || leg.mode === "SUBWAY" || leg.mode === "TRAM" ? "Spår" : "Läge"} ${esc(p)}</span>`;
}

// Hissar, rulltrappor, trappor och entréer längs en gångsträcka (från OSM via OTP).
const lvl = l => l ? String(l.name ?? l.level).replace(/^-/, "−") : "";
function walkFeatures(l) {
  const out = [];
  for (const s of l.steps || []) {
    const f = s.feature;
    if (!f) continue;
    const dir = f.verticalDirection === "UP" ? " upp" : f.verticalDirection === "DOWN" ? " ned" : "";
    const lv = f.from && f.to ? ` från plan ${lvl(f.from)} till ${lvl(f.to)}` : "";
    if (f.__typename === "ElevatorUse") out.push(["lift", `Hiss${dir}${lv}`]);
    else if (f.__typename === "EscalatorUse") out.push(["escalator", `Rulltrappa${dir}${lv}`]);
    else if (f.__typename === "StairsUse") out.push(["stairs", `Trappor${dir}${lv}`]);
    else if (f.__typename === "Entrance") out.push(["entrance", `Entré${f.name ? ` ${f.name}` : ""}${f.publicCode ? ` (${f.publicCode})` : ""}`
      + (f.wheelchairAccessible === "NOT_POSSIBLE" ? " – inte tillgänglig med rullstol" : f.wheelchairAccessible === "POSSIBLE" ? " – tillgänglig med rullstol" : "")]);
  }
  return out.filter((x, i) => i === 0 || x[1] !== out[i - 1][1]);
}
const FEAT_ICON = { lift: "⇅", escalator: "⤴", stairs: "▤", entrance: "⇥" };
const featHtml = l => {
  const f = walkFeatures(l);
  return f.length ? `<ul class="feat">${f.map(([k, t]) => `<li class="${k}"><span aria-hidden="true">${FEAT_ICON[k]}</span>${esc(t)}</li>`).join("")}</ul>` : "";
};
const msgHtml = m => `<div class="alert ${m.category}">${MSG_ICON[m.category] || INFO_SVG}<div>${m.header ? `<strong>${esc(m.header)}</strong>` : ""}${m.details ? `<p>${esc(m.details).replace(/\n+/g, "<br>")}</p>` : ""}</div></div>`;
function timelineHtml(t) {
  const items = [];
  t.legs.forEach((l, i) => {
    if (l.transitLeg) {
      const li = lineInfo(l);
      const stops = l.intermediatePlaces || [];
      items.push(`<li class="leg" style="--lc:${li.bg}">
        <span class="t">${timeHtml(l.start, { block: true })}</span><span class="bar"></span>
        <div class="body">
          <div class="stopname"><span>${esc(l.from.name)}</span>${badge(l)}</div>
          <div class="meta">${platform(l.from, l)}</div>
          <div class="desc">${esc(li.name)} ${esc(li.n)}${l.headsign ? ` mot ${esc(l.headsign)}` : ""}${l.route?.agency?.name ? ` <span style="color:var(--muted)">· ${esc(l.route.agency.name)}</span>` : ""}</div>
          ${legMessages(l).filter(m => m.at !== "to").map(msgHtml).join("")}
          ${stops.length ? `<details class="stops"><summary>Visa ${stops.length} ${stops.length === 1 ? "hållplats" : "hållplatser"}</summary><ol>${
            stops.map(s => `<li><span>${s.arrival ? timeHtml(s.arrival) : ""}</span><span>${esc(s.name)}</span></li>`).join("")}</ol></details>` : ""}
        </div>
      </li>
      <li class="leg end" style="--lc:${li.bg}">
        <span class="t">${timeHtml(l.end, { block: true })}</span><span class="bar"></span>
        <div class="body"><div class="stopname"><span>${esc(l.to.name)}</span></div><div class="meta">${platform(l.to, l)}</div>
          ${legMessages(l).filter(m => m.at === "to").map(msgHtml).join("")}</div>
      </li>`);
    } else {
      const firstLeg = i === 0;
      items.push(`<li class="leg walking${firstLeg ? "" : " nodot"}">
        <span class="t">${firstLeg ? timeHtml(l.start, { block: true }) : ""}</span><span class="bar"></span>
        <div class="body">
          ${firstLeg ? `<div class="stopname"><span>${esc(l.from.name)}</span></div>` : ""}
          <div class="walkdesc"><span class="walk">${WALK_SVG}</span> Gå ${distText(l.distance)}, ca ${mins(l.duration)} min</div>
          ${featHtml(l)}
        </div>
      </li>`);
      if (i === t.legs.length - 1) items.push(`<li class="leg end walking">
        <span class="t">${timeHtml(l.end, { block: true })}</span><span class="bar"></span>
        <div class="body"><div class="stopname"><span>${esc(l.to.name)}</span></div></div>
      </li>`);
    }
  });
  const walked = t.legs.filter(l => !l.transitLeg).reduce((s, l) => s + l.distance, 0);
  return `<ol class="tl">${items.join("")}</ol>
    <p class="summary">${durText(t.duration)} · ${t.numberOfTransfers === 0 ? "inga byten" : `${t.numberOfTransfers} ${t.numberOfTransfers === 1 ? "byte" : "byten"}`} · ${distText(walked)} gång</p>`;
}

// ---------- karta ----------
function decode(str) {   // Google encoded polyline, precision 5
  let i = 0, lat = 0, lon = 0; const pts = [];
  while (i < str.length) {
    for (const k of [0, 1]) {
      let b, shift = 0, res = 0;
      do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
      const v = res & 1 ? ~(res >> 1) : res >> 1;
      if (k === 0) lat += v; else lon += v;
    }
    pts.push([lat / 1e5, lon / 1e5]);
  }
  return pts;
}
// CSS-variabler (t.ex. bussfärgen) behöver lösas upp till riktiga färger för kartan.
const cssColor = c => c.startsWith("var(") ? getComputedStyle(document.documentElement).getPropertyValue(c.slice(4, -1)).trim() : c;
function drawMap(t) {
  if (!window.L) return;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  map = L.map("map", { zoomControl: true, scrollWheelZoom: false, attributionControl: true });
  // CARTO (Positron/Dark Matter) med nyckel i config, annars OpenStreetMaps egna kartbilder.
  if (cfg.cartoKey) L.tileLayer(`https://basemaps.cartocdn.com/rastertiles/${dark ? "dark_all" : "light_all"}/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(cfg.cartoKey)}`, {
    maxZoom: 19, attribution: "© OpenStreetMap contributors, © CARTO",
  }).addTo(map);
  else L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  const bounds = [];
  for (const l of t.legs) {
    const pts = l.legGeometry?.points ? decode(l.legGeometry.points) : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
    bounds.push(...pts);
    if (l.transitLeg) {
      const c = cssColor(lineInfo(l).bg);
      L.polyline(pts, { color: c, weight: 6, opacity: .95 }).addTo(map);
      for (const s of l.intermediatePlaces || []) L.circleMarker([s.lat, s.lon], { radius: 3, color: c, weight: 2, fillColor: "#fff", fillOpacity: 1 }).bindTooltip(s.name).addTo(map);
      for (const p of [l.from, l.to]) L.circleMarker([p.lat, p.lon], { radius: 5, color: c, weight: 3, fillColor: "#fff", fillOpacity: 1 }).bindTooltip(p.name).addTo(map);
    } else {
      L.polyline(pts, { color: dark ? "#c1c2c6" : "#4c5157", weight: 4, dashArray: "2 8", lineCap: "round" }).addTo(map);
    }
  }
  const label = (p, text) => L.marker([p.lat, p.lon], { icon: L.divIcon({ className: "", html: `<span class="mlabel">${text}</span>`, iconSize: [0, 0] }), keyboard: false }).addTo(map);
  label(t.legs[0].from, "Start");
  label(t.legs.at(-1).to, "Framme");
  map.fitBounds(bounds, { padding: [28, 28] });
}

// ---------- URL ----------
function enc(v) { return v ? `${v.lat.toFixed(5)},${v.lon.toFixed(5)},${v.label}` : null; }
function dec(s) {
  if (!s) return null;
  const [lat, lon, ...rest] = s.split(","); const label = rest.join(",");
  return { lat: +lat, lon: +lon, label, name: label.replace(/ \([^)]*\)$/, "") };
}
function syncUrl() {
  const p = new URLSearchParams();
  p.set("from", enc(state.from)); p.set("to", enc(state.to));
  if (state.via) p.set("via", enc(state.via));
  const f = state.f;
  if (f.when !== "now") { p.set("when", f.when); p.set("date", f.date); p.set("time", f.time); }
  if (f.modes.length < ALL_MODES.length) p.set("modes", f.modes.join(","));
  if (f.wheelchair) p.set("stegfritt", "1");
  if (f.maxtr !== "") p.set("byten", f.maxtr);
  if (f.slack) p.set("bytestid", f.slack);
  if (f.prio === "fewer") p.set("prio", "fewer");
  if (ALT && f.view !== (ALT.default === false ? "next" : "routes")) p.set("visa", f.view);
  W.toParams(p);
  history.replaceState(null, "", `?${p}`);
}
(function restore() {
  const p = new URLSearchParams(location.search);
  const a = dec(p.get("from")), b = dec(p.get("to")), v = dec(p.get("via"));
  if (a) from.set(a);
  if (b) to.set(b);
  if (v) via.set(v);
  if (p.get("when")) {
    document.querySelector(`input[name=when][value=${p.get("when")}]`)?.click();
    if (p.get("date")) $("date").value = p.get("date");
    if (p.get("time")) $("time").value = p.get("time");
  }
  if (p.get("modes")) { const m = p.get("modes").split(","); for (const i of document.querySelectorAll("input[name=mode]")) i.checked = m.includes(i.value); }
  $("wheelchair").checked = p.get("stegfritt") === "1";
  if (p.get("byten")) $("maxtr").value = p.get("byten");
  if (p.get("bytestid")) $("slack").value = p.get("bytestid");
  if (p.get("prio") === "fewer") document.querySelector("input[name=prio][value=fewer]").checked = true;
  if (ALT && p.get("visa")) { const r = document.querySelector(`input[name=view][value=${p.get("visa")}]`); if (r) r.checked = true; }
  if (["modes", "stegfritt", "byten", "bytestid", "via"].some(k => p.get(k))) $("filters-toggle").click();
  if (W.fromParams(p)) { weightsCount(); $("weights-toggle").click(); }
  if (a && b) { state.from = a; state.to = b; state.via = v; run(); }
})();
})();
