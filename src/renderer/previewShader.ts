import { COLOR_MIXER_BANDS } from "../engine/colorMixerSerializer";
import { srgbToLinear } from "../engine/colorSpace";
import type { ColorGradingSettings } from "../types/contract";

export interface PreviewSwatchUniform {
  /** Standard HSL hue in [0, 360) */
  stdHue: number;
  /** Saturation in [0, 1] */
  sat: number;
  /** Lightness in [0, 1] */
  lum: number;
  /** Effective signed hue shift in degrees (already scaled by strength) */
  deltaHueDeg: number;
  /** Effective saturation shift in [-1, 1] (already scaled by strength) */
  deltaSat: number;
  /** Effective luminance shift in [-1, 1] (already scaled by strength) */
  deltaLum: number;
  /** Influence weight in [0, 1] (0 disables swatch) */
  weight: number;
}

export interface PreviewRenderParams {
  swatches: PreviewSwatchUniform[];
  /** Global strength [0, 1] (applied if caller passes unscaled deltas; usually 1 when pre-scaled) */
  strength: number;
  /** When true, show untouched original pixels (instant, zero fade) */
  showOriginal: boolean;
  /** Split compare X position in [0, 1]; pass -1 to disable split */
  splitPos: number;
  /** When true, soften chroma/luminance protection gates so tinted neutrals, shadows, and highlights visibly respond */
  bypassToneGates?: boolean;
  /** When true, widen hue falloff and relax S/L falloff to preview global Color Mixer behavior */
  broadMixerMode?: boolean;
  /** Optional 3-way Lightroom Color Grading split tone (applied after Mixer / Point Color) */
  colorGrading?: ColorGradingSettings | null;
}

const MAX_SWATCHES = 12;

const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 a_position;
in vec2 a_texCoord;

out vec2 v_uv;

void main() {
  v_uv = a_texCoord;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

/**
 * Fragment shader calibrated directly against live Adobe Lightroom Classic
 * lossless TIFF renders (35-case suite in calibration/measurements.json):
 *
 * - Operates in **Linear ProPhoto RGB HSV** (D65 sRGB <-> D50 ProPhoto matrix),
 *   cutting Color Mixer MAE from 11.18/255 (sRGB) down to **0.80/255**.
 * - Color Mixer mode uses Lightroom Classic's 8 measured ProPhoto HSV knots
 *   [0, 30, 55, 97, 161, 230, 275, 329]°, per-band asymmetric -100/+100 throws,
 *   and cosine interpolation between adjacent knots (0.04° MAE on Red+Orange -100).
 * - Point Color mode matches swatches and rotates hue in Linear ProPhoto HSV,
 *   preserving ProPhoto S & V (measured dS=0.0%, dV=0.1%, ±35° full throw).
 */
const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

const int MAX_SWATCHES = 12;
const float PI = 3.14159265359;
// Live-calibrated Point Color Range=50 falloff (~50° FWHM in Linear ProPhoto HSV)
const float BASE_HUE_SIGMA = 0.062;
const float INV_TWO_SIGMA_SQ = 1.0 / (2.0 * BASE_HUE_SIGMA * BASE_HUE_SIGMA);
const float HUE_CUTOFF = BASE_HUE_SIGMA * 2.5;

uniform sampler2D u_image;
uniform int u_swatchCount;
uniform vec3 u_swatchPpHsv[MAX_SWATCHES]; // Precomputed Linear ProPhoto HSV per swatch
uniform vec3 u_deltas[MAX_SWATCHES];      // Mixer: [slider -1..1, sat -1..1, lum -1..1]; PC: [dHue rad, sat, lum]
uniform float u_weights[MAX_SWATCHES];    // 0 disables swatch
uniform vec2 u_mixerThrows[8];            // x: negThrowDeg, y: posThrowDeg (from COLOR_MIXER_BANDS)
uniform float u_strength;
uniform int u_showOriginal;
uniform float u_splitPos;
uniform int u_bypassToneGates;
uniform int u_broadMixerMode;
uniform int u_cgEnabled;
uniform vec3 u_cgSats;                    // x: shadow, y: midtone, z: highlight [0..1]
uniform vec2 u_cgShadowDir;               // Precomputed OKLab unit tint direction
uniform vec2 u_cgMidtoneDir;              // Precomputed OKLab unit tint direction
uniform vec2 u_cgHighlightDir;            // Precomputed OKLab unit tint direction
uniform vec2 u_cgBlendBalance;            // x: blending [0..1], y: balance [-1..1]

in vec2 v_uv;
out vec4 outColor;

vec3 srgbToLinear(vec3 c) {
  c = max(c, vec3(0.0));
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}

vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}

