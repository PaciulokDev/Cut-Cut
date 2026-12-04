// Eksport do pliku (okno formatów) i powrót do edytora filmów (CutCut.audio.edit).
import { test, eq, ok } from "./runner.js";
import { loadApp, waitFor, click, key, frames } from "./app-frame.js";

const $ = (win, s) => win.document.querySelector(s);
const $$ = (win, s) => [...win.document.querySelectorAll(s)];
const calls = (win, cmd) => win.__mock.calls.filter((c) => c.cmd === cmd);
const items = (win) => $$(win, "#au-strip-items .strip-item");
const chips = (win, box) => $$(win, `${box} .chip`);
const activeChip = (win, box) => $(win, `${box} .chip.active`)?.textContent;
const chip = (win, box, label) => {
  const c = chips(win, box).find((b) => b.textContent === label);
  if (!c) throw new Error(`Brak chipu „${label}” w ${box}`);
  return c;
};

async function openOne(win, path = "C:\\nagrania\\wywiad-2s.wav") {
  win.CutCut.activate("audio");
  win.__mock.open = [path];
  click(win, "#au-open");
  await waitFor(() => items(win).length && $(win, "#au-busy").hidden, 8000, "otwarcie");
  await frames();
}

async function exportWith(win, savePath, setup = () => {}) {
  click(win, "#au-export");
  await waitFor(() => $(win, "#au-export-dlg").open, 2000, "okno eksportu");
  setup();
  win.__mock.save = savePath;
  $(win, "#au-ex-form").requestSubmit();
}

test("okno eksportu: formaty i jakości z domyślnymi wartościami", async () => {
  const win = await loadApp();
  await openOne(win);
  key(win, "s", { ctrlKey: true });
  await waitFor(() => $(win, "#au-export-dlg").open, 2000, "Ctrl+S otwiera okno");
  eq(chips(win, "#au-ex-formats").map((c) => c.textContent).join("|"), "WAV|FLAC|MP3|M4A (AAC)|OGG|Opus");
  eq(activeChip(win, "#au-ex-formats"), "WAV");
  eq($(win, "#au-ex-q-label").textContent, "Głębia bitowa");
  eq(chips(win, "#au-ex-quality").map((c) => c.textContent).join("|"), "16 bit|24 bit");
  eq(activeChip(win, "#au-ex-quality"), "16 bit");
  chip(win, "#au-ex-formats", "FLAC").click();
  ok($(win, "#au-ex-q-field").hidden, "FLAC bez wyboru jakości");
  chip(win, "#au-ex-formats", "OGG").click();
  eq($(win, "#au-ex-q-label").textContent, "Jakość");
  eq(activeChip(win, "#au-ex-quality"), "224 kb/s");
  chip(win, "#au-ex-formats", "Opus").click();
  eq(activeChip(win, "#au-ex-quality"), "96 kb/s");
  ok(/48 kHz/.test($(win, "#au-ex-note").textContent), "uwaga o Opus");
  eq(activeChip(win, "#au-ex-channels"), "Bez zmian");
  eq(activeChip(win, "#au-ex-rates"), "Bez zmian");
  click(win, "#au-ex-cancel");
  ok(!$(win, "#au-export-dlg").open, "Anuluj zamyka");
});

test("eksport MP3 mono 44,1 kHz: nagłówki, rozszerzenie, zapisane zmiany", async () => {
  const win = await loadApp();
  await openOne(win);
  key(win, "a", { ctrlKey: true });
  $$(win, "#au-fx button").find((b) => /Ciszej/.test(b.textContent)).click();
  await frames();
  ok($(win, "#au-strip-items .au-strip-dirty"), "jest niezapisana zmiana");
  await exportWith(win, "C:\\wyniki\\wywiad", () => {
    chip(win, "#au-ex-formats", "MP3").click();
    chip(win, "#au-ex-quality", "320 kb/s").click();
    chip(win, "#au-ex-channels", "Mono").click();
    chip(win, "#au-ex-rates", "44,1 kHz").click();
  });
  await waitFor(() => calls(win, "audio_save").length === 1 && $(win, "#au-busy").hidden, 5000, "zapis");
  const c = calls(win, "audio_save")[0];
  eq(decodeURIComponent(c.headers["x-path"]), "C:\\wyniki\\wywiad.mp3");
  eq(c.headers["x-format"], "mp3");
  eq(c.headers["x-bitrate"], "320");
  eq(c.headers["x-out-channels"], "1");
  eq(c.headers["x-out-rate"], "44100");
  eq(c.headers["x-rate"], "48000");
  eq(c.args.byteLength, 2 * 48000 * 4, "2 s mono f32 (pełne nagranie)");
  await waitFor(() => $$(win, ".toast").some((t) => /Zapisano: wywiad\.mp3/.test(t.textContent)), 2000, "toast");
  ok(!$(win, "#au-strip-items .au-strip-dirty"), "po eksporcie bez kropki zmian");
  // Okno pamięta ostatnie ustawienia.
  click(win, "#au-export");
  eq(activeChip(win, "#au-ex-formats"), "MP3");
  eq(activeChip(win, "#au-ex-quality"), "320 kb/s");
  click(win, "#au-ex-cancel");
});

