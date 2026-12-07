// Tłumaczenia: tr(), angielski interfejs, okno „O programie”, przełącznik języka.
import { test, eq, ok } from "./runner.js";
import { loadApp, waitFor, click, frames } from "./app-frame.js";
import { tr } from "/src/i18n.js";

const $ = (win, s) => win.document.querySelector(s);
const PL = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;
// Nazwisko autora zostaje po polsku w obu językach.
const ALLOWED = ["Mateusz Wódkowski"];

/** Teksty i podpowiedzi (title, aria-label) z polskimi znakami – także z ukrytych paneli. */
function polishLeftovers(doc) {
  const bad = new Set();
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement.closest("script, style, textarea")) continue;
    const s = n.nodeValue.trim();
    if (PL.test(s) && !ALLOWED.includes(s)) bad.add(s);
  }
  for (const el of doc.querySelectorAll("[title], [aria-label], [placeholder], [data-empty]")) {
    for (const a of ["title", "aria-label", "placeholder", "data-empty"]) {
      const s = el.getAttribute(a);
      if (s && PL.test(s)) bad.add(`${a}: ${s}`);
    }
  }
  return [...bad];
}

test("tr: szablon wstawia wartości, brak tłumaczenia = tekst polski", () => {
  eq(tr`Wczytywanie ${2} z ${5}…`, "Wczytywanie 2 z 5…");
  eq(tr("Tekst bez tłumaczenia"), "Tekst bez tłumaczenia");
  eq(tr("Plik „{}” jest użyty", "a.mp4"), "Plik „a.mp4” jest użyty");
});

test("angielski: ekran startowy i zakładki", async () => {
  const win = await loadApp({ lang: "en" });
  eq(win.document.documentElement.lang, "en");
  eq($(win, "#welcome-title").textContent, "What do you want to edit?");
  eq([...win.document.querySelectorAll(".tab span")].map((s) => s.textContent), ["Video", "Photos", "Audio"]);
  ok($(win, '.lang-btn[data-lang="en"]').classList.contains("active"), "EN aktywny");
  ok(!$(win, '.lang-btn[data-lang="pl"]').classList.contains("active"), "PL nieaktywny");
  win.CutCut.activate("photo");
  eq($(win, "#status-ws").textContent, "Photos");
});

test("angielski: żadnych polskich napisów we wszystkich obszarach", async () => {
  const win = await loadApp({ lang: "en" });
  for (const ws of ["video", "photo", "audio"]) {
    win.CutCut.activate(ws);
    await frames();
  }
  const left = polishLeftovers(win.document);
  eq(left, [], "polskie teksty");
});

test("O programie: autorzy i wsparcie", async () => {
  const win = await loadApp();
  click(win, "#about-btn");
  const dlg = $(win, "#about-dlg");
  ok(dlg.open, "okno otwarte");
  const text = dlg.textContent;
  ok(text.includes("Mateusz Wódkowski") && text.includes("pomysł"), "autor pomysłu");
  ok(text.includes("Claude") && text.includes("programowanie, design"), "Claude");
  ok(text.includes("coffee.to/czako"), "link wsparcia");
  click(win, "#about-close");
  ok(!dlg.open, "okno zamknięte");
});

test("O programie po angielsku", async () => {
  const win = await loadApp({ lang: "en" });
  click(win, "#about-btn");
  const text = $(win, "#about-dlg").textContent;
  ok(text.includes("idea") && text.includes("programming, design"), text);
  ok(text.includes("Support the project"), "wsparcie");
});

test("serce i „Postaw kawę” otwierają stronę wsparcia przez Rust", async () => {
  const win = await loadApp();
  click(win, "#support-btn");
  click(win, "#about-btn");
  click(win, "#about-coffee");
  await waitFor(() => win.__mock.calls.filter((c) => c.cmd === "open_support_page").length === 2, 3000, "2 wywołania");
  // Interfejs nie przekazuje adresu – Rust otwiera tylko stały URL.
  ok(win.__mock.calls.filter((c) => c.cmd === "open_support_page").every((c) => !c.args), "bez argumentów");
});

test("zmiana języka czeka na zgodę strażników (niezapisane zmiany)", async () => {
  const win = await loadApp();
  let asked = null;
  win.CutCut.onBeforeClose(async (reason) => {
    asked = reason;
    return false; // użytkownik anulował
  });
  click(win, '.lang-btn[data-lang="en"]');
  await waitFor(() => asked, 3000, "pytanie strażnika");
  eq(asked, "reload");
  await frames();
  eq(localStorage.getItem("cutcut.lang"), "pl", "język bez zmian");
});