// D65 linear sRGB -> D50 linear ProPhoto RGB (Bradford adapted)
vec3 srgbLinToProPhoto(vec3 c) {
  return vec3(
    0.529317 * c.r + 0.330092 * c.g + 0.140588 * c.b,
    0.098368 * c.r + 0.873465 * c.g + 0.028169 * c.b,
    0.016879 * c.r + 0.117663 * c.g + 0.865457 * c.b
  );
}

// D50 linear ProPhoto RGB -> D65 linear sRGB (Bradford adapted)
vec3 proPhotoToSrgbLin(vec3 c) {
  return vec3(
     2.034193 * c.r - 0.727420 * c.g - 0.306766 * c.b,
    -0.228811 * c.r + 1.231729 * c.g - 0.002922 * c.b,
    -0.008565 * c.r - 0.153273 * c.g + 1.161839 * c.b
  );
}

vec3 rgbToHsv(vec3 c) {
  c = max(c, vec3(0.0));
  float cMax = max(max(c.r, c.g), c.b);
  float cMin = min(min(c.r, c.g), c.b);
  float d = cMax - cMin;
  float h = 0.0;
  float s = (cMax > 1e-6) ? (d / cMax) : 0.0;
  if (d > 1e-6) {
    if (cMax == c.r) {
      h = mod((c.g - c.b) / d, 6.0);
    } else if (cMax == c.g) {
      h = (c.b - c.r) / d + 2.0;
    } else {
      h = (c.r - c.g) / d + 4.0;
    }
    h /= 6.0;
  }
  return vec3(h, clamp(s, 0.0, 1.0), max(cMax, 0.0));
}

vec3 hsvToRgb(vec3 hsv) {
  float h = fract(hsv.x) * 6.0;
  float s = clamp(hsv.y, 0.0, 1.0);
  float v = max(hsv.z, 0.0);
  float c = v * s;
  float x = c * (1.0 - abs(mod(h, 2.0) - 1.0));
  float m = v - c;
  vec3 rgb;
  if (h < 1.0)      rgb = vec3(c, x, 0.0);
  else if (h < 2.0) rgb = vec3(x, c, 0.0);
  else if (h < 3.0) rgb = vec3(0.0, c, x);
  else if (h < 4.0) rgb = vec3(0.0, x, c);
  else if (h < 5.0) rgb = vec3(x, 0.0, c);
  else              rgb = vec3(c, 0.0, x);
  return rgb + m;
}

float circularHueDist(float a, float b) {
  float d = abs(a - b);
  return min(d, 1.0 - d);
}

// Convert normalized Color Mixer slider [-1..1] to ProPhoto HSV hue degrees
// using Lightroom Classic's live-measured asymmetric throws per band.
float mixerBandHueDeg(int idx, float slider) {
  vec2 throws = u_mixerThrows[idx];
  return slider * ((slider >= 0.0) ? throws.y : throws.x);
}

// Cosine-interpolated 8-knot Lightroom Classic Color Mixer response in Linear
// ProPhoto HSV (measured 0.80/255 MAE across all 16 Hue renders x 3 sat tiers).
// Returns vec3(deltaHueDeg, deltaSat[-1..1], deltaLum[-1..1]).
vec3 sampleColorMixerProPhoto(float ppHueDeg) {
  float knots[8];
  knots[0] = 0.0;   // Red
  knots[1] = 30.0;  // Orange
  knots[2] = 55.0;  // Yellow
  knots[3] = 97.0;  // Green
  knots[4] = 161.0; // Aqua
  knots[5] = 230.0; // Blue
  knots[6] = 275.0; // Purple
  knots[7] = 329.0; // Magenta

  float h = mod(ppHueDeg, 360.0);
  int i0 = 7;
  int i1 = 0;
  float k0 = knots[7];
  float k1 = knots[0] + 360.0;
  float hAdj = (h < knots[0]) ? (h + 360.0) : h;

  for (int i = 0; i < 7; i++) {
    if (h >= knots[i] && h < knots[i + 1]) {
      i0 = i;
      i1 = i + 1;
      k0 = knots[i];
      k1 = knots[i + 1];
      hAdj = h;
      break;
    }
  }

  float t = clamp((hAdj - k0) / max(k1 - k0, 1e-4), 0.0, 1.0);
  float w = 0.5 - 0.5 * cos(t * PI);

  vec3 d0 = vec3(mixerBandHueDeg(i0, u_deltas[i0].x), u_deltas[i0].y, u_deltas[i0].z);
  vec3 d1 = vec3(mixerBandHueDeg(i1, u_deltas[i1].x), u_deltas[i1].y, u_deltas[i1].z);
  return mix(d0, d1, w);
}

