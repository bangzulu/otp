// Resesök mot OpenTripPlanner (GTFS GraphQL-API, planConnection) i SL-stil.
"use strict";
(async () => {
// Gemensamt UI från navet (linjebrickor, ikoner, platsuppslag, kartbakgrund); reservkopia i ui/ om navet inte svarar
// Allt som behövs vid start hämtas parallellt (tidigare efter varandra: märktes vid kallstart).
// Priser, utsläppsfaktorer och regler för cykel ombord ligger i fakta.json.
const [UI, cfg, QUERY, FAKTA, statusInfo] = await Promise.all([
  import("https://navet-api.fly.dev/ui/v1/komponenter.js").catch(() => import("./ui/komponenter.js")),
  fetch("config.json").then(r => r.json()).catch(() => ({})),
  fetch("plan.graphql").then(r => r.text()),
  fetch("fakta.json").then(r => r.json()).catch(() => ({})),
  fetch("api/status").then(r => r.ok ? r.json() : null).catch(() => null),
]);
const $ = id => document.getElementById(id);
const TZ = "Europe/Stockholm";
const OTP = (cfg.otp ?? "").replace(/\/$/, "");
const PLACES = (cfg.places || "https://navet-api.fly.dev").replace(/\/$/, "");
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

// ---------- störningar från SL Deviations via navet-api (/v1/alerts), reserv: OTP:s meddelanden ----------
// navet hämtar och klassar meddelandena centralt (trafik/tillgänglighet/info). Här görs de om till resesökets format.
const NAVET = "https://navet-api.fly.dev";
const KATEGORI = { trafik: "traffic", tillganglighet: "access", info: "info" };
const NAVET_MODE = { metro: "METRO", train: "TRAIN", tram: "TRAM", bus: "BUS", ferry: "SHIP" };
let DEV = null;   // null = inte tillgängligt (ännu) → OTP:s meddelanden används
async function loadDeviations() {
  if (document.hidden && DEV) return;   // dold flik: hämta inte i onödan
  try {
    const d = await fetch(`${NAVET}/v1/alerts`).then(r => r.json());
    const forst = DEV === null;
    DEV = d.tillganglig ? d.storningar.map(x => ({
      id: x.id, header: x.rubrik || "", details: x.text || "", category: KATEGORI[x.kategori] || "info",
      importance: x.prioritet?.importance_level || 0,
      lines: x.linjer.map(l => ({ designation: l.nummer, mode: NAVET_MODE[l.trafikslag] || "" })),
      stops: x.stopomraden.map(o => o.namn).filter(Boolean), since: x.fran, until: x.till,
    })) : null;
    // Första svaret kom efter att resorna visats (navet kan behöva starta): visa om med SL:s meddelanden
    if (forst && DEV && state?.trips?.length) render();
  } catch { /* behåll senaste */ }
}
// Hämtas utan att vänta: sidan ska inte stå still om navet-api håller på att starta
loadDeviations();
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
const fmtOffset = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" });
function offset(d) {
  const p = fmtOffset.formatToParts(d).find(x => x.type === "timeZoneName").value;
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
// Hjälpfunktioner som delas med rangordningen (ranking.js laddas före app.js)
const { realTime, merge } = Ranking;

// ---------- stor karta (test): välj Från/Till genom att klicka, alla resförslag ritas ----------
const big = L.map("bigmap", { zoomControl: true, scrollWheelZoom: true }).setView([59.3293, 18.0686], 11);
UI.kartbakgrund(L, { cartoNyckel: cfg.cartoKey || "" }).addTo(big);
// Kartan byter storlek (lika hög som sökboxen, sedan högre när resultaten visas): Leaflet behöver veta det
new ResizeObserver(() => big.invalidateSize({ pan: false })).observe($("bigmap"));
// När kartan visas: i Sök resa först efter en sökning eller när man valt ”Välj på karta”. På mobil visas den
// i stället i fliken Karta i den öppnade resan (kartan flyttas dit) eller under sökboxen via ”Välj på karta”.
const mobil = matchMedia("(max-width:900px)");
const karta = { oppen: false };
function kartaHemma() { if ($("bigmap").parentElement !== $("ws")) $("mine").after($("bigmap")); }
function kartlage() {
  const ws = $("ws"), res = ws.classList.contains("har-resultat"), iResa = $("bigmap").parentElement !== ws;
  const utan = mode === "inst" || (mode === "sok" && !karta.oppen && !iResa && (mobil.matches || !res));
  ws.classList.toggle("utan-karta", utan);
  const b = $("valj-karta");
  b.hidden = !mobil.matches && res;
  b.setAttribute("aria-expanded", String(!utan && !iResa));
  b.querySelector("span").textContent = karta.oppen ? "Dölj kartan" : "Välj på karta";
  if (!utan) { big.invalidateSize({ pan: false }); if (typeof updateSpar === "function") updateSpar(); }
}
mobil.addEventListener("change", () => { document.querySelector('.resflik[data-p="resa"]')?.click(); kartaHemma(); kartlage(); drawTrips(true); });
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
  const trips = mode === "folj" && follow?.trip ? [follow.trip] : mode === "sok" ? visibleTrips() : [];
  if (!trips.length) { if (fit && mode === "sok") fitPins(); drawVehicles(); updateSpar(); return; }
  const sel = mode === "folj" ? (follow?.trip ? tripKey(follow.trip) : null) : state.open || hoverKey;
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
  updateSpar();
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
// Min plats (GPS) först i förslagen, sedan användarens sparade platser (Hem, Jobb …)
const mina = () => platser().map(x => ({ ...x, label: (x.label || "").replace(/ \([^)]*\)$/, ""), ikon: platsTyp(x) }));
const from = new UI.Platsuppslag($("f-from"), { id: "from", api: PLACES, minPlats: true, sparade: mina, onChange: v => pin("from", v) });
const to = new UI.Platsuppslag($("f-to"), { id: "to", api: PLACES, minPlats: true, sparade: mina, onChange: v => pin("to", v) });
const via = new UI.Platsuppslag($("f-via"), { id: "via", api: PLACES });
const W = new Weights($("weights-groups"));

$("valj-karta").addEventListener("click", () => {
  karta.oppen = !karta.oppen; kartlage();
  if (karta.oppen) { drawTrips(true); if (mobil.matches) $("bigmap").scrollIntoView({ behavior: "smooth", block: "nearest" }); }
});
$("swap").addEventListener("click", () => {
  const a = from.value, b = to.value, ta = from.input.value, tb = to.input.value;
  from.set(b); to.set(a);
  if (!b) from.input.value = tb;
  if (!a) to.input.value = ta;
  from.updateClear(); to.updateClear();
});

// ”Åka nu” eller ”Ange tid”; med angiven tid väljer man om den gäller avgång eller ankomst
const whenVal = () => document.querySelector("input[name=when]:checked").value === "now" ? "now" : $("tidtyp").value;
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
  const pr = profil();
  if (FART[pr.fart]?.[1]) prefs.street = merge(prefs.street, { walk: { speed: FART[pr.fart][1] } });
  // Nederbörd väntas: gång väger tyngre (aldrig lättare än stegfritt)
  if (s.regn) prefs.street = merge(prefs.street, { walk: { reluctance: Math.max(prefs.street?.walk?.reluctance || 0, REGN_GANG) } });
  if (s.exclude?.length) prefs.transit = merge(prefs.transit, { filters: [{ exclude: [{ routes: s.exclude.map(x => x.id) }] }] });
  if (pr.undvikBuss) {
    const list = vars.modes?.transit?.transit || ALL_MODES.flatMap(m => [m, ...(EXTRA_MODES[m] || [])]).map(mode => ({ mode }));
    vars.modes = { ...(vars.modes || {}), transit: { ...(vars.modes?.transit || {}),
      transit: list.map(x => BUSSAR.includes(x.mode) && !x.cost ? { ...x, cost: { reluctance: 2 } } : x) } };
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
    if (state.from && (state.from.lat !== a.lat || state.to.lat !== b.lat || state.from.lon !== a.lon || state.to.lon !== b.lon)) { state.exclude = []; state.sakrare = null; state.ignoreraVader = false; }
    state.from = a; state.to = b; state.via = v;
    state.open = null; hoverKey = null;
    if (mode !== "sok") location.hash = "";
    await run({ scroll: !fromMap && matchMedia("(max-width: 900px)").matches });
  } catch (x) {
    err.textContent = x.message; err.hidden = false;
  } finally { btn.removeAttribute("aria-busy"); fromMap = false; }
});

async function run({ scroll = false } = {}) {
  state.vaderAndrat = false;
  state.f = readForm();
  await prepVader();
  if (ALT) { await runRoutes({ scroll }); return kollaVader(); }
  $("results").hidden = false; $("ws").classList.add("har-resultat"); if (mobil.matches) karta.oppen = false; kartlage();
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

const tripKey = Ranking.tripKey;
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
  } finally { btn.disabled = false; render(); }
}
$("earlier").addEventListener("click", () => more("earlier"));
$("later").addEventListener("click", () => more("later"));

