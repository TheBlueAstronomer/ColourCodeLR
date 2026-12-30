/**
 * Minimum-effort RYB / RGB harmony template solver supporting swatch pinning,
 * muting, rotation overrides, manual anchor assignments, collision detection,
 * color-grading hints, Lightroom recipes, skin-tone protection, and shift caps.
 */

import {
  DEFAULT_GUARDRAIL_CONFIG,
  HARMONY_TEMPLATES,
  type BleedRiskPair,
  type ColorGradingSuggestion,
  type ExtractedSwatch,
  type GuardrailConfig,
  type HarmonySolveOptions,
  type HarmonySuggestion,
  type HarmonyType,
  type HueCollision,
  type LrMergePair,
  type MissingAnchor,
  type RecipeStep,
  type ReferenceMatchResult,
  type SwatchShift,
  type ToneSample,
  type WheelMode,
} from "../types/contract";
import {
  getHueName,
  normalizeHue,
  rgbToHsl,
  shortestAngularDelta,
} from "./colorSpace";
import {
  SKIN_MASK_ADVICE_DEG,
  applyGuardrailsToShift,
  applySkinShield,
} from "./guardrails";
import { POINT_COLOR_SPEC } from "./pointColorSerializer";
import { fromRybHue, toRybHue } from "./rybWheel";

/** Tie-break ordering keeping original 5 harmonies untouched; monochromatic appended safely. */
const TEMPLATE_ORDER: readonly HarmonyType[] = [
  "complementary",
  "analogous",
  "split_complementary",
  "triadic",
  "square",
  "monochromatic",
];

const SCORE_TIE_EPS = 1e-6;
const MISSING_ANCHOR_RADIUS_DEG = 40;
const COLLISION_DISTANCE_DEG = 38;
const BLEED_DISTANCE_DEG = 45;
const BLEED_DIFF_MIN_DEG = 4;
const EFFECTIVE_SHIFT_MIN_DEG = 0.8;

function round1(value: number): number {
  const r = Math.round(value * 10) / 10;
  return r === 0 ? 0 : r;
}

function unwrapShifts(
  harmonyOrShifts: HarmonySuggestion | SwatchShift[] | null
): SwatchShift[] {
  if (!harmonyOrShifts) return [];
  return Array.isArray(harmonyOrShifts) ? harmonyOrShifts : harmonyOrShifts.shifts;
}

function findNearestAnchor(
  hue: number,
  anchors: readonly number[]
): {
  anchor: number;
  anchorIndex: number;
  absDelta: number;
} {
  let bestAnchor = anchors[0];
  let bestIndex = 0;
  let bestAbsDelta = Infinity;
  for (let i = 0; i < anchors.length; i++) {
    const absDelta = Math.abs(shortestAngularDelta(hue, anchors[i]));
    if (absDelta < bestAbsDelta) {
      bestAbsDelta = absDelta;
      bestAnchor = anchors[i];
      bestIndex = i;
    }
  }
  return { anchor: bestAnchor, anchorIndex: bestIndex, absDelta: bestAbsDelta };
}

function getValidOverrideIndex(
  overrides: Record<string, number> | undefined,
  swatchId: string,
  anchorCount: number
): number | null {
  if (!overrides || !Object.prototype.hasOwnProperty.call(overrides, swatchId)) {
    return null;
  }
  const raw = overrides[swatchId];
  if (typeof raw !== "number" || !Number.isInteger(raw)) return null;
  if (raw < 0 || raw >= anchorCount) return null;
  return raw;
}

function formatSwatchLabel(swatch: ExtractedSwatch, idx: number): string {
  const custom = swatch.label?.trim();
  if (custom) return custom;
  const sat = rgbToHsl(swatch.rgb[0], swatch.rgb[1], swatch.rgb[2])[1];
  return `#${idx + 1} ${getHueName(swatch.stdHue, sat)}`;
}

