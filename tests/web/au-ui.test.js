// Testy interfejsu obszaru Dźwięk na całej aplikacji z atrapą Tauri.
import { test, eq, ok } from "./runner.js";
import { loadApp, waitFor, click, key, frames } from "./app-frame.js";

const $ = (win, s) => win.document.querySelector(s);
const items = (win) => [...win.document.querySelectorAll("#au-strip-items .strip-item")];
const names = (win) => items(win).map((b) => b.querySelector(".au-strip-name").textContent);

async function openFiles(win, paths) {
  win.__mock.open = paths;
  click(win, "#au-open");
  await waitFor(() => items(win).length >= 1 && $(win, "#au-busy").hidden, 8000, "otwarcie plików");
  await frames();
}

test("start: ekran pusty, biblioteka ukryta", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  ok(!$(win, ".ws-audio").hidden, "obszar Dźwięk widoczny");
  ok(!$(win, "#au-empty").hidden, "ekran pusty widoczny");
  ok($(win, "#au-strip").hidden, "biblioteka ukryta");
  ok($(win, "#au-play").disabled, "odtwarzanie nieaktywne");
});

test("otwieranie kilku plików trafia do biblioteki", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  await openFiles(win, ["C:\\Nagrania\\wywiad ąę-6s.mp3", "C:\\Nagrania\\lektor stereo-3s.wav"]);
  await waitFor(() => items(win).length === 2, 5000, "2 elementy");
  eq(names(win), ["wywiad ąę-6s.mp3", "lektor stereo-3s.wav"]);
  ok(items(win)[1].classList.contains("active"), "ostatni aktywny");
  ok($(win, "#au-empty").hidden, "ekran pusty schowany");
  ok(/stereo/.test($(win, "#au-info").textContent), $(win, "#au-info").textContent);
  eq($(win, "#au-total").textContent, "00:03.000");
  ok(!$(win, "#au-play").disabled, "odtwarzanie aktywne");
  items(win)[0].click();
  await frames();
  eq($(win, "#au-total").textContent, "00:06.000");
  ok(/mono/.test($(win, "#au-info").textContent));
});

test("ten sam plik nie dubluje się, błędny daje komunikat", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  await openFiles(win, ["C:\\a-2s.wav"]);
  await openFiles(win, ["C:\\a-2s.wav", "C:\\zly fail.mp3"]);
  await waitFor(() => win.document.querySelector(".toast-error"), 3000, "toast z błędem");
  eq(items(win).length, 1);
  ok(/zly fail\.mp3/.test(win.document.querySelector(".toast-error").textContent));
});

test("nowy projekt – pusta oś czasu", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  click(win, "#au-new-big");
  await frames();
  eq(names(win), ["Nowy projekt 1"]);
  ok(!$(win, "#au-blank").hidden, "podpowiedź pustej osi");
  ok($(win, "#au-play").disabled && $(win, "#au-export").disabled, "odtwarzanie i eksport nieaktywne");
  key(win, "n", { ctrlKey: true });
  await frames();
  eq(names(win), ["Nowy projekt 1", "Nowy projekt 2"]);
});

test("zaznacz wszystko i usuń → pusta oś, Ctrl+Z przywraca", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  await openFiles(win, ["C:\\x-2s.wav"]);
  key(win, "a", { ctrlKey: true });
  await frames();
  ok(!$(win, "#au-cut").disabled, "Usuń aktywne po zaznaczeniu");
  key(win, "Delete");
  await frames();
  eq($(win, "#au-total").textContent, "00:00.000");
  ok($(win, "#au-play").disabled && $(win, "#au-export").disabled, "pusta oś: odtwarzanie/eksport nieaktywne");
  ok(!$(win, "#au-blank").hidden, "podpowiedź pustej osi");
  ok(items(win)[0].querySelector(".au-strip-dirty"), "kropka niezapisanych zmian");
  key(win, "z", { ctrlKey: true });
  await frames();
  eq($(win, "#au-total").textContent, "00:02.000");
  ok(!items(win)[0].querySelector(".au-strip-dirty"), "po cofnięciu bez zmian");
});

test("zamknięcie ze zmianami pyta i może zostać anulowane", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  await openFiles(win, ["C:\\y-2s.wav"]);
  key(win, "a", { ctrlKey: true });
  click(win, "#au-trim"); // zmiana (przycięcie do całości też jest krokiem)
  await frames();
  win.__mock.ask = false;
  key(win, "w", { ctrlKey: true });
  await new Promise((r) => setTimeout(r, 50));
  eq(items(win).length, 1);
  win.__mock.ask = true;
  key(win, "w", { ctrlKey: true });
  await waitFor(() => items(win).length === 0, 2000, "zamknięcie");
  ok(!$(win, "#au-empty").hidden);
});
