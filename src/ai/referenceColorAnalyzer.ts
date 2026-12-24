import type {
  CubeLut,
  GradingState,
  PaletteSwatch,
  ReferenceAnalysisResult,
} from "../types/camera";
import { createDefaultGradingState } from "../imaging/colorGradingPipeline";
import { buildProceduralLut } from "../imaging/lutParser";

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function rgbToHex(r: number, g: number, b: number): string {
  const to = (v: number) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

function rgbToHue(r: number, g: number, b: number): number {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  if (d < 1e-4) return 0;
  let h = 0;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return (h * 60 + 360) % 360;
}

/**
 * Deterministic k-means palette extraction (100% local, zero cloud upload).
 */
export function extractPalette(
  samples: Array<[number, number, number]>,
  k = 6
): PaletteSwatch[] {
  if (samples.length === 0) return [];
  const step = Math.max(1, Math.floor(samples.length / k));
  const centers: Array<[number, number, number]> = [];
  for (let i = 0; i < k; i++) {
    const s = samples[Math.min(samples.length - 1, i * step)];
    centers.push([s[0], s[1], s[2]]);
  }

  let counts = new Array(k).fill(0);
  for (let iter = 0; iter < 8; iter++) {
    const sums = Array.from({ length: k }, () => [0, 0, 0]);
    counts = new Array(k).fill(0);

    for (let i = 0; i < samples.length; i++) {
      const [r, g, b] = samples[i];
      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        const dr = r - centers[c][0];
        const dg = g - centers[c][1];
        const db = b - centers[c][2];
        const dist = dr * dr + dg * dg + db * db;
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      }
      sums[best][0] += r;
      sums[best][1] += g;
      sums[best][2] += b;
      counts[best]++;
    }

    for (let c = 0; c < k; c++) {
      if (counts[c] > 0) {
        centers[c] = [
          sums[c][0] / counts[c],
          sums[c][1] / counts[c],
          sums[c][2] / counts[c],
        ];
      }
    }
  }

  const total = samples.length;
  return centers
    .map((rgb, i) => ({
      hex: rgbToHex(rgb[0], rgb[1], rgb[2]),
      rgb: [Math.round(rgb[0]), Math.round(rgb[1]), Math.round(rgb[2])] as [number, number, number],
      weight: counts[i] / total,
    }))
    .filter((s) => s.weight > 0.01)
    .sort((a, b) => b.weight - a.weight);
}

/**
 * Analyzes a reference image entirely on-device and builds a suggested grading state.
 */
