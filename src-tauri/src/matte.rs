//! Dopracowanie maski z modelu AI.
//!
//! 1. **Szybki filtr prowadzony** (He i in., kolorowy wariant): maska z sieci ma 1024 px i
//!    rozmytą krawędź; filtr dociąga ją do prawdziwych krawędzi zdjęcia w pełnej rozdzielczości.
//! 2. **Estymacja koloru pierwszego planu** („blur fusion”, Forte i Pitié 2021): piksele na
//!    półprzezroczystej krawędzi zawierają domieszkę starego tła – to ona daje jasną poświatę.
//!    Odzyskujemy czysty kolor obiektu i zapisujemy go w miejsce zmieszanego.
//!
//! Ciężkie obliczenia idą w zmniejszonej rozdzielczości roboczej (≤ WORK px), a wynik jest
//! składany w pełnej rozdzielczości piksel po pikselu – pamięć nie rośnie z rozmiarem zdjęcia.

use image::{imageops, imageops::FilterType, ImageBuffer, Luma, RgbImage};
use rayon::prelude::*;

/// Dłuższy bok obrazu roboczego.
const WORK: u32 = 1536;

/// Płaszczyzna wartości f32 (jeden kanał).
#[derive(Clone)]
struct Plane {
    w: usize,
    h: usize,
    d: Vec<f32>,
}

impl Plane {
    fn new(w: usize, h: usize) -> Self {
        Self { w, h, d: vec![0.0; w * h] }
    }

    /// Średnia w kwadratowym oknie (2r+1)², przycinanym na brzegach. Koszt O(N) niezależnie od r.
    fn blur(&self, r: usize) -> Plane {
        let (w, h) = (self.w, self.h);
        let mut tmp = vec![0f32; w * h];
        tmp.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
            let src = &self.d[y * w..(y + 1) * w];
            let mut pre = Vec::with_capacity(w + 1);
            let mut acc = 0f64;
            pre.push(0.0);
            for &v in src {
                acc += v as f64;
                pre.push(acc);
            }
            for (x, out) in row.iter_mut().enumerate() {
                let (a, b) = (x.saturating_sub(r), (x + r + 1).min(w));
                *out = ((pre[b] - pre[a]) / (b - a) as f64) as f32;
            }
        });
        // Pionowo: sumy prefiksowe kolumn, potem każdy wiersz wyniku niezależnie.
        let mut pre = vec![0f64; (h + 1) * w];
        for y in 0..h {
            let (prev, next) = pre.split_at_mut((y + 1) * w);
            let prev = &prev[y * w..];
            for x in 0..w {
                next[x] = prev[x] + tmp[y * w + x] as f64;
            }
        }
        let mut d = vec![0f32; w * h];
        d.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
            let (a, b) = (y.saturating_sub(r), (y + r + 1).min(h));
            let n = (b - a) as f64;
            for (x, out) in row.iter_mut().enumerate() {
                *out = ((pre[b * w + x] - pre[a * w + x]) / n) as f32;
            }
        });
        Plane { w, h, d }
    }


    fn zip(&self, o: &Plane, f: impl Fn(f32, f32) -> f32 + Sync) -> Plane {
        Plane {
            w: self.w,
            h: self.h,
            d: self.d.par_iter().zip(&o.d).map(|(&a, &b)| f(a, b)).collect(),
        }
    }

    /// Próbkowanie dwuliniowe we współrzędnych tej płaszczyzny.
    #[inline]
    fn sample(&self, x: f32, y: f32) -> f32 {
        let x = x.clamp(0.0, (self.w - 1) as f32);
        let y = y.clamp(0.0, (self.h - 1) as f32);
        let (x0, y0) = (x as usize, y as usize);
        let (x1, y1) = ((x0 + 1).min(self.w - 1), (y0 + 1).min(self.h - 1));
        let (fx, fy) = (x - x0 as f32, y - y0 as f32);
        let at = |xx: usize, yy: usize| self.d[yy * self.w + xx];
        let top = at(x0, y0) + (at(x1, y0) - at(x0, y0)) * fx;
        let bot = at(x0, y1) + (at(x1, y1) - at(x0, y1)) * fx;
        top + (bot - top) * fy
    }
}

