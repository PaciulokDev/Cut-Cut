// Renderer WebGL2: cała obróbka (geometria, korekty, filtr, winieta)
// odbywa się w jednym przebiegu shadera – podgląd działa w czasie rzeczywistym,
// a eksport używa dokładnie tego samego kodu w pełnej rozdzielczości.

import { tr } from "../i18n.js";
import { toMat3 } from "./geometry.js";

const VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;

uniform sampler2D u_tex;
uniform vec2 u_texSize;
uniform mat3 u_fragToBase;
uniform mat3 u_fragToS;
uniform vec4 u_crop;
uniform bool u_clip;
uniform bool u_bypass;
uniform bool u_checker;
uniform bool u_premul;
uniform float u_dpr;
uniform float u_bright, u_contrast, u_gamma, u_sat, u_sharp;
uniform mat3 u_fm;
uniform vec3 u_fo;
uniform float u_fstr, u_vig;

out vec4 outColor;

vec3 adjust(vec3 c) {
  // Jasność: krzywa potęgowa – rozjaśnia/przyciemnia bez przepalania.
  if (u_bright > 0.0) c = 1.0 - pow(1.0 - c, vec3(1.0 + u_bright));
  else if (u_bright < 0.0) c = pow(c, vec3(1.0 - u_bright));
  // Kontrast wokół szarości 50%.
  float k = u_contrast >= 0.0 ? 1.0 + u_contrast * 1.5 : 1.0 + u_contrast * 0.9;
  c = clamp((c - 0.5) * k + 0.5, 0.0, 1.0);
  // Gamma.
  c = pow(c, vec3(1.0 / u_gamma));
  // Nasycenie.
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = clamp(mix(vec3(l), c, 1.0 + u_sat), 0.0, 1.0);
  // Filtr (macierz koloru) z regulowaną siłą.
  vec3 f = clamp(u_fm * c + u_fo, 0.0, 1.0);
  return mix(c, f, u_fstr);
}

