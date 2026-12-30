/**
 * Maps ColorCode swatch shifts onto Lightroom Classic's 8 global Color Mixer
 * (HSL) bands (`Red`, `Orange`, `Yellow`, `Green`, `Aqua`, `Blue`, `Purple`,
 * `Magenta`), plus persisted hue-scale calibration helpers.
 */

import type {
  ApplyTarget,
  ColorMixerBand,
  ColorMixerSettings,
  ExtractedSwatch,
  GuardrailConfig,
  SwatchShift,
} from "../types/contract";
import { DEFAULT_GUARDRAIL_CONFIG } from "../types/contract";
import { shortestAngularDelta } from "./colorSpace";
import { scaleShiftByStrength } from "./guardrails";

export interface ColorMixerBandDef {
  band: ColorMixerBand;
  centerHueDeg: number;
  /** Live-measured ProPhoto HSV hue shift (degrees) at slider -100. */
  negThrowDeg: number;
  /** Live-measured ProPhoto HSV hue shift (degrees) at slider +100. */
  posThrowDeg: number;
}

export const COLOR_MIXER_BANDS: readonly ColorMixerBandDef[] = [
  { band: "Red", centerHueDeg: 0, negThrowDeg: 30.0, posThrowDeg: 30.0 },
  { band: "Orange", centerHueDeg: 30, negThrowDeg: 30.0, posThrowDeg: 30.0 },
  { band: "Yellow", centerHueDeg: 60, negThrowDeg: 30.0, posThrowDeg: 36.0 },
  { band: "Green", centerHueDeg: 120, negThrowDeg: 36.0, posThrowDeg: 48.0 },
  { band: "Aqua", centerHueDeg: 180, negThrowDeg: 59.0, posThrowDeg: 63.0 },
  { band: "Blue", centerHueDeg: 240, negThrowDeg: 66.5, posThrowDeg: 41.0 },
  { band: "Purple", centerHueDeg: 270, negThrowDeg: 40.5, posThrowDeg: 49.5 },
  { band: "Magenta", centerHueDeg: 300, negThrowDeg: 49.5, posThrowDeg: 30.0 },
];

export interface HueScaleCalibration {
  pointColorHueScaleDeg: number; // degrees for ±100 in Point Color (live-calibrated default 35)
  mixerHueScaleDeg: number;      // degrees for ±100 in Color Mixer (default 30)
}

export const DEFAULT_HUE_SCALE_CALIBRATION: HueScaleCalibration = {
  pointColorHueScaleDeg: 35,
  mixerHueScaleDeg: 30,
};

export const CALIBRATION_STORAGE_KEY = "colorcode.lrCalibration.v2";

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

export function loadHueScaleCalibration(): HueScaleCalibration {
  if (typeof localStorage === "undefined") {
    return { ...DEFAULT_HUE_SCALE_CALIBRATION };
  }
  try {
    const raw = localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_HUE_SCALE_CALIBRATION };
    const parsed = JSON.parse(raw) as Partial<HueScaleCalibration>;
    return {
      pointColorHueScaleDeg: clamp(
        Number(parsed.pointColorHueScaleDeg ?? DEFAULT_HUE_SCALE_CALIBRATION.pointColorHueScaleDeg),
        20,
        90
      ),
      mixerHueScaleDeg: clamp(
        Number(parsed.mixerHueScaleDeg ?? DEFAULT_HUE_SCALE_CALIBRATION.mixerHueScaleDeg),
        15,
        60
      ),
    };
  } catch {
    return { ...DEFAULT_HUE_SCALE_CALIBRATION };
  }
}

export function saveHueScaleCalibration(cal: HueScaleCalibration): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(cal));
  } catch {
    // Ignore storage quota/privacy errors
  }
}

export function findNearestMixerBand(stdHue: number): ColorMixerBand {
  let best: ColorMixerBand = "Red";
  let bestDist = Infinity;
  for (const def of COLOR_MIXER_BANDS) {
    const dist = Math.abs(shortestAngularDelta(stdHue, def.centerHueDeg));
    if (dist < bestDist) {
      bestDist = dist;
      best = def.band;
    }
  }
  return best;
}

export interface ColorMixerBuildResult {
  settings: ColorMixerSettings;
  activeBandCount: number;
  skinCappedBands: ColorMixerBand[];
}

