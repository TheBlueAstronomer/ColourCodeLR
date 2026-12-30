/**
 * Pure TypeScript reference-image profile extraction, zone tint-gap comparison,
 * and RYB/RGB swatch matching with zero DOM/React dependencies.
 */

import {
  DEFAULT_GUARDRAIL_CONFIG,
  type ExtractedSwatch,
  type GuardrailConfig,
  type MissingRefHue,
  type ReferenceMatchResult,
  type ReferenceProfile,
  type SwatchShift,
  type ToneSample,
  type WheelMode,
  type ZoneTintGap,
} from "../types/contract";
import {
  getHueName,
  hslToRgb,
  normalizeHue,
  rgbToHex,
  rgbToHsl,
  shortestAngularDelta,
} from "./colorSpace";
import { extractReferenceSplitTone } from "./colorGradingAuto";
import { extractSwatches } from "./extractor";
import { applyGuardrailsToShift, applySkinShield } from "./guardrails";
import { toRybHue } from "./rybWheel";

const MISSING_REF_RADIUS_DEG = 40;
const ZONE_GAP_MIN_DEG = 15;
const NEUTRAL_CHROMA_THRESHOLD = 0.015;

const TONE_ZONES: ReadonlyArray<{
  zone: ZoneTintGap["zone"];
  label: string;
}> = [
  { zone: "shadow", label: "Shadows" },
  { zone: "midtone", label: "Midtones" },
  { zone: "highlight", label: "Highlights" },
];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function warmthScore(stdHue: number): number {
  return Math.cos(((normalizeHue(stdHue) - 35) * Math.PI) / 180);
}

function formatSignedDeg(value: number): string {
  const rounded = Math.round(value);
  const normalized = rounded === 0 ? 0 : rounded;
  return `${normalized > 0 ? "+" : ""}${normalized}°`;
}

function isSampleNeutral(sample: ToneSample): boolean {
  return sample.isNeutral || sample.oklch[1] < NEUTRAL_CHROMA_THRESHOLD;
}

/**
 * Extract dominant palette and tonal zone samples from a reference RGBA image buffer.
 */
export function extractReferenceProfile(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  label = "Reference"
): ReferenceProfile {
  const extraction = extractSwatches(rgba, width, height, { k: 5 });
  const splitTone = extractReferenceSplitTone(rgba, width, height);
  return {
    label: label.trim() || "Reference",
    swatches: extraction.swatches,
    toneSamples: extraction.toneSamples,
    splitTone,
  };
}

/**
 * Compare shadow, midtone, and highlight OKLab color casts between source and reference.
 * Flags a gap when one zone is chromatic and the other is neutral, or when both are
 * chromatic and diverge by at least 15°.
 */
