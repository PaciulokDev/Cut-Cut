// Kompozytor podglądu (WebGL2): dopasowanie klipu do płótna, kolory przez LUT 3D,
// przejścia i wygaszenie początku/końca.
//
// Wzory odpowiadają eksportowi (render.rs):
//   fill – scale …:increase + crop środka, fit – scale …:decrease (parzyste) + pad czernią,
//   blur – tło: fill w 1/8 rozdzielczości, boxblur=6:2, powiększone; na nim obraz „fit”,
//   LUT po dopasowaniu (lut3d interp=trilinear ↔ tekstura 3D z filtrowaniem LINEAR),
//   przejścia – funkcje z libavfilter/vf_xfade.c, P = 1 − progress (P = 1 → klip A).
// Współrzędne pikseli: (0, 0) to lewy górny róg, jak w FFmpeg.
import { tr } from "../i18n.js";


const VS = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// Wspólne: próbkowanie źródła w trybie fill / fit.
const COMMON = `#version 300 es
precision highp float;
precision highp sampler3D;
vec2 fillUv(vec2 pc, vec2 canvas, vec2 src) {
  float k = max(canvas.x / src.x, canvas.y / src.y);
  return 0.5 + (pc - canvas * 0.5) / (src * k);
}
// Prostokąt obrazu „fit”: xy – przesunięcie, zw – rozmiar (parzysty, jak force_divisible_by=2).
vec4 fitRect(vec2 canvas, vec2 src) {
  vec2 f;
  if (src.x * canvas.y > canvas.x * src.y) f = vec2(canvas.x, floor(canvas.x * src.y / src.x * 0.5) * 2.0);
  else f = vec2(floor(canvas.y * src.x / src.y * 0.5) * 2.0, canvas.y);
  f = max(f, vec2(2.0));
  return vec4(floor((canvas - f) * 0.5), f);
}
`;

// Przebieg 1 (tło blur): źródło w trybie fill na małej teksturze.
const FS_FILL = COMMON + `
uniform sampler2D uSrc;
uniform vec2 uCanvas, uSrcSize;
out vec4 o;
void main() {
  o = vec4(texture(uSrc, fillUv(gl_FragCoord.xy, uCanvas, uSrcSize)).rgb, 1.0);
}`;

// Przebiegi 2–3: boxblur promień 6, moc 2 = filtr trójkątny 25 próbek (wagi 13 − |k|).
const FS_BLUR = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec2 uDir, uSize;
out vec4 o;
void main() {
  vec3 acc = vec3(0.0);
  for (int k = -12; k <= 12; k++) {
    vec2 uv = (gl_FragCoord.xy + uDir * float(k)) / uSize;
    acc += texture(uTex, uv).rgb * float(13 - abs(k));
  }
  o = vec4(acc / 169.0, 1.0);
}`;

const TRANS_IDS = { none: 0, fade: 1, fadeblack: 2, fadewhite: 3, wipeleft: 4, wiperight: 5, slideleft: 6, slideright: 7, circleopen: 8 };
const FIT_IDS = { fit: 0, fill: 1, blur: 2 };

const FS_COMP = COMMON + `
uniform vec2 uCanvas;
uniform int uHasA, uHasB, uTrans;
uniform float uP;
uniform vec4 uEdge;            // rgb + ilość
uniform sampler2D uSrc0, uSrc1, uBg0, uBg1;
uniform sampler3D uLut0, uLut1;
uniform vec2 uSize0, uSize1;
uniform int uFit0, uFit1, uLutOn0, uLutOn1;
uniform float uLutN0, uLutN1;
out vec4 o;