/// Kolorowy filtr prowadzony. Zwraca uśrednione współczynniki (a_r, a_g, a_b, b):
/// wynik = a·I + b, liczony potem w dowolnej rozdzielczości.
fn guided_coefficients(img: &[Plane; 3], p: &Plane, r: usize, eps: f32) -> [Plane; 4] {
    let m: Vec<Plane> = img.par_iter().map(|c| c.blur(r)).collect();
    let mp = p.blur(r);
    let ip: Vec<Plane> = img.par_iter().map(|c| c.zip(p, |a, b| a * b).blur(r)).collect();
    let pairs = [(0, 0), (0, 1), (0, 2), (1, 1), (1, 2), (2, 2)];
    let corr: Vec<Plane> = pairs
        .par_iter()
        .map(|&(i, j)| img[i].zip(&img[j], |a, b| a * b).blur(r))
        .collect();

    let n = p.d.len();
    let mut a = [Plane::new(p.w, p.h), Plane::new(p.w, p.h), Plane::new(p.w, p.h)];
    let mut b = Plane::new(p.w, p.h);
    let [ar, ag, ab] = &mut a;
    ar.d.par_iter_mut()
        .zip(ag.d.par_iter_mut())
        .zip(ab.d.par_iter_mut())
        .zip(b.d.par_iter_mut())
        .enumerate()
        .for_each(|(k, (((ar, ag), ab), bb))| {
            debug_assert!(k < n);
            let mu = [m[0].d[k], m[1].d[k], m[2].d[k]];
            let cov = [
                ip[0].d[k] - mu[0] * mp.d[k],
                ip[1].d[k] - mu[1] * mp.d[k],
                ip[2].d[k] - mu[2] * mp.d[k],
            ];
            // Macierz kowariancji kolorów + eps·I.
            let s = |q: usize, i: usize, j: usize| corr[q].d[k] - mu[i] * mu[j];
            let (rr, rg, rb, gg, gb, bbv) =
                (s(0, 0, 0) + eps, s(1, 0, 1), s(2, 0, 2), s(3, 1, 1) + eps, s(4, 1, 2), s(5, 2, 2) + eps);
            // Odwrotność symetrycznej 3×3.
            let i00 = gg * bbv - gb * gb;
            let i01 = gb * rb - rg * bbv;
            let i02 = rg * gb - gg * rb;
            let i11 = rr * bbv - rb * rb;
            let i12 = rb * rg - rr * gb;
            let i22 = rr * gg - rg * rg;
            let det = rr * i00 + rg * i01 + rb * i02;
            let inv = 1.0 / det;
            let a0 = (i00 * cov[0] + i01 * cov[1] + i02 * cov[2]) * inv;
            let a1 = (i01 * cov[0] + i11 * cov[1] + i12 * cov[2]) * inv;
            let a2 = (i02 * cov[0] + i12 * cov[1] + i22 * cov[2]) * inv;
            *ar = a0;
            *ag = a1;
            *ab = a2;
            *bb = mp.d[k] - a0 * mu[0] - a1 * mu[1] - a2 * mu[2];
        });
    let [ar, ag, ab] = a;
    let mut out: Vec<Plane> = [ar, ag, ab, b].par_iter().map(|c| c.blur(r)).collect();
    let b = out.pop().unwrap();
    let ab = out.pop().unwrap();
    let ag = out.pop().unwrap();
    let ar = out.pop().unwrap();
    [ar, ag, ab, b]
}

