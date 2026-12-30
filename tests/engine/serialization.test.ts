import { describe, expect, it } from "vitest";
import {
  POINT_COLOR_SPEC,
  buildBatchOutputPayload,
  buildBridgePayload,
  generateXmpPreset,
  hslToRgb,
  rgbToOklab,
  rgbToOklch,
  serializeHarmonyToPointColorTables,
  serializeHarmonyToPointColors,
  serializeShiftsToPointColorTables,
  serializeShiftsToPointColors,
  serializeSwatchToPointColor,
  serializeSwatchToPointColorTable,
  toRybHue,
} from "../../src/engine";
import type {
  ExtractedSwatch,
  HarmonySuggestion,
  SeriesFrame,
  SwatchShift,
} from "../../src/types/contract";

function makeSwatch(
  id: string,
  stdHue: number,
  opts?: Partial<Pick<ExtractedSwatch, "pinned" | "muted">>
): ExtractedSwatch {
  const rgb = hslToRgb(stdHue, 0.6, 0.5);
  return {
    id,
    rgb,
    oklab: rgbToOklab(rgb[0], rgb[1], rgb[2]),
    oklch: rgbToOklch(rgb[0], rgb[1], rgb[2]),
    stdHue,
    rybHue: toRybHue(stdHue),
    areaFraction: 0.5,
    weight: 0.5,
    isSkinTone: false,
    pinned: opts?.pinned ?? false,
    muted: opts?.muted ?? false,
  };
}

