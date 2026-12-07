// Dolny pasek z plikami projektu (filmy i nagrania).
//
// Kafelek dostaje „widok” medium: { id, path, kind, duration, missing, thumb?, progress? }
// – thumb to adres obrazka, progress (0..1) to postęp kopii roboczej (null = brak paska).
//
// Przeciąganie kafelka na oś czasu idzie przez zdarzenia wskaźnika, nie HTML5 drag & drop:
// w Tauri na Windows obsługa upuszczania plików z Eksploratora zastępuje mechanizm WebView2
// i zdarzenia dragover/drop nie docierają do strony.
// onDragMedia(phase, id, x, y): phase = "move" | "drop" | "cancel".

import { tr } from "../i18n.js";
import { fileName, fmtDur } from "./io.js";

const NOTE = '<svg class="ico vg-note"><use href="#i-audio"/></svg>';

export function createGallery(root, { onActivate, onDragMedia, onRemove, onAdd }) {
  const items = root.querySelector(".vg-items");
  const tiles = new Map();
  let selected = null;

  function fill(tile, m) {
    tile.className = "vg-item" + (m.kind === "audio" ? " audio" : "") + (m.missing ? " missing" : "") +
      (m.id === selected ? " active" : "");
    tile.title = m.missing ? tr`Brak pliku: ${m.path}` : m.path;
    const thumb = tile.querySelector(".vg-thumb");
    if (m.kind === "audio") {
      if (!thumb.querySelector(".vg-note")) thumb.innerHTML = NOTE;
    } else if (m.thumb && thumb.querySelector("img")?.getAttribute("src") !== m.thumb) {
      const img = document.createElement("img");
      img.alt = "";
      img.draggable = false;
      img.src = m.thumb;
      thumb.replaceChildren(img);
    }
    tile.querySelector(".vg-time").textContent = fmtDur(m.duration);
    tile.querySelector(".vg-name").textContent = fileName(m.path);
    const bar = tile.querySelector(".vg-progress");
    bar.hidden = m.progress == null;
    if (m.progress != null) bar.firstElementChild.style.width = `${Math.round(m.progress * 100)}%`;
  }

  function add(m) {
    if (tiles.has(m.id)) return update(m);
    const tile = document.createElement("div");
    tile.tabIndex = 0;
    tile.draggable = false;
    tile.dataset.id = m.id;
    tile.innerHTML =
      '<div class="vg-thumb"></div><span class="vg-time"></span><span class="vg-name"></span>' +
      `<div class="vg-progress" hidden><i></i></div><span class="vg-miss">${tr("Brak pliku")}</span>` +
      `<button class="strip-close" title="${tr("Usuń z projektu (Delete)")}"><svg class="ico"><use href="#i-close"/></svg></button>`;
    tile.querySelector(".strip-close").addEventListener("click", (e) => {
      e.stopPropagation();
      onRemove?.(m.id);
    });
    tile.addEventListener("click", () => select(m.id));
    tile.addEventListener("dblclick", () => onActivate?.(m.id));
    tile.addEventListener("keydown", (e) => {
      if (e.key === "Enter") onActivate?.(m.id);
      else if (e.key === "Delete") onRemove?.(m.id);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
    tile.addEventListener("pointerdown", (e) => startDrag(e, tile, m.id));
    tiles.set(m.id, tile);
    items.appendChild(tile);
    fill(tile, m);
    root.classList.toggle("has-items", tiles.size > 0);
  }

  function update(m) {
    const tile = tiles.get(m.id);
    if (tile) fill(tile, m);
  }

  function remove(id) {
    tiles.get(id)?.remove();
    tiles.delete(id);
    if (selected === id) selected = null;
    root.classList.toggle("has-items", tiles.size > 0);
  }

  function select(id) {
    selected = id;
    for (const [tid, tile] of tiles) tile.classList.toggle("active", tid === id);
    tiles.get(id)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  root.querySelector(".strip-add")?.addEventListener("click", () => onAdd?.());
  // Kółko myszy przewija pasek w poziomie.
  items.addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      items.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });

  /* Przeciąganie na oś czasu: start po 5 px ruchu, miniatura podąża za kursorem. */
  const DRAG_START = 5;
  function startDrag(e, tile, id) {
    if (e.button !== 0 || e.target.closest(".strip-close") || tile.classList.contains("missing")) return;
    const x0 = e.clientX, y0 = e.clientY;
    let ghost = null;
    // Puszczenie poza oknem też kończy przeciąganie.
    try {
      tile.setPointerCapture(e.pointerId);
    } catch {}
    const move = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_START) return;
        ghost = document.createElement("div");
        ghost.className = "vg-ghost";
        ghost.append(tile.querySelector(".vg-thumb").cloneNode(true));
        document.body.append(ghost);
        document.body.classList.add("vg-dragging");
      }
      ghost.style.transform = `translate(${ev.clientX + 12}px, ${ev.clientY + 12}px)`;
      onDragMedia?.("move", id, ev.clientX, ev.clientY);
    };
    const finish = (phase, ev) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", esc, true);
      if (!ghost) return;
      ghost.remove();
      ghost = null;
      document.body.classList.remove("vg-dragging");
      onDragMedia?.(phase, id, ev?.clientX ?? 0, ev?.clientY ?? 0);
    };
    const up = (ev) => finish("drop", ev);
    const cancel = () => finish("cancel");
    const esc = (ev) => {
      if (ev.key !== "Escape" || !ghost) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish("cancel");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", esc, true);
  }

  return { add, update, remove, select, ids: () => [...tiles.keys()] };
}