/// Jeden krok „blur fusion”: zwraca (F, rozmyte F, rozmyte B) dla danego promienia.
fn blur_fusion(
    img: &[Plane; 3],
    f: &[Plane; 3],
    b: &[Plane; 3],
    alpha: &Plane,
    r: usize,
) -> ([Plane; 3], [Plane; 3], [Plane; 3]) {
    let ba = alpha.blur(r);
    let one = |c: usize| -> (Plane, Plane, Plane) {
        let bf = f[c].zip(alpha, |v, a| v * a).blur(r).zip(&ba, |v, a| v / (a + 1e-5));
        let bb = b[c].zip(alpha, |v, a| v * (1.0 - a)).blur(r).zip(&ba, |v, a| v / (1.0 - a + 1e-5));
        let mut out = Plane::new(alpha.w, alpha.h);
        out.d.par_iter_mut().enumerate().for_each(|(k, o)| {
            let a = alpha.d[k];
            *o = (bf.d[k] + a * (img[c].d[k] - a * bf.d[k] - (1.0 - a) * bb.d[k])).clamp(0.0, 1.0);
        });
        (out, bf, bb)
    };
    let res: Vec<(Plane, Plane, Plane)> = (0..3).into_par_iter().map(one).collect();
    let mut it = res.into_iter();
    let (f0, bf0, bb0) = it.next().unwrap();
    let (f1, bf1, bb1) = it.next().unwrap();
    let (f2, bf2, bb2) = it.next().unwrap();
    ([f0, f1, f2], [bf0, bf1, bf2], [bb0, bb1, bb2])
}

/// Dopracowuje maskę i odzyskuje kolory krawędzi.
///
/// `mask` – wynik sieci (mw×mh, 0..1). Zwraca (alfa w×h, RGB w×h×3).
pub fn refine(rgba: &[u8], w: u32, h: u32, mask: &[f32], mw: u32, mh: u32) -> (Vec<u8>, Vec<u8>) {
    // --- obraz roboczy ---
    let k = (WORK as f32 / w.max(h) as f32).min(1.0);
    let (lw, lh) = (((w as f32 * k).round() as u32).max(1), ((h as f32 * k).round() as u32).max(1));
    let rgb = RgbImage::from_fn(w, h, |x, y| {
        let i = ((y * w + x) * 4) as usize;
        image::Rgb([rgba[i], rgba[i + 1], rgba[i + 2]])
    });
    let small = if (lw, lh) == (w, h) { rgb } else { imageops::resize(&rgb, lw, lh, FilterType::Triangle) };
    let (lwu, lhu) = (lw as usize, lh as usize);
    let img: [Plane; 3] = std::array::from_fn(|c| Plane {
        w: lwu,
        h: lhu,
        d: small.pixels().map(|p| p[c] as f32 / 255.0).collect(),
    });
    let raw: ImageBuffer<Luma<f32>, Vec<f32>> =
        ImageBuffer::from_raw(mw, mh, mask.to_vec()).expect("rozmiar maski");
    let p = Plane { w: lwu, h: lhu, d: imageops::resize(&raw, lw, lh, FilterType::Triangle).into_raw() };

    // --- filtr prowadzony ---
    // Promień ~ szerokość rozmycia krawędzi maski po przeskalowaniu z rozdzielczości sieci.
    let r = ((lw.max(lh) as f32 / mw.max(mh) as f32) * 4.0).round().max(3.0) as usize;
    let coef = guided_coefficients(&img, &p, r, 1e-3);
    let mut alpha = Plane::new(lwu, lhu);
    alpha.d.par_iter_mut().enumerate().for_each(|(k, a)| {
        let v = coef[0].d[k] * img[0].d[k] + coef[1].d[k] * img[1].d[k] + coef[2].d[k] * img[2].d[k] + coef[3].d[k];
        *a = tighten(v);
    });

    // --- kolor pierwszego planu ---
    let big = ((lw.max(lh) as f32 / 1536.0) * 90.0).round().max(16.0) as usize;
    let (f1, _, b1) = blur_fusion(&img, &img, &img, &alpha, big);
    let (_, fb, bb) = blur_fusion(&img, &f1, &b1, &alpha, 6);

    // --- złożenie w pełnej rozdzielczości ---
    let (wu, hu) = (w as usize, h as usize);
    let (sx, sy) = (lw as f32 / w as f32, lh as f32 / h as f32);
    let mut out_a = vec![0u8; wu * hu];
    let mut out_rgb = vec![0u8; wu * hu * 3];
    out_a
        .par_chunks_mut(wu)
        .zip(out_rgb.par_chunks_mut(wu * 3))
        .enumerate()
        .for_each(|(y, (arow, crow))| {
            let ly = (y as f32 + 0.5) * sy - 0.5;
            for x in 0..wu {
                let lx = (x as f32 + 0.5) * sx - 0.5;
                let i = (y * wu + x) * 4;
                let px = [rgba[i] as f32 / 255.0, rgba[i + 1] as f32 / 255.0, rgba[i + 2] as f32 / 255.0];
                let a = tighten(
                    coef[0].sample(lx, ly) * px[0]
                        + coef[1].sample(lx, ly) * px[1]
                        + coef[2].sample(lx, ly) * px[2]
                        + coef[3].sample(lx, ly),
                );
                arow[x] = (a * 255.0).round() as u8;
                for c in 0..3 {
                    let v = if a <= 0.0 || a >= 1.0 {
                        px[c]
                    } else {
                        let f = fb[c].sample(lx, ly);
                        let b = bb[c].sample(lx, ly);
                        (f + a * (px[c] - a * f - (1.0 - a) * b)).clamp(0.0, 1.0)
                    };
                    crow[x * 3 + c] = (v * 255.0).round() as u8;
                }
            }
        });
    (out_a, out_rgb)
}