// ---------- läget "Olika vägar" (som Google) ----------
// Kandidater: flera sökprofiler (config.json → alternatives.profiles) körs parallellt mot OTP.
// Rangordning (config.json → ranking): restid med vikt per trafikslag, gång och väntan, plus byten
// med olika straff beroende på trafikslagen (t.ex. tunnelbana–tunnelbana billigt, buss–annat dyrt).
// Urval: bästa vägen, några andra vägar inom en marginal eller med en tydlig fördel (etikett på kortet)
// och avgångar på de valda vägarna upp till ranking.targetCards kort (se ranking.js och config.json → ranking._om).
// En "väg" = samma sträckor med samma trafikslag (17/18/19 Alvik–Gullmarsplan är samma väg; nästa avgångar)
const routeSig = Ranking.routeSig;
// Poäng och blandning ligger i ranking.js (testas utan DOM: npm test / node --test test/)
const RANK = Ranking.create(cfg.ranking);
const RK = RANK.RK;
const ms = iso => new Date(iso).getTime();
const transferMin = RANK.transferMin;
const score = t => RANK.score(t, { wheelchair: !!state.f?.wheelchair });
const mix = (cands, o = {}) => RANK.mix(cands, { wheelchair: !!state.f?.wheelchair, ...o });
// tidigare: vald avgångstid – sök startEarlierMinutes tidigare, så att en avgång precis på den valda tiden
// kommer med trots gången till hållplatsen (OTP börjar gå vid söktiden). Resor som stiger på före tas bort i mix().
// utanVader: sök som om det inte väntas nederbörd (jämförelsen i kollaVader)
async function routesBatch(dateTime, window = null, { tidigare = false, fyll = true, utanVader = false } = {}) {
  const tidig = tidigare && dateTime.earliestDeparture ? (ALT.startEarlierMinutes ?? 0) : 0;
  const fraga = tidig ? { earliestDeparture: isoPlus(dateTime.earliestDeparture, -tidig) } : dateTime;
  const base = variables({ ...state, ...(utanVader ? { regn: false } : {}), f: { ...state.f, dateTime: fraga } });
  delete base.after; delete base.before; delete base.last;
  base.first = ALT.perQuery || 12;
  if (window) base.searchWindow = window;
  else if (!base.searchWindow && ALT.searchWindow) base.searchWindow = ALT.searchWindow;
  const sim = ALT.similarity ?? 0.99;
  base.filter = merge({ groupSimilarityKeepOne: sim, groupSimilarityKeepThree: sim }, base.filter);
  const profileVars = p => {
    const v = { ...base, prefs: merge(base.prefs, p.prefs) };
    // Användarens bytestid (filter eller "säkrare byten") går före profilens
    if (base.prefs?.transit?.transfer?.slack) v.prefs.transit.transfer.slack = base.prefs.transit.transfer.slack;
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
  // Kandidater från alla frågor, en per resa (tripKey). Bortfiltrerade (felsökningsläget) visas inte här.
  const cands = new Map();
  const searchTime = dateTime.earliestDeparture ? ms(dateTime.earliestDeparture) : null;
  const opt = { searchTime, startEarlier: tidig * 60000 };
  const laggTill = ts => {
    for (const t of ts) if (!(t.systemNotices || []).length && !cands.has(tripKey(t))) cands.set(tripKey(t), t);
    return mix([...cands.values()], opt);
  };
  const noder = d => d.planConnection.edges.map(e => e.node);
  // Kompletterande frågor görs bara med första (standard)profilen
  const standard = () => profileVars(ALT.profiles?.[0] || { prefs: {} });
  let trips = laggTill(ok.flatMap(r => r.edges.map(e => e.node)));
  // Färre än targetCards kort: en sökning till med längre fönster (ranking.fillWindow); fortfarande färre än
  // minCards (glest trafikerat, kväll, helg): en till med sparseFillWindow
  const fyllPa = async fonster => {
    const fler = await gql(QUERY, { ...standard(), searchWindow: fonster, first: RK.fillFirst || base.first }).then(noder).catch(() => []);
    trips = laggTill(fler);
  };
  if (fyll && RK.fillWindow && trips.length && RANK.needsMore(trips)) await fyllPa(RK.fillWindow);
  if (fyll && RK.sparseFillWindow && trips.length && RANK.needsMin(trips)) await fyllPa(RK.sparseFillWindow);
  // Lång väntan vid ett byte (gles trafik, t.ex. båten till Sandhamn): sök bakåt från ankomsten efter den senaste
  // avgången som hinner fram lika tidigt, så att man inte ger sig av i onödan tidigt bara för att passa sökfönstret.
  // Den tidigare resan är då sämre på alla sätt och tas bort i mix().
  const lang = RK.longWaitMinutes && fyll && searchTime != null
    ? [...new Set(trips.filter(t => Ranking.transferWaitMin(t) >= RK.longWaitMinutes).map(t => realTime(t.legs.at(-1).end)))].slice(0, 2) : [];
  if (lang.length) {
    const svar = await Promise.all(lang.map(iso => gql(QUERY, { ...standard(),
      dateTime: { latestArrival: iso }, searchWindow: RK.latestWindow || "PT2H", first: 6 }).then(noder).catch(() => [])));
    trips = laggTill(svar.flat());
  }
  return { trips, errors: ok.flatMap(r => r.routingErrors) };
}
async function runRoutes({ scroll }) {
  $("results").hidden = false; $("ws").classList.add("har-resultat"); if (mobil.matches) karta.oppen = false; kartlage();
  if (!state.trips.length) $("list").innerHTML = `<p class="loading">Söker resor …</p>`; else $("list").style.opacity = ".5";
  syncUrl();
  const extra = startExtras();
  try {
    const tidigare = state.f.when === "dep";
    let b = await routesBatch(state.f.dateTime, null, { tidigare });
    // glest trafikerat (kväll, landsbygd, skärgård i vinterturlista): sök längre fram, först 4 och sedan 24 timmar
    for (const w of ALT.emptyWindows || ["PT4H", "PT24H"]) { if (b.trips.length) break; b = await routesBatch(state.f.dateTime, w, { tidigare }); }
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
  renderBanner();
  const list = $("list");
  const kv = state.view?.startsWith("K");
  $("earlier").parentElement.hidden = $("later").parentElement.hidden = kv;
  $("earlier").disabled = ALT ? !state.trips.length : !state.page?.startCursor;
  $("later").disabled = ALT ? !state.trips.length : !state.page?.endCursor;
  kartaHemma(); kartlage();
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
  trips.forEach(t => {
    const day = dayLabel(t.legs[0].start.scheduledTime);
    if (day !== lastDay) { html += `<h2 class="day">${esc(day)}</h2>`; lastDay = day; }
    html += tripHtml(t, tripKey(t));
  });
  list.innerHTML = html;
  const avNyckel = new Map(trips.map(t => [tripKey(t), t]));
  for (const el of list.querySelectorAll(".trip")) {
    const t = avNyckel.get(el.dataset.key);
    el.querySelector(".head").addEventListener("click", () => toggle(el, t));
    el.addEventListener("mouseenter", () => { if (!state.open) { hoverKey = el.dataset.key; markHover(); drawTrips(); } });
    el.addEventListener("mouseleave", () => { if (!state.open && hoverKey === el.dataset.key) { hoverKey = null; markHover(); drawTrips(); } });
    if (el.dataset.key === state.open) toggle(el, t, true);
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
  const bf = bytesFlagga(t);
  return `<article class="trip" data-key="${esc(key)}">
    <button type="button" class="head" aria-expanded="false">
      <span>
        <span class="times">${timeHtml(first.start)}<span class="arrow" aria-hidden="true">→</span>${timeHtml(last.end)}</span>
        ${t._kombi ? `<span class="kombitag">${STREET[t._kombi].tag}</span>` : ""}${bf ? `<span class="bytestag ${bf[0]}">${bf[1]}</span>` : ""}${t._fordel && !t._kombi ? `<span class="fordeltag">${t._fordel}</span>` : ""}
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
  if ($("bigmap").closest(".trip")) { kartaHemma(); kartlage(); }
  for (const o of document.querySelectorAll(".trip.open")) {
    o.classList.remove("open"); o.querySelector(".head").setAttribute("aria-expanded", "false"); o.querySelector(".detail")?.remove();
  }
  if (wasOpen && !force) { state.open = null; drawTrips(true); return; }
  state.open = el.dataset.key;
  el.classList.add("open");
  el.querySelector(".head").setAttribute("aria-expanded", "true");
  const d = document.createElement("div");
  d.className = "detail";
  const bf = bytesFlagga(t);
  const pid = `dp-${Math.random().toString(36).slice(2, 8)}`;
  d.innerHTML = `<div class="resflikar" role="tablist" aria-label="Visa resan som"><button type="button" role="tab" class="resflik" data-p="resa" id="${pid}-tr" aria-controls="${pid}-r" aria-selected="true">Resväg</button><button type="button" role="tab" class="resflik" data-p="karta" id="${pid}-tk" aria-controls="${pid}-k" aria-selected="false" tabindex="-1">Karta</button></div>
    <div class="dpanel" id="${pid}-r" role="tabpanel" aria-labelledby="${pid}-tr"><div class="detail-actions"><button type="button" class="secondary pinbtn">${PIN_SVG}Fäst och följ resan</button>${
    bf && !["PT5M", "PT10M"].includes(state.f?.slack) ? `<button type="button" class="secondary sakrare">Visa resor med säkrare byten</button>` : ""}</div>${cykelRegler(t)}<div>${timelineHtml(t)}</div></div>
    <div class="dpanel dkarta" id="${pid}-k" role="tabpanel" aria-labelledby="${pid}-tk" hidden></div>`;
  const flikar = [...d.querySelectorAll(".resflik")];
  const visaFlik = (b, fokus) => {
    for (const x of flikar) { const på = x === b; x.setAttribute("aria-selected", String(på)); x.tabIndex = på ? 0 : -1; $(x.getAttribute("aria-controls")).hidden = !på; }
    if (b.dataset.p === "karta") d.querySelector(".dkarta").append($("bigmap")); else kartaHemma();
    kartlage(); drawTrips(true);
    if (fokus) b.focus();
  };
  for (const b of flikar) {
    b.addEventListener("click", () => visaFlik(b));
    b.addEventListener("keydown", e => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); visaFlik(flikar[(flikar.indexOf(b) + 1) % 2], true); } });
  }
  // Läge, hållplatsnamn och gångsträckor: zooma kartan dit (på mobil först till fliken Karta)
  d.addEventListener("click", e => zoomKlick(e, t, () => { if ($("ws").classList.contains("utan-karta") || mobil.matches) visaFlik(flikar[1]); }));
  d.querySelector(".pinbtn").addEventListener("click", () => pinTrip(t));
  d.querySelector(".sakrare")?.addEventListener("click", sakrareByten);
  el.append(d);
  showLive();
  hoverKey = null; markHover();
  drawTrips(true);
}

function platform(place, leg) {
  const p = place.stop?.platformCode;
  if (!p) return "";
  return `<button type="button" class="chip zoomknapp" data-zoom="${place.lat},${place.lon}">${leg.mode === "RAIL" || leg.mode === "SUBWAY" || leg.mode === "TRAM" ? "Spår" : "Läge"} ${esc(p)}<span class="sr"> – visa på kartan</span></button>`;
}
// Klick på .zoomknapp (hållplatsnamn, läge/spår, gångsträcka) i resedetaljerna och i en sparad resa: zooma kartan dit.
// fore: visa kartan först (fliken Karta i detaljvyn, scrolla till kartan i en sparad resa). Spårkartan byts mot vanlig karta.
function zoomKlick(e, t, fore) {
  const z = e.target.closest(".zoomknapp");
  if (!z) return;
  const ben = z.dataset.zoomBen != null ? t.legs[+z.dataset.zoomBen] : null;
  const pts = ben ? (ben.legGeometry?.points ? decode(ben.legGeometry.points) : [[ben.from.lat, ben.from.lon], [ben.to.lat, ben.to.lon]])
    : [z.dataset.zoom.split(",").map(Number)];
  fore?.();
  if (spar.visas) { spar.val = false; updateSpar(); }
  requestAnimationFrame(() => pts.length > 1 ? big.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 18 }) : big.setView(pts[0], 18));
}
// gångsträcka som knapp: ikon och text på en rad
const gangKnapp = (l, i, text) => `<button type="button" class="gangrad zoomknapp" data-zoom-ben="${i}"><span class="walk${STREET[l.mode] ? " street" : ""}">${STREET[l.mode]?.icon || WALK_SVG}</span><span>${text}</span><span class="sr"> – visa på kartan</span></button>`;
// Hållplatsnamn i resedetaljerna: klick zoomar kartan dit
const zoomNamn = place => place.lat != null
  ? `<button type="button" class="zoomknapp" data-zoom="${place.lat},${place.lon}">${esc(place.name)}<span class="sr"> – visa på kartan</span></button>` : `<span>${esc(place.name)}</span>`;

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
const msgHtml = (m, l) => `<div class="alert ${m.category}">${MSG_ICON[m.category] || INFO_SVG}<div>${m.header ? `<strong>${esc(m.header)}</strong>` : ""}${m.details ? `<p>${esc(m.details).replace(/\n+/g, "<br>")}</p>` : ""}${
  l && helaLinjen(m) && l.route?.gtfsId && !state.exclude?.some(x => x.id === l.route.gtfsId) ? `<button type="button" class="secondary undvik" data-route="${esc(l.route.gtfsId)}" data-namn="${esc(`${lineInfo(l).name.toLowerCase()} ${lineInfo(l).n}`)}">Sök resor utan ${esc(lineInfo(l).name.toLowerCase())} ${esc(lineInfo(l).n)}</button>` : ""}</div></div>`;
function timelineHtml(t) {
  // bytestiden visas där bytet börjar: efter avstigningen, före gången till nästa fordon
  const items = [], marg = new Map(bytesMarginaler(t).map(x => [x.prev, x]));
  t.legs.forEach((l, i) => {
    if (l.transitLeg) {
      const li = lineInfo(l), bm = marg.get(i);   // bytet efter det här benet
      const stops = l.intermediatePlaces || [];
      items.push(`<li class="leg" style="--lc:${li.bg}">
        <span class="t">${timeHtml(l.start, { block: true })}</span><span class="bar"><span class="vehdot" data-vdot="${esc(legId(l))}" hidden></span></span>
        <div class="body">
          <div class="stopname">${zoomNamn(l.from)}${badge(l)}</div>
          <p class="live" data-vleg="${esc(legId(l))}" aria-live="off" hidden></p>
          <div class="meta">${platform(l.from, l)}</div>
          <div class="desc">${esc(li.name)} ${esc(li.n)}${l.headsign ? ` mot ${esc(l.headsign)}` : ""}${t._kombi === "BOARD" ? " · cykeln med ombord" : ""}</div>
          ${l.navet?.byte ? `<div class="tips"><span aria-hidden="true">⇄</span> ${esc(l.navet.byte)}</div>` : ""}
          ${l.navet?.tips ? `<div class="tips"><span aria-hidden="true">💡</span> ${esc(l.navet.tips)}</div>` : ""}
          ${legMessages(l).filter(m => m.at !== "to").map(m => msgHtml(m, l)).join("")}
          ${stops.length ? `<details class="stops"><summary>Visa ${stops.length} ${stops.length === 1 ? "hållplats" : "hållplatser"}</summary><ol>${
            stops.map(s => `<li><span>${s.arrival ? timeHtml(s.arrival) : ""}</span><span>${esc(s.name)}</span></li>`).join("")}</ol></details>` : ""}
        </div>
      </li>
      <li class="leg end" style="--lc:${li.bg}">
        <span class="t">${timeHtml(l.end, { block: true })}</span><span class="bar"></span>
        <div class="body"><div class="stopname">${zoomNamn(l.to)}</div><div class="meta">${platform(l.to, l)}</div>
          ${legMessages(l).filter(m => m.at === "to").map(m => msgHtml(m, l)).join("")}${bm ? bytesHtml(bm) : ""}</div>
      </li>`);
    } else {
      const firstLeg = i === 0;
      items.push(`<li class="leg walking${firstLeg ? "" : " nodot"}${STREET[l.mode] ? " street" : ""}">
        <span class="t">${firstLeg ? timeHtml(l.start, { block: true }) : ""}</span><span class="bar"></span>
        <div class="body">
          ${firstLeg ? `<div class="stopname">${zoomNamn(l.from)}</div>` : ""}
          <div class="walkdesc">${gangKnapp(l, i, STREET[l.mode] ? `${STREET[l.mode].verb} ${distText(l.distance)}, ca ${mins(l.duration)} min${l.to.vehicleParking ? ` till ${esc(parkName(l.to))}` : ""}`
            : `Gå ${distText(l.distance)}, ca ${mins(l.duration)} min${l.from.vehicleParking ? ` från ${esc(parkName(l.from))}` : ""}`)}</div>
          ${featHtml(l)}
          ${l.navet?.uppgang ? `<ul class="feat"><li class="entrance"><span aria-hidden="true">${FEAT_ICON.entrance}</span><span>${esc(l.navet.uppgang)}</span></li></ul>` : ""}
        </div>
      </li>`);
      if (i === t.legs.length - 1) items.push(`<li class="leg end walking">
        <span class="t">${timeHtml(l.end, { block: true })}</span><span class="bar"></span>
        <div class="body"><div class="stopname">${zoomNamn(l.to)}</div></div>
      </li>`);
    }
  });
  const walked = t.legs.filter(l => l.mode === "WALK").reduce((s, l) => s + l.distance, 0);
  const streetKm = Object.keys(STREET).map(m => [m, t.legs.filter(l => l.mode === m).reduce((s, l) => s + l.distance, 0)]).filter(x => x[1]);
  return `<ol class="tl">${items.join("")}</ol>
    <p class="summary">${durText(t.duration)} · ${t.numberOfTransfers === 0 ? "inga byten" : `${t.numberOfTransfers} ${t.numberOfTransfers === 1 ? "byte" : "byten"}`} · ${distText(walked)} gång${streetKm.map(([m, d]) => ` · ${distText(d)} ${m === "CAR" ? "bil" : "cykel"}`).join("")}</p>
    ${prisCo2Html(t)}`;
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
  // Cykeln med ombord där SL tillåter det (grafens turer har bikes_allowed enligt SL:s regler, se scripts/cykel_gtfs.py)
  BOARD: { verb: "Cykla", icon: BIKE_SVG, tag: "Cykel ombord", access: "BICYCLE", name: "Cykel", legMode: "BICYCLE" },
};
const parkName = p => (p.vehicleParking?.name && !/^P\+R$/i.test(p.vehicleParking.name) ? p.vehicleParking.name : p.name.replace(/ \(#\d+\)$/, "")) || "parkeringen";
// Bil + kollektivt: kort bilresa till en station med spårtrafik. Bussar tas inte med (man ska inte parkera vid en
// busshållplats), och bilen viktas upp så att OTP hellre parkerar tidigt. Resor med lång bilsträcka sorteras bort nedan.
const KOMBI = {
  // bilen bara när den sparar tydligt med tid: minst 5 min och minst 15 % mot kollektivt hela vägen
  CAR: { carReluctance: 3, noBus: true, maxAccessMin: 25, maxShare: .4, accessWeight: 1, minAccessM: 2000, minGainMin: 5, minGainShare: .15 },
  BICYCLE: { maxAccessMin: 40, maxShare: .6, accessWeight: .3, minAccessM: 1500, minGainMin: 3 },
  BOARD: { maxAccessMin: 40, maxShare: .7, accessWeight: .3, minAccessM: 0, ombord: true },   // inget krav på tidsvinst: cykeln finns med vid målet
};
const DIRECT_Q = `query D($from: PlanLabeledLocationInput!, $to: PlanLabeledLocationInput!, $dateTime: PlanDateTimeInput) {
  ${["BICYCLE", "WALK", "CAR"].map(m => `${m}: planConnection(origin: $from, destination: $to, dateTime: $dateTime, first: 1,
    modes: { directOnly: true, direct: [${m}] }) { edges { node { duration legs { distance legGeometry { points } } } } }`).join("\n  ")}
}`;
let searchNo = 0;
function kombiVars(base, m) {
  const k = KOMBI[m], v = { ...base, first: 8 };
  delete v.after; delete v.before; delete v.last;
  let transit = v.modes?.transit?.transit || ALL_MODES.flatMap(x => [x, ...(EXTRA_MODES[x] || [])]).map(mode => ({ mode }));
  if (k.noBus) transit = transit.filter(x => !["BUS", "COACH", "TROLLEYBUS"].includes(x.mode));
  const tr = { ...(v.modes?.transit || {}), access: [STREET[m].access], transit };
  if (k.ombord) { tr.egress = ["BICYCLE"]; tr.transfer = ["BICYCLE"]; }
  v.modes = { ...(v.modes || {}), transit: tr };
  if (k.carReluctance) v.prefs = merge(v.prefs, { street: { car: { reluctance: k.carReluctance } } });
  return v;
}
// Jämförelsen av färdsätt (Kollektivt, Bil + kollektivt, Cykel + kollektivt, Cykel, Gång, med väder från SMHI) visas
// inte i sökrutan just nu. Kombinationerna finns kvar som filter ("Börja resan med"). Sätt true för att visa den igen.
const VISA_JAMFOR = false;
function startExtras() {
  const no = ++searchNo;
  const base = variables(state);
  $("jamfor").hidden = !VISA_JAMFOR;
  if (VISA_JAMFOR) $("jamfor").innerHTML = `<p class="loading">Jämför med andra färdsätt …</p>`;
  directShown = null; directLayer.clearLayers(); tripsLayer.addTo(big); vehLayer.addTo(big);
  state.view = "T"; state.kombiBest = null; spar.val = null;
  // cykel och gång hela vägen behövs bara till jämförelsen
  const direct = VISA_JAMFOR ? gql(DIRECT_Q, { from: base.from, to: base.to, dateTime: base.dateTime }).catch(() => null) : Promise.resolve(null);
  // Kombinerade resor räknas fram till jämförelsen; i listan visas de bara om de valts under filter.
  // Utan jämförelsen, och för cykel ombord, bara de som valts (färre sökningar mot OTP)
  const combos = Promise.all(Object.keys(STREET).filter(m => VISA_JAMFOR && m !== "BOARD" || state.f.kombi?.includes(m)).map(m =>
    gql(QUERY, kombiVars(base, m)).then(d => d.planConnection.edges.map(e => ({ ...e.node, _kombi: m }))).catch(() => [])));
  return { no, direct, combos };
}
const accessLeg = t => t.legs.find(l => l.mode === (STREET[t._kombi].legMode || t._kombi));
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
    if (k.minGainMin && !(t.duration <= best - Math.max(k.minGainMin * 60, (k.minGainShare || 0) * best))) return false;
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
// korta namn när rutorna ligger på en rad (mobil)
const KORT = { "Kollektivt": "Kollektivt", "Bil + kollektivt": "Bil + KT", "Cykel + kollektivt": "Cykel + KT", "Cykel ombord": "Cykel ombord" };
function renderJamfor() {
  if (!VISA_JAMFOR) { $("jamfor").hidden = true; return; }
  const d = state.direct, transit = state.trips.filter(t => !t._kombi && t.legs.some(l => l.transitLeg));
  const fast = transit.length ? Math.min(...transit.map(t => t.duration)) : null;
  const node = m => d?.[m]?.edges?.[0]?.node;
  const dist = m => node(m)?.legs.reduce((s, l) => s + l.distance, 0);
  const pressed = key => key === "T" || key.startsWith("K") ? state.view === key : directShown === key;
  const regn = state.vader?.nederbord;
  const tile = (key, icon, name, dur, sub = "", g = null, utomhus = false) => `<button type="button" class="jf${key === "T" || key.startsWith("K") ? " vy" : ""}" data-m="${key}" ${dur ? `aria-pressed="${pressed(key)}"` : "disabled"}>
      <span class="jf-ic">${icon}</span><span class="jf-n"><span class="lang">${name}</span><span class="kort">${KORT[name] || name}</span></span><span class="jf-t">${dur ? durText(dur) : "–"}</span>${sub ? `<span class="jf-d">${sub}</span>` : ""}${
      g != null && dur ? `<span class="jf-c">CO₂ ${co2Text(g)}</span>` : ""}${utomhus && regn ? `<span class="jf-r">${state.vader.sno ? "Snö" : "Regn"} väntas</span>` : ""}</button>`;
  const fastT = transit.find(t => t.duration === fast);
  const tiles = [tile("T", BUS_SVG, "Kollektivt", fast, fast ? "snabbaste" : "", fastT ? co2g(fastT.legs) : null)];
  for (const m of Object.keys(STREET)) {
    const t = bestKombi(m);
    if (t) tiles.push(tile(`K${m}`, `${STREET[m].icon}`, STREET[m].tag, t.duration, `${STREET[m].name.toLowerCase()} ${mins(accessLeg(t).duration)} min till ${esc(t.legs.find(l => l.transitLeg).from.name)}`, co2g(t.legs), m !== "CAR"));
  }
  // Cykel och gång bara när det är rimligt: cykel högst 1,5 tim, gång högst 1 tim (eller inte längre än kollektivt)
  const bike = node("BICYCLE"), walk = node("WALK");
  // Vid nederbörd: kortare gränser för cykel och gång
  if (bike && bike.duration <= (regn ? 45 : 90) * 60) tiles.push(tile("BICYCLE", BIKE_SVG, "Cykel", bike.duration, distText(dist("BICYCLE")), 0, true));
  if (walk && (walk.duration <= (regn ? 30 : 60) * 60 || (fast && walk.duration <= fast))) tiles.push(tile("WALK", WALK_SVG, "Gång", walk.duration, distText(dist("WALK")), 0, true));
  const bilG = dist("CAR") ? dist("CAR") / 1000 * (CO2.CAR ?? 0) : null;
  $("jamfor").hidden = false;
  $("jamfor").innerHTML = `<h2 class="sr">Jämför färdsätt</h2>${vaderHtml()}<div class="jf-rad">${tiles.join("")}</div>
    <p class="jf-note">Kollektivt och kombinationerna visar sina resor i listan, cykel och gång visar vägen på kartan.${
      bilG ? ` Bil hela vägen: ${co2Text(bilG)} CO₂e.` : ""} Utsläppen är grova uppskattningar per person.${(state.f.kombi || []).filter(m => !state.kombiBest?.[m]?.length).map(m => ` ${STREET[m].tag}: inga rimliga resor för den här sökningen.`).join("")}</p>`;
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
  if (mobil.matches && $("ws").classList.contains("utan-karta")) { karta.oppen = true; kartlage(); $("bigmap").scrollIntoView({ behavior: "smooth", block: "nearest" }); }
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
  const now = Date.now(), trips = mode === "folj" && follow?.trip ? [follow.trip] : mode === "sok" ? visibleTrips() : [];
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
  const trips = mode === "folj" && follow?.trip ? [follow.trip] : mode === "sok" ? visibleTrips() : [];
  const sel = mode === "folj" ? (follow?.trip ? tripKey(follow.trip) : null) : state.open || hoverKey;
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
  const delad = h.startsWith("delad=") ? decodeURIComponent(h.slice(6)) : null;
  const rec = id && loadPinned().find(x => x.id === id);
  const prev = mode;
  mode = rec || delad ? "folj" : h === "installningar" ? "inst" : h === "mina" || id ? "mina" : "sok";
  follow = rec ? { id, rec, trip: rec.trip, step: "" } : delad ? { id: `delad:${delad}`, delad, rec: {}, trip: null, step: "" } : null;
  clearInterval(delTimer); delTimer = null;
  if (delad) { $("mine").innerHTML = `<h1 tabindex="-1">Delad resa</h1><p class="loading">Hämtar resan …</p>`; delete $("mine").dataset.follow;
    hamtaDelad(delad); delTimer = setInterval(() => !document.hidden && hamtaDelad(delad), 20_000); }
  if (rec) aterregistrera(rec);
  $("ws").classList.toggle("mina", mode !== "sok");
  kartaHemma(); kartlage();
  const flik = mode === "sok" ? "tab-sok" : mode === "inst" ? "tab-inst" : "tab-mina";
  for (const id of ["tab-sok", "tab-mina", "tab-inst"]) { $(id).setAttribute("aria-selected", String(id === flik)); $(id).tabIndex = id === flik ? 0 : -1; }
  $("mine").setAttribute("aria-labelledby", flik);
  $("mine").hidden = mode === "sok";
  if (mode === "sok") renderAktiva();
  pinLayer[mode === "sok" ? "addTo" : "remove"](big);
  directLayer[mode === "sok" ? "addTo" : "remove"](big);
  if ((mode !== "folj" || delad) && gps.on) toggleGps();
  if (!delad) drawGps();
  big.closePopup();
  if (mode === "mina") renderMine();
  if (mode === "inst") renderInst();
  if (mode === "folj" && follow.trip) { renderFollow(); refreshFollow(); }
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
$("tab-inst").addEventListener("click", () => { location.hash = "installningar"; });
$("ws").querySelector(".tabs").addEventListener("keydown", e => {
  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const tabs = ["tab-sok", "tab-mina", "tab-inst"], i = tabs.indexOf(e.target.id);
  const other = $(tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]);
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
    : `<p class="mine-intro">Du har inga fästa resor. Sök en resa, öppna ett resförslag och välj <strong>Fäst och följ resan</strong>.</p>`}
`;
  for (const b of $("mine").querySelectorAll(".remove")) b.addEventListener("click", () => {
    const r = loadPinned().find(x => x.id === b.dataset.id);
    slutaAvisera(r); if (r?.dela) delaPut(r, { sluta: true });
    savePinned(loadPinned().filter(x => x.id !== b.dataset.id)); renderMine(); $("mine").querySelector("h1").focus();
  });
}

// Realtid för den fästa resans sträckor (nya tider och hållplatstider)
async function refreshFollow() {
  const t = follow?.trip;
  if (!t || document.hidden || live.paused) return;
  const legs = t.legs.map((l, i) => [l, i]).filter(([l]) => l.transitLeg && l.id && ms(realTime(l.end)) > Date.now() - 10 * 60_000);
  if (!legs.length) return;
  const q = `{ ${legs.map(([l, i]) => `l${i}: leg(id: ${JSON.stringify(l.id)}) { realTime realtimeState start { scheduledTime estimated { time delay } } end { scheduledTime estimated { time delay } }
    intermediatePlaces { name lat lon stop { gtfsId } arrival { scheduledTime estimated { time } } } }`).join("\n")} }`;
  const d = await gql(q).catch(() => null);
  if (!d || !follow || follow.trip !== t) return;
  for (const [l, i] of legs) if (d[`l${i}`]) Object.assign(l, d[`l${i}`]);
  if (!follow.delad) {
    savePinned(loadPinned().map(x => x.id === follow.id ? { ...x, trip: t } : x));
    if (follow.rec.dela) delaPut(follow.rec, { resa: delbar(follow.rec) });
  }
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
  const pos = !follow?.delad && gps.on ? gps.pos : null;
  const g = pos ? gpsOnTrip(t, i, pos) : null;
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
  if (!follow?.trip) return;
  const t = follow.trip, p = progressOf(t), a = nextAction(t, p);
  const [cls, txt] = statusOf(t);
  const first = t.legs[0], last = t.legs.at(-1);
  // sr-meddelande bara när steget byts (inte varje uppdatering av minuter)
  const step = `${a.h}`;
  const announce = step !== follow.step; follow.step = step;
  const marg = new Map(bytesMarginaler(t).map(x => [x.prev, x]));   // bytestiden efter avstigningen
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
        <div class="pname">${l.from.vehicleParking ? esc(parkName(l.from)) : zoomNamn(l.from)}${l.transitLeg ? badge(l) : ""}</div>
        ${l.transitLeg ? `<div class="meta">${platform(l.from, l)}</div>` : ""}
        <div class="pdesc">${l.transitLeg ? `${esc(li.name)} ${esc(li.n)} mot ${esc(l.headsign || l.to.name)}` : gangKnapp(l, i, `${STREET[l.mode]?.verb || "Gå"} ${distText(l.distance)}, ca ${mins(l.duration)} min${
            l.to.vehicleParking ? ` till ${esc(parkName(l.to))}` : l.from.vehicleParking ? ` från ${esc(parkName(l.from))}` : ""}`)}
          ${state === "klar" ? `<span class="sr"> (avklarad)</span>` : state === "nu" ? `<span class="sr"> (pågår nu)</span>` : ""}</div>
        ${l.transitLeg ? `${l.navet?.byte ? `<div class="tips"><span aria-hidden="true">⇄</span> ${esc(l.navet.byte)}</div>` : ""}${l.navet?.tips ? `<div class="tips"><span aria-hidden="true">💡</span> ${esc(l.navet.tips)}</div>` : ""}${
            legMessages(l).filter(m => m.at !== "to").map(m => msgHtml(m, null)).join("")}`
          : `${featHtml(l)}${l.navet?.uppgang ? `<ul class="feat"><li class="entrance"><span aria-hidden="true">${FEAT_ICON.entrance}</span><span>${esc(l.navet.uppgang)}</span></li></ul>` : ""}`}
        ${l.transitLeg ? `<p class="live" data-vleg="${esc(legId(l))}" aria-live="off" hidden></p>` : ""}
        ${stops.length ? `<details class="stops"${state === "nu" ? " open" : ""}><summary>${plural(stops.length, "hållplats", "hållplatser")} på vägen</summary><ol>${
          stops.map((s, k) => `<li class="${k < passed ? "passerad" : ""}"><span>${s.arrival ? timeHtml(s.arrival) : ""}</span><span>${esc(s.name)}</span></li>`).join("")}</ol></details>` : ""}
        ${l.transitLeg ? `<p class="pavstig">Kliv av vid <strong>${zoomNamn(l.to)}</strong> ${hhmm(realTime(l.end))}${l.to.stop?.platformCode ? ` ${platform(l.to, l)}` : ""}</p>${
          legMessages(l).filter(m => m.at === "to").map(m => msgHtml(m, null)).join("")}${marg.get(i) ? bytesHtml(marg.get(i)) : ""}` : ""}
      </div>
    </li>`;
  }).join("") + `<li class="pl end ${p.done ? "klar" : "sen"}"><span class="t">${timeHtml(last.end, { block: true })}</span><span class="pbar" aria-hidden="true"></span>
    <div class="pbody"><div class="pname">${zoomNamn(last.to)}</div><div class="pdesc">Framme</div></div></li>`;
  const m = $("mine");
  if (m.dataset.follow !== follow.id) {   // stommen byggs en gång; därefter byts bara det som ändrats
    m.dataset.follow = follow.id;
    const dl = !!follow.delad;
    m.innerHTML = `<p class="back">${dl ? `<a href="./">← Sök egen resa</a>` : `<a href="#mina">← Mina resor</a>`}</p>
    <h1 tabindex="-1">${dl ? "Delad resa" : "Din resa"}</h1>
    <p class="fl-route" id="fl-route"></p>
    ${dl ? `<p class="fl-eta" id="fl-eta"></p>` : ""}
    <div class="fl-now" id="fl-now"></div>
    <div class="fl-problem" id="fl-problem" role="alert" hidden></div>
    <p class="sr" role="status" id="fl-sr"></p>
    <div class="fl-actions"${dl ? " hidden" : ""}>
      <button type="button" class="secondary" id="gps-btn" aria-pressed="false"></button>
      <button type="button" class="secondary" id="avis-btn" aria-expanded="false" aria-controls="fl-avis"></button>
      <button type="button" class="secondary" id="dela-btn"></button>
      <button type="button" class="link" id="replan-btn">Hitta ny resa härifrån</button>
      <button type="button" class="link" id="gps-center" hidden>Centrera på mig</button>
      <button type="button" class="link" id="live-pause" aria-pressed="false"></button>
      <button type="button" class="link" id="unpin">Ta bort resan</button>
    </div>
    <p class="formerror" id="fl-avis-fel" role="alert" hidden></p>
    <div class="fl-avis" id="fl-avis" hidden></div>
    <div class="fl-dela" id="fl-dela" hidden>
      <label for="dela-url">Länk till din resa</label>
      <div class="dela-rad"><input id="dela-url" readonly><button type="button" class="secondary" id="dela-kopiera">Kopiera länken</button></div>
      <p class="fl-note">Den som har länken ser resförslaget som det ser ut här, med nya tider om något ändras. Din position delas inte. Delningen slutar 30 min efter ankomst.</p>
      <button type="button" class="link" id="dela-sluta">Sluta dela</button>
    </div>
    <div class="fl-replan" id="fl-replan" hidden></div>
    <p class="formerror" id="fl-err" hidden></p>
    <p class="fl-note" id="fl-off" hidden></p>
    <ol class="prog" id="prog"></ol>
    <p class="fl-note" id="fl-foot"></p>`;
    $("gps-btn").addEventListener("click", () => { toggleGps(); renderFollow(); });
    // hållplatsnamn, läge och gångsträckor i resan: zooma kartan dit (slutar följa positionen)
    $("prog").addEventListener("click", e => zoomKlick(e, follow.trip, () => {
      if (gps.on && gps.follow) { gps.follow = false; renderFollow(); }
      if (mobil.matches) $("bigmap").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }));
    $("gps-center").addEventListener("click", () => { gps.follow = true; if (gps.pos) big.setView([gps.pos.lat, gps.pos.lon], Math.max(big.getZoom(), 16)); renderFollow(); $("gps-btn").focus(); });
    $("live-pause").addEventListener("click", () => { live.paused = !live.paused; if (!live.paused) { pollVehicles(); refreshFollow(); } renderFollow(); });
    $("unpin").addEventListener("click", () => {
      slutaAvisera(follow.rec); if (follow.rec.dela) delaPut(follow.rec, { sluta: true });
      savePinned(loadPinned().filter(x => x.id !== follow.id)); location.hash = "mina"; });
    $("avis-btn").addEventListener("click", () => {
      const open = $("fl-avis").hidden;
      $("fl-avis").hidden = !open; $("avis-btn").setAttribute("aria-expanded", String(open));
      if (open) renderAvis().then(() => $("fl-avis").querySelector("h2")?.focus());
    });
    $("dela-btn").addEventListener("click", delaResa);
    $("dela-sluta").addEventListener("click", slutaDela);
    $("dela-kopiera").addEventListener("click", async e => {
      try { await navigator.clipboard.writeText($("dela-url").value); e.target.textContent = "Kopierad"; } catch { $("dela-url").select(); e.target.textContent = "Markera och kopiera"; }
      setTimeout(() => { e.target.textContent = "Kopiera länken"; }, 2000);
    });
    $("replan-btn").addEventListener("click", nyResa);
    $("fl-problem").addEventListener("click", e => { if (e.target.closest("button")) nyResa(); });
  }
  const set = (id, html) => { const el = $(id); if (el.innerHTML !== html) el.innerHTML = html; };
  set("fl-route", `${esc(follow.rec.from || first.from.name)} → ${esc(follow.rec.to || last.to.name)} · ${esc(dayLabel(first.start.scheduledTime))} ${hhmm(realTime(first.start))}–${hhmm(realTime(last.end))} · <span class="pstatus ${cls}">${esc(txt)}</span>`);
  $("fl-now").classList.toggle("done", !!p.done);
  set("fl-now", `${a.b ? `<div class="fl-badge">${a.b}</div>` : ""}<div><p class="fl-h">${esc(a.h)}</p><p class="fl-d">${esc(a.d)}</p>${a.step ? `<p class="fl-step">${esc(a.step)}</p>` : ""}${
    a.s && a.s.phase !== "passerat" ? `<p class="live">${liveLine(a.s)}</p>` : ""}</div>`);
  if (announce) $("fl-sr").textContent = `${a.h}. ${a.d}`;
  const pb = problemOf(t, p);
  $("fl-problem").hidden = !pb;
  if (pb) set("fl-problem", `<div><p class="fl-h">${esc(pb.h)}</p><p>${esc(pb.d)}</p></div><button type="button" class="primary">Hitta ny resa härifrån</button>`);
  if (follow.delad) {
    set("fl-eta", p.done ? `Framme vid ${esc(follow.rec.to || last.to.name)} ${hhmm(realTime(last.end))}`
      : `Beräknad ankomst <strong>${hhmm(realTime(last.end))}</strong> till ${esc(follow.rec.to || last.to.name)}${follow.fel ? ` · ${esc(follow.fel)}` : ""}`);
  }
  const rec = follow.rec, av = rec.avis || {};
  set("avis-btn", `${BELL_SVG}${av.webb || av.epost || av.ntfy ? "Aviseringar på" : "Aviseringar"}`);
  set("dela-btn", `${SHARE_SVG}${rec.dela ? "Dela igen" : "Dela resan"}`);
  $("fl-dela").hidden = !rec.dela;
  if (rec.dela && $("dela-url").value !== delaUrl(rec.dela.id)) $("dela-url").value = delaUrl(rec.dela.id);
  $("gps-btn").setAttribute("aria-pressed", String(gps.on));
  set("gps-btn", `${GPS_SVG}${gps.on ? "Stäng av GPS" : "Navigera med GPS"}`);
  $("gps-center").hidden = !(gps.on && !gps.follow);
  $("live-pause").setAttribute("aria-pressed", String(live.paused));
  $("live-pause").textContent = live.paused ? "Starta uppdateringen" : "Pausa uppdateringen";
  $("fl-err").hidden = !gps.err; $("fl-err").textContent = gps.err;
  const off = !follow.delad && gps.on && gps.pos && !p.g && !p.pre && !p.done;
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
const BELL_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;
const SHARE_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 15V3M7 8l5-5 5 5M5 12v8h14v-8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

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
  const delad = false, pos = follow?.delad && mode === "folj" ? null : gps.pos;
  if (!pos) return;
  const c = UI.farg("var(--link)");
  if (pos.acc) L.circle([pos.lat, pos.lon], { radius: pos.acc, color: c, weight: 1, fillOpacity: .12, interactive: false }).addTo(gpsLayer);
  L.circleMarker([pos.lat, pos.lon], { radius: 8, color: UI.farg("var(--page)"), weight: 3, fillColor: c, fillOpacity: 1 })
    .bindTooltip(delad ? `Senast kända position ${follow.posAt ? hhmm(new Date(follow.posAt).toISOString()) : ""}` : "Du är här").addTo(gpsLayer);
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
function gpsOnTrip(t, i0, pos = gps.pos) {
  let best = null;
  for (let i = Math.max(0, i0 - 1); i <= Math.min(t.legs.length - 1, i0 + 1); i++) {
    const l = t.legs[i];
    const pts = l.legGeometry?.points ? decode(l.legGeometry.points) : [[l.from.lat, l.from.lon], [l.to.lat, l.to.lon]];
    const r = project(pts, [pos.lat, pos.lon]);
    if (!best || r.d < best.d) best = { ...r, i, f: r.total ? r.along / r.total : 0 };
  }
  gps.offDist = best?.d || 0;
  return best && best.d <= Math.max(60, pos.acc || 0) ? best : null;
}

// ---------- profil och sparade platser (bara i den här webbläsaren) ----------
const PROFIL_KEY = "resesok.profil", PLATS_KEY = "resesok.platser";
const loadJson = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const saveJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* fullt eller avstängt */ } };
const profil = () => ({ fart: "", stegfritt: false, undvikBuss: false, maxtr: "", slack: "", ...loadJson(PROFIL_KEY, {}) });
const FART = { lugn: ["Lugnt", 1.0], "": ["Normalt", null], rask: ["Raskt", 1.7] };   // m/s; OTP:s standard är 1,33
const BUSSAR = ["BUS", "COACH", "TROLLEYBUS"];
const platser = () => loadJson(PLATS_KEY, []);
const HOME_SVG = svg("M4 11 12 4l8 7M6 10v10h12V10M10 20v-6h4v6");
const WORK_SVG = svg("M5 21V4h10v17M15 9h4v12M3 21h18M8 7.5h1M11 7.5h1M8 11h1M11 11h1M8 14.5h1M11 14.5h1");
const STAR_SVG = svg("m12 4 2.4 5 5.6.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.6-.8z");
// Typ av plats → ikon i navets ikonuppsättning (hem = hus, kontor = jobb)
const platsTyp = x => {
  const t = x.typ || (/^hem$/i.test(x.namn) ? "hem" : /^(jobb|arbete)/i.test(x.namn) ? "jobb" : "annan");
  return t === "hem" ? "hem" : t === "jobb" ? "kontor" : "stjarna";
};
const PLATS_ORDNING = { hem: 0, kontor: 1, stjarna: 2 };
const platsIkon = x => UI.ikon(platsTyp(x)) || { hem: HOME_SVG, kontor: WORK_SVG, stjarna: STAR_SVG }[platsTyp(x)];

// Profilens standardval förs in i formuläret (om länken inte redan anger något)
function applyProfile(p = profil(), url = new URLSearchParams()) {
  if (!url.get("stegfritt")) $("wheelchair").checked = !!p.stegfritt;
  if (!url.get("byten")) $("maxtr").value = p.maxtr || "";
  if (!url.get("bytestid")) $("slack").value = p.slack || "";
}

// ---------- fliken Inställningar: mina platser och återkommande val ----------
function renderInst() {
  const p = profil(), pl = platser();
  const har = t => pl.some(x => platsTyp(x) === t);
  const typ = !har("hem") ? "hem" : !har("kontor") ? "jobb" : "annan";
  const m = $("mine");
  delete m.dataset.follow;
  m.innerHTML = `<h1 tabindex="-1">Inställningar</h1>
    <p class="mine-intro">Sparas bara i den här webbläsaren.</p>
    <h2 class="mine-h">Mina platser</h2>
    <p class="mine-intro">Platserna finns överst bland förslagen när du skriver i Från och Till, under Min plats.</p>
    ${pl.length ? `<ul class="platser">${pl.map((x, i) => `<li><span class="pikon">${platsIkon(x)}</span><span><strong>${esc(x.namn)}</strong> <span class="muted">${esc(x.label || "")}</span></span>
      <button type="button" class="link plats-bort" data-i="${i}">Ta bort<span class="sr"> ${esc(x.namn)}</span></button></li>`).join("")}</ul>` : ""}
    <form class="plats-ny" id="plats-ny" novalidate>
      <fieldset class="plats-typ"><legend>Lägg till</legend><div class="radios">
        <label class="radio"><input type="radio" name="ptyp" value="hem"${typ === "hem" ? " checked" : ""}><span>Hem</span></label>
        <label class="radio"><input type="radio" name="ptyp" value="jobb"${typ === "jobb" ? " checked" : ""}><span>Jobb</span></label>
        <label class="radio"><input type="radio" name="ptyp" value="annan"${typ === "annan" ? " checked" : ""}><span>Annan plats</span></label></div></fieldset>
      <div class="field" id="f-pnamn"${typ === "annan" ? "" : " hidden"}><label for="plats-namn">Namn</label><input id="plats-namn" maxlength="30" autocomplete="off"></div>
      <div class="field" id="f-plats"><label for="plats">Adress eller plats</label></div>
      <div><button type="submit" class="secondary">Spara plats</button></div>
      <p class="formerror" id="plats-fel" role="alert" hidden></p>
    </form>
    <h2 class="mine-h">Aviseringar via ntfy</h2>
    <p class="mine-intro">Med appen <a href="https://ntfy.sh/" target="_blank" rel="noopener">ntfy</a> får du besked om sparade resor och störningar på dina linjer, även när sidan är stängd. Ämnet fungerar som ett lösenord: välj ett som är svårt att gissa.</p>
    <form class="ntfy-form" id="ntfy-form" novalidate>
      <div class="field"><label for="ntfy-amne">Ämne</label><input id="ntfy-amne" maxlength="64" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(ntfyVal()?.amne || "")}" aria-describedby="ntfy-amne-tips"></div>
      <p class="fl-note" id="ntfy-amne-tips">6–64 tecken: bokstäver a–z, siffror, - och _.</p>
      <details class="ntfy-mer"><summary>Egen ntfy-server</summary>
        <div class="field"><label for="ntfy-server">Server</label><input id="ntfy-server" type="url" inputmode="url" value="${esc(ntfyVal()?.server || "https://ntfy.sh")}"></div></details>
      <div class="avis-knappar"><button type="submit" class="secondary">Spara</button>
        <button type="button" class="link" id="ntfy-slump">Skapa ett nytt ämne</button>
        ${ntfyVal() ? `<button type="button" class="link" id="ntfy-test">Skicka ett provmeddelande</button>` : ""}</div>
      ${ntfyVal() ? `<p class="fl-note">Prenumerera i ntfy-appen på ämnet <strong>${esc(ntfyVal().amne)}</strong>, eller öppna <a href="${esc(ntfyVal().server)}/${esc(ntfyVal().amne)}" target="_blank" rel="noopener">${esc(ntfyVal().server.replace(/^https:\/\//, ""))}/${esc(ntfyVal().amne)}</a>.</p>` : ""}
      <p class="fl-note" id="ntfy-ok" role="status"></p>
    </form>
    <h2 class="mine-h">Bevakade linjer</h2>
    <div id="linjebev">${loadJson(LINJEBEV_KEY, []).length ? `<p class="loading">Hämtar bevakningarna …</p>`
      : `<p class="mine-intro">Inga ännu. Öppna en sparad resa, välj Aviseringar och Bevaka linjerna.</p>`}</div>
    <h2 class="mine-h">När du söker resor</h2>
    <form class="profil" id="profil">
      <fieldset><legend>Gånghastighet</legend><div class="radios">${Object.entries(FART).map(([k, [n]]) =>
        `<label class="radio"><input type="radio" name="fart" value="${k}"${p.fart === k ? " checked" : ""}><span>${n}</span></label>`).join("")}</div></fieldset>
      <div class="checks">
        <label class="check"><input type="checkbox" name="stegfritt"${p.stegfritt ? " checked" : ""}><span>Resa utan trappor (stegfritt)</span></label>
        <label class="check"><input type="checkbox" name="undvikBuss"${p.undvikBuss ? " checked" : ""}><span>Undvik buss när det finns annat</span></label>
      </div>
      <div class="grid3">
        <div class="field"><label for="p-maxtr">Byten</label><select id="p-maxtr" name="maxtr">${$("maxtr").innerHTML}</select></div>
        <div class="field"><label for="p-slack">Tid för byten</label><select id="p-slack" name="slack">${$("slack").innerHTML}</select></div>
      </div>
      <p class="fl-note" id="profil-ok" role="status"></p>
    </form>`;
  $("p-maxtr").value = p.maxtr; $("p-slack").value = p.slack;
  const ny = new UI.Platsuppslag($("f-plats"), { id: "plats", api: PLACES, minPlats: true });
  $("plats-ny").addEventListener("change", e => {
    if (e.target.name === "ptyp") $("f-pnamn").hidden = e.target.value !== "annan";
  });
  $("plats-ny").addEventListener("submit", async e => {
    e.preventDefault();
    const t = $("plats-ny").querySelector("input[name=ptyp]:checked").value, fel = $("plats-fel");
    const namn = t === "hem" ? "Hem" : t === "jobb" ? "Jobb" : $("plats-namn").value.trim();
    const v = await ny.resolve().catch(() => null);
    fel.hidden = !!(namn && v);
    if (!namn) { fel.textContent = "Skriv ett namn på platsen."; $("plats-namn").focus(); return; }
    if (!v) { fel.textContent = "Välj en adress eller plats."; ny.input.focus(); return; }
    // Hem och Jobb finns bara en gång; andra platser ersätts om namnet är detsamma
    const rest = platser().filter(x => t === "annan" ? x.namn.toLowerCase() !== namn.toLowerCase() : platsTyp(x) !== platsTyp({ typ: t, namn }));
    const label = v.type === "gps" ? "Min plats när den sparades" : v.label || v.name;
    saveJson(PLATS_KEY, [...rest, { namn, typ: t, lat: v.lat, lon: v.lon, label }].sort((a, b) => PLATS_ORDNING[platsTyp(a)] - PLATS_ORDNING[platsTyp(b)]).slice(0, 12));
    renderInst(); $("plats-ny").querySelector("input[name=ptyp]:checked").focus();
  });
  for (const b of m.querySelectorAll(".plats-bort")) b.addEventListener("click", () => {
    saveJson(PLATS_KEY, platser().filter((_, i) => i !== +b.dataset.i)); renderInst(); m.querySelector("h1").focus();
  });
  kopplaNtfy(); renderLinjebev();
  $("profil").addEventListener("change", () => {
    const f = $("profil");
    const np = { fart: f.querySelector("input[name=fart]:checked")?.value || "", stegfritt: f.stegfritt.checked, undvikBuss: f.undvikBuss.checked,
      maxtr: $("p-maxtr").value, slack: $("p-slack").value };
    saveJson(PROFIL_KEY, np); applyProfile(np);
    $("profil-ok").textContent = "Sparat. Gäller nästa sökning.";
  });
}

// ---------- aktiva resor under sökformuläret ----------
function renderAktiva() {
  const now = Date.now();
  const akt = loadPinned().filter(r => tripEnd(r.trip) + 10 * 60_000 > now && tripStart(r.trip) < now + 12 * 3600_000);
  $("aktiva").hidden = !akt.length;
  $("aktiva").innerHTML = akt.length ? `<h2>Mina resor</h2><ul class="pinned">${akt.map(r => {
    const t = r.trip, [cls, txt] = statusOf(t);
    return `<li class="pinned-item ${cls}"><a href="#resa=${esc(r.id)}" class="pinned-link">
      <span class="times">${hhmm(realTime(t.legs[0].start))}<span class="arrow" aria-hidden="true">→</span>${hhmm(realTime(t.legs.at(-1).end))}</span>
      <span class="route">${esc(r.from || t.legs[0].from.name)} → ${esc(r.to || t.legs.at(-1).to.name)}</span>
      <span class="legs">${t.legs.filter(l => l.transitLeg).map(badge).join(`<span class="sep" aria-hidden="true">›</span>`)}</span>
      <span class="pstatus">${esc(txt)}</span></a></li>`; }).join("")}</ul>` : "";
}

// ---------- byten: marginal mellan ankomst och nästa avgång (minus gångtid) ----------
const SNAVT_MIN = 2;
function bytesMarginaler(t) {
  const out = [];
  let prev = null, gang = 0;
  t.legs.forEach((l, i) => {
    if (!l.transitLeg) { gang += l.duration || 0; return; }
    if (prev) out.push({ i, prev: prev.i, l, vid: prev.l.to.name,
      min: (ms(realTime(l.start)) - ms(realTime(prev.l.end)) - gang * 1000) / 60_000 });
    prev = { l, i }; gang = 0;
  });
  return out;
}
function bytesFlagga(t) {
  const m = bytesMarginaler(t);
  if (!m.length) return null;
  const min = Math.min(...m.map(x => x.min));
  return min < 0 ? ["miss", "Bytet hinns troligen inte"] : min < SNAVT_MIN ? ["snavt", "Snävt byte"] : null;
}
const bytesHtml = b => b.min < 0 ? `<p class="byte miss">Bytet hinns troligen inte: ${Math.round(-b.min)} min för lite tid.</p>`
  : b.min < SNAVT_MIN ? `<p class="byte snavt">Snävt byte: ${b.min < 1 ? "under 1 minut" : "ca 1 minut"} till godo efter gången.</p>`
  : `<p class="byte">Bytestid ${Math.round(b.min)} min</p>`;
function sakrareByten() {
  state.sakrare = { slack: $("slack").value };
  $("slack").value = "PT5M";
  state.open = null;
  run();
}

// ---------- störningar som gäller hela linjen: sök utan linjen ----------
const STOR = /inställ|ställs in|stopp|avbrott|ersättningsbuss|begränsad trafik|trafikeras inte|ingen trafik|kraftigt försen|stora förseningar|signalfel|växelfel|spårfel|elfel|olycka|nedriven|ingen tågtrafik/i;
// Inte: enstaka avgångar, enskilda hållplatser eller en del av linjen ("mellan X och Y")
const DELVIS = /\bavgång(en|ar|arna)?\b|\bhållplats|\bmellan\b|vägarbete|flytta[ds]/i;
const helaLinjen = m => m.category === "traffic" && Array.isArray(m.stops) && (!m.stops.length || m.stops.length >= 6)
  && (!m.since || m.since * 1000 <= Date.now()) && (!m.until || m.until * 1000 > Date.now())
  && STOR.test(`${m.header} ${m.details}`) && !DELVIS.test(m.header);
$("list").addEventListener("click", e => {
  const b = e.target.closest(".undvik");
  if (!b) return;
  state.exclude = [...(state.exclude || []).filter(x => x.id !== b.dataset.route), { id: b.dataset.route, namn: b.dataset.namn }];
  state.open = null;
  run();
});
function renderBanner() {
  const parts = [];
  if (state.exclude?.length) parts.push(`<p>Visar resor utan ${esc(state.exclude.map(x => x.namn).join(" och "))}.</p><button type="button" class="link" data-b="alla">Visa alla resor igen</button>`);
  if (state.sakrare) parts.push(`<p>Visar resor med minst 5 minuter för byten.</p><button type="button" class="link" data-b="byten">Återställ bytestiden</button>`);
  const nb = state.vader?.sno ? "snö" : "regn";
  if (state.vaderAndrat) parts.push(`<p>${nb[0].toUpperCase() + nb.slice(1)} väntas vid avresan, så resor med långa gångsträckor undviks.</p><button type="button" class="link" data-b="vader">Sök utan hänsyn till ${nb}</button>`);
  else if (state.ignoreraVader && state.vader?.nederbord) parts.push(`<p>Visar resor utan hänsyn till ${nb}.</p><button type="button" class="link" data-b="vaderpa">Undvik långa gångsträckor igen</button>`);
  $("banner").hidden = !parts.length;
  $("banner").innerHTML = parts.map(p => `<div>${p}</div>`).join("");
}
$("banner").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.b === "alla") state.exclude = [];
  if (b.dataset.b === "byten") { $("slack").value = state.sakrare?.slack || ""; state.sakrare = null; }
  if (b.dataset.b === "vader" || b.dataset.b === "vaderpa") { state.ignoreraVader = b.dataset.b === "vader"; state.vaderAndrat = false; }
  run();
});

// ---------- väder (SMHI via serve.py) ----------
// Vid nederbörd väger gång tyngre i sökningen (REGN_GANG). Har det ändrat resultatet visas en banderoll med en knapp
// för att söka utan hänsyn till vädret. Ändrat = samma sökning utan vädret väljer andra vägar, med mer gång.
async function kollaVader() {
  state.vaderAndrat = false;
  const visade = state.trips.filter(t => !t._kombi);
  if (!state.regn || !visade.length) return renderBanner();
  const no = searchNo;
  // Exakt samma sökning och urval som listan (även fyllnadssökningarna), men utan vädret
  const torr = await routesBatch(state.f.dateTime, null, { tidigare: state.f.when === "dep", utanVader: true }).catch(() => null);
  if (no !== searchNo || !torr?.trips.length) return;        // en nyare sökning har startat, eller inget att jämföra med
  const sigs = new Set(visade.map(routeSig)), torraSigs = new Set(torr.trips.map(routeSig));
  const gang = ts => ts.length ? Math.min(...ts.map(Ranking.walkMin)) : Infinity;
  // Vägar som bara finns utan vädret och har mer gång, eller som bara finns med vädret och har mindre gång
  const baraTorr = torr.trips.filter(t => !sigs.has(routeSig(t))), baraRegn = visade.filter(t => !torraSigs.has(routeSig(t)));
  state.vaderAndrat = baraTorr.some(t => Ranking.walkMin(t) > gang(visade) + 1) || gang(baraRegn) < gang(torr.trips) - 1;
  renderBanner();
}
const REGN_GANG = 3.5;   // gångens vikt vid nederbörd (router-config: 2,5)
const REGN = new Set([8, 9, 10, 11, 12, 13, 14, 18, 19, 20, 21, 22, 23, 24]), SNO = new Set([15, 16, 17, 25, 26, 27]);
const vaderCache = new Map();
function hamtaVader(p) {
  const k = `${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;
  if (!vaderCache.has(k)) vaderCache.set(k, fetch(`api/vader?lat=${p.lat.toFixed(3)}&lon=${p.lon.toFixed(3)}`).then(r => r.ok ? r.json() : null).catch(() => null));
  return vaderCache.get(k);
}
function vaderVid(v, iso) {
  if (!v?.timmar?.length) return null;
  const t = ms(iso);
  const h = v.timmar.reduce((b, x) => Math.abs(ms(x.tid) - t) < Math.abs(ms(b.tid) - t) ? x : b);
  if (Math.abs(ms(h.tid) - t) > 2 * 3600_000) return null;
  const nederbord = REGN.has(h.symbol) || SNO.has(h.symbol) || (h.mm >= 0.3 && (h.risk ?? 100) >= 50);
  return { ...h, nederbord, sno: SNO.has(h.symbol) };
}
async function prepVader() {
  const iso = state.f.dateTime.earliestDeparture || state.f.dateTime.latestArrival;
  const v = await Promise.race([hamtaVader(state.from), new Promise(r => setTimeout(() => r(null), 1500))]);
  state.vader = vaderVid(v, iso);
  state.regn = !!state.vader?.nederbord && !state.ignoreraVader;   // användaren kan välja bort vädret (banderollen)
}
const VADER_SVG = svg("M7 18a4 4 0 0 1-.6-8A6 6 0 0 1 18 9a4.5 4.5 0 0 1-1 9z");
const PARAPLY_SVG = svg("M12 3a9 9 0 0 1 9 9H3a9 9 0 0 1 9-9zM12 12v7a2 2 0 0 1-4 0");
function vaderHtml() {
  const v = state.vader;
  if (!v) return "";
  const temp = v.temp != null ? `${Math.round(v.temp).toLocaleString("sv-SE")} °C` : "";
  return `<p class="jf-vader${v.nederbord ? " regn" : ""}">${v.nederbord ? PARAPLY_SVG : VADER_SVG}<span><strong>${esc(v.text || "Väder")}${temp ? `, ${temp}` : ""}</strong>${
    v.mm ? ` · ${v.mm.toLocaleString("sv-SE")} mm/tim` : ""} vid avresan${v.nederbord ? `. ${v.sno ? "Snö" : "Regn"} väntas: gång och cykel väger tyngre i sökningen.` : "."} <span class="muted">Källa: SMHI</span></span></p>`;
}

// ---------- pris och utsläpp (fakta.json) ----------
const PRIS = FAKTA.priser || {}, CO2 = FAKTA.co2 || {};
const co2g = legs => legs.reduce((s, l) => s + (l.distance || 0) / 1000 * (CO2[l.mode] ?? (l.transitLeg ? 15 : 0)), 0);
const co2Text = g => g === 0 ? "0 kg" : g < 50 ? "under 0,1 kg" : `ca ${(g / 1000).toLocaleString("sv-SE", { maximumFractionDigits: g < 10_000 ? 1 : 0 })} kg`;
// Pendeltåg till Knivsta och Uppsala ligger i UL:s område: där räcker inte SL-biljetten
const UL_ZON = /\b(uppsala|knivsta)\b/i;
const isUL = l => /^ul:/i.test(l.route?.gtfsId || "") || (["RAIL", "MONORAIL"].includes(l.mode) && UL_ZON.test(`${l.from.name}|${l.to.name}`));
function prisFor(t) {
  const tl = t.legs.filter(l => l.transitLeg);
  if (!tl.length) return null;
  const ul = tl.some(isUL), sl = tl.some(l => !/^ul:/i.test(l.route?.gtfsId || ""));
  const dag = ymd(new Date(ms(realTime(t.legs[0].start))));
  const arlanda = tl.some(l => ["RAIL", "MONORAIL"].includes(l.mode) && /arlanda/i.test(`${l.from.name} ${l.to.name}`));
  const bas = ul && sl ? PRIS.ul_sl : ul ? PRIS.ul : PRIS.sl;
  if (!bas) return null;
  let kr = bas.vuxen, delar = [`${bas.namn}${bas.vuxen ? ` – ${bas.vuxen} kr` : ""}`], not = [];
  if (arlanda) {
    const a = PRIS.arlanda_passage;
    if (a && (!a.fran || dag >= a.fran)) { kr = kr != null ? kr + a.vuxen : null; delar.push(`${a.namn} – ${a.vuxen} kr`); }
    else if (a) not.push(a.fore);
  }
  if (ul) not.push(sl ? "Resan går delvis med UL: SL-biljetten räcker inte hela vägen." : "Resan går med UL: SL-biljetten gäller inte.");
  const okontrollerat = [bas, arlanda && PRIS.arlanda_passage].some(x => x && x.kontrollerat === false);
  return { kr, kort: kr != null ? `${kr} kr` : ul ? "UL-biljett" : "", delar, not, okontrollerat };
}
function prisCo2Html(t) {
  const p = prisFor(t), g = co2g(t.legs);
  // t.ex. "SL-biljett 75 min – 43 kr (vuxen)"
  return `<p class="pris-rad">${p ? `<span>${esc(p.delar.join(" + "))}${p.kr != null && p.delar.length > 1 ? ` = ${p.kr} kr` : ""} (vuxen)</span>` : ""}
    <span><strong>Utsläpp:</strong> ${co2Text(g)} CO₂e (uppskattning)</span></p>${p?.not.length ? `<p class="pris-not">${p.not.map(esc).join(" ")}</p>` : ""}`;
}

// ---------- cykel ombord: SL:s regler ----------
function cykelRegler(t) {
  if (t._kombi !== "BOARD") return "";
  const c = FAKTA.cykel_ombord;
  return c ? `<details class="regler"><summary>${BIKE_SVG}SL:s regler för cykel ombord</summary><ul>${c.regler.map(r => `<li>${esc(r)}</li>`).join("")}</ul><p class="muted">Källa: ${esc(c.kalla)}</p></details>` : "";
}

// ---------- problem på den fästa resan och ny resa härifrån ----------
function problemOf(t, p) {
  if (p.done || follow?.delad) return null;
  const now = Date.now();
  const namn = l => `${lineInfo(l).name} ${lineInfo(l).n}`;
  const inst = t.legs.find(l => l.transitLeg && l.realtimeState === "CANCELED" && ms(realTime(l.end)) > now);
  if (inst) return { h: `${namn(inst)} ${hhmm(inst.start.scheduledTime)} är inställd`, d: "Hitta en ny resa härifrån." };
  const miss = bytesMarginaler(t).find(x => x.min < 0 && ms(realTime(x.l.start)) > now);
  if (miss) return { h: "Bytet hinns troligen inte", d: `${namn(t.legs[miss.prev])} kommer fram ${hhmm(realTime(t.legs[miss.prev].end))}, ${namn(miss.l)} går ${hhmm(realTime(miss.l.start))}.` };
  const nxt = t.legs.find(l => l.transitLeg && ms(realTime(l.start)) > now);
  const sen = nxt ? (ms(realTime(nxt.start)) - ms(nxt.start.scheduledTime)) / 60_000 : 0;
  if (sen >= 10) return { h: `${namn(nxt)} är ${Math.round(sen)} min sen`, d: "Det kan finnas en snabbare resa." };
  if (gps.on && gps.pos && !p.g && !p.pre && (gps.offDist || 0) > 300) return { h: "Du verkar ha lämnat resvägen", d: "Hitta en ny resa från där du är." };
  return null;
}
const isoAt = d => localIso(ymd(d), fmtTime.format(d));
async function nyResa() {
  const box = $("fl-replan"), t = follow.trip, p = progressOf(t), now = Date.now();
  let origin, when = new Date(now);
  if (gps.on && gps.pos) origin = { lat: gps.pos.lat, lon: gps.pos.lon, name: "Din position" };
  else {
    const l = t.legs[Math.min(p.i, t.legs.length - 1)], s = l.transitLeg && live.byLeg.get(legId(l));
    if (l.transitLeg && !p.pre && !p.waiting && (!s || s.phase === "ombord")) { origin = l.to; when = new Date(Math.max(now, ms(realTime(l.end)))); }
    else origin = l.from;
  }
  const dest = t.legs.at(-1).to;
  const fromV = { lat: origin.lat, lon: origin.lon, name: origin.name };
  box.hidden = false;
  box.innerHTML = `<p class="loading">Söker resor från ${esc(fromV.name)} …</p>`;
  box.scrollIntoView({ block: "nearest" });
  try {
    const vars = variables({ from: fromV, to: { lat: dest.lat, lon: dest.lon, name: follow.rec.to || dest.name },
      f: { ...readForm(), dateTime: { earliestDeparture: isoAt(when) } }, exclude: state.exclude, regn: state.regn });
    vars.first = 6;
    const d = (await gql(QUERY, vars)).planConnection;
    const nya = d.edges.map(e => e.node).filter(x => tripKey(x) !== tripKey(t)).slice(0, 3);
    if (!nya.length) { box.innerHTML = `<p>Vi hittade ingen annan resa just nu.</p><button type="button" class="link" data-x>Stäng</button>`; box.querySelector("[data-x]").onclick = () => { box.hidden = true; }; return; }
    box.innerHTML = `<h2 class="mine-h" tabindex="-1">Nya resor från ${esc(fromV.name)}</h2><ul class="nyaresor">${nya.map((x, k) => `<li>
      <span class="times">${hhmm(realTime(x.legs[0].start))}<span class="arrow" aria-hidden="true">→</span>${hhmm(realTime(x.legs.at(-1).end))}</span>
      <span class="legs">${x.legs.filter(l => l.transitLeg).map(badge).join(`<span class="sep" aria-hidden="true">›</span>`) || `<span class="walk">${WALK_SVG}</span>`}</span>
      <span class="dur">${durText(x.duration)}</span>
      <button type="button" class="secondary" data-k="${k}">Byt till den här<span class="sr"> (framme ${hhmm(realTime(x.legs.at(-1).end))})</span></button></li>`).join("")}</ul>
      <button type="button" class="link" data-x>Behåll min resa</button>`;
    box.querySelector("h2").focus();
    box.querySelector("[data-x]").onclick = () => { box.hidden = true; $("replan-btn").focus(); };
    for (const b of box.querySelectorAll("[data-k]")) b.onclick = () => bytResa(nya[+b.dataset.k], fromV.name);
  } catch (x) {
    box.innerHTML = `<p class="formerror">Sökningen misslyckades: ${esc(x.message)}</p>`;
  }
}
function bytResa(nt, fromName) {
  const rec = { ...follow.rec, key: tripKey(nt), trip: JSON.parse(JSON.stringify(nt)), from: fromName === "Din position" ? "Min position" : fromName };
  savePinned(loadPinned().map(x => x.id === rec.id ? rec : x));
  follow.rec = rec; follow.trip = rec.trip; follow.step = "";
  $("fl-replan").hidden = true;
  live.byLeg.clear(); pollVehicles(); renderFollow(); drawTrips(true);
  aterregistrera(rec);
  const sent = loadJson(AVISERAT_KEY, {}); delete sent[rec.id]; saveJson(AVISERAT_KEY, sent);   // ny resa: nya besked
  if (rec.dela) delaPut(rec, { resa: delbar(rec) });
  $("fl-sr").textContent = "Resan är bytt.";
  $("mine").querySelector("h1").focus();
}

// ---------- aviseringar: Web Push, i sidan eller e-post (via serve.py) ----------
const pushStod = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const iosUtanHemskarm = /iPhone|iPad|iPod/.test(navigator.userAgent) && !navigator.standalone;
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4)), c => c.charCodeAt(0));
let swReg = null;
async function pushPrenumeration(fraga) {
  if (!pushStod) throw new Error("Webbläsaren kan inte ta emot aviseringar.");
  const key = await fetch("api/push/nyckel").then(r => r.ok ? r.json() : null).catch(() => null);
  if (!key?.nyckel) throw new Error("Servern kan inte skicka aviseringar just nu.");
  if (Notification.permission !== "granted") {
    if (!fraga) return null;
    if (await Notification.requestPermission() !== "granted") throw new Error("Du behöver tillåta aviseringar för den här sidan i webbläsaren.");
  }
  swReg ||= await navigator.serviceWorker.register("sw.js");
  await navigator.serviceWorker.ready;
  let sub = await swReg.pushManager.getSubscription();
  if (sub && sub.options.applicationServerKey && b64u(sub.options.applicationServerKey) !== key.nyckel) { await sub.unsubscribe(); sub = null; }
  return sub || swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(key.nyckel) });
}
async function resaForServer(rec) {
  const t = rec.trip;
  const pats = [...new Set(t.legs.filter(l => l.transitLeg && l.trip?.pattern?.code && !live.stops.has(l.trip.pattern.code)).map(l => l.trip.pattern.code))];
  if (pats.length) {
    const d = await gql(`{ ${pats.map((p, i) => `p${i}: pattern(id: ${JSON.stringify(p)}) { code stops { gtfsId name lat lon } }`).join(" ")} }`).catch(() => null);
    for (const p of Object.values(d || {})) if (p) live.stops.set(p.code, p.stops);
  }
  return { id: rec.id, url: `${location.pathname}#resa=${rec.id}`, typer: avisTyper(rec), legs: t.legs.map(l => {
    const stops = (l.trip?.pattern?.code && live.stops.get(l.trip.pattern.code)) || [];
    const bi = stops.findIndex(x => x.gtfsId === l.from.stop?.gtfsId);
    const ai = stops.findIndex((x, i) => i > bi && x.gtfsId === l.to.stop?.gtfsId);
    return { id: l.id, transit: !!l.transitLeg, slag: l.transitLeg ? lineInfo(l).name : "", linje: l.transitLeg ? lineInfo(l).n : "",
      mot: l.headsign || l.to.name, from: l.from.name, to: l.to.name, start: ms(l.start.scheduledTime), end: ms(l.end.scheduledTime),
      sek: Math.round(l.duration || 0), pattern: l.trip?.pattern?.code || null, trip: l.trip?.gtfsId || null, bi: bi >= 0 ? bi : null, ai: ai >= 0 ? ai : null,
      mode: l.mode, hpl: l.transitLeg ? strackHpl(l) : [] };
  }) };
}
const postJson = (url, body, method = "POST") => fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  .then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.fel || `Servern svarade ${r.status}`); return d; });
async function bevakaResa(rec, fraga) {
  const sub = await pushPrenumeration(fraga);
  if (!sub) return false;
  await postJson("api/push/bevaka", { sub: sub.toJSON(), resa: await resaForServer(rec) });
  if (fraga) postJson("api/push/testa", { sub: sub.toJSON() }).catch(() => {});   // bekräftelse: syns aviseringen fungerar det
  return true;
}
async function slutaBevaka(rec) {
  const sub = pushStod && await (swReg || await navigator.serviceWorker.getRegistration("sw.js"))?.pushManager.getSubscription();
  if (sub) await postJson("api/push/sluta", { sub: sub.toJSON(), id: rec.id }).catch(() => {});
}
// Spara aviserings- och delningsval på den fästa resan
const sparaRec = rec => savePinned(loadPinned().map(x => x.id === rec.id ? { ...x, avis: rec.avis, push: rec.push, dela: rec.dela } : x));
let serverAvis = null;
const serverInfo = () => serverAvis ||= fetch("api/push/nyckel").then(r => r.ok ? r.json() : {}).catch(() => ({}));
const pushHar = () => pushStod && !iosUtanHemskarm;   // Web Push (även när sidan är stängd)