test("eksport WAV 24 bit stereo; rezygnacja w oknie zapisu nic nie robi", async () => {
  const win = await loadApp();
  await openOne(win, "C:\\muzyka stereo-1s.flac");
  await exportWith(win, null);
  await frames();
  await new Promise((r) => setTimeout(r, 50));
  eq(calls(win, "audio_save").length, 0, "bez ścieżki – bez zapisu");
  await exportWith(win, "C:\\wyniki\\muzyka.wav", () => chip(win, "#au-ex-quality", "24 bit").click());
  await waitFor(() => calls(win, "audio_save").length === 1 && $(win, "#au-busy").hidden, 5000, "zapis");
  const c = calls(win, "audio_save")[0];
  eq(c.headers["x-format"], "wav24");
  eq(c.headers["x-channels"], "2");
  eq(c.headers["x-out-channels"], "0");
  eq(c.headers["x-out-rate"], "0");
  eq(c.args.byteLength, 1 * 48000 * 2 * 4);
});

test("z filmu: „Wróć do filmu” oddaje WAV z pliku tymczasowego i przełącza na Wideo", async () => {
  const win = await loadApp();
  const done = win.CutCut.audio.edit({ path: "C:\\t\\a-2s.wav", title: "Klip 1" });
  await waitFor(() => items(win).length === 1 && $(win, "#au-busy").hidden, 5000, "otwarcie z filmu");
  eq(win.CutCut.current, "audio", "przełączono na Dźwięk");
  ok(items(win)[0].querySelector(".au-strip-badge"), "znacznik „z filmu”");
  ok(/Klip 1/.test($(win, "#au-info").textContent), $(win, "#au-info").textContent);
  const ret = $(win, "#au-return");
  ok(!ret.hidden && /Wróć do filmu/.test(ret.textContent), "przycisk powrotu");
  ok(!$(win, "#au-export").classList.contains("primary"), "Eksportuj przestaje być głównym przyciskiem");
  ret.click();
  const res = await done;
  const c = calls(win, "audio_save");
  eq(c.length, 1);
  eq(c[0].headers["x-format"], "wav24");
  eq(c[0].headers["x-out-rate"], "0", "ta sama częstotliwość");
  const tmp = decodeURIComponent(c[0].headers["x-path"]);
  ok(/^C:\\Temp\\cutcut\\.+\.wav$/.test(tmp), tmp);
  eq(res?.path, tmp);
  eq(win.CutCut.current, "video");
  await frames();
  ok(!items(win)[0].querySelector(".au-strip-badge"), "po powrocie element zwykły");
  ok($(win, "#au-return").hidden);
  ok(!items(win)[0].querySelector(".au-strip-dirty"), "oddane zmiany nie wiszą jako niezapisane");
});

test("z filmu: zamknięcie elementu bez powrotu → null", async () => {
  const win = await loadApp();
  const done = win.CutCut.audio.edit({ path: "C:\\t\\a-2s.wav", title: "Klip 1" });
  await waitFor(() => items(win).length === 1 && $(win, "#au-busy").hidden, 5000, "otwarcie z filmu");
  key(win, "w", { ctrlKey: true });
  eq(await done, null);
  eq(calls(win, "audio_save").length, 0);
});

test("z filmu: plik bez dźwięku → null i komunikat", async () => {
  const win = await loadApp();
  const res = await win.CutCut.audio.edit({ path: "C:\\t\\fail.mp4", title: "Klip 2" });
  eq(res, null);
  eq(items(win).length, 0);
});