function warmthScore(stdHue: number): number {
  return Math.cos(((normalizeHue(stdHue) - 35) * Math.PI) / 180);
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function formatSigned(value: number, suffix = ""): string {
  const rounded = Math.round(value);
  const normalized = rounded === 0 ? 0 : rounded;
  return `${normalized > 0 ? "+" : ""}${normalized}${suffix}`;
}

/**
 * Evaluate and rank all 6 harmony templates ascending by weighted shift score.
 */
export function resolveHarmonies(
  swatches: ExtractedSwatch[],
  guardrails?: Partial<GuardrailConfig>,
  options?: HarmonySolveOptions
): HarmonySuggestion[] {
  const cfg: GuardrailConfig = {
    ...DEFAULT_GUARDRAIL_CONFIG,
    ...guardrails,
  };

  const wheelMode: WheelMode = options?.wheelMode ?? "ryb";
  const isRgb = wheelMode === "rgb";
  const rotationOverride = options?.rotationOverrideDeg;
  const hasRotationOverride =
    typeof rotationOverride === "number" && Number.isFinite(rotationOverride);
  const overrides = options?.swatchAnchorOverrides;

  const getHue = (s: ExtractedSwatch): number => (isRgb ? s.stdHue : s.rybHue);

  const activeSwatches = swatches.filter((s) => !s.muted);
  const pinnedActive = activeSwatches.filter((s) => s.pinned);
  const unlockedActive = activeSwatches.filter((s) => !s.pinned);

  // Pick highest-weight pinned active swatch as primary anchor constraint
  let primaryPin: ExtractedSwatch | null = null;
  for (const s of pinnedActive) {
    if (!primaryPin || s.weight > primaryPin.weight) {
      primaryPin = s;
    }
  }

  const suggestions: HarmonySuggestion[] = TEMPLATE_ORDER.map((type) => {
    const offsets = HARMONY_TEMPLATES[type];

    // Candidate rotations in the active wheel space
    let candidates: number[];
    if (hasRotationOverride) {
      candidates = [normalizeHue(rotationOverride!)];
    } else if (primaryPin) {
      candidates = offsets.map((offset) => normalizeHue(getHue(primaryPin!) - offset));
    } else {
      candidates = Array.from({ length: 360 }, (_, deg) => deg);
    }

    let bestTheta = candidates[0] ?? 0;
    let bestScore = Infinity;

    for (let i = 0; i < candidates.length; i++) {
      const theta = candidates[i];
      const anchors = offsets.map((offset) => normalizeHue(theta + offset));

      let score = 0;
      for (let j = 0; j < unlockedActive.length; j++) {
        const sw = unlockedActive[j];
        const swHue = getHue(sw);
        const overrideIdx = getValidOverrideIndex(overrides, sw.id, anchors.length);
        const absDelta =
          overrideIdx !== null
            ? Math.abs(shortestAngularDelta(swHue, anchors[overrideIdx]))
            : findNearestAnchor(swHue, anchors).absDelta;
        score += sw.weight * absDelta;
      }

      if (score < bestScore - SCORE_TIE_EPS) {
        bestScore = score;
        bestTheta = theta;
      }
    }

    if (!Number.isFinite(bestScore)) {
      bestScore = 0;
    }

    const normalizedTheta = normalizeHue(bestTheta);
    const anchorStdHues = isRgb
      ? offsets.map((offset) => normalizeHue(normalizedTheta + offset))
      : offsets.map((offset) => fromRybHue(normalizeHue(normalizedTheta + offset)));
    const anchorRybHues = isRgb
      ? anchorStdHues.map((std) => toRybHue(std))
      : offsets.map((offset) => normalizeHue(normalizedTheta + offset));
    const baseRotationRyb = isRgb ? toRybHue(normalizedTheta) : normalizedTheta;
    const activeAnchors = isRgb ? anchorStdHues : anchorRybHues;

    const shifts: SwatchShift[] = swatches.map((swatch) => {
      if (swatch.pinned || swatch.muted) {
        return {
          swatchId: swatch.id,
          targetRybHue: swatch.rybHue,
          targetStdHue: swatch.stdHue,
          deltaHueDeg: 0,
          deltaSat: 0,
          deltaLum: 0,
        };
      }

      const overrideIdx = getValidOverrideIndex(overrides, swatch.id, activeAnchors.length);
      const anchorIndex =
        overrideIdx !== null
          ? overrideIdx
          : findNearestAnchor(getHue(swatch), activeAnchors).anchorIndex;

      const targetAnchorRyb = anchorRybHues[anchorIndex];
      const rawTargetStdHue = anchorStdHues[anchorIndex];
      const rawDeltaStdDeg = shortestAngularDelta(swatch.stdHue, rawTargetStdHue);
      const deltaHueDeg = applyGuardrailsToShift(swatch, rawDeltaStdDeg, cfg);
      const targetStdHue = normalizeHue(swatch.stdHue + deltaHueDeg);
      const targetRybHue =
        deltaHueDeg === rawDeltaStdDeg ? targetAnchorRyb : toRybHue(targetStdHue);

      return {
        swatchId: swatch.id,
        targetRybHue,
        targetStdHue,
        deltaHueDeg,
        deltaSat: 0,
        deltaLum: 0,
        targetAnchorIndex: anchorIndex,
      };
    });

    const shieldedShifts = applySkinShield(swatches, shifts, cfg);

    const missingAnchors: MissingAnchor[] = [];
    for (let anchorIndex = 0; anchorIndex < activeAnchors.length; anchorIndex++) {
      const anchorHue = activeAnchors[anchorIndex];
      const hasCoverage = activeSwatches.some((sw) => {
        if (!sw.pinned) {
          const overrideIdx = getValidOverrideIndex(overrides, sw.id, activeAnchors.length);
          if (overrideIdx !== null) {
            return overrideIdx === anchorIndex;
          }
        }
        return (
          Math.abs(shortestAngularDelta(getHue(sw), anchorHue)) <=
          MISSING_ANCHOR_RADIUS_DEG
        );
      });
      if (!hasCoverage) {
        missingAnchors.push({
          anchorIndex,
          anchorRybHue: anchorRybHues[anchorIndex],
          anchorStdHue: anchorStdHues[anchorIndex],
          hueName: getHueName(anchorStdHues[anchorIndex]),
        });
      }
    }

    const finalScore = bestScore === 0 ? 0 : bestScore;
    const matchPct = Math.round(Math.max(0, Math.min(100, 100 - finalScore * 1.4)));

    return {
      type,
      baseRotationRyb,
      anchorRybHues,
      anchorStdHues,
      score: finalScore,
      matchPct,
      missingAnchors,
      shifts: shieldedShifts,
    };
  });

  suggestions.sort((a, b) => {
    const diff = a.score - b.score;
    if (Math.abs(diff) > SCORE_TIE_EPS) return diff;
    return TEMPLATE_ORDER.indexOf(a.type) - TEMPLATE_ORDER.indexOf(b.type);
  });

  return suggestions;
}

/** Human-readable effort tier derived from a harmony's weighted shift score. */
export function classifyHarmonyEffort(
  score: number
): "Subtle" | "Moderate" | "Strong" {
  if (score < 10) return "Subtle";
  if (score < 24) return "Moderate";
  return "Strong";
}

/**
 * Detect pairs of unmuted swatches that sit close in standard hue (< 38°)
 * while at least one swatch undergoes an effective hue shift >= 0.8°.
 */
export function detectHueCollisions(
  swatches: ExtractedSwatch[],
  harmonyOrShifts: HarmonySuggestion | SwatchShift[],
  strength: number
): HueCollision[] {
  const s = clampUnit(strength);
  const shiftById = new Map<string, SwatchShift>();
  for (const sh of unwrapShifts(harmonyOrShifts)) {
    shiftById.set(sh.swatchId, sh);
  }

  const active = swatches.filter((sw) => !sw.muted && sw.oklch[1] >= 0.02);
  const collisions: HueCollision[] = [];

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      const distance = Math.abs(shortestAngularDelta(a.stdHue, b.stdHue));
      if (distance >= COLLISION_DISTANCE_DEG) continue;

      const effA = Math.abs((shiftById.get(a.id)?.deltaHueDeg ?? 0) * s);
      const effB = Math.abs((shiftById.get(b.id)?.deltaHueDeg ?? 0) * s);
      if (effA < EFFECTIVE_SHIFT_MIN_DEG && effB < EFFECTIVE_SHIFT_MIN_DEG) {
        continue;
      }

      let mover = a;
      let other = b;
      if (effB >= EFFECTIVE_SHIFT_MIN_DEG && effA < EFFECTIVE_SHIFT_MIN_DEG) {
        mover = b;
        other = a;
      } else if (effA >= EFFECTIVE_SHIFT_MIN_DEG && effB >= EFFECTIVE_SHIFT_MIN_DEG) {
        if (a.isSkinTone && !b.isSkinTone) {
          mover = b;
          other = a;
        } else if (b.isSkinTone && !a.isSkinTone) {
          mover = a;
          other = b;
        } else if (effB > effA) {
          mover = b;
          other = a;
        }
      }

      collisions.push({
        swatchId: mover.id,
        collidesWithId: other.id,
        distanceDeg: round1(distance),
        isSkinRisk: other.isSkinTone,
      });
    }
  }

  return collisions;
}

