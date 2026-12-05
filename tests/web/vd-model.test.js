// Model projektu wideo – czyste funkcje osi czasu.
import { test, eq, near, ok } from "./runner.js";
import * as M from "../../src/video/model.js";

const info = (i, len, v = { w: 1920, h: 1080, fps: 30 }, audio = true) => ({
  path: `C:/m${i}.mp4`, previewPath: `C:/m${i}.mp4`, duration: len, container: "mov,mp4,m4a,3gp,3g2,mj2",
  video: v && { ...v, codec: "h264", pix_fmt: "yuv420p", rotation: 0 },
  audio: audio ? { codec: "aac", channels: 2, rate: 48000 } : null,
});

function proj(lens) {
  const p = M.newProject();
  lens.forEach((len, i) => M.insertClip(p, M.addMedia(p, info(i, len)).id));
  return p;
}

test("pierwszy klip ustawia kanwę", () => {
  const p = M.newProject();
  const m = M.addMedia(p, info(0, 5, { w: 1080, h: 1920, fps: 29.97 }));
  eq(p.canvas.auto, true, "samo dodanie do galerii nie zmienia kanwy");
  M.insertClip(p, m.id);
  eq(p.canvas, { w: 1080, h: 1920, fps: 29.97, auto: true });
  M.insertClip(p, M.addMedia(p, info(1, 5, { w: 640, h: 480, fps: 25 })).id);
  eq(p.canvas.w, 1080, "kolejny klip nie zmienia kanwy");
});

test("kanwa podąża za pierwszym klipem, dopóki nie wybrano formatu", () => {
  const p = M.newProject();
  M.insertClip(p, M.addMedia(p, info(0, 5, { w: 1080, h: 1920, fps: 30 })).id);
  const b = M.insertClip(p, M.addMedia(p, info(1, 5, { w: 640, h: 480, fps: 25 })).id);
  M.moveClip(p, b.id, 0);
  eq(p.canvas, { w: 640, h: 480, fps: 25, auto: true }, "po zmianie kolejności");
  M.removeItem(p, b.id);
  eq([p.canvas.w, p.canvas.h], [1080, 1920], "po usunięciu pierwszego klipu");
  // Ręczny format zostaje mimo zmian na osi.
  p.canvas = { w: 1080, h: 1080, fps: 30, auto: false };
  M.insertClip(p, M.addMedia(p, info(2, 5, { w: 3840, h: 2160, fps: 60 })).id, 0);
  eq(p.canvas, { w: 1080, h: 1080, fps: 30, auto: false });
  // Pusta oś: nowy początek dopasowuje się znowu do materiału.
  for (const c of [...p.v1]) M.removeItem(p, c.id);
  eq(p.canvas.auto, true, "pusta oś nie wraca do trybu „jak materiał”");
  M.insertClip(p, M.addMedia(p, info(3, 5, { w: 1280, h: 720, fps: 50 })).id);
  eq(p.canvas, { w: 1280, h: 720, fps: 50, auto: true });
});

test("przywrócony projekt z pustą osią podąża za materiałem", () => {
  const p = M.newProject();
  p.canvas = { w: 1080, h: 1920, fps: 30, auto: false };
  const r = M.restore(M.serialize(p));
  eq(r.canvas.auto, true);
  M.insertClip(r, M.addMedia(r, info(0, 5, { w: 1920, h: 1080, fps: 30 })).id);
  eq([r.canvas.w, r.canvas.h], [1920, 1080]);
});

test("nieparzyste źródło → parzysta kanwa", () => {
  const p = M.newProject();
  M.insertClip(p, M.addMedia(p, info(0, 5, { w: 1081, h: 1351, fps: 24.5 })).id);
  eq([p.canvas.w, p.canvas.h, p.canvas.fps], [1080, 1350, 25]);
});

test("medium: rodzaj i dźwięk", () => {
  const p = M.newProject();
  const a = M.addMedia(p, info(0, 3, null));
  eq([a.kind, a.hasAudio, a.missing], ["audio", true, false]);
  const v = M.addMedia(p, info(1, 3, undefined, false));
  eq([v.kind, v.hasAudio, v.w, v.h], ["video", false, 1920, 1080]);
});