// E-post: servern skickar samma besked till adressen. Länken i mejlet är resans delningslänk (öppnas på vilken enhet som helst).
async function bevakaEpost(rec, adress, bekrafta) {
  if (!rec.dela || rec.dela.slut < Date.now()) {
    const r = await postJson("api/dela", { resa: delbar(rec), slut: tripEnd(rec.trip) });
    rec.dela = { id: r.id, nyckel: r.nyckel, slut: r.slut };
  }
  const resa = { ...await resaForServer(rec), url: delaUrl(rec.dela.id) };
  await postJson("api/push/bevaka", { sub: { epost: adress }, resa });
  if (bekrafta) await postJson("api/push/testa", { sub: { epost: adress } });
}
// ntfy: servern skickar till ämnet som är valt under Inställningar. Ämnet sparas på resan, så ett byte av ämne gäller nya val.
async function bevakaNtfy(rec, ntfy, bekrafta) {
  if (!rec.dela || rec.dela.slut < Date.now()) {
    const r = await postJson("api/dela", { resa: delbar(rec), slut: tripEnd(rec.trip) });
    rec.dela = { id: r.id, nyckel: r.nyckel, slut: r.slut };
  }
  await postJson("api/push/bevaka", { sub: { ntfy }, resa: { ...await resaForServer(rec), url: delaUrl(rec.dela.id) } });
  if (bekrafta) await postJson("api/push/testa", { sub: { ntfy } });
}
function aterregistrera(rec) {
  if (tripEnd(rec.trip) < Date.now()) return;
  if (rec.push && pushHar() && Notification.permission === "granted") bevakaResa(rec, false).catch(() => {});
  if (rec.avis?.epost) bevakaEpost(rec, rec.avis.epost, false).catch(() => {});
  if (rec.avis?.ntfy) bevakaNtfy(rec, rec.avis.ntfy, false).catch(() => {});
}
function slutaAvisera(rec) {
  if (!rec) return;
  if (rec.push) slutaBevaka(rec);
  if (rec.avis?.epost) postJson("api/push/sluta", { sub: { epost: rec.avis.epost }, id: rec.id }).catch(() => {});
  if (rec.avis?.ntfy) postJson("api/push/sluta", { sub: { ntfy: rec.avis.ntfy }, id: rec.id }).catch(() => {});
}

