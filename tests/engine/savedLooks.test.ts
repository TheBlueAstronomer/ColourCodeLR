import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  STORAGE_KEY,
  createSavedLookFromState,
  exportLookJson,
  hslToRgb,
  loadSavedLooks,
  matchSwatchesToAnchors,
  parseLookJson,
  rgbToOklab,
  rgbToOklch,
  saveSavedLooks,
  toRybHue,
  validateSavedLook,
} from "../../src/engine";
import type { ExtractedSwatch } from "../../src/types/contract";

function makeSwatch(
  id: string,
  stdHue: number,
  weight: number,
  opts?: Partial<Pick<ExtractedSwatch, "pinned" | "muted" | "isSkinTone">>
): ExtractedSwatch {
  const rgb = hslToRgb(stdHue, 0.7, 0.5);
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

describe("savedLooks", () => {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };

  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", mockLocalStorage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("creates, saves, loads, exports, and parses saved looks cleanly", () => {
    const look = createSavedLookFromState({
      id: "look-1",
      name: "  Amber Dusk  ",
      createdAt: 1700000000000,
      mode: "harmony",
      wheelMode: "ryb",
      harmonyType: "complementary",
      rotationOverrideDeg: 400,
      strength: 1.5,
      skinToneProtection: true,
      lockedAnchorsRyb: [60, 240],
      lockedAnchorsStd: [30, 240],
      referenceLabel: "Hero Set",
    });

    expect(look.name).toBe("Amber Dusk");
    expect(look.rotationOverrideDeg).toBe(40);
    expect(look.strength).toBe(1);

    saveSavedLooks([look]);
    expect(store.has(STORAGE_KEY)).toBe(true);
    expect(loadSavedLooks()).toEqual([look]);

    const json = exportLookJson(look);
    expect(parseLookJson(json)).toEqual(look);

    // Supports `{ looks: [...] }` envelope
    const wrapped = JSON.stringify({ looks: [{ invalid: true }, look] });
    expect(parseLookJson(wrapped)).toEqual(look);
  });

  it("rejects malformed look payloads gracefully", () => {
    expect(validateSavedLook(null)).toBeNull();
    expect(validateSavedLook({ id: "", name: "Bad" })).toBeNull();
    expect(
      validateSavedLook({
        id: "x",
        name: "Bad Mode",
        createdAt: 1,
        mode: "invalid",
        wheelMode: "ryb",
        harmonyType: "complementary",
        rotationOverrideDeg: null,
        strength: 0.5,
        skinToneProtection: true,
      })
    ).toBeNull();
    expect(parseLookJson("{broken json")).toBeNull();

    store.set(STORAGE_KEY, JSON.stringify([{ bad: true }]));
    expect(loadSavedLooks()).toEqual([]);
  });

  it("solves source swatches onto locked anchors with guardrails and active wheelMode", () => {
    const swatches = [
      makeSwatch("s0", 20, 0.5),
      makeSwatch("skin", 28, 0.3, { isSkinTone: true }),
      makeSwatch("pin", 120, 0.2, { pinned: true }),
    ];

    const res = matchSwatchesToAnchors(
      swatches,
      [60, 240],
      [30, 240],
      "ryb",
      { skinToneProtection: true, maxSkinHueShiftDeg: 3, maxHueShiftDeg: 25 },
      0.5
    );

    expect(res.matchPct).toBeGreaterThan(0);
    expect(res.matchPct).toBeLessThanOrEqual(100);
    // s0 (20°) is 8° from skin (28°) moving +10° toward skin -> Skin Shield tapers it cleanly
    const s0Delta = res.shifts.find((s) => s.swatchId === "s0")!.deltaHueDeg;
    expect(s0Delta).toBeGreaterThan(0);
    expect(s0Delta).toBeLessThan(10);
    expect(Math.abs(res.shifts.find((s) => s.swatchId === "skin")!.deltaHueDeg)).toBeLessThanOrEqual(3);
    expect(res.shifts.find((s) => s.swatchId === "pin")!.deltaHueDeg).toBe(0);

    // Empty anchors return zero shifts and 100%
    const empty = matchSwatchesToAnchors(swatches, [], [], "rgb");
    expect(empty.matchPct).toBe(100);
    expect(empty.shifts.every((s) => s.deltaHueDeg === 0)).toBe(true);
  });
});
