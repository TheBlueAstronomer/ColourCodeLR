import { describe, expect, it } from "vitest";
import {
  OUTLIER_MATCH_THRESHOLD,
  SKIN_DRIFT_HUE_DEG,
  buildPaletteFromHero,
  detectSkinDrift,
  hslToRgb,
  rgbToOklab,
  rgbToOklch,
  scoreFrameAgainstPalette,
  toRybHue,
} from "../../src/engine";
import type { ExtractedSwatch, ToneSample } from "../../src/types/contract";

function makeSwatch(
  id: string,
  stdHue: number,
  weight: number,
  opts?: Partial<Pick<ExtractedSwatch, "pinned" | "muted" | "isSkinTone">> & {
    sat?: number;
    lum?: number;
  }
): ExtractedSwatch {
  const rgb = hslToRgb(stdHue, opts?.sat ?? 0.5, opts?.lum ?? 0.55);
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

function makeTone(id: ToneSample["id"], stdHue: number, chroma: number, hueName: string): ToneSample {
  return {
    id,
    label: id === "shadow" ? "Shadows" : id === "midtone" ? "Midtones" : "Highlights",
    rgb: [120, 130, 140],
    oklch: [id === "shadow" ? 0.18 : 0.85, chroma, stdHue],
    stdHue,
    rybHue: toRybHue(stdHue),
    hueName: chroma < 0.015 ? "neutral" : hueName,
    castDetail: chroma < 0.015 ? "neutral" : `${hueName} cast`,
    isNeutral: chroma < 0.015,
    pixelCount: 100,
  };
}

describe("seriesCohesion", () => {
  it("builds a LockedPalette picking highest-weight unmuted skin swatch", () => {
    const minorSkin = makeSwatch("s0", 26, 0.2, { isSkinTone: true });
    const mainSkin = makeSwatch("s1", 30, 0.5, { isSkinTone: true });
    const mutedSkin = makeSwatch("s2", 34, 0.9, { isSkinTone: true, muted: true });
    const blue = makeSwatch("s3", 240, 0.3);

    const palette = buildPaletteFromHero(
      [minorSkin, mainSkin, mutedSkin, blue],
      [makeTone("shadow", 220, 0.03, "blue")],
      {
        name: "Editorial Hero",
        wheelMode: "ryb",
        anchorRybHues: [60, 240],
        anchorStdHues: [30, 240],
        sourceMode: "harmony",
        harmonyType: "complementary",
      }
    );

    expect(palette.name).toBe("Editorial Hero");
    expect(palette.heroSkinSwatch?.id).toBe("s1");
    expect(palette.anchorRybHues).toEqual([60, 240]);
    expect(palette.anchorStdHues).toEqual([30, 240]);
  });

  it("detects skin hue and saturation drift relative to hero", () => {
    expect(SKIN_DRIFT_HUE_DEG).toBe(5);
    const heroSkin = makeSwatch("hero-skin", 28, 0.5, { isSkinTone: true, sat: 0.5, lum: 0.6 });

    const yellower = makeSwatch("s1", 35, 0.5, { isSkinTone: true, sat: 0.38, lum: 0.6 });
    const drift1 = detectSkinDrift([yellower], heroSkin);
    expect(drift1).not.toBeNull();
    expect(drift1!.deltaHueDeg).toBe(7);
    expect(drift1!.deltaSatPct).toBe(-12);
    expect(drift1!.summary).toContain("+7° yellower");
    expect(drift1!.summary).toContain("-12% sat vs Hero");
    expect(drift1!.isDrifting).toBe(true);

    const redder = makeSwatch("s2", 22, 0.5, { isSkinTone: true, sat: 0.5, lum: 0.6 });
    const drift2 = detectSkinDrift([redder], heroSkin);
    expect(drift2!.summary).toContain("-6° redder");
    expect(drift2!.isDrifting).toBe(true);

    const aligned = makeSwatch("s3", 30, 0.5, { isSkinTone: true, sat: 0.52, lum: 0.6 });
    const drift3 = detectSkinDrift([aligned], heroSkin);
    expect(drift3!.isDrifting).toBe(false);

    const satDrift = makeSwatch("s4", 28, 0.5, { isSkinTone: true, sat: 0.7, lum: 0.6 });
    const drift4 = detectSkinDrift([satDrift], heroSkin);
    expect(drift4!.isDrifting).toBe(true);
    expect(drift4!.deltaSatPct).toBe(20);

    expect(detectSkinDrift([makeSwatch("bg", 200, 0.5)], heroSkin)).toBeNull();
    expect(detectSkinDrift([yellower], null)).toBeNull();
  });

  it("scores frames against palette and flags outliers on low match or skin drift", () => {
    expect(OUTLIER_MATCH_THRESHOLD).toBe(75);
    const heroSkin = makeSwatch("skin", 30, 0.5, { isSkinTone: true, sat: 0.48, lum: 0.6 });
    const palette = buildPaletteFromHero(
      [heroSkin, makeSwatch("blue", 240, 0.5)],
      [makeTone("shadow", 220, 0.03, "blue")],
      {
        name: "Hero",
        wheelMode: "ryb",
        anchorRybHues: [60, 240],
        anchorStdHues: [30, 240],
        sourceMode: "reference",
      }
    );

    const goodFrame = scoreFrameAgainstPalette(
      {
        id: "f1",
        label: "IMG_001",
        thumbUrl: "asset://1",
        swatches: [
          makeSwatch("s0", 31, 0.5, { isSkinTone: true, sat: 0.48, lum: 0.6 }),
          makeSwatch("s1", 238, 0.5),
        ],
        toneSamples: [makeTone("shadow", 222, 0.03, "blue")],
        tooLittleColor: false,
        isHero: true,
        includedForApply: true,
      },
      palette
    );
    expect(goodFrame.matchPct).toBeGreaterThanOrEqual(90);
    expect(goodFrame.isOutlier).toBe(false);
    expect(goodFrame.skinDrift?.isDrifting).toBe(false);

    const outlierSkin = scoreFrameAgainstPalette(
      {
        id: "f2",
        label: "IMG_002",
        thumbUrl: "asset://2",
        swatches: [
          makeSwatch("s0", 38, 0.5, { isSkinTone: true, sat: 0.48, lum: 0.6 }),
          makeSwatch("s1", 240, 0.5),
        ],
        toneSamples: [makeTone("shadow", 30, 0.03, "orange")],
        tooLittleColor: false,
        isHero: false,
        includedForApply: true,
      },
      palette
    );
    expect(outlierSkin.skinDrift?.isDrifting).toBe(true);
    expect(outlierSkin.isOutlier).toBe(true);
    expect(outlierSkin.zoneTintGaps.find((g) => g.zone === "shadow")?.hasGap).toBe(true);

    const lowColor = scoreFrameAgainstPalette(
      {
        id: "f3",
        label: "IMG_003",
        thumbUrl: "asset://3",
        swatches: [],
        toneSamples: [],
        tooLittleColor: true,
        isHero: false,
        includedForApply: true,
      },
      palette
    );
    expect(lowColor.isOutlier).toBe(false);
    expect(lowColor.matchPct).toBe(0);
    expect(lowColor.shifts).toEqual([]);
  });
});
