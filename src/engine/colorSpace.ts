/**
 * Pure TypeScript color-space conversions with zero DOM/React dependencies.
 * Conversions: sRGB (0..255 or 0..1) <-> Linear RGB <-> OKLab <-> OKLCh, HSL, Hex.
 */

export type RgbTuple = [number, number, number];
export type OklabTuple = [number, number, number];
export type OklchTuple = [number, number, number];
export type HslTuple = [number, number, number];

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

/** Wrap any angle in degrees cleanly into [0, 360). */
export function normalizeHue(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let wrapped = deg % 360;
  if (wrapped < 0) wrapped += 360;
  if (wrapped >= 360 || Object.is(wrapped, -0)) return 0;
  return wrapped;
}

/** Signed shortest angular delta from `fromDeg` to `toDeg` in (-180, 180]. */
export function shortestAngularDelta(fromDeg: number, toDeg: number): number {
  if (!Number.isFinite(fromDeg) || !Number.isFinite(toDeg)) return 0;
  let delta = (((toDeg - fromDeg) % 360) + 540) % 360 - 180;
  if (delta <= -180) delta += 360;
  return delta === 0 ? 0 : delta;
}

/** Convert sRGB channel [0, 1] to linear-light RGB [0, 1]. */
export function srgbToLinear(c: number): number {
  const v = clamp(c, 0, 1);
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

const SRGB_TO_LINEAR_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  SRGB_TO_LINEAR_LUT[i] = srgbToLinear(i / 255);
}

/** Fast 8-bit sRGB [0..255] channel to linear-light RGB [0, 1] via a 256-entry LUT. */
export function srgbToLinearByte(byte: number): number {
  if (!Number.isFinite(byte)) return 0;
  if (byte <= 0) return SRGB_TO_LINEAR_LUT[0];
  if (byte >= 255) return SRGB_TO_LINEAR_LUT[255];
  return SRGB_TO_LINEAR_LUT[Math.round(byte)];
}

/** Convert linear-light RGB channel [0, 1] to sRGB [0, 1]. */
export function linearToSrgb(c: number): number {
  const v = clamp(c, 0, 1);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

/** Convert 8-bit sRGB [0..255] to OKLab [L (0..1), a, b]. */
export function rgbToOklab(r: number, g: number, b: number): OklabTuple {
  const lr =
    Number.isInteger(r) && r >= 0 && r <= 255
      ? SRGB_TO_LINEAR_LUT[r]
      : srgbToLinear(r / 255);
  const lg =
    Number.isInteger(g) && g >= 0 && g <= 255
      ? SRGB_TO_LINEAR_LUT[g]
      : srgbToLinear(g / 255);
  const lb =
    Number.isInteger(b) && b >= 0 && b <= 255
      ? SRGB_TO_LINEAR_LUT[b]
      : srgbToLinear(b / 255);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

/** Convert OKLab [L, a, b] to clamped 8-bit sRGB [0..255]. */
export function oklabToRgb(L: number, a: number, b: number): RgbTuple {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const lr = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  return [
    clamp(Math.round(linearToSrgb(lr) * 255), 0, 255),
    clamp(Math.round(linearToSrgb(lg) * 255), 0, 255),
    clamp(Math.round(linearToSrgb(lb) * 255), 0, 255),
  ];
}

/** Convert OKLab [L, a, b] to OKLCh [L, C, h (0..360)]. */
export function oklabToOklch(L: number, a: number, b: number): OklchTuple {
  const C = Math.hypot(a, b);
  const h = C < 1e-10 ? 0 : normalizeHue((Math.atan2(b, a) * 180) / Math.PI);
  return [L, C, h];
}

/** Convert OKLCh [L, C, h (deg)] to OKLab [L, a, b]. */
export function oklchToOklab(L: number, C: number, h: number): OklabTuple {
  const rad = (normalizeHue(h) * Math.PI) / 180;
  return [L, C * Math.cos(rad), C * Math.sin(rad)];
}

/** Convert 8-bit sRGB [0..255] to OKLCh [L, C, h (0..360)]. */
export function rgbToOklch(r: number, g: number, b: number): OklchTuple {
  const [L, a, okB] = rgbToOklab(r, g, b);
  return oklabToOklch(L, a, okB);
}

/** Convert OKLCh [L, C, h (deg)] to clamped 8-bit sRGB [0..255]. */
export function oklchToRgb(L: number, C: number, h: number): RgbTuple {
  const [labL, a, b] = oklchToOklab(L, C, h);
  return oklabToRgb(labL, a, b);
}

/** Convert 8-bit sRGB [0..255] to HSL [h (0..360), s (0..1), l (0..1)]. */
export function rgbToHsl(r: number, g: number, b: number): HslTuple {
  const rn = clamp(r / 255, 0, 1);
  const gn = clamp(g / 255, 0, 1);
  const bn = clamp(b / 255, 0, 1);

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) {
    return [0, 0, l];
  }

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);

  let h: number;
  if (max === rn) {
    h = (gn - bn) / delta + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / delta + 2;
  } else {
    h = (rn - gn) / delta + 4;
  }

  return [normalizeHue(h * 60), s, l];
}