test("layout bez przejść", () => {
  const p = proj([4, 4]);
  eq(M.layout(p).map((e) => e.start), [0, 4]);
  eq(M.duration(p), 8);
});

test("layout z przejściem", () => {
  const p = proj([4, 4, 4]);
  M.setTransition(p, p.v1[1].id, "fade", 1);
  M.setTransition(p, p.v1[2].id, "wipeleft", 0.5);
  eq(M.layout(p).map((e) => e.start), [0, 3, 6.5]);
  eq(M.duration(p), 10.5);
});

test("przejście ograniczone połową klipu", () => {
  const p = proj([1, 4]);
  M.setTransition(p, p.v1[1].id, "fade", 2);
  eq(p.v1[1].transition.duration, 2);
  eq(M.effTransition(p, 1), 0.5);
  eq(M.effTransition(p, 0), 0);
});

test("przejście: zakres długości", () => {
  const p = proj([4, 4]);
  M.setTransition(p, p.v1[1].id, "fade", 9);
  eq(p.v1[1].transition.duration, 2);
  M.setTransition(p, p.v1[1].id, "fade", 0.01);
  eq(p.v1[1].transition.duration, 0.2);
});

test("tempo skraca klip", () => {
  const p = proj([10]);
  M.setSpeed(p, p.v1[0].id, 2);
  eq(M.clipLen(p.v1[0]), 5);
  M.setSpeed(p, p.v1[0].id, 8);
  eq(p.v1[0].speed, 4);
  M.setSpeed(p, p.v1[0].id, 0.1);
  eq(p.v1[0].speed, 0.25);
});

test("głośność 0–200%", () => {
  const p = proj([2]);
  M.setVolume(p, p.v1[0].id, 3);
  eq(p.v1[0].volume, 2);
  M.setVolume(p, p.v1[0].id, -1);
  eq(p.v1[0].volume, 0);
});

test("activeAt w środku przejścia", () => {
  const p = proj([4, 4]);
  M.setTransition(p, p.v1[1].id, "fade", 1);
  const a = M.activeAt(p, 3.5);
  eq([a.a.clip.id, a.b.clip.id, a.transition], [p.v1[0].id, p.v1[1].id, "fade"]);
  near(a.a.local, 3.5, 1e-9);
  near(a.b.local, 0.5, 1e-9);
  near(a.progress, 0.5, 1e-9);
});

test("activeAt poza przejściem i z tempem", () => {
  const p = proj([4, 4]);
  M.setSpeed(p, p.v1[1].id, 2);
  const a = M.activeAt(p, 5);
  eq([a.a.clip.id, a.b, a.transition], [p.v1[1].id, null, null]);
  near(a.a.local, 2, 1e-9);
  eq(M.activeAt(M.newProject(), 0), null);
  eq(M.activeAt(p, 99).a.clip.id, p.v1[1].id, "za końcem – ostatni klip");
});

test("splitAt dzieli klip", () => {
  const p = proj([4]);
  M.setTransition(p, p.v1[0].id, "fade", 1);
  const r = M.splitAt(p, 1.5);
  ok(r, "brak cięcia");
  eq(p.v1.map((c) => [c.in, c.out]), [[0, 1.5], [1.5, 4]]);
  eq(p.v1[1].transition.type, "none");
  ok(p.v1[0].id !== p.v1[1].id);
});

test("splitAt odrzuca cięcie przy krawędzi", () => {
  const p = proj([4]);
  eq(M.splitAt(p, 0.01), null);
  eq(M.splitAt(p, 3.99), null);
  eq(p.v1.length, 1);
});

test("splitAt na elemencie dźwięku i T1", () => {
  const p = proj([4]);
  const a = M.addAudio(p, "a2", p.media[0].id, 1);
  M.splitAt(p, 2, a.id);
  eq(p.a2.map((x) => [x.start, x.in, x.out]), [[1, 0, 1], [2, 1, 4]]);
  const o = M.addOverlay(p, { t: "arrow", a: [0, 0], b: [9, 9] }, 0, 3);
  M.splitAt(p, 1, o.id);
  eq(p.t1.map((x) => [x.start, x.duration]), [[0, 1], [1, 2]]);
});

