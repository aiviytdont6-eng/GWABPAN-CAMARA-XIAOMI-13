import type { CubeLut, CurvePoint, GradingState } from "../types/camera";
import { sampleCubeLut } from "./lutParser";

export function createDefaultGradingState(): GradingState {
  return {
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    temperature: 0,
    tint: 0,
    saturation: 0,
    vibrance: 0,
    sharpen: 0,
    vignette: 0,
    grain: 0,
    splitShadowHue: 210,
    splitShadowSat: 0,
    splitHighlightHue: 40,
    splitHighlightSat: 0,
    splitBalance: 0,
    wheels: {
      shadows: { h: 0, s: 0, l: 0 },
      midtones: { h: 0, s: 0, l: 0 },
      highlights: { h: 0, s: 0, l: 0 },
    },
    curve: {
      master: [
        { x: 0, y: 0 },
        { x: 0.5, y: 0.5 },
        { x: 1, y: 1 },
      ],
      r: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      g: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      b: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
    },
    lutId: null,
    lutIntensity: 100,
    lutEnabled: true,
    masks: [],
    transform: {
      rotate90: 0,
      straighten: 0,
      flipH: false,
      flipV: false,
      cropAspect: "free",
    },
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function hslToRgbUnit(hDeg: number): [number, number, number] {
  const h = ((hDeg % 360) + 360) % 360;
  const x = 1 - Math.abs(((h / 60) % 2) - 1);
  if (h < 60) return [1, x, 0];
  if (h < 120) return [x, 1, 0];
  if (h < 180) return [0, 1, x];
  if (h < 240) return [0, x, 1];
  if (h < 300) return [x, 0, 1];
  return [1, 0, x];
}

/**
 * Builds a 256-entry LUT from curve control points using monotonic cubic interpolation.
 */
export function buildCurveLut256(points: CurvePoint[]): Float32Array {
  const out = new Float32Array(256);
  const sorted = [...points].sort((a, b) => a.x - b.x);
  if (sorted.length < 2) {
    for (let i = 0; i < 256; i++) out[i] = i / 255;
    return out;
  }

  const n = sorted.length;
  const xs = sorted.map((p) => p.x);
  const ys = sorted.map((p) => p.y);
  const ds: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    ds.push((ys[i + 1] - ys[i]) / Math.max(1e-5, xs[i + 1] - xs[i]));
  }
  const ms: number[] = new Array(n).fill(0);
  ms[0] = ds[0];
  ms[n - 1] = ds[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (ds[i - 1] * ds[i] <= 0) {
      ms[i] = 0;
    } else {
      ms[i] = (ds[i - 1] + ds[i]) / 2;
    }
  }
  // Fritsch-Carlson monotonicity clamp
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(ds[i]) < 1e-6) {
      ms[i] = 0;
      ms[i + 1] = 0;
    } else {
      const a = ms[i] / ds[i];
      const b = ms[i + 1] / ds[i];
      const s = a * a + b * b;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
        ms[i] = t * a * ds[i];
        ms[i + 1] = t * b * ds[i];
      }
    }
  }

  let seg = 0;
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    if (x <= xs[0]) {
      out[i] = clamp01(ys[0]);
      continue;
    }
    if (x >= xs[n - 1]) {
      out[i] = clamp01(ys[n - 1]);
      continue;
    }
    while (seg < n - 2 && x > xs[seg + 1]) seg++;
    const h = Math.max(1e-5, xs[seg + 1] - xs[seg]);
    const t = (x - xs[seg]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    out[i] = clamp01(h00 * ys[seg] + h10 * h * ms[seg] + h01 * ys[seg + 1] + h11 * h * ms[seg + 1]);
  }
  return out;
}

function isIdentityCurve(points: CurvePoint[]): boolean {
  return points.every((p) => Math.abs(p.x - p.y) < 0.004);
}

/**
 * Computes transformed canvas from source image/canvas respecting rotate90, straighten, flip, and cropAspect.
 */