describe("pointColorSerializer & xmpExporter", () => {
  it("serializes a shifted swatch into 19 comma-separated numeric fields at 6 decimals", () => {
    const sw = makeSwatch("swatch-0", 30);
    const shift: SwatchShift = {
      swatchId: "swatch-0",
      targetRybHue: 68,
      targetStdHue: 38,
      deltaHueDeg: 8,
      deltaSat: 0,
      deltaLum: 0,
    };

    const str = serializeSwatchToPointColor(sw, shift, 0.75);
    expect(str).not.toBeNull();
    const parts = str!.split(", ");
    expect(parts).toHaveLength(19);
    for (const p of parts) {
      expect(p).toMatch(/^-?\d+\.\d{6}$/);
      expect(Number.isFinite(Number(p))).toBe(true);
    }

    expect(Number(parts[0])).toBeCloseTo(30 / 360, 5);
    expect(Number(parts[3])).toBeCloseTo((8 * 0.75) / 35, 5);
    expect(parts[6]).toBe("0.000000");
    expect(parts[7]).toBe("0.330000");
    expect(parts[8]).toBe("0.670000");
    expect(parts[9]).toBe("1.000000");
    expect(parts[12]).toBe("1.000000");
    expect(parts[13]).toBe("1.000000");
    expect(parts[16]).toBe("1.000000");
    expect(parts[17]).toBe("1.000000");
    expect(parts[18]).toBe("0.000000");
  });

  it("supports radians and degrees hue units via spec config", () => {
    const sw = makeSwatch("swatch-0", 90);
    const shift: SwatchShift = {
      swatchId: "swatch-0",
      targetRybHue: 150,
      targetStdHue: 100,
      deltaHueDeg: 10,
      deltaSat: 0,
      deltaLum: 0,
    };

    const radStr = serializeSwatchToPointColor(sw, shift, 1, {
      ...POINT_COLOR_SPEC,
      hueUnit: "radians",
    })!;
    expect(Number(radStr.split(", ")[0])).toBeCloseTo(Math.PI / 2, 5);

    const degStr = serializeSwatchToPointColor(sw, shift, 1, {
      ...POINT_COLOR_SPEC,
      hueUnit: "degrees",
    })!;
    expect(Number(degStr.split(", ")[0])).toBeCloseTo(90, 5);
  });

  it("skips zero shifts, muted swatches, pinned swatches, and 0% strength", () => {
    const active = makeSwatch("s0", 30);
    const muted = makeSwatch("s1", 120, { muted: true });
    const pinned = makeSwatch("s2", 240, { pinned: true });
    const harmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 60,
      anchorRybHues: [60, 240],
      score: 5,
      shifts: [
        { swatchId: "s0", targetRybHue: 65, targetStdHue: 35, deltaHueDeg: 5, deltaSat: 0, deltaLum: 0 },
        { swatchId: "s1", targetRybHue: 185, targetStdHue: 125, deltaHueDeg: 5, deltaSat: 0, deltaLum: 0 },
        { swatchId: "s2", targetRybHue: 245, targetStdHue: 245, deltaHueDeg: 5, deltaSat: 0, deltaLum: 0 },
      ],
    };

    expect(serializeSwatchToPointColor(muted, harmony.shifts[1], 1)).toBeNull();
    expect(serializeSwatchToPointColor(pinned, harmony.shifts[2], 1)).toBeNull();
    expect(
      serializeSwatchToPointColor(
        active,
        { swatchId: "s0", targetRybHue: 60, targetStdHue: 30, deltaHueDeg: 0.01, deltaSat: 0, deltaLum: 0 },
        1
      )
    ).toBeNull();

    expect(serializeHarmonyToPointColors([active, muted, pinned], harmony, 0)).toEqual([]);
    expect(serializeHarmonyToPointColors([active, muted, pinned], harmony, 1)).toHaveLength(1);
    expect(serializeShiftsToPointColors([active, muted, pinned], harmony.shifts, 1)).toHaveLength(1);
  });

  it("builds PointColor-only BridgeOutputPayload and well-formed XMP preset XML", () => {
    const sw1 = makeSwatch("swatch-0", 30);
    const sw2 = makeSwatch("swatch-1", 210);
    const harmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 60,
      anchorRybHues: [60, 240],
      score: 6,
      shifts: [
        { swatchId: "swatch-0", targetRybHue: 60, targetStdHue: 38, deltaHueDeg: 8, deltaSat: 0, deltaLum: 0 },
        { swatchId: "swatch-1", targetRybHue: 240, targetStdHue: 222, deltaHueDeg: 12, deltaSat: 0, deltaLum: 0 },
      ],
    };

    const payload = buildBridgePayload([sw1, sw2], harmony, 0.75, "append", true);
    expect(payload.version).toBe(1);
    expect(payload.applied).toBe(true);
    expect(payload.applyMode).toBe("append");
    expect(payload.harmony).toBe("complementary");
    expect(payload.pointColors).toHaveLength(2);
    expect(payload.pointColorTables).toHaveLength(2);
    expect("colorGrading" in payload).toBe(false);
    expect("toneCurves" in payload).toBe(false);

    const xmp = generateXmpPreset(payload, `Warm & Cool <Test> "1"`);
    expect(xmp).toContain(`<?xml version="1.0" encoding="UTF-8"?>`);
    expect(xmp).toContain(`crs:PresetType="Normal"`);
    expect(xmp).toContain(`crs:SupportsColor="True"`);
    expect(xmp).toContain(`<crs:PointColors>`);
    expect(xmp).toContain(`<rdf:Seq>`);
    expect(xmp).toContain(`Warm &amp; Cool &lt;Test&gt; &quot;1&quot;`);
    expect(xmp).not.toContain(`crs:ColorGradeShadowHue`);
    expect(xmp).not.toContain(`crs:ToneCurvePV2012Red`);
    for (const pc of payload.pointColors) {
      expect(xmp).toContain(`<rdf:li>${pc}</rdf:li>`);
    }

    const cancelled = buildBridgePayload([sw1, sw2], harmony, 0.75, "append", false);
    expect(cancelled.pointColors).toEqual([]);
    expect(cancelled.pointColorTables).toEqual([]);
    const emptyXmp = generateXmpPreset(cancelled);
    expect(emptyXmp).toContain(`<rdf:Seq/>`);
  });

  it("serializes native Lightroom Classic PointColorTable structs matching DSC_0011.NEF without Variance", () => {
    const sw = makeSwatch("swatch-0", 180);
    const shift: SwatchShift = {
      swatchId: "swatch-0",
      targetRybHue: 222,
      targetStdHue: 192,
      deltaHueDeg: 12,
      deltaSat: -0.1,
      deltaLum: 0.05,
    };

    const tbl = serializeSwatchToPointColorTable(sw, shift, 1.0);
    expect(tbl).not.toBeNull();
    expect("Variance" in tbl!).toBe(false);
    expect(tbl!.SrcHue).toBeCloseTo(0.5, 4);
    expect(tbl!.HueShift).toBeCloseTo(12 / 35, 4);
    expect(tbl!.SatScale).toBeCloseTo(-0.1, 4);
    expect(tbl!.LumScale).toBeCloseTo(0.05, 4);
    expect(tbl!.RangeAmount).toBe(0.5);
    expect(tbl!.HueRange).toEqual({
      LowerNone: 0,
      LowerFull: 0.33,
      UpperFull: 0.67,
      UpperNone: 1,
    });
    expect(tbl!.SatRange.UpperFull - tbl!.SatRange.LowerFull).toBeCloseTo(0.36, 4);
    expect(tbl!.LumRange.UpperFull - tbl!.LumRange.LowerFull).toBeCloseTo(0.36, 4);
    expect(tbl!.LumRange.LowerFull).toBeGreaterThanOrEqual(0.1);
    expect(tbl!.LumRange.UpperFull).toBeLessThanOrEqual(0.9);

    const harmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 60,
      anchorRybHues: [60, 240],
      score: 12,
      shifts: [shift],
    };
    expect(serializeHarmonyToPointColorTables([sw], harmony, 0)).toEqual([]);
    expect(serializeHarmonyToPointColorTables([sw], harmony, 0.75)).toHaveLength(1);
    expect(serializeShiftsToPointColorTables([sw], [shift], 0.75)).toHaveLength(1);
  });

  it("builds BatchOutputPayload skipping excluded and tooLittleColor frames", () => {
    const sw = makeSwatch("s0", 30);
    const shift: SwatchShift = {
      swatchId: "s0",
      targetRybHue: 68,
      targetStdHue: 38,
      deltaHueDeg: 8,
      deltaSat: 0,
      deltaLum: 0,
    };
    const makeFrame = (overrides: Partial<SeriesFrame>): SeriesFrame => ({
      id: "f",
      label: "Frame",
      thumbUrl: "",
      swatches: [sw],
      toneSamples: [],
      tooLittleColor: false,
      isHero: false,
      matchPct: 88,
      shifts: [shift],
      skinDrift: null,
      zoneTintGaps: [],
      isOutlier: false,
      includedForApply: true,
      ...overrides,
    });

    const frames: SeriesFrame[] = [
      makeFrame({ id: "f1", matchPct: 92 }),
      makeFrame({ id: "f2", includedForApply: false, matchPct: 60 }),
      makeFrame({ id: "f3", tooLittleColor: true, matchPct: 0 }),
    ];

    const batch = buildBatchOutputPayload(frames, 0.5, "replace", true);
    expect(batch.version).toBe(1);
    expect(batch.applied).toBe(true);
    expect(batch.applyMode).toBe("replace");
    expect(batch.strength).toBe(0.5);
    expect(batch.items).toHaveLength(3);

    expect(batch.items[0].id).toBe("f1");
    expect(batch.items[0].applied).toBe(true);
    expect(batch.items[0].pointColorTables).toHaveLength(1);
    expect(batch.items[0].pointColors).toHaveLength(1);
    expect(batch.items[0].matchPct).toBe(92);

    expect(batch.items[1]).toEqual({
      id: "f2",
      applied: false,
      pointColorTables: [],
      pointColors: [],
      matchPct: 60,
    });
    expect(batch.items[2]).toEqual({
      id: "f3",
      applied: false,
      pointColorTables: [],
      pointColors: [],
      matchPct: 0,
    });

    const cancelled = buildBatchOutputPayload(frames, 0.5, "append", false);
    expect(cancelled.applied).toBe(false);
    expect(cancelled.items.every((it) => !it.applied && it.pointColors.length === 0)).toBe(true);
  });

  it("applies automatic RangeAmount narrowing on skin-adjacent PointColorTable entries", () => {
    const skin = { ...makeSwatch("skin", 28), isSkinTone: true };
    const neighbor = makeSwatch("neighbor", 42); // 14° away from skin
    const far = makeSwatch("far", 210);
    const shifts: SwatchShift[] = [
      { swatchId: "neighbor", targetRybHue: 78, targetStdHue: 50, deltaHueDeg: 8, deltaSat: 0, deltaLum: 0 },
      { swatchId: "far", targetRybHue: 230, targetStdHue: 220, deltaHueDeg: 10, deltaSat: 0, deltaLum: 0 },
    ];

    const tables = serializeShiftsToPointColorTables(
      [skin, neighbor, far],
      shifts,
      1,
      POINT_COLOR_SPEC,
      { neighbor: 0.28 }
    );
    expect(tables).toHaveLength(2);
    expect(tables[0].RangeAmount).toBeCloseTo(0.28, 4);
    expect(tables[1].RangeAmount).toBe(0.5);

    const frame: SeriesFrame = {
      id: "f-skin",
      label: "Portrait",
      thumbUrl: "",
      swatches: [skin, neighbor, far],
      toneSamples: [],
      tooLittleColor: false,
      isHero: false,
      matchPct: 72,
      shifts,
      skinDrift: null,
      zoneTintGaps: [],
      isOutlier: true,
      includedForApply: true,
    };
    const shieldedBatch = buildBatchOutputPayload([frame], 1, "append", true, true);
    expect(shieldedBatch.items[0].pointColorTables[0].RangeAmount).toBeLessThan(0.5);
    expect(shieldedBatch.items[0].pointColorTables[0].RangeAmount).toBeGreaterThanOrEqual(0.25);
    expect(shieldedBatch.items[0].pointColorTables[1].RangeAmount).toBe(0.5);
  });

  it("hardens XMP export against invalid attr keys, non-finite strength, and empty mixer targets", () => {
    const xmp = generateXmpPreset({
      version: 1,
      applied: true,
      applyMode: "append",
      applyTarget: "color_mixer",
      harmony: "complementary",
      strength: Number.NaN,
      pointColors: [],
      colorMixer: {
        HueAdjustmentBlue: 12,
        ...({ 'bad key="1"': 99, "bad:colon": 5 } as Record<string, number>),
      },
    });
    expect(xmp).toContain(`(0%)`);
    expect(xmp).toContain(`crs:HueAdjustmentBlue="12"`);
    expect(xmp).not.toContain(`bad key`);
    expect(xmp).not.toContain(`bad:colon`);
    expect(xmp).not.toContain(`<crs:PointColors>`);

    const emptyMixerXmp = generateXmpPreset({
      version: 1,
      applied: true,
      applyMode: "append",
      applyTarget: "color_mixer",
      harmony: "complementary",
      strength: 0.5,
      pointColors: [],
    });
    expect(emptyMixerXmp).not.toContain(`<crs:PointColors>`);
  });
});
