import { describe, expect, it } from "vitest";
import {
  applyGuardrailsToShift,
  applySkinShield,
  buildLightroomRecipe,
  computeSkinShieldRanges,
  buildReferenceRecipe,
  classifyHarmonyEffort,
  detectBleedRiskPairs,
  detectHueCollisions,
  detectLrMergeClusters,
  hslToRgb,
  resolveHarmonies,
  rgbToOklab,
  rgbToOklch,
  scaleShiftByStrength,
  suggestColorGrading,
  toRybHue,
} from "../../src/engine";
import {
  DEFAULT_GUARDRAIL_CONFIG,
  HARMONY_LABELS,
  HARMONY_MOODS,
  HARMONY_TEMPLATES,
  type ExtractedSwatch,
  type HarmonySuggestion,
  type ReferenceMatchResult,
  type ToneSample,
} from "../../src/types/contract";

function makeSwatch(
  id: string,
  stdHue: number,
  weight: number,
  opts?: Partial<Pick<ExtractedSwatch, "pinned" | "muted" | "isSkinTone" | "label">> & {
    sat?: number;
    lum?: number;
  }
): ExtractedSwatch {
  const rgb = hslToRgb(stdHue, opts?.sat ?? 0.85, opts?.lum ?? 0.5);
  return {
    id,
    rgb,
    oklab: rgbToOklab(rgb[0], rgb[1], rgb[2]),
    oklch: rgbToOklch(rgb[0], rgb[1], rgb[2]),
    stdHue,
    rybHue: toRybHue(stdHue),
    areaFraction: weight,
    weight,
    isSkinTone: opts?.isSkinTone ?? false,
    pinned: opts?.pinned ?? false,
    muted: opts?.muted ?? false,
    label: opts?.label,
  };
}

