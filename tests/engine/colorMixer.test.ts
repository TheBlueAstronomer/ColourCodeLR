import { describe, expect, it } from "vitest";
import {
  POINT_COLOR_SPEC,
  buildBatchOutputPayload,
  buildBridgePayload,
  buildColorMixerSettings,
  findNearestMixerBand,
  generateXmpPreset,
  hslToRgb,
  rgbToOklab,
  rgbToOklch,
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
  weight = 0.5,
  opts?: Partial<Pick<ExtractedSwatch, "pinned" | "muted" | "isSkinTone">>
): ExtractedSwatch {
  const rgb = hslToRgb(stdHue, 0.55, 0.5);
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
  };
}

describe("colorMixerSerializer & hue calibration", () => {
  it("maps standard hues onto Lightroom's 8 HSL Color Mixer bands", () => {
    expect(findNearestMixerBand(0)).toBe("Red");
    expect(findNearestMixerBand(355)).toBe("Red");
    expect(findNearestMixerBand(32)).toBe("Orange");
    expect(findNearestMixerBand(62)).toBe("Yellow");
    expect(findNearestMixerBand(125)).toBe("Green");
    expect(findNearestMixerBand(180)).toBe("Aqua");
    expect(findNearestMixerBand(235)).toBe("Blue");
    expect(findNearestMixerBand(270)).toBe("Purple");
    expect(findNearestMixerBand(305)).toBe("Magenta");
  });

  it("weight-averages multiple swatches in the same band and caps bands containing skin", () => {
    const orange1 = makeSwatch("o1", 28, 0.5);
    const orange2 = makeSwatch("o2", 34, 0.5);
    const skin = makeSwatch("skin", 30, 0.4, { isSkinTone: true });
    const blue = makeSwatch("b1", 230, 0.6);

    const shifts: SwatchShift[] = [
      { swatchId: "o1", targetRybHue: 68, targetStdHue: 40, deltaHueDeg: 12, deltaSat: 0, deltaLum: 0 },
      { swatchId: "o2", targetRybHue: 70, targetStdHue: 40, deltaHueDeg: 6, deltaSat: 0.1, deltaLum: -0.05 },
      { swatchId: "skin", targetRybHue: 60, targetStdHue: 30, deltaHueDeg: 0, deltaSat: 0, deltaLum: 0 },
      { swatchId: "b1", targetRybHue: 240, targetStdHue: 245, deltaHueDeg: 15, deltaSat: 0, deltaLum: 0 },
    ];

    // Without skin in band:
    // Orange avg = (12° + 6°) / 2 = 9°, posThrowDeg = 30 -> 9/30 * 100 = +30
    // Blue = +15°, posThrowDeg = 41 -> 15/41 * 100 = 36.585 -> +37
    const noSkin = buildColorMixerSettings([orange1, orange2, blue], shifts, 1, 30, {
      skinToneProtection: true,
      maxSkinHueShiftDeg: 1.5,
    });
    expect(noSkin.settings.HueAdjustmentOrange).toBe(30);
    expect(noSkin.settings.SaturationAdjustmentOrange).toBe(5);
    expect(noSkin.settings.LuminanceAdjustmentOrange).toBe(-2);
    expect(noSkin.settings.HueAdjustmentBlue).toBe(37);
    expect(noSkin.skinCappedBands).toEqual([]);
    expect(noSkin.activeBandCount).toBe(2);

    // Negative Blue shift uses measured negThrowDeg = 66.5 -> -33.25 / 66.5 * 100 = -50
    const blueNeg = buildColorMixerSettings(
      [blue],
      [{ swatchId: "b1", targetRybHue: 220, targetStdHue: 196.75, deltaHueDeg: -33.25, deltaSat: 0, deltaLum: 0 }],
      1,
      30
    );
    expect(blueNeg.settings.HueAdjustmentBlue).toBe(-50);

    // With skin swatch in Orange band: Orange hue capped to ±1.5° -> +5
    const withSkin = buildColorMixerSettings([orange1, orange2, skin, blue], shifts, 1, 30, {
      skinToneProtection: true,
      maxSkinHueShiftDeg: 1.5,
    });
    expect(withSkin.settings.HueAdjustmentOrange).toBe(5);
    expect(withSkin.skinCappedBands).toEqual(["Orange"]);
  });

  it("supports calibrated Point Color hueShiftScaleDeg and Color Mixer XMP + batch payloads", () => {
    const sw = makeSwatch("o1", 30, 0.6);
    const shift: SwatchShift = {
      swatchId: "o1",
      targetRybHue: 75,
      targetStdHue: 45,
      deltaHueDeg: 15,
      deltaSat: 0,
      deltaLum: 0,
    };

    const conservative = serializeSwatchToPointColorTable(sw, shift, 1, {
      ...POINT_COLOR_SPEC,
      hueShiftScaleDeg: 60,
    })!;
    const punchy = serializeSwatchToPointColorTable(sw, shift, 1, {
      ...POINT_COLOR_SPEC,
      hueShiftScaleDeg: 30,
    })!;
    expect(conservative.HueShift).toBeCloseTo(0.25, 4);
    expect(punchy.HueShift).toBeCloseTo(0.5, 4);

    const harmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 60,
      anchorRybHues: [60, 240],
      score: 15,
      shifts: [shift],
    };

    const mixerPayload = buildBridgePayload(
      [sw],
      harmony,
      1,
      "append",
      true,
      undefined,
      POINT_COLOR_SPEC,
      {
        applyTarget: "color_mixer",
        colorMixer: { HueAdjustmentOrange: 50 },
      }
    );
    expect(mixerPayload.applyTarget).toBe("color_mixer");
    expect(mixerPayload.pointColors).toEqual([]);
    expect(mixerPayload.pointColorTables).toEqual([]);
    expect(mixerPayload.colorMixer).toEqual({ HueAdjustmentOrange: 50 });

    const xmp = generateXmpPreset(mixerPayload, "Mixer Test");
    expect(xmp).toContain(`crs:HueAdjustmentOrange="50"`);
    expect(xmp).not.toContain(`<crs:PointColors>`);

    const frame: SeriesFrame = {
      id: "f1",
      label: "Frame 1",
      thumbUrl: "",
      swatches: [sw],
      toneSamples: [],
      tooLittleColor: false,
      isHero: false,
      matchPct: 70,
      shifts: [shift],
      skinDrift: null,
      zoneTintGaps: [],
      isOutlier: true,
      includedForApply: true,
    };
    const batch = buildBatchOutputPayload([frame], 1, "replace", true, true, {
      applyTarget: "color_mixer",
      mixerHueScaleDeg: 30,
    });
    expect(batch.applyTarget).toBe("color_mixer");
    expect(batch.items[0].applied).toBe(true);
    expect(batch.items[0].colorMixer).toEqual({ HueAdjustmentOrange: 50 });
  });
});
