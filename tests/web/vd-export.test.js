// Eksport: presety, opis zadania FFmpeg (buildJob / sliceJob / audioJob) i okno eksportu.
import { test, eq, near, ok } from "./runner.js";
import * as M from "../../src/video/model.js";
import { PRESETS, presetSettings, aspectMismatch, buildJob, sliceJob, audioJob } from "../../src/video/export.js";
import { loadApp, defaultHandlers, mediaInfo, sleep } from "./vd-mock-tauri.js";

/** Projekt z klipami o podanych długościach (pliki C:/k0.mp4…). */
function project(lens, { w = 1920, h = 1080, fps = 30 } = {}) {
  const p = M.newProject();
  lens.forEach((d, i) => {
    const m = M.addMedia(p, mediaInfo(`C:/k${i}.mp4`, { duration: d, w, h, fps }));
    M.insertClip(p, m.id);
  });
  p.canvas = { w, h, fps, auto: false };
  return p;
}

test("preset YouTube 1080p przy 60 fps", () => {
  const p = project([4], { fps: 60 });
  const s = presetSettings("yt1080", p);
  eq([s.w, s.h, s.fps, s.kbps, s.container, s.vcodec, s.acodec, s.akbps], [1920, 1080, 60, 18000, "mp4", "h264", "aac", 384]);
  const s30 = presetSettings("yt1080", project([4], { fps: 25 }));
  eq([s30.fps, s30.kbps], [25, 12000]);
  eq(presetSettings("yt1080", project([4], { fps: 120 })).fps, 60);
  eq(PRESETS.map((x) => x.id), ["yt1080", "yt4k", "vertical", "ig45", "ig11", "custom"]);
});

test("preset pionowy na projekcie 16:9 → mismatch", () => {
  const p = project([4]);
  ok(aspectMismatch(presetSettings("vertical", p), p), "brak ostrzeżenia");
  ok(!aspectMismatch(presetSettings("yt4k", p), p), "fałszywe ostrzeżenie");
  ok(!aspectMismatch(presetSettings("custom", p), p), "fałszywe ostrzeżenie dla Własne");
});

test("buildJob: kolejność i pola", async () => {
  const p = project([4, 4]);
  M.setTransition(p, p.v1[1].id, "fade", 0.5);
  const am = M.addMedia(p, mediaInfo("C:/m.mp3", { duration: 3, video: false }));
  M.addAudio(p, "a2", am.id, 1);
  M.addOverlay(p, { t: "arrow", c: "#ff3b30", w: 10, a: [100, 100], b: [500, 300] }, 1, 2);
  p.v1[0].color.bright = 20;
  const job = await buildJob(p, presetSettings("yt1080", p), "C:/out/film.mp4");
  eq(job.clips.map((c) => c.path), ["C:/k0.mp4", "C:/k1.mp4"]);
  eq(job.clips[0].transition, null);
  eq(job.clips[1].transition, { kind: "fade", duration: 0.5 });
  eq([job.clips[1].srcIn, job.clips[1].srcOut, job.clips[1].speed, job.clips[1].fit, job.clips[1].hasAudio], [0, 4, 1, "fit", true]);
  ok(job.clips[0].lut?.startsWith("LUT_3D_SIZE"), "brak LUT dla korekcji");
  eq(job.clips[1].lut, null);
  eq(job.audio.length, 1);
  eq([job.audio[0].path, job.audio[0].start, job.audio[0].srcOut], ["C:/m.mp3", 1, 3]);
  eq(job.overlays.length, 1);
  eq([job.overlays[0].start, job.overlays[0].end, job.overlays[0].fade], [1, 3, 0]);
  ok(job.overlays[0].png.length > 50, "pusty PNG");
  eq(job.intro, { kind: "none", duration: 0.5 });
  const o = job.output;
  eq([o.path, o.container, o.vcodec, o.w, o.h, o.fps, o.bitrateKbps, o.acodec, o.abitrateKbps, o.seek], ["C:/out/film.mp4", "mp4", "h264", 1920, 1080, 30, 12000, "aac", 384, null]);
});

test("buildJob: parzyste wymiary", async () => {
  const p = project([4], { w: 1366, h: 768 });
  const s = { ...presetSettings("custom", p), res: 75 };
  const job = await buildJob(p, s, "C:/o.mp4");
  eq([job.output.w, job.output.h], [1024, 576]);
  const j2 = await buildJob(p, { ...s, res: "custom", w: 1001, h: 563 }, "C:/o.mp4");
  eq([j2.output.w, j2.output.h], [1000, 562]);
});