export function renderTransformedCanvas(
  source: HTMLImageElement | HTMLCanvasElement,
  transform: GradingState["transform"],
  maxDimension?: number
): HTMLCanvasElement {
  const sw = source instanceof HTMLImageElement ? source.naturalWidth || source.width : source.width;
  const sh = source instanceof HTMLImageElement ? source.naturalHeight || source.height : source.height;

  const isOddRot = transform.rotate90 % 2 === 1;
  let rw = isOddRot ? sh : sw;
  let rh = isOddRot ? sw : sh;

  // Crop aspect
  let cropW = rw;
  let cropH = rh;
  if (transform.cropAspect !== "free") {
    const map: Record<string, number> = {
      "4:3": 4 / 3,
      "16:9": 16 / 9,
      "1:1": 1,
      "3:2": 3 / 2,
    };
    const targetRatio = map[transform.cropAspect];
    if (targetRatio) {
      const current = rw / rh;
      if (current > targetRatio) {
        cropW = Math.round(rh * targetRatio);
      } else {
        cropH = Math.round(rw / targetRatio);
      }
    }
  }

  let outW = cropW;
  let outH = cropH;
  if (maxDimension && Math.max(outW, outH) > maxDimension) {
    const scale = maxDimension / Math.max(outW, outH);
    outW = Math.max(1, Math.round(outW * scale));
    outH = Math.max(1, Math.round(outH * scale));
  }

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return canvas;

  const scaleToOut = outW / cropW;
  const angleRad = ((transform.rotate90 * 90 + transform.straighten) * Math.PI) / 180;
  // Mild zoom-in during straighten to avoid blank corner wedges
  const extraZoom =
    Math.abs(transform.straighten) > 0.05
      ? 1 + Math.abs(Math.sin((transform.straighten * Math.PI) / 180)) * 0.45
      : 1;

  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.scale(
    (transform.flipH ? -1 : 1) * extraZoom * scaleToOut,
    (transform.flipV ? -1 : 1) * extraZoom * scaleToOut
  );
  ctx.rotate(angleRad);
  ctx.drawImage(source, -sw / 2, -sh / 2, sw, sh);
  ctx.restore();

  return canvas;
}

/**
 * Full high-quality non-destructive grading pipeline operating on ImageData.
 */
