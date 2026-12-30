/**
 * Strictly monotonic, invertible piecewise-linear mapping between
 * standard HSL/RGB hue (0..360°) and an artistic RYB color wheel (0..360°).
 *
 * Key oppositions preserved:
 * - Orange (30° std -> 60° RYB) opposes Blue (240° std -> 240° RYB)
 * - Red (0° std -> 0° RYB) opposes Green (120° std -> 180° RYB)
 * - Yellow (60° std -> 120° RYB) opposes Purple/Violet (270° std -> 300° RYB)
 */

import { hslToRgb, normalizeHue, rgbToHex } from "./colorSpace";

const RYB_ANCHORS: ReadonlyArray<readonly [std: number, ryb: number]> = [
  [0, 0],
  [30, 60],
  [60, 120],
  [120, 180],
  [180, 210],
  [240, 240],
  [270, 300],
  [300, 330],
  [360, 360],
];

/** Map standard hue (0..360°) to artistic RYB wheel hue (0..360°). */
export function toRybHue(stdHue: number): number {
  const h = normalizeHue(stdHue);
  for (let i = 0; i < RYB_ANCHORS.length - 1; i++) {
    const [s0, r0] = RYB_ANCHORS[i];
    const [s1, r1] = RYB_ANCHORS[i + 1];
    if (h >= s0 && h <= s1) {
      const t = (h - s0) / (s1 - s0);
      return normalizeHue(r0 + t * (r1 - r0));
    }
  }
  return 0;
}

/** Map artistic RYB wheel hue (0..360°) back to standard hue (0..360°). */
export function fromRybHue(rybHue: number): number {
  const h = normalizeHue(rybHue);
  for (let i = 0; i < RYB_ANCHORS.length - 1; i++) {
    const [s0, r0] = RYB_ANCHORS[i];
    const [s1, r1] = RYB_ANCHORS[i + 1];
    if (h >= r0 && h <= r1) {
      const t = (h - r0) / (r1 - r0);
      return normalizeHue(s0 + t * (s1 - s0));
    }
  }
  return 0;
}

/** Render an RYB hue angle as a `#rrggbb` hex stop for wheel UI rendering. */
export function rybHueToHex(rybHue: number, sat = 0.78, lum = 0.56): string {
  const stdHue = fromRybHue(rybHue);
  return rgbToHex(hslToRgb(stdHue, sat, lum));
}