/** Convert HSL [h (deg), s (0..1), l (0..1)] to 8-bit sRGB [0..255]. */
export function hslToRgb(h: number, s: number, l: number): RgbTuple {
  const hue = normalizeHue(h);
  const sat = clamp(s, 0, 1);
  const lum = clamp(l, 0, 1);

  if (sat === 0) {
    const v = clamp(Math.round(lum * 255), 0, 255);
    return [v, v, v];
  }

  const c = (1 - Math.abs(2 * lum - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lum - c / 2;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;

  if (hue < 60) {
    r1 = c;
    g1 = x;
  } else if (hue < 120) {
    r1 = x;
    g1 = c;
  } else if (hue < 180) {
    g1 = c;
    b1 = x;
  } else if (hue < 240) {
    g1 = x;
    b1 = c;
  } else if (hue < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }

  return [
    clamp(Math.round((r1 + m) * 255), 0, 255),
    clamp(Math.round((g1 + m) * 255), 0, 255),
    clamp(Math.round((b1 + m) * 255), 0, 255),
  ];
}

/** Convert 8-bit sRGB tuple to lowercase `#rrggbb` hex string. */
export function rgbToHex(rgb: RgbTuple): string {
  const toByteHex = (v: number): string =>
    clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0");
  return `#${toByteHex(rgb[0])}${toByteHex(rgb[1])}${toByteHex(rgb[2])}`;
}

const HUE_BUCKETS: ReadonlyArray<{
  name: string;
  start: number;
  end: number; // may exceed 360 for wrapping red
}> = [
  { name: "red", start: 345, end: 372 },
  { name: "red-orange", start: 12, end: 26 },
  { name: "orange", start: 26, end: 46 },
  { name: "yellow", start: 46, end: 68 },
  { name: "yellow-green", start: 68, end: 98 },
  { name: "green", start: 98, end: 150 },
  { name: "teal", start: 150, end: 174 },
  { name: "cyan", start: 174, end: 196 },
  { name: "sky blue", start: 196, end: 218 },
  { name: "blue", start: 218, end: 252 },
  { name: "violet", start: 252, end: 286 },
  { name: "magenta", start: 286, end: 345 },
];

/**
 * Human-readable hue family name for a standard HSL hue angle in [0, 360).
 * When `sat` is supplied and below 0.06, returns "neutral".
 */
export function getHueName(stdHue: number, sat?: number): string {
  if (sat !== undefined && sat < 0.06) return "neutral";
  const h = normalizeHue(stdHue);
  if (h < 12 || h >= 345) return "red";
  if (h < 26) return "red-orange";
  if (h < 46) return "orange";
  if (h < 68) return "yellow";
  if (h < 98) return "yellow-green";
  if (h < 150) return "green";
  if (h < 174) return "teal";
  if (h < 196) return "cyan";
  if (h < 218) return "sky blue";
  if (h < 252) return "blue";
  if (h < 286) return "violet";
  return "magenta";
}

/**
 * Describes subtle hue casts for near-white/shadow/low-saturation tones,
 * or neighbor leaning descriptions for chromatic hues.
 */
export function describeHueDetail(
  stdHue: number,
  sat?: number,
  lum?: number
): string {
  if (sat !== undefined && sat < 0.015) {
    return "neutral";
  }

  const h = normalizeHue(stdHue);
  const baseName = getHueName(h);

  if (lum !== undefined && lum >= 0.85) {
    const intensity = sat !== undefined && sat < 0.12 ? "slight " : "";
    return `Near-white · ${intensity}${baseName} cast`;
  }

  if (lum !== undefined && lum <= 0.22) {
    if (sat !== undefined && sat < 0.06) {
      return `Shadow · slight ${baseName} cast`;
    }
    let temp = "";
    if (h < 68 || h >= 330) {
      temp = "warm ";
    } else if (h >= 150 && h < 270) {
      temp = "cool ";
    }
    return `Shadow · ${temp}${baseName} cast`;
  }

  if (sat !== undefined && sat < 0.06) {
    return `slight ${baseName} cast`;
  }

  if (sat !== undefined && sat < 0.14) {
    return `muted ${baseName}`;
  }

  const unwrapped = h < 12 ? h + 360 : h;
  let bucketIdx = 0;
  for (let i = 0; i < HUE_BUCKETS.length; i++) {
    if (unwrapped >= HUE_BUCKETS[i].start && unwrapped < HUE_BUCKETS[i].end) {
      bucketIdx = i;
      break;
    }
  }

  const bucket = HUE_BUCKETS[bucketIdx];
  const width = bucket.end - bucket.start;
  const t = width > 0 ? (unwrapped - bucket.start) / width : 0.5;
  if (t < 0.25) {
    const prev = HUE_BUCKETS[(bucketIdx - 1 + HUE_BUCKETS.length) % HUE_BUCKETS.length];
    return `${bucket.name} · leaning ${prev.name}`;
  }
  if (t > 0.75) {
    const next = HUE_BUCKETS[(bucketIdx + 1) % HUE_BUCKETS.length];
    return `${bucket.name} · leaning ${next.name}`;
  }
  return bucket.name;
}

/**
 * Inclusive human skin-tone detector calibrated across the Monk Skin Tone Scale
 * (MST 1–10) and cool, rosy, neutral, golden, olive, and deep-shadow undertones.
 *
 * Combines a perceptually uniform OKLCh locus (avoiding HSL lightness warp and
 * rejecting vivid neon orange/red) with a YCbCr melanin/blood chrominance check.
 * Optional `rgb` avoids OKLCh->sRGB round-trip rounding when already available.
 */
export function isSkinToneCandidate(
  _stdHue: number,
  oklch: OklchTuple,
  rgb?: RgbTuple
): boolean {
  const [L, C, okH] = oklch;
  if (L < 0.18 || L > 0.965) return false;
  if (C < 0.01 || C > 0.145) return false;
  if (okH < 24 || okH > 88) return false;

  const [r, g, b] = rgb ?? oklchToRgb(L, C, okH);
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;

  return cb >= 82 && cb <= 126.5 && cr >= 130 && cr <= 174 && cr - cb >= 4;
}

/**
 * Resolves a swatch's effective `isSkinTone` flag honoring any manual override.
 */
export function resolveIsSkinTone(swatch: {
  stdHue: number;
  oklch: OklchTuple;
  rgb?: RgbTuple;
  skinToneOverride?: "auto" | "skin" | "not_skin";
}): boolean {
  if (swatch.skinToneOverride === "skin") return true;
  if (swatch.skinToneOverride === "not_skin") return false;
  return isSkinToneCandidate(swatch.stdHue, swatch.oklch, swatch.rgb);
}

export interface VectorscopeSkinResult {
  detected: boolean;
  coveragePct: number;
  skinPixelCount: number;
  sampledPixelCount: number;
}

/**
 * Background Rec. 601 YCbCr vectorscope skin-line detector (no UI vectorscope).
 *
 * Across the Monk Skin Tone Scale (MST 1–10), human skin clusters tightly on
 * the vectorscope I-line (~125°–135° in CbCr space, chroma radius 14–46).
 * Tight bounds reject red brick (~118°), terracotta (~122° / dist > 48),
 * warm grays (dist < 14), neon orange (dist > 100), golden sunsets (~144°),
 * foliage (~214°), and blue skies (~315°).
 */
export function detectSkinViaVectorscope(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  minCoveragePct = 1.5
): VectorscopeSkinResult {
  const totalPixels = Math.min(width * height, Math.floor(rgba.length / 4));
  if (totalPixels <= 0) {
    return { detected: false, coveragePct: 0, skinPixelCount: 0, sampledPixelCount: 0 };
  }

  const step = Math.max(1, Math.floor(totalPixels / 20000));
  let skinCount = 0;
  let sampledCount = 0;

  for (let p = 0; p < totalPixels; p += step) {
    const idx = p * 4;
    if (rgba[idx + 3] < 128) continue;
    sampledCount++;

    const r = rgba[idx];
    const g = rgba[idx + 1];
    const b = rgba[idx + 2];

    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    if (y < 36 || y > 236) continue;

    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    if (cb < 86 || cb > 125 || cr < 134 || cr > 168) continue;

    const dx = cb - 128;
    const dy = cr - 128;
    const dist = Math.hypot(dx, dy);
    if (dist < 14 || dist > 46) continue;

    // Angle in degrees around neutral center (atan2(Cr-128, Cb-128))
    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (angleDeg >= 123 && angleDeg <= 141) {
      skinCount++;
    }
  }

  const coveragePct = sampledCount > 0 ? (skinCount / sampledCount) * 100 : 0;
  return {
    detected: coveragePct >= minCoveragePct,
    coveragePct: Math.round(coveragePct * 10) / 10,
    skinPixelCount: skinCount,
    sampledPixelCount: sampledCount,
  };
}
