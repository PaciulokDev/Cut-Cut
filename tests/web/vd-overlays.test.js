// Tekst i obiekty na T1: rysowanie w czasie, widoczność, tekst, przesuwanie, PNG do eksportu.
import { test, eq, near, ok } from "./runner.js";
import * as M from "../../src/video/model.js";
import { createOverlayEditor, renderOverlayPng } from "../../src/video/overlays.js";
import { loadApp, defaultHandlers, mediaInfo } from "./vd-mock-tauri.js";

/** Edytor na płótnie 960×540 (CSS) nad projektem 1920×1080 – skala 0,5. */
function setup() {
  const p = M.newProject();
  p.canvas = { w: 1920, h: 1080, fps: 30, auto: false };
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;width:960px;height:540px";
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "position:absolute;left:0;top:0;width:960px;height:540px";
  const textarea = document.createElement("textarea");
  textarea.hidden = true;
  textarea.style.position = "absolute";
  host.append(canvas, textarea);
  document.body.appendChild(host);
  const S = { p, sel: null, time: 2, commits: 0 };
  const ed = createOverlayEditor({
    canvas, textarea,
    getProject: () => S.p,
    getTime: () => S.time,
    view: { toScreen: [0.5, 0, 0, 0.5, 0, 0], scale: 0.5 },
    edit: (fn, live) => {
      fn(S.p);
      if (!live) S.commits++;
    },
    onSelect: (id) => (S.sel = id),
    getSelected: () => S.sel,
  });
  return { S, ed, canvas, textarea, done: () => host.remove() };
}

function ptr(el, type, x, y, shift = false) {
  el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, button: 0, buttons: type === "pointerup" ? 0 : 1, shiftKey: shift }));
}
function drag(el, x0, y0, x1, y1) {
  ptr(el, "pointerdown", x0, y0);
  for (let k = 1; k <= 4; k++) ptr(el, "pointermove", x0 + ((x1 - x0) * k) / 4, y0 + ((y1 - y0) * k) / 4);
  ptr(el, "pointerup", x1, y1);
}
const alphaAt = (canvas, x, y) => canvas.getContext("2d").getImageData(x, y, 1, 1).data[3];

test("strzałka narysowana w czasie 2 s", () => {
  const { S, ed, canvas, done } = setup();
  ed.setTool("arrow");
  drag(canvas, 100, 100, 300, 200);
  eq(S.p.t1.length, 1);
  const o = S.p.t1[0];
  eq([o.start, o.duration, o.mark.t], [2, 3, "arrow"]);
  eq([o.mark.a, o.mark.b], [[200, 200], [600, 400]]);
  eq(S.sel, o.id);
  eq(S.commits, 1, "jeden krok historii");
  done();
});

test("element niewidoczny poza czasem", () => {
  const { S, ed, canvas, done } = setup();
  ed.setTool("arrow");
  drag(canvas, 100, 100, 300, 200);
  ed.draw(2);
  ok(alphaAt(canvas, 200, 150) > 0, "strzałka nie narysowana w 2 s");
  S.time = 6;
  ed.draw(6);
  eq(alphaAt(canvas, 200, 150), 0);
  ed.setTool(null);
  S.sel = null;
  ptr(canvas, "pointerdown", 200, 150);
  ptr(canvas, "pointerup", 200, 150);
  eq(S.sel, null, "zaznaczony niewidoczny element");
  done();
});

test("tekst: klik, pisanie, Enter", () => {
  const { S, ed, canvas, textarea, done } = setup();
  ed.setTool("text");
  ptr(canvas, "pointerdown", 100, 100);
  ptr(canvas, "pointerup", 100, 100);
  ok(!textarea.hidden, "pole tekstu ukryte");
  textarea.value = "Hej";
  textarea.dispatchEvent(new Event("input"));
  textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  eq(S.p.t1.length, 1);
  eq(S.p.t1[0].mark.text, "Hej");
  eq(S.p.t1[0].mark.t, "text");
  ok(textarea.hidden, "pole tekstu nadal widoczne");
  eq(S.commits, 1, "jeden krok historii");
  done();
});

test("pusty tekst nie zostaje", () => {
  const { S, ed, canvas, textarea, done } = setup();
  ed.setTool("text");
  ptr(canvas, "pointerdown", 100, 100);
  textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  eq(S.p.t1.length, 0);
  done();
});

test("przesunięcie obiektu", () => {
  const { S, ed, canvas, done } = setup();
  ed.setTool("arrow");
  drag(canvas, 100, 100, 300, 200);
  ed.setTool(null);
  drag(canvas, 200, 150, 220, 150);
  eq([S.p.t1[0].mark.a, S.p.t1[0].mark.b], [[240, 200], [640, 400]]);
  eq(S.commits, 2);
  done();
});

