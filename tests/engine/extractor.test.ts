import { describe, expect, it } from "vitest";
import {
  createMulberry32,
  downsampleRgba,
  extractSwatches,
} from "../../src/engine";

function makeSolidImage(
  width: number,
  height: number,
  rgbaColor: [number, number, number, number]
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    buf[idx] = rgbaColor[0];
    buf[idx + 1] = rgbaColor[1];
    buf[idx + 2] = rgbaColor[2];
    buf[idx + 3] = rgbaColor[3];
  }
  return buf;
}

function makeSplitImage(
  width: number,
  height: number,
  bands: { fraction: number; color: [number, number, number, number] }[]
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  const totalPixels = width * height;
  let pixelCursor = 0;
  for (let b = 0; b < bands.length; b++) {
    const end =
      b === bands.length - 1
        ? totalPixels
        : Math.min(totalPixels, pixelCursor + Math.round(totalPixels * bands[b].fraction));
    const [r, g, bl, a] = bands[b].color;
    for (let p = pixelCursor; p < end; p++) {
      const idx = p * 4;
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = bl;
      buf[idx + 3] = a;
    }
    pixelCursor = end;
  }
  return buf;
}

describe("extractor", () => {
  it("produces deterministic Mulberry32 sequences for the same seed", () => {
    const a = createMulberry32(42);
    const b = createMulberry32(42);
    for (let i = 0; i < 20; i++) {
      expect(a()).toBe(b());
    }
  });

  it("downsamples large RGBA buffers while preserving aspect ratio", () => {
    const src = makeSolidImage(640, 320, [200, 100, 50, 255]);
    const ds = downsampleRgba(src, 640, 320, 256);
    expect(ds.width).toBe(256);
    expect(ds.height).toBe(128);
    expect(ds.rgba[0]).toBe(200);
    expect(ds.rgba[1]).toBe(100);
    expect(ds.rgba[2]).toBe(50);
    expect(ds.rgba[3]).toBe(255);
  });

  it("triggers tooLittleColor for monochrome, crushed black, blown white, and transparent images", () => {
    const gray = makeSolidImage(64, 64, [128, 128, 128, 255]);
    const grayRes = extractSwatches(gray, 64, 64);
    expect(grayRes.tooLittleColor).toBe(true);
    expect(grayRes.swatches).toHaveLength(0);

    const black = makeSolidImage(64, 64, [4, 2, 0, 255]);
    expect(extractSwatches(black, 64, 64).tooLittleColor).toBe(true);

    const white = makeSolidImage(64, 64, [255, 253, 250, 255]);
    expect(extractSwatches(white, 64, 64).tooLittleColor).toBe(true);

    const transparent = makeSolidImage(64, 64, [255, 100, 0, 50]);
    expect(extractSwatches(transparent, 64, 64).tooLittleColor).toBe(true);
  });

  it("filters out pure grays, crushed blacks, and blown highlights in mixed images", () => {
    const buf = makeSplitImage(100, 100, [
      { fraction: 0.4, color: [128, 128, 128, 255] }, // neutral gray
      { fraction: 0.2, color: [5, 5, 5, 255] }, // crushed black
      { fraction: 0.2, color: [252, 252, 252, 255] }, // blown white
      { fraction: 0.2, color: [230, 115, 20, 255] }, // vivid orange
    ]);
    const res = extractSwatches(buf, 100, 100, { k: 5 });
    expect(res.tooLittleColor).toBe(false);
    expect(res.chromaticPixelRatio).toBeCloseTo(0.2, 2);
    expect(res.swatches.length).toBe(1);
    expect(res.swatches[0].areaFraction).toBeCloseTo(1, 3);
    expect(res.swatches[0].weight).toBeCloseTo(1, 3);
    expect(res.swatches[0].stdHue).toBeGreaterThan(15);
    expect(res.swatches[0].stdHue).toBeLessThan(40);
  });

  it("handles synthetic 2-color orange + blue image cleanly without duplicate/NaN centroids", () => {
    const buf = makeSplitImage(120, 120, [
      { fraction: 0.6, color: [255, 128, 0, 255] }, // pure orange (std 30°)
      { fraction: 0.4, color: [0, 0, 255, 255] }, // pure blue (std 240°)
    ]);
    const res = extractSwatches(buf, 120, 120, { k: 5 });
    expect(res.tooLittleColor).toBe(false);
    expect(res.swatches).toHaveLength(2);
    expect(res.swatches[0].id).toBe("swatch-0");
    expect(res.swatches[1].id).toBe("swatch-1");

    const weightSum = res.swatches.reduce((acc, s) => acc + s.weight, 0);
    expect(weightSum).toBeCloseTo(1, 6);
    expect(res.swatches.every((s) => Number.isFinite(s.stdHue) && Number.isFinite(s.weight))).toBe(true);
    expect(res.swatches[0].areaFraction * res.swatches[0].oklch[1]).toBeGreaterThanOrEqual(
      res.swatches[1].areaFraction * res.swatches[1].oklch[1] - 1e-6
    );
  });

  it("is strictly deterministic across repeated runs with identical seed", () => {
    const w = 128;
    const h = 128;
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        buf[idx] = Math.round((x / w) * 255);
        buf[idx + 1] = Math.round((y / h) * 200);
        buf[idx + 2] = Math.round(((w - x) / w) * 220);
        buf[idx + 3] = 255;
      }
    }

    const run1 = extractSwatches(buf, w, h, { k: 5, seed: 12345 });
    const run2 = extractSwatches(buf, w, h, { k: 5, seed: 12345 });
    expect(run1.swatches).toEqual(run2.swatches);
    expect(run1.swatches).toHaveLength(5);
  });

  it("completes 256px extraction well under 300ms", () => {
    const w = 256;
    const h = 256;
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        buf[idx] = (x * 3 + y) % 256;
        buf[idx + 1] = (y * 2 + 40) % 256;
        buf[idx + 2] = ((255 - x) * 2) % 256;
        buf[idx + 3] = 255;
      }
    }
    const res = extractSwatches(buf, w, h, { k: 5 });
    expect(res.durationMs).toBeLessThan(300);
  });

  it("extracts shadow, midtone, and highlight toneSamples before chromatic filtering", () => {
    const buf = makeSplitImage(100, 100, [
      { fraction: 0.35, color: [36, 16, 4, 255] }, // deep warm shadow (L < 0.25, C >= 0.015)
      { fraction: 0.35, color: [128, 128, 128, 255] }, // neutral midtone (0.35<=L<=0.65, C<0.08)
      { fraction: 0.3, color: [250, 224, 242, 255] }, // near-white highlight with magenta cast (L > 0.80, C >= 0.015)
    ]);

    const res = extractSwatches(buf, 100, 100, { k: 5 });
    expect(res.toneSamples).toHaveLength(3);

    const shadow = res.toneSamples.find((t) => t.id === "shadow")!;
    const midtone = res.toneSamples.find((t) => t.id === "midtone")!;
    const highlight = res.toneSamples.find((t) => t.id === "highlight")!;

    expect(shadow.pixelCount).toBe(3500);
    expect(shadow.label).toBe("Shadows");
    expect(shadow.isNeutral).toBe(false);
    expect(shadow.castDetail).toMatch(/Shadow/);

    expect(midtone.pixelCount).toBe(3500);
    expect(midtone.label).toBe("Midtones");
    expect(midtone.isNeutral).toBe(true);
    expect(midtone.hueName).toBe("neutral");
    expect(midtone.castDetail).toBe("neutral");

    expect(highlight.pixelCount).toBe(3000);
    expect(highlight.label).toBe("Highlights");
    expect(highlight.isNeutral).toBe(false);
    expect(highlight.castDetail).toMatch(/Near-white/);
  });

  it("keeps neutral OKLab toneSamples consistent near black and white despite high HSL sat", () => {
    const buf = makeSplitImage(40, 40, [
      { fraction: 0.5, color: [18, 12, 8, 255] }, // L < 0.25, C ≈ 0.0134 (< 0.015)
      { fraction: 0.5, color: [255, 253, 250, 255] }, // L > 0.80, C ≈ 0.0045 (< 0.015)
    ]);
    const res = extractSwatches(buf, 40, 40);
    const shadow = res.toneSamples.find((t) => t.id === "shadow")!;
    const highlight = res.toneSamples.find((t) => t.id === "highlight")!;

    expect(shadow.isNeutral).toBe(true);
    expect(shadow.hueName).toBe("neutral");
    expect(shadow.castDetail).toBe("neutral");

    expect(highlight.isNeutral).toBe(true);
    expect(highlight.hueName).toBe("neutral");
    expect(highlight.castDetail).toBe("neutral");
  });

  it("still returns toneSamples when tooLittleColor is true on neutral/tinted images", () => {
    const tintedGray = makeSolidImage(40, 40, [130, 126, 128, 255]);
    const res = extractSwatches(tintedGray, 40, 40);
    expect(res.tooLittleColor).toBe(true);
    expect(res.swatches).toHaveLength(0);
    expect(res.toneSamples).toHaveLength(1);
    expect(res.toneSamples[0].id).toBe("midtone");
    expect(res.toneSamples[0].pixelCount).toBe(1600);
  });
});