describe("harmonies & guardrails", () => {
  it("ranks complementary #1 with near-zero shift for orange + blue image", () => {
    const orange = makeSwatch("swatch-0", 30, 0.55); // 60° RYB
    const blue = makeSwatch("swatch-1", 240, 0.45); // 240° RYB

    const harmonies = resolveHarmonies([orange, blue]);
    expect(harmonies).toHaveLength(6);
    expect(harmonies[0].type).toBe("complementary");
    expect(harmonies[0].score).toBeLessThan(0.5);
    expect(harmonies[0].matchPct).toBe(100);
    expect(harmonies[0].anchorStdHues).toHaveLength(2);
    expect(harmonies[0].missingAnchors).toEqual([]);
    for (const shift of harmonies[0].shifts) {
      expect(Math.abs(shift.deltaHueDeg)).toBeLessThan(0.5);
    }
  });

  it("forces deltaHueDeg === 0 on pinned swatch and aligns anchor to it", () => {
    const pinnedSwatch = makeSwatch("swatch-0", 20, 0.6, { pinned: true }); // 40° RYB
    const otherSwatch = makeSwatch("swatch-1", 200, 0.4); // 220°? Let's check

    const harmonies = resolveHarmonies([pinnedSwatch, otherSwatch]);
    for (const h of harmonies) {
      const pinnedShift = h.shifts.find((s) => s.swatchId === "swatch-0")!;
      expect(pinnedShift.deltaHueDeg).toBe(0);
      expect(pinnedShift.targetRybHue).toBeCloseTo(pinnedSwatch.rybHue, 5);
      expect(pinnedShift.targetStdHue).toBeCloseTo(pinnedSwatch.stdHue, 5);

      // At least one anchor matches primary pin's RYB hue exactly
      const aligns = h.anchorRybHues.some(
        (anchor) => Math.abs(anchor - pinnedSwatch.rybHue) < 1e-6
      );
      expect(aligns).toBe(true);
    }
  });

  it("ignores muted swatches and gives them zero shift", () => {
    const orange = makeSwatch("swatch-0", 30, 0.5);
    const blue = makeSwatch("swatch-1", 240, 0.3);
    const mutedGreen = makeSwatch("swatch-2", 120, 0.2, { muted: true });

    const harmonies = resolveHarmonies([orange, blue, mutedGreen]);
    expect(harmonies[0].type).toBe("complementary");
    expect(harmonies[0].score).toBeLessThan(0.5);
    const greenShift = harmonies[0].shifts.find((s) => s.swatchId === "swatch-2")!;
    expect(greenShift.deltaHueDeg).toBe(0);
  });

  it("clamps skin-tone swatch shifts to mild ±1.5° default and shields neighboring shifts", () => {
    const skin = makeSwatch("skin", 28, 0.5, { isSkinTone: true, sat: 0.45, lum: 0.65 });

    const clampedPos = applyGuardrailsToShift(skin, 18, DEFAULT_GUARDRAIL_CONFIG);
    const clampedNeg = applyGuardrailsToShift(skin, -18, DEFAULT_GUARDRAIL_CONFIG);
    expect(clampedPos).toBe(1.5);
    expect(clampedNeg).toBe(-1.5);

    const unclamped = applyGuardrailsToShift(skin, 18, {
      ...DEFAULT_GUARDRAIL_CONFIG,
      skinToneProtection: false,
    });
    expect(unclamped).toBe(18);

    // Through full solver with a conflicting anchor
    const cyan = makeSwatch("cyan", 190, 0.5);
    const harmonies = resolveHarmonies([skin, cyan], {
      skinToneProtection: true,
      maxSkinHueShiftDeg: 1.5,
      maxHueShiftDeg: 25,
    });
    for (const h of harmonies) {
      const skinShift = h.shifts.find((s) => s.swatchId === "skin")!;
      expect(Math.abs(skinShift.deltaHueDeg)).toBeLessThanOrEqual(1.5);
    }

    // Directional Skin Shield: moving toward skin is tapered harder than moving away
    const neighbor = makeSwatch("neighbor", 44, 0.3, { sat: 0.5, lum: 0.5 }); // 16° from skin
    const far = makeSwatch("far", 210, 0.2, { sat: 0.5, lum: 0.5 });
    const rawToward = [
      { swatchId: "skin", targetRybHue: 56, targetStdHue: 28, deltaHueDeg: 0, deltaSat: 0, deltaLum: 0 },
      { swatchId: "neighbor", targetRybHue: 54, targetStdHue: 24, deltaHueDeg: -20, deltaSat: 0, deltaLum: 0 },
      { swatchId: "far", targetRybHue: 230, targetStdHue: 220, deltaHueDeg: 10, deltaSat: 0, deltaLum: 0 },
    ];
    const rawAway = [
      rawToward[0],
      { swatchId: "neighbor", targetRybHue: 120, targetStdHue: 64, deltaHueDeg: 20, deltaSat: 0, deltaLum: 0 },
      rawToward[2],
    ];
    const shieldedToward = applySkinShield([skin, neighbor, far], rawToward, DEFAULT_GUARDRAIL_CONFIG);
    const shieldedAway = applySkinShield([skin, neighbor, far], rawAway, DEFAULT_GUARDRAIL_CONFIG);
    expect(Math.abs(shieldedToward[1].deltaHueDeg)).toBeLessThan(
      Math.abs(shieldedAway[1].deltaHueDeg)
    );
    expect(Math.abs(shieldedAway[1].deltaHueDeg)).toBeLessThan(20);
    expect(shieldedToward[2].deltaHueDeg).toBe(10); // far swatch untouched

    // Automatic RangeAmount narrowing on skin-adjacent swatch
    const ranges = computeSkinShieldRanges([skin, neighbor, far], true);
    expect(ranges.neighbor).toBeLessThan(0.5);
    expect(ranges.neighbor).toBeGreaterThanOrEqual(0.25);
    expect(ranges.skin).toBeUndefined();
    expect(ranges.far).toBeUndefined();
    expect(computeSkinShieldRanges([skin, neighbor, far], false)).toEqual({});

    // Recipe cites Lightroom AI skin mask invert workflow for close skin risk
    const recipe = buildLightroomRecipe(
      [skin, neighbor, far],
      {
        type: "complementary",
        baseRotationRyb: 56,
        anchorRybHues: [56, 236],
        score: 12,
        shifts: shieldedToward,
      },
      1,
      [{ swatchId: "neighbor", collidesWithId: "skin", distanceDeg: 16, isSkinRisk: true }]
    );
    const neighborStep = recipe.find((step) => step.swatchId === "neighbor")!;
    expect(neighborStep.detail).toContain("Select People");
    expect(neighborStep.detail).toContain("Facial Skin + Body Skin (Invert)");
  });

  it("enforces global max hue shift cap of ±25°", () => {
    const s = makeSwatch("s", 100, 0.5);
    expect(applyGuardrailsToShift(s, 45, DEFAULT_GUARDRAIL_CONFIG)).toBe(25);
    expect(applyGuardrailsToShift(s, -60, DEFAULT_GUARDRAIL_CONFIG)).toBe(-25);

    const swatches = [
      makeSwatch("a", 0, 0.34),
      makeSwatch("b", 120, 0.33),
      makeSwatch("c", 220, 0.33),
    ];
    const harmonies = resolveHarmonies(swatches, { maxHueShiftDeg: 25 });
    for (const h of harmonies) {
      for (const sh of h.shifts) {
        expect(Math.abs(sh.deltaHueDeg)).toBeLessThanOrEqual(25);
      }
    }
  });

  it("scales shifts linearly by strength clamped to [0, 1]", () => {
    const shift = {
      swatchId: "swatch-0",
      targetRybHue: 60,
      targetStdHue: 30,
      deltaHueDeg: 20,
      deltaSat: -0.1,
      deltaLum: 0.05,
    };
    expect(scaleShiftByStrength(shift, 0)).toEqual({
      deltaHueDeg: 0,
      deltaSat: 0,
      deltaLum: 0,
    });
    expect(scaleShiftByStrength(shift, 0.5)).toEqual({
      deltaHueDeg: 10,
      deltaSat: -0.05,
      deltaLum: 0.025,
    });
    expect(scaleShiftByStrength(shift, 1)).toEqual({
      deltaHueDeg: 20,
      deltaSat: -0.1,
      deltaLum: 0.05,
    });
    expect(scaleShiftByStrength(shift, 2.5)).toEqual({
      deltaHueDeg: 20,
      deltaSat: -0.1,
      deltaLum: 0.05,
    });
    expect(scaleShiftByStrength(shift, -1)).toEqual({
      deltaHueDeg: 0,
      deltaSat: 0,
      deltaLum: 0,
    });
  });

  it("classifies effort tiers accurately", () => {
    expect(classifyHarmonyEffort(0)).toBe("Subtle");
    expect(classifyHarmonyEffort(9.99)).toBe("Subtle");
    expect(classifyHarmonyEffort(10)).toBe("Moderate");
    expect(classifyHarmonyEffort(23.9)).toBe("Moderate");
    expect(classifyHarmonyEffort(24)).toBe("Strong");
  });

  it("includes monochromatic template, label, and mood metadata", () => {
    expect(HARMONY_TEMPLATES.monochromatic).toEqual([0]);
    expect(HARMONY_LABELS.monochromatic).toBe("Monochromatic");
    expect(HARMONY_MOODS.monochromatic).toBe("Quiet & atmospheric");

    const mono = resolveHarmonies([makeSwatch("s0", 210, 1)]).find(
      (h) => h.type === "monochromatic"
    )!;
    expect(mono).toBeDefined();
    expect(mono.anchorRybHues).toHaveLength(1);
    expect(mono.anchorStdHues).toHaveLength(1);
    expect(mono.score).toBe(0);
    expect(mono.matchPct).toBe(100);
    expect(mono.missingAnchors).toEqual([]);
  });

  it("solves directly in stdHue space when wheelMode is rgb", () => {
    // 0° red and 180° cyan are exact RGB complements (not RYB complements!)
    const red = makeSwatch("r", 0, 0.5);
    const cyan = makeSwatch("c", 180, 0.5);

    const rgbComp = resolveHarmonies([red, cyan], undefined, {
      wheelMode: "rgb",
    }).find((h) => h.type === "complementary")!;
    expect(rgbComp.score).toBeCloseTo(0, 5);
    expect(rgbComp.matchPct).toBe(100);
    expect(rgbComp.anchorStdHues).toEqual([0, 180]);
    expect(rgbComp.anchorRybHues).toEqual([toRybHue(0), toRybHue(180)]);
    expect(rgbComp.missingAnchors).toEqual([]);

    const rybComp = resolveHarmonies([red, cyan], undefined, {
      wheelMode: "ryb",
    }).find((h) => h.type === "complementary")!;
    expect(rybComp.score).toBeGreaterThan(10);
  });

  it("honors rotationOverrideDeg and swatchAnchorOverrides", () => {
    const a = makeSwatch("a", 30, 0.5); // 60° RYB
    const b = makeSwatch("b", 210, 0.5); // 225° RYB

    const pinnedRot = resolveHarmonies([a, b], undefined, {
      wheelMode: "rgb",
      rotationOverrideDeg: 40,
    }).find((h) => h.type === "complementary")!;
    expect(pinnedRot.anchorStdHues).toEqual([40, 220]);
    expect(pinnedRot.matchPct).toBe(Math.round(100 - 10 * 1.4));

    // Force swatch "a" (30° std) onto anchor index 1 (220° std -> clamped -25°)
    const overridden = resolveHarmonies([a, b], undefined, {
      wheelMode: "rgb",
      rotationOverrideDeg: 40,
      swatchAnchorOverrides: { a: 1 },
    }).find((h) => h.type === "complementary")!;
    const shiftA = overridden.shifts.find((s) => s.swatchId === "a")!;
    expect(shiftA.targetAnchorIndex).toBe(1);
    expect(shiftA.deltaHueDeg).toBe(-25);
  });

  it("reports missingAnchors when no active swatch is within 40°", () => {
    const orange = makeSwatch("o", 30, 0.7);
    const mutedBlue = makeSwatch("b", 240, 0.3, { muted: true });

    const comp = resolveHarmonies([orange, mutedBlue]).find(
      (h) => h.type === "complementary"
    )!;
    expect(comp.missingAnchors).toHaveLength(1);
    expect(comp.missingAnchors![0].anchorRybHue).toBeCloseTo(240, 5);
    expect(comp.missingAnchors![0].anchorStdHue).toBeCloseTo(240, 5);
    expect(comp.missingAnchors![0].hueName).toBe("blue");

    // Explicit anchor override moves coverage from anchor 0 to anchor 1
    const reassigned = resolveHarmonies([orange], undefined, {
      wheelMode: "rgb",
      rotationOverrideDeg: 30,
      swatchAnchorOverrides: { o: 1 },
    }).find((h) => h.type === "complementary")!;
    expect(reassigned.missingAnchors).toHaveLength(1);
    expect(reassigned.missingAnchors![0].anchorIndex).toBe(0);
    expect(reassigned.missingAnchors![0].anchorStdHue).toBeCloseTo(30, 5);
  });

  it("computes matchPct accurately using score formula", () => {
    const a = makeSwatch("a", 0, 1);
    const comp = resolveHarmonies([a], undefined, {
      wheelMode: "rgb",
      rotationOverrideDeg: 25,
    }).find((h) => h.type === "complementary")!;
    expect(comp.score).toBeCloseTo(25, 5);
    expect(comp.matchPct).toBe(65);

    const far = resolveHarmonies([a], undefined, {
      wheelMode: "rgb",
      rotationOverrideDeg: 90,
    }).find((h) => h.type === "monochromatic")!;
    expect(far.matchPct).toBe(0);
  });

  it("detects hue collisions and flags skin-tone risks", () => {
    const lantern = makeSwatch("s0", 12, 0.5, { label: "Lantern" });
    const skin = makeSwatch("s1", 32, 0.5, {
      isSkinTone: true,
      pinned: true,
      label: "Portrait skin",
    });
    const farBlue = makeSwatch("s2", 240, 0.5);

    const harmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 60,
      anchorRybHues: [60, 240],
      anchorStdHues: [30, 240],
      score: 6,
      shifts: [
        { swatchId: "s0", targetRybHue: 60, targetStdHue: 30, deltaHueDeg: 18, deltaSat: 0, deltaLum: 0 },
        { swatchId: "s1", targetRybHue: 60, targetStdHue: 32, deltaHueDeg: 0, deltaSat: 0, deltaLum: 0 },
        { swatchId: "s2", targetRybHue: 240, targetStdHue: 240, deltaHueDeg: 0, deltaSat: 0, deltaLum: 0 },
      ],
    };

    const cols = detectHueCollisions([lantern, skin, farBlue], harmony, 0.75);
    expect(cols).toHaveLength(1);
    expect(cols[0]).toEqual({
      swatchId: "s0",
      collidesWithId: "s1",
      distanceDeg: 20,
      isSkinRisk: true,
    });

    // At very low strength (< 0.8° effective shift), collision disappears
    expect(detectHueCollisions([lantern, skin, farBlue], harmony, 0.03)).toEqual([]);

    // Near-neutral/gray swatch (oklch C < 0.02, arbitrary stdHue = 0) does not falsely collide
    const gray = makeSwatch("gray", 0, 0.2, { sat: 0, lum: 0.5 });
    const grayHarmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 60,
      anchorRybHues: [60, 240],
      anchorStdHues: [30, 240],
      score: 10,
      shifts: [
        { swatchId: "s0", targetRybHue: 60, targetStdHue: 30, deltaHueDeg: 18, deltaSat: 0, deltaLum: 0 },
        { swatchId: "gray", targetRybHue: 0, targetStdHue: 0, deltaHueDeg: 0, deltaSat: 0, deltaLum: 0 },
      ],
    };
    expect(detectHueCollisions([lantern, gray], grayHarmony, 1)).toEqual([]);
  });

  it("suggests color grading anchored on missing anchors or extremes", () => {
    const orange = makeSwatch("o", 30, 1);
    const withMissing = resolveHarmonies([orange]).find(
      (h) => h.type === "complementary"
    )!;
    const cgMissing = suggestColorGrading(withMissing, [orange]);
    expect(cgMissing).not.toBeNull();
    expect(cgMissing!.shadowHue).toBe(240);
    expect(cgMissing!.shadowSat).toBe(18);
    expect(cgMissing!.note.toLowerCase()).toContain("blue");

    const fullComp = resolveHarmonies([orange, makeSwatch("b", 240, 0.5)]).find(
      (h) => h.type === "complementary"
    )!;
    const cgFull = suggestColorGrading(fullComp, [orange, makeSwatch("b", 240, 0.5)]);
    expect(cgFull).not.toBeNull();
    expect(cgFull!.shadowHue).toBe(240);
    expect(cgFull!.highlightHue).toBe(30);
  });

  it("builds a plain-English Lightroom recipe covering collisions, clean shifts, missing anchors, and tone casts", () => {
    const lantern = makeSwatch("s0", 12, 0.4, { label: "Lantern" });
    const skin = makeSwatch("s1", 32, 0.3, { isSkinTone: true, pinned: true });
    const sky = makeSwatch("s2", 190, 0.3);

    const harmony: HarmonySuggestion = {
      type: "triadic",
      baseRotationRyb: 60,
      anchorRybHues: [60, 180, 300],
      anchorStdHues: [30, 120, 270],
      score: 12,
      missingAnchors: [
        { anchorIndex: 2, anchorRybHue: 300, anchorStdHue: 270, hueName: "violet" },
      ],
      shifts: [
        { swatchId: "s0", targetRybHue: 60, targetStdHue: 24, deltaHueDeg: 12, deltaSat: 0, deltaLum: 0 },
        { swatchId: "s1", targetRybHue: 60, targetStdHue: 32, deltaHueDeg: 0, deltaSat: 0, deltaLum: 0 },
        { swatchId: "s2", targetRybHue: 205, targetStdHue: 182, deltaHueDeg: -8, deltaSat: 0, deltaLum: 0 },
      ],
    };

    const toneSamples: ToneSample[] = [
      {
        id: "highlight",
        label: "Highlights",
        rgb: [250, 238, 246],
        oklch: [0.95, 0.025, 340],
        stdHue: 320,
        rybHue: 340,
        hueName: "magenta",
        castDetail: "Near-white · slight magenta cast",
        isNeutral: false,
        pixelCount: 1200,
      },
    ];

    const collisions = detectHueCollisions([lantern, skin, sky], harmony, 1);
    const steps = buildLightroomRecipe(
      [lantern, skin, sky],
      harmony,
      1,
      collisions,
      toneSamples
    );

    const lanternStep = steps.find((st) => st.swatchId === "s0")!;
    expect(lanternStep.tool).toBe("Mask + Point Color");
    expect(lanternStep.detail).toContain("Lantern");
    expect(lanternStep.detail).toContain("#2");
    expect(lanternStep.detail).toContain("skin");

    const skyStep = steps.find((st) => st.swatchId === "s2")!;
    expect(skyStep.tool).toBe("Color Mixer");
    expect(skyStep.detail).toContain("#3");

    const cgStep = steps.find((st) => st.tool === "Color Grading")!;
    expect(cgStep.detail).toContain("violet");

    const curvesStep = steps.find((st) => st.tool === "RGB Curves")!;
    expect(curvesStep.detail).toContain("Highlights");
  });

  it("predicts Lightroom Classic near-duplicate merge clusters using live-verified bounds", () => {
    // Reproduces live Log 2 (11:01:15): [1] (H=0.5720, S=0.2933, L=0.2941) vs [2] (H=0.5625, S=0.3774, L=0.2078)
    const s1: ExtractedSwatch = {
      ...makeSwatch("s1", 0.572 * 360, 0.5, { sat: 0.2933, lum: 0.2941 }),
    };
    const s2: ExtractedSwatch = {
      ...makeSwatch("s2", 0.5625 * 360, 0.3, { sat: 0.3774, lum: 0.2078 }),
    };
    // Distinct blue swatch far apart in lightness (control pair)
    const s3: ExtractedSwatch = {
      ...makeSwatch("s3", 0.57 * 360, 0.2, { sat: 0.3, lum: 0.6 }),
    };

    const harmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 60,
      anchorRybHues: [60, 240],
      anchorStdHues: [30, 240],
      score: 10,
      shifts: [
        { swatchId: "s1", targetRybHue: 205, targetStdHue: 202, deltaHueDeg: -4, deltaSat: 0, deltaLum: 0 },
        { swatchId: "s2", targetRybHue: 208, targetStdHue: 206, deltaHueDeg: 3, deltaSat: 0, deltaLum: 0 },
        { swatchId: "s3", targetRybHue: 205, targetStdHue: 202, deltaHueDeg: -4, deltaSat: 0, deltaLum: 0 },
      ],
    };

    const merges = detectLrMergeClusters([s1, s2, s3], harmony, 1);
    expect(merges).toHaveLength(1);
    expect(merges[0].swatchId).toBe("s2");
    expect(merges[0].mergedIntoId).toBe("s1");
    expect(merges[0].distanceH).toBeLessThanOrEqual(0.025);
    expect(merges[0].distanceS).toBeLessThanOrEqual(0.12);
    expect(merges[0].distanceL).toBeLessThanOrEqual(0.12);

    // At 0 strength or null harmony, nothing is serialized or merged
    expect(detectLrMergeClusters([s1, s2, s3], harmony, 0)).toEqual([]);
    expect(detectLrMergeClusters([s1, s2, s3], null, 1)).toEqual([]);
    // Also works when given raw SwatchShift[] directly
    expect(detectLrMergeClusters([s1, s2, s3], harmony.shifts, 1)).toHaveLength(1);
  });

  it("flags opposite-direction bleed risk pairs within < 45° and >= 4° combined spread", () => {
    const a = makeSwatch("a", 20, 0.5);
    const b = makeSwatch("b", 50, 0.5); // 30° away (< 45°)
    const far = makeSwatch("c", 200, 0.5);
    const neutral = makeSwatch("n", 25, 0.2, { sat: 0, lum: 0.5 });

    const shifts = [
      { swatchId: "a", targetRybHue: 50, targetStdHue: 25, deltaHueDeg: 5, deltaSat: 0, deltaLum: 0 },
      { swatchId: "b", targetRybHue: 90, targetStdHue: 45, deltaHueDeg: -5, deltaSat: 0, deltaLum: 0 },
      { swatchId: "c", targetRybHue: 220, targetStdHue: 210, deltaHueDeg: 10, deltaSat: 0, deltaLum: 0 },
      { swatchId: "n", targetRybHue: 0, targetStdHue: 10, deltaHueDeg: -15, deltaSat: 0, deltaLum: 0 },
    ];

    const risks = detectBleedRiskPairs([a, b, far, neutral], shifts, 1);
    expect(risks).toEqual([
      {
        swatchAId: "a",
        swatchBId: "b",
        distanceDeg: 30,
        deltaADeg: 5,
        deltaBDeg: -5,
        diffDeg: 10,
      },
    ]);

    // At strength 0.3, diff is 3° (< 4°) -> not flagged
    expect(detectBleedRiskPairs([a, b, far, neutral], shifts, 0.3)).toEqual([]);
  });

  it("builds reference recipe and enriched harmony recipe with merges, bleed risks, missing hues, and zone gaps", () => {
    const a = makeSwatch("a", 20, 0.5, { label: "Rust" });
    const b = makeSwatch("b", 50, 0.3, { label: "Gold" });
    const dup = makeSwatch("dup", 22, 0.2, { sat: 0.82, lum: 0.51, label: "Brick" });

    const matchResult: ReferenceMatchResult = {
      shifts: [
        { swatchId: "a", targetRybHue: 30, targetStdHue: 15, deltaHueDeg: -5, deltaSat: 0, deltaLum: 0 },
        { swatchId: "b", targetRybHue: 110, targetStdHue: 56, deltaHueDeg: 6, deltaSat: 0, deltaLum: 0 },
        { swatchId: "dup", targetRybHue: 30, targetStdHue: 15, deltaHueDeg: -7, deltaSat: 0, deltaLum: 0 },
      ],
      anchorRybHues: [30, 110, 240],
      anchorStdHues: [15, 56, 240],
      targetHexBySwatchId: {},
      missingRefHues: [{ index: 2, rybHue: 240, stdHue: 240, hueName: "blue", hex: "#0055ff" }],
      zoneTintGaps: [
        {
          zone: "shadow",
          label: "Shadows",
          sourceSample: null,
          referenceSample: null,
          deltaHueDeg: null,
          directionNote: "Ref adds blue tint",
          hasGap: true,
        },
      ],
      matchPct: 82,
    };

    const mergePairs = detectLrMergeClusters([a, b, dup], matchResult.shifts, 1);
    const bleedPairs = detectBleedRiskPairs([a, b, dup], matchResult.shifts, 1);
    const collisions = detectHueCollisions([a, b, dup], matchResult.shifts, 1);

    const refSteps = buildReferenceRecipe(
      [a, b, dup],
      matchResult,
      1,
      collisions,
      mergePairs,
      bleedPairs
    );

    expect(refSteps.find((s) => s.swatchId === "a")?.tool).toBe("Mask + Point Color");
    expect(refSteps.find((s) => s.swatchId === "a")?.detail).toContain("bleed");
    expect(refSteps.find((s) => s.swatchId === "dup")?.title).toContain("Skip");
    expect(refSteps.find((s) => s.tool === "Color Grading")?.detail).toContain("blue");
    expect(refSteps.find((s) => s.tool === "RGB Curves")?.detail).toContain("Ref adds blue tint");

    const harmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 60,
      anchorRybHues: [60, 240],
      score: 10,
      shifts: matchResult.shifts,
    };
    const harmonySteps = buildLightroomRecipe(
      [a, b, dup],
      harmony,
      1,
      collisions,
      undefined,
      mergePairs,
      bleedPairs
    );
    expect(harmonySteps.find((s) => s.swatchId === "a")?.detail).toContain("bleed");
    expect(harmonySteps.find((s) => s.swatchId === "dup")?.detail).toContain("merges it into");
  });

  it("uses calibrated 35° default and optional pointColorHueScaleDeg in recipe Hue Shift text", () => {
    const sky = makeSwatch("sky", 200, 1);
    const harmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 60,
      anchorRybHues: [60, 240],
      anchorStdHues: [30, 240],
      score: 14,
      shifts: [
        { swatchId: "sky", targetRybHue: 230, targetStdHue: 214, deltaHueDeg: 14, deltaSat: 0, deltaLum: 0 },
      ],
    };

    const calibratedSteps = buildLightroomRecipe([sky], harmony, 1, []);
    // 14 / 35 * 100 = +40
    expect(calibratedSteps[0].detail).toContain("Hue Shift +40");

    const customSteps = buildLightroomRecipe([sky], harmony, 1, [], undefined, undefined, undefined, 70);
    // 14 / 70 * 100 = +20
    expect(customSteps[0].detail).toContain("Hue Shift +20");

    const refSteps = buildReferenceRecipe(
      [sky],
      {
        shifts: harmony.shifts,
        anchorRybHues: [230],
        anchorStdHues: [214],
        targetHexBySwatchId: {},
        missingRefHues: [],
        zoneTintGaps: [],
        matchPct: 86,
      },
      1,
      [],
      undefined,
      undefined,
      50
    );
    // 14 / 50 * 100 = +28
    expect(refSteps[0].detail).toContain("Hue Shift +28");
  });
});