export function applyGradingToCanvas(
  sourceCanvas: HTMLCanvasElement,
  grading: GradingState,
  activeLut: CubeLut | null
): HTMLCanvasElement {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  const sCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const oCtx = out.getContext("2d", { willReadFrequently: true });
  if (!sCtx || !oCtx) return out;

  const img = sCtx.getImageData(0, 0, w, h);
  const d = img.data;

  const evMult = Math.pow(2, grading.exposure);
  const contrastFactor = 1 + grading.contrast / 100;
  const hiAdj = grading.highlights / 100;
  const shAdj = grading.shadows / 100;
  const whiteAdj = grading.whites / 100;
  const blackAdj = grading.blacks / 100;
  const temp = grading.temperature / 100;
  const tint = grading.tint / 100;
  const satMult = 1 + grading.saturation / 100;
  const vibAmt = grading.vibrance / 100;
  const vignetteAmt = grading.vignette / 100;
  const grainAmt = grading.grain / 100;

  const useMasterCurve = !isIdentityCurve(grading.curve.master);
  const useRCurve = !isIdentityCurve(grading.curve.r);
  const useGCurve = !isIdentityCurve(grading.curve.g);
  const useBCurve = !isIdentityCurve(grading.curve.b);
  const mCurve = useMasterCurve ? buildCurveLut256(grading.curve.master) : null;
  const rCurve = useRCurve ? buildCurveLut256(grading.curve.r) : null;
  const gCurve = useGCurve ? buildCurveLut256(grading.curve.g) : null;
  const bCurve = useBCurve ? buildCurveLut256(grading.curve.b) : null;

  const shRgb = hslToRgbUnit(grading.splitShadowHue);
  const hiRgb = hslToRgbUnit(grading.splitHighlightHue);
  const shSat = (grading.splitShadowSat / 100) * 0.28;
  const hiSat = (grading.splitHighlightSat / 100) * 0.28;
  const splitBal = grading.splitBalance / 200; // -0.5..0.5

  const wShRgb = hslToRgbUnit(grading.wheels.shadows.h);
  const wMidRgb = hslToRgbUnit(grading.wheels.midtones.h);
  const wHiRgb = hslToRgbUnit(grading.wheels.highlights.h);
  const wShS = grading.wheels.shadows.s * 0.25;
  const wMidS = grading.wheels.midtones.s * 0.22;
  const wHiS = grading.wheels.highlights.s * 0.25;
  const wShL = grading.wheels.shadows.l * 0.3;
  const wMidL = grading.wheels.midtones.l * 0.3;
  const wHiL = grading.wheels.highlights.l * 0.3;

  const useLut = Boolean(activeLut && grading.lutEnabled && grading.lutIntensity > 0);
  const lutMix = grading.lutIntensity / 100;
  const activeMasks = grading.masks.filter((m) => m.enabled);

  // Deterministic pseudo-random helper for film grain
  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 4294967296 - 0.5) * 2;
  };

  for (let y = 0; y < h; y++) {
    const ny = y / Math.max(1, h - 1);
    for (let x = 0; x < w; x++) {
      const nx = x / Math.max(1, w - 1);
      const idx = (y * w + x) * 4;

      let r = d[idx] / 255;
      let g = d[idx + 1] / 255;
      let b = d[idx + 2] / 255;

      // Exposure
      r *= evMult;
      g *= evMult;
      b *= evMult;

      // White balance temperature & tint
      if (temp !== 0 || tint !== 0) {
        r += temp * 0.14 + tint * 0.04;
        g -= tint * 0.08;
        b -= temp * 0.14 - tint * 0.04;
      }

      // Compute luminance before tone shaping
      let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;

      // Highlights / Shadows / Whites / Blacks
      const shadowW = Math.pow(1 - clamp01(luma), 1.8);
      const hiW = Math.pow(clamp01(luma), 1.8);
      const blackW = Math.pow(1 - clamp01(luma), 3.0);
      const whiteW = Math.pow(clamp01(luma), 3.0);
      const toneDelta =
        shAdj * 0.36 * shadowW +
        hiAdj * 0.36 * hiW +
        blackAdj * 0.28 * blackW +
        whiteAdj * 0.28 * whiteW;
      r += toneDelta;
      g += toneDelta;
      b += toneDelta;

      // Contrast around mid-gray
      if (grading.contrast !== 0) {
        r = (r - 0.5) * contrastFactor + 0.5;
        g = (g - 0.5) * contrastFactor + 0.5;
        b = (b - 0.5) * contrastFactor + 0.5;
      }

      // Color wheels (shadows / midtones / highlights)
      if (wShS > 0 || wMidS > 0 || wHiS > 0 || wShL !== 0 || wMidL !== 0 || wHiL !== 0) {
        luma = clamp01(0.2126 * r + 0.7152 * g + 0.0722 * b);
        const mSh = Math.pow(1 - luma, 2.0);
        const mHi = Math.pow(luma, 2.0);
        const mMid = Math.max(0, 1 - Math.abs(luma - 0.5) * 2.2);
        r += (wShRgb[0] - 0.5) * wShS * mSh + (wMidRgb[0] - 0.5) * wMidS * mMid + (wHiRgb[0] - 0.5) * wHiS * mHi;
        g += (wShRgb[1] - 0.5) * wShS * mSh + (wMidRgb[1] - 0.5) * wMidS * mMid + (wHiRgb[1] - 0.5) * wHiS * mHi;
        b += (wShRgb[2] - 0.5) * wShS * mSh + (wMidRgb[2] - 0.5) * wMidS * mMid + (wHiRgb[2] - 0.5) * wHiS * mHi;
        const lOff = wShL * mSh + wMidL * mMid + wHiL * mHi;
        r += lOff;
        g += lOff;
        b += lOff;
      }

      // Split toning
      if (shSat > 0 || hiSat > 0) {
        const pivot = clamp01(0.5 + splitBal);
        luma = clamp01(0.2126 * r + 0.7152 * g + 0.0722 * b);
        const sW = luma < pivot ? 1 - luma / Math.max(0.05, pivot) : 0;
        const hW = luma > pivot ? (luma - pivot) / Math.max(0.05, 1 - pivot) : 0;
        r += (shRgb[0] - 0.5) * shSat * sW + (hiRgb[0] - 0.5) * hiSat * hW;
        g += (shRgb[1] - 0.5) * shSat * sW + (hiRgb[1] - 0.5) * hiSat * hW;
        b += (shRgb[2] - 0.5) * shSat * sW + (hiRgb[2] - 0.5) * hiSat * hW;
      }

      // Clamp before curves & LUT
      r = clamp01(r);
      g = clamp01(g);
      b = clamp01(b);

      // RGB & Master Tone Curves
      if (mCurve) {
        r = mCurve[Math.round(r * 255)];
        g = mCurve[Math.round(g * 255)];
        b = mCurve[Math.round(b * 255)];
      }
      if (rCurve) r = rCurve[Math.round(r * 255)];
      if (gCurve) g = gCurve[Math.round(g * 255)];
      if (bCurve) b = bCurve[Math.round(b * 255)];

      // Selective masks (linear / radial gradients)
      for (let m = 0; m < activeMasks.length; m++) {
        const mask = activeMasks[m];
        let weight = 0;
        if (mask.type === "radial") {
          const dx = nx - mask.x;
          const dy = (ny - mask.y) * (h / Math.max(1, w));
          const dist = Math.sqrt(dx * dx + dy * dy);
          const outer = Math.max(0.02, mask.radius + mask.feather * 0.5);
          const inner = Math.max(0, mask.radius - mask.feather * 0.5);
          if (dist <= inner) weight = 1;
          else if (dist >= outer) weight = 0;
          else weight = 1 - (dist - inner) / Math.max(0.001, outer - inner);
        } else {
          const rad = (mask.angle * Math.PI) / 180;
          const proj = (nx - mask.x) * Math.cos(rad) + (ny - mask.y) * Math.sin(rad);
          const f = Math.max(0.02, mask.feather * 0.6);
          weight = clamp01(0.5 + proj / f);
        }
        if (mask.invert) weight = 1 - weight;
        if (weight > 0.001) {
          if (mask.exposure !== 0) {
            const mult = Math.pow(2, mask.exposure * weight);
            r *= mult;
            g *= mult;
            b *= mult;
          }
          if (mask.contrast !== 0) {
            const cf = 1 + (mask.contrast / 100) * weight;
            r = (r - 0.5) * cf + 0.5;
            g = (g - 0.5) * cf + 0.5;
            b = (b - 0.5) * cf + 0.5;
          }
          if (mask.saturation !== 0) {
            const ml = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            const ms = 1 + (mask.saturation / 100) * weight;
            r = ml + (r - ml) * ms;
            g = ml + (g - ml) * ms;
            b = ml + (b - ml) * ms;
          }
        }
      }

      r = clamp01(r);
      g = clamp01(g);
      b = clamp01(b);

      // Vibrance + Saturation
      if (grading.saturation !== 0 || vibAmt !== 0) {
        const yL = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const curSat = maxC - minC;
        const vibFactor = vibAmt * (1 - curSat);
        const finalSat = Math.max(0, satMult + vibFactor);
        r = yL + (r - yL) * finalSat;
        g = yL + (g - yL) * finalSat;
        b = yL + (b - yL) * finalSat;
      }

      r = clamp01(r);
      g = clamp01(g);
      b = clamp01(b);

      // 3D LUT application
      if (useLut && activeLut) {
        const [lr, lg, lb] = sampleCubeLut(activeLut, r, g, b);
        r = r * (1 - lutMix) + lr * lutMix;
        g = g * (1 - lutMix) + lg * lutMix;
        b = b * (1 - lutMix) + lb * lutMix;
      }

      // Vignette
      if (vignetteAmt > 0) {
        const dx = (nx - 0.5) * 2;
        const dy = (ny - 0.5) * 2;
        const dist2 = dx * dx + dy * dy;
        const vig = 1 - clamp01((dist2 - 0.35) / 1.45) * vignetteAmt * 0.85;
        r *= vig;
        g *= vig;
        b *= vig;
      }

      // Film grain
      if (grainAmt > 0) {
        const gn = nextRand() * grainAmt * 0.085;
        r += gn;
        g += gn;
        b += gn;
      }

      d[idx] = Math.round(clamp01(r) * 255);
      d[idx + 1] = Math.round(clamp01(g) * 255);
      d[idx + 2] = Math.round(clamp01(b) * 255);
    }
  }

  // Optional 3x3 unsharp kernel sharpen
  if (grading.sharpen > 0) {
    const amt = (grading.sharpen / 100) * 1.1;
    const copy = new Uint8ClampedArray(d);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          const center = copy[i + c];
          const avg =
            (copy[((y - 1) * w + x) * 4 + c] +
              copy[((y + 1) * w + x) * 4 + c] +
              copy[(y * w + (x - 1)) * 4 + c] +
              copy[(y * w + (x + 1)) * 4 + c]) *
            0.25;
          d[i + c] = Math.max(0, Math.min(255, Math.round(center + (center - avg) * amt * 2.2)));
        }
      }
    }
  }

  oCtx.putImageData(img, 0, 0);
  return out;
}

