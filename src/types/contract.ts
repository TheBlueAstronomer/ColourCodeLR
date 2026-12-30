export type HarmonyType =
  | "monochromatic"
  | "complementary"
  | "split_complementary"
  | "analogous"
  | "triadic"
  | "square";

export type PlannerMode = "harmony" | "reference";
export type WheelMode = "ryb" | "rgb";
export type BackdropTone = "dark" | "mid" | "light";

export type ApplyMode = "append" | "replace";
export type ApplyTarget = "point_color" | "color_mixer";

export type ColorMixerBand =
  | "Red"
  | "Orange"
  | "Yellow"
  | "Green"
  | "Aqua"
  | "Blue"
  | "Purple"
  | "Magenta";

export type ColorMixerKey =
  | `HueAdjustment${ColorMixerBand}`
  | `SaturationAdjustment${ColorMixerBand}`
  | `LuminanceAdjustment${ColorMixerBand}`;

export type ColorMixerSettings = Partial<Record<ColorMixerKey, number>>;

export type ColorGradingKey =
  | "SplitToningShadowHue"
  | "SplitToningShadowSaturation"
  | "SplitToningHighlightHue"
  | "SplitToningHighlightSaturation"
  | "ColorGradeMidtoneHue"
  | "ColorGradeMidtoneSat"
  | "ColorGradeBlending"
  | "SplitToningBalance";

export type ColorGradingSettings = Partial<Record<ColorGradingKey, number>>;

export interface SplitToneZoneSpec {
  hue: number; // 0..359 degrees
  sat: number; // 0..100 Lightroom saturation
}

export interface ExtractedSplitTone {
  shadow: SplitToneZoneSpec;
  midtone: SplitToneZoneSpec;
  highlight: SplitToneZoneSpec;
  blending: number; // 0..100
  balance: number;  // -100..+100
}

export interface ExistingGradeAppliedMeta {
  harmony?: HarmonyType;
  applyTarget?: ApplyTarget;
  strength?: number;
  hasColorGrading?: boolean;
  timestamp?: number;
}

export interface ExistingGradeState {
  hasExistingMixer: boolean;
  mixerCount: number;
  hasExistingPointColors: boolean;
  pointColorCount: number;
  hasExistingColorGrading: boolean;
  openedFromCleanBase?: boolean;
  lastApplied?: ExistingGradeAppliedMeta | null;
}

export interface SessionArgs {
  mode: "lightroom" | "batch" | "standalone";
  inputPath: string | null;
  outputPath: string | null;
  batchManifestPath?: string | null;
  existingStatePath?: string | null;
}

export interface BatchManifestItem {
  id: string;
  label: string;
  path: string;
}

export interface BatchManifest {
  version: 1;
  items: BatchManifestItem[];
}

export interface ExtractedSwatch {
  id: string;
  rgb: [number, number, number];       // 0-255 sRGB
  oklab: [number, number, number];     // L (0-1), a, b
  oklch: [number, number, number];     // L, C, h (0-360)
  stdHue: number;                      // 0-360 HSL hue
  rybHue: number;                      // 0-360 RYB hue
  areaFraction: number;                // 0-1 share of chromatic pixels
  weight: number;                      // normalized area * chroma
  isSkinTone: boolean;
  skinToneOverride?: "auto" | "skin" | "not_skin";
  pinned: boolean;
  muted: boolean;
  isCustom?: boolean;
  isEdited?: boolean;
  samplePos?: [number, number];        // normalized 0..1 [x, y] when picked from photo
  label?: string;
  isNeutralTint?: boolean;
}

export interface ToneSample {
  id: "shadow" | "midtone" | "highlight";
  label: string;
  rgb: [number, number, number];
  oklch: [number, number, number];
  stdHue: number;
  rybHue: number;
  hueName: string;
  castDetail: string;
  isNeutral: boolean;
  pixelCount: number;
}

export interface MissingAnchor {
  anchorIndex: number;
  anchorRybHue: number;
  anchorStdHue: number;
  hueName: string;
}

export interface HueCollision {
  swatchId: string;
  collidesWithId: string;
  distanceDeg: number;
  isSkinRisk: boolean;
}

export interface HarmonySolveOptions {
  wheelMode?: WheelMode;
  rotationOverrideDeg?: number | null;
  swatchAnchorOverrides?: Record<string, number>;
}

export interface RecipeStep {
  id: string;
  title: string;
  tool:
    | "Color Mixer"
    | "Point Color"
    | "Mask + Point Color"
    | "Color Grading"
    | "RGB Curves";
  detail: string;
  swatchId?: string;
}

