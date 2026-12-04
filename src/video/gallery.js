// Dolny pasek z plikami projektu (filmy i nagrania).
//
// Kafelek dostaje „widok” medium: { id, path, kind, duration, missing, thumb?, progress? }
// – thumb to adres obrazka, progress (0..1) to postęp kopii roboczej (null = brak paska).

import { fileName, fmtDur } from "./io.js";

const NOTE = '<svg class="ico vg-note"><use href="#i-audio"/></svg>';

export function createGallery(root, { onActivate, onDragStart, onRemove, onAdd }) {
  const items = root.querySelector(".vg-items");
  const tiles = new Map();
  let selected = null;

  function fill(tile, m) {
    tile.className = "vg-item" + (m.kind === "audio" ? " audio" : "") + (m.missing ? " missing" : "") +
      (m.id === selected ? " active" : "");
    tile.title = m.missing ? `Brak pliku: ${m.path}` : m.path;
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
    tile.draggable = true;
    tile.dataset.id = m.id;
    tile.innerHTML =
      '<div class="vg-thumb"></div><span class="vg-time"></span><span class="vg-name"></span>' +
      '<div class="vg-progress" hidden><i></i></div><span class="vg-miss">Brak pliku</span>' +
      '<button class="strip-close" title="Usuń z projektu (Delete)"><svg class="ico"><use href="#i-close"/></svg></button>';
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
    tile.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("application/x-cutcut-media", m.id);
      e.dataTransfer.effectAllowed = "copy";
      onDragStart?.(m.id, e);
    });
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

  return { add, update, remove, select, ids: () => [...tiles.keys()] };
}
