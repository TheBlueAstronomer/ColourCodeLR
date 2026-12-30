/**
 * Industry-standard opt-in Auto Color Grading engine:
 * - Harmony mode: subtle, "feel don't see" 3-way split toning tailored to each
 *   harmony template, anchored on missing anchors first, with midtone skin safety.
 * - Reference mode: extracts true tonal casts via soft OKLab luminance masks with
 *   inverse-chroma weighting so vivid skies/foliage/props don't skew the split tone.
 *
 * Outputs exact Lightroom Classic Color Grading / Split Toning SDK & XMP keys:
 * `SplitToningShadowHue/Saturation`, `SplitToningHighlightHue/Saturation`,
 * `ColorGradeMidtoneHue/Sat`, `ColorGradeBlending`, `SplitToningBalance`.
 */

import type {
  ColorGradingSettings,
  ExtractedSplitTone,
  ExtractedSwatch,
  HarmonySuggestion,
  SplitToneZoneSpec,
} from "../types/contract";
import {
  normalizeHue,
  oklabToRgb,
  rgbToHsl,
  rgbToOklab,
} from "./colorSpace";
import { fromRybHue } from "./rybWheel";

export const AUTO_COLOR_GRADING_STORAGE_KEY = "colorcode.autoColorGrading.v1";

/** Industry-standard ceiling keeping auto-applied split toning subtle ("feel, don't see"). */
export const MAX_AUTO_GRADE_SAT = 22;
/** Cap on midtone tint saturation when skin-tone protection is enabled. */
export const MAX_SKIN_SAFE_MIDTONE_SAT = 4;
/** Residual OKLab chroma below this threshold is treated as neutral (Sat = 0). */
const NEUTRAL_CAST_CHROMA = 0.011;
/** Inverse-chroma knee: pixels far from neutral axis (vivid skies/signs) get down-weighted. */
const CHROMA_DAMP_KNEE = 0.055;
/** Converts residual OKLab cast chroma into Lightroom 0..100 Saturation. */
const CHROMA_TO_LR_SAT_SCALE = 360;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function roundHue359(hueDeg: number): number {
  return Math.round(normalizeHue(hueDeg)) % 360;
}

function warmthScore(stdHue: number): number {
  return Math.cos(((normalizeHue(stdHue) - 35) * Math.PI) / 180);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function isOklabInSrgbGamut(L: number, a: number, b: number): boolean {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const lr = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return lr >= 0 && lr <= 1 && lg >= 0 && lg <= 1 && lb >= 0 && lb <= 1;
}

/**
 * Convert a residual OKLab `(a, b)` tint vector at zone lightness `L` into
 * Lightroom Classic's Color Grading wheel hue (`0..359°`) and saturation (`0..100`).
 */
function oklabCastToZoneSpec(
  zoneL: number,
  meanA: number,
  meanB: number,
  maxSat = MAX_AUTO_GRADE_SAT
): SplitToneZoneSpec {
  const chroma = Math.hypot(meanA, meanB);
  if (chroma < NEUTRAL_CAST_CHROMA) {
    return { hue: 0, sat: 0 };
  }

  // Binary-search chroma inside the sRGB gamut along the OKLab hue ray so
  // extreme casts do not rotate hue via hard RGB channel clamping.
  const refL = clamp(zoneL, 0.35, 0.72);
  const dirA = meanA / chroma;
  const dirB = meanB / chroma;
  const targetChroma = 0.14;
  let lo = 0;
  let hi = targetChroma;
  if (isOklabInSrgbGamut(refL, dirA * hi, dirB * hi)) {
    lo = hi;
  } else {
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) * 0.5;
      if (isOklabInSrgbGamut(refL, dirA * mid, dirB * mid)) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
  }
  const [r, g, b] = oklabToRgb(refL, dirA * lo, dirB * lo);
  const [hue] = rgbToHsl(r, g, b);
  const sat = Math.round(clamp(chroma * CHROMA_TO_LR_SAT_SCALE, 0, maxSat));
  return {
    hue: sat > 0 ? roundHue359(hue) : 0,
    sat,
  };
}