/**
 * Flag active, non-neutral swatch pairs separated by < 45° in standard hue whose
 * effective Point Color shifts push in opposite directions by at least 4° combined.
 */
export function detectBleedRiskPairs(
  swatches: ExtractedSwatch[],
  shifts: SwatchShift[],
  strength: number
): BleedRiskPair[] {
  const s = clampUnit(strength);
  if (s <= 0) return [];

  const shiftById = new Map<string, SwatchShift>();
  for (const sh of shifts) {
    shiftById.set(sh.swatchId, sh);
  }

  const active = swatches.filter((sw) => !sw.muted && sw.oklch[1] >= 0.02);
  const pairs: BleedRiskPair[] = [];

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      const distance = Math.abs(shortestAngularDelta(a.stdHue, b.stdHue));
      if (distance >= BLEED_DISTANCE_DEG) continue;

      const effA = (shiftById.get(a.id)?.deltaHueDeg ?? 0) * s;
      const effB = (shiftById.get(b.id)?.deltaHueDeg ?? 0) * s;
      const diff = Math.abs(effA - effB);
      if (effA * effB < 0 && diff >= BLEED_DIFF_MIN_DEG) {
        pairs.push({
          swatchAId: a.id,
          swatchBId: b.id,
          distanceDeg: round1(distance),
          deltaADeg: round1(effA),
          deltaBDeg: round1(effB),
          diffDeg: round1(diff),
        });
      }
    }
  }

  return pairs;
}

