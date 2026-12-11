// Platsuppslag (typeahead) mot bangzulu/typeahead-API:t: GET {base}/api/places?q=…
// Gränssnittet följer testbänken i typeahead-repot: combobox med listbox, piltangenter,
// trafikslagsikoner för hållplatser och typetikett för adresser/platser.
"use strict";

const MODE_ICON = { metro: "T", train: "J", tram: "L", ferry: "Båt", bus: "B", other: "?" };
const MODE_LONG = { metro: "tunnelbana", train: "pendeltåg", tram: "spårväg/lokalbana", ferry: "båt", bus: "buss", other: "övrigt" };
const MODE_ORDER = ["metro", "train", "tram", "ferry", "bus", "other"];

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fold = c => c.normalize("NFD")[0].toLowerCase();

// Fetstil på de delar av namnet som matchar sökorden (början av ord, å/ä/ö = a/o).
function highlight(name, query) {
  const n = [...name].map(fold).join("");
  const words = [...new Set(query.trim().split(/\s+/).filter(Boolean).map(w => [...w].map(fold).join("")))];
  const marks = new Array(name.length).fill(false);
  for (const w of words) {
    let i = -1;
    while ((i = n.indexOf(w, i + 1)) !== -1) {
      if (i === 0 || /[\s\-(/.]/.test(n[i - 1])) { for (let k = i; k < i + w.length; k++) marks[k] = true; break; }
    }
  }
  let out = "", open = false;
  [...name].forEach((ch, i) => {
    if (marks[i] && !open) { out += "<mark>"; open = true; }
    if (!marks[i] && open) { out += "</mark>"; open = false; }
    out += esc(ch);
  });
  return out + (open ? "</mark>" : "");
}

const modeIcons = (modes = [], nearby = []) =>
  [...modes].sort((a, b) => MODE_ORDER.indexOf(a) - MODE_ORDER.indexOf(b))
    .map(m => `<span class="mi" title="${MODE_LONG[m]}">${MODE_ICON[m] === "Båt" ? "≈" : MODE_ICON[m]}</span>`).join("")
  + nearby.filter(m => !modes.includes(m))
    .map(m => `<span class="mi link" title="${MODE_LONG[m]} i närheten">${MODE_ICON[m] === "Båt" ? "≈" : MODE_ICON[m]}</span>`).join("");

const typeTag = r => r.type === "poi" ? (r.category || "Plats") : r.type === "address" ? "Adress" : "Hållplats";
const labelOf = r => r.hint ? `${r.name} (${r.hint})` : r.name;

// Delad cache och senaste platser för alla fält på sidan
const CACHE = new Map();
const RECENT_KEY = "otp.senaste";
const recent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; } };
function remember(r) {
  try {
    const list = [r, ...recent().filter(x => !(x.name === r.name && x.hint === r.hint))].slice(0, 6);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch { /* privat läge e.d. */ }
}
// Väck platsuppslaget (Fly stänger det när det inte används; kallstart tar flera sekunder)
let warm = null;
const wake = api => warm ??= fetch(`${api}/api/health`, { cache: "no-store" }).catch(() => { warm = null; });

class PlaceInput {
  /** @param {HTMLElement} field  .field-elementet (med <label for=id>) som komponenten läggs i */
  constructor(field, { id, api, placeholder = "", onChange = () => {} }) {
    this.api = api; this.onChange = onChange;
    this.items = []; this.active = -1; this.value = null; this.ctrl = null; this.timer = null; this.seq = 0;
    const wrap = document.createElement("div");
    wrap.className = "ta";
    wrap.innerHTML = `<input type="text" id="${id}" role="combobox" aria-autocomplete="list" aria-expanded="false"
        aria-controls="${id}-lb" spellcheck="false" autocapitalize="off" placeholder="${esc(placeholder)}">
      <button type="button" class="clear" aria-label="Rensa" hidden><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg></button>
      <ul role="listbox" id="${id}-lb" hidden></ul>
      <span class="sr" aria-live="polite"></span>`;
    field.append(wrap);
    wake(api);
    this.input = wrap.querySelector("input");
    this.lb = wrap.querySelector("ul");
    this.clearBtn = wrap.querySelector(".clear");
    this.live = wrap.querySelector(".sr");

    this.input.addEventListener("input", () => {
      this.value = null; this.onChange(null); this.updateClear();
      clearTimeout(this.timer); this.timer = setTimeout(() => this.search(), 60);
    });
    this.input.addEventListener("keydown", e => this.key(e));
    this.input.addEventListener("blur", () => setTimeout(() => this.close(), 120));
    this.input.addEventListener("focus", () => {
      wake(this.api);
      if (this.value) { this.input.select(); return; }       // ifyllt: markera så att man kan skriva direkt
      if (this.input.value.trim()) this.search(); else this.showRecent();
    });
    this.input.addEventListener("click", () => { if (!this.input.value.trim() && this.lb.hidden) this.showRecent(); });
    this.lb.addEventListener("mousedown", e => {
      const li = e.target.closest("li[data-i]");
      if (li) { e.preventDefault(); this.choose(this.items[+li.dataset.i]); }
    });
    this.lb.addEventListener("mousemove", e => {
      const li = e.target.closest("li[data-i]");
      if (li && +li.dataset.i !== this.active) this.setActive(+li.dataset.i);
    });
    this.clearBtn.addEventListener("click", () => { this.set(null); this.input.focus(); });
  }

  async fetch(q, limit = 8) {
    const key = `${limit}|${q.trim().toLowerCase()}`;
    if (CACHE.has(key)) return CACHE.get(key);
    const r = await fetch(`${this.api}/api/places?${new URLSearchParams({ q, limit })}`, { signal: this.ctrl?.signal });
    if (!r.ok) throw new Error(`platsuppslag ${r.status}`);
    const res = (await r.json()).results || [];
    if (CACHE.size > 300) CACHE.clear();
    CACHE.set(key, res);
    return res;
  }

  showRecent() {
    const items = recent();
    if (!items.length) return;
    this.items = items; this.active = -1; this.recentMode = true;
    this.render("", null, "Senaste");
  }

  async search() {
    const q = this.input.value;
    if (!q.trim()) { this.items = []; this.close(); return; }
    this.ctrl?.abort(); this.ctrl = new AbortController();
    const seq = ++this.seq;
    this.recentMode = false;
    // Visa att något händer om svaret dröjer (t.ex. kallstart på Fly)
    clearTimeout(this.waitTimer); clearTimeout(this.coldTimer);
    this.waitTimer = setTimeout(() => { if (seq === this.seq) { this.items = []; this.render(q, "Söker …"); } }, 250);
    this.coldTimer = setTimeout(() => { if (seq === this.seq) { this.items = []; this.render(q, "Startar platsuppslaget, det tar några sekunder …"); } }, 1500);
    try {
      const items = await this.fetch(q);
      clearTimeout(this.waitTimer); clearTimeout(this.coldTimer);
      if (seq !== this.seq || q !== this.input.value) return;
      this.items = items; this.active = items.length ? 0 : -1;
      this.render(q);
      this.live.textContent = items.length ? `${items.length} förslag` : "Inga träffar";
    } catch (e) {
      if (e.name !== "AbortError") { clearTimeout(this.waitTimer); clearTimeout(this.coldTimer); this.items = []; this.render(q, "Platsuppslaget svarar inte"); }
    }
  }

  render(q, msg, heading) {
    this.lb.innerHTML = (heading && this.items.length ? `<li class="none head" aria-hidden="true">${esc(heading)}</li>` : "") + (this.items.length
      ? this.items.map((r, i) => `<li role="option" id="${this.input.id}-o${i}" data-i="${i}" aria-selected="${i === this.active}">
          <span class="nm">${highlight(r.name, q)}${r.hint ? ` <span class="hint">(${esc(r.hint)})</span>` : ""}</span>
          <span class="modes" aria-hidden="true">${r.type === "stop" ? modeIcons(r.modes, r.nearbyModes) : `<span class="tag">${esc(typeTag(r))}</span>`}</span>
          <span class="sr">, ${r.type === "stop" ? (r.modes || []).map(m => MODE_LONG[m]).join(", ") : esc(typeTag(r))}</span></li>`).join("")
      : `<li class="none" aria-disabled="true">${esc(msg || "Inga träffar")}</li>`);
    this.lb.hidden = false;
    this.input.setAttribute("aria-expanded", "true");
    this.syncActive();
  }

  setActive(i) {
    this.active = i;
    for (const li of this.lb.querySelectorAll("li[data-i]")) li.setAttribute("aria-selected", String(+li.dataset.i === i));
    this.syncActive();
    this.lb.querySelector(`li[data-i="${i}"]`)?.scrollIntoView({ block: "nearest" });
  }
  syncActive() {
    if (this.active >= 0) this.input.setAttribute("aria-activedescendant", `${this.input.id}-o${this.active}`);
    else this.input.removeAttribute("aria-activedescendant");
  }

  key(e) {
    const open = !this.lb.hidden && this.items.length;
    if (e.key === "ArrowDown" && open) { e.preventDefault(); this.setActive((this.active + 1) % this.items.length); }
    else if (e.key === "ArrowUp" && open) { e.preventDefault(); this.setActive((this.active - 1 + this.items.length) % this.items.length); }
    else if (e.key === "Enter" && open && this.active >= 0) { e.preventDefault(); this.choose(this.items[this.active]); }
    else if (e.key === "Escape") { this.close(); }
  }

  close() {
    this.lb.hidden = true; this.lb.innerHTML = "";
    this.input.setAttribute("aria-expanded", "false"); this.input.removeAttribute("aria-activedescendant");
  }

  choose(r) {
    remember({ name: r.name, hint: r.hint, type: r.type, modes: r.modes || [], nearbyModes: r.nearbyModes || [], category: r.category, lat: r.lat, lon: r.lon });
    this.set({ name: r.name, label: labelOf(r), lat: r.lat, lon: r.lon, type: r.type, modes: r.modes || [] });
    this.close();
  }

  /** Sätt eller rensa värdet. v = {name, label, lat, lon} */
  set(v) {
    this.value = v;
    this.input.value = v ? v.label : "";
    this.updateClear();
    this.onChange(v);
  }
  updateClear() { this.clearBtn.hidden = !this.input.value; }

  /** Om användaren skrivit men inte valt: ta första förslaget. */
  async resolve() {
    if (this.value) return this.value;
    const q = this.input.value.trim();
    if (!q) return null;
    this.ctrl?.abort(); this.ctrl = new AbortController();
    const [r] = await this.fetch(q, 1);
    if (r) this.choose(r);
    return this.value;
  }
}

window.PlaceInput = PlaceInput;
