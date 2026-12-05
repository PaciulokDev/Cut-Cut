// Oś czasu: układ, przycinanie, kolejność, przyciąganie, upuszczanie, skróty.
import { test, eq, near, ok } from "./runner.js";
import { loadApp, defaultHandlers, mediaInfo, sleep } from "./vd-mock-tauri.js";

const KEY = "cutcut.video.project";
const LENS = { "a.mp4": 4, "b.mp4": 2, "m.mp3": 4 };

async function app(files = ["C:/a.mp4", "C:/b.mp4"], { clips = true } = {}) {
  localStorage.removeItem(KEY);
  const h = defaultHandlers();
  h.media_probe = ({ path }) => {
    const name = path.split("/").pop();
    return mediaInfo(path, { duration: LENS[name] ?? 4, video: !name.endsWith(".mp3") });
  };
  const a = await loadApp(h);
  const added = await a.video.addPaths(files);
  if (clips) for (const m of added) if (m.kind === "video") a.video.activateMedia(m.id);
  a.video.timeline.setZoom(50);
  a.video.timeline.render();
  await frame(a);
  return a;
}

const frame = (a) => new Promise((r) => a.win.requestAnimationFrame(() => r()));
const rect = (el) => el.getBoundingClientRect();
const item = (a, id) => a.doc.querySelector(`.tl-item[data-id="${id}"]`);

function ptr(a, el, type, x, y, shift = false) {
  el.dispatchEvent(new a.win.PointerEvent(type, {
    bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, pointerType: "mouse",
    button: 0, buttons: type === "pointerup" ? 0 : 1, shiftKey: shift,
  }));
}

// Ruch i puszczenie trafiają do dokumentu – jak przy przechwyceniu wskaźnika (element
// pod kursorem jest w trakcie przeciągania zastępowany nowym).
async function drag(a, el, x0, y0, dx, dy = 0, shift = false) {
  ptr(a, el, "pointerdown", x0, y0, shift);
  for (let k = 1; k <= 4; k++) ptr(a, a.doc, "pointermove", x0 + (dx * k) / 4, y0 + (dy * k) / 4, shift);
  ptr(a, a.doc, "pointerup", x0 + dx, y0 + dy, shift);
  await frame(a);
}

/** Przeciąga kafelek galerii wskaźnikiem (jak mysz) i puszcza w (x, y). */
async function dragTile(a, tile, x, y) {
  const t = rect(tile), x0 = t.left + 10, y0 = t.top + 10;
  ptr(a, tile, "pointerdown", x0, y0);
  for (let k = 1; k <= 4; k++) ptr(a, a.doc, "pointermove", x0 + ((x - x0) * k) / 4, y0 + ((y - y0) * k) / 4);
  ptr(a, a.doc, "pointerup", x, y);
  await frame(a);
}

const key = (a, k, o = {}) => a.doc.dispatchEvent(new a.win.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));

test("klipy w kolejności i szerokości", async () => {
  const a = await app();
  const { V } = a.video;
  const els = [...a.doc.querySelectorAll(".tl-row.v1 .tl-item")];
  eq(els.map((e) => e.dataset.id), V.p.v1.map((c) => c.id));
  eq(els.map((e) => Math.round(rect(e).width)), [200, 100]);
  near(rect(els[1]).left - rect(els[0]).left, 200, 1);
  ok(a.doc.querySelector(".tl-trans"), "brak rombu przejścia");
  eq(a.errors, []);
  a.frame.remove();
});

test("przeciągnięcie prawej krawędzi skraca", async () => {
  const a = await app();
  const c = a.video.V.p.v1[0];
  const r = rect(item(a, c.id));
  await drag(a, item(a, c.id), r.right - 2, r.top + r.height / 2, -50);
  near(a.video.V.p.v1[0].out, 3, 1e-6);
  eq(a.video.V.history.length > 0, true);
  a.frame.remove();
});

test("S tnie klip pod głowicą", async () => {
  const a = await app(["C:/a.mp4"]);
  await a.video.seekTo(1);
  key(a, "s");
  eq(a.video.V.p.v1.length, 2);
  near(a.video.V.p.v1[0].out, 1, 1e-6);
  a.frame.remove();
});

test("Ctrl+Z cofa cięcie", async () => {
  const a = await app(["C:/a.mp4"]);
  await a.video.seekTo(1);
  key(a, "s");
  eq(a.video.V.p.v1.length, 2);
  key(a, "z", { ctrlKey: true });
  eq(a.video.V.p.v1.length, 1);
  key(a, "y", { ctrlKey: true });
  eq(a.video.V.p.v1.length, 2);
  a.frame.remove();
});

test("przeciągnięcie klipu zmienia kolejność", async () => {
  const a = await app();
  const [c0, c1] = a.video.V.p.v1;
  const r = rect(item(a, c0.id));
  // Środek pierwszego klipu (x=100) za środek drugiego (x=250).
  await drag(a, item(a, c0.id), r.left + 100, r.top + r.height / 2, 180);
  eq(a.video.V.p.v1.map((c) => c.id), [c1.id, c0.id]);
  a.frame.remove();
});

