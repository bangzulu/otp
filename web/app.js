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
  if (mode !== "sok") return;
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
  const trips = mode === "folj" && follow ? [follow.trip] : mode === "sok" ? visibleTrips() : [];
  if (!trips.length) { if (fit && mode === "sok") fitPins(); drawVehicles(); return; }
  const sel = mode === "folj" ? tripKey(follow.trip) : state.open || hoverKey;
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
      } else if (STREET[l.mode]) {
        L.polyline(pts, { ...opt, color: dim ? gra : UI.farg("var(--text)"), weight: focus ? 5 : 3, opacity: dim ? .5 : .85, dashArray: l.mode === "BICYCLE" ? "10 6" : null }).addTo(grp);
        if (focus && l.to.vehicleParking) L.circleMarker([l.to.lat, l.to.lon], { ...opt, radius: 7, color: UI.farg("var(--page)"), weight: 2, fillColor: UI.farg("var(--text)"), fillOpacity: 1 }).bindTooltip(parkName(l.to)).addTo(grp);
      } else {
        L.polyline(pts, { ...opt, color: gang, weight: focus ? 4 : 3, dashArray: "2 8", lineCap: "round", opacity: dim ? .5 : 1 }).addTo(grp);
      }
      L.polyline(pts, { ...opt, color: "#000", weight: 18, opacity: 0 }).addTo(grp);   // större klickyta
    }
    if (mode === "sok") {
    grp.on("click", () => openTrip(k));
    grp.on("mouseover", () => { if (!state.open && hoverKey !== k) { hoverKey = k; markHover(); drawTrips(); } });
    grp.on("mouseout", () => { if (!state.open && hoverKey === k) { hoverKey = null; markHover(); drawTrips(); } });
    }
    grp.addTo(tripsLayer);
  }
  if (fit && !(mode === "folj" && gps.on && gps.follow)) big.fitBounds(L.latLngBounds(selPts.length ? selPts : all), { padding: [40, 40] });
  drawVehicles();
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
    kombi: [...document.querySelectorAll("input[name=kombi]:checked")].map(i => i.value),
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
    if (mode !== "sok") location.hash = "";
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
  const extra = startExtras();
  try {
    const d = (await gql(QUERY, variables(state))).planConnection;
    state.page = d.pageInfo;
    state.trips = d.edges.map(e => e.node);
    $("list").style.opacity = "";
    state.errors = d.routingErrors;
    render();
    applyExtras(extra);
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
async function routesBatch(dateTime, window = null) {
  const base = variables({ ...state, f: { ...state.f, dateTime } });
  delete base.after; delete base.before; delete base.last;
  base.first = ALT.perQuery || 12;
  if (window) base.searchWindow = window;
  else if (!base.searchWindow && ALT.searchWindow) base.searchWindow = ALT.searchWindow;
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
  const extra = startExtras();
  try {
    let b = await routesBatch(state.f.dateTime);
    if (!b.trips.length) b = await routesBatch(state.f.dateTime, "PT4H");   // glest trafikerat (kväll, landsbygd): sök längre fram
    state.trips = b.trips; state.errors = b.errors; state.page = null;
    $("list").style.opacity = "";
    render();
    applyExtras(extra);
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
// Jämförelsens knappar väljer vad listan visar: kollektivt (plus valda kombinationer) eller bil/cykel + kollektivt.
const visibleTrips = () => state.view?.startsWith("K") ? state.kombiBest?.[state.view.slice(1)] || [] : state.trips || [];
function render() {
  const list = $("list");
  const kv = state.view?.startsWith("K");
  $("earlier").parentElement.hidden = $("later").parentElement.hidden = kv;
  $("earlier").disabled = ALT ? !state.trips.length : !state.page?.startCursor;
  $("later").disabled = ALT ? !state.trips.length : !state.page?.endCursor;
  const vis = visibleTrips();
  if (!vis.length) {
    const msg = kv ? `Inga rimliga resor med ${STREET[state.view.slice(1)].tag.toLowerCase()} för den här sökningen.`
      : (state.errors || []).map(e => ERRORS[e.code] || e.description).filter(Boolean)[0] || "Vi hittade inga resor för din sökning.";
    list.innerHTML = `<div class="empty">${esc(msg)}</div>`;
    drawTrips(true);
    return;
  }
  const trips = [...vis].sort((a, b) => new Date(realTime(a.legs[0].start)) - new Date(realTime(b.legs[0].start)));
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
  showLive(); startLive();
}

function tripHtml(t, key) {
  const first = t.legs[0], last = t.legs[t.legs.length - 1];
  const transit = t.legs.filter(l => l.transitLeg);
  const fromName = transit[0]?.from.name || first.from.name, toName = transit.at(-1)?.to.name || last.to.name;
  const legsRow = t.legs.map(l => l.transitLeg ? badge(l)
      : STREET[l.mode] ? `<span class="walk street" title="${STREET[l.mode].verb} ${distText(l.distance)}">${STREET[l.mode].icon}</span>`
      : mins(l.duration) >= 2 || t.legs.length === 1 ? `<span class="walk" title="Gå ${distText(l.distance)}">${WALK_SVG}</span>` : "")
    .filter(Boolean).join(`<span class="sep" aria-hidden="true">›</span>`);
  const msgs = t.legs.flatMap(legMessages);
  const flag = msgs.some(m => m.category === "traffic") ? ["traffic", "Störning på resan"]
    : msgs.some(m => m.category === "access") ? ["access", "Avstängd hiss eller entré på resan"]
    : msgs.length ? ["otp", "Trafikinformation finns"] : null;
  const label = `${hhmm(realTime(first.start))} till ${hhmm(realTime(last.end))}, ${durText(t.duration)}, ${t.numberOfTransfers} byten`;
  return `<article class="trip" data-key="${esc(key)}">
    <button type="button" class="head" aria-expanded="false">
      <span>
        <span class="times">${timeHtml(first.start)}<span class="arrow" aria-hidden="true">→</span>${timeHtml(last.end)}</span>
        ${t._kombi ? `<span class="kombitag">${STREET[t._kombi].tag}</span>` : ""}
        <span class="route" style="display:block">${esc(fromName)} → ${esc(toName)}</span>
        <span class="legs">${legsRow}${flag ? `<span class="alertflag ${flag[0]}" title="${flag[1]}">${MSG_ICON[flag[0]] || INFO_SVG}<span class="sr">${flag[1]}</span></span>` : ""}</span>
        ${(t.systemNotices || []).map(n => `<span class="notice" title="${esc(n.text || "")}">Bortfiltrerad: ${esc(n.tag)}</span>`).join("")}
      </span>
      <span><span class="dur">${durText(t.duration)}</span><span class="cost" title="OTP:s generaliserade kostnad, och resesökets poäng (minuter, lägre är bättre)">kostnad ${t.generalizedCost?.toLocaleString("sv-SE") ?? "–"}${t._score != null ? ` · poäng ${String(t._score).replace(".", ",")}` : ""}</span>${CHEV}</span>
    </button>
    <p class="live" data-vcard="${esc(t.legs.filter(l => l.transitLeg).map(legId).join(" "))}" aria-live="off" hidden></p>
  </article>`;
}

// ---------- detaljvy ----------
function toggle(el, t, force = false) {
  if (directShown && !force) showDirect(directShown);   // stäng visad jämförelse på kartan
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
  d.innerHTML = `<div class="detail-actions"><button type="button" class="secondary pinbtn">${PIN_SVG}Fäst och följ resan</button></div><div>${timelineHtml(t)}</div>`;
  d.querySelector(".pinbtn").addEventListener("click", () => pinTrip(t));
  el.append(d);
  showLive();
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
        <span class="t">${timeHtml(l.start, { block: true })}</span><span class="bar"><span class="vehdot" data-vdot="${esc(legId(l))}" hidden></span></span>
        <div class="body">
          <div class="stopname"><span>${esc(l.from.name)}</span>${badge(l)}</div>
          <p class="live" data-vleg="${esc(legId(l))}" aria-live="off" hidden></p>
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
      items.push(`<li class="leg walking${firstLeg ? "" : " nodot"}${STREET[l.mode] ? " street" : ""}">
        <span class="t">${firstLeg ? timeHtml(l.start, { block: true }) : ""}</span><span class="bar"></span>
        <div class="body">
          ${firstLeg ? `<div class="stopname"><span>${esc(l.from.name)}</span></div>` : ""}
          <div class="walkdesc">${STREET[l.mode] ? `<span class="walk street">${STREET[l.mode].icon}</span> ${STREET[l.mode].verb} ${distText(l.distance)}, ca ${mins(l.duration)} min${l.to.vehicleParking ? ` till ${esc(parkName(l.to))}` : ""}`
            : `<span class="walk">${WALK_SVG}</span> Gå ${distText(l.distance)}, ca ${mins(l.duration)} min${l.from.vehicleParking ? ` från ${esc(parkName(l.from))}` : ""}`}</div>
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
  const walked = t.legs.filter(l => l.mode === "WALK").reduce((s, l) => s + l.distance, 0);
  const streetKm = Object.keys(STREET).map(m => [m, t.legs.filter(l => l.mode === m).reduce((s, l) => s + l.distance, 0)]).filter(x => x[1]);
  return `<ol class="tl">${items.join("")}</ol>
    <p class="summary">${durText(t.duration)} · ${t.numberOfTransfers === 0 ? "inga byten" : `${t.numberOfTransfers} ${t.numberOfTransfers === 1 ? "byte" : "byten"}`} · ${distText(walked)} gång${streetKm.map(([m, d]) => ` · ${distText(d)} ${m === "CAR" ? "bil" : "cykel"}`).join("")}</p>`;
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
// ---------- jämförelse och kombinerade resor (bil/cykel till parkering + kollektivt) ----------
const svg = d => `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const CAR_SVG = svg("M5 16h14v-4l-2-5H7l-2 5zM5 12h14M7.5 16v2M16.5 16v2M8 14h.01M16 14h.01");
const BIKE_SVG = svg("M6 17a3 3 0 1 0 0-.01M18 17a3 3 0 1 0 0-.01M6 17l4-7h5l3 7M10 10 8 6H6M15 10l-2 7");
const BUS_SVG = svg("M6 4h12a1 1 0 0 1 1 1v11H5V5a1 1 0 0 1 1-1zM5 11h14M8 19v-3M16 19v-3M8 14h.01M16 14h.01");
const STREET = {
  CAR: { verb: "Kör bil", icon: CAR_SVG, tag: "Bil + kollektivt", access: "CAR_PARKING", name: "Bil" },
  BICYCLE: { verb: "Cykla", icon: BIKE_SVG, tag: "Cykel + kollektivt", access: "BICYCLE_PARKING", name: "Cykel" },
};
const parkName = p => (p.vehicleParking?.name && !/^P\+R$/i.test(p.vehicleParking.name) ? p.vehicleParking.name : p.name.replace(/ \(#\d+\)$/, "")) || "parkeringen";
// Bil + kollektivt: kort bilresa till en station med spårtrafik. Bussar tas inte med (man ska inte parkera vid en
// busshållplats), och bilen viktas upp så att OTP hellre parkerar tidigt. Resor med lång bilsträcka sorteras bort nedan.
const KOMBI = {
  CAR: { carReluctance: 3, noBus: true, maxAccessMin: 25, maxShare: .4, accessWeight: 1, minAccessM: 2000 },
  BICYCLE: { maxAccessMin: 40, maxShare: .6, accessWeight: .3, minAccessM: 1500, minGainMin: 3 },
};
const DIRECT_Q = `query D($from: PlanLabeledLocationInput!, $to: PlanLabeledLocationInput!, $dateTime: PlanDateTimeInput) {
  ${["BICYCLE", "WALK"].map(m => `${m}: planConnection(origin: $from, destination: $to, dateTime: $dateTime, first: 1,
    modes: { directOnly: true, direct: [${m}] }) { edges { node { duration legs { distance legGeometry { points } } } } }`).join("\n  ")}
}`;
let searchNo = 0;
function kombiVars(base, m) {
  const k = KOMBI[m], v = { ...base, first: 8 };
  delete v.after; delete v.before; delete v.last;
  let transit = v.modes?.transit?.transit || ALL_MODES.flatMap(x => [x, ...(EXTRA_MODES[x] || [])]).map(mode => ({ mode }));
  if (k.noBus) transit = transit.filter(x => !["BUS", "COACH", "TROLLEYBUS"].includes(x.mode));
  v.modes = { ...(v.modes || {}), transit: { ...(v.modes?.transit || {}), access: [STREET[m].access], transit } };
  if (k.carReluctance) v.prefs = merge(v.prefs, { street: { car: { reluctance: k.carReluctance } } });
  return v;
}
function startExtras() {
  const no = ++searchNo;
  const base = variables(state);
  $("jamfor").hidden = false;
  $("jamfor").innerHTML = `<p class="loading">Jämför med andra färdsätt …</p>`;
  directShown = null; directLayer.clearLayers(); tripsLayer.addTo(big); vehLayer.addTo(big);
  state.view = "T"; state.kombiBest = null;
  const direct = gql(DIRECT_Q, { from: base.from, to: base.to, dateTime: base.dateTime }).catch(() => null);
  // Kombinerade resor räknas alltid fram (till jämförelsen); i listan visas de bara om de valts under filter.
  const combos = Promise.all(Object.keys(STREET).map(m =>
    gql(QUERY, kombiVars(base, m)).then(d => d.planConnection.edges.map(e => ({ ...e.node, _kombi: m }))).catch(() => [])));
  return { no, direct, combos };
}
const accessLeg = t => t.legs.find(l => l.mode === t._kombi);
const bestKombi = m => (state.kombiBest?.[m] || []).reduce((b, t) => !b || kombiScore(t) < kombiScore(b) ? t : b, null);
const kombiScore = t => t.duration / 60 + KOMBI[t._kombi].accessWeight * accessLeg(t).duration / 60;
/** Rimliga kombinerade resor: kort bil-/cykelsträcka, kollektivtrafik som gör jobbet, inte mycket sämre än kollektivt. */
function reasonable(cands, transit) {
  const best = transit.length ? Math.min(...transit.map(t => t.duration)) : Infinity;
  const ok = cands.filter(t => {
    const k = KOMBI[t._kombi], acc = accessLeg(t);
    const ride = t.legs.filter(l => l.transitLeg).reduce((s, l) => s + l.duration, 0);
    if (!acc || !ride) return false;
    if (acc.duration > k.maxAccessMin * 60 || acc.duration > k.maxShare * t.duration) return false;
    // inte för korta sträckor (då går man), och cykel bara när den gör resan snabbare än kollektivt hela vägen
    if (k.minAccessM && acc.distance < k.minAccessM) return false;
    if (k.minGainMin && !(t.duration <= best - k.minGainMin * 60)) return false;
    return t.duration <= best * 1.15 + 300;
  });
  const by = {}, seen = new Set();
  for (const t of ok.sort((a, b) => kombiScore(a) - kombiScore(b))) {
    const sig = `${t._kombi}|${routeSig(t)}|${realTime(t.legs[0].start)}`;
    if (seen.has(sig)) continue; seen.add(sig);
    if ((by[t._kombi] ||= []).length < 6) by[t._kombi].push(t);
  }
  for (const m in by) by[m].sort((a, b) => ms(realTime(a.legs[0].start)) - ms(realTime(b.legs[0].start)));
  return by;
}
async function applyExtras(x) {
  const [d, c] = await Promise.all([x.direct, x.combos]);
  if (x.no !== searchNo) return;                            // en nyare sökning har startat
  state.direct = d;
  const transit = state.trips.filter(t => !t._kombi);
  state.kombiBest = reasonable(c.flat(), transit);
  const add = (state.f.kombi || []).flatMap(m => (state.kombiBest[m] || []).slice().sort((a, b) => kombiScore(a) - kombiScore(b)).slice(0, 2)).filter(t => !transit.some(o => tripKey(o) === tripKey(t)));
  if (add.length || state.trips.length !== transit.length) { state.trips = [...transit, ...add]; render(); }
  renderJamfor();
}
function renderJamfor() {
  const d = state.direct, transit = state.trips.filter(t => !t._kombi && t.legs.some(l => l.transitLeg));
  const fast = transit.length ? Math.min(...transit.map(t => t.duration)) : null;
  const node = m => d?.[m]?.edges?.[0]?.node;
  const dist = m => node(m)?.legs.reduce((s, l) => s + l.distance, 0);
  const pressed = key => key === "T" || key.startsWith("K") ? state.view === key : directShown === key;
  const tile = (key, icon, name, dur, sub = "") => `<button type="button" class="jf${key === "T" || key.startsWith("K") ? " vy" : ""}" data-m="${key}" ${dur ? `aria-pressed="${pressed(key)}"` : "disabled"}>
      <span class="jf-ic">${icon}</span><span class="jf-n">${name}</span><span class="jf-t">${dur ? durText(dur) : "–"}</span>${sub ? `<span class="jf-d">${sub}</span>` : ""}</button>`;
  const tiles = [tile("T", BUS_SVG, "Kollektivt", fast, fast ? "snabbaste" : "")];
  for (const m of Object.keys(STREET)) {
    const t = bestKombi(m);
    if (t) tiles.push(tile(`K${m}`, `${STREET[m].icon}`, `${STREET[m].name} + kollektivt`, t.duration, `${STREET[m].name.toLowerCase()} ${mins(accessLeg(t).duration)} min till ${esc(t.legs.find(l => l.transitLeg).from.name)}`));
  }
  // Cykel och gång bara när det är rimligt: cykel högst 1,5 tim, gång högst 1 tim (eller inte längre än kollektivt)
  const bike = node("BICYCLE"), walk = node("WALK");
  if (bike && bike.duration <= 90 * 60) tiles.push(tile("BICYCLE", BIKE_SVG, "Cykel", bike.duration, distText(dist("BICYCLE"))));
  if (walk && (walk.duration <= 60 * 60 || (fast && walk.duration <= fast))) tiles.push(tile("WALK", WALK_SVG, "Gång", walk.duration, distText(dist("WALK"))));
  $("jamfor").hidden = false;
  $("jamfor").innerHTML = `<h2 class="sr">Jämför färdsätt</h2><div class="jf-rad">${tiles.join("")}</div>
    <p class="jf-note">Kollektivt och kombinationerna visar sina resor i listan, cykel och gång visar vägen på kartan.${(state.f.kombi || []).filter(m => !state.kombiBest?.[m]?.length).map(m => ` ${STREET[m].tag}: inga rimliga resor för den här sökningen.`).join("")}</p>`;
  for (const b of $("jamfor").querySelectorAll(".jf:not([disabled])")) b.addEventListener("click", () => b.classList.contains("vy") ? setView(b.dataset.m) : showDirect(b.dataset.m));
}
const directLayer = L.layerGroup().addTo(big);
let directShown = null;
function setView(v) {
  if (directShown) showDirect(directShown);       // stäng cykel/gång på kartan
  state.view = v; state.open = null; hoverKey = null;
  render(); renderJamfor();
  $("jamfor").querySelector(`.jf[data-m="${v}"]`)?.focus();
}
function showDirect(m) {
  directLayer.clearLayers();
  directShown = directShown === m ? null : m;
  for (const b of $("jamfor").querySelectorAll(".jf[aria-pressed]:not(.vy)")) b.setAttribute("aria-pressed", String(b.dataset.m === directShown));
  tripsLayer[directShown ? "remove" : "addTo"](big); vehLayer[directShown ? "remove" : "addTo"](big);
  if (!directShown) { drawTrips(true); return; }
  const legPts = l => l.legGeometry?.points ? decode(l.legGeometry.points) : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
  const all = [];
  const line = (pts, color, dash) => {
    all.push(...pts);
    L.polyline(pts, { color: UI.farg("var(--page)"), weight: 9, opacity: .9, interactive: false }).addTo(directLayer);
    L.polyline(pts, { color, weight: 5, dashArray: dash, lineCap: "round", interactive: false }).addTo(directLayer);
  };
  {
    const n = state.direct?.[m]?.edges?.[0]?.node;
    for (const l of n?.legs || []) line(legPts(l), UI.farg("var(--text)"), m === "WALK" ? "2 8" : "10 6");
  }
  if (all.length) big.fitBounds(L.latLngBounds(all), { padding: [40, 40] });
}

// ---------- realtid: fordonens positioner för resförslagens sträckor ----------
// OTP läser VehiclePositions från navet (en hämtning delas av alla), så här frågar vi bara OTP per linjemönster.
const LIVE_MS = 30_000;
const legId = l => l.id || `${l.trip?.gtfsId}@${l.serviceDate}`;
const live = { byLeg: new Map(), stops: new Map(), at: 0, busy: false, paused: false };
const geoDist = (a, b, c, d) => { const x = (d - b) * Math.cos((a + c) / 2 * Math.PI / 180), y = c - a; return Math.hypot(x, y) * 111_320; };
const plural = (n, en, fl) => `${n} ${n === 1 ? en : fl}`;

function trackedLegs() {
  const now = Date.now(), trips = mode === "folj" && follow ? [follow.trip] : mode === "sok" ? visibleTrips() : [];
  return trips.flatMap(t => t.legs).filter(l => l.transitLeg && l.trip?.pattern?.code
    && ms(realTime(l.end)) > now - 2 * 60_000 && ms(realTime(l.start)) < now + 90 * 60_000);
}
async function pollVehicles() {
  if (document.hidden || live.busy || live.paused) return;
  const legs = trackedLegs();
  if (!legs.length) { if (live.byLeg.size) { live.byLeg.clear(); showLive(); } return; }
  live.busy = true;
  try {
    const pats = [...new Set(legs.map(l => l.trip.pattern.code))].slice(0, 40);
    const q = `{ ${pats.map((p, i) => `p${i}: pattern(id: ${JSON.stringify(p)}) { code ${live.stops.has(p) ? "" : "stops { gtfsId name lat lon }"}
      vehiclePositions { vehicleId lat lon heading lastUpdate trip { gtfsId } } }`).join("\n")} }`;
    const d = await gql(q);
    const byTrip = new Map();
    for (const p of Object.values(d || {})) {
      if (!p) continue;
      if (p.stops) live.stops.set(p.code, p.stops);
      for (const v of p.vehiclePositions || []) {
        const o = byTrip.get(v.trip?.gtfsId);
        if (!o || ms(o.lastUpdate) < ms(v.lastUpdate)) byTrip.set(v.trip?.gtfsId, v);
      }
    }
    live.byLeg.clear();
    for (const l of legs) {
      const v = byTrip.get(l.trip.gtfsId);
      if (!v || Date.now() - ms(v.lastUpdate) > 5 * 60_000) continue;   // gamla positioner visas inte
      live.byLeg.set(legId(l), vehicleStatus(l, v));
    }
    live.at = Date.now();
    showLive();
  } catch { /* nästa varv försöker igen */ } finally { live.busy = false; }
}

/** Var fordonet är i förhållande till sträckan: på väg (hållplatser kvar till påstigning), ombord eller passerat. */
function vehicleStatus(l, v) {
  const s = { v, l, lat: v.lat, lon: v.lon, heading: v.heading, phase: "okand", text: "", progress: 0 };
  const stops = live.stops.get(l.trip.pattern.code);
  if (!stops?.length) return s;
  const bi = stops.findIndex(x => x.gtfsId === l.from.stop?.gtfsId);
  const ai = stops.findIndex((x, i) => i > bi && x.gtfsId === l.to.stop?.gtfsId);
  let ni = 0, nd = Infinity;
  stops.forEach((x, i) => { const dd = geoDist(v.lat, v.lon, x.lat, x.lon); if (dd < nd) { nd = dd; ni = i; } });
  let pos = ni;   // position i hållplatsordningen; x,5 = mellan två hållplatser
  const at = nd <= 120;
  if (!at) {
    const dp = ni > 0 ? geoDist(v.lat, v.lon, stops[ni - 1].lat, stops[ni - 1].lon) : Infinity;
    const dn = ni < stops.length - 1 ? geoDist(v.lat, v.lon, stops[ni + 1].lat, stops[ni + 1].lon) : Infinity;
    pos = dn < dp ? ni + .5 : ni - .5;
  }
  const where = at ? `vid ${stops[ni].name}` : `mellan ${stops[Math.floor(pos)]?.name} och ${stops[Math.ceil(pos)]?.name}`;
  s.where = where; s.pos = pos; s.at = at;
  if (bi < 0 || ai < 0) { s.text = `Är ${where}`; return s; }
  s.bi = bi; s.ai = ai;
  if (pos < bi) {
    const n = Math.ceil(bi - pos);
    s.phase = "kommer"; s.stopsAway = n;
    s.text = `${plural(n, "hållplats", "hållplatser")} bort, ${where}`;
  } else if (pos === bi) { s.phase = "vid"; s.text = `Står vid ${l.from.name} nu`; }
  else if (pos < ai) {
    const n = Math.ceil(ai - pos);
    s.phase = "ombord"; s.progress = (pos - bi) / (ai - bi); s.left = n;
    s.text = `${where[0].toUpperCase()}${where.slice(1)} · ${plural(n, "hållplats", "hållplatser")} kvar till ${l.to.name}`;
  } else { s.phase = "passerat"; s.progress = 1; s.text = `Har passerat ${l.to.name}`; }
  return s;
}
const ageText = () => { const sek = Math.round((Date.now() - live.at) / 1000); return sek < 60 ? `${sek} s sedan` : `${Math.round(sek / 60)} min sedan`; };
const liveLine = s => `<span class="livedot" aria-hidden="true"></span><span><strong>${esc(lineInfo(s.l).name)} ${esc(lineInfo(s.l).n)}</strong> ${esc(s.text[0].toLowerCase() + s.text.slice(1))}</span>`;

function showLive() {
  for (const el of document.querySelectorAll("[data-vleg]")) {
    const s = live.byLeg.get(el.dataset.vleg);
    el.hidden = !s;
    if (s) el.innerHTML = `${liveLine(s)}<span class="age">uppdaterad ${ageText()}</span>`;
  }
  for (const el of document.querySelectorAll("[data-vdot]")) {
    const s = live.byLeg.get(el.dataset.vdot);
    const show = s && ["kommer", "vid", "ombord"].includes(s.phase);
    el.hidden = !show;
    if (show) { el.classList.toggle("kommer", s.phase === "kommer"); el.style.top = s.phase === "ombord" ? `calc(8px + ${(s.progress * 100).toFixed(1)}% )` : ""; el.title = s.text; }
  }
  for (const el of document.querySelectorAll("[data-vcard]")) {   // första sträckan som har ett fordon på väg
    const s = el.dataset.vcard.split(" ").map(k => live.byLeg.get(k)).find(s => s && s.phase !== "passerat");
    el.hidden = !s;
    if (s) el.innerHTML = liveLine(s);
  }
  drawVehicles();
  if (mode === "folj") renderFollow();
}
let liveTimer = null, tickTimer = null;
function startLive() {
  if (liveTimer) return;
  pollVehicles();
  liveTimer = setInterval(() => { pollVehicles(); if (mode === "folj") refreshFollow(); }, LIVE_MS);
  tickTimer = setInterval(() => { if (!live.paused && mode === "folj") renderFollow(); }, 15_000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { pollVehicles(); if (mode === "folj") refreshFollow(); } });

// Fordonen på kartan: den öppnade (eller fästa) resans fordon som linjebricka med riktning, övriga som prickar.
const vehLayer = L.layerGroup().addTo(big);
function drawVehicles() {
  vehLayer.clearLayers();
  const trips = mode === "folj" && follow ? [follow.trip] : mode === "sok" ? visibleTrips() : [];
  const sel = mode === "folj" ? tripKey(follow.trip) : state.open || hoverKey;
  const seen = new Set();
  for (const t of trips) {
    const k = tripKey(t), focus = k === sel;
    if (sel && !focus) continue;
    for (const l of t.legs) {
      const s = l.transitLeg && live.byLeg.get(legId(l));
      if (!s || s.phase === "passerat" || seen.has(s.v.vehicleId)) continue;
      seen.add(s.v.vehicleId);
      const tip = `${lineInfo(l).name} ${lineInfo(l).n}: ${s.text}`;
      const m = focus
        ? L.marker([s.lat, s.lon], { keyboard: false, zIndexOffset: 1000, icon: L.divIcon({ className: "veh", iconSize: [0, 0],
            html: `<span class="veh-in" style="--lc:${lineInfo(l).bg}">${s.heading != null ? `<i style="transform:rotate(${s.heading}deg)"></i>` : ""}${badge(l)}</span>` }) })
        : L.circleMarker([s.lat, s.lon], { radius: 6, weight: 2, color: UI.farg("var(--page)"), fillColor: UI.farg(lineInfo(l).bg), fillOpacity: 1, bubblingMouseEvents: false });
      m.bindTooltip(tip);
      if (mode === "sok") m.on("click", () => openTrip(k));
      m.addTo(vehLayer);
    }
  }
}

// ---------- fästa resor: sparas i webbläsaren, följs med realtid och GPS ----------
const PIN_KEY = "resesok.fasta";
const PIN_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M9 4h6l-1 6 3 3v2h-4v5l-1 1-1-1v-5H7v-2l3-3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;
const loadPinned = () => { try { return JSON.parse(localStorage.getItem(PIN_KEY)) || []; } catch { return []; } };
const savePinned = a => { try { localStorage.setItem(PIN_KEY, JSON.stringify(a.slice(0, 10))); } catch { /* fullt eller avstängt */ } pinCount(); };
function pinCount() { const n = loadPinned().length; $("mina-n").textContent = n ? ` (${n})` : ""; }
pinCount();
function pinTrip(t) {
  const a = loadPinned().filter(x => x.key !== tripKey(t));
  const id = Date.now().toString(36);
  a.unshift({ id, key: tripKey(t), trip: JSON.parse(JSON.stringify(t)), from: state.from?.name, to: state.to?.name, saved: Date.now() });
  savePinned(a);
  location.hash = `resa=${id}`;
}

let mode = "sok", follow = null;
const tripStart = t => ms(realTime(t.legs[0].start)), tripEnd = t => ms(realTime(t.legs.at(-1).end));
function route() {
  const h = location.hash.slice(1);
  const id = h.startsWith("resa=") ? h.slice(5) : null;
  const rec = id && loadPinned().find(x => x.id === id);
  const prev = mode;
  mode = rec ? "folj" : h === "mina" || id ? "mina" : "sok";
  follow = rec ? { id, rec, trip: rec.trip, step: "" } : null;
  $("ws").classList.toggle("mina", mode !== "sok");
  $("tab-sok").setAttribute("aria-selected", String(mode === "sok")); $("tab-sok").tabIndex = mode === "sok" ? 0 : -1;
  $("tab-mina").setAttribute("aria-selected", String(mode !== "sok")); $("tab-mina").tabIndex = mode !== "sok" ? 0 : -1;
  $("mine").hidden = mode === "sok";
  pinLayer[mode === "sok" ? "addTo" : "remove"](big);
  directLayer[mode === "sok" ? "addTo" : "remove"](big);
  if (mode !== "folj" && gps.on) toggleGps();
  big.closePopup();
  if (mode === "mina") renderMine();
  if (mode === "folj") { renderFollow(); refreshFollow(); }
  big.invalidateSize({ pan: false });
  drawTrips(true);
  if (mode !== "sok") { live.byLeg.clear(); pollVehicles(); startLive(); }
  else if (prev !== "sok") pollVehicles();
  if (prev !== mode && mode !== "sok") {
    if ($("mine").getBoundingClientRect().top < 0) $("ws").scrollIntoView({ block: "start" });
    $("mine").querySelector("h1")?.focus({ preventScroll: true });
  }
}
window.addEventListener("hashchange", route);
$("tab-sok").addEventListener("click", () => { location.hash = ""; });
$("tab-mina").addEventListener("click", () => { location.hash = "mina"; });
$("ws").querySelector(".tabs").addEventListener("keydown", e => {
  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const other = e.target.id === "tab-sok" ? $("tab-mina") : $("tab-sok");
  other.focus(); other.click();
});

function statusOf(t, now = Date.now()) {
  if (now > tripEnd(t) + 10 * 60_000) return ["slut", "Avslutad"];
  if (now >= tripStart(t) - 60_000) return ["pagar", "Pågår"];
  return ["kommande", `Börjar ${hhmm(realTime(t.legs[0].start))}`];
}
function renderMine() {
  const a = loadPinned();
  delete $("mine").dataset.follow;
  $("mine").innerHTML = `<h1 tabindex="-1">Mina resor</h1>
    ${a.length ? `<p class="mine-intro">Fästa resor sparas bara i den här webbläsaren.</p><ul class="pinned">${a.map(r => {
      const t = r.trip, [cls, txt] = statusOf(t);
      const legsRow = t.legs.filter(l => l.transitLeg).map(badge).join(`<span class="sep" aria-hidden="true">›</span>`);
      return `<li class="pinned-item ${cls}">
        <a href="#resa=${esc(r.id)}" class="pinned-link">
          <span class="times">${hhmm(realTime(t.legs[0].start))}<span class="arrow" aria-hidden="true">→</span>${hhmm(realTime(t.legs.at(-1).end))}</span>
          <span class="route">${esc(r.from || t.legs[0].from.name)} → ${esc(r.to || t.legs.at(-1).to.name)}</span>
          <span class="legs">${legsRow}</span>
          <span class="pstatus">${esc(dayLabel(t.legs[0].start.scheduledTime))} · ${esc(txt)}</span>
        </a>
        <button type="button" class="link remove" data-id="${esc(r.id)}">Ta bort<span class="sr"> resan ${esc(r.from || "")} till ${esc(r.to || "")}</span></button>
      </li>`; }).join("")}</ul>`
    : `<p class="mine-intro">Du har inga fästa resor. Sök en resa, öppna ett resförslag och välj <strong>Fäst och följ resan</strong>.</p>`}`;
  for (const b of $("mine").querySelectorAll(".remove")) b.addEventListener("click", () => {
    savePinned(loadPinned().filter(x => x.id !== b.dataset.id)); renderMine(); $("mine").querySelector("h1").focus();
  });
}

// Realtid för den fästa resans sträckor (nya tider och hållplatstider)
async function refreshFollow() {
  const t = follow?.trip;
  if (!t || document.hidden || live.paused) return;
  const legs = t.legs.map((l, i) => [l, i]).filter(([l]) => l.transitLeg && l.id && ms(realTime(l.end)) > Date.now() - 10 * 60_000);
  if (!legs.length) return;
  const q = `{ ${legs.map(([l, i]) => `l${i}: leg(id: ${JSON.stringify(l.id)}) { realTime start { scheduledTime estimated { time delay } } end { scheduledTime estimated { time delay } }
    intermediatePlaces { name lat lon stop { gtfsId } arrival { scheduledTime estimated { time } } } }`).join("\n")} }`;
  const d = await gql(q).catch(() => null);
  if (!d || !follow || follow.trip !== t) return;
  for (const [l, i] of legs) if (d[`l${i}`]) Object.assign(l, d[`l${i}`]);
  savePinned(loadPinned().map(x => x.id === follow.id ? { ...x, trip: t } : x));
  renderFollow();
}

// Var på resan man är: sträcka och andel. Tid som grund, fordonets position och GPS går före när de finns.
function progressOf(t, now = Date.now()) {
  const legs = t.legs;
  if (now < tripStart(t)) return { i: 0, f: 0, pre: true };
  if (now >= tripEnd(t)) return { i: legs.length - 1, f: 1, done: true };
  let i = legs.findIndex(l => now < ms(realTime(l.end)));
  const l = legs[i], st = ms(realTime(l.start)), en = ms(realTime(l.end));
  let f = now < st ? 0 : (now - st) / Math.max(1, en - st), src = "tid";
  if (l.transitLeg) {
    const s = live.byLeg.get(legId(l));
    if (s?.phase === "ombord") { f = s.progress; src = "fordon"; }
    else if (s && (s.phase === "kommer" || s.phase === "vid")) { f = 0; src = "fordon"; }
  }
  const g = gps.on && gps.pos ? gpsOnTrip(t, i) : null;
  if (g) { i = g.i; f = g.f; src = "gps"; }
  return { i, f: Math.min(1, Math.max(0, f)), src, waiting: now < st, g };
}

const DIR = { DEPART: "Gå", HARD_LEFT: "Sväng skarpt vänster", LEFT: "Sväng vänster", SLIGHTLY_LEFT: "Håll vänster", CONTINUE: "Fortsätt",
  SLIGHTLY_RIGHT: "Håll höger", RIGHT: "Sväng höger", HARD_RIGHT: "Sväng skarpt höger", UTURN_LEFT: "Vänd", UTURN_RIGHT: "Vänd",
  CIRCLE_CLOCKWISE: "Kör in i rondellen", CIRCLE_COUNTERCLOCKWISE: "Kör in i rondellen", ELEVATOR: "Ta hissen", ENTER_STATION: "Gå in på stationen",
  EXIT_STATION: "Gå ut från stationen", FOLLOW_SIGNS: "Följ skyltarna" };
const GENERIC_STREET = /^(path|footway|sidewalk|service road|steps|bike path|road|link|gångväg|trottoar|gångbana|cykelväg|väg|trappa|stig|parkväg|bana|plattform)$/i;
const minsTo = when => Math.round((when - Date.now()) / 60_000);
const inText = when => { const m = minsTo(when); return m <= 0 ? "nu" : `om ${m} min`; };

/** Nästa sak att göra, som rubrik + rad. */
function nextAction(t, p) {
  const legs = t.legs, now = Date.now();
  const nextTransit = from => legs.slice(from).find(l => l.transitLeg);
  if (p.done) return { h: `Framme vid ${legs.at(-1).to.name}`, d: `Ankomst ${hhmm(realTime(legs.at(-1).end))}` };
  const l = legs[p.i];
  if (l.transitLeg) {
    const li = lineInfo(l), s = live.byLeg.get(legId(l));
    if (p.waiting || (s && s.phase !== "ombord" && s.phase !== "passerat" && p.src !== "gps")) {
      const dep = ms(realTime(l.start));
      return { h: `${li.name} ${li.n} mot ${l.headsign || l.to.name} går ${hhmm(realTime(l.start))}`, b: badge(l),
        d: `Från ${l.from.name}${l.from.stop?.platformCode ? `, ${l.mode === "BUS" ? "läge" : "spår"} ${l.from.stop.platformCode}` : ""} · ${inText(dep)}`, s };
    }
    const left = s?.phase === "ombord" ? s.left : Math.max(1, Math.round((1 - p.f) * ((l.intermediatePlaces || []).length + 1)));
    return { h: `Kliv av vid ${l.to.name}`, b: badge(l), d: `${hhmm(realTime(l.end))} (${inText(ms(realTime(l.end)))}) · ${plural(left, "hållplats", "hållplatser")} kvar`, s };
  }
  // gångsträcka
  const nt = nextTransit(p.i + 1);
  const rest = p.g ? Math.max(0, p.g.total - p.g.along) : (1 - p.f) * l.distance;
  let step = "";
  if (p.g && l.steps?.length) {   // nästa sväng längs gångvägen
    const pts = l.legGeometry?.points ? decode(l.legGeometry.points) : [];
    const ahead = l.steps.map(st => ({ st, a: project(pts, [st.lat, st.lon]).along })).find(x => x.a > p.g.along + 10);
    if (ahead) {
      const st = ahead.st, street = st.streetName && !GENERIC_STREET.test(st.streetName) ? ` in på ${st.streetName}` : "";
      step = `Om ${distText(ahead.a - p.g.along)}: ${DIR[st.relativeDirection] || "Fortsätt"}${street}`;
    }
  }
  const h = `${STREET[l.mode]?.verb || "Gå"} till ${l.to.vehicleParking ? parkName(l.to) : l.to.name}`;
  const d = [`${distText(rest)} kvar`, nt ? `${lineInfo(nt).name} ${lineInfo(nt).n} går ${hhmm(realTime(nt.start))} (${inText(ms(realTime(nt.start)))})` : `ankomst ${hhmm(realTime(l.end))}`].join(" · ");
  return { h, d, step };
}

function renderFollow() {
  if (!follow) return;
  const t = follow.trip, p = progressOf(t), a = nextAction(t, p);
  const [cls, txt] = statusOf(t);
  const first = t.legs[0], last = t.legs.at(-1);
  // sr-meddelande bara när steget byts (inte varje uppdatering av minuter)
  const step = `${a.h}`;
  const announce = step !== follow.step; follow.step = step;
  const legsHtml = t.legs.map((l, i) => {
    const state = p.done || i < p.i ? "klar" : i === p.i ? "nu" : "sen";
    const f = state === "klar" ? 1 : state === "nu" ? p.f : 0;
    const li = l.transitLeg ? lineInfo(l) : null;
    const stops = l.intermediatePlaces || [];
    const passed = state === "klar" ? stops.length : state === "nu" ? Math.floor(f * (stops.length + 1)) : 0;
    return `<li class="pl ${state}${l.transitLeg ? "" : " walking"}" style="--lc:${li ? li.bg : "var(--muted)"};--p:${(f * 100).toFixed(1)}%">
      <span class="t">${timeHtml(l.start, { block: true })}</span>
      <span class="pbar" aria-hidden="true">${state === "nu" && !p.waiting ? `<span class="nupunkt"></span>` : ""}</span>
      <div class="pbody">
        <div class="pname">${esc(l.from.vehicleParking ? parkName(l.from) : l.from.name)}${l.transitLeg ? badge(l) : ""}</div>
        <div class="pdesc">${l.transitLeg ? `${esc(li.name)} ${esc(li.n)} mot ${esc(l.headsign || l.to.name)}` : `<span class="walk">${STREET[l.mode]?.icon || WALK_SVG}</span> ${STREET[l.mode]?.verb || "Gå"} ${distText(l.distance)}, ca ${mins(l.duration)} min`}
          ${state === "klar" ? `<span class="sr"> (avklarad)</span>` : state === "nu" ? `<span class="sr"> (pågår nu)</span>` : ""}</div>
        ${l.transitLeg ? `<p class="live" data-vleg="${esc(legId(l))}" aria-live="off" hidden></p>` : ""}
        ${stops.length ? `<details class="stops"${state === "nu" ? " open" : ""}><summary>${plural(stops.length, "hållplats", "hållplatser")} på vägen</summary><ol>${
          stops.map((s, k) => `<li class="${k < passed ? "passerad" : ""}"><span>${s.arrival ? timeHtml(s.arrival) : ""}</span><span>${esc(s.name)}</span></li>`).join("")}</ol></details>` : ""}
      </div>
    </li>`;
  }).join("") + `<li class="pl end ${p.done ? "klar" : "sen"}"><span class="t">${timeHtml(last.end, { block: true })}</span><span class="pbar" aria-hidden="true"></span>
    <div class="pbody"><div class="pname">${esc(last.to.name)}</div><div class="pdesc">Framme</div></div></li>`;
  const m = $("mine");
  if (m.dataset.follow !== follow.id) {   // stommen byggs en gång; därefter byts bara det som ändrats
    m.dataset.follow = follow.id;
    m.innerHTML = `<p class="back"><a href="#mina">← Mina resor</a></p>
    <h1 tabindex="-1">Din resa</h1>
    <p class="fl-route" id="fl-route"></p>
    <div class="fl-now" id="fl-now"></div>
    <p class="sr" role="status" id="fl-sr"></p>
    <div class="fl-actions">
      <button type="button" class="secondary" id="gps-btn" aria-pressed="false"></button>
      <button type="button" class="link" id="gps-center" hidden>Centrera på mig</button>
      <button type="button" class="link" id="live-pause" aria-pressed="false"></button>
      <button type="button" class="link" id="unpin">Ta bort resan</button>
    </div>
    <p class="formerror" id="fl-err" hidden></p>
    <p class="fl-note" id="fl-off" hidden></p>
    <ol class="prog" id="prog"></ol>
    <p class="fl-note" id="fl-foot"></p>`;
    $("gps-btn").addEventListener("click", () => { toggleGps(); renderFollow(); });
    $("gps-center").addEventListener("click", () => { gps.follow = true; if (gps.pos) big.setView([gps.pos.lat, gps.pos.lon], Math.max(big.getZoom(), 16)); renderFollow(); $("gps-btn").focus(); });
    $("live-pause").addEventListener("click", () => { live.paused = !live.paused; if (!live.paused) { pollVehicles(); refreshFollow(); } renderFollow(); });
    $("unpin").addEventListener("click", () => { savePinned(loadPinned().filter(x => x.id !== follow.id)); location.hash = "mina"; });
  }
  const set = (id, html) => { const el = $(id); if (el.innerHTML !== html) el.innerHTML = html; };
  set("fl-route", `${esc(follow.rec.from || first.from.name)} → ${esc(follow.rec.to || last.to.name)} · ${esc(dayLabel(first.start.scheduledTime))} ${hhmm(realTime(first.start))}–${hhmm(realTime(last.end))} · <span class="pstatus ${cls}">${esc(txt)}</span>`);
  $("fl-now").classList.toggle("done", !!p.done);
  set("fl-now", `${a.b ? `<div class="fl-badge">${a.b}</div>` : ""}<div><p class="fl-h">${esc(a.h)}</p><p class="fl-d">${esc(a.d)}</p>${a.step ? `<p class="fl-step">${esc(a.step)}</p>` : ""}${
    a.s && a.s.phase !== "passerat" ? `<p class="live">${liveLine(a.s)}</p>` : ""}</div>`);
  if (announce) $("fl-sr").textContent = `${a.h}. ${a.d}`;
  $("gps-btn").setAttribute("aria-pressed", String(gps.on));
  set("gps-btn", `${GPS_SVG}${gps.on ? "Stäng av GPS" : "Navigera med GPS"}`);
  $("gps-center").hidden = !(gps.on && !gps.follow);
  $("live-pause").setAttribute("aria-pressed", String(live.paused));
  $("live-pause").textContent = live.paused ? "Starta uppdateringen" : "Pausa uppdateringen";
  $("fl-err").hidden = !gps.err; $("fl-err").textContent = gps.err;
  const off = gps.on && gps.pos && !p.g && !p.pre && !p.done;
  $("fl-off").hidden = !off; if (off) $("fl-off").textContent = `Du verkar vara en bit från resvägen (${distText(gps.offDist || 0)}).`;
  const open = [...$("prog").querySelectorAll("details.stops")].map(d => d.open);
  const hadFocus = $("prog").contains(document.activeElement) ? [...$("prog").querySelectorAll("summary")].indexOf(document.activeElement) : -1;
  if ($("prog").dataset.html !== legsHtml) {
    $("prog").dataset.html = legsHtml; $("prog").innerHTML = legsHtml;
    [...$("prog").querySelectorAll("details.stops")].forEach((d, k) => { if (open[k] != null) d.open = open[k]; });
    if (hadFocus >= 0) $("prog").querySelectorAll("summary")[hadFocus]?.focus({ preventScroll: true });
  }
  for (const el of $("prog").querySelectorAll("[data-vleg]")) {
    const s = live.byLeg.get(el.dataset.vleg);
    el.hidden = !s || s.phase === "passerat";
    if (s) set2(el, liveLine(s));
  }
  $("fl-foot").textContent = `${live.at ? `Fordon uppdaterade ${ageText()}. ` : ""}${live.paused ? "Uppdateringen är pausad." : "Tider och fordon uppdateras var 30:e sekund medan sidan är öppen."}`;
}
const set2 = (el, html) => { if (el.innerHTML !== html) el.innerHTML = html; };

// ---------- GPS ----------
const GPS_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;
const gps = { on: false, watch: null, pos: null, err: "", follow: true, offDist: 0 };
const gpsLayer = L.layerGroup().addTo(big);
big.on("dragstart", () => { if (gps.on && gps.follow) { gps.follow = false; if (mode === "folj") renderFollow(); } });
function toggleGps() {
  if (gps.on) {
    navigator.geolocation?.clearWatch(gps.watch);
    Object.assign(gps, { on: false, watch: null, pos: null, err: "" });
    gpsLayer.clearLayers();
    return;
  }
  if (!navigator.geolocation) { gps.err = "Webbläsaren kan inte visa din position."; return; }
  Object.assign(gps, { on: true, follow: true, err: "" });
  gps.watch = navigator.geolocation.watchPosition(pos => {
    gps.pos = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy };
    gps.err = "";
    drawGps();
    if (gps.follow) big.setView([gps.pos.lat, gps.pos.lon], Math.max(big.getZoom(), 16), { animate: true });
    if (mode === "folj") renderFollow();
  }, e => {
    gps.err = e.code === 1 ? "Du behöver tillåta platsåtkomst för att navigera." : "Positionen kunde inte hämtas just nu.";
    if (e.code === 1) { navigator.geolocation.clearWatch(gps.watch); gps.on = false; gps.watch = null; }
    if (mode === "folj") renderFollow();
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30_000 });
}
function drawGps() {
  gpsLayer.clearLayers();
  if (!gps.pos) return;
  const c = UI.farg("var(--link)");
  L.circle([gps.pos.lat, gps.pos.lon], { radius: gps.pos.acc, color: c, weight: 1, fillOpacity: .12, interactive: false }).addTo(gpsLayer);
  L.circleMarker([gps.pos.lat, gps.pos.lon], { radius: 8, color: UI.farg("var(--page)"), weight: 3, fillColor: c, fillOpacity: 1 }).bindTooltip("Du är här").addTo(gpsLayer);
}
/** Närmaste punkt på en linje (meter): avstånd till linjen, sträcka längs den och total längd. */
function project(pts, [lat, lon]) {
  let best = { d: Infinity, along: 0 }, acc = 0;
  const k = Math.cos(lat * Math.PI / 180) * 111_320, m = 111_320;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = (pts[i][1] - lon) * k, ay = (pts[i][0] - lat) * m, bx = (pts[i + 1][1] - lon) * k, by = (pts[i + 1][0] - lat) * m;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
    const u = len2 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
    const d = Math.hypot(ax + u * dx, ay + u * dy);
    if (d < best.d) best = { d, along: acc + u * len };
    acc += len;
  }
  return { ...best, total: acc };
}
/** Vilken sträcka GPS-positionen ligger på (nära den tidsmässigt aktuella), och hur långt man kommit. */
function gpsOnTrip(t, i0) {
  let best = null;
  for (let i = Math.max(0, i0 - 1); i <= Math.min(t.legs.length - 1, i0 + 1); i++) {
    const l = t.legs[i];
    const pts = l.legGeometry?.points ? decode(l.legGeometry.points) : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
    const r = project(pts, [gps.pos.lat, gps.pos.lon]);
    if (!best || r.d < best.d) best = { ...r, i, f: r.total ? r.along / r.total : 0 };
  }
  gps.offDist = best?.d || 0;
  return best && best.d <= Math.max(60, gps.pos.acc) ? best : null;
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
  if (f.kombi.length) p.set("kombi", f.kombi.join(","));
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
  for (const i of document.querySelectorAll("input[name=kombi]")) i.checked = (p.get("kombi") || "").split(",").includes(i.value);
  if (p.get("byten")) $("maxtr").value = p.get("byten");
  if (p.get("bytestid")) $("slack").value = p.get("bytestid");
  if (["modes", "stegfritt", "byten", "bytestid", "via", "kombi"].some(k => p.get(k))) $("filters-toggle").click();
  if (W.fromParams(p)) { weightsCount(); $("weights-toggle").click(); }
  if (a && b) { state.from = a; state.to = b; state.via = v; run(); }
})();
route();
})();
