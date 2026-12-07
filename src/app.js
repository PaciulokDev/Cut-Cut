"use strict";

/* Tłumaczenia z i18n.js (moduł wczytywany przed tym skryptem). */
const i18n = window.CutCutI18n ?? { lang: "pl", tr: (s) => s, setLang() {} };
const tr = i18n.tr;

/* Obszary robocze w kolejności zakładek. */
const WORKSPACES = [
  { id: "video", label: tr("Wideo") },
  { id: "photo", label: tr("Zdjęcia") },
  { id: "audio", label: tr("Dźwięk") },
];

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const welcome = $("#welcome");
const statusWs = $("#status-ws");
const tabs = $$(".tab");
const panes = $$(".workspace");

let current = null;

/**
 * Aktywuje obszar roboczy. Wszystkie obszary są cały czas w DOM,
 * więc przełączanie jest natychmiastowe i każdy zachowuje swój stan.
 */
function activate(id) {
  if (id === current || !WORKSPACES.some((w) => w.id === id)) return;
  current = id;

  document.body.dataset.ws = id;
  welcome.hidden = true;

  for (const pane of panes) pane.hidden = pane.dataset.ws !== id;
  for (const tab of tabs) {
    const on = tab.dataset.ws === id;
    tab.classList.toggle("active", on);
    tab.setAttribute("aria-selected", String(on));
  }

  statusWs.textContent = WORKSPACES.find((w) => w.id === id).label;
  document.dispatchEvent(new CustomEvent("workspacechange", { detail: id }));
}

/** Krótkie powiadomienie w prawym dolnym rogu. kind: "info" | "error". */
function toast(message, kind = "info") {
  const box = document.getElementById("toasts");
  const item = document.createElement("div");
  item.className = `toast toast-${kind}`;
  item.textContent = message;
  box.appendChild(item);
  const time = Math.max(kind === "error" ? 6000 : 3000, message.length * 55);
  setTimeout(() => item.classList.add("out"), time);
  item.addEventListener("transitionend", () => item.remove());
}

/*
 * Strażnicy zamknięcia okna: async (reason) => true (można zamknąć) | false (zostań).
 * reason: "close" – zamknięcie programu, "reload" – ponowne wczytanie okna (zmiana języka).
 */
const closeGuards = [];

async function runGuards(reason) {
  for (const guard of closeGuards) {
    let ok = true;
    try {
      ok = await guard(reason);
    } catch (err) {
      console.error(err);
    }
    if (!ok) return false;
  }
  return true;
}

/* Wspólne API dla modułów obszarów roboczych. */
window.CutCut = {
  activate,
  toast,
  /** Rejestruje pytanie przed zamknięciem okna (np. o niewyeksportowane zmiany). */
  onBeforeClose(guard) {
    closeGuards.push(guard);
  },
  lang: i18n.lang,
  get current() {
    return current;
  },
};

function cycle(step) {
  const i = WORKSPACES.findIndex((w) => w.id === current);
  const next = i < 0 ? 0 : (i + step + WORKSPACES.length) % WORKSPACES.length;
  activate(WORKSPACES[next].id);
}

/* Kafelki na ekranie startowym i zakładki na górnym pasku. */
document.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-ws]");
  if (btn) activate(btn.dataset.ws);
});

/* Skróty: Ctrl+1/2/3 oraz Ctrl+Tab / Ctrl+Shift+Tab. */
document.addEventListener("keydown", (e) => {
  if (!e.ctrlKey || e.altKey || e.metaKey) return;
  const n = Number(e.key);
  if (n >= 1 && n <= WORKSPACES.length) {
    e.preventDefault();
    activate(WORKSPACES[n - 1].id);
  } else if (e.key === "Tab") {
    e.preventDefault();
    cycle(e.shiftKey ? -1 : 1);
  }
});

/* Wyłączenie domyślnego menu kontekstowego przeglądarki poza polami tekstowymi. */
document.addEventListener("contextmenu", (e) => {
  if (!e.target.closest("input, textarea, [contenteditable]")) e.preventDefault();
});

/* Własne przyciski okna (okno jest bez systemowej ramki). */
(function setupWindowControls() {
  const win = window.__TAURI__?.window?.getCurrentWindow?.();
  if (!win) {
    // Uruchomione poza Tauri (np. podgląd w przeglądarce).
    document.body.classList.add("no-native");
    return;
  }

  const actions = {
    minimize: () => win.minimize(),
    maximize: () => win.toggleMaximize(),
    close: () => win.close(),
  };
  for (const btn of $$(".wc")) {
    btn.addEventListener("click", () => actions[btn.dataset.action]?.());
  }

  // × i Alt+F4 przechodzą tędy; bez preventDefault Tauri niszczy okno (core:window:allow-destroy).
  win.onCloseRequested(async (e) => {
    if (!(await runGuards("close"))) e.preventDefault();
  });

  const syncMaximized = async () => {
    document.body.classList.toggle("maximized", await win.isMaximized());
  };
  syncMaximized();
  win.onResized(syncMaximized);
})();

/* Wybór języka: zapis i ponowne wczytanie okna (projekt wideo ma autozapis). */
(function setupLanguage() {
  const buttons = $$(".lang-btn");
  for (const btn of buttons) {
    const on = btn.dataset.lang === i18n.lang;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-checked", String(on));
    btn.addEventListener("click", async () => {
      if (btn.dataset.lang === i18n.lang) return;
      if (!(await runGuards("reload"))) return;
      i18n.setLang(btn.dataset.lang);
      location.reload();
    });
  }
})();

/* O programie i wsparcie projektu. */
(function setupAbout() {
  const SUPPORT_URL = "https://coffee.to/czako";
  const dlg = $("#about-dlg");
  const invoke = window.__TAURI__?.core?.invoke;

  async function openSupport() {
    if (!invoke) return void window.open(SUPPORT_URL, "_blank", "noopener");
    try {
      await invoke("open_support_page");
    } catch (err) {
      toast(tr`Nie udało się otworzyć przeglądarki: ${err?.message ?? err}`, "error");
    }
  }

  $("#about-btn").addEventListener("click", async () => {
    dlg.showModal();
    const ver = $("#about-ver");
    if (!ver.textContent) {
      const v = await window.__TAURI__?.app?.getVersion?.().catch(() => null);
      if (v) ver.textContent = tr`Wersja ${v}`;
    }
  });
  $("#about-close").addEventListener("click", () => dlg.close());
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close(); // klik w tło
  });
  $("#about-coffee").addEventListener("click", openSupport);
  $("#support-btn").addEventListener("click", openSupport);
})();
