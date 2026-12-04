// Odtwarzacz podglądu: dwa „decki” <video> na zmianę (bieżący i następny klip),
// dźwięk przez Web Audio (głośność do 200 %, wyciszenia), zegar osi z performance.now().
//
// Deck z klipem „a” gra; drugi czeka na początku następnego klipu (pauza), gdy do jego
// startu zostało < 2 s – cięcie jest wtedy płynne. W przejściu grają oba decki.

import * as M from "./model.js";
import { assetUrl } from "./io.js";
import { isIdentity, colorKey, lutData } from "./color.js";

const PREP_AHEAD = 2;
const DRIFT = 0.08;
const LUT_N = 33;
const EDGE_COLOR = { black: [0, 0, 0], white: [1, 1, 1] };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Mnożnik wyciszenia na początku/końcu elementu (tl – czas od początku, len – długość). */
function envelope(tl, len, fadeIn, fadeOut) {
  let g = 1;
  if (fadeIn > 0) g = Math.min(g, tl / fadeIn);
  if (fadeOut > 0) g = Math.min(g, (len - tl) / fadeOut);
  return clamp01(g);
}

/** Wygaszenie początku i końca filmu: { color, amount } (amount 0 = brak). */
export function edgeAt(p, t) {
  const D = M.duration(p);
  let amount = 0, color = [0, 0, 0];
  const { intro, outro } = p;
  if (intro.type !== "none" && intro.duration > 0 && t < intro.duration) {
    amount = 1 - t / intro.duration;
    color = EDGE_COLOR[intro.type];
  }
  if (outro.type !== "none" && outro.duration > 0 && t > D - outro.duration) {
    const a = (t - (D - outro.duration)) / outro.duration;
    if (a > amount) {
      amount = a;
      color = EDGE_COLOR[outro.type];
    }
  }
  return { color, amount: clamp01(amount) };
}

/** Czeka na metadane (dopiero wtedy currentTime działa). */
function metadata(el) {
  if (el.readyState >= 1 || el.error || !el.src) return Promise.resolve();
  return new Promise((resolve) => {
    const fin = () => {
      clearTimeout(timer);
      el.removeEventListener("loadedmetadata", fin);
      el.removeEventListener("error", fin);
      resolve();
    };
    el.addEventListener("loadedmetadata", fin);
    el.addEventListener("error", fin);
    const timer = setTimeout(fin, 3000);
  });
}

/** Czeka, aż element pokaże klatkę po przewinięciu (z limitem czasu – nigdy nie wisi). */
function frameReady(el, target) {
  const ready = () => el.error || (el.readyState >= 2 && !el.seeking &&
    (Math.abs(el.currentTime - target) < 0.05 || el.currentTime >= el.duration - 0.05));
  if (ready()) return Promise.resolve();
  return new Promise((resolve) => {
    const evs = ["seeked", "loadeddata", "canplay", "error"];
    const fin = () => {
      clearTimeout(timer);
      evs.forEach((e) => el.removeEventListener(e, check));
      resolve();
    };
    const check = () => ready() && fin();
    evs.forEach((e) => el.addEventListener(e, check));
    const timer = setTimeout(fin, 3000);
  });
}