// Vilka besked resan ska ge (standard: alla)
const AVIS_TYPER = [
  ["ga", "Dags att gå och fordonet närmar sig"],
  ["andring", "Ändringar: inställt, försenat, byte som inte hinns"],
  ["storning", "Störningar på resans linjer och sträckor"],
  ["byte", "Kliv av och byt (vid varje byte)"],
];
const avisTyper = rec => rec.avis?.typer || ["ga", "andring", "storning", "byte"];

// Hållplatserna på sträckan (påstigning till avstigning), för att matcha störningar
function strackHpl(l) {
  const stops = (l.trip?.pattern?.code && live.stops.get(l.trip.pattern.code)) || [];
  const bi = stops.findIndex(x => x.gtfsId === l.from.stop?.gtfsId);
  const ai = stops.findIndex((x, i) => i > bi && x.gtfsId === l.to.stop?.gtfsId);
  if (bi >= 0 && ai > bi) return stops.slice(bi, ai + 1).map(x => x.name);
  return [l.from.name, ...(l.intermediatePlaces || []).map(p => p.name), l.to.name];
}

// ---------- ntfy och linjebevakningar (navet) ----------
// ntfy-ämnet sparas i webbläsaren. Linjebevakningarna ligger i navet; här sparas bara id och nyckel.
const NTFY_KEY = "resesok.ntfy", LINJEBEV_KEY = "resesok.linjebevakningar";
const ntfyVal = () => { const n = loadJson(NTFY_KEY, null); return n?.amne ? n : null; };
const nyttAmne = () => "resesok-" + [...crypto.getRandomValues(new Uint8Array(9))].map(b => b.toString(36).padStart(2, "0")).join("").slice(0, 14);
const NAVET_SLAG = { SUBWAY: "metro", RAIL: "train", MONORAIL: "train", TRAM: "tram", BUS: "bus", COACH: "bus", TROLLEYBUS: "bus", FERRY: "ferry" };
const DAGAR = ["mån", "tis", "ons", "tor", "fre", "lör", "sön"];
const navetJson = (vag, body, method = "POST", nyckel) => fetch(`${NAVET}${vag}`, {
  method, headers: { "Content-Type": "application/json", ...(nyckel ? { "x-nyckel": nyckel } : {}) }, body: body ? JSON.stringify(body) : undefined,
}).then(async r => { const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.fel || `navet svarade ${r.status}`); return d; });
const hhmmMin = m => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const minuter = d => { const p = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d).split(":"); return +p[0] * 60 + +p[1]; };

