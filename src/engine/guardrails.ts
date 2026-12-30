/**
 * Guardrails enforcing photographic realism: pinning, muting,
 * mild skin-tone hue shift caps, directional Skin Shield neighbor tapering,
 * automatic Point Color RangeAmount narrowing, maximum shift caps, and strength scaling.
 */

import type {
  ExtractedSwatch,
  GuardrailConfig,
  SwatchShift,
} from "../types/contract";
import { normalizeHue, shortestAngularDelta } from "./colorSpace";
import { toRybHue } from "./rybWheel";

/** Standard-hue radius (degrees) within which the Skin Shield softens neighbors. */
export const SKIN_SHIELD_RADIUS_DEG = 42;
/** Standard-hue radius (degrees) inside which Lightroom AI skin masking is advised. */
export const SKIN_MASK_ADVICE_DEG = 22;

const MIN_SHIELD_RANGE_AMOUNT = 0.25;
const DEFAULT_RANGE_AMOUNT = 0.5;
const FULL_NARROW_DIST_DEG = 10;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

/**
 * Clamp a raw standard-hue shift (degrees) according to swatch pin/mute state,
 * global max hue shift cap, and optional skin-tone protection.
 */
export function applyGuardrailsToShift(
  swatch: ExtractedSwatch,
  rawDeltaStdDeg: number,
  config: GuardrailConfig
): number {
  if (swatch.pinned || swatch.muted) {
    return 0;
  }

  const maxGlobal = Math.max(0, config.maxHueShiftDeg);
  let clamped = clamp(rawDeltaStdDeg, -maxGlobal, maxGlobal);

  if (config.skinToneProtection && swatch.isSkinTone) {
    const maxSkin = Math.max(0, config.maxSkinHueShiftDeg);
    clamped = clamp(clamped, -maxSkin, maxSkin);
  }

  return clamped === 0 ? 0 : clamped;
}

/**
 * Directional Skin Shield: tapers hue shifts on non-skin swatches located
 * within `SKIN_SHIELD_RADIUS_DEG` of any active skin swatch so Lightroom's
 * broad Point Color falloff does not drag skin pixels with neighboring shifts.
 * Shifts moving toward/across skin are tapered more aggressively than shifts
 * moving away from skin.
 */
export function applySkinShield(
  swatches: ExtractedSwatch[],
  shifts: SwatchShift[],
  config: GuardrailConfig
): SwatchShift[] {
  if (!config.skinToneProtection) {
    return shifts;
  }

  const skinSwatches = swatches.filter((sw) => !sw.muted && sw.isSkinTone);
  if (skinSwatches.length === 0) {
    return shifts;
  }

  const swatchById = new Map<string, ExtractedSwatch>();
  for (const sw of swatches) {
    swatchById.set(sw.id, sw);
  }

  return shifts.map((shift) => {
    const sw = swatchById.get(shift.swatchId);
    if (
      !sw ||
      sw.muted ||
      sw.pinned ||
      sw.isSkinTone ||
      Math.abs(shift.deltaHueDeg) < 0.01
    ) {
      return shift;
    }

    let minFactor = 1;
    for (const skin of skinSwatches) {
      if (skin.id === sw.id) continue;
      const toSkin = shortestAngularDelta(sw.stdHue, skin.stdHue);
      const dist = Math.abs(toSkin);
      if (dist >= SKIN_SHIELD_RADIUS_DEG) continue;

      const t = clamp(1 - dist / SKIN_SHIELD_RADIUS_DEG, 0, 1);
      const towardSkin =
        dist < 3 || Math.sign(shift.deltaHueDeg) === Math.sign(toSkin);
      const factor = towardSkin ? 1 - 0.8 * t : 1 - 0.4 * t;
      if (factor < minFactor) {
        minFactor = factor;
      }
    }

    if (minFactor >= 0.999) {
      return shift;
    }

    const nextDelta = Math.round(shift.deltaHueDeg * minFactor * 100) / 100;
    const normalizedDelta = nextDelta === 0 ? 0 : nextDelta;
    const targetStdHue = normalizeHue(sw.stdHue + normalizedDelta);
    return {
      ...shift,
      deltaHueDeg: normalizedDelta,
      targetStdHue,
      targetRybHue: toRybHue(targetStdHue),
    };
  });
}

