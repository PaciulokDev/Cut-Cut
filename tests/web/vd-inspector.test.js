// Panel właściwości: Projekt, Klip, Kolor, Przejście, Element dźwięku.
import { test, eq, near, ok } from "./runner.js";
import { loadApp, defaultHandlers, mediaInfo } from "./vd-mock-tauri.js";

const KEY = "cutcut.video.project";

async function app(files = ["C:/a.mp4", "C:/b.mp4"]) {
  localStorage.removeItem(KEY);
  const h = defaultHandlers();
  h.media_probe = ({ path }) => mediaInfo(path, { duration: 4, w: 1920, h: 1080, video: !path.endsWith(".mp3") });
  const a = await loadApp(h);
  const added = await a.video.addPaths(files);
  for (const m of added) if (m.kind === "video") a.video.activateMedia(m.id);
  return a;
}

const q = (a, s) => a.doc.querySelector(s);
const chip = (a, scope, text) => [...a.doc.querySelectorAll(`${scope} .chip, ${scope} .pbtn, ${scope} .pitem`)].find((b) => b.textContent.trim() === text);
const fire = (a, el, type) => el.dispatchEvent(new a.win.Event(type, { bubbles: true }));

test("panel Projekt bez zaznaczenia", async () => {
  const a = await app();
  a.video.select(null);
  ok(q(a, "#vi-project"), "brak #vi-project");
  eq(q(a, "#vd-inspector .panel-head").textContent, "Projekt");
  eq(a.errors, []);
  a.frame.remove();
});

test("tempo 2× zmienia długość", async () => {
  const a = await app();
  const { V } = a.video;
  const id = V.p.v1[0].id;
  a.video.select(id);
  const h0 = V.history.length;
  chip(a, "#vi-clip", "2×").click();
  eq(V.p.v1[0].speed, 2);
  eq(V.history.length, h0 + 1);
  ok(chip(a, "#vi-clip", "2×").classList.contains("active"), "przycisk 2× nieaktywny");
  near(Number(q(a, "#vi-speed").value), 75, 0.01);
  a.frame.remove();
});

test("suwak głośności na żywo bez historii", async () => {
  const a = await app();
  const { V } = a.video;
  a.video.select(V.p.v1[0].id);
  const h0 = V.history.length;
  const vol = q(a, "#vi-volume");
  for (const v of [120, 140, 150]) {
    vol.value = v;
    fire(a, vol, "input");
  }
  eq(V.history.length, h0, "wpis historii w trakcie przeciągania");
  near(V.p.v1[0].volume, 1.5, 1e-9);
  fire(a, vol, "change");
  eq(V.history.length, h0 + 1);
  ok(q(a, "#vi-volume") === vol, "suwak przebudowany w trakcie ruchu");
  a.video.undo();
  eq(a.video.V.p.v1[0].volume, 1, "cofnięcie przywraca stan sprzed przeciągania");
  a.frame.remove();
});

test("zmiana formatu na 9:16", async () => {
  const a = await app();
  a.video.select(null);
  eq([a.video.V.p.canvas.w, a.video.V.p.canvas.h], [1920, 1080]);
  chip(a, "#vi-project", "9:16").click();
  eq([a.video.V.p.canvas.w, a.video.V.p.canvas.h], [1080, 1920]);
  chip(a, "#vi-project", "4:5").click();
  eq([a.video.V.p.canvas.w, a.video.V.p.canvas.h], [1080, 1350]);
  chip(a, "#vi-project", "720p").click();
  eq([a.video.V.p.canvas.w, a.video.V.p.canvas.h], [720, 900]);
  ok(!chip(a, "#vi-project", "Jak materiał").classList.contains("active"), "„Jak materiał” aktywne po ręcznym formacie");
  chip(a, "#vi-project", "Jak materiał").click();
  eq(a.video.V.p.canvas, { w: 1920, h: 1080, fps: 30, auto: true });
  ok(chip(a, "#vi-project", "Jak materiał").classList.contains("active"), "„Jak materiał” nieaktywne");
  a.frame.remove();
});

test("odłączenie dźwięku", async () => {
  const a = await app();
  const { V } = a.video;
  a.video.select(V.p.v1[1].id);
  chip(a, "#vi-clip", "Odłącz dźwięk").click();
  eq(a.video.V.p.a1.length, 1);
  eq(a.video.V.p.a1[0].start, 4);
  ok(chip(a, "#vi-clip", "Odłącz dźwięk").disabled, "przycisk nadal aktywny");
  a.frame.remove();
});

test("kopiuj kolory na wszystkie", async () => {
  const a = await app();
  const { V } = a.video;
  a.video.select(V.p.v1[0].id);
  q(a, '.ph-tab[data-tab="color"]').click();
  ok(!q(a, "#vi-color").hidden, "zakładka Kolor ukryta");
  const bright = [...a.doc.querySelectorAll("#vi-color .srow")].find((r) => r.textContent.includes("Jasność")).querySelector("input");
  bright.value = 30;
  fire(a, bright, "input");
  fire(a, bright, "change");
  q(a, '#vi-color .ftile[data-filter="bw"]').click();
  chip(a, "#vi-color", "Skopiuj kolory na wszystkie klipy").click();
  eq(a.video.V.p.v1[1].color.bright, 30);
  eq(a.video.V.p.v1[1].color.filter, "bw");
  a.frame.remove();
});

test("przejście z panelu", async () => {
  const a = await app();
  const { V } = a.video;
  const id = V.p.v1[1].id;
  a.video.select(`transition:${id}`);
  ok(q(a, "#vi-transition"), "brak panelu przejścia");
  chip(a, "#vi-transition", "Przenikanie").click();
  eq(a.video.V.p.v1[1].transition.type, "fade");
  ok(a.doc.querySelector(".tl-trans.on"), "romb nieoznaczony");
  a.frame.remove();
});

test("element dźwięku: głośność i tempo", async () => {
  const a = await app(["C:/a.mp4", "C:/m.mp3"]);
  const m = a.video.V.p.media.find((x) => x.kind === "audio");
  a.video.dropMedia(m.id, "a2", 1);
  const it = a.video.V.p.a2[0];
  a.video.select(it.id);
  ok(q(a, "#vi-audio"), "brak panelu dźwięku");
  chip(a, "#vi-audio", "0,5×").click();
  eq(a.video.V.p.a2[0].speed, 0.5);
  a.frame.remove();
});