/**
 * Suggest a subtle 3-way Lightroom Color Grading split tone anchored on
 * missing harmony anchors (when present) or the coolest/warmest template anchors.
 */
export function suggestColorGrading(
  harmony: HarmonySuggestion,
  _swatches: ExtractedSwatch[]
): ColorGradingSuggestion | null {
  const anchors =
    harmony.anchorStdHues && harmony.anchorStdHues.length > 0
      ? harmony.anchorStdHues
      : harmony.anchorRybHues.map((ryb) => fromRybHue(ryb));

  if (anchors.length === 0) return null;

  const roundHue = (h: number): number => Math.round(normalizeHue(h)) % 360;

  let coolestAnchor = anchors[0];
  let warmestAnchor = anchors[0];
  for (const h of anchors) {
    if (warmthScore(h) < warmthScore(coolestAnchor)) coolestAnchor = h;
    if (warmthScore(h) > warmthScore(warmestAnchor)) warmestAnchor = h;
  }

  const missing = harmony.missingAnchors ?? [];
  if (missing.length > 0) {
    const coolMissing = missing
      .filter((m) => warmthScore(m.anchorStdHue) <= 0)
      .sort((a, b) => warmthScore(a.anchorStdHue) - warmthScore(b.anchorStdHue));
    const warmMissing = missing
      .filter((m) => warmthScore(m.anchorStdHue) > 0)
      .sort((a, b) => warmthScore(b.anchorStdHue) - warmthScore(a.anchorStdHue));

    const shadowHue = roundHue(
      coolMissing[0]?.anchorStdHue ?? coolestAnchor
    );
    const highlightHue = roundHue(
      warmMissing[0]?.anchorStdHue ?? warmestAnchor
    );
    const shadowSat = coolMissing.length > 0 ? 18 : 8;
    const highlightSat = warmMissing.length > 0 ? 16 : 8;

    return {
      shadowHue,
      shadowSat,
      highlightHue,
      highlightSat,
      note: `Set Shadows to ${getHueName(shadowHue)} (H ${shadowHue}°, S ${shadowSat}%). Set Highlights to ${getHueName(highlightHue)} (H ${highlightHue}°, S ${highlightSat}%).`,
    };
  }

  if (anchors.length === 1) {
    const hue = roundHue(anchors[0]);
    const name = getHueName(hue);
    return {
      shadowHue: hue,
      shadowSat: 10,
      highlightHue: hue,
      highlightSat: 10,
      note: `Set Shadows and Highlights to ${name} (H ${hue}°, S 10%).`,
    };
  }

  const shadowHue = roundHue(coolestAnchor);
  const highlightHue = roundHue(warmestAnchor);
  const shadowSat = 14;
  const highlightSat = 12;

  return {
    shadowHue,
    shadowSat,
    highlightHue,
    highlightSat,
    note: `Split tone: set Shadows to ${getHueName(shadowHue)} (H ${shadowHue}°, S ${shadowSat}%). Set Highlights to ${getHueName(highlightHue)} (H ${highlightHue}°, S ${highlightSat}%).`,
  };
}

