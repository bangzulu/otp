// Resesök mot OpenTripPlanner (GTFS GraphQL-API, planConnection) i SL-stil.
"use strict";
(async () => {
// Gemensamt UI från navet (linjebrickor, ikoner, platsuppslag, kartbakgrund); reservkopia i ui/ om navet inte svarar
const UI = await import("https://navet-api.fly.dev/ui/v1/komponenter.js").catch(() => import("./ui/komponenter.js"));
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
function lineInfo(leg) {
  const l = UI.linjeInfo({ mode: leg.mode, linje: leg.route?.shortName ?? "" });
  return { n: l.linje, bg: l.bg, fg: l.fg, icon: l.bokstav, name: l.namn };
}
const badge = leg => UI.linjebrickaHtml({ mode: leg.mode, linje: leg.route?.shortName ?? "" });
const WALK_SVG = UI.ikon("gang");
const MSG_ICON = { traffic: UI.ikon("storning"), access: UI.ikon("hiss") };
const INFO_SVG = UI.ikon("info");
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

// ---------- stor karta (test): välj Från/Till genom att klicka, alla resförslag ritas ----------
const big = L.map("bigmap", { zoomControl: true, scrollWheelZoom: true }).setView([59.3293, 18.0686], 11);
UI.kartbakgrund(L, { cartoNyckel: cfg.cartoKey || "" }).addTo(big);
// Kartan byter storlek (lika hög som sökboxen, sedan högre när resultaten visas): Leaflet behöver veta det
new ResizeObserver(() => big.invalidateSize({ pan: false })).observe($("bigmap"));
const tripsLayer = L.layerGroup().addTo(big), pinLayer = L.layerGroup().addTo(big);
const pins = {};
const pointValue = p => ({ lat: +p.lat.toFixed(6), lon: +p.lng.toFixed(6), name: "Vald punkt", label: "Vald punkt på kartan" });
function pin(which, v) {
  if (pins[which]) { pinLayer.removeLayer(pins[which]); delete pins[which]; }
  if (!v) return;
  const m = L.marker([v.lat, v.lon], { draggable: true, keyboard: false, title: `${which === "from" ? "Från" : "Till"}: ${v.name}`,
    icon: L.divIcon({ className: `pin pin-${which}`, html: `<span>${which === "from" ? "Från" : "Till"}</span>`, iconSize: [0, 0] }) });
  m.on("dragend", () => { (which === "from" ? from : to).set(pointValue(m.getLatLng())); autoSearch(); });
  pinLayer.addLayer(m); pins[which] = m;
  if (!state.trips.length) fitPins();
}
function fitPins() {
  const ps = Object.values(pins).map(m => m.getLatLng());
  if (ps.length === 2) big.fitBounds(L.latLngBounds(ps), { padding: [60, 60], maxZoom: 15 });
  else if (ps.length === 1 && !big.getBounds().contains(ps[0])) big.panTo(ps[0]);
}
let fromMap = false;
function autoSearch() {
  if (!from.value || !to.value) return;
  fromMap = true;
  $("search").requestSubmit();
}
big.on("click", e => {
  const div = document.createElement("div");
  div.className = "mapchoice";
  div.innerHTML = `<button type="button" data-w="from">Res från här</button><button type="button" data-w="to">Res hit</button>`;
  const pop = L.popup({ closeButton: true, autoPanPadding: [24, 24] }).setLatLng(e.latlng).setContent(div).openOn(big);
  div.addEventListener("click", ev => {
    const w = ev.target.closest("button")?.dataset.w;
    if (!w) return;
    (w === "from" ? from : to).set(pointValue(e.latlng));
    big.closePopup(pop);
    autoSearch();
  });
  div.querySelector("button").focus({ preventScroll: true });
});

// Alla resförslag på kartan. Öppnad (eller hovrad) resa i full färg ovanpå, övriga grå.
let hoverKey = null;
function drawTrips(fit = false) {
  tripsLayer.clearLayers();
  const trips = state.trips || [];
  if (!trips.length) { if (fit) fitPins(); return; }
  const sel = state.open || hoverKey;
  const gang = UI.farg("var(--muted)"), prick = UI.farg("var(--page)"), gra = UI.farg("var(--neutral)");
  const all = [], selPts = [];
  const order = [...trips].sort((a, b) => (tripKey(a) === sel) - (tripKey(b) === sel));   // vald sist = överst
  for (const t of order) {
    const k = tripKey(t), focus = k === sel, dim = sel && !focus;
    const grp = L.featureGroup();
    for (const l of t.legs) {
      const pts = l.legGeometry?.points ? decode(l.legGeometry.points) : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
      all.push(...pts); if (focus) selPts.push(...pts);
      const opt = { bubblingMouseEvents: false };
      if (l.transitLeg) {
        const c = UI.farg(lineInfo(l).bg);
        if (focus) L.polyline(pts, { ...opt, color: prick, weight: 10, opacity: .9 }).addTo(grp);
        L.polyline(pts, { ...opt, color: dim ? gra : c, weight: focus ? 6 : 4, opacity: dim ? .5 : .9 }).addTo(grp);
        if (focus) {
          for (const s of l.intermediatePlaces || []) L.circleMarker([s.lat, s.lon], { ...opt, radius: 3, color: c, weight: 2, fillColor: prick, fillOpacity: 1 }).bindTooltip(s.name).addTo(grp);
          for (const p of [l.from, l.to]) L.circleMarker([p.lat, p.lon], { ...opt, radius: 5, color: c, weight: 3, fillColor: prick, fillOpacity: 1 }).bindTooltip(p.name).addTo(grp);
        }
      } else {
        L.polyline(pts, { ...opt, color: gang, weight: focus ? 4 : 3, dashArray: "2 8", lineCap: "round", opacity: dim ? .5 : 1 }).addTo(grp);
      }
      L.polyline(pts, { ...opt, color: "#000", weight: 18, opacity: 0 }).addTo(grp);   // större klickyta
    }
    grp.on("click", () => openTrip(k));
    grp.on("mouseover", () => { if (!state.open && hoverKey !== k) { hoverKey = k; markHover(); drawTrips(); } });
    grp.on("mouseout", () => { if (!state.open && hoverKey === k) { hoverKey = null; markHover(); drawTrips(); } });
    grp.addTo(tripsLayer);
  }
  if (fit) big.fitBounds(L.latLngBounds(selPts.length ? selPts : all), { padding: [40, 40] });
}
function markHover() {
  for (const el of document.querySelectorAll(".trip")) el.classList.toggle("hover", el.dataset.key === hoverKey);
}
function openTrip(k) {
  const el = [...document.querySelectorAll(".trip")].find(x => x.dataset.key === k);
  if (!el) return;
  if (!el.classList.contains("open")) el.querySelector(".head").click();
  el.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

// ---------- formulär ----------
const from = new UI.Platsuppslag($("f-from"), { id: "from", api: PLACES, onChange: v => pin("from", v) });
const to = new UI.Platsuppslag($("f-to"), { id: "to", api: PLACES, onChange: v => pin("to", v) });
const via = new UI.Platsuppslag($("f-via"), { id: "via", api: PLACES });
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
const ALT = cfg.alternatives || null;   // null → OTP:s vanliga lista (bläddring med cursor)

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
  };
}

const STEGFRITT_GANG = { reluctance: 4, boardCost: 300 };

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
  const prefs = {};
  if (Object.keys(transfer).length) prefs.transit = { transfer };
  if (s.f.wheelchair) {
    prefs.accessibility = { wheelchair: { enabled: true } };
    // Stegfritt: långa promenader väger tyngre och påstigningar lättare, så att OTP hellre byter och tar hissen
    // än låter någon rulla 1,5 km. Reglagen under Viktning går före (W.apply nedan).
    prefs.street = { walk: { ...STEGFRITT_GANG } };
  }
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
    state.open = null; hoverKey = null;
    await run({ scroll: !fromMap && matchMedia("(max-width: 900px)").matches });
  } catch (x) {
    err.textContent = x.message; err.hidden = false;
  } finally { btn.removeAttribute("aria-busy"); fromMap = false; }
});

