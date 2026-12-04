// Obszar Wideo: galeria, autozapis, brak pliku, brak FFmpeg.
import { test, eq, ok } from "./runner.js";
import { loadApp, defaultHandlers, sleep } from "./vd-mock-tauri.js";

const KEY = "cutcut.video.project";
const done = (app) => app.frame.remove();

test("addPaths dodaje kafelki i medium", async () => {
  localStorage.removeItem(KEY);
  const app = await loadApp();
  const { V, addPaths } = app.video;
  await addPaths(["C:/a.mp4", "C:/b.mp3", "C:/notatki.txt"]);
  eq(app.doc.querySelectorAll(".vg-item").length, 2);
  eq(V.p.media.length, 2);
  eq(V.p.media.map((m) => m.kind), ["video", "audio"]);
  ok(app.doc.querySelector(".vg-item.audio .vg-note"), "brak ikony nuty dla dźwięku");
  eq(app.doc.querySelector(".vg-item .vg-time").textContent, "0:04");
  eq(app.errors, []);
  done(app);
});

test("duplikat ścieżki nie jest dodawany", async () => {
  localStorage.removeItem(KEY);
  const app = await loadApp();
  const { V, addPaths } = app.video;
  await addPaths(["C:/a.mp4"]);
  await addPaths(["C:/a.mp4", "c:\\A.mp4"]);
  eq(V.p.media.length, 1);
  eq(app.doc.querySelectorAll(".vg-item").length, 1);
  done(app);
});

test("autozapis i przywrócenie", async () => {
  localStorage.removeItem(KEY);
  const app = await loadApp();
  const { V, addPaths, commit } = app.video;
  const M = await app.win.eval("import('/src/video/model.js')");
  await addPaths(["C:/klip.mp4"]);
  const before = M.serialize(V.p);
  M.insertClip(V.p, V.p.media[0].id);
  commit(before);
  await sleep(600);
  ok((localStorage.getItem(KEY) ?? "").includes("C:/klip.mp4"), "brak zapisu w localStorage");
  done(app);

  const app2 = await loadApp();
  eq(app2.video.V.p.v1.length, 1);
  eq(app2.doc.querySelectorAll(".vg-item").length, 1);
  eq(app2.video.V.p.media[0].missing, false);
  done(app2);
  localStorage.removeItem(KEY);
});

test("cofnij i ponów", async () => {
  localStorage.removeItem(KEY);
  const app = await loadApp();
  const { V, addPaths, commit, undo, redo } = app.video;
  const M = await app.win.eval("import('/src/video/model.js')");
  await addPaths(["C:/klip.mp4"]);
  const before = M.serialize(V.p);
  M.insertClip(V.p, V.p.media[0].id);
  commit(before);
  undo();
  eq(app.video.V.p.v1.length, 0);
  redo();
  eq(app.video.V.p.v1.length, 1);
  undo();
  undo();
  eq(app.video.V.p.media.length, 0, "cofnięcie dodania pliku");
  eq(app.doc.querySelectorAll(".vg-item").length, 0, "kafelek usunięty po cofnięciu");
  done(app);
  localStorage.removeItem(KEY);
});

test("brak pliku przy przywracaniu", async () => {
  localStorage.removeItem(KEY);
  const app = await loadApp();
  await app.video.addPaths(["C:/zniknie.mp4"]);
  await sleep(600);
  done(app);

  const h = defaultHandlers();
  h.media_probe = () => {
    throw "Nie można otworzyć pliku";
  };
  const app2 = await loadApp(h);
  eq(app2.video.V.p.media[0].missing, true);
  ok(app2.doc.querySelector(".vg-item.missing"), "kafelek bez klasy .missing");
  done(app2);
  localStorage.removeItem(KEY);
});

test("brak FFmpeg pokazuje komunikat", async () => {
  localStorage.removeItem(KEY);
  const h = defaultHandlers();
  h.ffmpeg_status = () => {
    throw "Brak programu FFmpeg (ffmpeg.exe) obok Cut Cut.";
  };
  const app = await loadApp(h);
  const empty = app.doc.querySelector(".ws-video .vd-empty");
  ok(empty.textContent.includes("Brak programu FFmpeg"), `treść: ${empty.textContent}`);
  ok(!empty.querySelector("#vd-add-big") || empty.querySelector("#vd-add-big").hidden, "przycisk dodawania widoczny");
  done(app);
});

test("przeciąganie plików tylko w zakładce Wideo", async () => {
  localStorage.removeItem(KEY);
  const app = await loadApp(defaultHandlers(), { ws: "photo" });
  app.drop({ type: "drop", paths: ["C:/x.mp4"] });
  await sleep(50);
  eq(app.video.V.p.media.length, 0);
  app.win.CutCut.activate("video");
  app.drop({ type: "drop", paths: ["C:/x.mp4"] });
  await sleep(50);
  eq(app.video.V.p.media.length, 1);
  done(app);
  localStorage.removeItem(KEY);
});
