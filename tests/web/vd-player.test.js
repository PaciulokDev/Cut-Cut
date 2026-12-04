// Odtwarzacz: dwa decki <video>, przejścia, tempo, koniec osi.
// Wymaga plików z vd-fixtures.ps1.
import { test, eq, near, ok } from "./runner.js";
import * as M from "../../src/video/model.js";
import { createCompositor } from "../../src/video/gl.js";
import { createPlayer } from "../../src/video/player.js";

const info = (name, audio) => ({
  path: `vd-fixtures/${name}`, duration: 2, container: "mov,mp4",
  video: { w: 320, h: 180, fps: 30, codec: "h264", pix_fmt: "yuv420p", rotation: 0 },
  audio: audio ? { codec: "aac", channels: 1, rate: 44100 } : null,
});

function setup(edit) {
  const p = M.newProject();
  M.insertClip(p, M.addMedia(p, info("red.mp4", true)).id);
  M.insertClip(p, M.addMedia(p, info("blue.mp4", false)).id);
  edit?.(p);
  const canvas = document.createElement("canvas");
  const compositor = createCompositor(canvas);
  compositor.resize(320, 180);
  const ev = { times: [], ended: 0, overlays: 0 };
  const player = createPlayer({
    compositor,
    getProject: () => p,
    srcOf: (m) => "/tests/web/" + m.previewPath,
    drawOverlays: () => ev.overlays++,
    onTime: (t) => ev.times.push(t),
    onEnded: () => ev.ended++,
  });
  return { p, compositor, player, ev };
}

const px = (c) => c.readPixel(160, 90);
const isRed = (v) => v[0] > 200 && v[1] < 40 && v[2] < 40;
const isBlue = (v) => v[2] > 200 && v[0] < 40 && v[1] < 40;
const until = async (cond, ms = 5000) => {
  const end = performance.now() + ms;
  while (!cond()) {
    if (performance.now() > end) throw new Error("przekroczony czas oczekiwania");
    await new Promise((r) => setTimeout(r, 20));
  }
};

test("seek do 0.5 rysuje czerwony", async () => {
  const { player, compositor } = setup();
  await player.seek(0.5);
  ok(isRed(px(compositor)), `piksel ${px(compositor)}`);
  near(player.time, 0.5, 1e-9);
  player.destroy();
});

test("seek do 2.5 rysuje niebieski", async () => {
  const { player, compositor, ev } = setup();
  await player.seek(2.5);
  ok(isBlue(px(compositor)), `piksel ${px(compositor)}`);
  ok(ev.overlays > 0, "drawOverlays nie wywołane");
  player.destroy();
});

test("seek w przejściu fade 1 s", async () => {
  const { player, compositor } = setup((p) => M.setTransition(p, p.v1[1].id, "fade", 1));
  await player.seek(1.5);
  const v = px(compositor);
  [128, 0, 128].forEach((e, i) => near(v[i], e, 12, `kanał ${i} (${v})`));
  player.destroy();
});

test("kolejne seek zastępuje cel", async () => {
  const { player, compositor } = setup();
  const a = player.seek(0.3);
  const b = player.seek(3.2);
  await Promise.all([a, b]);
  ok(isBlue(px(compositor)), `piksel ${px(compositor)}`);
  near(player.time, 3.2, 1e-9);
  player.destroy();
});

test("play przechodzi przez granicę", async () => {
  const { player, compositor, ev } = setup();
  await player.seek(1.8);
  await player.play();
  await until(() => ev.times.some((t) => t >= 2.3));
  ok(player.playing, "nie gra");
  ok(isBlue(px(compositor)), `piksel ${px(compositor)}`);
  player.destroy();
});

test("koniec osi zatrzymuje", async () => {
  const { player, ev, p } = setup();
  await player.seek(3.85);
  await player.play();
  await until(() => ev.ended > 0);
  ok(!player.playing, "nadal gra");
  near(player.time, M.duration(p), 1e-6);
  player.destroy();
});

test("tempo 2x", async () => {
  const { player, p } = setup((p) => M.setSpeed(p, p.v1[0].id, 2));
  eq(M.duration(p), 3);
  await player.seek(0.5);
  const deck = player.decks.find((d) => d.clipId === p.v1[0].id);
  ok(deck, "brak decka z klipem");
  near(deck.el.currentTime, 1.0, 0.05);
  eq(deck.el.playbackRate, 2);
  player.destroy();
});

test("brak pliku – czarna kanwa bez wyjątku", async () => {
  const { player, compositor, p } = setup();
  p.media[0].missing = true;
  await player.seek(0.5);
  eq(px(compositor).slice(0, 3), [0, 0, 0]);
  player.destroy();
});