export interface ColorGradingSuggestion {
  shadowHue: number;
  shadowSat: number;
  highlightHue: number;
  highlightSat: number;
  note: string;
}

export interface SwatchShift {
  swatchId: string;
  targetRybHue: number;
  targetStdHue: number;
  deltaHueDeg: number;                 // signed, after guardrails (before strength)
  deltaSat: number;                    // optional, default 0 in MVP
  deltaLum: number;                    // optional, default 0 in MVP
  targetAnchorIndex?: number;
}

export interface HarmonySuggestion {
  type: HarmonyType;
  baseRotationRyb: number;             // 0-359
  anchorRybHues: number[];
  score: number;                       // lower = smaller total shift
  shifts: SwatchShift[];
  matchPct?: number;
  anchorStdHues?: number[];
  missingAnchors?: MissingAnchor[];
}

export interface PointColorRange {
  LowerNone: number;
  LowerFull: number;
  UpperFull: number;
  UpperNone: number;
}

/**
 * Native Lightroom Classic 13+ Lua SDK `PointColors[i]` table structure,
 * live-verified against Lightroom Classic on `DSC_0011.NEF`.
 */
export interface PointColorTable {
  SrcHue: number;       // 0..1 (stdHue / 360)
  SrcSat: number;       // 0..1
  SrcLum: number;       // 0..1
  HueShift: number;     // -1..1 (UI slider -100..+100 ÷ 100)
  SatScale: number;     // -1..1 (UI slider -100..+100 ÷ 100)
  LumScale: number;     // -1..1 (UI slider -100..+100 ÷ 100)
  RangeAmount: number;  // 0..1 (default 0.50 = UI slider 50)
  HueRange: PointColorRange;
  SatRange: PointColorRange;
  LumRange: PointColorRange;
}

export interface SwatchAdjustment {
  deltaSat: number;     // -1..1
  deltaLum: number;     // -1..1
}

export interface LrMergePair {
  swatchId: string;
  mergedIntoId: string;
  distanceH: number;
  distanceS: number;
  distanceL: number;
}

export interface BleedRiskPair {
  swatchAId: string;
  swatchBId: string;
  distanceDeg: number;
  deltaADeg: number;
  deltaBDeg: number;
  diffDeg: number;
}

export interface ZoneTintGap {
  zone: "shadow" | "midtone" | "highlight";
  label: string;
  sourceSample: ToneSample | null;
  referenceSample: ToneSample | null;
  deltaHueDeg: number | null;
  directionNote: string;
  hasGap: boolean;
}

export interface MissingRefHue {
  index: number;
  rybHue: number;
  stdHue: number;
  hueName: string;
  hex: string;
}

export interface ReferenceProfile {
  label: string;
  swatches: ExtractedSwatch[];
  toneSamples: ToneSample[];
  splitTone?: ExtractedSplitTone;
}

export interface ReferenceMatchResult {
  shifts: SwatchShift[];
  anchorRybHues: number[];
  anchorStdHues: number[];
  targetHexBySwatchId: Record<string, string>;
  zoneTintGaps: ZoneTintGap[];
  missingRefHues: MissingRefHue[];
  matchPct: number;
}

export interface SavedLook {
  id: string;
  name: string;
  createdAt: number;
  mode: PlannerMode;
  wheelMode: WheelMode;
  harmonyType: HarmonyType;
  rotationOverrideDeg: number | null;
  strength: number;
  skinToneProtection: boolean;
  lockedAnchorsRyb?: number[];
  lockedAnchorsStd?: number[];
  toneTargets?: ToneSample[];
  referenceLabel?: string;
}

export interface LockedPalette {
  name: string;
  wheelMode: WheelMode;
  anchorRybHues: number[];
  anchorStdHues: number[];
  toneSamples: ToneSample[];
  heroSkinSwatch: ExtractedSwatch | null;
  sourceMode: PlannerMode;
  harmonyType?: HarmonyType;
}

export interface SkinDriftInfo {
  deltaHueDeg: number;
  deltaSatPct: number;
  deltaLumPct: number;
  summary: string;
  isDrifting: boolean;
}

export interface SeriesFrame {
  id: string;
  label: string;
  thumbUrl: string;
  swatches: ExtractedSwatch[];
  toneSamples: ToneSample[];
  tooLittleColor: boolean;
  isHero: boolean;
  matchPct: number;
  shifts: SwatchShift[];
  skinDrift: SkinDriftInfo | null;
  zoneTintGaps: ZoneTintGap[];
  isOutlier: boolean;
  includedForApply: boolean;
  filePath?: string;
}