vec3 layerRaw(sampler2D src, sampler2D bg, vec2 size, int fit, vec2 pc) {
  if (fit == 1) return texture(src, fillUv(pc, uCanvas, size)).rgb;
  vec4 r = fitRect(uCanvas, size);
  vec2 q = (pc - r.xy) / r.zw;
  if (q.x >= 0.0 && q.y >= 0.0 && q.x <= 1.0 && q.y <= 1.0) return texture(src, q).rgb;
  return fit == 2 ? texture(bg, pc / uCanvas).rgb : vec3(0.0);
}
vec3 lut(sampler3D t, float n, vec3 c) {
  return texture(t, clamp(c, 0.0, 1.0) * ((n - 1.0) / n) + 0.5 / n).rgb;
}
// Piksel (środek piksela, od lewego górnego rogu) warstwy A lub B po kolorach.
vec3 layerA(vec2 pc) {
  vec3 c = layerRaw(uSrc0, uBg0, uSize0, uFit0, pc);
  return uLutOn0 == 1 ? lut(uLut0, uLutN0, c) : c;
}
vec3 layerB(vec2 pc) {
  vec3 c = layerRaw(uSrc1, uBg1, uSize1, uFit1, pc);
  return uLutOn1 == 1 ? lut(uLut1, uLutN1, c) : c;
}
float sstep(float e0, float e1, float x) {
  float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
// mix() z xfade: a·m + b·(1 − m).
vec3 xmix(vec3 a, vec3 b, float m) { return a * m + b * (1.0 - m); }

vec3 transition(vec2 pc) {
  float W = uCanvas.x, H = uCanvas.y, P = uP;
  vec2 ix = floor(pc);                 // indeks piksela
  if (uTrans == 1) return xmix(layerA(pc), layerB(pc), P);
  if (uTrans == 2 || uTrans == 3) {
    // Eksport miesza w YUV (zakres TV) z czernią Y=0 / bielą Y=255 – poza zakresem 16..235.
    vec3 bg = uTrans == 2 ? vec3(-16.0 / 219.0) : vec3(1.0 + 20.0 / 219.0);
    vec3 i0 = xmix(layerA(pc), bg, sstep(0.8, 1.0, P));
    vec3 i1 = xmix(bg, layerB(pc), sstep(0.2, 1.0, P));
    return xmix(i0, i1, P);
  }
  if (uTrans == 4) return ix.x > floor(W * P) ? layerB(pc) : layerA(pc);
  if (uTrans == 5) return ix.x > floor(W * (1.0 - P)) ? layerA(pc) : layerB(pc);
  if (uTrans == 6 || uTrans == 7) {
    float z = uTrans == 6 ? -floor(P * W) : floor(P * W);
    float zx = z + ix.x;
    if (zx >= 0.0 && zx < W) return layerB(vec2(zx + 0.5, pc.y));
    float zz = zx < 0.0 ? zx + W : zx - W;
    return layerA(vec2(clamp(zz, 0.0, W - 1.0) + 0.5, pc.y));
  }
  if (uTrans == 8) {
    float z = length(floor(uCanvas * 0.5));
    float d = length(ix - floor(uCanvas * 0.5));
    return xmix(layerA(pc), layerB(pc), sstep(0.0, 1.0, d / z + (P - 0.5) * 3.0));
  }
  return layerA(pc);
}

void main() {
  vec2 pc = vec2(gl_FragCoord.x, uCanvas.y - gl_FragCoord.y);
  vec3 c = vec3(0.0);
  if (uHasA == 1) c = (uHasB == 1 && uTrans > 0) ? transition(pc) : layerA(pc);
  c = clamp(c, 0.0, 1.0);
  c = mix(c, uEdge.rgb, uEdge.a);
  o = vec4(c, 1.0);
}`;

const even = (v) => Math.max(2, Math.floor(v) & ~1);

export function createCompositor(canvas) {
  let gl, progs, srcTex, bgTex, tmpTex, fbo, identity;
  const luts = new Map(); // key → { data, n, tex }
  const C = { lost: false, w: 0, h: 0 };

  function compile(fs) {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
    const loc = new Map();
    return { p, u: (name) => (loc.has(name) ? loc.get(name) : loc.set(name, gl.getUniformLocation(p, name)).get(name)) };
  }

  function tex2d(filter = gl.LINEAR) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    return t;
  }

  function tex3d(data, n) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return t;
  }

  function init() {
    gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error(tr("Brak WebGL2"));
    progs = { fill: compile(FS_FILL), blur: compile(FS_BLUR), comp: compile(FS_COMP) };
    srcTex = [tex2d(), tex2d()];
    bgTex = [tex2d(), tex2d()];
    tmpTex = tex2d();
    fbo = gl.createFramebuffer();
    identity = tex3d(new Uint8Array([0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0, 255, 0, 0, 255, 255, 255, 0, 255, 255, 0, 255, 255, 255, 255, 255, 255, 255]), 2);
    for (const e of luts.values()) e.tex = null;
    gl.bindVertexArray(gl.createVertexArray());
  }

  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    C.lost = true;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    init();
    C.lost = false;
    if (C.w) C.resize(C.w, C.h);
  });

  /** Rozmiar płótna w pikselach (proporcje projektu). */
  C.resize = (w, h) => {
    C.w = Math.max(2, Math.round(w));
    C.h = Math.max(2, Math.round(h));
    canvas.width = C.w;
    canvas.height = C.h;
  };

  /** Tabela LUT (z color.lutData) w pamięci podręcznej pod kluczem `key`. */
  C.lut = (key, data, n) => {
    let e = luts.get(key);
    if (!e) luts.set(key, (e = { data, n, tex: null }));
    if (!e.tex && !C.lost) e.tex = tex3d(e.data, e.n);
    return e.tex;
  };
  C.hasLut = (key) => luts.has(key);
  C.dropLuts = (keep) => {
    for (const [k, e] of luts) if (!keep.has(k)) {
      if (e.tex) gl.deleteTexture(e.tex);
      luts.delete(k);
    }
  };

  function upload(i, src) {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex[i]);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
  }

  function target(tex, w, h) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.viewport(0, 0, w, h);
  }

  /** Tło trybu blur dla warstwy i (źródło już w srcTex[i]). */
  function blurBg(i, L) {
    const w8 = even(C.w / 8), h8 = even(C.h / 8);
    const { fill, blur } = progs;
    target(bgTex[i], w8, h8);
    gl.useProgram(fill.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex[i]);
    gl.uniform1i(fill.u("uSrc"), 0);
    gl.uniform2f(fill.u("uCanvas"), w8, h8);
    gl.uniform2f(fill.u("uSrcSize"), L.w, L.h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(blur.p);
    gl.uniform1i(blur.u("uTex"), 0);
    gl.uniform2f(blur.u("uSize"), w8, h8);
    // Poziomo: bg → tmp, pionowo: tmp → bg.
    target(tmpTex, w8, h8);
    gl.bindTexture(gl.TEXTURE_2D, bgTex[i]);
    gl.uniform2f(blur.u("uDir"), 1, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    target(bgTex[i], w8, h8);
    gl.bindTexture(gl.TEXTURE_2D, tmpTex);
    gl.uniform2f(blur.u("uDir"), 0, 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** frame = { a: Layer|null, b?: Layer, transition?: { type, progress }, edge?: { color, amount } }. */
  let lastFrame = null;
  C.draw = (frame) => {
    if (C.lost || !C.w) return;
    lastFrame = frame;
    const layers = [frame.a, frame.b];
    layers.forEach((L, i) => {
      if (!L?.src) return;
      upload(i, L.src);
      if (L.fit === "blur") blurBg(i, L);
    });

    const { comp } = progs;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, C.w, C.h);
    gl.useProgram(comp.p);
    gl.uniform2f(comp.u("uCanvas"), C.w, C.h);
    const t = frame.transition;
    gl.uniform1i(comp.u("uHasA"), frame.a?.src ? 1 : 0);
    gl.uniform1i(comp.u("uHasB"), frame.b?.src ? 1 : 0);
    gl.uniform1i(comp.u("uTrans"), t ? TRANS_IDS[t.type] ?? 0 : 0);
    gl.uniform1f(comp.u("uP"), t ? 1 - Math.min(1, Math.max(0, t.progress)) : 1);
    const e = frame.edge;
    gl.uniform4f(comp.u("uEdge"), ...(e ? [...e.color, Math.min(1, Math.max(0, e.amount))] : [0, 0, 0, 0]));
    layers.forEach((L, i) => {
      gl.activeTexture(gl.TEXTURE0 + i * 3);
      gl.bindTexture(gl.TEXTURE_2D, srcTex[i]);
      gl.uniform1i(comp.u(`uSrc${i}`), i * 3);
      gl.activeTexture(gl.TEXTURE1 + i * 3);
      gl.bindTexture(gl.TEXTURE_2D, bgTex[i]);
      gl.uniform1i(comp.u(`uBg${i}`), i * 3 + 1);
      const lutE = L?.lutKey != null ? luts.get(L.lutKey) : null;
      if (lutE && !lutE.tex) lutE.tex = tex3d(lutE.data, lutE.n);
      gl.activeTexture(gl.TEXTURE2 + i * 3);
      gl.bindTexture(gl.TEXTURE_3D, lutE?.tex ?? identity);
      gl.uniform1i(comp.u(`uLut${i}`), i * 3 + 2);
      gl.uniform1i(comp.u(`uLutOn${i}`), lutE ? 1 : 0);
      gl.uniform1f(comp.u(`uLutN${i}`), lutE?.n ?? 2);
      gl.uniform2f(comp.u(`uSize${i}`), L?.w || 1, L?.h || 1);
      gl.uniform1i(comp.u(`uFit${i}`), FIT_IDS[L?.fit] ?? 0);
    });
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  /** Piksel płótna (x, y od lewego górnego rogu) – do testów; przerysowuje ostatnią klatkę,
   *  bo bufor płótna jest czyszczony po wyświetleniu. */
  C.readPixel = (x, y) => {
    if (lastFrame) C.draw(lastFrame);
    const px = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(x, C.h - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return [...px];
  };

  /** Cała klatka jako ImageData (wiersze od góry) – test zgodności podglądu z eksportem. */
  C.readImage = () => {
    if (lastFrame) C.draw(lastFrame);
    const w = C.w, h = C.h, buf = new Uint8Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    const out = new ImageData(w, h), row = w * 4;
    for (let y = 0; y < h; y++) out.data.set(buf.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    return out;
  };

  init();
  return C;
}
