import { describe, expect, it } from "vitest";
import {
  computeZoneTintGaps,
  extractReferenceProfile,
  hslToRgb,
  matchSwatchesToReference,
  rgbToOklab,
  rgbToOklch,
  toRybHue,
} from "../../src/engine";
import type { ExtractedSwatch, ToneSample } from "../../src/types/contract";

function makeSplitImage(
  width: number,
  height: number,
  bands: { fraction: number; color: [number, number, number, number] }[]
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  const totalPixels = width * height;
  let cursor = 0;
  for (let b = 0; b < bands.length; b++) {
    const end =
      b === bands.length - 1
        ? totalPixels
        : Math.min(totalPixels, cursor + Math.round(totalPixels * bands[b].fraction));
    const [r, g, bl, a] = bands[b].color;
    for (let p = cursor; p < end; p++) {
      const idx = p * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = bl;
      buf[idx + 3] = a;
    }
    cursor = end;
  }
  return buf;
}

function makeSwatch(
  id: string,
  stdHue: number,
  weight: number,
  opts?: Partial<Pick<ExtractedSwatch, "pinned" | "muted" | "isSkinTone">>
): ExtractedSwatch {
  const rgb = hslToRgb(stdHue, 0.75, 0.5);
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

function makeToneSample(
  id: ToneSample["id"],
  stdHue: number,
  chroma: number,
  hueName: string,
  isNeutral = chroma < 0.015
): ToneSample {
  const label = id === "shadow" ? "Shadows" : id === "midtone" ? "Midtones" : "Highlights";
  return {
    id,
    label,
    rgb: [128, 128, 128],
    oklch: [id === "shadow" ? 0.18 : id === "midtone" ? 0.5 : 0.88, chroma, stdHue],
    stdHue,
    rybHue: toRybHue(stdHue),
    hueName: isNeutral ? "neutral" : hueName,
    castDetail: isNeutral ? "neutral" : `${hueName} cast`,
    isNeutral,
    pixelCount: 100,
  };
}

describe("referenceMatch", () => {
  it("extracts reference swatches and toneSamples without grading/curve payloads", () => {
    const buf = makeSplitImage(100, 100, [
      { fraction: 0.4, color: [10, 22, 42, 255] },
      { fraction: 0.3, color: [220, 115, 30, 255] },
      { fraction: 0.3, color: [252, 232, 200, 255] },
    ]);

    const profile = extractReferenceProfile(buf, 100, 100, "  Cinematic Teal/Amber ");
    expect(profile.label).toBe("Cinematic Teal/Amber");
    expect(profile.swatches.length).toBeGreaterThanOrEqual(2);
    expect(profile.toneSamples.length).toBeGreaterThanOrEqual(2);
    expect("colorGrading" in profile).toBe(false);
    expect("toneCurves" in profile).toBe(false);
  });

  it("computes zone tint gaps for neutral, chromatic mismatch, and >= 15° hue divergence", () => {
    const src: ToneSample[] = [
      makeToneSample("shadow", 220, 0.005, "neutral", true),
      makeToneSample("midtone", 30, 0.04, "orange", false),
      makeToneSample("highlight", 40, 0.04, "orange", false),
    ];
    const ref: ToneSample[] = [
      makeToneSample("shadow", 220, 0.03, "blue", false),
      makeToneSample("midtone", 0, 0.004, "neutral", true),
      makeToneSample("highlight", 200, 0.03, "sky blue", false),
    ];

    const gaps = computeZoneTintGaps(src, ref);
    expect(gaps).toHaveLength(3);

    expect(gaps[0].zone).toBe("shadow");
    expect(gaps[0].hasGap).toBe(true);
    expect(gaps[0].deltaHueDeg).toBeNull();
    expect(gaps[0].directionNote).toBe("Ref adds blue tint");

    expect(gaps[1].zone).toBe("midtone");
    expect(gaps[1].hasGap).toBe(true);
    expect(gaps[1].deltaHueDeg).toBeNull();
    expect(gaps[1].directionNote).toBe("Ref keeps midtones neutral");

    expect(gaps[2].zone).toBe("highlight");
    expect(gaps[2].hasGap).toBe(true);
    expect(gaps[2].deltaHueDeg).toBe(160);
    expect(gaps[2].directionNote).toContain("cooler toward sky blue");

    // Aligned neutral + aligned within < 15°
    const alignedGaps = computeZoneTintGaps(
      [
        makeToneSample("shadow", 0, 0.002, "neutral", true),
        makeToneSample("highlight", 40, 0.03, "orange", false),
      ],
      [
        makeToneSample("shadow", 0, 0.003, "neutral", true),
        makeToneSample("highlight", 50, 0.03, "yellow", false),
      ]
    );
    expect(alignedGaps[0].directionNote).toBe("Aligned (neutral)");
    expect(alignedGaps[0].hasGap).toBe(false);
    expect(alignedGaps[1].directionNote).toBe("No tone data");
    expect(alignedGaps[2].hasGap).toBe(false);
    expect(alignedGaps[2].deltaHueDeg).toBe(10);
    expect(alignedGaps[2].directionNote).toContain("Aligned");
  });

  it("matches source swatches in active wheel space with guardrails, zoneTintGaps, and missingRefHues", () => {
    const refBuf = makeSplitImage(80, 80, [
      { fraction: 0.5, color: [255, 128, 0, 255] }, // orange (std 30, ryb 60)
      { fraction: 0.5, color: [0, 80, 255, 255] }, // blue
    ]);
    const ref = extractReferenceProfile(refBuf, 80, 80, "Orange Blue");

    const source = [
      makeSwatch("s0", 20, 0.4),
      makeSwatch("s1", 28, 0.3, { isSkinTone: true }),
      makeSwatch("s2", 120, 0.2, { pinned: true }),
      makeSwatch("s3", 180, 0.1, { muted: true }),
    ];

    const res = matchSwatchesToReference(
      source,
      ref,
      { skinToneProtection: true, maxSkinHueShiftDeg: 3, maxHueShiftDeg: 25 },
      0.5,
      [makeToneSample("shadow", 0, 0.005, "neutral", true)],
      "ryb"
    );

    expect("colorGrading" in res).toBe(false);
    expect("toneCurves" in res).toBe(false);
    expect(res.anchorRybHues).toHaveLength(ref.swatches.length);
    expect(res.anchorStdHues).toHaveLength(ref.swatches.length);
    expect(res.zoneTintGaps).toHaveLength(3);
    expect(res.matchPct).toBeGreaterThanOrEqual(0);
    expect(res.matchPct).toBeLessThanOrEqual(100);

    // Blue ref swatch has no active source swatch within 40° (s3 at 180° is muted)
    expect(res.missingRefHues.some((m) => m.hueName === "blue")).toBe(true);

    const s0 = res.shifts.find((sh) => sh.swatchId === "s0")!;
    expect(s0.deltaHueDeg).toBeGreaterThan(0);
    expect(res.targetHexBySwatchId.s0).toMatch(/^#[0-9a-f]{6}$/);

    const s1 = res.shifts.find((sh) => sh.swatchId === "s1")!;
    expect(Math.abs(s1.deltaHueDeg)).toBeLessThanOrEqual(3);

    const s2 = res.shifts.find((sh) => sh.swatchId === "s2")!;
    expect(s2.deltaHueDeg).toBe(0);

    const s3 = res.shifts.find((sh) => sh.swatchId === "s3")!;
    expect(s3.deltaHueDeg).toBe(0);
  });

  it("respects wheelMode === rgb for anchor selection and missingRefHues", () => {
    const ref = {
      label: "Cyan Ref",
      swatches: [makeSwatch("r0", 180, 1)],
      toneSamples: [],
    };
    // 145° std is 35° away in RGB (<= 40°, covered)
    const rgbRes = matchSwatchesToReference(
      [makeSwatch("s0", 145, 1)],
      ref,
      undefined,
      1,
      [],
      "rgb"
    );
    expect(rgbRes.missingRefHues).toEqual([]);
    expect(rgbRes.shifts[0].deltaHueDeg).toBe(25);
  });
});