function buildSwatchShiftSteps(
  swatches: ExtractedSwatch[],
  shifts: SwatchShift[],
  strength: number,
  collisions: HueCollision[],
  mergePairs: LrMergePair[] | undefined,
  bleedPairs: BleedRiskPair[] | undefined,
  preferColorMixer: boolean,
  pointColorHueScaleDeg = POINT_COLOR_SPEC.hueShiftScaleDeg
): RecipeStep[] {
  const s = clampUnit(strength);
  const hueScale =
    Number.isFinite(pointColorHueScaleDeg) && pointColorHueScaleDeg > 0
      ? pointColorHueScaleDeg
      : POINT_COLOR_SPEC.hueShiftScaleDeg;
  const shiftById = new Map<string, SwatchShift>();
  for (const sh of shifts) {
    shiftById.set(sh.swatchId, sh);
  }

  const labelById = new Map<string, string>();
  swatches.forEach((sw, idx) => {
    labelById.set(sw.id, formatSwatchLabel(sw, idx));
  });

  const collisionsBySwatch = new Map<string, HueCollision[]>();
  for (const col of collisions) {
    const list = collisionsBySwatch.get(col.swatchId) ?? [];
    list.push(col);
    collisionsBySwatch.set(col.swatchId, list);
  }

  const mergeBySwatch = new Map<string, LrMergePair>();
  for (const pair of mergePairs ?? []) {
    mergeBySwatch.set(pair.swatchId, pair);
  }

  const bleedBySwatch = new Map<string, { partnerId: string; diffDeg: number; distanceDeg: number }[]>();
  for (const pair of bleedPairs ?? []) {
    const listA = bleedBySwatch.get(pair.swatchAId) ?? [];
    listA.push({ partnerId: pair.swatchBId, diffDeg: pair.diffDeg, distanceDeg: pair.distanceDeg });
    bleedBySwatch.set(pair.swatchAId, listA);

    const listB = bleedBySwatch.get(pair.swatchBId) ?? [];
    listB.push({ partnerId: pair.swatchAId, diffDeg: pair.diffDeg, distanceDeg: pair.distanceDeg });
    bleedBySwatch.set(pair.swatchBId, listB);
  }

  const steps: RecipeStep[] = [];

  swatches.forEach((sw, idx) => {
    if (sw.muted || sw.pinned) return;
    const shift = shiftById.get(sw.id);
    if (!shift) return;

    const effHue = shift.deltaHueDeg * s;
    const effSat = shift.deltaSat * s;
    const effLum = shift.deltaLum * s;
    const hasHue = Math.abs(effHue) >= EFFECTIVE_SHIFT_MIN_DEG;
    const hasSat = Math.abs(effSat) >= 0.01;
    const hasLum = Math.abs(effLum) >= 0.01;
    if (!hasHue && !hasSat && !hasLum) return;

    const name = labelById.get(sw.id) ?? formatSwatchLabel(sw, idx);
    const mergePair = mergeBySwatch.get(sw.id);
    if (mergePair) {
      const keeperName = labelById.get(mergePair.mergedIntoId) ?? mergePair.mergedIntoId;
      steps.push({
        id: `recipe-skip-${sw.id}`,
        title: `Skip ${name} (merged)`,
        tool: "Point Color",
        swatchId: sw.id,
        detail: `Do not add ${name} separately. Lightroom Classic merges it into ${keeperName} (dH ${mergePair.distanceH}, dS ${mergePair.distanceS}, dL ${mergePair.distanceL}).`,
      });
      return;
    }

    const parts: string[] = [];
    if (hasHue) {
      const targetName = getHueName(normalizeHue(sw.stdHue + effHue));
      const lrHue = Math.max(-100, Math.min(100, Math.round((effHue / hueScale) * 100)));
      parts.push(
        `shift ${formatSigned(effHue, "°")} toward ${targetName} (Hue Shift ${formatSigned(lrHue)})`
      );
    }
    if (hasSat) {
      parts.push(`Saturation ${formatSigned(effSat * 100)}`);
    }
    if (hasLum) {
      parts.push(`Luminance ${formatSigned(effLum * 100)}`);
    }

    const actionText = parts.join(", ");
    const swCollisions = collisionsBySwatch.get(sw.id) ?? [];
    const swBleeds = bleedBySwatch.get(sw.id) ?? [];

    if (swCollisions.length > 0 || swBleeds.length > 0) {
      const clauses: string[] = [];
      if (swCollisions.length > 0) {
        const uniquePartners = Array.from(
          new Set(swCollisions.map((c) => labelById.get(c.collidesWithId) ?? c.collidesWithId))
        ).join(" and ");
        const hasSkinRisk = swCollisions.some(
          (c) => c.isSkinRisk && c.distanceDeg <= SKIN_MASK_ADVICE_DEG
        );
        const skinWarning = swCollisions.some((c) => c.isSkinRisk)
          ? " to protect skin tones"
          : "";
        clauses.push(`so it does not pull ${uniquePartners}${skinWarning}`);
        if (hasSkinRisk) {
          clauses.push(
            "via Lightroom Mask → Select People → Facial Skin + Body Skin (Invert)"
          );
        }
      }
      if (swBleeds.length > 0) {
        const bleedDesc = swBleeds
          .map((b) => `${labelById.get(b.partnerId) ?? b.partnerId} (${b.diffDeg}° opposite spread)`)
          .join(" and ");
        clauses.push(`to avoid opposite-direction range bleed with ${bleedDesc}`);
      }
      steps.push({
        id: `recipe-swatch-${sw.id}`,
        title: `Isolate ${name}`,
        tool: "Mask + Point Color",
        swatchId: sw.id,
        detail: `Apply a local mask before Point Color on ${name} (${actionText}) ${clauses.join(" and ")}.`,
      });
    } else {
      const useColorMixer =
        preferColorMixer && hasHue && !hasSat && !hasLum && Math.abs(effHue) <= 12 && !sw.isSkinTone;
      const tool: RecipeStep["tool"] = useColorMixer ? "Color Mixer" : "Point Color";
      steps.push({
        id: `recipe-swatch-${sw.id}`,
        title: `Adjust ${name}`,
        tool,
        swatchId: sw.id,
        detail: `In ${tool}, select ${name}. Then ${actionText}.`,
      });
    }
  });

  return steps;
}