export interface HistogramData {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  luma: Uint32Array;
  highlightClipPct: number;
  shadowClipPct: number;
}

export function computeHistogram(data: Uint8ClampedArray): HistogramData {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);
  let hiClip = 0;
  let shClip = 0;
  const total = data.length / 4;

  for (let i = 0; i < data.length; i += 4) {
    const rv = data[i];
    const gv = data[i + 1];
    const bv = data[i + 2];
    const y = Math.min(255, Math.round(0.2126 * rv + 0.7152 * gv + 0.0722 * bv));
    r[rv]++;
    g[gv]++;
    b[bv]++;
    luma[y]++;
    if (rv >= 252 || gv >= 252 || bv >= 252) hiClip++;
    if (rv <= 3 && gv <= 3 && bv <= 3) shClip++;
  }

  return {
    r,
    g,
    b,
    luma,
    highlightClipPct: total ? (hiClip / total) * 100 : 0,
    shadowClipPct: total ? (shClip / total) * 100 : 0,
  };
}

/**
 * Estimates image sharpness via Laplacian variance (used for burst best-frame ranking).
 */
export function computeSharpnessScore(canvas: HTMLCanvasElement): number {
  const w = Math.min(320, canvas.width);
  const h = Math.max(1, Math.round((canvas.height / Math.max(1, canvas.width)) * w));
  const tmp = document.createElement("canvas");
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext("2d", { willReadFrequently: true });
  if (!ctx) return 0;
  ctx.drawImage(canvas, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  }
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const lap =
        gray[idx - w] + gray[idx + w] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (!count) return 0;
  const mean = sum / count;
  return sumSq / count - mean * mean;
}

