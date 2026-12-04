// Nagrywanie z mikrofonu (sztuczne urządzenie Edge): pauza, kolejne ujęcia, wstawianie, błędy.
import { test, eq, ok, near } from "./runner.js";
import { loadApp, waitFor, click, key, frames } from "./app-frame.js";

const $ = (win, s) => win.document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const items = (win) => [...win.document.querySelectorAll("#au-strip-items .strip-item")];
const totalSec = (win) => {
  const [m, s] = $(win, "#au-total").textContent.split(":");
  return +m * 60 + +s;
};

async function recordFor(win, ms, startSel = "#au-record") {
  click(win, startSel);
  await waitFor(() => !$(win, "#au-recbar").hidden && /Nagrywanie/.test($(win, "#au-rec-state").textContent), 5000, "start nagrywania");
  await sleep(ms);
}

async function finish(win) {
  click(win, "#au-rec-stop");
  await waitFor(() => $(win, "#au-recbar").hidden && $(win, "#au-busy").hidden, 5000, "koniec nagrywania");
  await frames();
}

test("nagranie bez otwartego pliku tworzy projekt; pauza nie nagrywa", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  await recordFor(win, 600, "#au-record-big");
  eq(items(win).length, 1);
  click(win, "#au-rec-pause");
  await frames();
  ok(/Pauza/.test($(win, "#au-rec-state").textContent), $(win, "#au-rec-state").textContent);
  await sleep(700);
  click(win, "#au-rec-pause"); // wznów
  await sleep(400);
  await finish(win);
  const t = totalSec(win);
  ok(t > 0.7 && t < 1.4, `długość ${t} s (bez 0,7 s pauzy)`);
  ok(/mono/.test($(win, "#au-info").textContent));
  ok(items(win)[0].querySelector(".au-strip-dirty"), "niezapisane zmiany");
});

test("kolejne ujęcie dopisuje się na końcu, Ctrl+Z cofa tylko je", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  await recordFor(win, 500, "#au-record-big");
  await finish(win);
  const t1 = totalSec(win);
  await recordFor(win, 500);
  await finish(win);
  const t2 = totalSec(win);
  near(t2 - t1, 0.5, 0.25);
  eq($(win, "#au-time").textContent, $(win, "#au-total").textContent, "kursor na końcu");
  key(win, "z", { ctrlKey: true });
  await frames();
  near(totalSec(win), t1, 0.001);
});

test("wstawienie w środek pliku 44,1 kHz stereo zachowuje format", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  win.__mock.open = ["C:\\muzyka 44k stereo-3s.wav"];
  click(win, "#au-open");
  await waitFor(() => items(win).length === 1 && $(win, "#au-busy").hidden, 5000, "otwarcie");
  key(win, "Home");
  await recordFor(win, 500);
  await finish(win);
  near(totalSec(win), 3.5, 0.25);
  ok(/44,1 kHz · stereo/.test($(win, "#au-info").textContent), $(win, "#au-info").textContent);
});

test("Esc odrzuca nagranie", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  win.__mock.open = ["C:\\a-2s.wav"];
  click(win, "#au-open");
  await waitFor(() => items(win).length === 1 && $(win, "#au-busy").hidden, 5000, "otwarcie");
  await recordFor(win, 400);
  key(win, "Escape");
  await waitFor(() => $(win, "#au-recbar").hidden, 3000, "odrzucenie");
  eq(totalSec(win), 2);
});

test("brak zgody na mikrofon: komunikat, nic się nie zmienia", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  win.navigator.mediaDevices.getUserMedia = () => Promise.reject(new win.DOMException("odmowa", "NotAllowedError"));
  click(win, "#au-record-big");
  await waitFor(() => win.document.querySelector(".toast-error"), 3000, "komunikat");
  ok(/mikrofon/i.test(win.document.querySelector(".toast-error").textContent));
  ok($(win, "#au-recbar").hidden, "pasek nagrywania schowany");
  eq(items(win).length, 0);
  ok(!$(win, "#au-empty").hidden);
  ok(!$(win, "#au-open").disabled, "przyciski znów aktywne");
});
