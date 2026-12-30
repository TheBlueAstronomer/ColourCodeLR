/**
 * Deterministic, pure-TypeScript dominant color extraction using
 * neutral/luminance filtering and weighted K-means++ in OKLab space.
 */

import {
  DEFAULT_EXTRACTION_CONFIG,
  type ExtractedSwatch,
  type ExtractionConfig,
  type ToneSample,
} from "../types/contract";
import {
  describeHueDetail,
  getHueName,
  isSkinToneCandidate,
  oklabToOklch,
  oklabToRgb,
  rgbToHsl,
  rgbToOklab,
} from "./colorSpace";
import { toRybHue } from "./rybWheel";

export interface DownsampledImage {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface SwatchExtractionOutput {
  swatches: ExtractedSwatch[];
  chromaticPixelRatio: number;
  tooLittleColor: boolean;
  durationMs: number;
  toneSamples: ToneSample[];
}

/** Deterministic Mulberry32 PRNG returning floats in [0, 1). */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Pure box-area RGBA downscaler with zero DOM/Canvas dependency.
 * Keeps aspect ratio and fits the longest edge within `maxEdge`.
 */
export function downsampleRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxEdge = 256
): DownsampledImage {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { rgba: new Uint8ClampedArray(0), width: 0, height: 0 };
  }

  const longest = Math.max(width, height);
  const safeMax = Math.max(1, Math.floor(maxEdge));
  if (longest <= safeMax) {
    return { rgba: new Uint8ClampedArray(rgba), width, height };
  }

  const scale = safeMax / longest;
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const out = new Uint8ClampedArray(outW * outH * 4);

  const scaleX = width / outW;
  const scaleY = height / outH;

  for (let dy = 0; dy < outH; dy++) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(height, Math.ceil(sy1));

    for (let dx = 0; dx < outW; dx++) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(width, Math.ceil(sx1));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let sumWeight = 0;

      for (let sy = iy0; sy < iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        const rowOffset = sy * width * 4;
        for (let sx = ix0; sx < ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const w = wx * wy;
          const idx = rowOffset + sx * 4;
          sumR += rgba[idx] * w;
          sumG += rgba[idx + 1] * w;
          sumB += rgba[idx + 2] * w;
          sumA += rgba[idx + 3] * w;
          sumWeight += w;
        }
      }

      const outIdx = (dy * outW + dx) * 4;
      if (sumWeight > 0) {
        out[outIdx] = Math.round(sumR / sumWeight);
        out[outIdx + 1] = Math.round(sumG / sumWeight);
        out[outIdx + 2] = Math.round(sumB / sumWeight);
        out[outIdx + 3] = Math.round(sumA / sumWeight);
      }
    }
  }

  return { rgba: out, width: outW, height: outH };
}

interface Centroid {
  L: number;
  a: number;
  b: number;
}

const MAX_ITERATIONS = 24;
const CONVERGENCE_EPS_SQ = 1e-7;
const MERGE_DIST_SQ = 0.02 * 0.02; // ΔE_ok < 0.02 merged to avoid duplicates
const DUPLICATE_INIT_EPS_SQ = 1e-9;

function pickWeightedIndex(weights: Float32Array, total: number, rng: () => number): number {
  const target = rng() * total;
  let acc = 0;
  let lastPositive = 0;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i];
    if (w > 0) {
      lastPositive = i;
      acc += w;
      if (acc >= target) return i;
    }
  }
  return lastPositive;
}

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

interface ToneAccumulator {
  id: ToneSample["id"];
  label: string;
  sumL: number;
  sumA: number;
  sumB: number;
  count: number;
}

function finalizeToneSamples(accumulators: ToneAccumulator[]): ToneSample[] {
  const out: ToneSample[] = [];
  for (const acc of accumulators) {
    if (acc.count === 0) continue;
    const meanL = acc.sumL / acc.count;
    const meanA = acc.sumA / acc.count;
    const meanB = acc.sumB / acc.count;
    const rgb = oklabToRgb(meanL, meanA, meanB);
    const oklch = oklabToOklch(meanL, meanA, meanB);
    const [stdHue, hslSat, hslLum] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    const rybHue = toRybHue(stdHue);
    const isNeutral = oklch[1] < 0.015;
    out.push({
      id: acc.id,
      label: acc.label,
      rgb,
      oklch,
      stdHue,
      rybHue,
      hueName: isNeutral ? "neutral" : getHueName(stdHue, hslSat),
      castDetail: isNeutral ? "neutral" : describeHueDetail(stdHue, hslSat, hslLum),
      isNeutral,
      pixelCount: acc.count,
    });
  }
  return out;
}

