import { describe, expect, it } from "vitest";
import {
  MAX_AUTO_GRADE_SAT,
  MAX_SKIN_SAFE_MIDTONE_SAT,
  buildHarmonyColorGrading,
  buildReferenceColorGrading,
  extractReferenceSplitTone,
  formatColorGradingSummary,
  hasActiveColorGrading,
} from "../../src/engine/colorGradingAuto";
import { buildBridgePayload } from "../../src/engine/pointColorSerializer";
import { generateXmpPreset } from "../../src/engine/xmpExporter";
import type { ExtractedSwatch, HarmonySuggestion } from "../../src/types/contract";

function makeSwatch(stdHue: number): ExtractedSwatch {
  return {
    id: `sw-${stdHue}`,
    rgb: [128, 128, 128],
    oklab: [0.5, 0, 0],
    oklch: [0.5, 0.05, stdHue],
    stdHue,
    rybHue: stdHue,
    areaFraction: 0.25,
    weight: 0.25,
    isSkinTone: false,
    pinned: false,
    muted: false,
  };
}

describe("colorGradingAuto", () => {
  it("builds subtle, industry-standard harmony split tones and respects missing anchors", () => {
    const splitCompMissingBlue: HarmonySuggestion = {
      type: "split_complementary",
      baseRotationRyb: 0,
      anchorRybHues: [30, 180, 240],
      anchorStdHues: [20, 210, 45],
      score: 10,
      shifts: [],
      missingAnchors: [
        {
          anchorIndex: 1,
          anchorRybHue: 180,
          anchorStdHue: 210,
          hueName: "sky blue",
        },
      ],
    };

    const cg = buildHarmonyColorGrading(
      splitCompMissingBlue,
      [makeSwatch(20)],
      1.0,
      true
    );

    expect(cg.SplitToningShadowHue).toBe(210);
    expect(cg.SplitToningShadowSaturation).toBeGreaterThanOrEqual(14);
    expect(cg.SplitToningShadowSaturation).toBeLessThanOrEqual(MAX_AUTO_GRADE_SAT);
    expect(cg.SplitToningHighlightHue).toBe(45);
    expect(cg.ColorGradeMidtoneSat).toBe(0);
    expect(cg.SplitToningBalance).toBe(-15);
    expect(hasActiveColorGrading(cg)).toBe(true);
    expect(formatColorGradingSummary(cg)).toContain("Sh 210°/");
  });

  it("scales cleanly with strength and caps midtone tint when skin protection is on", () => {
    const triadic: HarmonySuggestion = {
      type: "triadic",
      baseRotationRyb: 0,
      anchorRybHues: [0, 120, 240],
      anchorStdHues: [20, 140, 220],
      score: 8,
      shifts: [],
    };

    const fullNoSkin = buildHarmonyColorGrading(triadic, [], 1.0, false);
    const fullWithSkin = buildHarmonyColorGrading(triadic, [], 1.0, true);
    const zeroStrength = buildHarmonyColorGrading(triadic, [], 0, true);

    expect(fullNoSkin.ColorGradeMidtoneSat).toBeGreaterThan(0);
    expect(fullWithSkin.ColorGradeMidtoneSat).toBe(0);
    expect(zeroStrength.SplitToningShadowSaturation).toBe(0);
    expect(zeroStrength.SplitToningHighlightSaturation).toBe(0);
    expect(hasActiveColorGrading(zeroStrength)).toBe(false);
    expect(formatColorGradingSummary(zeroStrength)).toBeNull();
  });

  it("extracts cool shadow & warm highlight casts while ignoring a vivid blue sky outlier", () => {
    // Construct a 100x30 RGBA test image:
    // - Top row (shadows): subtle cool blue-slate tint (40, 50, 68)
    // - Mid row (midtones): neutral gray (128, 128, 128)
    // - Bottom row (highlights): mostly warm cream (215, 206, 188) + 20% vivid blue sky outlier (20, 140, 255)
    const width = 100;
    const height = 30;
    const rgba = new Uint8ClampedArray(width * height * 4);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        let r = 128, g = 128, b = 128;
        if (y < 10) {
          r = 40; g = 50; b = 68;
        } else if (y < 20) {
          r = 128; g = 128; b = 128;
        } else if (x < 20) {
          // Vivid cobalt sky outlier that must NOT pull highlights blue
          r = 20; g = 140; b = 255;
        } else {
          r = 215; g = 206; b = 188;
        }
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
      }
    }

    const extracted = extractReferenceSplitTone(rgba, width, height);
    expect(extracted.shadow.sat).toBeGreaterThan(0);
    expect(extracted.shadow.hue).toBeGreaterThan(180);
    expect(extracted.shadow.hue).toBeLessThan(260);
    expect(extracted.midtone.sat).toBe(0);
    // Warm cream highlight wins over the saturated blue patch thanks to inverse-chroma weighting
    expect(extracted.highlight.sat).toBeGreaterThan(0);
    expect(extracted.highlight.hue).toBeGreaterThanOrEqual(15);
    expect(extracted.highlight.hue).toBeLessThanOrEqual(75);

    const refCg = buildReferenceColorGrading(extracted, 1.0, true);
    expect(refCg.ColorGradeMidtoneSat).toBeLessThanOrEqual(MAX_SKIN_SAFE_MIDTONE_SAT);
  });

  it("includes optional colorGrading in BridgeOutputPayload and XMP preset output", () => {
    const sw = makeSwatch(30);
    const harmony: HarmonySuggestion = {
      type: "complementary",
      baseRotationRyb: 0,
      anchorRybHues: [30, 210],
      anchorStdHues: [30, 210],
      score: 5,
      shifts: [],
    };
    const cg = buildHarmonyColorGrading(harmony, [sw], 0.8, true);
    const payload = buildBridgePayload(
      [sw],
      harmony,
      0.8,
      "append",
      true,
      undefined,
      undefined,
      { applyTarget: "point_color", colorGrading: cg }
    );

    expect(payload.colorGrading).toEqual(cg);
    const xmp = generateXmpPreset(payload, "Test Auto CG");
    expect(xmp).toContain(`crs:SplitToningShadowHue="${cg.SplitToningShadowHue}"`);
    expect(xmp).toContain(`crs:SplitToningHighlightSaturation="${cg.SplitToningHighlightSaturation}"`);
    expect(xmp).toContain(`crs:ColorGradeBlending="${cg.ColorGradeBlending}"`);
    expect(xmp).toContain(`crs:SplitToningBalance="${cg.SplitToningBalance}"`);
  });

  it("extracts gamut-safe hue without hard-clipping rotation on extreme saturated casts", () => {
    const width = 40;
    const height = 10;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let p = 0; p < width * height; p++) {
      const idx = p * 4;
      // Vivid cyan-teal shadow cast (L ≈ 0.27) that would clip at C=0.14
      rgba[idx] = 0;
      rgba[idx + 1] = 52;
      rgba[idx + 2] = 60;
      rgba[idx + 3] = 255;
    }
    const extracted = extractReferenceSplitTone(rgba, width, height);
    expect(extracted.shadow.sat).toBeGreaterThan(0);
    expect(extracted.shadow.hue).toBeGreaterThanOrEqual(170);
    expect(extracted.shadow.hue).toBeLessThanOrEqual(210);
  });
});
