// Panel „Właściwości”: Projekt (nic nie zaznaczone), Klip + Kolor, Przejście, Element dźwięku.
//
// Panel jest budowany od nowa tylko przy zmianie zaznaczenia; inne zmiany projektu
// synchronizują wartości kontrolek (przeciągany suwak nie znika w trakcie ruchu).
// Suwaki: `input` → edit(fn, true) – podgląd bez historii, `change` → edit(fn) – jeden krok.

import { tr, decimal } from "../i18n.js";
import * as M from "./model.js";
import { FILTERS } from "../photo/filters.js";
import { colorFn, isIdentity } from "./color.js";
import { fileName } from "./io.js";

export const FORMATS = [
  { id: "16:9", w: 16, h: 9 },
  { id: "9:16", w: 9, h: 16 },
  { id: "1:1", w: 1, h: 1 },
  { id: "4:5", w: 4, h: 5 },
];
const SHORT_SIDES = [720, 1080, 1440, 2160];
const COLOR_SLIDERS = [
  { key: "bright", label: tr("Jasność"), min: -100, max: 100, def: 0 },
  { key: "contrast", label: tr("Kontrast"), min: -100, max: 100, def: 0 },
  { key: "gamma", label: "Gamma", min: 20, max: 300, def: 100, fmt: (v) => (v / 100).toFixed(2) },
  { key: "sat", label: tr("Nasycenie"), min: -100, max: 100, def: 0 },
  { key: "temp", label: tr("Temperatura"), min: -100, max: 100, def: 0 },
  { key: "tint", label: tr("Odcień"), min: -100, max: 100, def: 0 },
];
const SPEED_BUTTONS = [0.5, 1, 1.5, 2];
const even = (v) => Math.max(2, Math.round(v / 2) * 2);

/** Kanwa w nowym formacie z zachowaniem krótszego boku (1920×1080 → 9:16 = 1080×1920). */
export function canvasForFormat(c, fmt) {
  const short = Math.min(c.w, c.h);
  return fmt.w >= fmt.h ? { w: even((short * fmt.w) / fmt.h), h: short } : { w: short, h: even((short * fmt.h) / fmt.w) };
}
const formatOf = (c) => FORMATS.find((f) => Math.abs(c.w / c.h - f.w / f.h) < 0.01) ?? null;

/** Tempo ↔ suwak 0..100 (skala logarytmiczna, 50 = 1×). */
const speedToUi = (s) => (Math.log(s / M.SPEED_MIN) / Math.log(M.SPEED_MAX / M.SPEED_MIN)) * 100;
const uiToSpeed = (v) => Math.round(M.SPEED_MIN * Math.pow(M.SPEED_MAX / M.SPEED_MIN, v / 100) * 100) / 100;

const fmtSec = (v) => `${v.toFixed(1)} s`;
const fmtPct = (v) => `${Math.round(v)}%`;

