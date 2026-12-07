/*
 * Tłumaczenia interfejsu (polski / angielski).
 *
 * Kluczem jest polski tekst, tak jak w kodzie – brak tłumaczenia oznacza po prostu tekst polski.
 *   tr("Zapisz")                   → "Save"
 *   tr`Wczytywanie ${i} z ${n}…`   → klucz "Wczytywanie {} z {}…", wartości wstawiane w kolejności;
 *                                    tłumaczenie może je przestawić: "{1} … {0}".
 * Statyczny HTML (index.html) tłumaczy translateDom() przy starcie.
 * Język zmienia się po ponownym wczytaniu okna (setLang + reload).
 */
import EN from "./lang/en.js";

const KEY = "cutcut.lang";
export const LANGS = [
  { id: "pl", label: "Polski" },
  { id: "en", label: "English" },
];

function detect() {
  try {
    const saved = localStorage.getItem(KEY);
    if (LANGS.some((l) => l.id === saved)) return saved;
  } catch {}
  return /^pl\b/i.test(navigator.language || "") ? "pl" : "en";
}

export const lang = detect();
const dict = lang === "en" ? EN : null;

/** Locale do toLocaleString() i separator dziesiętny ("2,5" / "2.5"). */
export const locale = lang === "pl" ? "pl-PL" : "en-US";
export const decimal = (v) => (lang === "pl" ? String(v).replace(".", ",") : String(v));

function fill(text, vals) {
  let next = 0;
  return text.replace(/\{(\d*)\}/g, (_, i) => {
    const v = vals[i === "" ? next++ : Number(i)];
    return v === undefined ? "" : String(v);
  });
}

/** Tłumaczy tekst: tr("…", ...wartości) albo jako szablon tr`…${x}…`. */
export function tr(text, ...vals) {
  const key = Array.isArray(text) && text.raw ? text.join("{}") : String(text);
  let out = key;
  if (dict) {
    out = dict[key];
    if (out === undefined) {
      out = key;
      if (!missing.has(key)) {
        missing.add(key);
        console.warn("[i18n] brak tłumaczenia:", key);
      }
    }
  }
  return vals.length || /\{\d*\}/.test(out) ? fill(out, vals) : out;
}
const missing = new Set();

/** Tłumaczy statyczne teksty i atrybuty (title, aria-label, placeholder, data-empty) pod root. */
export function translateDom(root = document.body) {
  if (!dict) return;
  const tr = (s) => {
    const core = s.trim();
    if (!core || !(core in dict)) return s;
    return s.replace(core, dict[core]);
  };
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest("script, style")) continue;
    const v = tr(n.nodeValue);
    if (v !== n.nodeValue) n.nodeValue = v;
  }
  for (const attr of ["title", "aria-label", "placeholder", "data-empty"]) {
    for (const el of root.querySelectorAll(`[${attr}]`)) el.setAttribute(attr, tr(el.getAttribute(attr)));
  }
}

/** Zapisuje wybór języka; zmiana działa po ponownym wczytaniu okna. */
export function setLang(id) {
  try {
    localStorage.setItem(KEY, id);
  } catch {}
}

/* Dla app.js (zwykły skrypt). */
window.CutCutI18n = { lang, LANGS, setLang, tr, locale, decimal };
document.documentElement.lang = lang;
translateDom();
window.__TAURI__?.core?.invoke("set_language", { lang }).catch(() => {});
