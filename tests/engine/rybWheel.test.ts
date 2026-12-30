import { describe, expect, it } from "vitest";
import { fromRybHue, shortestAngularDelta, toRybHue, rybHueToHex } from "../../src/engine";

describe("rybWheel", () => {
  it("preserves key artistic anchor mappings and oppositions", () => {
    expect(toRybHue(0)).toBeCloseTo(0, 6);
    expect(toRybHue(30)).toBeCloseTo(60, 6);
    expect(toRybHue(60)).toBeCloseTo(120, 6);
    expect(toRybHue(120)).toBeCloseTo(180, 6);
    expect(toRybHue(180)).toBeCloseTo(210, 6);
    expect(toRybHue(240)).toBeCloseTo(240, 6);
    expect(toRybHue(270)).toBeCloseTo(300, 6);
    expect(toRybHue(300)).toBeCloseTo(330, 6);
    expect(toRybHue(360)).toBeCloseTo(0, 6);

    // Artistic opposition checks
    // Orange (30° std -> 60° RYB) opposes Blue (240° std -> 240° RYB)
    expect(Math.abs(shortestAngularDelta(toRybHue(30), toRybHue(240)))).toBeCloseTo(180, 6);
    // Red (0° std -> 0° RYB) opposes Green (120° std -> 180° RYB)
    expect(Math.abs(shortestAngularDelta(toRybHue(0), toRybHue(120)))).toBeCloseTo(180, 6);
    // Yellow (60° std -> 120° RYB) opposes Purple/Violet (270° std -> 300° RYB)
    expect(Math.abs(shortestAngularDelta(toRybHue(60), toRybHue(270)))).toBeCloseTo(180, 6);
  });

  it("is strictly monotonically increasing across [0, 360)", () => {
    let prev = toRybHue(0);
    for (let deg = 1; deg < 360; deg++) {
      const next = toRybHue(deg);
      expect(next).toBeGreaterThan(prev);
      prev = next;
    }
  });

  it("round-trips stdHue <-> rybHue with error well below 0.01°", () => {
    let maxErr = 0;
    for (let deg = 0; deg < 360; deg += 0.25) {
      const roundTrip = fromRybHue(toRybHue(deg));
      const err = Math.abs(shortestAngularDelta(deg, roundTrip));
      if (err > maxErr) maxErr = err;
    }
    expect(maxErr).toBeLessThan(0.01);
  });

  it("renders valid hex stops for wheel rendering", () => {
    expect(rybHueToHex(0)).toMatch(/^#[0-9a-f]{6}$/);
    expect(rybHueToHex(60, 0.9, 0.5)).toMatch(/^#[0-9a-f]{6}$/);
    expect(rybHueToHex(240)).toMatch(/^#[0-9a-f]{6}$/);
  });
});