/** Linjebevakning för resans linjer och sträckor, med förslag på dagar och tider. */
function linjeForslag(rec) {
  const legs = rec.trip.legs.filter(l => l.transitLeg && NAVET_SLAG[l.mode] && /^[\w-]{1,12}$/.test(String(lineInfo(l).n)));
  const strackor = legs.map(l => ({ linje: `${NAVET_SLAG[l.mode]}:${lineInfo(l).n}`, namn: `${lineInfo(l).name} ${lineInfo(l).n}`, hallplatser: strackHpl(l) }));
  const start = new Date(ms(rec.trip.legs[0].start.scheduledTime)), slut = new Date(tripEnd(rec.trip));
  const vd = (start.getDay() + 6) % 7 + 1;
  const fran = Math.max(0, minuter(start) - 15), till = Math.min(23 * 60 + 59, Math.max(fran + 1, minuter(slut) + 10));
  return { namn: `${rec.from || legs[0]?.from.name || ""} – ${rec.to || legs.at(-1)?.to.name || ""}`.slice(0, 60), strackor,
    dagar: vd <= 5 ? [1, 2, 3, 4, 5] : [vd], fran: hhmmMin(fran), till: hhmmMin(till) };
}
function bevakFormHtml(b, id) {
  return `<fieldset class="bev-dagar"><legend>Dagar</legend><div class="checks">${DAGAR.map((d, i) =>
      `<label class="check"><input type="checkbox" name="dag" value="${i + 1}"${b.dagar.includes(i + 1) ? " checked" : ""}><span>${d}</span></label>`).join("")}</div></fieldset>
    <div class="grid3">
      <div class="field"><label for="${id}-fran">Från klockan</label><input type="time" id="${id}-fran" name="fran" value="${esc(b.fran)}" required></div>
      <div class="field"><label for="${id}-till">Till klockan</label><input type="time" id="${id}-till" name="till" value="${esc(b.till)}" required></div>
    </div>`;
}
const lasBevakForm = f => ({ dagar: [...f.querySelectorAll("input[name=dag]:checked")].map(x => +x.value), fran: f.fran.value, till: f.till.value });

