// Zamykanie okna: pytanie o niewyeksportowane nagrania (nagranie z mikrofonu jest tylko w pamięci).
import { test, eq, ok } from "./runner.js";
import { loadApp, waitFor, click, frames } from "./app-frame.js";

const $ = (win, s) => win.document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Symuluje prośbę o zamknięcie okna (×, Alt+F4) → czy zamknięcie zostało wstrzymane. */
async function requestClose(win) {
  const handler = await waitFor(() => win.__mock.closeRequested, 3000, "obsługa zamykania okna");
  let prevented = false;
  await handler({ preventDefault: () => (prevented = true) });
  return prevented;
}

async function openOne(win, path = "C:\\nagrania\\wywiad-2s.wav") {
  win.CutCut.activate("audio");
  win.__mock.open = [path];
  click(win, "#au-open");
  await waitFor(() => $(win, "#au-strip-items .strip-item") && $(win, "#au-busy").hidden, 5000, "otwarcie");
  await frames();
}

test("zamknięcie bez zmian: bez pytania", async () => {
  const win = await loadApp();
  await openOne(win);
  eq(await requestClose(win), false);
  eq(win.__mock.asked.length, 0);
});

test("niewyeksportowane zmiany: pytanie; Anuluj wstrzymuje zamknięcie", async () => {
  const win = await loadApp();
  await openOne(win);
  [...win.document.querySelectorAll("#au-fx button")].find((b) => /Ciszej/.test(b.textContent)).click();
  await frames();
  win.__mock.ask = false;
  eq(await requestClose(win), true, "zamknięcie wstrzymane");
  eq(win.__mock.asked.length, 1);
  ok(/wywiad-2s\.wav/.test(win.__mock.asked[0]), win.__mock.asked[0]);
  win.__mock.ask = true;
  eq(await requestClose(win), false, "potwierdzone – okno się zamyka");
});

test("trwające nagranie też wymaga potwierdzenia", async () => {
  const win = await loadApp();
  win.CutCut.activate("audio");
  click(win, "#au-record-big");
  await waitFor(() => /Nagrywanie/.test($(win, "#au-rec-state").textContent), 5000, "start nagrywania");
  await sleep(300);
  win.__mock.ask = false;
  eq(await requestClose(win), true);
  ok(/nagr/i.test(win.__mock.asked[0] ?? ""), win.__mock.asked[0]);
  click(win, "#au-rec-cancel");
});