test("przyciąganie do głowicy", async () => {
  const a = await app(["C:/a.mp4", "C:/m.mp3"]);
  const m = a.video.V.p.media.find((x) => x.kind === "audio");
  a.video.dropMedia(m.id, "a2", 0);
  await a.video.seekTo(2);
  a.video.timeline.render();
  await frame(a);
  const it = a.video.V.p.a2[0];
  const r = rect(item(a, it.id));
  await drag(a, item(a, it.id), r.left + 20, r.top + r.height / 2, 104);
  near(a.video.V.p.a2[0].start, 2, 1e-9);
  // Shift wyłącza przyciąganie.
  const r2 = rect(item(a, it.id));
  await drag(a, item(a, it.id), r2.left + 20, r2.top + r2.height / 2, 4, 0, true);
  near(a.video.V.p.a2[0].start, 2.08, 1e-6);
  a.frame.remove();
});

test("upuszczenie audio z galerii na A2", async () => {
  const a = await app(["C:/a.mp4", "C:/m.mp3"]);
  const m = a.video.V.p.media.find((x) => x.kind === "audio");
  a.video.dropMedia(m.id, "a2", 1.5);
  eq(a.video.V.p.a2.length, 1);
  eq(a.video.V.p.a2[0].start, 1.5);
  // Przez DOM: kafelek galerii przeciągnięty wskaźnikiem na wiersz A2 w x = 75 px → 1.5 s.
  // (W Tauri na Windows zdarzenia HTML5 drag & drop nie docierają do strony.)
  const tile = a.doc.querySelector(`.vg-item[data-id="${m.id}"]`);
  ok(!tile.draggable, "kafelek z natywnym przeciąganiem HTML5");
  const rr = rect(a.doc.querySelector(".tl-row.a2"));
  await dragTile(a, tile, rr.left + 75, rr.top + 10);
  eq(a.video.V.p.a2.length, 2);
  near(a.video.V.p.a2[1].start, 1.5, 0.03);
  ok(!a.doc.querySelector(".vg-ghost"), "miniatura przeciągania została");
  a.frame.remove();
});

test("upuszczenie filmu między klipy V1", async () => {
  const a = await app();
  const m = a.video.V.p.media[1];
  const rr = rect(a.doc.querySelector(".tl-row.v1"));
  await dragTile(a, a.doc.querySelector(`.vg-item[data-id="${m.id}"]`), rr.left + 20, rr.top + 10);
  eq(a.video.V.p.v1.length, 3);
  eq(a.video.V.p.v1[0].media, m.id, "wstawiony na początek");
  a.frame.remove();
});

test("przeciągnięcie kafelka poza oś i Esc nic nie dodają", async () => {
  const a = await app();
  const m = a.video.V.p.media[1];
  const tile = a.doc.querySelector(`.vg-item[data-id="${m.id}"]`);
  const pr = rect(a.doc.querySelector("#vd-preview"));
  await dragTile(a, tile, pr.left + 50, pr.top + 50);
  eq(a.video.V.p.v1.length, 2);
  const rr = rect(a.doc.querySelector(".tl-row.v1"));
  const t = rect(tile);
  ptr(a, tile, "pointerdown", t.left + 10, t.top + 10);
  ptr(a, a.doc, "pointermove", rr.left + 20, rr.top + 10);
  ok(!a.doc.querySelector(".tl-insert").hidden, "brak znacznika miejsca wstawienia");
  key(a, "Escape");
  ptr(a, a.doc, "pointerup", rr.left + 20, rr.top + 10);
  eq(a.video.V.p.v1.length, 2, "Esc nie przerwał przeciągania");
  ok(a.doc.querySelector(".tl-insert").hidden, "znacznik został");
  a.frame.remove();
});

test("klik w linijkę przewija", async () => {
  const a = await app();
  const ruler = a.doc.querySelector(".tl-ruler");
  const r = rect(ruler);
  ptr(a, ruler, "pointerdown", r.left + 150, r.top + 5);
  ptr(a, ruler, "pointerup", r.left + 150, r.top + 5);
  await sleep(50);
  near(a.video.player.time, 3, 0.02);
  a.frame.remove();
});

test("podgląd w aplikacji rysuje klatkę klipu", async () => {
  localStorage.removeItem(KEY);
  const h = defaultHandlers();
  h.media_probe = ({ path }) => mediaInfo(path, { duration: 2, w: 320, h: 180 });
  const a = await loadApp(h);
  const [m] = await a.video.addPaths(["vd-fixtures/red.mp4"]);
  a.video.activateMedia(m.id);
  await a.video.seekTo(0.5);
  const c = a.video.compositor;
  const px = c.readPixel(Math.floor(c.w / 2), Math.floor(c.h / 2));
  ok(px[0] > 200 && px[1] < 40 && px[2] < 40, `piksel ${px} (płótno ${c.w}×${c.h})`);
  eq(a.errors, []);
  a.frame.remove();
});