/**
 * Aggregate active swatch shifts into Lightroom Classic's 8 HSL Color Mixer
 * bands using weight averaging (so multiple swatches in one band never stack
 * to 2×). When `skinToneProtection` is enabled, any band containing an active
 * skin-tone swatch caps its hue shift to `±maxSkinHueShiftDeg`.
 */
export function buildColorMixerSettings(
  swatches: ExtractedSwatch[],
  shifts: SwatchShift[],
  strength: number,
  mixerHueScaleDeg = DEFAULT_HUE_SCALE_CALIBRATION.mixerHueScaleDeg,
  guardrails?: Partial<GuardrailConfig>
): ColorMixerBuildResult {
  const cfg: GuardrailConfig = {
    ...DEFAULT_GUARDRAIL_CONFIG,
    ...guardrails,
  };
  const scaleFactor =
    clamp(mixerHueScaleDeg, 10, 120) /
    DEFAULT_HUE_SCALE_CALIBRATION.mixerHueScaleDeg;
  const shiftById = new Map<string, SwatchShift>();
  for (const sh of shifts) {
    shiftById.set(sh.swatchId, sh);
  }

  interface BandAcc {
    weightSum: number;
    hueDegSum: number;
    satSum: number;
    lumSum: number;
    hasSkin: boolean;
  }

  const accByBand = new Map<ColorMixerBand, BandAcc>();

  for (const sw of swatches) {
    if (sw.muted) continue;
    const band = findNearestMixerBand(sw.stdHue);
    const existing = accByBand.get(band) ?? {
      weightSum: 0,
      hueDegSum: 0,
      satSum: 0,
      lumSum: 0,
      hasSkin: false,
    };
    if (sw.isSkinTone) {
      existing.hasSkin = true;
    }
    if (!sw.pinned) {
      const sh = shiftById.get(sw.id);
      if (sh) {
        const scaled = scaleShiftByStrength(sh, strength);
        const w = Math.max(0.01, sw.weight);
        existing.weightSum += w;
        existing.hueDegSum += scaled.deltaHueDeg * w;
        existing.satSum += scaled.deltaSat * w;
        existing.lumSum += scaled.deltaLum * w;
      }
    }
    accByBand.set(band, existing);
  }

  const settings: ColorMixerSettings = {};
  const skinCappedBands: ColorMixerBand[] = [];
  let activeBandCount = 0;

  for (const { band, negThrowDeg, posThrowDeg } of COLOR_MIXER_BANDS) {
    const acc = accByBand.get(band);
    if (!acc || acc.weightSum <= 0) continue;

    let avgHueDeg = acc.hueDegSum / acc.weightSum;
    const avgSat = acc.satSum / acc.weightSum;
    const avgLum = acc.lumSum / acc.weightSum;

    if (cfg.skinToneProtection && acc.hasSkin) {
      const maxSkin = Math.max(0, cfg.maxSkinHueShiftDeg);
      if (Math.abs(avgHueDeg) > maxSkin) {
        avgHueDeg = clamp(avgHueDeg, -maxSkin, maxSkin);
        skinCappedBands.push(band);
      }
    }

    const bandThrowDeg = (avgHueDeg >= 0 ? posThrowDeg : negThrowDeg) * scaleFactor;
    const lrHue = Math.round(clamp((avgHueDeg / bandThrowDeg) * 100, -100, 100));
    const lrSat = Math.round(clamp(avgSat * 100, -100, 100));
    const lrLum = Math.round(clamp(avgLum * 100, -100, 100));

    let wroteBand = false;
    if (lrHue !== 0) {
      settings[`HueAdjustment${band}`] = lrHue;
      wroteBand = true;
    }
    if (lrSat !== 0) {
      settings[`SaturationAdjustment${band}`] = lrSat;
      wroteBand = true;
    }
    if (lrLum !== 0) {
      settings[`LuminanceAdjustment${band}`] = lrLum;
      wroteBand = true;
    }
    if (wroteBand) {
      activeBandCount++;
    }
  }

  return {
    settings,
    activeBandCount,
    skinCappedBands,
  };
}

/** Label helper for apply target controls. */
export function getApplyTargetLabel(target: ApplyTarget): string {
  return target === "color_mixer" ? "Color Mixer" : "Point Color";
}