/**
 * Compute per-swatch Lightroom Point Color `RangeAmount` overrides (0.25..0.50)
 * that automatically tighten falloff on non-skin swatches close to active skin
 * swatches when `skinToneProtection` is enabled.
 */
export function computeSkinShieldRanges(
  swatches: ExtractedSwatch[],
  skinToneProtection: boolean
): Record<string, number> {
  if (!skinToneProtection) {
    return {};
  }

  const skinSwatches = swatches.filter((sw) => !sw.muted && sw.isSkinTone);
  if (skinSwatches.length === 0) {
    return {};
  }

  const ranges: Record<string, number> = {};
  for (const sw of swatches) {
    if (sw.muted || sw.pinned || sw.isSkinTone) continue;

    let minDist = Infinity;
    for (const skin of skinSwatches) {
      if (skin.id === sw.id) continue;
      const dist = Math.abs(shortestAngularDelta(sw.stdHue, skin.stdHue));
      if (dist < minDist) minDist = dist;
    }

    if (minDist >= SKIN_SHIELD_RADIUS_DEG) continue;

    const span = SKIN_SHIELD_RADIUS_DEG - FULL_NARROW_DIST_DEG;
    const t = clamp((minDist - FULL_NARROW_DIST_DEG) / span, 0, 1);
    const amount =
      MIN_SHIELD_RANGE_AMOUNT +
      t * (DEFAULT_RANGE_AMOUNT - MIN_SHIELD_RANGE_AMOUNT);
    ranges[sw.id] = Math.round(amount * 100) / 100;
  }

  return ranges;
}

export const MAX_HUE_SHIFT_PRESETS = [
  { id: "subtle", label: "Subtle 15°", deg: 15 },
  { id: "natural", label: "Natural 25°", deg: 25 },
  { id: "bold", label: "Bold 45°", deg: 45 },
  { id: "unclamped", label: "Unclamped", deg: 180 },
] as const;

export const MAX_HUE_SHIFT_STORAGE_KEY = "colorcode.maxHueShiftDeg.v1";

/** Load persisted max hue shift cap (defaults to 25°). */
export function loadMaxHueShiftDeg(): number {
  if (typeof localStorage === "undefined") {
    return 25;
  }
  try {
    const raw = localStorage.getItem(MAX_HUE_SHIFT_STORAGE_KEY);
    if (!raw) return 25;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return 25;
    return clamp(parsed, 5, 180);
  } catch {
    return 25;
  }
}

/** Persist max hue shift cap safely. */
export function saveMaxHueShiftDeg(deg: number): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(MAX_HUE_SHIFT_STORAGE_KEY, String(clamp(deg, 5, 180)));
  } catch {
    // Ignore storage quota/privacy errors
  }
}

/**
 * Scale a swatch's H/S/L shifts linearly by the global strength slider (0..1).
 */
export function scaleShiftByStrength(
  shift: SwatchShift,
  strength: number
): { deltaHueDeg: number; deltaSat: number; deltaLum: number } {
  const s = Number.isFinite(strength) ? clamp(strength, 0, 1) : 0;
  const deltaHueDeg = shift.deltaHueDeg * s;
  const deltaSat = shift.deltaSat * s;
  const deltaLum = shift.deltaLum * s;

  return {
    deltaHueDeg: deltaHueDeg === 0 ? 0 : deltaHueDeg,
    deltaSat: deltaSat === 0 ? 0 : deltaSat,
    deltaLum: deltaLum === 0 ? 0 : deltaLum,
  };
}