void main() {
  vec2 fc = gl_FragCoord.xy;
  vec2 s = (u_fragToS * vec3(fc, 1.0)).xy;
  vec2 b = (u_fragToBase * vec3(fc, 1.0)).xy;
  vec2 uv = b / u_texSize;
  vec2 t = 1.0 / u_texSize;

  // Próbkowanie przed rozgałęzieniami (poprawne pochodne dla mipmap).
  vec4 c = texture(u_tex, uv);
  vec3 nb = texture(u_tex, uv + vec2(t.x, 0.0)).rgb + texture(u_tex, uv - vec2(t.x, 0.0)).rgb
          + texture(u_tex, uv + vec2(0.0, t.y)).rgb + texture(u_tex, uv - vec2(0.0, t.y)).rgb;

  bool inside = all(greaterThanEqual(b, vec2(0.0))) && all(lessThanEqual(b, u_texSize));
  bool inCrop = s.x >= u_crop.x && s.y >= u_crop.y
             && s.x <= u_crop.x + u_crop.z && s.y <= u_crop.y + u_crop.w;
  if (!inside || (u_clip && !inCrop)) {
    outColor = vec4(0.0);
    return;
  }

  if (!u_bypass) {
    // Ostrość: maska wyostrzająca na sąsiednich pikselach.
    c.rgb = clamp(c.rgb + u_sharp * (c.rgb - nb * 0.25), 0.0, 1.0);
    c.rgb = adjust(c.rgb);
    vec2 v = (s - (u_crop.xy + u_crop.zw * 0.5)) / (u_crop.zw * 0.5);
    c.rgb *= 1.0 - u_vig * smoothstep(0.35, 1.45, length(v));
  }

  if (u_checker) {
    // Szachownica pod przezroczystymi pikselami (tylko podgląd).
    vec2 cell = floor(fc / (8.0 * u_dpr));
    vec3 bg = mix(vec3(0.21), vec3(0.16), mod(cell.x + cell.y, 2.0));
    outColor = vec4(mix(bg, c.rgb, c.a), 1.0);
  } else {
    outColor = u_premul ? vec4(c.rgb * c.a, c.a) : c;
  }
}`;

const UNIFORMS = [
  "u_tex", "u_texSize", "u_fragToBase", "u_fragToS", "u_crop", "u_clip", "u_bypass",
  "u_checker", "u_premul", "u_dpr", "u_bright", "u_contrast", "u_gamma", "u_sat",
  "u_sharp", "u_fm", "u_fo", "u_fstr", "u_vig",
];

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
  return sh;
}

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) throw new Error(tr("WebGL2 jest niedostępny."));
    this.gl = gl;
    this.canvas = canvas;
    this.maxSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    this.prog = prog;
    this.loc = Object.fromEntries(UNIFORMS.map((n) => [n, gl.getUniformLocation(prog, n)]));
    this.vao = gl.createVertexArray();
    this.tex = null;
    this.size = [0, 0];
  }

  /** Wgrywa obraz { w, h, data: RGBA } jako teksturę z mipmapami. */
  setImage(img) {
    const gl = this.gl;
    if (this.tex) gl.deleteTexture(this.tex);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    const levels = 1 + Math.floor(Math.log2(Math.max(img.w, img.h)));
    gl.texStorage2D(gl.TEXTURE_2D, levels, gl.RGBA8, img.w, img.h);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, img.w, img.h, gl.RGBA, gl.UNSIGNED_BYTE, img.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.size = [img.w, img.h];
  }

  /** Aktualizuje fragment tekstury po edycji pikseli (korektor, usuwanie tła). */
  updateRegion(img, x, y, w, h) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, img.w);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, img.data);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  _draw(u, w, h) {
    const gl = this.gl, L = this.loc;
    gl.viewport(0, 0, w, h);
    gl.useProgram(this.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(L.u_tex, 0);
    gl.uniform2f(L.u_texSize, this.size[0], this.size[1]);
    gl.uniformMatrix3fv(L.u_fragToBase, false, toMat3(u.fragToBase));
    gl.uniformMatrix3fv(L.u_fragToS, false, toMat3(u.fragToS));
    gl.uniform4f(L.u_crop, u.crop.x, u.crop.y, u.crop.w, u.crop.h);
    gl.uniform1i(L.u_clip, u.clip ? 1 : 0);
    gl.uniform1i(L.u_bypass, u.bypass ? 1 : 0);
    gl.uniform1i(L.u_checker, u.checker ? 1 : 0);
    gl.uniform1i(L.u_premul, u.premul ? 1 : 0);
    gl.uniform1f(L.u_dpr, u.dpr ?? 1);
    gl.uniform1f(L.u_bright, u.bright);
    gl.uniform1f(L.u_contrast, u.contrast);
    gl.uniform1f(L.u_gamma, u.gamma);
    gl.uniform1f(L.u_sat, u.sat);
    gl.uniform1f(L.u_sharp, u.sharp);
    const m = u.fm;
    gl.uniformMatrix3fv(L.u_fm, false, new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]));
    gl.uniform3f(L.u_fo, u.fo[0], u.fo[1], u.fo[2]);
    gl.uniform1f(L.u_fstr, u.fstr);
    gl.uniform1f(L.u_vig, u.vig);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Rysuje podgląd na płótnie. */
  draw(u) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (this.tex && u) this._draw(u, this.canvas.width, this.canvas.height);
  }

  /**
   * Renderuje do bufora poza ekranem i zwraca piksele RGBA (wiersze od góry,
   * kanał alfa nieprzemnożony). Używane do eksportu i miniatur filtrów.
   */
  read(w, h, u) {
    if (w > this.maxSize || h > this.maxSize) {
      throw new Error(tr`Maksymalny rozmiar to ${this.maxSize} px na bok.`);
    }
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this._draw({ ...u, checker: false, premul: false }, w, h);
    const out = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    gl.deleteTexture(tex);
    return out;
  }
}