test("buildJob: GIF bez dźwięku, brakujący plik przerywa", async () => {
  const p = project([2]);
  const j = await buildJob(p, { ...presetSettings("custom", p), container: "gif", vcodec: "gif" }, "C:/o.gif");
  eq([j.output.vcodec, j.output.acodec, j.output.bitrateKbps], ["gif", null, null]);
  p.media[0].missing = true;
  let err = null;
  try { await buildJob(p, presetSettings("custom", p), "C:/o.mp4"); } catch (e) { err = String(e.message ?? e); }
  ok(err?.includes("k0.mp4"), `błąd: ${err}`);
});

test("sliceJob w środku przejścia", async () => {
  const p = project([4, 4]);
  M.setTransition(p, p.v1[1].id, "fade", 1);
  const j = await sliceJob(p, { container: "png" }, 3.5);
  eq(j.clips.length, 2);
  near(j.clips[0].srcIn, 3, 1e-9);
  near(j.clips[0].srcOut, 4, 1e-9);
  near(j.clips[1].srcIn, 0, 1e-9);
  eq(j.clips[1].transition.kind, "fade");
  near(j.clips[1].transition.duration, 1, 1e-9);
  near(j.output.seek, 0.5, 1e-9);
  eq([j.output.container, j.output.vcodec, j.output.acodec, j.output.w, j.output.h], ["png", "png", null, 1920, 1080]);
  eq(j.audio, []);
});

test("sliceJob poza przejściem", async () => {
  const p = project([4, 4]);
  M.setTransition(p, p.v1[1].id, "fade", 1);
  p.v1[0].speed = 2; // klip 0: 0–2 s osi, źródło 0–4; przejście 1–2 s
  const j = await sliceJob(p, { container: "jpg" }, 0.5);
  eq(j.clips.length, 1);
  near(j.clips[0].srcIn, 1, 1e-9);
  near(j.clips[0].srcOut, 1 + 2 / 30, 1e-9);
  eq(j.output.seek, 0);
  eq(j.output.vcodec, "mjpeg");
  eq(j.intro.kind, "none");
});