/**
 * Generate a plain-English Lightroom Classic adjustment recipe for the active
 * harmony, collisions, LR merges, bleed risks, missing anchors, and tonal casts.
 */
export function buildLightroomRecipe(
  swatches: ExtractedSwatch[],
  harmony: HarmonySuggestion,
  strength: number,
  collisions: HueCollision[],
  toneSamples?: ToneSample[],
  mergePairs?: LrMergePair[],
  bleedPairs?: BleedRiskPair[],
  pointColorHueScaleDeg = POINT_COLOR_SPEC.hueShiftScaleDeg
): RecipeStep[] {
  const steps = buildSwatchShiftSteps(
    swatches,
    harmony.shifts,
    strength,
    collisions,
    mergePairs,
    bleedPairs,
    true,
    pointColorHueScaleDeg
  );

  if (harmony.missingAnchors && harmony.missingAnchors.length > 0) {
    const missingNames = harmony.missingAnchors.map((m) => m.hueName).join(", ");
    const cg = suggestColorGrading(harmony, swatches);
    steps.push({
      id: "recipe-color-grading",
      title: `Fill missing ${missingNames}`,
      tool: "Color Grading",
      detail: cg
        ? `No active swatch matches ${missingNames}. ${cg.note}`
        : `No active swatch matches ${missingNames}. Add it with Color Grading wheels or a local mask.`,
    });
  }

  if (toneSamples && toneSamples.length > 0) {
    const casts = toneSamples.filter((t) => !t.isNeutral);
    if (casts.length > 0) {
      const summary = casts.map((t) => `${t.label}: ${t.castDetail}`).join("; ");
      steps.push({
        id: "recipe-rgb-curves",
        title: "Balance tonal cast",
        tool: "RGB Curves",
        detail: `Detected tint (${summary}). Adjust the matching R/G/B curve shadow or highlight point.`,
      });
    }
  }

  return steps;
}