export function computeZoneTintGaps(
  sourceToneSamples: ToneSample[],
  refToneSamples: ToneSample[]
): ZoneTintGap[] {
  const sourceById = new Map<ToneSample["id"], ToneSample>();
  for (const sample of sourceToneSamples) {
    sourceById.set(sample.id, sample);
  }
  const refById = new Map<ToneSample["id"], ToneSample>();
  for (const sample of refToneSamples) {
    refById.set(sample.id, sample);
  }

  return TONE_ZONES.map(({ zone, label }) => {
    const sourceSample = sourceById.get(zone) ?? null;
    const referenceSample = refById.get(zone) ?? null;

    if (!sourceSample && !referenceSample) {
      return {
        zone,
        label,
        sourceSample: null,
        referenceSample: null,
        deltaHueDeg: null,
        directionNote: "No tone data",
        hasGap: false,
      };
    }

    if (!sourceSample) {
      return {
        zone,
        label,
        sourceSample: null,
        referenceSample,
        deltaHueDeg: null,
        directionNote: isSampleNeutral(referenceSample!)
          ? "Aligned (neutral)"
          : `No source ${label.toLowerCase()} sampled (ref: ${referenceSample!.hueName})`,
        hasGap: false,
      };
    }

    if (!referenceSample) {
      return {
        zone,
        label,
        sourceSample,
        referenceSample: null,
        deltaHueDeg: null,
        directionNote: isSampleNeutral(sourceSample)
          ? "Aligned (neutral)"
          : `No reference ${label.toLowerCase()} sampled`,
        hasGap: false,
      };
    }

    const srcNeutral = isSampleNeutral(sourceSample);
    const refNeutral = isSampleNeutral(referenceSample);

    if (srcNeutral && refNeutral) {
      return {
        zone,
        label,
        sourceSample,
        referenceSample,
        deltaHueDeg: null,
        directionNote: "Aligned (neutral)",
        hasGap: false,
      };
    }

    if (srcNeutral && !refNeutral) {
      return {
        zone,
        label,
        sourceSample,
        referenceSample,
        deltaHueDeg: null,
        directionNote: `Ref adds ${referenceSample.hueName} tint`,
        hasGap: true,
      };
    }

    if (!srcNeutral && refNeutral) {
      return {
        zone,
        label,
        sourceSample,
        referenceSample,
        deltaHueDeg: null,
        directionNote: `Ref keeps ${label.toLowerCase()} neutral`,
        hasGap: true,
      };
    }

    const delta = shortestAngularDelta(sourceSample.stdHue, referenceSample.stdHue);
    const rounded = Math.round(delta);
    const normalizedDelta = rounded === 0 ? 0 : rounded;
    const hasGap = Math.abs(delta) >= ZONE_GAP_MIN_DEG;

    if (!hasGap) {
      return {
        zone,
        label,
        sourceSample,
        referenceSample,
        deltaHueDeg: normalizedDelta,
        directionNote: `Aligned (${referenceSample.hueName}, ${formatSignedDeg(normalizedDelta)})`,
        hasGap: false,
      };
    }

    const refWarmth = warmthScore(referenceSample.stdHue);
    const srcWarmth = warmthScore(sourceSample.stdHue);
    const direction =
      Math.abs(refWarmth - srcWarmth) < 0.08
        ? `toward ${referenceSample.hueName}`
        : refWarmth > srcWarmth
          ? `warmer toward ${referenceSample.hueName}`
          : `cooler toward ${referenceSample.hueName}`;

    return {
      zone,
      label,
      sourceSample,
      referenceSample,
      deltaHueDeg: normalizedDelta,
      directionNote: `${formatSignedDeg(normalizedDelta)} ${direction} (${sourceSample.hueName} → ${referenceSample.hueName})`,
      hasGap: true,
    };
  });
}

/**
 * Match active source swatches onto the nearest hue anchor in a `ReferenceProfile`
 * using active wheel circular distance, guardrails, tonal zone gaps, and missing ref hues.
 */
