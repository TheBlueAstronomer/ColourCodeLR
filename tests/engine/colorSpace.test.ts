import { describe, expect, it } from "vitest";
import {
  describeHueDetail,
  detectSkinViaVectorscope,
  getHueName,
  hslToRgb,
  isSkinToneCandidate,
  linearToSrgb,
  normalizeHue,
  oklabToOklch,
  oklabToRgb,
  oklchToOklab,
  oklchToRgb,
  rgbToHex,
  rgbToHsl,
  rgbToOklab,
  rgbToOklch,
  resolveIsSkinTone,
  shortestAngularDelta,
  srgbToLinear,
} from "../../src/engine";
import { srgbToLinearByte } from "../../src/engine/colorSpace";

describe("colorSpace", () => {
  it("round-trips sRGB <-> Linear accurately across [0, 1]", () => {
    for (let i = 0; i <= 255; i++) {
      const s = i / 255;
      const back = linearToSrgb(srgbToLinear(s));
      expect(Math.abs(back - s)).toBeLessThan(1e-6);
      expect(Math.abs(srgbToLinearByte(i) - srgbToLinear(s))).toBeLessThan(1e-7);
    }
    expect(srgbToLinearByte(Number.NaN)).toBe(0);
    expect(srgbToLinearByte(-10)).toBe(0);
    expect(srgbToLinearByte(300)).toBe(1);
  });

  it("round-trips sRGB <-> OKLab accurately for primaries, grays, and random samples", () => {
    const samples: [number, number, number][] = [
      [0, 0, 0],
      [255, 255, 255],
      [128, 128, 128],
      [255, 0, 0],
      [0, 255, 0],
      [0, 0, 255],
      [255, 128, 0],
      [0, 160, 180],
      [212, 160, 120],
      [94, 48, 235],
    ];
    for (const [r, g, b] of samples) {
      const [L, a, okB] = rgbToOklab(r, g, b);
      const [r2, g2, b2] = oklabToRgb(L, a, okB);
      expect(Math.abs(r2 - r)).toBeLessThanOrEqual(1);
      expect(Math.abs(g2 - g)).toBeLessThanOrEqual(1);
      expect(Math.abs(b2 - b)).toBeLessThanOrEqual(1);
    }
  });

  it("round-trips OKLab <-> OKLCh and sRGB <-> OKLCh", () => {
    const samples: [number, number, number][] = [
      [230, 110, 40],
      [20, 140, 160],
      [180, 90, 200],
      [60, 180, 75],
    ];
    for (const [r, g, b] of samples) {
      const [L, a, okB] = rgbToOklab(r, g, b);
      const [L2, C, h] = oklabToOklch(L, a, okB);
      const [L3, a3, b3] = oklchToOklab(L2, C, h);
      expect(L3).toBeCloseTo(L, 6);
      expect(a3).toBeCloseTo(a, 6);
      expect(b3).toBeCloseTo(okB, 6);

      const oklch = rgbToOklch(r, g, b);
      const back = oklchToRgb(oklch[0], oklch[1], oklch[2]);
      expect(Math.abs(back[0] - r)).toBeLessThanOrEqual(1);
      expect(Math.abs(back[1] - g)).toBeLessThanOrEqual(1);
      expect(Math.abs(back[2] - b)).toBeLessThanOrEqual(1);
    }
  });

  it("clamps out-of-gamut OKLab conversions into 0..255 sRGB", () => {
    const rgb = oklabToRgb(1.2, 0.5, 0.5);
    expect(rgb.every((c) => c >= 0 && c <= 255)).toBe(true);
    const extremeNegChroma = oklabToRgb(-0.4, -0.5, -0.5);
    expect(extremeNegChroma.every((c) => c >= 0 && c <= 255)).toBe(true);
    const dark = oklabToRgb(-0.4, 0, 0);
    expect(dark).toEqual([0, 0, 0]);
    const bright = oklabToRgb(1.5, 0, 0);
    expect(bright).toEqual([255, 255, 255]);
  });

  it("round-trips sRGB <-> HSL cleanly", () => {
    const samples: [number, number, number][] = [
      [255, 0, 0],
      [255, 128, 0],
      [255, 255, 0],
      [0, 255, 0],
      [0, 255, 255],
      [0, 0, 255],
      [180, 0, 255],
      [120, 120, 120],
    ];
    for (const [r, g, b] of samples) {
      const [h, s, l] = rgbToHsl(r, g, b);
      const [r2, g2, b2] = hslToRgb(h, s, l);
      expect(Math.abs(r2 - r)).toBeLessThanOrEqual(1);
      expect(Math.abs(g2 - g)).toBeLessThanOrEqual(1);
      expect(Math.abs(b2 - b)).toBeLessThanOrEqual(1);
    }
  });

  it("normalizes hues to [0, 360) and computes signed shortest angular delta in (-180, 180]", () => {
    expect(normalizeHue(0)).toBe(0);
    expect(normalizeHue(-0)).toBe(0);
    expect(normalizeHue(360)).toBe(0);
    expect(normalizeHue(725)).toBe(5);
    expect(normalizeHue(-30)).toBe(330);
    expect(normalizeHue(-360)).toBe(0);

    expect(shortestAngularDelta(10, 350)).toBe(-20);
    expect(shortestAngularDelta(350, 10)).toBe(20);
    expect(shortestAngularDelta(0, 180)).toBe(180);
    expect(shortestAngularDelta(180, 0)).toBe(180);
    expect(shortestAngularDelta(90, 90)).toBe(0);
    expect(shortestAngularDelta(30, 55)).toBe(25);
    expect(shortestAngularDelta(NaN, 55)).toBe(0);
    expect(shortestAngularDelta(30, Infinity)).toBe(0);
    expect(shortestAngularDelta(-Infinity, NaN)).toBe(0);
    expect(srgbToLinear(NaN)).toBe(0);
    expect(linearToSrgb(NaN)).toBe(0);
  });

  it("formats hex strings accurately", () => {
    expect(rgbToHex([0, 0, 0])).toBe("#000000");
    expect(rgbToHex([255, 128, 15])).toBe("#ff800f");
    expect(rgbToHex([300, -5, 12.4])).toBe("#ff000c");
  });

  it("detects inclusive skin tones across MST 1–10 and undertones while rejecting vivid non-skin", () => {
    const parseHex = (h: string): [number, number, number] => [
      parseInt(h.slice(1, 3), 16),
      parseInt(h.slice(3, 5), 16),
      parseInt(h.slice(5, 7), 16),
    ];

    const skinSamples: Array<[string, string]> = [
      ["MST-01", "#f6ede4"],
      ["MST-02", "#f3e7db"],
      ["MST-03", "#f7ead0"],
      ["MST-04", "#eadaba"],
      ["MST-05", "#d7bd96"],
      ["MST-06", "#a07e56"],
      ["MST-07", "#825c43"],
      ["MST-08", "#604134"],
      ["MST-09", "#3a312a"],
      ["MST-10", "#292420"],
      ["Rosy-Light", "#e8b4a0"],
      ["Warm-Olive", "#b8956a"],
      ["Golden-SouthAsian", "#b67e4f"],
      ["Deep-Warm", "#5c3824"],
      ["Deep-Cool", "#4a302d"],
      ["Deep-Shadow", "#2e1e18"],
      ["Deep-Rich", "#3d261b"],
      ["EastAsian-Neutral", "#dfc1a3"],
      ["Latinx-Tan", "#c48b63"],
      ["Dark-Lit", "#7a4e36"],
    ];

    for (const [name, hex] of skinSamples) {
      const rgb = parseHex(hex);
      const [stdHue] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
      const oklch = rgbToOklch(rgb[0], rgb[1], rgb[2]);
      expect(isSkinToneCandidate(stdHue, oklch, rgb), `${name} (${hex})`).toBe(
        true
      );
    }

    const negativeSamples: Array<[string, string]> = [
      ["PureRed", "#d92b2b"],
      ["NeonOrange", "#ff6a00"],
      ["Yellow", "#e6c822"],
      ["GrassGreen", "#4d7c3f"],
      ["SkyBlue", "#4a86c8"],
      ["Gray", "#808080"],
      ["PureBlack", "#0d0d0d"],
      ["PureWhite", "#fcfcfc"],
      ["Magenta", "#c23b8f"],
      ["Crimson", "#8c1a2e"],
      ["Lemon", "#e0d860"],
    ];

    for (const [name, hex] of negativeSamples) {
      const rgb = parseHex(hex);
      const [stdHue] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
      const oklch = rgbToOklch(rgb[0], rgb[1], rgb[2]);
      expect(isSkinToneCandidate(stdHue, oklch, rgb), `${name} (${hex})`).toBe(
        false
      );
    }

    // Manual override precedence
    const skyRgb: [number, number, number] = [74, 134, 200];
    const skyOklch = rgbToOklch(...skyRgb);
    expect(
      resolveIsSkinTone({
        stdHue: 211,
        oklch: skyOklch,
        rgb: skyRgb,
        skinToneOverride: "skin",
      })
    ).toBe(true);

    const mst6Rgb: [number, number, number] = [160, 126, 86];
    const mst6Oklch = rgbToOklch(...mst6Rgb);
    expect(
      resolveIsSkinTone({
        stdHue: 32,
        oklch: mst6Oklch,
        rgb: mst6Rgb,
        skinToneOverride: "not_skin",
      })
    ).toBe(false);
  });

  it("supports optional saturation threshold in getHueName while preserving 1-arg behavior", () => {
    expect(getHueName(0)).toBe("red");
    expect(getHueName(30)).toBe("orange");
    expect(getHueName(240)).toBe("blue");
    expect(getHueName(310)).toBe("magenta");

    expect(getHueName(0, 0)).toBe("neutral");
    expect(getHueName(240, 0.059)).toBe("neutral");
    expect(getHueName(240, 0.06)).toBe("blue");
    expect(getHueName(30, 0.8)).toBe("orange");
  });

  it("describes subtle casts and chromatic leanings via describeHueDetail", () => {
    expect(describeHueDetail(180, 0, 0.5)).toBe("neutral");
    expect(describeHueDetail(180, 0.01, 0.95)).toBe("neutral");
    expect(describeHueDetail(300, 0.04, 0.94)).toBe(
      "Near-white · slight magenta cast"
    );
    expect(describeHueDetail(32, 0.18, 0.14)).toBe(
      "Shadow · warm orange cast"
    );
    expect(describeHueDetail(210, 0.2, 0.14)).toBe(
      "Shadow · cool sky blue cast"
    );
    expect(describeHueDetail(25, 0.03, 0.5)).toBe("slight red-orange cast");
    expect(describeHueDetail(200, 0.1, 0.5)).toBe("muted sky blue");
    expect(describeHueDetail(44, 0.8, 0.5)).toBe("orange · leaning yellow");
    expect(describeHueDetail(28, 0.8, 0.5)).toBe("orange · leaning red-orange");
    expect(describeHueDetail(36, 0.8, 0.5)).toBe("orange");
  });

  it("detects human skin across MST 1-10 on the vectorscope I-line while rejecting bricks, foliage, and sky", () => {
    const makeImage = (fill: (x: number, y: number) => [number, number, number]) => {
      const w = 100;
      const h = 40;
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const [r, g, b] = fill(x, y);
          const idx = (y * w + x) * 4;
          rgba[idx] = r;
          rgba[idx + 1] = g;
          rgba[idx + 2] = b;
          rgba[idx + 3] = 255;
        }
      }
      return { rgba, w, h };
    };

    // Portrait with ~5% MST 5 medium skin on blue sky background
    const portrait = makeImage((x, y) =>
      x < 20 && y < 10 ? [198, 146, 112] : [172, 213, 245]
    );
    const portraitRes = detectSkinViaVectorscope(portrait.rgba, portrait.w, portrait.h);
    expect(portraitRes.detected).toBe(true);
    expect(portraitRes.coveragePct).toBeCloseTo(5.0, 0);

    // Pure deep skin (MST 9)
    const deepSkin = makeImage(() => [92, 58, 42]);
    expect(detectSkinViaVectorscope(deepSkin.rgba, deepSkin.w, deepSkin.h).detected).toBe(true);

    // Landscape / architecture with zero skin: brick, terracotta, foliage, sky
    const street = makeImage((x, y) => {
      if (y < 10) return [172, 213, 245]; // sky
      if (y < 20) return [82, 112, 68];   // foliage
      if (x < 50) return [120, 75, 65];   // red brick
      return [165, 85, 60];               // terracotta roof
    });
    const streetRes = detectSkinViaVectorscope(street.rgba, street.w, street.h);
    expect(streetRes.detected).toBe(false);
    expect(streetRes.coveragePct).toBe(0);
  });
});