/**
 * Generate plain-English Lightroom Classic steps for Reference Matching, covering
 * Point Color shifts, Mask + Point Color for collisions/bleed risks, skip notes
 * for LR-merged swatches, missing reference hues, and tonal zone tint gaps.
 */
export function buildReferenceRecipe(
  swatches: ExtractedSwatch[],
  matchResult: ReferenceMatchResult,
  strength: number,
  collisions: HueCollision[],
  mergePairs?: LrMergePair[],
  bleedPairs?: BleedRiskPair[],
  pointColorHueScaleDeg = POINT_COLOR_SPEC.hueShiftScaleDeg
): RecipeStep[] {
  const steps = buildSwatchShiftSteps(
    swatches,
    matchResult.shifts,
    strength,
    collisions,
    mergePairs,
    bleedPairs,
    false,
    pointColorHueScaleDeg
  );

  if (matchResult.missingRefHues.length > 0) {
    const names = Array.from(
      new Set(matchResult.missingRefHues.map((m) => m.hueName))
    ).join(", ");
    steps.push({
      id: "recipe-ref-missing",
      title: `Add reference ${names}`,
      tool: "Color Grading",
      detail: `Reference has ${names}, but no source swatch matches. Add it with Color Grading wheels or a local mask.`,
    });
  }

  const gapZones = matchResult.zoneTintGaps.filter((g) => g.hasGap);
  if (gapZones.length > 0) {
    const summary = gapZones.map((g) => `${g.label}: ${g.directionNote}`).join("; ");
    steps.push({
      id: "recipe-ref-zones",
      title: "Match tonal tint gaps",
      tool: "RGB Curves",
      detail: `Tone tint differs from reference (${summary}). Use Color Grading wheels or RGB Curves to match each zone.`,
    });
  }

  return steps;
}