async function renderAvis() {
  const box = $("fl-avis"), rec = follow.rec, av = rec.avis || {};
  const info = await serverInfo();
  const stod = pushHar() ? "Fungerar även när sidan är stängd." : "Visas här medan sidan är öppen.";
  box.innerHTML = `<h2 class="mine-h" tabindex="-1">Aviseringar för resan</h2>
    <fieldset class="avis-typer" id="avis-typer"><legend>Besked om</legend><div class="checks avis-lista">${AVIS_TYPER.map(([k, n]) =>
      `<label class="check"><input type="checkbox" name="typ" value="${k}"${avisTyper(rec).includes(k) ? " checked" : ""}><span>${n}</span></label>`).join("")}</div></fieldset>
    <h3 class="avis-h">Skicka till</h3>
    <label class="check"><input type="checkbox" id="avis-webb"${av.webb ? " checked" : ""}><span>I webbläsaren</span></label>
    <p class="fl-note avis-under">${stod}</p>
    ${ntfyVal() ? `<label class="check"><input type="checkbox" id="avis-ntfy"${av.ntfy ? " checked" : ""}><span>Till ntfy</span></label>
      <p class="fl-note avis-under">Ämnet ${esc((av.ntfy || ntfyVal()).amne)}. Fungerar i ntfy-appen även när sidan är stängd.</p>`
    : `<p class="fl-note">Vill du få beskeden i appen ntfy? <a href="#installningar">Välj ett ntfy-ämne under Inställningar</a>.</p>`}
    ${info.epost ? `<form class="avis-epost" id="avis-epost-form" novalidate>
      <div class="field"><label for="avis-epost">Till e-post</label><input type="email" id="avis-epost" autocomplete="email" inputmode="email" value="${esc(av.epost || "")}"></div>
      <div class="avis-knappar"><button type="submit" class="secondary">${av.epost ? "Byt adress" : "Skicka till e-post"}</button>
      ${av.epost ? `<button type="button" class="link" id="avis-epost-av">Sluta skicka e-post</button>` : ""}</div>
    </form>
    <p class="fl-note">Adressen används bara för den här resan och glöms när resan är slut.</p>`
    : `<p class="fl-note">Aviseringar via e-post är inte inställda på servern ännu.</p>`}
    <p class="fl-note" id="avis-status" role="status"></p>
    <h3 class="avis-h">Störningar på linjerna varje vecka</h3>
    ${linjeHtml(rec)}`;
  const status = t => { $("avis-status").textContent = t; };
  $("avis-typer").addEventListener("change", e => {
    const val = [...$("avis-typer").querySelectorAll("input:checked")].map(x => x.value);
    if (!val.length) { e.target.checked = true; status("Välj minst en sorts besked."); return; }
    rec.avis = { ...(rec.avis || {}), typer: val };
    sparaRec(rec); aterregistrera(rec);
    status("Sparat.");
  });
  $("avis-ntfy")?.addEventListener("change", async e => {
    const knapp = e.target; knapp.disabled = true;
    try {
      if (knapp.checked) {
        const n = ntfyVal();
        await bevakaNtfy(rec, n, true);
        rec.avis = { ...(rec.avis || {}), ntfy: n };
        status(`Klart. Ett provmeddelande är skickat till ${n.amne}.`);
      } else {
        slutaAvisera({ id: rec.id, avis: { ntfy: rec.avis.ntfy } });
        rec.avis = { ...(rec.avis || {}), ntfy: null };
        status("Inga fler besked till ntfy för den här resan.");
      }
    } catch (x) { knapp.checked = !knapp.checked; status(`Det gick inte: ${x.message}`); }
    finally { knapp.disabled = false; sparaRec(rec); renderFollow(); }
  });
  kopplaLinjeForm(rec, status);
  $("avis-webb").addEventListener("change", async e => {
    const on = e.target.checked;
    rec.avis = { ...(rec.avis || {}), webb: on };
    try {
      if (on) {
        if (pushHar()) rec.push = await bevakaResa(rec, true).catch(() => false);
        else if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission().catch(() => {});
        status(rec.push ? "Aviseringar på. Du får en bekräftelse nu." : "Aviseringar på. De visas här så länge sidan är öppen.");
      } else {
        if (rec.push) { await slutaBevaka(rec); rec.push = false; }
        status("Aviseringar i webbläsaren är avstängda.");
      }
    } finally { sparaRec(rec); renderFollow(); }
  });
  $("avis-epost-form")?.addEventListener("submit", async e => {
    e.preventDefault();
    const adress = $("avis-epost").value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(adress)) { status("Skriv en giltig e-postadress."); $("avis-epost").focus(); return; }
    const knapp = e.submitter; knapp?.setAttribute("aria-busy", "true");
    try {
      if (rec.avis?.epost && rec.avis.epost !== adress) slutaAvisera({ id: rec.id, avis: { epost: rec.avis.epost } });
      await bevakaEpost(rec, adress, true);
      rec.avis = { ...(rec.avis || {}), epost: adress };
      sparaRec(rec); renderFollow(); await renderAvis();
      status(`Klart. Ett bekräftelsemejl är skickat till ${adress}.`);
    } catch (x) { status(`Det gick inte: ${x.message}`); }
    finally { knapp?.removeAttribute("aria-busy"); }
  });
  $("avis-epost-av")?.addEventListener("click", async () => {
    slutaAvisera({ id: rec.id, avis: { epost: rec.avis.epost } });
    rec.avis = { ...(rec.avis || {}), epost: null };
    sparaRec(rec); renderFollow(); await renderAvis();
    status("Inga fler mejl skickas för den här resan."); $("avis-epost").focus();
  });
}