test("prostokąt: skalowanie uchwytem", () => {
  const { S, ed, canvas, done } = setup();
  ed.setTool("rect");
  drag(canvas, 100, 100, 200, 150);
  const m = S.p.t1[0].mark;
  eq([m.sw, m.sh], [200, 100]);
  ed.setTool(null);
  // Uchwyt „se” w (200,150) ekranu → przeciągnięcie o (+50,+25) = +100,+50 na płótnie.
  drag(canvas, 200, 150, 250, 175);
  eq([S.p.t1[0].mark.sw, S.p.t1[0].mark.sh], [300, 150]);
  done();
});

test("PNG w rozdzielczości wyjściowej", async () => {
  const mark = { t: "arrow", c: "#ff3b30", w: 20, a: [400, 540], b: [1500, 540] };
  const b64 = await renderOverlayPng(mark, 1920, 1080, 960, 540);
  ok(!b64.startsWith("data:"), "prefiks data:");
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  eq([bmp.width, bmp.height], [960, 540]);
  const cv = new OffscreenCanvas(960, 540), g = cv.getContext("2d");
  g.drawImage(bmp, 0, 0);
  ok(g.getImageData(475, 270, 1, 1).data[3] > 200, "środek strzałki przezroczysty");
  eq(g.getImageData(475, 100, 1, 1).data[3], 0);
});

test("w aplikacji: narzędzie, panel Element i usuwanie", async () => {
  localStorage.removeItem("cutcut.video.project");
  const h = defaultHandlers();
  h.media_probe = ({ path }) => mediaInfo(path, { duration: 6, w: 1920, h: 1080 });
  const a = await loadApp(h);
  const [m] = await a.video.addPaths(["C:/a.mp4"]);
  a.video.activateMedia(m.id);
  await a.video.seekTo(1);
  a.doc.querySelector('#vd-tools [data-tool="ellipse"]').click();
  const cv = a.doc.querySelector(".vd-edit");
  const r = cv.getBoundingClientRect();
  const P = (type, x, y) => cv.dispatchEvent(new a.win.PointerEvent(type, { bubbles: true, clientX: r.left + x, clientY: r.top + y, pointerId: 1, button: 0, buttons: 1 }));
  P("pointerdown", 200, 100);
  P("pointermove", 260, 160);
  P("pointerup", 260, 160);
  const o = a.video.V.p.t1[0];
  ok(o, "brak obiektu");
  eq(o.start, 1);
  ok(a.doc.querySelector("#vi-overlay"), "brak panelu Element");
  ok(a.doc.querySelector(`.tl-item.overlay[data-id="${o.id}"]`), "brak elementu na T1");
  a.doc.querySelector('#vi-overlay .swatch[data-c="#0a84ff"]').click();
  eq(a.video.V.p.t1[0].mark.c, "#0a84ff");
  a.doc.dispatchEvent(new a.win.KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
  eq(a.video.V.p.t1.length, 0);
  eq(a.errors, []);
  a.frame.remove();
});

test("w aplikacji: klik narzędziem Tekst zostawia pole do pisania", async () => {
  localStorage.removeItem("cutcut.video.project");
  const h = defaultHandlers();
  h.media_probe = ({ path }) => mediaInfo(path, { duration: 6, w: 1920, h: 1080 });
  const a = await loadApp(h);
  const [m] = await a.video.addPaths(["C:/a.mp4"]);
  a.video.activateMedia(m.id);
  await a.video.seekTo(1);
  // Najpierw fokus na suwaku panelu – jak po wcześniejszej zmianie ustawień.
  const vol = a.doc.querySelector("#vd-vol input, #vd-vol");
  vol?.focus?.();
  a.doc.querySelector('#vd-tools [data-tool="text"]').click();
  const cv = a.doc.querySelector(".vd-edit");
  const r = cv.getBoundingClientRect();
  const ev = (type) => new a.win.PointerEvent(type, { bubbles: true, cancelable: true, clientX: r.left + 200, clientY: r.top + 100, pointerId: 1, button: 0, buttons: type === "pointerup" ? 0 : 1 });
  const down = ev("pointerdown");
  cv.dispatchEvent(down);
  // Domyślna akcja wciśnięcia myszy w przeglądarce: fokus na kliknięty element (tu – zdjęcie
  // fokusu z pola tekstowego). Anulowany pointerdown jej nie wykonuje.
  if (!down.defaultPrevented) a.doc.activeElement?.blur();
  cv.dispatchEvent(ev("pointerup"));
  await new Promise((res) => setTimeout(res, 30));
  const ta = a.doc.querySelector("#vd-text-edit");
  ok(!ta.hidden, "pole tekstu zniknęło po kliknięciu");
  eq(a.doc.activeElement, ta, "pole tekstu bez fokusu");
  eq(a.video.V.p.t1.length, 1, "tekst usunięty od razu po utworzeniu");
  ta.value = "Wakacje";
  ta.dispatchEvent(new a.win.Event("input"));
  ta.dispatchEvent(new a.win.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  eq(a.video.V.p.t1[0].mark.text, "Wakacje");
  eq(a.errors, []);
  a.frame.remove();
});