export function analyzeReferenceImage(
  source: HTMLImageElement | HTMLCanvasElement,
  skinToneProtection = 0.6
): ReferenceAnalysisResult {
  const maxDim = 160;
  const sw = source instanceof HTMLImageElement ? source.naturalWidth || source.width : source.width;
  const sh = source instanceof HTMLImageElement ? source.naturalHeight || source.height : source.height;
  const scale = Math.min(1, maxDim / Math.max(sw, sh, 1));
  const w = Math.max(8, Math.round(sw * scale));
  const h = Math.max(8, Math.round(sh * scale));

  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas context unavailable.");
  ctx.drawImage(source, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  const samples: Array<[number, number, number]> = [];
  const lumas: number[] = [];
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumSat = 0;
  let shR = 0, shG = 0, shB = 0, shCount = 0;
  let hiR = 0, hiG = 0, hiB = 0, hiCount = 0;
  let skinPixels = 0;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (i % 16 === 0) samples.push([r, g, b]);

    const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    lumas.push(y);
    sumR += r;
    sumG += g;
    sumB += b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    sumSat += maxC > 0 ? (maxC - minC) / maxC : 0;

    if (y < 0.28) {
      shR += r; shG += g; shB += b; shCount++;
    } else if (y > 0.7) {
      hiR += r; hiG += g; hiB += b; hiCount++;
    }

    // Simple skin-hue proxy check
    if (r > 95 && g > 40 && b > 20 && r > g && r > b && Math.abs(r - g) > 15) {
      const hDeg = rgbToHue(r, g, b);
      if (hDeg >= 8 && hDeg <= 42) skinPixels++;
    }
  }

  lumas.sort((a, b) => a - b);
  const p = (q: number) => lumas[Math.min(lumas.length - 1, Math.floor(lumas.length * q))] ?? 0.5;
  const shadowLuma = p(0.1);
  const midtoneLuma = p(0.5);
  const highlightLuma = p(0.9);
  const contrastSpread = highlightLuma - shadowLuma;

  const n = data.length / 4;
  const avgR = sumR / n;
  const avgG = sumG / n;
  const avgB = sumB / n;
  const avgL = (avgR + avgG + avgB) / 3 || 1;
  const avgSat = sumSat / n;

  // White balance shift relative to neutral
  const rawTemp = ((avgR - avgB) / avgL) * 42;
  const rawTint = (((avgR + avgB) * 0.5 - avgG) / avgL) * 35;

  // Dampen shifts to protect skin tones
  const protectFactor = 1 - skinToneProtection * 0.45;
  const temp = Math.round(clamp(rawTemp * protectFactor, -55, 55));
  const tint = Math.round(clamp(rawTint * protectFactor, -40, 40));

  const shBiasHue =
    shCount > 10 ? rgbToHue(shR / shCount, shG / shCount, shB / shCount) : 210;
  const hiBiasHue =
    hiCount > 10 ? rgbToHue(hiR / hiCount, hiG / hiCount, hiB / hiCount) : 40;

  const grading: GradingState = createDefaultGradingState();
  grading.exposure = Number(clamp((midtoneLuma - 0.46) * 1.4, -0.9, 0.9).toFixed(2));
  grading.contrast = Math.round(clamp((contrastSpread - 0.62) * 85, -35, 45));
  grading.blacks = Math.round(clamp((shadowLuma - 0.1) * 90, -25, 30));
  grading.whites = Math.round(clamp((highlightLuma - 0.85) * 90, -25, 30));
  grading.temperature = temp;
  grading.tint = tint;
  grading.saturation = Math.round(clamp((avgSat - 0.34) * 90, -45, 38));
  grading.vibrance = Math.round(clamp((avgSat - 0.3) * 55, -20, 32));
  grading.splitShadowHue = Math.round(shBiasHue);
  grading.splitShadowSat = Math.round(clamp(shCount > 20 ? 18 * protectFactor : 0, 0, 32));
  grading.splitHighlightHue = Math.round(hiBiasHue);
  grading.splitHighlightSat = Math.round(clamp(hiCount > 20 ? 18 * protectFactor : 0, 0, 32));

  const skinRatio = skinPixels / Math.max(1, n);
  const skinToneRisk: "low" | "moderate" | "high" =
    skinRatio > 0.18 ? "high" : skinRatio > 0.06 ? "moderate" : "low";

  return {
    palette: extractPalette(samples, 6),
    meanLuminance: lumas.reduce((a, b) => a + b, 0) / Math.max(1, lumas.length),
    shadowLuma,
    midtoneLuma,
    highlightLuma,
    contrastSpread,
    avgSaturation: avgSat,
    whiteBalanceShift: { temp, tint },
    suggestedGrading: grading,
    skinToneRisk,
  };
}

/**
 * Generates an approximate 3D .cube LUT directly from a ReferenceAnalysisResult.
 */
export function buildLutFromReferenceAnalysis(
  name: string,
  analysis: ReferenceAnalysisResult,
  strength = 1
): CubeLut {
  const g = analysis.suggestedGrading;
  const s = clamp(strength, 0, 1.5);
  const tempShift = (g.temperature / 100) * 0.12 * s;
  const tintShift = (g.tint / 100) * 0.08 * s;
  const contrastAmt = 1 + (g.contrast / 100) * 0.75 * s;
  const satMult = 1 + (g.saturation / 100) * 0.75 * s;
  const lift = Math.max(-0.04, Math.min(0.08, (g.blacks / 100) * 0.15 * s));

  const radSh = (g.splitShadowHue * Math.PI) / 180;
  const radHi = (g.splitHighlightHue * Math.PI) / 180;
  const shAmt = (g.splitShadowSat / 100) * 0.16 * s;
  const hiAmt = (g.splitHighlightSat / 100) * 0.16 * s;

  return buildProceduralLut(
    `ref-lut-${Date.now()}`,
    name,
    "Approximate 3D LUT matched locally from reference image.",
    17,
    (r, gr, b) => {
      let rr = r + tempShift + tintShift * 0.4;
      let gg = gr - tintShift * 0.7;
      let bb = b - tempShift + tintShift * 0.4;

      rr = (rr - 0.5) * contrastAmt + 0.5 + lift * (1 - r);
      gg = (gg - 0.5) * contrastAmt + 0.5 + lift * (1 - gr);
      bb = (bb - 0.5) * contrastAmt + 0.5 + lift * (1 - b);

      const luma = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
      const shW = Math.pow(1 - Math.max(0, Math.min(1, luma)), 1.6);
      const hiW = Math.pow(Math.max(0, Math.min(1, luma)), 1.4);

      rr += Math.cos(radSh) * shAmt * shW + Math.cos(radHi) * hiAmt * hiW;
      gg += Math.cos(radSh - 2.094) * shAmt * shW + Math.cos(radHi - 2.094) * hiAmt * hiW;
      bb += Math.cos(radSh - 4.188) * shAmt * shW + Math.cos(radHi - 4.188) * hiAmt * hiW;

      const m = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
      rr = m + (rr - m) * satMult;
      gg = m + (gg - m) * satMult;
      bb = m + (bb - m) * satMult;

      return [rr, gg, bb];
    }
  );
}
