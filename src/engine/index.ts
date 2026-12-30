export {
  type RgbTuple,
  type OklabTuple,
  type OklchTuple,
  type HslTuple,
  normalizeHue,
  shortestAngularDelta,
  srgbToLinear,
  linearToSrgb,
  rgbToOklab,
  oklabToRgb,
  oklabToOklch,
  oklchToOklab,
  rgbToOklch,
  oklchToRgb,
  rgbToHsl,
  hslToRgb,
  rgbToHex,
  getHueName,
  describeHueDetail,
  isSkinToneCandidate,
  resolveIsSkinTone,
  type VectorscopeSkinResult,
  detectSkinViaVectorscope,
} from "./colorSpace";

export { toRybHue, fromRybHue, rybHueToHex } from "./rybWheel";

export {
  type DownsampledImage,
  type SwatchExtractionOutput,
  createMulberry32,
  downsampleRgba,
  extractSwatches,
} from "./extractor";

export {
  SKIN_SHIELD_RADIUS_DEG,
  SKIN_MASK_ADVICE_DEG,
  applyGuardrailsToShift,
  applySkinShield,
  computeSkinShieldRanges,
  scaleShiftByStrength,
} from "./guardrails";

export {
  resolveHarmonies,
  classifyHarmonyEffort,
  detectHueCollisions,
  detectBleedRiskPairs,
  detectLrMergeClusters,
  buildLightroomRecipe,
  buildReferenceRecipe,
  suggestColorGrading,
} from "./harmonies";

export {
  extractReferenceProfile,
  computeZoneTintGaps,
  matchSwatchesToReference,
} from "./referenceMatch";

export {
  STORAGE_KEY,
  type CreateSavedLookInput,
  loadSavedLooks,
  saveSavedLooks,
  validateSavedLook,
  exportLookJson,
  parseLookJson,
  createSavedLookFromState,
  matchSwatchesToAnchors,
} from "./savedLooks";

export {
  OUTLIER_MATCH_THRESHOLD,
  SKIN_DRIFT_HUE_DEG,
  type BuildPaletteFromHeroOptions,
  type SeriesFrameBase,
  buildPaletteFromHero,
  detectSkinDrift,
  scoreFrameAgainstPalette,
} from "./seriesCohesion";

export type {
  ApplyTarget,
  ColorMixerBand,
  ColorMixerKey,
  ColorMixerSettings,
  PlannerMode,
  WheelMode,
  BackdropTone,
  BatchManifestItem,
  BatchManifest,
  BatchOutputEntry,
  BatchOutputPayload,
  ToneSample,
  MissingAnchor,
  MissingRefHue,
  HueCollision,
  BleedRiskPair,
  ZoneTintGap,
  HarmonySolveOptions,
  RecipeStep,
  ColorGradingSuggestion,
  SwatchAdjustment,
  LrMergePair,
  ReferenceProfile,
  ReferenceMatchResult,
  SavedLook,
  LockedPalette,
  SkinDriftInfo,
  SeriesFrame,
} from "../types/contract";

export {
  type PointColorHueUnit,
  type PointColorSpecConfig,
  POINT_COLOR_SPEC,
  DEFAULT_POINT_COLOR_SPEC,
  serializeSwatchToPointColor,
  serializeShiftsToPointColors,
  serializeHarmonyToPointColors,
  serializeSwatchToPointColorTable,
  serializeShiftsToPointColorTables,
  serializeHarmonyToPointColorTables,
  buildBridgePayload,
  buildBatchOutputPayload,
} from "./pointColorSerializer";

export { generateXmpPreset } from "./xmpExporter";

export {
  type ColorMixerBandDef,
  type HueScaleCalibration,
  type ColorMixerBuildResult,
  COLOR_MIXER_BANDS,
  DEFAULT_HUE_SCALE_CALIBRATION,
  CALIBRATION_STORAGE_KEY,
  loadHueScaleCalibration,
  saveHueScaleCalibration,
  findNearestMixerBand,
  buildColorMixerSettings,
  getApplyTargetLabel,
} from "./colorMixerSerializer";
