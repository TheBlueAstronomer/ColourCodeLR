/**
 * Serializer translating ColorCode swatch shifts into Lightroom Classic 13+
 * native `PointColors` tables and 19-value XMP comma-separated strings.
 *
 * All schema constants are isolated in `POINT_COLOR_SPEC` so adjustments after
 * live `InspectPointColors.lua` verification require editing only this file.
 */

import type {
  ApplyMode,
  ApplyTarget,
  BatchOutputEntry,
  BatchOutputPayload,
  BridgeOutputPayload,
  ColorGradingSettings,
  ColorMixerSettings,
  ExtractedSwatch,
  GuardrailConfig,
  HarmonySuggestion,
  PointColorRange,
  PointColorTable,
  SeriesFrame,
  SwatchShift,
} from "../types/contract";
import { buildColorMixerSettings } from "./colorMixerSerializer";
import { normalizeHue, rgbToHsl } from "./colorSpace";
import { computeSkinShieldRanges, scaleShiftByStrength } from "./guardrails";

export type PointColorHueUnit = "normalized" | "radians" | "degrees";

export interface PointColorSpecConfig {
  /** Encoding unit for index 0 (`SrcHue`). Matches PRD fixture when `"normalized"`. */
  hueUnit: PointColorHueUnit;
  /** Degrees corresponding to ±1.0 in index 3 (`HueShift`). */
  hueShiftScaleDeg: number;
  /** Default 12 range/falloff ramp knots (indices 6..17). */
  rangeKnots: readonly [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  /** Default index 18 (`Variance`). */
  defaultVariance: number;
  /** Default native `RangeAmount` (0.50 = Lightroom Range slider 50). */
  defaultRangeAmount: number;
  /** Decimal precision per serialized field. */
  precision: number;
}

export const POINT_COLOR_SPEC: PointColorSpecConfig = {
  hueUnit: "normalized",
  hueShiftScaleDeg: 35,
  rangeKnots: [
    0.0, // 6:  HueRangeLowerNone
    0.33, // 7:  HueRangeLowerFull
    0.67, // 8:  HueRangeUpperFull
    1.0, // 9:  HueRangeUpperNone
    0.0, // 10: SatRangeLowerNone
    0.0, // 11: SatRangeLowerFull
    1.0, // 12: SatRangeUpperFull
    1.0, // 13: SatRangeUpperNone
    0.0, // 14: LumRangeLowerNone
    0.0, // 15: LumRangeLowerFull
    1.0, // 16: LumRangeUpperFull
    1.0, // 17: LumRangeUpperNone
  ],
  defaultVariance: 0.0,
  defaultRangeAmount: 0.5,
  precision: 6,
};

/** Alias matching `POINT_COLOR_SPEC.md` naming. */
export const DEFAULT_POINT_COLOR_SPEC = POINT_COLOR_SPEC;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function formatFloat(value: number, precision: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  const formatted = safe.toFixed(precision);
  return formatted === `-0.${"0".repeat(precision)}`
    ? `0.${"0".repeat(precision)}`
    : formatted;
}

function encodeSourceHue(stdHue: number, unit: PointColorHueUnit): number {
  const h = normalizeHue(stdHue);
  switch (unit) {
    case "radians":
      return (h * Math.PI) / 180;
    case "degrees":
      return h;
    case "normalized":
      return h / 360;
  }
}

function roundTo(value: number, precision: number): number {
  const safe = Number.isFinite(value) ? value : 0;
  const factor = Math.pow(10, precision);
  const rounded = Math.round(safe * factor) / factor;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Compute a centered `[LowerNone, LowerFull, UpperFull, UpperNone]` range
 * matching Lightroom Classic's default 0.36 full-band window observed on
 * `DSC_0011.NEF` (`SatRange`: 0.54..0.90 around 0.72, `LumRange`: 0.10..0.46).
 */
function buildCenteredRange(
  center: number,
  halfSpan: number,
  minFull: number,
  maxFull: number,
  precision: number
): PointColorRange {
  const span = halfSpan * 2;
  let lowerFull = center - halfSpan;
  let upperFull = center + halfSpan;

  if (lowerFull < minFull) {
    lowerFull = minFull;
    upperFull = Math.min(maxFull, minFull + span);
  } else if (upperFull > maxFull) {
    upperFull = maxFull;
    lowerFull = Math.max(minFull, maxFull - span);
  }

  return {
    LowerNone: 0,
    LowerFull: roundTo(lowerFull, precision),
    UpperFull: roundTo(upperFull, precision),
    UpperNone: 1,
  };
}

/**
 * Serialize a single swatch and shift into a 19-value Lightroom `PointColors` string.
 * Returns `null` when the swatch is muted, pinned, or has effectively zero shift.
 */
export function serializeSwatchToPointColor(
  swatch: ExtractedSwatch,
  shift: SwatchShift,
  strength: number,
  spec: PointColorSpecConfig = POINT_COLOR_SPEC
): string | null {
  if (swatch.muted || swatch.pinned) {
    return null;
  }

  const scaled = scaleShiftByStrength(shift, strength);
  if (
    Math.abs(scaled.deltaHueDeg) < 0.05 &&
    Math.abs(scaled.deltaSat) < 0.001 &&
    Math.abs(scaled.deltaLum) < 0.001
  ) {
    return null;
  }

  const [, srcSat, srcLum] = rgbToHsl(swatch.rgb[0], swatch.rgb[1], swatch.rgb[2]);
  const srcHue = encodeSourceHue(swatch.stdHue, spec.hueUnit);
  const hueScale = spec.hueShiftScaleDeg > 0 ? spec.hueShiftScaleDeg : 35;
  const hueShift = clamp(scaled.deltaHueDeg / hueScale, -1, 1);
  const satShift = clamp(scaled.deltaSat, -1, 1);
  const lumShift = clamp(scaled.deltaLum, -1, 1);

  const values: number[] = [
    srcHue,
    clamp(srcSat, 0, 1),
    clamp(srcLum, 0, 1),
    hueShift,
    satShift,
    lumShift,
    ...spec.rangeKnots,
    spec.defaultVariance,
  ];

  return values.map((v) => formatFloat(v, spec.precision)).join(", ");
}

/**
 * Serialize arbitrary active, non-zero shifts into XMP 19-value `PointColors` strings.
 */
export function serializeShiftsToPointColors(
  swatches: ExtractedSwatch[],
  shifts: SwatchShift[],
  strength: number,
  spec: PointColorSpecConfig = POINT_COLOR_SPEC
): string[] {
  const swatchMap = new Map<string, ExtractedSwatch>();
  for (const sw of swatches) {
    swatchMap.set(sw.id, sw);
  }

  const entries: string[] = [];
  for (const shift of shifts) {
    const swatch = swatchMap.get(shift.swatchId);
    if (!swatch) continue;
    const serialized = serializeSwatchToPointColor(swatch, shift, strength, spec);
    if (serialized !== null) {
      entries.push(serialized);
    }
  }

  return entries;
}

/**
 * Serialize all active, non-zero shifts of a harmony into `PointColors` strings.
 */
export function serializeHarmonyToPointColors(
  swatches: ExtractedSwatch[],
  harmony: HarmonySuggestion,
  strength: number,
  spec: PointColorSpecConfig = POINT_COLOR_SPEC
): string[] {
  return serializeShiftsToPointColors(swatches, harmony.shifts, strength, spec);
}

/**
 * Serialize a single swatch and shift into Lightroom Classic 13+'s native
 * Lua SDK `PointColors[i]` table structure (live-verified on `DSC_0011.NEF`).
 * Returns `null` when the swatch is muted, pinned, or has effectively zero shift.
 */
export function serializeSwatchToPointColorTable(
  swatch: ExtractedSwatch,
  shift: SwatchShift,
  strength: number,
  spec: PointColorSpecConfig = POINT_COLOR_SPEC,
  rangeAmountOverride?: number
): PointColorTable | null {
  if (swatch.muted || swatch.pinned) {
    return null;
  }

  const scaled = scaleShiftByStrength(shift, strength);
  if (
    Math.abs(scaled.deltaHueDeg) < 0.05 &&
    Math.abs(scaled.deltaSat) < 0.001 &&
    Math.abs(scaled.deltaLum) < 0.001
  ) {
    return null;
  }

  const [, srcSatRaw, srcLumRaw] = rgbToHsl(
    swatch.rgb[0],
    swatch.rgb[1],
    swatch.rgb[2]
  );
  const srcHue = normalizeHue(swatch.stdHue) / 360;
  const srcSat = clamp(srcSatRaw, 0, 1);
  const srcLum = clamp(srcLumRaw, 0, 1);
  const hueScale = spec.hueShiftScaleDeg > 0 ? spec.hueShiftScaleDeg : 35;
  const hueShift = clamp(scaled.deltaHueDeg / hueScale, -1, 1);
  const satScale = clamp(scaled.deltaSat, -1, 1);
  const lumScale = clamp(scaled.deltaLum, -1, 1);
  const p = spec.precision;
  const rangeAmount =
    rangeAmountOverride !== undefined && Number.isFinite(rangeAmountOverride)
      ? clamp(rangeAmountOverride, 0.1, 1)
      : spec.defaultRangeAmount;

  return {
    SrcHue: roundTo(srcHue, p),
    SrcSat: roundTo(srcSat, p),
    SrcLum: roundTo(srcLum, p),
    HueShift: roundTo(hueShift, p),
    SatScale: roundTo(satScale, p),
    LumScale: roundTo(lumScale, p),
    RangeAmount: roundTo(rangeAmount, p),
    HueRange: {
      LowerNone: spec.rangeKnots[0],
      LowerFull: spec.rangeKnots[1],
      UpperFull: spec.rangeKnots[2],
      UpperNone: spec.rangeKnots[3],
    },
    SatRange: buildCenteredRange(srcSat, 0.18, 0.05, 0.95, p),
    LumRange: buildCenteredRange(srcLum, 0.18, 0.1, 0.9, p),
  };
}

/**
 * Serialize arbitrary active, non-zero shifts into native LrC Lua tables.
 */
export function serializeShiftsToPointColorTables(
  swatches: ExtractedSwatch[],
  shifts: SwatchShift[],
  strength: number,
  spec: PointColorSpecConfig = POINT_COLOR_SPEC,
  rangeAmountBySwatchId?: Record<string, number>
): PointColorTable[] {
  const swatchMap = new Map<string, ExtractedSwatch>();
  for (const sw of swatches) {
    swatchMap.set(sw.id, sw);
  }

  const entries: PointColorTable[] = [];
  for (const shift of shifts) {
    const swatch = swatchMap.get(shift.swatchId);
    if (!swatch) continue;
    const serialized = serializeSwatchToPointColorTable(
      swatch,
      shift,
      strength,
      spec,
      rangeAmountBySwatchId?.[swatch.id]
    );
    if (serialized !== null) {
      entries.push(serialized);
    }
  }

  return entries;
}

/**
 * Serialize all active, non-zero shifts of a harmony into native LrC Lua tables.
 */
export function serializeHarmonyToPointColorTables(
  swatches: ExtractedSwatch[],
  harmony: HarmonySuggestion,
  strength: number,
  spec: PointColorSpecConfig = POINT_COLOR_SPEC,
  rangeAmountBySwatchId?: Record<string, number>
): PointColorTable[] {
  return serializeShiftsToPointColorTables(
    swatches,
    harmony.shifts,
    strength,
    spec,
    rangeAmountBySwatchId
  );
}

/**
 * Construct the full `cc_out.json` bridge payload for Lightroom Classic or export.
 * Emits both native Lua SDK `pointColorTables` and XMP-format `pointColors` strings.
 */
export function buildBridgePayload(
  swatches: ExtractedSwatch[],
  harmony: HarmonySuggestion,
  strength: number,
  applyMode: ApplyMode,
  applied: boolean,
  rangeAmountBySwatchId?: Record<string, number>,
  spec: PointColorSpecConfig = POINT_COLOR_SPEC,
  extras?: {
    applyTarget?: ApplyTarget;
    colorMixer?: ColorMixerSettings;
    colorGrading?: ColorGradingSettings;
  }
): BridgeOutputPayload {
  const clampedStrength = Number.isFinite(strength) ? clamp(strength, 0, 1) : 0;
  const applyTarget = extras?.applyTarget;
  const isMixer = applyTarget === "color_mixer";
  return {
    version: 1,
    applied,
    applyMode,
    ...(applyTarget ? { applyTarget } : {}),
    harmony: harmony.type,
    strength: clampedStrength,
    pointColors:
      applied && !isMixer
        ? serializeHarmonyToPointColors(swatches, harmony, clampedStrength, spec)
        : [],
    pointColorTables:
      applied && !isMixer
        ? serializeHarmonyToPointColorTables(
            swatches,
            harmony,
            clampedStrength,
            spec,
            rangeAmountBySwatchId
          )
        : [],
    ...(applied && isMixer && extras?.colorMixer
      ? { colorMixer: extras.colorMixer }
      : {}),
    ...(applied && extras?.colorGrading
      ? { colorGrading: extras.colorGrading }
      : {}),
  };
}

/**
 * Construct a batch bridge payload encoding each series frame's active shifts.
 * Excluded or `tooLittleColor` frames receive `applied: false` and empty arrays.
 */
export function buildBatchOutputPayload(
  frames: SeriesFrame[],
  strength: number,
  applyMode: ApplyMode,
  applied: boolean,
  skinToneProtection = false,
  options?: {
    applyTarget?: ApplyTarget;
    pointColorHueScaleDeg?: number;
    mixerHueScaleDeg?: number;
    guardrails?: Partial<GuardrailConfig>;
    colorGrading?: ColorGradingSettings;
  }
): BatchOutputPayload {
  const clampedStrength = Number.isFinite(strength) ? clamp(strength, 0, 1) : 0;
  const applyTarget = options?.applyTarget;
  const isMixer = applyTarget === "color_mixer";
  const batchColorGrading = applied ? options?.colorGrading : undefined;
  const pcSpec: PointColorSpecConfig =
    options?.pointColorHueScaleDeg !== undefined
      ? { ...POINT_COLOR_SPEC, hueShiftScaleDeg: options.pointColorHueScaleDeg }
      : POINT_COLOR_SPEC;
  const items: BatchOutputEntry[] = frames.map((frame) => {
    const shouldApply = applied && frame.includedForApply && !frame.tooLittleColor;
    if (!shouldApply) {
      return {
        id: frame.id,
        applied: false,
        pointColorTables: [],
        pointColors: [],
        matchPct: frame.matchPct,
      };
    }
    if (isMixer) {
      const mixer = buildColorMixerSettings(
        frame.swatches,
        frame.shifts,
        clampedStrength,
        options?.mixerHueScaleDeg,
        {
          skinToneProtection,
          ...options?.guardrails,
        }
      );
      return {
        id: frame.id,
        applied: mixer.activeBandCount > 0 || Boolean(batchColorGrading),
        pointColorTables: [],
        pointColors: [],
        colorMixer: mixer.settings,
        ...(batchColorGrading ? { colorGrading: batchColorGrading } : {}),
        matchPct: frame.matchPct,
      };
    }
    const shieldRanges = computeSkinShieldRanges(frame.swatches, skinToneProtection);
    return {
      id: frame.id,
      applied: true,
      pointColorTables: serializeShiftsToPointColorTables(
        frame.swatches,
        frame.shifts,
        clampedStrength,
        pcSpec,
        shieldRanges
      ),
      pointColors: serializeShiftsToPointColors(
        frame.swatches,
        frame.shifts,
        clampedStrength,
        pcSpec
      ),
      ...(batchColorGrading ? { colorGrading: batchColorGrading } : {}),
      matchPct: frame.matchPct,
    };
  });

  return {
    version: 1,
    applied,
    applyMode,
    ...(applyTarget ? { applyTarget } : {}),
    strength: clampedStrength,
    items,
  };
}
