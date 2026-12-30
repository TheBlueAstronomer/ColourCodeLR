/**
 * Pure TypeScript series cohesion helpers: lock a Hero frame's palette,
 * detect skin-tone drift across a set, and score candidate frames for outliers.
 */

import type {
  ExtractedSwatch,
  GuardrailConfig,
  HarmonyType,
  LockedPalette,
  PlannerMode,
  SeriesFrame,
  SkinDriftInfo,
  ToneSample,
  WheelMode,
} from "../types/contract";
import { rgbToHsl, shortestAngularDelta } from "./colorSpace";
import { computeZoneTintGaps } from "./referenceMatch";
import { matchSwatchesToAnchors } from "./savedLooks";

export const OUTLIER_MATCH_THRESHOLD = 75;
export const SKIN_DRIFT_HUE_DEG = 5;
const SKIN_DRIFT_SAT_PCT = 15;

function round1(value: number): number {
  const r = Math.round(value * 10) / 10;
  return r === 0 ? 0 : r;
}

function formatSigned(value: number, suffix: string): string {
  const rounded = Math.round(value);
  const normalized = rounded === 0 ? 0 : rounded;
  return `${normalized > 0 ? "+" : ""}${normalized}${suffix}`;
}

function pickPrimarySkinSwatch(swatches: ExtractedSwatch[]): ExtractedSwatch | null {
  let best: ExtractedSwatch | null = null;
  for (const sw of swatches) {
    if (sw.muted || !sw.isSkinTone) continue;
    if (!best || sw.weight > best.weight) {
      best = sw;
    }
  }
  return best;
}

export interface BuildPaletteFromHeroOptions {
  name: string;
  wheelMode: WheelMode;
  anchorRybHues: number[];
  anchorStdHues: number[];
  sourceMode: PlannerMode;
  harmonyType?: HarmonyType;
}

/**
 * Create a `LockedPalette` from a Hero frame's swatches, tone samples, and active anchors.
 * Selects the highest-weight unmuted `isSkinTone` swatch as the hero skin reference.
 */
export function buildPaletteFromHero(
  heroSwatches: ExtractedSwatch[],
  heroToneSamples: ToneSample[],
  options: BuildPaletteFromHeroOptions
): LockedPalette {
  const heroSkin = pickPrimarySkinSwatch(heroSwatches);
  return {
    name: options.name.trim() || "Hero Palette",
    wheelMode: options.wheelMode,
    anchorRybHues: [...options.anchorRybHues],
    anchorStdHues: [...options.anchorStdHues],
    toneSamples: heroToneSamples.map((t) => ({
      ...t,
      rgb: [...t.rgb] as [number, number, number],
      oklch: [...t.oklch] as [number, number, number],
    })),
    heroSkinSwatch: heroSkin
      ? {
          ...heroSkin,
          rgb: [...heroSkin.rgb] as [number, number, number],
          oklab: [...heroSkin.oklab] as [number, number, number],
          oklch: [...heroSkin.oklch] as [number, number, number],
        }
      : null,
    sourceMode: options.sourceMode,
    harmonyType: options.harmonyType,
  };
}

/**
 * Measure hue, saturation, and luminance drift between the frame's primary unmuted
 * skin swatch and the Hero frame's locked skin swatch.
 */
export function detectSkinDrift(
  sourceSwatches: ExtractedSwatch[],
  heroSkinSwatch: ExtractedSwatch | null
): SkinDriftInfo | null {
  if (!heroSkinSwatch) return null;
  const srcSkin = pickPrimarySkinSwatch(sourceSwatches);
  if (!srcSkin) return null;

  const [, heroSat, heroLum] = rgbToHsl(
    heroSkinSwatch.rgb[0],
    heroSkinSwatch.rgb[1],
    heroSkinSwatch.rgb[2]
  );
  const [, srcSat, srcLum] = rgbToHsl(
    srcSkin.rgb[0],
    srcSkin.rgb[1],
    srcSkin.rgb[2]
  );

  const deltaHueDeg = round1(shortestAngularDelta(heroSkinSwatch.stdHue, srcSkin.stdHue));
  const deltaSatPct = Math.round((srcSat - heroSat) * 100);
  const deltaLumPct = Math.round((srcLum - heroLum) * 100);
  const isDrifting =
    Math.abs(deltaHueDeg) > SKIN_DRIFT_HUE_DEG ||
    Math.abs(deltaSatPct) > SKIN_DRIFT_SAT_PCT;

  const parts: string[] = [];
  if (Math.abs(deltaHueDeg) >= 1) {
    const dir = deltaHueDeg > 0 ? "yellower" : "redder";
    parts.push(`${formatSigned(deltaHueDeg, "°")} ${dir}`);
  }
  if (Math.abs(deltaSatPct) >= 2) {
    parts.push(`${formatSigned(deltaSatPct, "%")} sat`);
  }
  if (parts.length === 0 && Math.abs(deltaLumPct) >= 4) {
    parts.push(`${formatSigned(deltaLumPct, "%")} lum`);
  }

  const summary =
    parts.length > 0 ? `${parts.join(", ")} vs Hero` : "Skin aligned vs Hero";

  return {
    deltaHueDeg,
    deltaSatPct,
    deltaLumPct,
    summary,
    isDrifting,
  };
}

export type SeriesFrameBase = Pick<
  SeriesFrame,
  | "id"
  | "label"
  | "thumbUrl"
  | "swatches"
  | "toneSamples"
  | "tooLittleColor"
  | "isHero"
  | "includedForApply"
> & {
  filePath?: string;
};

/**
 * Score a single series frame against a `LockedPalette`, returning match score,
 * pre-strength Point Color shifts, skin drift, tonal zone gaps, and outlier status.
 */
export function scoreFrameAgainstPalette(
  frameBase: SeriesFrameBase,
  palette: LockedPalette,
  guardrails?: Partial<GuardrailConfig>,
  strength = 1,
  threshold = OUTLIER_MATCH_THRESHOLD
): SeriesFrame {
  if (frameBase.tooLittleColor) {
    return {
      ...frameBase,
      matchPct: 0,
      shifts: [],
      skinDrift: null,
      zoneTintGaps: [],
      isOutlier: false,
    };
  }

  const { shifts, matchPct } = matchSwatchesToAnchors(
    frameBase.swatches,
    palette.anchorRybHues,
    palette.anchorStdHues,
    palette.wheelMode,
    guardrails,
    strength
  );
  const skinDrift = detectSkinDrift(frameBase.swatches, palette.heroSkinSwatch);
  const zoneTintGaps = computeZoneTintGaps(
    frameBase.toneSamples,
    palette.toneSamples
  );
  const isOutlier =
    !frameBase.tooLittleColor &&
    (matchPct < threshold || Boolean(skinDrift?.isDrifting));

  return {
    ...frameBase,
    matchPct,
    shifts,
    skinDrift,
    zoneTintGaps,
    isOutlier,
  };
}