/**
 * Extract true 3-way split toning (Shadows / Midtones / Highlights) from a
 * reference image RGBA buffer using:
 * 1. Soft overlapping OKLab luminance masks (avoiding crushed blacks & clipped whites)
 * 2. Inverse-chroma weighting `1 / (1 + (C / 0.055)^2)` so vivid objects like
 *    blue skies, neon signs, or green grass cannot hijack the underlying grading cast.
 */
export function extractReferenceSplitTone(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): ExtractedSplitTone {
  const totalPixels = Math.min(width * height, Math.floor(rgba.length / 4));
  const step = Math.max(1, Math.floor(totalPixels / 20000));

  let shW = 0, shA = 0, shB = 0;
  let midW = 0, midA = 0, midB = 0;
  let hiW = 0, hiA = 0, hiB = 0;

  for (let p = 0; p < totalPixels; p += step) {
    const idx = p * 4;
    if (rgba[idx + 3] < 128) continue;

    const [L, a, b] = rgbToOklab(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
    // Exclude crushed pure blacks and clipped pure whites
    if (L < 0.08 || L > 0.94) continue;

    const C = Math.hypot(a, b);
    const ratio = C / CHROMA_DAMP_KNEE;
    const neutralWeight = 1 / (1 + ratio * ratio);

    // Soft overlapping luminance masks cleanly separating shadows, midtones, and highlights
    const wShadow =
      smoothstep(0.08, 0.16, L) * (1 - smoothstep(0.26, 0.42, L));
    const wMidtone =
      smoothstep(0.34, 0.48, L) * (1 - smoothstep(0.58, 0.72, L));
    const wHighlight =
      smoothstep(0.60, 0.76, L) * (1 - smoothstep(0.88, 0.94, L));

    if (wShadow > 0.01) {
      const w = wShadow * neutralWeight;
      shW += w;
      shA += a * w;
      shB += b * w;
    }
    if (wMidtone > 0.01) {
      const w = wMidtone * neutralWeight;
      midW += w;
      midA += a * w;
      midB += b * w;
    }
    if (wHighlight > 0.01) {
      const w = wHighlight * neutralWeight;
      hiW += w;
      hiA += a * w;
      hiB += b * w;
    }
  }

  const shadow =
    shW > 1e-4 ? oklabCastToZoneSpec(0.32, shA / shW, shB / shW) : { hue: 0, sat: 0 };
  const midtone =
    midW > 1e-4 ? oklabCastToZoneSpec(0.52, midA / midW, midB / midW, 14) : { hue: 0, sat: 0 };
  const highlight =
    hiW > 1e-4 ? oklabCastToZoneSpec(0.72, hiA / hiW, hiB / hiW) : { hue: 0, sat: 0 };

  return {
    shadow,
    midtone,
    highlight,
    blending: 60,
    balance: 0,
  };
}

function toLightroomSettings(
  shadow: SplitToneZoneSpec,
  midtone: SplitToneZoneSpec,
  highlight: SplitToneZoneSpec,
  blending: number,
  balance: number,
  strength: number,
  skinToneProtection: boolean
): ColorGradingSettings {
  const s = clamp(strength, 0, 1);
  const shSat = Math.round(clamp(shadow.sat * s, 0, MAX_AUTO_GRADE_SAT));
  const hiSat = Math.round(clamp(highlight.sat * s, 0, MAX_AUTO_GRADE_SAT));
  const rawMidSat = Math.round(clamp(midtone.sat * s, 0, MAX_AUTO_GRADE_SAT));
  const midSat = skinToneProtection
    ? Math.min(rawMidSat, MAX_SKIN_SAFE_MIDTONE_SAT)
    : rawMidSat;

  const settings: ColorGradingSettings = {
    SplitToningShadowHue: shSat > 0 ? roundHue359(shadow.hue) : 0,
    SplitToningShadowSaturation: shSat,
    SplitToningHighlightHue: hiSat > 0 ? roundHue359(highlight.hue) : 0,
    SplitToningHighlightSaturation: hiSat,
    ColorGradeMidtoneHue: midSat > 0 ? roundHue359(midtone.hue) : 0,
    ColorGradeMidtoneSat: midSat,
    ColorGradeBlending: Math.round(clamp(blending, 0, 100)),
    SplitToningBalance: Math.round(clamp(balance, -100, 100)),
  };
  return settings;
}

/**
 * Industry-standard split toning derived from a harmony template.
 * Prioritizes missing anchors so Color Grading introduces the absent hue,
 * keeps saturations in the subtle 8–18% sweet spot (scaled by `strength`),
 * and keeps Midtones clean when `skinToneProtection` is enabled.
 */
export function buildHarmonyColorGrading(
  harmony: HarmonySuggestion,
  _swatches: ExtractedSwatch[],
  strength: number,
  skinToneProtection: boolean
): ColorGradingSettings {
  const anchors =
    harmony.anchorStdHues && harmony.anchorStdHues.length > 0
      ? harmony.anchorStdHues
      : harmony.anchorRybHues.map((ryb) => fromRybHue(ryb));

  if (anchors.length === 0) {
    return toLightroomSettings(
      { hue: 0, sat: 0 },
      { hue: 0, sat: 0 },
      { hue: 0, sat: 0 },
      50,
      0,
      0,
      skinToneProtection
    );
  }

  let coolest = anchors[0];
  let warmest = anchors[0];
  for (const h of anchors) {
    if (warmthScore(h) < warmthScore(coolest)) coolest = h;
    if (warmthScore(h) > warmthScore(warmest)) warmest = h;
  }

  const missing = harmony.missingAnchors ?? [];
  const coolMissing = missing
    .filter((m) => warmthScore(m.anchorStdHue) <= 0)
    .sort((a, b) => warmthScore(a.anchorStdHue) - warmthScore(b.anchorStdHue));
  const warmMissing = missing
    .filter((m) => warmthScore(m.anchorStdHue) > 0)
    .sort((a, b) => warmthScore(b.anchorStdHue) - warmthScore(a.anchorStdHue));

  let shadow: SplitToneZoneSpec = { hue: coolest, sat: 12 };
  let midtone: SplitToneZoneSpec = { hue: 0, sat: 0 };
  let highlight: SplitToneZoneSpec = { hue: warmest, sat: 10 };
  let blending = 58;
  let balance = 0;

  switch (harmony.type) {
    case "monochromatic": {
      const h = anchors[0];
      shadow = { hue: h, sat: 12 };
      highlight = { hue: h, sat: 8 };
      blending = 75;
      balance = -10;
      break;
    }
    case "analogous": {
      shadow = { hue: coolest, sat: 10 };
      highlight = { hue: warmest, sat: 9 };
      // Subtle unifying midtone wash only when skin protection is off
      midtone = skinToneProtection
        ? { hue: 0, sat: 0 }
        : { hue: anchors[0], sat: 5 };
      blending = 70;
      balance = 0;
      break;
    }
    case "complementary": {
      shadow = { hue: coolest, sat: 14 };
      highlight = { hue: warmest, sat: 12 };
      blending = 60;
      balance = 0;
      break;
    }
    case "split_complementary": {
      shadow = {
        hue: coolMissing[0]?.anchorStdHue ?? coolest,
        sat: coolMissing.length > 0 ? 16 : 10,
      };
      highlight = {
        hue: warmMissing[0]?.anchorStdHue ?? warmest,
        sat: warmMissing.length > 0 ? 14 : 9,
      };
      blending = 55;
      if (coolMissing.length > 0 && warmMissing.length === 0) {
        balance = -15;
      } else if (warmMissing.length > 0 && coolMissing.length === 0) {
        balance = 15;
      } else {
        balance = 0;
      }
      break;
    }
    case "triadic": {
      // Third anchor sits softly in Midtones only when skin protection is off
      const midCandidate = anchors.find(
        (h) => h !== coolest && h !== warmest
      );
      shadow = { hue: coolest, sat: 12 };
      highlight = { hue: warmest, sat: 11 };
      midtone =
        !skinToneProtection && midCandidate !== undefined
          ? { hue: midCandidate, sat: 4 }
          : { hue: 0, sat: 0 };
      blending = 55;
      balance = 0;
      break;
    }
    case "square": {
      shadow = { hue: coolest, sat: 13 };
      highlight = { hue: warmest, sat: 11 };
      blending = 50;
      balance = 0;
      break;
    }
  }

  // Missing anchors always take priority when present so Color Grading fills the gap
  if (missing.length > 0 && harmony.type !== "split_complementary") {
    if (coolMissing.length > 0) {
      shadow = { hue: coolMissing[0].anchorStdHue, sat: Math.max(shadow.sat, 16) };
    }
    if (warmMissing.length > 0) {
      highlight = { hue: warmMissing[0].anchorStdHue, sat: Math.max(highlight.sat, 14) };
    }
  }

  return toLightroomSettings(
    shadow,
    midtone,
    highlight,
    blending,
    balance,
    strength,
    skinToneProtection
  );
}

/**
 * Build Color Grading settings matching a reference image's extracted split tone.
 * Keeps midtones protected when `skinToneProtection` is enabled and scales by `strength`.
 */
export function buildReferenceColorGrading(
  referenceSplitTone: ExtractedSplitTone,
  strength: number,
  skinToneProtection: boolean
): ColorGradingSettings {
  return toLightroomSettings(
    referenceSplitTone.shadow,
    referenceSplitTone.midtone,
    referenceSplitTone.highlight,
    referenceSplitTone.blending,
    referenceSplitTone.balance,
    strength,
    skinToneProtection
  );
}

export function hasActiveColorGrading(
  settings: ColorGradingSettings | null | undefined
): boolean {
  if (!settings) return false;
  return (
    (settings.SplitToningShadowSaturation ?? 0) > 0 ||
    (settings.SplitToningHighlightSaturation ?? 0) > 0 ||
    (settings.ColorGradeMidtoneSat ?? 0) > 0
  );
}

export function formatColorGradingSummary(
  settings: ColorGradingSettings | null | undefined
): string | null {
  if (!settings || !hasActiveColorGrading(settings)) return null;
  const parts: string[] = [];
  if ((settings.SplitToningShadowSaturation ?? 0) > 0) {
    parts.push(
      `Sh ${Math.round(settings.SplitToningShadowHue ?? 0)}°/${Math.round(settings.SplitToningShadowSaturation ?? 0)}`
    );
  }
  if ((settings.ColorGradeMidtoneSat ?? 0) > 0) {
    parts.push(
      `Mid ${Math.round(settings.ColorGradeMidtoneHue ?? 0)}°/${Math.round(settings.ColorGradeMidtoneSat ?? 0)}`
    );
  }
  if ((settings.SplitToningHighlightSaturation ?? 0) > 0) {
    parts.push(
      `Hi ${Math.round(settings.SplitToningHighlightHue ?? 0)}°/${Math.round(settings.SplitToningHighlightSaturation ?? 0)}`
    );
  }
  return `CG: ${parts.join(" · ")}`;
}

export function loadAutoColorGrading(): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem(AUTO_COLOR_GRADING_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function saveAutoColorGrading(enabled: boolean): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(AUTO_COLOR_GRADING_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage quota/privacy errors
  }
}