/**
 * Averages multiple frames (with optional median-like outlier rejection) for Astro / low-light noise reduction.
 */
export async function stackFramesAverage(
  sources: (HTMLCanvasElement | HTMLImageElement | ImageBitmap)[],
  mode: "mean" | "lighten" | "sigma" = "mean"
): Promise<HTMLCanvasElement> {
  if (sources.length === 0) throw new Error("No frames supplied for stacking.");
  const getDim = (s: HTMLCanvasElement | HTMLImageElement | ImageBitmap) =>
    s instanceof HTMLImageElement
      ? { w: s.naturalWidth || s.width, h: s.naturalHeight || s.height }
      : { w: s.width, h: s.height };

  const base = getDim(sources[0]);
  const w = Math.min(2048, base.w);
  const h = Math.max(1, Math.round((base.h / Math.max(1, base.w)) * w));

  const work = document.createElement("canvas");
  work.width = w;
  work.height = h;
  const wCtx = work.getContext("2d", { willReadFrequently: true });
  if (!wCtx) throw new Error("2D canvas unavailable.");

  const frames: Uint8ClampedArray[] = [];
  for (const s of sources) {
    wCtx.clearRect(0, 0, w, h);
    wCtx.drawImage(s, 0, 0, w, h);
    frames.push(new Uint8ClampedArray(wCtx.getImageData(0, 0, w, h).data));
  }

  const outImg = wCtx.createImageData(w, h);
  const out = outImg.data;
  const n = frames.length;

  for (let i = 0; i < out.length; i += 4) {
    if (mode === "lighten") {
      let mr = 0;
      let mg = 0;
      let mb = 0;
      for (let f = 0; f < n; f++) {
        if (frames[f][i] > mr) mr = frames[f][i];
        if (frames[f][i + 1] > mg) mg = frames[f][i + 1];
        if (frames[f][i + 2] > mb) mb = frames[f][i + 2];
      }
      out[i] = mr;
      out[i + 1] = mg;
      out[i + 2] = mb;
      out[i + 3] = 255;
    } else if (mode === "sigma" && n >= 3) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        let sq = 0;
        for (let f = 0; f < n; f++) {
          const v = frames[f][i + c];
          sum += v;
          sq += v * v;
        }
        const mean = sum / n;
        const std = Math.sqrt(Math.max(0, sq / n - mean * mean));
        let kSum = 0;
        let kCnt = 0;
        for (let f = 0; f < n; f++) {
          const v = frames[f][i + c];
          if (Math.abs(v - mean) <= Math.max(12, std * 1.6)) {
            kSum += v;
            kCnt++;
          }
        }
        out[i + c] = Math.round(kCnt > 0 ? kSum / kCnt : mean);
      }
      out[i + 3] = 255;
    } else {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let f = 0; f < n; f++) {
        sr += frames[f][i];
        sg += frames[f][i + 1];
        sb += frames[f][i + 2];
      }
      out[i] = Math.round(sr / n);
      out[i + 1] = Math.round(sg / n);
      out[i + 2] = Math.round(sb / n);
      out[i + 3] = 255;
    }
  }

  wCtx.putImageData(outImg, 0, 0);
  return work;
}