export function createPlayer({ compositor, getProject, srcOf = (m) => assetUrl(m.previewPath), drawOverlays, onTime, onEnded }) {
  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.connect(ctx.destination);

  const holder = document.createElement("div");
  holder.style.cssText = "position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none;overflow:hidden";
  document.body.appendChild(holder);

  function media(tag) {
    const el = document.createElement(tag);
    el.crossOrigin = "anonymous";
    el.preload = "auto";
    el.playsInline = true;
    el.preservesPitch = true;
    holder.appendChild(el);
    const gain = ctx.createGain();
    gain.gain.value = 0;
    ctx.createMediaElementSource(el).connect(gain).connect(master);
    return { el, gain, url: null, clipId: null };
  }
  const decks = [media("video"), media("video")];
  const audios = new Map(); // id elementu A1/A2 → { el, gain, url }

  const load = (d, url) => {
    if (d.url === url) return;
    d.url = url;
    d.el.src = url;
  };
  const setRate = (el, r) => el.playbackRate !== r && (el.playbackRate = r);
  const setGain = (d, v) => d.gain.gain.setTargetAtTime(v, ctx.currentTime, 0.01);
  const pauseEl = (el) => !el.paused && el.pause();

  let time = 0, playing = false, t0 = 0, p0 = 0, raf = 0;
  const clock = () => (playing ? t0 + (performance.now() - p0) / 1000 : time);

  /** Klipy potrzebne w chwili t: [{ clip, entry, local, role: "a"|"b"|"prep" }]. */
  function wanted(p, t) {
    const L = M.layout(p), act = M.activeAt(p, t);
    if (!act) return { act, list: [] };
    const entryOf = (clip) => L.find((e) => e.clip === clip);
    const list = [{ clip: act.a.clip, entry: entryOf(act.a.clip), local: act.a.local, role: "a" }];
    if (act.b) list.push({ clip: act.b.clip, entry: entryOf(act.b.clip), local: act.b.local, role: "b" });
    else {
      const next = L[L.indexOf(list[0].entry) + 1];
      if (next && next.start - t < PREP_AHEAD) list.push({ clip: next.clip, entry: next, local: next.clip.in, role: "prep" });
    }
    return { act, list: list.filter((w) => { const m = M.mediaOf(p, w.clip.media); return m && !m.missing; }) };
  }

  /** Przydziela decki: klip zostaje na swoim decku, nowe trafiają na wolne. */
  function assign(p, list) {
    const used = new Set();
    for (const w of list) {
      w.deck = decks.find((d) => d.clipId === w.clip.id && !used.has(d));
      if (w.deck) used.add(w.deck);
    }
    for (const w of list) {
      if (w.deck) continue;
      w.deck = decks.find((d) => !used.has(d));
      used.add(w.deck);
      w.deck.clipId = w.clip.id;
    }
    for (const w of list) {
      load(w.deck, srcOf(M.mediaOf(p, w.clip.media)));
      setRate(w.deck.el, w.clip.speed);
    }
    for (const d of decks) if (!used.has(d)) {
      pauseEl(d.el);
      setGain(d, 0);
      d.clipId = null;
    }
  }

  function clipGain(p, w, t, act) {
    if (w.role === "prep" || w.clip.audioDetached) return 0;
    const len = w.entry.end - w.entry.start;
    let g = w.clip.volume * envelope(t - w.entry.start, len, w.clip.fadeIn, w.clip.fadeOut);
    if (act.b) g *= w.role === "a" ? 1 - act.progress : act.progress;
    return g * (1 - edgeAt(p, t).amount);
  }

  /** Ustawia elementy na chwilę t; przy odtwarzaniu poprawia rozjazd > 80 ms. */
  function apply(p, t, force = false) {
    const { act, list } = wanted(p, t);
    assign(p, list);
    for (const w of list) {
      const el = w.deck.el;
      if (playing && w.role !== "prep") {
        if (force || Math.abs(el.currentTime - w.local) > DRIFT) el.currentTime = w.local;
        if (el.paused) el.play().catch(() => {});
        setGain(w.deck, clipGain(p, w, t, act));
      } else {
        pauseEl(el);
        setGain(w.deck, 0);
        if (!el.seeking && Math.abs(el.currentTime - w.local) > 1 / 240) el.currentTime = w.local;
      }
    }
    applyAudio(p, t, force);
    return list;
  }

  /** Elementy A1/A2: `<audio>` tworzone leniwie, grają tylko w swoim oknie czasu. */
  function applyAudio(p, t, force) {
    const items = [...p.a1, ...p.a2];
    const ids = new Set(items.map((x) => x.id));
    for (const [id, a] of audios) if (!ids.has(id)) {
      a.el.pause();
      a.el.removeAttribute("src");
      a.el.remove();
      a.gain.disconnect();
      audios.delete(id);
    }
    const edge = 1 - edgeAt(p, t).amount;
    for (const item of items) {
      const m = M.mediaOf(p, item.media);
      const len = (item.out - item.in) / item.speed;
      const near = m && !m.missing && t >= item.start - PREP_AHEAD && t < item.start + len;
      let a = audios.get(item.id);
      if (!near) {
        if (a) {
          pauseEl(a.el);
          setGain(a, 0);
        }
        continue;
      }
      if (!a) audios.set(item.id, (a = media("audio")));
      load(a, srcOf(m));
      setRate(a.el, item.speed);
      const inside = t >= item.start;
      const local = inside ? item.in + (t - item.start) * item.speed : item.in;
      if (playing && inside) {
        if (force || Math.abs(a.el.currentTime - local) > DRIFT) a.el.currentTime = local;
        if (a.el.paused) a.el.play().catch(() => {});
        setGain(a, item.volume * envelope(t - item.start, len, item.fadeIn, item.fadeOut) * edge);
      } else {
        pauseEl(a.el);
        setGain(a, 0);
        if (!a.el.seeking && Math.abs(a.el.currentTime - local) > 0.05) a.el.currentTime = local;
      }
    }
  }

  let bypassColor = false;
  function lutFor(c) {
    if (bypassColor || isIdentity(c)) return null;
    const key = colorKey(c);
    if (!compositor.hasLut(key)) compositor.lut(key, lutData(c, LUT_N), LUT_N);
    return key;
  }

  /** Rysuje chwilę t z bieżących decków; gdy klatka nie jest gotowa – zostaje poprzednia. */
  function draw(p, t) {
    const act = M.activeAt(p, t);
    let missing = false;
    const layer = (x) => {
      if (!x) return null;
      const m = M.mediaOf(p, x.clip.media);
      if (!m || m.missing) {
        missing = true;
        return null;
      }
      const d = decks.find((d) => d.clipId === x.clip.id);
      if (!d || d.el.readyState < 2 || !d.el.videoWidth) return undefined;
      return { src: d.el, w: d.el.videoWidth, h: d.el.videoHeight, fit: x.clip.fit, lutKey: lutFor(x.clip.color) };
    };
    const a = layer(act?.a), b = layer(act?.b);
    if (a === undefined || b === undefined) return; // klatka jeszcze się wczytuje
    const frame = { a: a ?? b ?? null, edge: edgeAt(p, t) };
    if (a && b) Object.assign(frame, { b, transition: { type: act.transition, progress: act.progress } });
    compositor.draw(frame);
    drawOverlays?.(t, { missing });
  }

  function tick() {
    raf = 0;
    if (!playing) return;
    const p = getProject(), D = M.duration(p);
    time = Math.min(clock(), D);
    if (time >= D) return finish();
    apply(p, time);
    draw(p, time);
    onTime?.(time);
    raf = requestAnimationFrame(tick);
  }

  function finish() {
    const p = getProject();
    pause();
    time = M.duration(p);
    draw(p, time);
    onTime?.(time);
    onEnded?.();
  }

  /* ---------------------------- Przewijanie ---------------------------- */

  let seekTarget = 0, seekPromise = null;

  async function settle(t) {
    const p = getProject();
    const list = apply(p, t);
    await Promise.all(list.filter((w) => w.role !== "prep").map(async ({ deck: { el }, local }) => {
      await metadata(el);
      if (Math.abs(el.currentTime - local) > 1 / 240) el.currentTime = local;
      await frameReady(el, local);
    }));
  }

  function seek(t) {
    const p = getProject();
    time = Math.min(Math.max(0, t), M.duration(p));
    if (playing) {
      t0 = time;
      p0 = performance.now();
      apply(p, time, true);
      return Promise.resolve();
    }
    seekTarget = time;
    if (!seekPromise) {
      seekPromise = (async () => {
        try {
          let done;
          do {
            done = seekTarget;
            await settle(done);
          } while (done !== seekTarget || playing);
          draw(getProject(), done);
          onTime?.(done);
        } finally {
          seekPromise = null;
        }
      })();
    }
    return seekPromise;
  }

  async function play() {
    const p = getProject(), D = M.duration(p);
    if (playing || D <= 0) return;
    if (time >= D - 1e-3) time = 0;
    ctx.resume().catch(() => {});
    await seek(time);
    if (playing) return;
    playing = true;
    t0 = time;
    p0 = performance.now();
    apply(p, time, true);
    raf = requestAnimationFrame(tick);
  }

  function pause() {
    if (!playing) return;
    time = Math.min(clock(), M.duration(getProject()));
    playing = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    for (const d of decks) {
      pauseEl(d.el);
      setGain(d, 0);
    }
    for (const a of audios.values()) {
      pauseEl(a.el);
      setGain(a, 0);
    }
  }

  return {
    play,
    pause,
    toggle: () => (playing ? pause() : play()),
    seek,
    /** Krok o klatki (fps projektu). */
    step(frames) {
      pause();
      return seek(time + frames / (getProject().canvas.fps || 30));
    },
    get time() {
      return playing ? Math.min(clock(), M.duration(getProject())) : time;
    },
    get playing() {
      return playing;
    },
    /** Po zmianie projektu: dopasowuje decki i przerysowuje. */
    refresh() {
      const p = getProject();
      const used = new Set([...p.v1, ...p.a1, ...p.a2].map((x) => x.color && colorKey(x.color)).filter(Boolean));
      compositor.dropLuts?.(used);
      if (playing) apply(p, this.time, true);
      else return seek(time);
    },
    setMasterVolume(v) {
      master.gain.setTargetAtTime(Math.max(0, v), ctx.currentTime, 0.01);
    },
    decks,
    /** Podgląd bez korekcji kolorów (przycisk „zobacz oryginał”). */
    set bypassColor(v) {
      bypassColor = !!v;
      if (!playing) draw(getProject(), time);
    },
    get bypassColor() {
      return bypassColor;
    },
    destroy() {
      pause();
      for (const d of [...decks, ...audios.values()]) {
        d.el.removeAttribute("src");
        d.el.load();
      }
      holder.remove();
      ctx.close().catch(() => {});
    },
  };
}