test("sliceJob: początek i koniec filmu, obiekt w połowie pojawiania", async () => {
  const p = project([4]);
  p.intro = { type: "black", duration: 1 };
  p.outro = { type: "white", duration: 1 };
  M.addOverlay(p, { t: "rect", c: "#ffffff", w: 10, m: [1, 0, 0, 1, 760, 440], sw: 400, sh: 200 }, 2, 1).fade = 0.5;
  const a = await sliceJob(p, { container: "png" }, 0.5);
  eq([a.clips[0].srcIn, a.output.seek, a.intro.kind, a.outro.kind], [0, 0.5, "black", "none"]);
  const b = await sliceJob(p, { container: "png" }, 3.5);
  eq([b.clips[0].srcIn, b.clips[0].srcOut, b.output.seek, b.outro.kind], [3.5, 4, 0, "white"]);
  const c = await sliceJob(p, { container: "png" }, 2.25);
  eq(c.overlays.length, 1);
  eq([c.overlays[0].start, c.overlays[0].fade], [0, 0]);
  const bytes = Uint8Array.from(atob(c.overlays[0].png), (x) => x.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const cv = new OffscreenCanvas(bmp.width, bmp.height), g = cv.getContext("2d");
  g.drawImage(bmp, 0, 0);
  near(g.getImageData(760, 540, 1, 1).data[3], 128, 3, "alfa w połowie pojawiania");
});

test("audioJob elementu A2", () => {
  const p = project([4]);
  const am = M.addMedia(p, mediaInfo("C:/m.mp3", { duration: 5, video: false }));
  const it = M.addAudio(p, "a2", am.id, 2.5);
  it.in = 1;
  it.volume = 0.5;
  const j = audioJob(p, { kind: "item", id: it.id }, "mp3", "C:/m-out.mp3");
  eq(j.clips, []);
  eq(j.audio.length, 1);
  eq([j.audio[0].start, j.audio[0].srcIn, j.audio[0].srcOut, j.audio[0].volume], [0, 1, 5, 0.5]);
  eq([j.output.vcodec, j.output.container, j.output.acodec], [null, "mp3", "mp3"]);
  const c = audioJob(p, { kind: "clip", id: p.v1[0].id }, "wav", "C:/k.wav");
  eq([c.clips.length, c.audio.length, c.audio[0].path, c.output.acodec], [0, 1, "C:/k0.mp4", "pcm"]);
  const all = audioJob(p, { kind: "all" }, "m4a", "C:/all.m4a");
  eq([all.clips.length, all.audio.length, all.output.acodec, all.clips[0].lut], [1, 1, "aac", null]);
});

/* ------------------------------ Okno eksportu ------------------------------ */

async function app(extra = {}) {
  localStorage.removeItem("cutcut.video.project");
  localStorage.removeItem("cutcut.video.export");
  const h = { ...defaultHandlers(), ...extra };
  h.media_probe = ({ path }) => mediaInfo(path, { duration: 4, w: 1920, h: 1080 });
  const a = await loadApp(h);
  const [m] = await a.video.addPaths(["C:/wakacje.mp4"]);
  a.video.activateMedia(m.id);
  return a;
}
const q = (a, s) => a.doc.querySelector(s);

test("okno: preset, ostrzeżenie formatu i zmiana formatu projektu", async () => {
  const a = await app();
  ok(!q(a, "#vd-export").disabled, "przycisk Eksportuj nieaktywny");
  q(a, "#vd-export").click();
  await sleep(0);
  ok(q(a, "#vd-export-dlg").open, "okno zamknięte");
  ok(q(a, '.vx-preset[data-preset="yt1080"].active'), "domyślny preset");
  ok(q(a, ".vx-warn").hidden, "ostrzeżenie przy zgodnym formacie");
  q(a, '.vx-preset[data-preset="vertical"]').click();
  ok(!q(a, ".vx-warn").hidden, "brak ostrzeżenia 9:16");
  q(a, ".vx-warn button").click();
  eq([a.video.V.p.canvas.w, a.video.V.p.canvas.h], [1080, 1920]);
  ok(q(a, ".vx-warn").hidden, "ostrzeżenie po zmianie formatu");
  q(a, '.vx-preset[data-preset="custom"]').click();
  ok(!q(a, "#vx-custom").hidden, "ustawienia Własne ukryte");
  q(a, '#vx-container .chip[data-v="webm"]').click();
  const codecs = [...a.doc.querySelectorAll("#vx-vcodec .chip")].map((b) => b.dataset.v);
  eq(codecs, ["vp9", "av1"]);
  ok(q(a, "#vx-hw").hidden, "Karta graficzna bez koderów");
  eq(a.errors, []);
  a.frame.remove();
});

test("okno: eksport z postępem i zapamiętanie ustawień", async () => {
  let job = null, progress = null, finish;
  const a = await app({
    __save: (o) => {
      ok(o.defaultPath.endsWith("wakacje.mp4"), `domyślna nazwa ${o.defaultPath}`);
      return "C:/Users/x/Desktop/film.mp4";
    },
    video_export: (args) => {
      job = args.job;
      progress = args.onProgress;
      return new Promise((r) => (finish = r));
    },
    video_encoders: () => ["h264_nvenc"],
  });
  q(a, "#vd-export").click();
  await sleep(0);
  q(a, '.vx-preset[data-preset="custom"]').click();
  ok(!q(a, "#vx-hw").hidden, "brak przełącznika karty graficznej");
  q(a, "#vx-hw").click();
  q(a, '#vx-fps .chip[data-v="25"]').click();
  q(a, "#vx-go").click();
  for (let i = 0; i < 20 && !job; i++) await sleep(10);
  ok(job, "brak wywołania video_export");
  eq([job.output.path, job.output.hw, job.output.fps, job.output.vcodec], ["C:/Users/x/Desktop/film.mp4", "nvenc", 25, "h264"]);
  ok(!q(a, ".vx-progress").hidden, "brak paska postępu");
  progress.onmessage?.(0.5);
  await sleep(0);
  ok(q(a, ".vx-progress-text").textContent.includes("50"), q(a, ".vx-progress-text").textContent);
  finish();
  await sleep(10);
  ok(!q(a, ".vx-done").hidden, "brak widoku Gotowe");
  const saved = JSON.parse(localStorage.getItem("cutcut.video.export"));
  eq([saved.preset, saved.fps, saved.hw], ["custom", 25, "nvenc"]);
  eq(a.errors, []);
  a.frame.remove();
});

test("okno: anulowanie eksportu", async () => {
  let cancelled = null, fail;
  const a = await app({
    __save: () => "C:/o.mp4",
    video_export: () => new Promise((_, rej) => (fail = rej)),
    ffmpeg_cancel: ({ id }) => {
      cancelled = id;
      fail("Anulowano");
      return true;
    },
  });
  q(a, "#vd-export").click();
  await sleep(0);
  q(a, "#vx-go").click();
  for (let i = 0; i < 20 && !fail; i++) await sleep(10);
  q(a, "#vx-stop").click();
  await sleep(10);
  ok(cancelled, "brak ffmpeg_cancel");
  ok(q(a, "#vd-export-dlg").open, "okno zamknięte po anulowaniu");
  ok(!q(a, "#vx-settings").hidden, "brak powrotu do ustawień");
  eq(a.doc.querySelectorAll(".toast-error").length, 0, "komunikat błędu po anulowaniu");
  a.frame.remove();
});