/**
 * Extract perceptually dominant chromatic swatches from an RGBA buffer.
 */
export function extractSwatches(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  config?: Partial<ExtractionConfig>
): SwatchExtractionOutput {
  const t0 = nowMs();
  const cfg: ExtractionConfig = {
    ...DEFAULT_EXTRACTION_CONFIG,
    ...config,
  };
  const targetK = Math.max(1, Math.min(12, Math.round(cfg.k)));

  const ds = downsampleRgba(rgba, width, height, 256);
  const totalPixels = ds.width * ds.height;
  if (totalPixels === 0) {
    return {
      swatches: [],
      chromaticPixelRatio: 0,
      tooLittleColor: true,
      durationMs: nowMs() - t0,
      toneSamples: [],
    };
  }

  const maxData = ds.rgba;
  const pixL = new Float32Array(totalPixels);
  const pixA = new Float32Array(totalPixels);
  const pixB = new Float32Array(totalPixels);
  const pixC = new Float32Array(totalPixels);
  const pixW = new Float32Array(totalPixels);

  const shadowAcc: ToneAccumulator = {
    id: "shadow",
    label: "Shadows",
    sumL: 0,
    sumA: 0,
    sumB: 0,
    count: 0,
  };
  const midtoneAcc: ToneAccumulator = {
    id: "midtone",
    label: "Midtones",
    sumL: 0,
    sumA: 0,
    sumB: 0,
    count: 0,
  };
  const highlightAcc: ToneAccumulator = {
    id: "highlight",
    label: "Highlights",
    sumL: 0,
    sumA: 0,
    sumB: 0,
    count: 0,
  };

  let validCount = 0;
  let totalPixelWeight = 0;

  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    if (maxData[idx + 3] < 128) continue;

    const [L, a, b] = rgbToOklab(maxData[idx], maxData[idx + 1], maxData[idx + 2]);
    const C = Math.hypot(a, b);

    // Accumulate shadow/midtone/highlight tone casts before discarding low-C or extreme-L pixels
    if (L < 0.25) {
      shadowAcc.sumL += L;
      shadowAcc.sumA += a;
      shadowAcc.sumB += b;
      shadowAcc.count++;
    } else if (L >= 0.35 && L <= 0.65 && C < 0.08) {
      midtoneAcc.sumL += L;
      midtoneAcc.sumA += a;
      midtoneAcc.sumB += b;
      midtoneAcc.count++;
    } else if (L > 0.8) {
      highlightAcc.sumL += L;
      highlightAcc.sumA += a;
      highlightAcc.sumB += b;
      highlightAcc.count++;
    }

    if (L < cfg.minLightness || L > cfg.maxLightness) continue;
    if (C < cfg.minChroma) continue;

    const w = Math.pow(C, cfg.chromaWeightAlpha);
    pixL[validCount] = L;
    pixA[validCount] = a;
    pixB[validCount] = b;
    pixC[validCount] = C;
    pixW[validCount] = w;
    totalPixelWeight += w;
    validCount++;
  }

  const toneSamples = finalizeToneSamples([shadowAcc, midtoneAcc, highlightAcc]);
  const chromaticPixelRatio = validCount / totalPixels;
  const tooLittleColor = chromaticPixelRatio < 0.01;

  if (validCount === 0 || totalPixelWeight <= 0) {
    return {
      swatches: [],
      chromaticPixelRatio,
      tooLittleColor: true,
      durationMs: nowMs() - t0,
      toneSamples,
    };
  }

  // Slice views to exact validCount for tight loops
  const vL = pixL.subarray(0, validCount);
  const vA = pixA.subarray(0, validCount);
  const vB = pixB.subarray(0, validCount);
  const vC = pixC.subarray(0, validCount);
  const vW = pixW.subarray(0, validCount);

  // Deterministic weighted K-means++ initialization
  const rng = createMulberry32(cfg.seed);
  const centroids: Centroid[] = [];

  const firstIdx = pickWeightedIndex(vW, totalPixelWeight, rng);
  centroids.push({ L: vL[firstIdx], a: vA[firstIdx], b: vB[firstIdx] });

  const minDistSq = new Float32Array(validCount);
  const initWeights = new Float32Array(validCount);

  for (let i = 0; i < validCount; i++) {
    const dL = vL[i] - centroids[0].L;
    const dA = vA[i] - centroids[0].a;
    const dB = vB[i] - centroids[0].b;
    minDistSq[i] = dL * dL + dA * dA + dB * dB;
  }

  while (centroids.length < targetK && centroids.length < validCount) {
    let sumInitW = 0;
    for (let i = 0; i < validCount; i++) {
      const iw = minDistSq[i] > DUPLICATE_INIT_EPS_SQ ? vW[i] * minDistSq[i] : 0;
      initWeights[i] = iw;
      sumInitW += iw;
    }

    if (sumInitW <= 1e-12) {
      // All remaining pixels coincide with existing centroids
      break;
    }

    const nextIdx = pickWeightedIndex(initWeights, sumInitW, rng);
    const nextCentroid: Centroid = { L: vL[nextIdx], a: vA[nextIdx], b: vB[nextIdx] };
    centroids.push(nextCentroid);

    for (let i = 0; i < validCount; i++) {
      const dL = vL[i] - nextCentroid.L;
      const dA = vA[i] - nextCentroid.a;
      const dB = vB[i] - nextCentroid.b;
      const d2 = dL * dL + dA * dA + dB * dB;
      if (d2 < minDistSq[i]) minDistSq[i] = d2;
    }
  }

  let k = centroids.length;
  const assignments = new Uint8Array(validCount);
  const sumL = new Float64Array(k);
  const sumA = new Float64Array(k);
  const sumB = new Float64Array(k);
  const sumW = new Float64Array(k);
  const counts = new Uint32Array(k);
  const sumChroma = new Float64Array(k);

  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    sumL.fill(0);
    sumA.fill(0);
    sumB.fill(0);
    sumW.fill(0);
    counts.fill(0);

    for (let i = 0; i < validCount; i++) {
      const l = vL[i];
      const a = vA[i];
      const b = vB[i];
      const w = vW[i];

      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        const ctr = centroids[c];
        const dL = l - ctr.L;
        const dA = a - ctr.a;
        const dB = b - ctr.b;
        const d2 = dL * dL + dA * dA + dB * dB;
        if (d2 < bestDist) {
          bestDist = d2;
          best = c;
        }
      }

      assignments[i] = best;
      sumL[best] += l * w;
      sumA[best] += a * w;
      sumB[best] += b * w;
      sumW[best] += w;
      counts[best]++;
    }

    let maxShiftSq = 0;
    for (let c = 0; c < k; c++) {
      if (sumW[c] <= 0) continue;
      const newL = sumL[c] / sumW[c];
      const newA = sumA[c] / sumW[c];
      const newB = sumB[c] / sumW[c];
      const dL = newL - centroids[c].L;
      const dA = newA - centroids[c].a;
      const dB = newB - centroids[c].b;
      const shiftSq = dL * dL + dA * dA + dB * dB;
      if (shiftSq > maxShiftSq) maxShiftSq = shiftSq;
      centroids[c].L = newL;
      centroids[c].a = newA;
      centroids[c].b = newB;
    }

    if (maxShiftSq < CONVERGENCE_EPS_SQ) break;
  }

  // Drop empty clusters and merge near-identical centroids
  const surviving: { ctr: Centroid; weight: number }[] = [];
  for (let c = 0; c < k; c++) {
    if (counts[c] === 0 || sumW[c] <= 0) continue;
    surviving.push({
      ctr: { L: centroids[c].L, a: centroids[c].a, b: centroids[c].b },
      weight: sumW[c],
    });
  }

  let mergedAny = false;
  const merged: { ctr: Centroid; weight: number }[] = [];
  for (const item of surviving) {
    let target: { ctr: Centroid; weight: number } | null = null;
    for (const existing of merged) {
      const dL = item.ctr.L - existing.ctr.L;
      const dA = item.ctr.a - existing.ctr.a;
      const dB = item.ctr.b - existing.ctr.b;
      if (dL * dL + dA * dA + dB * dB < MERGE_DIST_SQ) {
        target = existing;
        break;
      }
    }
    if (target) {
      const totalW = target.weight + item.weight;
      target.ctr.L = (target.ctr.L * target.weight + item.ctr.L * item.weight) / totalW;
      target.ctr.a = (target.ctr.a * target.weight + item.ctr.a * item.weight) / totalW;
      target.ctr.b = (target.ctr.b * target.weight + item.ctr.b * item.weight) / totalW;
      target.weight = totalW;
      mergedAny = true;
    } else {
      merged.push(item);
    }
  }

  k = merged.length;
  const finalCentroids = merged.map((m) => m.ctr);
  counts.fill(0);
  sumChroma.fill(0);
  sumL.fill(0);
  sumA.fill(0);
  sumB.fill(0);
  sumW.fill(0);

  // Final assignment pass for exact areaFraction and meanChroma
  for (let i = 0; i < validCount; i++) {
    let clusterIdx = assignments[i];
    if (mergedAny || clusterIdx >= k) {
      const l = vL[i];
      const a = vA[i];
      const b = vB[i];
      let best = 0;
      let bestDist = Infinity;
      for (let c = 0; c < k; c++) {
        const ctr = finalCentroids[c];
        const dL = l - ctr.L;
        const dA = a - ctr.a;
        const dB = b - ctr.b;
        const d2 = dL * dL + dA * dA + dB * dB;
        if (d2 < bestDist) {
          bestDist = d2;
          best = c;
        }
      }
      clusterIdx = best;
    }
    const w = vW[i];
    counts[clusterIdx]++;
    sumChroma[clusterIdx] += vC[i];
    sumL[clusterIdx] += vL[i] * w;
    sumA[clusterIdx] += vA[i] * w;
    sumB[clusterIdx] += vB[i] * w;
    sumW[clusterIdx] += w;
  }

  interface RawSwatch {
    rgb: [number, number, number];
    oklab: [number, number, number];
    oklch: [number, number, number];
    stdHue: number;
    rybHue: number;
    areaFraction: number;
    rawWeight: number;
    isSkinTone: boolean;
  }

  const rawSwatches: RawSwatch[] = [];
  let totalRawWeight = 0;

  for (let c = 0; c < k; c++) {
    const count = counts[c];
    if (count === 0 || sumW[c] <= 0) continue;

    const cL = sumL[c] / sumW[c];
    const cA = sumA[c] / sumW[c];
    const cB = sumB[c] / sumW[c];
    const oklab: [number, number, number] = [cL, cA, cB];
    const oklch = oklabToOklch(cL, cA, cB);
    const rgb = oklabToRgb(cL, cA, cB);
    const stdHue = rgbToHsl(rgb[0], rgb[1], rgb[2])[0];
    const rybHue = toRybHue(stdHue);

    const areaFraction = count / validCount;
    const meanChroma = sumChroma[c] / count;
    const rawWeight = areaFraction * meanChroma;
    totalRawWeight += rawWeight;

    rawSwatches.push({
      rgb,
      oklab,
      oklch,
      stdHue,
      rybHue,
      areaFraction,
      rawWeight,
      isSkinTone: isSkinToneCandidate(stdHue, oklch, rgb),
    });
  }

  rawSwatches.sort((a, b) => {
    const diff = b.rawWeight - a.rawWeight;
    if (Math.abs(diff) > 1e-12) return diff;
    return a.stdHue - b.stdHue;
  });

  const swatches: ExtractedSwatch[] = rawSwatches.map((s, idx) => ({
    id: `swatch-${idx}`,
    rgb: s.rgb,
    oklab: s.oklab,
    oklch: s.oklch,
    stdHue: s.stdHue,
    rybHue: s.rybHue,
    areaFraction: s.areaFraction,
    weight: totalRawWeight > 0 ? s.rawWeight / totalRawWeight : 0,
    isSkinTone: s.isSkinTone,
    pinned: false,
    muted: false,
  }));

  return {
    swatches,
    chromaticPixelRatio,
    tooLittleColor,
    durationMs: nowMs() - t0,
    toneSamples,
  };
}