// Inställningar: ntfy-ämne och listan över linjebevakningar
function kopplaNtfy() {
  const ok = t => { $("ntfy-ok").textContent = t; };
  $("ntfy-slump").addEventListener("click", () => { $("ntfy-amne").value = nyttAmne(); ok("Nytt ämne skapat. Spara för att använda det."); $("ntfy-amne").focus(); });
  $("ntfy-form").addEventListener("submit", e => {
    e.preventDefault();
    const amne = $("ntfy-amne").value.trim(), server = ($("ntfy-server").value.trim() || "https://ntfy.sh").replace(/\/+$/, "");
    if (!amne) { localStorage.removeItem(NTFY_KEY); renderInst(); $("ntfy-ok").textContent = "Ämnet är borttaget."; $("ntfy-amne").focus(); return; }
    if (!/^[\w-]{6,64}$/.test(amne)) { ok("Ämnet ska vara 6–64 tecken: bokstäver a–z, siffror, - och _."); $("ntfy-amne").focus(); return; }
    if (!/^https:\/\/[\w.-]+(:\d+)?(\/[\w.-]+)*$/.test(server)) { ok("Servern måste vara en https-adress."); $("ntfy-server").focus(); return; }
    saveJson(NTFY_KEY, { server, amne });
    renderInst(); $("ntfy-ok").textContent = "Sparat. Gäller nya val; bevakningar som redan finns behåller sitt ämne."; $("ntfy-amne").focus();
  });
  $("ntfy-test")?.addEventListener("click", async e => {
    e.target.setAttribute("aria-busy", "true");
    try { await navetJson("/v1/bevakningar/testa", { ntfy: ntfyVal() }); ok("Skickat. Syns det i ntfy fungerar det."); }
    catch (x) { ok(`Det gick inte: ${x.message}`); }
    finally { e.target.removeAttribute("aria-busy"); }
  });
}
async function renderLinjebev() {
  const lista = loadJson(LINJEBEV_KEY, []), box = $("linjebev");
  if (!lista.length) return;
  // navet kan behöva starta (kallstart): det kan ta en stund
  const svar = await Promise.all(lista.map(x => navetJson(`/v1/bevakningar/${x.id}`, null, "GET", x.nyckel)
    .then(b => ({ ...x, b }), err => ({ ...x, fel: err.message }))));
  if (!box.isConnected) return;
  const borta = svar.filter(x => x.fel === "finns inte");
  if (borta.length) saveJson(LINJEBEV_KEY, lista.filter(x => !borta.some(y => y.id === x.id)));
  const kvar = svar.filter(x => x.fel !== "finns inte");
  if (!kvar.length) { box.innerHTML = `<p class="mine-intro">Inga ännu. Öppna en sparad resa, välj Aviseringar och Bevaka linjerna.</p>`; return; }
  box.innerHTML = `<ul class="linjebev">${kvar.map(x => x.b ? `<li>
      <p><strong>${esc(x.b.namn || x.b.strackor.map(s => s.namn).join(", "))}</strong></p>
      <p class="muted">${esc(x.b.strackor.map(s => `${s.namn} ${s.hallplatser[0] || ""}–${s.hallplatser.at(-1) || ""}`).join(", "))}</p>
      <p class="muted">${esc(x.b.dagar.map(d => DAGAR[d - 1]).join(", "))} ${esc(x.b.fran)}–${esc(x.b.till)} · till ${esc(x.b.ntfy.amne)}</p>
      <details><summary>Ändra dagar och tider</summary><form class="bev-form" data-id="${esc(x.id)}" novalidate>${bevakFormHtml(x.b, `bev-${esc(x.id)}`)}
        <div class="avis-knappar"><button type="submit" class="secondary">Spara</button></div></form></details>
      <button type="button" class="link bev-bort" data-id="${esc(x.id)}">Ta bort<span class="sr"> bevakningen ${esc(x.b.namn || "")}</span></button></li>`
    : `<li><p>Bevakningen kunde inte hämtas: ${esc(x.fel)}.</p><button type="button" class="link bev-bort" data-id="${esc(x.id)}">Ta bort</button></li>`).join("")}</ul>
    <p class="fl-note" id="linjebev-ok" role="status"></p>`;
  const nyckel = id => lista.find(x => x.id === id)?.nyckel;
  const ok = t => { $("linjebev-ok").textContent = t; };
  for (const f of box.querySelectorAll(".bev-form")) f.addEventListener("submit", async e => {
    e.preventDefault();
    const val = lasBevakForm(f), b = svar.find(x => x.id === f.dataset.id).b;
    if (!val.dagar.length) { ok("Välj minst en dag."); return; }
    try { await navetJson(`/v1/bevakningar/${f.dataset.id}`, { ...b, ...val }, "PUT", nyckel(f.dataset.id)); ok("Sparat."); await renderLinjebev(); }
    catch (x) { ok(`Det gick inte: ${x.message}`); }
  });
  for (const k of box.querySelectorAll(".bev-bort")) k.addEventListener("click", async () => {
    await navetJson(`/v1/bevakningar/${k.dataset.id}`, null, "DELETE", nyckel(k.dataset.id)).catch(() => {});
    saveJson(LINJEBEV_KEY, loadJson(LINJEBEV_KEY, []).filter(x => x.id !== k.dataset.id));
    await renderLinjebev(); $("mine").querySelector("h1").focus();
    if (!loadJson(LINJEBEV_KEY, []).length) box.innerHTML = `<p class="mine-intro">Bevakningen är borttagen.</p>`;
  });
}