export function matchSwatchesToReference(
  sourceSwatches: ExtractedSwatch[],
  reference: ReferenceProfile,
  guardrails?: Partial<GuardrailConfig>,
  strength = 1,
  sourceToneSamples: ToneSample[] = [],
  wheelMode: WheelMode = "ryb"
): ReferenceMatchResult {
  const cfg: GuardrailConfig = {
    ...DEFAULT_GUARDRAIL_CONFIG,
    ...guardrails,
  };
  const s = clamp(strength, 0, 1);
  const isRgb = wheelMode === "rgb";
  const getHue = (sw: ExtractedSwatch): number => (isRgb ? sw.stdHue : sw.rybHue);

  const unmutedRef = reference.swatches.filter((sw) => !sw.muted);
  const refTargets = unmutedRef.length > 0 ? unmutedRef : reference.swatches;
  const activeSource = sourceSwatches.filter((sw) => !sw.muted);

  const anchorRybHues = refTargets.map((sw) => sw.rybHue);
  const anchorStdHues = refTargets.map((sw) => sw.stdHue);
  const targetHexBySwatchId: Record<string, string> = {};

  let weightedDeltaSum = 0;
  let totalWeight = 0;

  const shifts: SwatchShift[] = sourceSwatches.map((sw) => {
    if (sw.muted || sw.pinned || refTargets.length === 0) {
      targetHexBySwatchId[sw.id] = rgbToHex(sw.rgb);
      return {
        swatchId: sw.id,
        targetRybHue: sw.rybHue,
        targetStdHue: sw.stdHue,
        deltaHueDeg: 0,
        deltaSat: 0,
        deltaLum: 0,
      };
    }

    let bestIdx = 0;
    let bestAbsWheelDelta = Infinity;
    const swHue = getHue(sw);
    for (let i = 0; i < refTargets.length; i++) {
      const absDelta = Math.abs(shortestAngularDelta(swHue, getHue(refTargets[i])));
      if (absDelta < bestAbsWheelDelta) {
        bestAbsWheelDelta = absDelta;
        bestIdx = i;
      }
    }

    weightedDeltaSum += sw.weight * bestAbsWheelDelta;
    totalWeight += sw.weight;

    const targetRef = refTargets[bestIdx];
    const rawDeltaStdDeg = shortestAngularDelta(sw.stdHue, targetRef.stdHue);
    const deltaHueDeg = applyGuardrailsToShift(sw, rawDeltaStdDeg, cfg);
    const targetStdHue = normalizeHue(sw.stdHue + deltaHueDeg);
    const targetRybHue =
      deltaHueDeg === rawDeltaStdDeg ? targetRef.rybHue : toRybHue(targetStdHue);

    const [, srcSat, srcLum] = rgbToHsl(sw.rgb[0], sw.rgb[1], sw.rgb[2]);
    targetHexBySwatchId[sw.id] = rgbToHex(
      hslToRgb(normalizeHue(sw.stdHue + deltaHueDeg * s), srcSat, srcLum)
    );

    return {
      swatchId: sw.id,
      targetRybHue,
      targetStdHue,
      deltaHueDeg,
      deltaSat: 0,
      deltaLum: 0,
      targetAnchorIndex: bestIdx,
    };
  });

  const shieldedShifts = applySkinShield(sourceSwatches, shifts, cfg);
  for (const sh of shieldedShifts) {
    const sw = sourceSwatches.find((item) => item.id === sh.swatchId);
    if (!sw || sw.muted || sw.pinned || refTargets.length === 0) continue;
    const [, srcSat, srcLum] = rgbToHsl(sw.rgb[0], sw.rgb[1], sw.rgb[2]);
    targetHexBySwatchId[sw.id] = rgbToHex(
      hslToRgb(normalizeHue(sw.stdHue + sh.deltaHueDeg * s), srcSat, srcLum)
    );
  }

  const missingRefHues: MissingRefHue[] = [];
  for (let i = 0; i < unmutedRef.length; i++) {
    const refSw = unmutedRef[i];
    const refHue = getHue(refSw);
    const covered = activeSource.some(
      (sw) => Math.abs(shortestAngularDelta(getHue(sw), refHue)) <= MISSING_REF_RADIUS_DEG
    );
    if (!covered) {
      missingRefHues.push({
        index: i,
        rybHue: refSw.rybHue,
        stdHue: refSw.stdHue,
        hueName: getHueName(refSw.stdHue),
        hex: rgbToHex(refSw.rgb),
      });
    }
  }

  const zoneTintGaps = computeZoneTintGaps(sourceToneSamples, reference.toneSamples);
  const avgScore = totalWeight > 0 ? weightedDeltaSum / totalWeight : 0;
  const matchPct = Math.round(clamp(100 - avgScore * 1.4, 0, 100));

  return {
    shifts: shieldedShifts,
    anchorRybHues,
    anchorStdHues,
    targetHexBySwatchId,
    zoneTintGaps,
    missingRefHues,
    matchPct,
  };
}