/// Odcina resztkową mgiełkę przy 0 i 1 – czyste tło i pełny obiekt.
#[inline]
fn tighten(v: f32) -> f32 {
    ((v - 0.04) / 0.92).clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blur_is_local_average() {
        let mut p = Plane::new(5, 1);
        p.d = vec![0.0, 0.0, 3.0, 0.0, 0.0];
        let b = p.blur(1);
        assert_eq!(b.d, vec![0.0, 1.0, 1.0, 1.0, 0.0]);
        let mut q = Plane::new(3, 3);
        q.d = vec![1.0; 9];
        assert!(q.blur(5).d.iter().all(|&v| (v - 1.0).abs() < 1e-6));
    }

    /// Czerwony krąg na białym tle z miękką krawędzią: na krawędzi kolor ma wrócić do czerwieni
    /// (bez różowej poświaty), a maska ma dociągnąć do ostrej krawędzi obrazu.
    #[test]
    fn removes_halo_and_sharpens_edge() {
        let (w, h, side) = (400u32, 400u32, 100u32);
        let (cx, cy, r) = (200.0f32, 200.0f32, 120.0f32);
        let mut rgba = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let d = ((x as f32 - cx).powi(2) + (y as f32 - cy).powi(2)).sqrt();
                let a = (r + 1.5 - d).clamp(0.0, 3.0) / 3.0; // 3-pikselowa miękka krawędź
                let mix = |f: f32, b: f32| (f * a + b * (1.0 - a)).round() as u8;
                rgba.extend_from_slice(&[mix(220.0, 255.0), mix(20.0, 255.0), mix(30.0, 255.0), 255]);
            }
        }
        // Maska z „sieci”: niska rozdzielczość i mocno rozmyta krawędź.
        let mask: Vec<f32> = (0..side * side)
            .map(|i| {
                let (x, y) = ((i % side) as f32 * 4.0 + 2.0, (i / side) as f32 * 4.0 + 2.0);
                let d = ((x - cx).powi(2) + (y - cy).powi(2)).sqrt();
                ((r + 5.0 - d) / 10.0).clamp(0.0, 1.0)
            })
            .collect();
        let (alpha, rgb) = refine(&rgba, w, h, &mask, side, side);
        let at = |x: u32, y: u32| alpha[(y * w + x) as usize];
        assert_eq!(at(200, 200), 255);
        assert_eq!(at(5, 5), 0);
        // 4 px na zewnątrz krawędzi: zgrubna maska ≈ 0,1–0,2, po dopracowaniu ma być tło.
        assert!(at(200 + 124, 200) < 15, "poza krawędzią: {}", at(324, 200));
        assert!(at(200 + 116, 200) > 240, "wewnątrz: {}", at(316, 200));
        // Piksel na samej krawędzi: zielony i niebieski bliskie czerwieni obiektu, nie bieli.
        let edge = (200 * w + 200 + 120) as usize;
        let (a, g) = (alpha[edge], rgb[edge * 3 + 1]);
        assert!(a > 0 && a < 255, "krawędź powinna być półprzezroczysta: {a}");
        assert!(g < 90, "kolor krawędzi wciąż zmieszany z tłem: g={g}");
    }
}