/**
 * Generates a real mathematical ColorChecker calibration chart + grayscale wedge
 * for testing LUTs and color grading without needing a webcam or external image URL.
 */
export function createCalibrationChartCanvas(width = 1200, height = 800): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d");
  if (!ctx) return c;

  ctx.fillStyle = "#161618";
  ctx.fillRect(0, 0, width, height);

  const patches = [
    // Natural & skin tones row
    "#735244", "#c29682", "#627a9d", "#576c43", "#8580b1", "#67bdaa",
    // Primaries & chromatic row
    "#d67e2c", "#505ba6", "#c15a63", "#5e3c6c", "#9dbc40", "#e0a32e",
    // Deep saturated row
    "#383d96", "#469449", "#af363c", "#e7c71f", "#bb5695", "#0885a1",
    // Neutral ramp
    "#f3f3f2", "#c8c8c8", "#a0a0a0", "#7a7a79", "#555555", "#343434",
  ];

  const pad = Math.round(width * 0.06);
  const gap = Math.round(width * 0.018);
  const cols = 6;
  const rows = 4;
  const chartH = Math.round(height * 0.66);
  const cellW = (width - pad * 2 - gap * (cols - 1)) / cols;
  const cellH = (chartH - pad - gap * (rows - 1)) / rows;

  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      ctx.fillStyle = patches[r * cols + col];
      const px = pad + col * (cellW + gap);
      const py = pad + r * (cellH + gap);
      ctx.fillRect(px, py, cellW, cellH);
    }
  }

  // Smooth luminance + hue calibration bar at bottom
  const barY = chartH + Math.round(height * 0.045);
  const barH = Math.round(height * 0.09);
  const grad = ctx.createLinearGradient(pad, 0, width - pad, 0);
  grad.addColorStop(0, "#050505");
  grad.addColorStop(0.5, "#808080");
  grad.addColorStop(1, "#fbfbfb");
  ctx.fillStyle = grad;
  ctx.fillRect(pad, barY, width - pad * 2, barH);

  const hueY = barY + barH + Math.round(height * 0.03);
  const hueH = Math.round(height * 0.075);
  const hueGrad = ctx.createLinearGradient(pad, 0, width - pad, 0);
  hueGrad.addColorStop(0, "#ff2a2a");
  hueGrad.addColorStop(0.17, "#f7c733");
  hueGrad.addColorStop(0.33, "#3bd16f");
  hueGrad.addColorStop(0.5, "#23b7d9");
  hueGrad.addColorStop(0.67, "#3b5bff");
  hueGrad.addColorStop(0.83, "#d645b8");
  hueGrad.addColorStop(1, "#ff2a2a");
  ctx.fillStyle = hueGrad;
  ctx.fillRect(pad, hueY, width - pad * 2, hueH);

  ctx.fillStyle = "rgba(255,255,255,0.65)";
  ctx.font = `500 ${Math.round(height * 0.022)}px "JetBrains Mono", monospace`;
  ctx.fillText("ABHI 24-PATCH COLOR & TONE REFERENCE", pad, height - Math.round(height * 0.022));

  return c;
}