export function createInspector(root, { getProject, getSelection, edit, onAction, getFrame, head }) {
  let key = null, tab = "clip";
  let syncs = [];

  /* ------------------------------ Kontrolki ------------------------------ */

  function paintFill(input, origin) {
    const min = +input.min, max = +input.max, v = +input.value;
    const p = ((v - min) / (max - min)) * 100, o = ((origin - min) / (max - min)) * 100;
    input.style.setProperty("--a", `${Math.min(p, o)}%`);
    input.style.setProperty("--b", `${Math.max(p, o)}%`);
  }

  /** Suwak: get() → wartość, set(p, v) zmienia projekt; toUi/fromUi – skala suwaka. */
  function slider({ label, min, max, step = 1, def, get, set, fmt = String, toUi = (v) => v, fromUi = (v) => v, id }) {
    const row = document.createElement("div");
    row.className = "srow";
    row.title = tr("Dwuklik – przywróć domyślne");
    row.innerHTML = `<div class="srow-top"><span>${label}</span><span class="srow-val"></span></div>
      <input type="range" min="${min}" max="${max}" step="${step}">`;
    const input = row.querySelector("input"), val = row.querySelector(".srow-val");
    if (id) input.id = id;
    const show = () => {
      val.textContent = fmt(fromUi(+input.value));
      paintFill(input, toUi(def));
    };
    input.addEventListener("input", () => {
      edit((p) => set(p, fromUi(+input.value)), true);
      show();
    });
    input.addEventListener("change", () => edit((p) => set(p, fromUi(+input.value))));
    row.addEventListener("dblclick", () => edit((p) => set(p, def)));
    syncs.push(() => {
      const v = get();
      if (v == null) return;
      input.value = toUi(v);
      show();
    });
    return row;
  }

  function chips(items, { get, set, cls = "" }) {
    const box = document.createElement("div");
    box.className = `chips ${cls}`;
    for (const it of items) {
      const c = document.createElement("button");
      c.className = "chip";
      c.textContent = it.label;
      c.dataset.value = String(it.value);
      c.addEventListener("click", () => edit((p) => set(p, it.value)));
      box.appendChild(c);
    }
    syncs.push(() => {
      const v = get();
      for (const c of box.children) c.classList.toggle("active", c.dataset.value === String(v));
    });
    return box;
  }

  function button(label, icon, onClick, cls = "pbtn", enabled = null) {
    const b = document.createElement("button");
    b.className = cls;
    b.innerHTML = (icon ? `<svg class="ico"><use href="#${icon}"/></svg>` : "") + `<span>${label}</span>`;
    b.addEventListener("click", onClick);
    if (enabled) syncs.push(() => (b.disabled = !enabled()));
    return b;
  }

  function section(title, ...children) {
    const s = document.createElement("div");
    s.className = "psec";
    if (title) {
      const h = document.createElement("div");
      h.className = "psec-title";
      h.textContent = title;
      s.appendChild(h);
    }
    s.append(...children.filter(Boolean));
    return s;
  }

  function hint(fn) {
    const p = document.createElement("p");
    p.className = "psec-hint";
    syncs.push(() => (p.textContent = fn()));
    return p;
  }

  const label = (text) => {
    const d = document.createElement("div");
    d.className = "vi-sub";
    d.textContent = text;
    return d;
  };

  /* ------------------------------ Panele ------------------------------ */

  function projectPanel() {
    const P = () => getProject();
    const cv = () => P().canvas;
    const setCanvas = (p, c) => (p.canvas = { ...p.canvas, ...c, auto: false });
    // „Jak materiał” – rozmiar i FPS pierwszego klipu (M.fitCanvas); pozostałe wyłączają ten tryb.
    const fmt = chips([{ label: tr("Jak materiał"), value: "auto" }, ...FORMATS.map((f) => ({ label: f.id, value: f.id }))], {
      get: () => (cv().auto ? "auto" : formatOf(cv())?.id ?? ""),
      set: (p, id) => {
        if (id !== "auto") return setCanvas(p, canvasForFormat(p.canvas, FORMATS.find((f) => f.id === id)));
        p.canvas.auto = true;
        M.fitCanvas(p);
      },
      cls: "seg vi-formats",
    });
    const res = chips(SHORT_SIDES.map((s) => ({ label: `${s}p`, value: s })), {
      get: () => Math.min(cv().w, cv().h),
      set: (p, s) => {
        const c = p.canvas, k = s / Math.min(c.w, c.h);
        setCanvas(p, { w: even(c.w * k), h: even(c.h * k) });
      },
      cls: "small",
    });
    const fps = chips(M.STD_FPS.map((f) => ({ label: decimal(f), value: f })), {
      get: () => cv().fps,
      set: (p, f) => setCanvas(p, { fps: f }),
      cls: "small",
    });
    const edge = (which, labels) => {
      const len = slider({
        label: tr("Długość"), min: 0.2, max: 3, step: 0.1, def: 0.5, fmt: fmtSec,
        get: () => P()[which].duration,
        set: (p, v) => (p[which] = { ...p[which], duration: v }),
      });
      syncs.push(() => (len.hidden = P()[which].type === "none"));
      return [
        chips([["none", tr("Brak")], ["black", labels[0]], ["white", labels[1]]].map(([value, l]) => ({ label: l, value })), {
          get: () => P()[which].type,
          set: (p, type) => (p[which] = { ...p[which], type }),
          cls: "seg",
        }),
        len,
      ];
    };
    const box = document.createElement("div");
    box.id = "vi-project";
    box.append(
      section(tr("Format"), fmt, hint(() => tr`Rozdzielczość: ${cv().w} × ${cv().h}` + (cv().auto ? (P().v1.length ? tr(" – jak pierwszy klip") : tr(" – dopasuje się do pierwszego klipu")) : ""))),
      section(tr("Rozdzielczość"), res),
      section(tr("Klatki na sekundę"), fps),
      section(tr("Początek filmu"), ...edge("intro", [tr("Z czerni"), tr("Z bieli")])),
      section(tr("Koniec filmu"), ...edge("outro", [tr("Do czerni"), tr("Do bieli")])),
      section(null, hint(() => (P().v1.length ? tr("Zaznacz klip na osi czasu, aby zmienić jego tempo, głośność i kolory.") : tr("Dodaj klipy z galerii na oś czasu.")))),
    );
    return { title: tr("Projekt"), el: box };
  }

  /** Wspólne suwaki tempa, głośności i wyciszeń dla klipu i elementu dźwięku. */
  function soundControls(id) {
    const item = () => M.findItem(getProject(), id)?.item;
    const speed = slider({
      label: tr("Tempo"), min: 0, max: 100, step: 0.5, def: 1, id: "vi-speed",
      get: () => item()?.speed, set: (p, v) => M.setSpeed(p, id, v),
      toUi: speedToUi, fromUi: uiToSpeed, fmt: (v) => `${decimal(v.toFixed(2))}×`,
    });
    const quick = chips(SPEED_BUTTONS.map((s) => ({ label: `${decimal(s)}×`, value: s })), {
      get: () => item()?.speed, set: (p, v) => M.setSpeed(p, id, v), cls: "small vi-speeds",
    });
    const vol = slider({
      label: tr("Głośność"), min: 0, max: 200, def: 100, id: "vi-volume", fmt: fmtPct,
      get: () => (item() ? item().volume * 100 : null), set: (p, v) => M.setVolume(p, id, v / 100),
    });
    const fade = (k, l) => slider({
      label: l, min: 0, max: 5, step: 0.1, def: 0, fmt: fmtSec,
      get: () => item()?.[k], set: (p, v) => { const f = M.findItem(p, id); if (f) f.item[k] = v; },
    });
    return [speed, quick, vol, fade("fadeIn", tr("Narastanie dźwięku")), fade("fadeOut", tr("Wyciszanie dźwięku"))];
  }

  function clipPanel(id) {
    const clip = () => M.findItem(getProject(), id)?.item;
    const media = () => M.mediaOf(getProject(), clip()?.media);
    const tabs = document.createElement("div");
    tabs.className = "ph-tabs";
    tabs.innerHTML = `<button class="ph-tab" data-tab="clip">${tr("Klip")}</button><button class="ph-tab" data-tab="color">${tr("Kolor")}</button>`;
    const paneClip = document.createElement("div");
    paneClip.id = "vi-clip";
    const paneColor = document.createElement("div");
    paneColor.id = "vi-color";
    const showTab = () => {
      for (const b of tabs.children) b.classList.toggle("active", b.dataset.tab === tab);
      paneClip.hidden = tab !== "clip";
      paneColor.hidden = tab !== "color";
      if (tab === "color") scheduleThumbs(id);
    };
    tabs.addEventListener("click", (e) => {
      const b = e.target.closest(".ph-tab");
      if (!b) return;
      tab = b.dataset.tab;
      showTab();
    });

    const fit = chips(M.FITS.map((f) => ({ label: f.label, value: f.id })), {
      get: () => clip()?.fit, set: (pp, v) => { const f = M.findItem(pp, id); if (f) f.item.fit = v; }, cls: "seg",
    });
    const hasAudio = () => !!media()?.hasAudio;
    paneClip.append(
      section(null, hint(() => {
        const c = clip(), m = media();
        return c && m ? tr`${fileName(m.path)} · ${c.in.toFixed(2)}–${c.out.toFixed(2)} s źródła` : "";
      })),
      section(tr("Tempo i dźwięk"), ...soundControls(id)),
      section(tr("Dopasowanie do kadru"), fit),
      section(tr("Dźwięk klipu"),
        button(tr("Odłącz dźwięk"), "i-unlink", () => onAction("detach", id), "pbtn wide", () => hasAudio() && !clip()?.audioDetached),
        button(tr("Eksportuj dźwięk"), "i-audio-out", () => onAction("exportAudio", id), "pbtn wide", hasAudio),
        button(tr("Wyślij do Dźwięku"), "i-audio", () => onAction("sendAudio", id), "pbtn wide", hasAudio),
        hint(() => (clip()?.audioDetached ? tr("Dźwięk jest odłączony – edytujesz go na ścieżce A1.") : !hasAudio() ? tr("Ten klip nie ma dźwięku.") : "")),
      ),
    );

    // Kolor
    const col = (k) => () => clip()?.color[k];
    const setCol = (k) => (pp, v) => { const f = M.findItem(pp, id); if (f) f.item.color = { ...f.item.color, [k]: v }; };
    const rows = COLOR_SLIDERS.map((a) => slider({ ...a, get: col(a.key), set: setCol(a.key) }));
    const grid = document.createElement("div");
    grid.className = "fgrid";
    for (const f of FILTERS) {
      const tile = document.createElement("button");
      tile.className = "ftile";
      tile.dataset.filter = f.id;
      tile.innerHTML = `<canvas width="132" height="100"></canvas><span>${f.label}</span>`;
      tile.addEventListener("click", () => edit((pp) => setCol("filter")(pp, f.id)));
      grid.appendChild(tile);
    }
    syncs.push(() => {
      for (const t of grid.children) t.classList.toggle("active", t.dataset.filter === clip()?.color.filter);
    });
    const strength = slider({ label: tr("Siła filtra"), min: 0, max: 100, def: 100, fmt: fmtPct, get: col("filterStrength"), set: setCol("filterStrength") });
    const compare = button(tr("Przytrzymaj, aby zobaczyć oryginał"), "i-compare", () => {}, "pbtn wide");
    compare.title = tr("Przytrzymaj (lub klawisz \\)");
    compare.addEventListener("pointerdown", () => onAction("compare", true));
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) compare.addEventListener(ev, () => onAction("compare", false));
    paneColor.append(
      section(tr("Światło i kolor"), ...rows),
      section(tr("Filtr"), grid, strength),
      section(null,
        compare,
        button(tr("Skopiuj kolory na wszystkie klipy"), "i-check", () => onAction("copyColorAll", id), "pbtn wide", () => getProject().v1.length > 1),
        button(tr("Resetuj kolory"), "i-reset", () => edit((pp) => { const f = M.findItem(pp, id); if (f) f.item.color = { ...M.DEFAULT_COLOR }; }), "pbtn ghost wide", () => !isIdentity(clip()?.color ?? M.DEFAULT_COLOR)),
      ),
    );
    thumbGrid = grid;
    const box = document.createElement("div");
    box.append(tabs, paneClip, paneColor);
    showTab();
    return { title: tr("Klip"), el: box };
  }

  function transitionPanel(clipId) {
    const P = () => getProject();
    const idx = () => P().v1.findIndex((c) => c.id === clipId);
    const clip = () => P().v1[idx()];
    const limit = () => {
      const p = P(), i = idx();
      if (i <= 0) return M.TRANS_MAX;
      return Math.min(M.TRANS_MAX, M.clipLen(p.v1[i - 1]) / 2, M.clipLen(p.v1[i]) / 2);
    };
    const list = document.createElement("div");
    list.className = "vi-trans";
    for (const t of M.TRANSITIONS) {
      const b = document.createElement("button");
      b.className = "pitem";
      b.dataset.value = t.id;
      b.innerHTML = `<span>${t.label}</span>`;
      b.addEventListener("click", () => edit((p) => M.setTransition(p, clipId, t.id)));
      list.appendChild(b);
    }
    syncs.push(() => {
      for (const b of list.children) b.classList.toggle("active", b.dataset.value === clip()?.transition.type);
    });
    const dur = slider({
      label: tr("Długość"), min: M.TRANS_MIN, max: M.TRANS_MAX, step: 0.1, def: M.TRANS_DEFAULT, fmt: fmtSec,
      get: () => clip()?.transition.duration, set: (p, v) => M.setTransition(p, clipId, clip()?.transition.type ?? "fade", v),
    });
    const box = document.createElement("div");
    box.id = "vi-transition";
    box.append(
      section(tr("Przejście"), list),
      section(null, dur, hint(() => {
        const c = clip();
        if (!c || c.transition.type === "none") return tr("Wybierz rodzaj przejścia między klipami.");
        const l = limit();
        return c.transition.duration > l + 1e-9 ? tr`Klipy są krótkie – przejście trwa ${l.toFixed(2)} s (połowa krótszego klipu).` : "";
      })),
    );
    return { title: tr("Przejście"), el: box };
  }

  function audioPanel(id) {
    const item = () => M.findItem(getProject(), id)?.item;
    const box = document.createElement("div");
    box.id = "vi-audio";
    box.append(
      section(null, hint(() => {
        const it = item(), m = it && M.mediaOf(getProject(), it.media);
        return m ? `${fileName(m.path)}${it.fromClip ? tr(" · dźwięk odłączony od klipu") : ""}` : "";
      })),
      section(tr("Dźwięk"), ...soundControls(id)),
      section(null,
        button(tr("Eksportuj dźwięk"), "i-audio-out", () => onAction("exportAudio", id), "pbtn wide"),
        button(tr("Wyślij do Dźwięku"), "i-audio", () => onAction("sendAudio", id), "pbtn wide"),
        button(tr("Usuń element"), "i-trash", () => onAction("remove", id), "pbtn ghost wide"),
      ),
    );
    return { title: tr("Element dźwięku"), el: box };
  }

  /** Panele dodawane przez inne moduły (np. obiekty T1): track → (id, api) → { title, el }. */
  const extra = {};

  /* ------------------------------ Miniatury filtrów ------------------------------ */

  let thumbGrid = null, thumbTimer = 0;
  function scheduleThumbs(id) {
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(() => renderThumbs(id), 120);
  }
  function renderThumbs(id) {
    const clip = M.findItem(getProject(), id)?.item;
    const src = clip && getFrame?.(id);
    if (!thumbGrid?.isConnected || !src) return;
    const W = 132, H = 100;
    const base = new OffscreenCanvas(W, H), g = base.getContext("2d", { willReadFrequently: true });
    const sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
    if (!sw || !sh) return;
    const k = Math.max(W / sw, H / sh);
    g.drawImage(src, (W - sw * k) / 2, (H - sh * k) / 2, sw * k, sh * k);
    const px = g.getImageData(0, 0, W, H);
    for (const tile of thumbGrid.children) {
      const f = colorFn({ ...clip.color, filter: tile.dataset.filter, filterStrength: 100 });
      const out = new ImageData(W, H), d = px.data, o = out.data;
      for (let i = 0; i < d.length; i += 4) {
        const v = f(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255);
        o[i] = v[0] * 255;
        o[i + 1] = v[1] * 255;
        o[i + 2] = v[2] * 255;
        o[i + 3] = 255;
      }
      tile.querySelector("canvas").getContext("2d").putImageData(out, 0, 0);
    }
  }

  /* ------------------------------ Wybór panelu ------------------------------ */

  function panelFor(sel) {
    const p = getProject();
    if (!sel) return ["project", () => projectPanel()];
    if (sel.startsWith("transition:")) return [sel, () => transitionPanel(sel.slice(11))];
    const f = M.findItem(p, sel);
    if (!f) return ["project", () => projectPanel()];
    if (f.track === "v1") return [`clip:${sel}`, () => clipPanel(sel)];
    if (f.track === "t1" && extra.t1) return [`t1:${sel}`, () => extra.t1(sel)];
    if (f.track === "a1" || f.track === "a2") return [`audio:${sel}`, () => audioPanel(sel)];
    return ["project", () => projectPanel()];
  }

  function render() {
    const [k, build] = panelFor(getSelection());
    if (k !== key) {
      key = k;
      syncs = [];
      thumbGrid = null;
      const { title, el } = build();
      root.replaceChildren(el);
      if (head) head.textContent = title;
    }
    for (const s of syncs) s();
  }

  return {
    render,
    refreshThumbs: () => {
      const sel = getSelection();
      if (tab === "color" && sel && key === `clip:${sel}`) scheduleThumbs(sel);
    },
    extra,
    /** Pomocnicze kontrolki dla paneli z innych modułów. */
    ui: { slider, chips, button, section, hint, label, syncs: () => syncs },
  };
}