// Gently compress out-of-gamut linear sRGB toward achromatic luminance to avoid harsh channel clipping
vec3 softGamutClamp(vec3 lin) {
  float minC = min(min(lin.r, lin.g), lin.b);
  float maxC = max(max(lin.r, lin.g), lin.b);
  if (minC >= 0.0 && maxC <= 1.0) {
    return lin;
  }
  float lum = dot(lin, vec3(0.2126, 0.7152, 0.0722));
  float t = 1.0;
  if (minC < 0.0) {
    t = min(t, lum / max(lum - minC, 1e-5));
  }
  if (maxC > 1.0) {
    t = min(t, (1.0 - lum) / max(maxC - lum, 1e-5));
  }
  t = clamp(t, 0.0, 1.0);
  return clamp(mix(vec3(lum), lin, t), 0.0, 1.0);
}

// Ottosson OKLab conversion for perceptually smooth 3-way Color Grading tinting
vec3 linearSrgbToOklab(vec3 c) {
  float l = 0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b;
  float m = 0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b;
  float s = 0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b;
  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 oklabToLinearSrgb(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  return vec3(
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
  );
}

vec3 applyColorGradingLin(vec3 lin) {
  if (u_cgEnabled == 0) return lin;
  vec3 lab = linearSrgbToOklab(max(lin, vec3(0.0)));
  float L = lab.x;
  float midPoint = clamp(0.5 - u_cgBlendBalance.y * 0.22, 0.20, 0.80);
  float spread = mix(0.14, 0.38, clamp(u_cgBlendBalance.x, 0.0, 1.0));

  float wShadow = (1.0 - smoothstep(midPoint - spread, midPoint + spread * 0.45, L))
    * smoothstep(0.0, 0.08, L);
  float wHighlight = smoothstep(midPoint - spread * 0.45, midPoint + spread, L)
    * (1.0 - smoothstep(0.95, 1.0, L));
  float wMidtone = clamp(1.0 - max(wShadow, wHighlight) * 0.85, 0.0, 1.0)
    * smoothstep(0.08, 0.28, L) * (1.0 - smoothstep(0.75, 0.96, L));

  vec2 tint = vec2(0.0);
  // Subtle Lightroom 0..100 Sat (normalized 0..1) -> OKLab chroma offsets calibrated
  // against live renders, tapering on already-saturated areas (e.g. cobalt skies).
  float chromaTaper = 1.0 - smoothstep(0.14, 0.30, length(lab.yz)) * 0.45;
  if (u_cgSats.x > 0.001) {
    tint += u_cgShadowDir * (u_cgSats.x * 0.11 * wShadow * chromaTaper);
  }
  if (u_cgSats.y > 0.001) {
    tint += u_cgMidtoneDir * (u_cgSats.y * 0.10 * wMidtone * chromaTaper);
  }
  if (u_cgSats.z > 0.001) {
    tint += u_cgHighlightDir * (u_cgSats.z * 0.11 * wHighlight * chromaTaper);
  }

  vec3 nextLab = vec3(L, lab.y + tint.x, lab.z + tint.y);
  return softGamutClamp(oklabToLinearSrgb(nextLab));
}

void main() {
  vec4 tex = texture(u_image, v_uv);
  vec3 srgb = tex.rgb;

  // Instant zero-fade original view (Space hold or left side of Split)
  bool isSplitLeft = (u_splitPos >= 0.0) && (v_uv.x < u_splitPos);
  if (u_showOriginal == 1 || isSplitLeft) {
    outColor = vec4(srgb, tex.a);
    return;
  }

  vec3 baseLin = srgbToLinear(srgb);
  vec3 outLin = baseLin;

  if (u_strength > 0.0001 && u_swatchCount > 0) {
    vec3 pixPpLin = max(srgbLinToProPhoto(baseLin), vec3(0.0));
    vec3 ppHsv = rgbToHsv(pixPpLin);

    if (u_broadMixerMode == 1 && u_swatchCount >= 8) {
      // Lightroom's Color Mixer applies across all saturations and luminances
      // (only keeping pure achromatic grays/whites/blacks untouched).
      float neutralGuard = smoothstep(0.004, 0.035, ppHsv.y);
      if (neutralGuard > 0.001) {
        vec3 mDelta = sampleColorMixerProPhoto(ppHsv.x * 360.0) * (u_strength * neutralGuard);
        if (abs(mDelta.x) >= 1e-4 || abs(mDelta.y) >= 1e-5 || abs(mDelta.z) >= 1e-5) {
          float nextH = fract(ppHsv.x + mDelta.x / 360.0);
          // Live-calibrated ProPhoto HSV saturation & luminance gains (mixer_S_* / mixer_L_*)
          float satGain = (mDelta.y >= 0.0) ? (1.0 + 0.40 * mDelta.y) : (1.0 + mDelta.y);
          float lumGain = (mDelta.z >= 0.0) ? (1.0 + 0.90 * mDelta.z) : (1.0 + 0.72 * mDelta.z);
          float nextS = clamp(ppHsv.y * satGain, 0.0, 1.0);
          float nextV = max(0.0, ppHsv.z * lumGain);
          outLin = softGamutClamp(proPhotoToSrgbLin(hsvToRgb(vec3(nextH, nextS, nextV))));
        }
      }
    } else {
      // Point Color mode — live-verified in Linear ProPhoto HSV:
      // Preserves ProPhoto S & V during hue shifts (measured dS=0.0%, dV=0.1%).
      float pixLumApprox = dot(baseLin, vec3(0.2126, 0.7152, 0.0722));
      float chromaGate = (u_bypassToneGates == 1)
        ? smoothstep(0.005, 0.04, ppHsv.y)
        : smoothstep(0.035, 0.14, ppHsv.y);
      float lumGate = (u_bypassToneGates == 1)
        ? smoothstep(0.005, 0.03, pixLumApprox) * (1.0 - smoothstep(0.97, 0.999, pixLumApprox))
        : smoothstep(0.02, 0.09, pixLumApprox) * (1.0 - smoothstep(0.92, 0.995, pixLumApprox));
      float globalMask = chromaGate * lumGate;

      if (globalMask > 0.001) {
        float totalWeight = 0.0;
        vec3 accumDelta = vec3(0.0);

        for (int i = 0; i < MAX_SWATCHES; i++) {
          if (i >= u_swatchCount) break;
          float swWeight = u_weights[i];
          if (swWeight <= 0.0001) continue;

          vec3 swPpHsv = u_swatchPpHsv[i];
          float dh = circularHueDist(ppHsv.x, swPpHsv.x);
          if (dh > HUE_CUTOFF) continue;

          float hueFalloff = exp(-(dh * dh) * INV_TWO_SIGMA_SQ);
          float ds = abs(ppHsv.y - swPpHsv.y);
          float dv = abs(ppHsv.z - swPpHsv.z);
          float slFalloff = mix(1.0, exp(-(ds * ds) / 0.24 - (dv * dv) / 0.28), 0.50);

          float w = swWeight * hueFalloff * slFalloff;
          accumDelta += u_deltas[i] * w;
          totalWeight += w;
        }

        if (totalWeight > 0.0005) {
          float norm = max(1.0, totalWeight);
          vec3 delta = (accumDelta / norm) * (u_strength * globalMask);

          // delta.x is radians -> fraction of full 360° circle (2*PI)
          float nextH = fract(ppHsv.x + delta.x / (2.0 * PI));
          float satGain = (delta.y >= 0.0) ? (1.0 + 0.50 * delta.y) : (1.0 + delta.y);
          float lumGain = (delta.z >= 0.0) ? (1.0 + 1.10 * delta.z) : (1.0 + 0.75 * delta.z);
          float nextS = clamp(ppHsv.y * satGain, 0.0, 1.0);
          float nextV = max(0.0, ppHsv.z * lumGain);

          outLin = softGamutClamp(proPhotoToSrgbLin(hsvToRgb(vec3(nextH, nextS, nextV))));
        }
      }
    }
  }

  outLin = applyColorGradingLin(outLin);
  outColor = vec4(linearToSrgb(outLin), tex.a);
}
`;

export function hsl01ToSrgb01(h01: number, s: number, l: number): [number, number, number] {
  const safeH = Number.isFinite(h01) ? (((h01 % 1) + 1) % 1) * 6 : 0;
  const sc = Number.isFinite(s) ? Math.max(0, Math.min(1, s)) : 0;
  const lc = Number.isFinite(l) ? Math.max(0, Math.min(1, l)) : 0;
  const c = (1 - Math.abs(2 * lc - 1)) * sc;
  const x = c * (1 - Math.abs((safeH % 2) - 1));
  const m = lc - 0.5 * c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (safeH < 1) {
    r = c;
    g = x;
  } else if (safeH < 2) {
    r = x;
    g = c;
  } else if (safeH < 3) {
    g = c;
    b = x;
  } else if (safeH < 4) {
    g = x;
    b = c;
  } else if (safeH < 5) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  return [
    Math.max(0, Math.min(1, r + m)),
    Math.max(0, Math.min(1, g + m)),
    Math.max(0, Math.min(1, b + m)),
  ];
}

/** Convert sRGB HSL [0..1] to Linear ProPhoto HSV [0..1] matching the GPU shader. */
export function srgbHslToProPhotoHsv(
  h01: number,
  s: number,
  l: number
): [number, number, number] {
  const [sr, sg, sb] = hsl01ToSrgb01(h01, s, l);
  const lr = srgbToLinear(sr);
  const lg = srgbToLinear(sg);
  const lb = srgbToLinear(sb);

  const pr = Math.max(0, 0.529317 * lr + 0.330092 * lg + 0.140588 * lb);
  const pg = Math.max(0, 0.098368 * lr + 0.873465 * lg + 0.028169 * lb);
  const pb = Math.max(0, 0.016879 * lr + 0.117663 * lg + 0.865457 * lb);

  const cMax = Math.max(pr, pg, pb);
  const cMin = Math.min(pr, pg, pb);
  const d = cMax - cMin;
  let h = 0;
  const sat = cMax > 1e-6 ? d / cMax : 0;
  if (d > 1e-6) {
    if (cMax === pr) {
      h = ((((pg - pb) / d) % 6) + 6) % 6;
    } else if (cMax === pg) {
      h = (pb - pr) / d + 2;
    } else {
      h = (pr - pg) / d + 4;
    }
    h /= 6;
  }
  return [h, Math.max(0, Math.min(1, sat)), Math.max(cMax, 0)];
}

/** Compute unit OKLab chromaticity direction (a, b) for a Lightroom hue [0..1]. */
export function lrHueToOklabDir(hue01: number): [number, number] {
  const [sr, sg, sb] = hsl01ToSrgb01(hue01, 1.0, 0.5);
  const lr = srgbToLinear(sr);
  const lg = srgbToLinear(sg);
  const lb = srgbToLinear(sb);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;
  const l_ = Math.cbrt(Math.max(0, l));
  const m_ = Math.cbrt(Math.max(0, m));
  const s_ = Math.cbrt(Math.max(0, s));
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const b = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;
  const c = Math.hypot(a, b);
  return c > 1e-5 ? [a / c, b / c] : [0, 0];
}

export function rgbToHslNormalized(rgb: [number, number, number]): [number, number, number] {
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  const d = max - min;

  if (d < 1e-6) {
    return [0, 0, l];
  }

  const s = d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (max === r) {
    h = ((g - b) / d) % 6;
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  h /= 6;
  if (h < 0) h += 1;

  return [h, s, l];
}

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("Failed to create WebGL2 shader.");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "Unknown shader compile error";
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return shader;
}

export class PreviewRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private posBuffer: WebGLBuffer | null = null;
  private uvBuffer: WebGLBuffer | null = null;
  private texture: WebGLTexture | null = null;
  private hasTexture = false;
  private disposed = false;
  private contextLost = false;

  private uniforms: {
    image: WebGLUniformLocation | null;
    swatchCount: WebGLUniformLocation | null;
    swatchPpHsv: WebGLUniformLocation | null;
    deltas: WebGLUniformLocation | null;
    weights: WebGLUniformLocation | null;
    strength: WebGLUniformLocation | null;
    showOriginal: WebGLUniformLocation | null;
    splitPos: WebGLUniformLocation | null;
    bypassToneGates: WebGLUniformLocation | null;
    broadMixerMode: WebGLUniformLocation | null;
    cgEnabled: WebGLUniformLocation | null;
    cgSats: WebGLUniformLocation | null;
    cgShadowDir: WebGLUniformLocation | null;
    cgMidtoneDir: WebGLUniformLocation | null;
    cgHighlightDir: WebGLUniformLocation | null;
    cgBlendBalance: WebGLUniformLocation | null;
  } | null = null;

  // Reused typed arrays to keep 60fps dragging allocation-free
  private swatchPpHsvBuf = new Float32Array(MAX_SWATCHES * 3);
  private deltasBuf = new Float32Array(MAX_SWATCHES * 3);
  private weightsBuf = new Float32Array(MAX_SWATCHES);

  private lastSource: HTMLImageElement | ImageBitmap | HTMLCanvasElement | null = null;
  private lastParams: PreviewRenderParams | null = null;
  private onContextLostBound: (e: Event) => void;
  private onContextRestoredBound: () => void;

  static isWebGL2Supported(): boolean {
    try {
      const probe = document.createElement("canvas");
      const ctx = probe.getContext("webgl2");
      return ctx !== null;
    } catch {
      return false;
    }
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "default",
    });

    if (!gl) {
      throw new Error("WebGL2 context could not be initialized.");
    }

    this.gl = gl;

    this.onContextLostBound = (event: Event) => {
      event.preventDefault();
      this.contextLost = true;
    };

    this.onContextRestoredBound = () => {
      if (this.disposed) return;
      this.contextLost = false;
      this.initPipeline();
      if (this.lastSource) {
        this.uploadImage(this.lastSource);
      }
      if (this.lastParams) {
        this.render(this.lastParams);
      }
    };

    canvas.addEventListener("webglcontextlost", this.onContextLostBound, false);
    canvas.addEventListener("webglcontextrestored", this.onContextRestoredBound, false);

    this.initPipeline();
  }

  private initPipeline(): void {
    const gl = this.gl;

    const vert = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vert);
      gl.deleteShader(frag);
      throw new Error("Failed to create WebGL2 program.");
    }

    gl.attachShader(program, vert);
    gl.attachShader(program, frag);
    gl.linkProgram(program);

    gl.deleteShader(vert);
    gl.deleteShader(frag);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? "Unknown link error";
      gl.deleteProgram(program);
      throw new Error(`Program link failed: ${log}`);
    }

    this.program = program;
    gl.useProgram(program);

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    this.vao = vao;

    const positions = new Float32Array([
      -1, -1,
       1, -1,
      -1,  1,
       1,  1,
    ]);
    const uvs = new Float32Array([
      0, 0,
      1, 0,
      0, 1,
      1, 1,
    ]);

    const posLoc = gl.getAttribLocation(program, "a_position");
    const uvLoc = gl.getAttribLocation(program, "a_texCoord");

    const posBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    this.posBuffer = posBuffer;

    const uvBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(uvLoc);
    gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 0, 0);
    this.uvBuffer = uvBuffer;

    gl.bindVertexArray(null);

    this.uniforms = {
      image: gl.getUniformLocation(program, "u_image"),
      swatchCount: gl.getUniformLocation(program, "u_swatchCount"),
      swatchPpHsv: gl.getUniformLocation(program, "u_swatchPpHsv[0]"),
      deltas: gl.getUniformLocation(program, "u_deltas[0]"),
      weights: gl.getUniformLocation(program, "u_weights[0]"),
      strength: gl.getUniformLocation(program, "u_strength"),
      showOriginal: gl.getUniformLocation(program, "u_showOriginal"),
      splitPos: gl.getUniformLocation(program, "u_splitPos"),
      bypassToneGates: gl.getUniformLocation(program, "u_bypassToneGates"),
      broadMixerMode: gl.getUniformLocation(program, "u_broadMixerMode"),
      cgEnabled: gl.getUniformLocation(program, "u_cgEnabled"),
      cgSats: gl.getUniformLocation(program, "u_cgSats"),
      cgShadowDir: gl.getUniformLocation(program, "u_cgShadowDir"),
      cgMidtoneDir: gl.getUniformLocation(program, "u_cgMidtoneDir"),
      cgHighlightDir: gl.getUniformLocation(program, "u_cgHighlightDir"),
      cgBlendBalance: gl.getUniformLocation(program, "u_cgBlendBalance"),
    };

    // Upload Color Mixer per-band asymmetric throws once from the shared serializer table
    const mixerThrowsLoc = gl.getUniformLocation(program, "u_mixerThrows[0]");
    const mixerThrowsBuf = new Float32Array(COLOR_MIXER_BANDS.length * 2);
    for (let i = 0; i < COLOR_MIXER_BANDS.length; i++) {
      mixerThrowsBuf[i * 2] = COLOR_MIXER_BANDS[i].negThrowDeg;
      mixerThrowsBuf[i * 2 + 1] = COLOR_MIXER_BANDS[i].posThrowDeg;
    }
    gl.uniform2fv(mixerThrowsLoc, mixerThrowsBuf);

    if (this.texture) {
      gl.deleteTexture(this.texture);
    }
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.texture = texture;
    this.hasTexture = false;
  }

  getMaxTextureSize(): number {
    return Number(this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE)) || 4096;
  }

  uploadImage(source: HTMLImageElement | ImageBitmap | HTMLCanvasElement): void {
    if (this.disposed || this.contextLost || !this.texture) return;
    this.lastSource = source;

    const srcW =
      source instanceof HTMLImageElement
        ? source.naturalWidth || source.width
        : source.width;
    const srcH =
      source instanceof HTMLImageElement
        ? source.naturalHeight || source.height
        : source.height;
    const maxTex = this.getMaxTextureSize();
    let uploadTarget: HTMLImageElement | ImageBitmap | HTMLCanvasElement = source;

    if (srcW > maxTex || srcH > maxTex) {
      const ratio = Math.min(maxTex / srcW, maxTex / srcH);
      const off = document.createElement("canvas");
      off.width = Math.max(1, Math.floor(srcW * ratio));
      off.height = Math.max(1, Math.floor(srcH * ratio));
      const ctx = off.getContext("2d");
      if (ctx) {
        ctx.drawImage(source, 0, 0, off.width, off.height);
        uploadTarget = off;
      }
    }

    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, uploadTarget);
    this.hasTexture = true;
  }

  resize(pixelWidth: number, pixelHeight: number): void {
    if (this.disposed || this.contextLost) return;
    const w = Math.max(1, Math.round(pixelWidth));
    const h = Math.max(1, Math.round(pixelHeight));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  render(params: PreviewRenderParams): void {
    this.lastParams = params;
    if (
      this.disposed ||
      this.contextLost ||
      !this.hasTexture ||
      !this.program ||
      !this.vao ||
      !this.uniforms ||
      !this.texture
    ) {
      return;
    }

    const gl = this.gl;
    const count = Math.min(params.swatches.length, MAX_SWATCHES);
    const isMixerMode = Boolean(params.broadMixerMode && count >= 8);

    this.swatchPpHsvBuf.fill(0);
    this.deltasBuf.fill(0);
    this.weightsBuf.fill(0);

    for (let i = 0; i < count; i++) {
      const sw = params.swatches[i];
      const base = i * 3;
      if (!isMixerMode) {
        const normHue = (((sw.stdHue % 360) + 360) % 360) / 360;
        const [ppH, ppS, ppV] = srgbHslToProPhotoHsv(normHue, sw.sat, sw.lum);
        this.swatchPpHsvBuf[base] = ppH;
        this.swatchPpHsvBuf[base + 1] = ppS;
        this.swatchPpHsvBuf[base + 2] = ppV;
      }

      // In Color Mixer mode (only active with >= 8 swatches, matching the GPU shader),
      // pass normalized slider fraction [-1..1] directly so the shader applies
      // Lightroom's live-calibrated per-band asymmetric throws.
      // In Point Color mode, convert degrees to radians for ProPhoto HSV rotation.
      this.deltasBuf[base] = isMixerMode
        ? Math.max(-1, Math.min(1, sw.deltaHueDeg / 100))
        : (sw.deltaHueDeg * Math.PI) / 180;
      this.deltasBuf[base + 1] = sw.deltaSat;
      this.deltasBuf[base + 2] = sw.deltaLum;

      this.weightsBuf[i] = Math.max(0, Math.min(1, sw.weight));
    }

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);

    gl.uniform1i(this.uniforms.image, 0);
    gl.uniform1i(this.uniforms.swatchCount, count);
    gl.uniform3fv(this.uniforms.swatchPpHsv, this.swatchPpHsvBuf);
    gl.uniform3fv(this.uniforms.deltas, this.deltasBuf);
    gl.uniform1fv(this.uniforms.weights, this.weightsBuf);
    gl.uniform1f(this.uniforms.strength, Math.max(0, Math.min(1, params.strength)));
    gl.uniform1i(this.uniforms.showOriginal, params.showOriginal ? 1 : 0);
    gl.uniform1f(this.uniforms.splitPos, params.splitPos);
    gl.uniform1i(this.uniforms.bypassToneGates, params.bypassToneGates ? 1 : 0);
    gl.uniform1i(this.uniforms.broadMixerMode, isMixerMode ? 1 : 0);

    const cg = params.colorGrading;
    const shSat = cg ? Math.max(0, Math.min(1, (cg.SplitToningShadowSaturation ?? 0) / 100)) : 0;
    const midSat = cg ? Math.max(0, Math.min(1, (cg.ColorGradeMidtoneSat ?? 0) / 100)) : 0;
    const hiSat = cg ? Math.max(0, Math.min(1, (cg.SplitToningHighlightSaturation ?? 0) / 100)) : 0;
    const cgActive = Boolean(cg && (shSat > 0 || midSat > 0 || hiSat > 0));
    gl.uniform1i(this.uniforms.cgEnabled, cgActive ? 1 : 0);
    gl.uniform3f(this.uniforms.cgSats, shSat, midSat, hiSat);

    const shDir =
      cg && shSat > 0.001
        ? lrHueToOklabDir(((((cg.SplitToningShadowHue ?? 0) % 360) + 360) % 360) / 360)
        : ([0, 0] as [number, number]);
    const midDir =
      cg && midSat > 0.001
        ? lrHueToOklabDir(((((cg.ColorGradeMidtoneHue ?? 0) % 360) + 360) % 360) / 360)
        : ([0, 0] as [number, number]);
    const hiDir =
      cg && hiSat > 0.001
        ? lrHueToOklabDir(((((cg.SplitToningHighlightHue ?? 0) % 360) + 360) % 360) / 360)
        : ([0, 0] as [number, number]);
    gl.uniform2f(this.uniforms.cgShadowDir, shDir[0], shDir[1]);
    gl.uniform2f(this.uniforms.cgMidtoneDir, midDir[0], midDir[1]);
    gl.uniform2f(this.uniforms.cgHighlightDir, hiDir[0], hiDir[1]);
    gl.uniform2f(
      this.uniforms.cgBlendBalance,
      cg ? Math.max(0, Math.min(1, (cg.ColorGradeBlending ?? 50) / 100)) : 0.5,
      cg ? Math.max(-1, Math.min(1, (cg.SplitToningBalance ?? 0) / 100)) : 0
    );

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.canvas.removeEventListener("webglcontextlost", this.onContextLostBound, false);
    this.canvas.removeEventListener("webglcontextrestored", this.onContextRestoredBound, false);

    const gl = this.gl;
    if (this.texture) gl.deleteTexture(this.texture);
    if (this.posBuffer) gl.deleteBuffer(this.posBuffer);
    if (this.uvBuffer) gl.deleteBuffer(this.uvBuffer);
    if (this.vao) gl.deleteVertexArray(this.vao);
    if (this.program) gl.deleteProgram(this.program);

    this.texture = null;
    this.posBuffer = null;
    this.uvBuffer = null;
    this.vao = null;
    this.program = null;
    this.uniforms = null;
    this.lastSource = null;
    this.lastParams = null;
  }
}