async function run({ scroll = false } = {}) {
  state.f = readForm();
  if (ALT) return runRoutes({ scroll });
  $("results").hidden = false; $("ws").classList.add("har-resultat"); big.invalidateSize({ pan: false });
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
    state.trips = []; $("list").style.opacity = ""; drawTrips();
    $("list").innerHTML = `<div class="empty">Sökningen misslyckades: ${esc(x.message)}</div>`;
    $("earlier").disabled = $("later").disabled = true;
  }
}

const tripKey = t => t.legs.map(l => `${l.mode}${l.route?.shortName ?? ""}@${l.start.scheduledTime}`).join("|");
async function more(dir) {
  if (ALT) return moreRoutes(dir);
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
// Kandidater: flera sökprofiler (config.json → alternatives.profiles) körs parallellt mot OTP.
// Rangordning (config.json → ranking): restid med vikt per trafikslag, gång och väntan, plus byten
// med olika straff beroende på trafikslagen (t.ex. tunnelbana–tunnelbana billigt, buss–annat dyrt).
// Blandning: de bästa olika vägarna inom en marginal + nästa avgångar för den bästa vägen.
const isObj = o => o && typeof o === "object" && !Array.isArray(o);
const merge = (a, b) => { const o = { ...a }; for (const [k, v] of Object.entries(b || {})) o[k] = isObj(v) && isObj(o[k]) ? merge(o[k], v) : v; return o; };
const modeGroup = m => ({ MONORAIL: "RAIL", COACH: "BUS", TROLLEYBUS: "BUS" }[m] || m);
// En "väg" = samma sträckor med samma trafikslag (17/18/19 Alvik–Gullmarsplan är samma väg; nästa avgångar)
const routeSig = t => t.legs.filter(l => l.transitLeg).map(l => `${modeGroup(l.mode)}:${l.from.name}>${l.to.name}`).join("+") || "gång";
const RK = merge({ modeWeight: {}, walkWeight: 1.3, waitWeight: 1, transferMinutes: { default: 6 },
  routeSlackMinutes: 12, maxRoutes: 5, nextDepartures: 2, max: 8 }, cfg.ranking);
const ms = iso => new Date(iso).getTime();
function transferMin(a, b) {
  const [x, y] = [modeGroup(a), modeGroup(b)].sort();
  const T = RK.transferMinutes;
  if (T[`${x}-${y}`] != null) return T[`${x}-${y}`];
  if ((x === "BUS") !== (y === "BUS") && T["BUS-*"] != null) return T["BUS-*"];
  return T.default ?? 6;
}
/** Poäng i minuter, lägre är bättre. Väntan före första påstigningen räknas inte. */
function score(t) {
  let sc = 0, prevTransit = null, prevEnd = null;
  // Stegfritt: gång/rullning väger mer, så att byte med hiss slår en lång promenad
  const walkWeight = state.f?.wheelchair ? (RK.stegfrittWalkWeight ?? 3) : RK.walkWeight;
  for (const l of t.legs) {
    const start = ms(realTime(l.start)), end = ms(realTime(l.end)), min = (end - start) / 60000;
    if (prevTransit && prevEnd != null && start > prevEnd)
      sc += (start - prevEnd) / 60000 * RK.waitWeight;     // väntan vid byten (inte före första påstigningen)
    if (l.transitLeg) {
      sc += min * (RK.modeWeight[modeGroup(l.mode)] ?? 1);
      if (prevTransit) sc += transferMin(prevTransit.mode, l.mode);
      prevTransit = l;
    } else sc += min * walkWeight;
    prevEnd = end;
  }
  return Math.round(sc * 10) / 10;
}
const boardTime = t => ms(realTime((t.legs.find(l => l.transitLeg) || t.legs[0]).start));
function mix(cands) {
  for (const t of cands) t._score = score(t);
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
  const pick = new Map(routes.map(t => [tripKey(t), t]));
  const next = bySig.get(routeSig(top)).filter(t => ms(realTime(t.legs[0].start)) > ms(realTime(top.legs[0].start)))
    .sort((a, b) => ms(realTime(a.legs[0].start)) - ms(realTime(b.legs[0].start))).slice(0, RK.nextDepartures);
  for (const t of next) pick.set(tripKey(t), t);
  return [...pick.values()].sort((a, b) => ms(realTime(a.legs[0].start)) - ms(realTime(b.legs[0].start))
    || ms(realTime(a.legs.at(-1).end)) - ms(realTime(b.legs.at(-1).end))).slice(0, RK.max);
}
async function routesBatch(dateTime) {
  const base = variables({ ...state, f: { ...state.f, dateTime } });
  delete base.after; delete base.before; delete base.last;
  base.first = ALT.perQuery || 12;
  if (!base.searchWindow && ALT.searchWindow) base.searchWindow = ALT.searchWindow;
  const sim = ALT.similarity ?? 0.99;
  base.filter = merge({ groupSimilarityKeepOne: sim, groupSimilarityKeepThree: sim }, base.filter);
  const profileVars = p => {
    const v = { ...base, prefs: merge(base.prefs, p.prefs) };
    if (p.modeCost) {   // t.ex. "spårtrafik": bussar viktas ned i sökningen
      const list = base.modes?.transit?.transit || ALL_MODES.flatMap(m => [m, ...(EXTRA_MODES[m] || [])]).map(mode => ({ mode }));
      v.modes = { ...(base.modes || {}), transit: { transit: list.map(x => p.modeCost[x.mode] != null ? { ...x, cost: { reluctance: p.modeCost[x.mode] } } : x) } };
    }
    return v;
  };
  const res = await Promise.all((ALT.profiles || [{ prefs: {} }]).map(p =>
    gql(QUERY, profileVars(p)).then(d => d.planConnection).catch(() => null)));
  const ok = res.filter(Boolean);
  if (!ok.length) throw new Error("Ingen av sökprofilerna gav svar");
  const cands = new Map();
  for (const t of ok.flatMap(r => r.edges.map(e => e.node))) {
    if ((t.systemNotices || []).length) continue;            // bortfiltrerade (felsökningsläget) visas inte här
    if (!cands.has(tripKey(t))) cands.set(tripKey(t), t);
  }
  return { trips: mix([...cands.values()]), errors: ok.flatMap(r => r.routingErrors) };
}
async function runRoutes({ scroll }) {
  $("results").hidden = false; $("ws").classList.add("har-resultat"); big.invalidateSize({ pan: false });
  if (!state.trips.length) $("list").innerHTML = `<p class="loading">Söker resor …</p>`; else $("list").style.opacity = ".5";
  syncUrl();
  try {
    const b = await routesBatch(state.f.dateTime);
    state.trips = b.trips; state.errors = b.errors; state.page = null;
    $("list").style.opacity = "";
    render();
    if (scroll) $("results").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (x) {
    state.trips = []; $("list").style.opacity = ""; drawTrips();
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
  $("earlier").disabled = ALT ? !state.trips.length : !state.page?.startCursor;
  $("later").disabled = ALT ? !state.trips.length : !state.page?.endCursor;
  if (!state.trips.length) {
    const msg = (state.errors || []).map(e => ERRORS[e.code] || e.description).filter(Boolean)[0] || "Vi hittade inga resor för din sökning.";
    list.innerHTML = `<div class="empty">${esc(msg)}</div>`;
    drawTrips(true);
    return;
  }
  const trips = [...state.trips].sort((a, b) => new Date(realTime(a.legs[0].start)) - new Date(realTime(b.legs[0].start)));
  let lastDay = null, html = "";
  trips.forEach((t, i) => {
    const day = dayLabel(t.legs[0].start.scheduledTime);
    if (day !== lastDay) { html += `<h2 class="day">${esc(day)}</h2>`; lastDay = day; }
    html += tripHtml(t, tripKey(t));
  });
  list.innerHTML = html;
  for (const el of list.querySelectorAll(".trip")) {
    el.querySelector(".head").addEventListener("click", () => toggle(el, trips.find(t => tripKey(t) === el.dataset.key)));
    el.addEventListener("mouseenter", () => { if (!state.open) { hoverKey = el.dataset.key; markHover(); drawTrips(); } });
    el.addEventListener("mouseleave", () => { if (!state.open && hoverKey === el.dataset.key) { hoverKey = null; markHover(); drawTrips(); } });
    if (el.dataset.key === state.open) toggle(el, trips.find(t => tripKey(t) === el.dataset.key), true);
  }
  if (!state.open) drawTrips(true);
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
      <span><span class="dur">${durText(t.duration)}</span><span class="cost" title="OTP:s generaliserade kostnad, och resesökets poäng (minuter, lägre är bättre)">kostnad ${t.generalizedCost?.toLocaleString("sv-SE") ?? "–"}${t._score != null ? ` · poäng ${String(t._score).replace(".", ",")}` : ""}</span>${CHEV}</span>
    </button>
  </article>`;
}

// ---------- detaljvy ----------
function toggle(el, t, force = false) {
  const wasOpen = el.classList.contains("open");
  for (const o of document.querySelectorAll(".trip.open")) {
    o.classList.remove("open"); o.querySelector(".head").setAttribute("aria-expanded", "false"); o.querySelector(".detail")?.remove();
  }
  if (wasOpen && !force) { state.open = null; drawTrips(true); return; }
  state.open = el.dataset.key;
  el.classList.add("open");
  el.querySelector(".head").setAttribute("aria-expanded", "true");
  const d = document.createElement("div");
  d.className = "detail";
  d.innerHTML = `<div>${timelineHtml(t)}</div>`;
  el.append(d);
  hoverKey = null; markHover();
  drawTrips(true);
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
    // s.navet: läge och beskrivning från stationsindexet (serve.py/byte.py), t.ex. "Hiss upp mitt på perrongen för spår 1 och 2"
    const n = s.navet;
    const extra = n ? [n.beskrivning, n.riktning_kan_vaxla && "Rulltrappans riktning kan växla.", n.barnvagnsramp && "Barnvagnsramp finns."].filter(Boolean).join(" ") : "";
    if (f.__typename === "ElevatorUse") out.push(["lift", n?.text || `Hiss${dir}${lv}`, extra]);
    else if (f.__typename === "EscalatorUse") out.push(["escalator", n?.text || `Rulltrappa${dir}${lv}`, extra]);
    else if (f.__typename === "StairsUse") out.push(["stairs", n?.text || `Trappor${dir}${lv}`, extra]);
    else if (f.__typename === "Entrance") out.push(["entrance", `Entré${f.name ? ` ${f.name}` : ""}${f.publicCode ? ` (${f.publicCode})` : ""}`
      + (f.wheelchairAccessible === "NOT_POSSIBLE" ? " – inte tillgänglig med rullstol" : f.wheelchairAccessible === "POSSIBLE" ? " – tillgänglig med rullstol" : "")]);
  }
  return out.filter((x, i) => i === 0 || x[1] !== out[i - 1][1]);
}
const FEAT_ICON = { lift: "⇅", escalator: "⤴", stairs: "▤", entrance: "⇥" };
const featHtml = l => {
  const f = walkFeatures(l);
  return f.length ? `<ul class="feat">${f.map(([k, t, x]) => `<li class="${k}"><span aria-hidden="true">${FEAT_ICON[k]}</span><span>${esc(t)}${x ? `<small>${esc(x)}</small>` : ""}</span></li>`).join("")}</ul>` : "";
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
          ${l.navet?.byte ? `<div class="tips"><span aria-hidden="true">⇄</span> ${esc(l.navet.byte)}</div>` : ""}
          ${l.navet?.tips ? `<div class="tips"><span aria-hidden="true">💡</span> ${esc(l.navet.tips)}</div>` : ""}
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
          ${l.navet?.uppgang ? `<ul class="feat"><li class="entrance"><span aria-hidden="true">${FEAT_ICON.entrance}</span><span>${esc(l.navet.uppgang)}</span></li></ul>` : ""}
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
  if (["modes", "stegfritt", "byten", "bytestid", "via"].some(k => p.get(k))) $("filters-toggle").click();
  if (W.fromParams(p)) { weightsCount(); $("weights-toggle").click(); }
  if (a && b) { state.from = a; state.to = b; state.via = v; run(); }
})();
})();