export interface BatchOutputEntry {
  id: string;
  applied: boolean;
  pointColorTables: PointColorTable[];
  pointColors: string[];
  colorMixer?: ColorMixerSettings;
  colorGrading?: ColorGradingSettings;
  matchPct: number;
}

export interface BatchOutputPayload {
  version: 1;
  applied: boolean;
  applyMode: ApplyMode;
  applyTarget?: ApplyTarget;
  strength: number;
  items: BatchOutputEntry[];
}

export interface BridgeOutputPayload {
  version: 1;
  applied: boolean;
  applyMode: ApplyMode;
  applyTarget?: ApplyTarget;
  harmony: HarmonyType;
  strength: number;                    // 0-1
  pointColors: string[];               // XMP 19-value CSV strings (for .xmp export)
  pointColorTables?: PointColorTable[]; // Native LrC Lua SDK table entries
  colorMixer?: ColorMixerSettings;      // Optional LrC Color Mixer HSL adjustments (-100..+100)
  colorGrading?: ColorGradingSettings;  // Optional LrC Color Grading 3-way split-tone settings
}

export interface ExtractionConfig {
  k: number;                           // 3-6, default 5
  minChroma: number;                   // default 0.03
  minLightness: number;                // default 0.12
  maxLightness: number;                // default 0.94
  chromaWeightAlpha: number;           // default 1.0
  seed: number;                        // deterministic K-means++ seed
}

export interface GuardrailConfig {
  skinToneProtection: boolean;         // default true
  maxSkinHueShiftDeg: number;          // default 1.5
  maxHueShiftDeg: number;              // default 25
  strength: number;                    // 0-1, default 0.75
}

export interface ExtractionResult {
  swatches: ExtractedSwatch[];
  chromaticPixelRatio: number;         // 0-1 share of pixels passing filter
  tooLittleColor: boolean;             // true when chromaticPixelRatio < 0.01
  durationMs: number;
  harmonies: HarmonySuggestion[];
  toneSamples?: ToneSample[];
}

export type EngineWorkerRequest =
  | {
      type: "analyze";
      requestId: number;
      rgba: Uint8ClampedArray;
      width: number;
      height: number;
      config?: Partial<ExtractionConfig>;
      guardrails?: Partial<GuardrailConfig>;
    }
  | {
      type: "resolve";
      requestId: number;
      swatches: ExtractedSwatch[];
      guardrails?: Partial<GuardrailConfig>;
      options?: HarmonySolveOptions;
    };

export type EngineWorkerResponse =
  | {
      type: "analyze_result";
      requestId: number;
      result: ExtractionResult;
    }
  | {
      type: "resolve_result";
      requestId: number;
      harmonies: HarmonySuggestion[];
      durationMs: number;
    }
  | {
      type: "error";
      requestId: number;
      message: string;
    };

export const HARMONY_LABELS: Record<HarmonyType, string> = {
  monochromatic: "Monochromatic",
  complementary: "Complementary",
  split_complementary: "Split Comp.",
  analogous: "Analogous",
  triadic: "Triadic",
  square: "Square",
};

export const HARMONY_TEMPLATES: Record<HarmonyType, number[]> = {
  monochromatic: [0],
  complementary: [0, 180],
  split_complementary: [0, 150, 210],
  analogous: [0, 30, 330],
  triadic: [0, 120, 240],
  square: [0, 90, 180, 270],
};

export const HARMONY_MOODS: Record<HarmonyType, string> = {
  monochromatic: "Quiet & atmospheric",
  analogous: "Close hues, smooth blend",
  complementary: "Strong warm-cool contrast",
  split_complementary: "Balanced contrast and depth",
  triadic: "Even 3-hue balance",
  square: "Balanced; keeps 4 hues",
};

export const DEFAULT_EXTRACTION_CONFIG: ExtractionConfig = {
  k: 5,
  minChroma: 0.03,
  minLightness: 0.12,
  maxLightness: 0.94,
  chromaWeightAlpha: 1.0,
  seed: 0x434f4c52, // "COLR"
};

export const DEFAULT_GUARDRAIL_CONFIG: GuardrailConfig = {
  skinToneProtection: true,
  maxSkinHueShiftDeg: 1.5,
  maxHueShiftDeg: 25,
  strength: 1.0,
};