const LR_MERGE_HUE_01 = 0.025; // ~9° (live-verified LrC addPointColorSwatch merge radius)
const LR_MERGE_SAT = 0.12;
const LR_MERGE_LUM = 0.12;

function round4(value: number): number {
  const r = Math.round(value * 10000) / 10000;
  return r === 0 ? 0 : r;
}

/**
 * Predict which lower-weight active swatches Lightroom Classic's
 * `addPointColorSwatch` will merge/deduplicate into higher-weight swatches
 * using the live-verified bounds (`dH <= 0.025`, `dS <= 0.12`, `dL <= 0.12`).
 */
export function detectLrMergeClusters(
  swatches: ExtractedSwatch[],
  harmonyOrShifts: HarmonySuggestion | SwatchShift[] | null,
  strength: number
): LrMergePair[] {
  const shifts = unwrapShifts(harmonyOrShifts);
  if (shifts.length === 0) return [];
  const s = clampUnit(strength);
  if (s <= 0) return [];

  const shiftById = new Map<string, SwatchShift>();
  for (const sh of shifts) {
    shiftById.set(sh.swatchId, sh);
  }

  interface Candidate {
    sw: ExtractedSwatch;
    order: number;
    h01: number;
    sat: number;
    lum: number;
  }

  const candidates: Candidate[] = [];
  swatches.forEach((sw, order) => {
    if (sw.muted || sw.pinned) return;
    const shift = shiftById.get(sw.id);
    if (!shift) return;
    const effHue = Math.abs(shift.deltaHueDeg * s);
    const effSat = Math.abs(shift.deltaSat * s);
    const effLum = Math.abs(shift.deltaLum * s);
    if (effHue < 0.05 && effSat < 0.001 && effLum < 0.001) return;

    const [, sat, lum] = rgbToHsl(sw.rgb[0], sw.rgb[1], sw.rgb[2]);
    candidates.push({
      sw,
      order,
      h01: normalizeHue(sw.stdHue) / 360,
      sat,
      lum,
    });
  });

  candidates.sort((a, b) => {
    const diff = b.sw.weight - a.sw.weight;
    if (Math.abs(diff) > 1e-12) return diff;
    return a.order - b.order;
  });

  const kept: Candidate[] = [];
  const merges: LrMergePair[] = [];

  for (const cand of candidates) {
    let matched: { keeper: Candidate; dH: number; dS: number; dL: number } | null = null;
    for (const keeper of kept) {
      let dH = Math.abs(cand.h01 - keeper.h01);
      if (dH > 0.5) dH = 1 - dH;
      const dS = Math.abs(cand.sat - keeper.sat);
      const dL = Math.abs(cand.lum - keeper.lum);
      if (dH <= LR_MERGE_HUE_01 && dS <= LR_MERGE_SAT && dL <= LR_MERGE_LUM) {
        matched = { keeper, dH, dS, dL };
        break;
      }
    }

    if (matched) {
      merges.push({
        swatchId: cand.sw.id,
        mergedIntoId: matched.keeper.sw.id,
        distanceH: round4(matched.dH),
        distanceS: round4(matched.dS),
        distanceL: round4(matched.dL),
      });
    } else {
      kept.push(cand);
    }
  }

  return merges;
}