// Återkommande bevakning av resans linjer (i navet, till ntfy)
function linjeHtml(rec) {
  const finns = loadJson(LINJEBEV_KEY, []).find(x => x.resa === rec.id);
  if (finns) return `<p class="fl-note">Linjerna bevakas. <a href="#installningar">Ändra eller ta bort under Inställningar</a>.</p>`;
  if (!ntfyVal()) return `<p class="fl-note">Trafikhindrande störningar på resans linjer och sträckor, de dagar och tider du reser. Kräver ett ntfy-ämne, <a href="#installningar">välj det under Inställningar</a>.</p>`;
  const b = linjeForslag(rec);
  if (!b.strackor.length) return `<p class="fl-note">Resan har inga linjer som går att bevaka.</p>`;
  return `<form class="bev-form" id="bev-ny" novalidate>
    <p class="fl-note">Trafikhindrande störningar på ${esc(b.strackor.map(x => x.namn).join(", "))}, bara på din sträcka och de dagar och tider du reser (cirka 05–24). Skickas till ntfy.</p>
    ${bevakFormHtml(b, "bev-ny")}
    <div><button type="submit" class="secondary">Bevaka linjerna</button></div>
  </form>`;
}
function kopplaLinjeForm(rec, status) {
  $("bev-ny")?.addEventListener("submit", async e => {
    e.preventDefault();
    const val = lasBevakForm(e.target), knapp = e.submitter;
    if (!val.dagar.length) { status("Välj minst en dag."); return; }
    knapp?.setAttribute("aria-busy", "true");
    try {
      const r = await navetJson("/v1/bevakningar", { ...linjeForslag(rec), ...val, ntfy: ntfyVal() });
      saveJson(LINJEBEV_KEY, [...loadJson(LINJEBEV_KEY, []), { id: r.id, nyckel: r.nyckel, resa: rec.id, namn: r.namn }]);
      await renderAvis();
      status(`Linjerna bevakas ${val.fran}–${val.till}. Störningar skickas till ntfy.`);
    } catch (x) { status(`Det gick inte: ${x.message}`); }
    finally { knapp?.removeAttribute("aria-busy"); }
  });
}

// Aviseringar i sidan (alla webbläsare, även iPhone utan hemskärm): samma händelser som servern skickar.
const AVISERAT_KEY = "resesok.aviserat";
const AVIS_TYP = { ga: "ga", nara: "ga", inst: "andring", sen: "andring", byte: "andring", av: "byte" };
function lokalaHandelser(t) {
  const now = Date.now(), legs = t.legs, out = [];
  const namn = l => `${lineInfo(l).name} ${lineInfo(l).n}`;
  const transit = legs.map((l, i) => [l, i]).filter(([l]) => l.transitLeg);
  if (transit.length) {
    const [f, fi] = transit[0];
    const gang = legs.slice(0, fi).reduce((s, l) => s + (l.duration || 0), 0) * 1000, ga = ms(realTime(f.start)) - gang;
    if (now >= ga - 180_000 && now < ga + 60_000) out.push(["ga", "Dags att gå", `${namn(f)} avgår ${hhmm(realTime(f.start))} från ${f.from.name}.`]);
  }
  for (const [l, i] of transit) {
    const st = ms(realTime(l.start)), en = ms(realTime(l.end)), s = live.byLeg.get(legId(l));
    if (l.realtimeState === "CANCELED" && en > now) out.push([`inst${i}`, `${namn(l)} är inställd`, "Öppna resan för att hitta en ny."]);
    const sen = (st - ms(l.start.scheduledTime)) / 60_000;
    if (sen >= 5 && st > now) out.push([`sen${i}-${Math.floor(sen / 5)}`, `${namn(l)} är ${Math.round(sen)} min sen`, `Avgår ${hhmm(realTime(l.start))} från ${l.from.name}.`]);
    if (s?.phase === "kommer" && s.stopsAway <= 2) out.push([`nara${i}`, `${namn(l)} är ${plural(s.stopsAway, "hållplats", "hållplatser")} bort`, `Mot ${l.headsign || l.to.name}, från ${l.from.name}.`]);
    if ((s?.phase === "ombord" && s.left <= 1) || (!s && now >= en - 100_000 && now < en)) out.push([`av${i}`, `Kliv av vid nästa: ${l.to.name}`, `${namn(l)} är framme ${hhmm(realTime(l.end))}.`]);
  }
  for (const b of bytesMarginaler(t)) if (b.min < 0 && ms(realTime(b.l.start)) > now) out.push([`byte${b.i}`, "Bytet hinns troligen inte", `${namn(b.l)} går ${hhmm(realTime(b.l.start))} från ${b.l.from.name}.`]);
  return out;
}
function lokalaAviseringar() {
  const sent = loadJson(AVISERAT_KEY, {});
  let andrat = false;
  for (const r of loadPinned()) {
    if (!r.avis?.webb || tripEnd(r.trip) + 10 * 60_000 < Date.now()) continue;
    const t = follow?.id === r.id && follow.trip ? follow.trip : r.trip;
    const s = new Set(sent[r.id] || []);
    const typer = avisTyper(r);
    for (const [k, h, d] of lokalaHandelser(t)) {
      if (s.has(k) || !typer.includes(AVIS_TYP[k.match(/^[a-z]+/)[0]] || "andring")) continue;
      s.add(k); andrat = true;
      // Med Web Push kommer beskedet från servern när sidan är dold; i sidan visas det alltid
      if (!document.hidden) visaToast(h, d, r.id);
      else if (!r.push && "Notification" in window && Notification.permission === "granted") new Notification(h, { body: d, tag: `${r.id}-${k}`, icon: "ikon-192.png" });
      navigator.vibrate?.([200, 100, 200]);
    }
    sent[r.id] = [...s];
  }
  if (andrat) saveJson(AVISERAT_KEY, Object.fromEntries(Object.entries(sent).filter(([id]) => loadPinned().some(x => x.id === id))));
}
function visaToast(h, d, id) {
  const el = $("avis-toast");
  el.hidden = false;
  el.insertAdjacentHTML("afterbegin", `<div class="toast-rad"><div><p class="fl-h">${esc(h)}</p><p>${esc(d)}</p>${
    follow?.id === id ? "" : `<a href="#resa=${esc(id)}">Öppna resan</a>`}</div><button type="button" class="link toast-stang">Stäng<span class="sr"> beskedet ${esc(h)}</span></button></div>`);
  while (el.children.length > 3) el.lastElementChild.remove();
}
$("avis-toast").addEventListener("click", e => {
  const b = e.target.closest(".toast-stang, a");
  if (!b) return;
  b.closest(".toast-rad").remove();
  if (!$("avis-toast").children.length) $("avis-toast").hidden = true;
});

// ---------- dela resan: länk till resförslaget (ingen position) ----------
// Resförslaget som det ser ut i Mina resor (med hissar och trappor); gångsvängarna tas bort bara om resan blir för stor
const delbar = rec => {
  const full = { from: rec.from, to: rec.to, trip: rec.trip };
  return JSON.stringify(full).length < 180_000 ? full : { ...full, trip: { ...rec.trip, legs: rec.trip.legs.map(l => ({ ...l, steps: (l.steps || []).filter(st => st.feature) })) } };
};
const delaUrl = id => `${location.origin}${location.pathname}#delad=${id}`;
const delaPut = (rec, body) => rec.dela && postJson(`api/dela/${rec.dela.id}`, { nyckel: rec.dela.nyckel, ...body }, "PUT").catch(e => {
  if (/finns inte/.test(e.message)) { rec.dela = null; savePinned(loadPinned().map(x => x.id === rec.id ? { ...x, dela: null } : x)); renderFollow(); }
});
async function delaResa() {
  const rec = follow.rec, b = $("dela-btn");
  b.setAttribute("aria-busy", "true");
  try {
    if (!rec.dela || rec.dela.slut < Date.now()) {
      const r = await postJson("api/dela", { resa: delbar(rec), slut: tripEnd(rec.trip) });
      rec.dela = { id: r.id, nyckel: r.nyckel, slut: r.slut };
      savePinned(loadPinned().map(x => x.id === rec.id ? { ...x, dela: rec.dela } : x));
    }
    renderFollow();
    const url = delaUrl(rec.dela.id);
    if (navigator.share) await navigator.share({ title: "Följ min resa", text: `Följ min resa till ${rec.to || "målet"}`, url }).catch(() => {});
    $("dela-url").focus(); $("dela-url").select();
  } catch (x) {
    $("fl-avis-fel").textContent = `Resan kunde inte delas: ${x.message}`; $("fl-avis-fel").hidden = false;
  } finally { b.removeAttribute("aria-busy"); }
}
async function slutaDela() {
  const rec = follow.rec;
  await delaPut(rec, { sluta: true });
  rec.dela = null;
  savePinned(loadPinned().map(x => x.id === rec.id ? { ...x, dela: null } : x));
  renderFollow(); $("dela-btn").focus();
}
// Mottagaren: läser den delade resan och den senaste positionen var 20:e sekund
let delTimer = null;
async function hamtaDelad(id) {
  const r = await fetch(`api/dela/${encodeURIComponent(id)}`).catch(() => null);
  if (!follow?.delad || follow.id !== `delad:${id}`) return;
  if (!r || !r.ok) {
    follow.fel = r?.status === 404 ? "Resan delas inte längre." : "Den delade resan kunde inte hämtas just nu.";
    if (!follow.trip) { $("mine").innerHTML = `<p class="back"><a href="./">← Sök resa</a></p><h1 tabindex="-1">Delad resa</h1><p class="mine-intro">${esc(follow.fel)}</p>`; return; }
  } else {
    const d = await r.json();
    const first = !follow.trip;
    follow.fel = "";
    follow.rec = { id: follow.id, from: d.resa.from, to: d.resa.to };
    follow.trip = d.resa.trip;
    if (first) { live.byLeg.clear(); pollVehicles(); drawTrips(true); }
  }
  drawGps(); renderFollow();
}

// ---------- spårkartan (sparkarta.fly.dev) i kartrutan ----------
// Visas automatiskt när resförslagen bara har spårtrafik som finns på spårkartan; knappen växlar mellan kartorna.
// Spårkartan får resans sträckor med postMessage och markerar linjerna, den åkta sträckan och resans fordon.
const SPAR_URL = (cfg.sparkarta || "https://sparkarta.fly.dev/").replace(/\/?$/, "/") + "#inbaddad";
const SPAR_ORIGIN = new URL(SPAR_URL).origin;
const SPAR_LINJER = new Set(["7", "10", "11", "12", "13", "14", "17", "18", "19", "21", "25", "26", "27", "28", "29", "30", "31", "40", "41", "43", "48"]);
const SPAR_MODES = new Set(["SUBWAY", "RAIL", "TRAM", "MONORAIL"]);
const sparLeg = l => l.transitLeg && SPAR_MODES.has(l.mode) && SPAR_LINJER.has(String(l.route?.shortName ?? "")) && !isUL(l);
const spar = { val: null, visas: false, klar: false, frame: null, senast: "" };
const SPAR_SVG = svg("M4 18 9 6l6 12 5-10M4 18h16M9 6h.01M15 18h.01");
const kartval = document.createElement("div");
kartval.className = "kartval";
kartval.hidden = true;
kartval.innerHTML = `<button type="button" class="kartknapp" aria-pressed="false">${SPAR_SVG}<span>Spårkarta</span></button>`;
$("bigmap").append(kartval);
L.DomEvent.disableClickPropagation(kartval); L.DomEvent.disableScrollPropagation(kartval);
kartval.querySelector("button").addEventListener("click", () => { spar.val = !spar.visas; updateSpar(true); });
addEventListener("message", e => {
  if (e.origin !== SPAR_ORIGIN || e.data?.typ !== "sparkarta.klar") return;
  spar.klar = true; spar.senast = ""; updateSpar();
});
function sparTrips() {
  if (mode === "folj") return follow?.trip ? [follow.trip] : [];
  if (mode !== "sok") return [];
  const vis = visibleTrips();
  return state.open ? vis.filter(t => tripKey(t) === state.open) : vis;
}
function updateSpar(fokus = false) {
  const alla = mode === "folj" ? sparTrips() : mode === "sok" ? visibleTrips() : [];
  const legs = alla.flatMap(t => t.legs.filter(l => l.transitLeg));
  const kan = legs.some(sparLeg), bara = legs.length > 0 && legs.every(sparLeg);
  const visa = kan && (spar.val ?? bara);
  kartval.hidden = !kan;
  const b = kartval.querySelector("button");
  b.setAttribute("aria-pressed", String(visa));
  b.querySelector("span").textContent = visa ? "Vanlig karta" : "Spårkarta";
  b.setAttribute("aria-label", visa ? "Visa vanlig karta" : "Visa spårkarta med resans linjer");
  if (visa && !spar.frame && $("bigmap").offsetParent) {
    spar.frame = document.createElement("iframe");
    spar.frame.className = "sparram";
    spar.frame.title = "Spårtrafikkarta med resans linjer och fordon i realtid";
    spar.frame.src = SPAR_URL;
    $("bigmap").append(spar.frame);
  }
  const blev = visa && !spar.visas;
  spar.visas = visa;
  $("bigmap").classList.toggle("spar-pa", visa);
  if (spar.frame) spar.frame.hidden = !visa;
  if (!visa || !spar.frame) { if (fokus) b.focus(); return; }
  const ben = [], sedda = new Set();
  for (const l of sparTrips().flatMap(t => t.legs.filter(sparLeg))) {
    const x = { linje: String(l.route.shortName), fran: l.from.name, till: l.to.name, trip: l.trip?.gtfsId || null };
    const k = `${x.linje}|${x.fran}|${x.till}`;
    if (!sedda.has(k)) { sedda.add(k); ben.push(x); }
  }
  const msg = JSON.stringify(ben);
  if (spar.klar && (msg !== spar.senast || blev)) {
    spar.senast = msg;
    // efter att ramen visats: vänta en bildruta så att spårkartan vet sin storlek innan den zoomar
    requestAnimationFrame(() => spar.frame.contentWindow.postMessage({ typ: "sparkarta.resa", ben }, SPAR_ORIGIN));
  }
  if (fokus) b.focus();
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
    if (p.get("when") !== "now") { $("tidtyp").value = p.get("when") === "arr" ? "arr" : "dep"; document.querySelector("input[name=when][value=tid]").click(); }
    if (p.get("date")) $("date").value = p.get("date");
    if (p.get("time")) $("time").value = p.get("time");
  }
  if (p.get("modes")) { const m = p.get("modes").split(","); for (const i of document.querySelectorAll("input[name=mode]")) i.checked = m.includes(i.value); }
  applyProfile(profil(), p);
  if (p.get("stegfritt")) $("wheelchair").checked = p.get("stegfritt") === "1";
  for (const i of document.querySelectorAll("input[name=kombi]")) i.checked = (p.get("kombi") || "").split(",").includes(i.value);
  if (p.get("byten")) $("maxtr").value = p.get("byten");
  if (p.get("bytestid")) $("slack").value = p.get("bytestid");
  if (["modes", "stegfritt", "byten", "bytestid", "via", "kombi"].some(k => p.get(k))) $("filters-toggle").click();
  if (W.fromParams(p)) { weightsCount(); $("weights-toggle").click(); }
  if (a && b) { state.from = a; state.to = b; state.via = v; run(); }
})();
route();
// Bevakade resor registreras om (servern håller dem bara i minnet)
for (const r of loadPinned()) if (r.id !== follow?.id) aterregistrera(r);
setInterval(lokalaAviseringar, 15_000);
})();