test("setClipEdge pilnuje granic", () => {
  const p = proj([4]);
  const id = p.v1[0].id;
  M.setClipEdge(p, id, "in", -1);
  eq(p.v1[0].in, 0);
  M.setClipEdge(p, id, "out", 99);
  eq(p.v1[0].out, 4);
  M.setClipEdge(p, id, "in", 1);
  M.setClipEdge(p, id, "out", 0.5);
  near(p.v1[0].out, 1 + 1 / 30, 1e-9);
});

test("moveClip zmienia kolejność", () => {
  const p = proj([1, 2, 3]);
  const ids = p.v1.map((c) => c.id);
  M.moveClip(p, ids[0], 2);
  eq(p.v1.map((c) => c.id), [ids[1], ids[2], ids[0]]);
});

test("detachAudio", () => {
  const p = proj([4, 2]);
  const item = M.detachAudio(p, p.v1[1].id);
  eq([item.start, item.in, item.out, item.fromClip], [4, 0, 2, p.v1[1].id]);
  eq(p.a1.length, 1);
  eq(p.v1[1].audioDetached, true);
  eq(M.detachAudio(p, p.v1[1].id), null, "drugi raz nic nie robi");
});

test("replaceAudio", () => {
  const p = proj([4]);
  const item = M.detachAudio(p, p.v1[0].id);
  M.setSpeed(p, item.id, 2);
  M.moveItem(p, item.id, 1.5);
  const m = M.addMedia(p, info(9, 7.5, null));
  M.replaceAudio(p, item.id, m.id);
  eq([item.media, item.in, item.out, item.speed, item.volume, item.start], [m.id, 0, 7.5, 1, 1, 1.5]);
});

test("removeItem z dowolnej ścieżki", () => {
  const p = proj([1, 1]);
  const a = M.addAudio(p, "a2", p.media[0].id, 0);
  M.removeItem(p, a.id);
  M.removeItem(p, p.v1[0].id);
  eq([p.a2.length, p.v1.length], [0, 1]);
});

test("overlayLanes nakładające się", () => {
  const p = proj([5]);
  const o = [[0, 3], [1, 1], [3, 1]].map(([s, d]) => M.addOverlay(p, { t: "line", a: [0, 0], b: [1, 1] }, s, d));
  const lanes = M.overlayLanes(p);
  eq(o.map((x) => lanes.get(x.id)), [0, 1, 0]);
});

test("overlaysAt z wygaszaniem", () => {
  const p = proj([5]);
  const o = M.addOverlay(p, { t: "line", a: [0, 0], b: [1, 1] }, 1, 2);
  o.fade = 0.5;
  near(M.overlaysAt(p, 1.25)[0].alpha, 0.5, 1e-9);
  near(M.overlaysAt(p, 2.9)[0].alpha, 0.2, 1e-9);
  eq(M.overlaysAt(p, 3.1), []);
  eq(M.overlaysAt(p, 2)[0].alpha, 1);
  eq(M.addOverlay(p, { t: "line", a: [0, 0], b: [1, 1] }, 0).duration, 3, "domyślnie 3 s");
});

test("serialize/restore", () => {
  const p = proj([4, 4]);
  M.setTransition(p, p.v1[1].id, "fade", 1);
  M.addOverlay(p, { t: "text", c: "#fff", m: [1, 0, 0, 1, 5, 5], size: 40, bold: true, bg: false, text: "Hej" }, 1);
  const q = M.restore(M.serialize(p));
  eq(q, p);
  eq(M.restore("{zepsute"), M.newProject());
  eq(M.restore(JSON.stringify({ v1: "x" })), M.newProject());
  const bad = JSON.parse(M.serialize(p));
  bad.v1[0].speed = "szybko";
  eq(M.restore(JSON.stringify(bad)).v1[0].speed, 1, "zła liczba → domyślna");
});

test("nowe id nie powtarzają się po przywróceniu", () => {
  const p = proj([1]);
  const q = M.restore(M.serialize(p));
  const c = M.insertClip(q, q.media[0].id);
  ok(!p.v1.some((x) => x.id === c.id) && !q.media.some((x) => x.id === c.id));
});
