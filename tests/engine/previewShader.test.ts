import { describe, expect, it } from "vitest";
import { COLOR_MIXER_BANDS } from "../../src/engine/colorMixerSerializer";
import {
  hsl01ToSrgb01,
  lrHueToOklabDir,
  srgbHslToProPhotoHsv,
} from "../../src/renderer/previewShader";

describe("previewShader CPU precomputation helpers", () => {
  it("converts sRGB HSL to unit OKLab tint directions matching primaries", () => {
    const [redA, redB] = lrHueToOklabDir(0);
    expect(Math.hypot(redA, redB)).toBeCloseTo(1, 5);
    expect(redA).toBeGreaterThan(0.5);

    const [greenA] = lrHueToOklabDir(1 / 3);
    expect(greenA).toBeLessThan(-0.5);

    const [blueA, blueB] = lrHueToOklabDir(2 / 3);
    expect(Math.hypot(blueA, blueB)).toBeCloseTo(1, 5);
    expect(blueB).toBeLessThan(-0.5);

    // Non-finite hue fails safely to a finite unit vector
    const [nanA, nanB] = lrHueToOklabDir(Number.NaN);
    expect(Number.isFinite(nanA) && Number.isFinite(nanB)).toBe(true);
  });

  it("converts sRGB HSL to Linear ProPhoto HSV in [0..1]", () => {
    expect(hsl01ToSrgb01(0, 1, 0.5)).toEqual([1, 0, 0]);
    expect(hsl01ToSrgb01(0.5, 1, 0.5)).toEqual([0, 1, 1]);

    const [grayH, grayS, grayV] = srgbHslToProPhotoHsv(0.4, 0, 0.5);
    expect(grayH).toBeGreaterThanOrEqual(0);
    expect(grayH).toBeLessThan(1);
    expect(grayS).toBeLessThan(1e-4);
    expect(grayV).toBeGreaterThan(0.2);

    const [redH, redS, redV] = srgbHslToProPhotoHsv(0, 1, 0.5);
    expect(redH).toBeGreaterThanOrEqual(0);
    expect(redH).toBeLessThan(1);
    expect(redS).toBeGreaterThan(0.5);
    expect(redV).toBeGreaterThan(0.5);
  });

  it("exports 8 positive asymmetric throw entries matching COLOR_MIXER_BANDS order", () => {
    expect(COLOR_MIXER_BANDS).toHaveLength(8);
    expect(COLOR_MIXER_BANDS.map((b) => b.band)).toEqual([
      "Red",
      "Orange",
      "Yellow",
      "Green",
      "Aqua",
      "Blue",
      "Purple",
      "Magenta",
    ]);
    for (const def of COLOR_MIXER_BANDS) {
      expect(def.negThrowDeg).toBeGreaterThan(0);
      expect(def.posThrowDeg).toBeGreaterThan(0);
    }
    expect(COLOR_MIXER_BANDS[5].negThrowDeg).toBe(66.5);
    expect(COLOR_MIXER_BANDS[5].posThrowDeg).toBe(41.0);
  });
});
