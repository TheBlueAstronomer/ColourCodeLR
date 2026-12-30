import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderOpen, Images } from "lucide-react";
import {
  DEFAULT_EXTRACTION_CONFIG,
  DEFAULT_GUARDRAIL_CONFIG,
  type ApplyMode,
  type ApplyTarget,
  type BackdropTone,
  type BridgeOutputPayload,
  type ExtractedSwatch,
  type HarmonySolveOptions,
  type HarmonySuggestion,
  type HarmonyType,
  type LockedPalette,
  type PlannerMode,
  type ReferenceMatchResult,
  type ReferenceProfile,
  type SavedLook,
  type SeriesFrame,
  type SwatchAdjustment,
  type WheelMode,
} from "./types/contract";
import {
  POINT_COLOR_SPEC,
  buildBatchOutputPayload,
  buildBridgePayload,
  serializeShiftsToPointColors,
  serializeShiftsToPointColorTables,
} from "./engine/pointColorSerializer";
import {
  COLOR_MIXER_BANDS,
  buildColorMixerSettings,
  loadHueScaleCalibration,
  saveHueScaleCalibration,
  type HueScaleCalibration,
} from "./engine/colorMixerSerializer";
import {
  buildHarmonyColorGrading,
  buildReferenceColorGrading,
  formatColorGradingSummary,
  hasActiveColorGrading,
  loadAutoColorGrading,
  saveAutoColorGrading,
} from "./engine/colorGradingAuto";
import { generateXmpPreset } from "./engine/xmpExporter";
import {
  buildLightroomRecipe,
  buildReferenceRecipe,
  detectBleedRiskPairs,
  detectHueCollisions,
  detectLrMergeClusters,
  resolveHarmonies,
} from "./engine/harmonies";
import {
  computeZoneTintGaps,
  extractReferenceProfile,
  matchSwatchesToReference,
} from "./engine/referenceMatch";
import {
  detectSkinViaVectorscope,
  isSkinToneCandidate,
  resolveIsSkinTone,
  rgbToHsl,
  rgbToOklab,
  rgbToOklch,
} from "./engine/colorSpace";
import {
  computeSkinShieldRanges,
  loadMaxHueShiftDeg,
  saveMaxHueShiftDeg,
} from "./engine/guardrails";
import { extractSwatches } from "./engine/extractor";
import { fromRybHue, toRybHue } from "./engine/rybWheel";
import {
  createSavedLookFromState,
  exportLookJson,
  loadSavedLooks,
  matchSwatchesToAnchors,
  parseLookJson,
  saveSavedLooks,
  validateSavedLook,
} from "./engine/savedLooks";
import {
  buildPaletteFromHero,
  scoreFrameAgainstPalette,
  type SeriesFrameBase,
} from "./engine/seriesCohesion";
import {
  rgbToHslNormalized,
  type PreviewSwatchUniform,
} from "./renderer/previewShader";
import {
  extractImageDataForAnalysis,
  useEngineWorker,
  type ImageBufferData,
} from "./hooks/useEngineWorker";
import { useTauriSession } from "./hooks/useTauriSession";
import {
  createSampleSceneCanvas,
  PreviewCanvas,
} from "./components/PreviewCanvas";
import { ColorWheel } from "./components/ColorWheel";
import { SwatchList } from "./components/SwatchList";
import { HarmonyPicker } from "./components/HarmonyPicker";
import { ActionBar } from "./components/ActionBar";
import { ReferenceMatchCard } from "./components/ReferenceMatchCard";
import { LooksPopover } from "./components/LooksPopover";
import { SeriesStrip } from "./components/SeriesStrip";

function extractBaseFilename(pathOrUrl: string | null): string | null {
  if (!pathOrUrl) return null;
  const cleaned = pathOrUrl.split(/[\\/]/).pop() ?? "";
  return cleaned || null;
}

const MAX_TOTAL_SWATCHES = 12;

function normalizeSwatchWeights(list: ExtractedSwatch[]): ExtractedSwatch[] {
  const totalRaw = list.reduce(
    (sum, s) => sum + Math.max(0.01, s.areaFraction * s.oklch[1]),
    0
  );
  if (totalRaw <= 0) return list;
  return list.map((s) => ({
    ...s,
    weight: Math.max(0.01, s.areaFraction * s.oklch[1]) / totalRaw,
  }));
}

function filterRecordByKeys<T>(
  record: Record<string, T>,
  allowedKeys: Set<string>
): Record<string, T> {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (allowedKeys.has(key)) {
      next[key] = value;
    } else {
      changed = true;
    }
  }
  return changed ? next : record;
}

function isDefaultAdjustment(adj: SwatchAdjustment): boolean {
  return Math.abs(adj.deltaSat) < 1e-6 && Math.abs(adj.deltaLum) < 1e-6;
}

function isNeutralTintColor(oklch: [number, number, number]): boolean {
  return oklch[1] < 0.04 || oklch[0] < 0.14 || oklch[0] > 0.9;
}

function createCustomSwatch(
  rgb: [number, number, number],
  samplePos?: [number, number]
): ExtractedSwatch {
  const oklab = rgbToOklab(rgb[0], rgb[1], rgb[2]);
  const oklch = rgbToOklch(rgb[0], rgb[1], rgb[2]);
  const [stdHue] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const rybHue = toRybHue(stdHue);
  return {
    id: `custom-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    rgb,
    oklab,
    oklch,
    stdHue,
    rybHue,
    areaFraction: 0.14,
    weight: 0.14,
    isSkinTone: isSkinToneCandidate(stdHue, oklch, rgb),
    skinToneOverride: "auto",
    isNeutralTint: isNeutralTintColor(oklch),
    pinned: false,
    muted: false,
    isCustom: true,
    samplePos,
  };
}

function loadImageElement(
  src: string,
  crossOrigin?: string
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Cannot load photo."));
    img.src = src;
  });
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function triggerBlobDownload(blob: Blob, filename: string, revokeDelayMs = 0) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (revokeDelayMs > 0) {
    window.setTimeout(() => URL.revokeObjectURL(url), revokeDelayMs);
  } else {
    URL.revokeObjectURL(url);
  }
}

function sanitizeDownloadName(raw: string, fallback = "ColorCode"): string {
  return raw.replace(/[^a-z0-9\-_ ]+/gi, "").trim() || fallback;
}

function hasLookAnchors(look: SavedLook | null): boolean {
  if (!look) return false;
  return (
    (look.lockedAnchorsRyb?.length ?? 0) > 0 ||
    (look.lockedAnchorsStd?.length ?? 0) > 0
  );
}

export default function App() {
  const {
    session,
    isReady: isSessionReady,
    inputImageUrl,
    batchItems,
    batchAssetUrls,
    existingState,
    sessionError,
    finishSession,
    cancelSession,
  } = useTauriSession();

  const {
    analyze,
    resolve,
    isAnalyzing,
    showLabourLabel,
    error: workerError,
    lastResult,
    lastHarmonies,
    toneSamples,
    durationMs,
  } = useEngineWorker();

  const isBridgeMode =
    session.mode === "lightroom" || session.mode === "batch";

  // Loaded image state
  const [standaloneUrl, setStandaloneUrl] = useState<string | null>(null);
  const [imageLabel, setImageLabel] = useState<string | null>(null);
  const [imageElement, setImageElement] = useState<
    HTMLImageElement | HTMLCanvasElement | null
  >(null);
  const [imageLoadError, setImageLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const imageBufferRef = useRef<ImageBufferData | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const standaloneFileInputRef = useRef<HTMLInputElement | null>(null);
  const batchFileInputRef = useRef<HTMLInputElement | null>(null);

  // Core control state
  const [plannerMode, setPlannerMode] = useState<PlannerMode>("harmony");
  const [swatchCountK, setSwatchCountK] = useState<number>(
    DEFAULT_EXTRACTION_CONFIG.k
  );
  const [swatches, setSwatches] = useState<ExtractedSwatch[]>([]);
  const [selectedHarmonyType, setSelectedHarmonyType] =
    useState<HarmonyType>("complementary");
  const [strength, setStrength] = useState<number>(
    DEFAULT_GUARDRAIL_CONFIG.strength
  );
  const [skinToneProtection, setSkinToneProtection] = useState<boolean>(false);
  const [skinAutoHint, setSkinAutoHint] = useState<string | null>(null);
  const [autoColorGrading, setAutoColorGrading] = useState<boolean>(() =>
    loadAutoColorGrading()
  );
  const [maxHueShiftDeg, setMaxHueShiftDeg] = useState<number>(() =>
    loadMaxHueShiftDeg()
  );
  const [applyMode, setApplyMode] = useState<ApplyMode>("append");
  const [applyTarget, setApplyTarget] = useState<ApplyTarget>("color_mixer");
  const [hueCalibration, setHueCalibration] = useState<HueScaleCalibration>(() =>
    loadHueScaleCalibration()
  );
  const [focusedSwatchId, setFocusedSwatchId] = useState<string | null>(null);
  const [isPeekingOriginal, setIsPeekingOriginal] = useState(false);
  const [isPeekingReference, setIsPeekingReference] = useState(false);
  const [isDraggingStrength, setIsDraggingStrength] = useState(false);
  const [isPickingColor, setIsPickingColor] = useState(false);
  const [pickingTargetId, setPickingTargetId] = useState<string | null>(null);
  const [swatchesModified, setSwatchesModified] = useState(false);
  const [wheelMode, setWheelMode] = useState<WheelMode>("ryb");
  const [pureHue, setPureHue] = useState(false);
  const [showToneTints, setShowToneTints] = useState(false);
  const [backdropTone, setBackdropTone] = useState<BackdropTone>("dark");
  const [bypassToneGates, setBypassToneGates] = useState(false);
  const [rotationOverrideDeg, setRotationOverrideDeg] = useState<number | null>(
    null
  );
  const [anchorOverrides, setAnchorOverrides] = useState<
    Record<string, number>
  >({});
  const [swatchAdjustments, setSwatchAdjustments] = useState<
    Record<string, SwatchAdjustment>
  >({});

  // Reference image state
  const [referenceProfile, setReferenceProfile] =
    useState<ReferenceProfile | null>(null);
  const [referenceThumbUrl, setReferenceThumbUrl] = useState<string | null>(
    null
  );
  const [matchReferenceActive, setMatchReferenceActive] = useState(false);

  // Saved Looks state
  const [savedLooks, setSavedLooks] = useState<SavedLook[]>(() =>
    loadSavedLooks()
  );
  const [activeLookId, setActiveLookId] = useState<string | null>(null);
  const [lookError, setLookError] = useState<string | null>(null);

  // Series / Batch state
  const [seriesBaseFrames, setSeriesBaseFrames] = useState<SeriesFrameBase[]>(
    []
  );
  const [activeFrameId, setActiveFrameId] = useState<string | null>(null);
  const [seriesFilter, setSeriesFilter] = useState<"all" | "outliers">("all");
  const [lockedHeroPalette, setLockedHeroPalette] =
    useState<LockedPalette | null>(null);
  const [isLoadingBatch, setIsLoadingBatch] = useState(false);
  const [isExportingSeries, setIsExportingSeries] = useState(false);

  const customSwatchesRef = useRef<ExtractedSwatch[]>([]);
  const referenceObjectUrlRef = useRef<string | null>(null);
  const seriesObjectUrlsRef = useRef<Set<string>>(new Set());
  const seriesBuffersRef = useRef<Map<string, ImageBufferData>>(new Map());
  const seriesBaseFramesRef = useRef<SeriesFrameBase[]>(seriesBaseFrames);
  const modifiedFrameIdsRef = useRef<Set<string>>(new Set());
  const activeFrameIdRef = useRef<string | null>(activeFrameId);
  const frameLoadSeqRef = useRef(0);
  const swatchesRef = useRef<ExtractedSwatch[]>(swatches);
  const anchorOverridesRef = useRef<Record<string, number>>(anchorOverrides);
  const pendingAutoSelectAfterResolveRef = useRef(false);
  const skipHarmonyRef = useRef<typeof lastHarmonies>(null);
  const skipNextLastResultRef = useRef(false);

  swatchesRef.current = swatches;
  anchorOverridesRef.current = anchorOverrides;
  seriesBaseFramesRef.current = seriesBaseFrames;
  activeFrameIdRef.current = activeFrameId;

  // Persist saved looks safely
  useEffect(() => {
    saveSavedLooks(savedLooks);
  }, [savedLooks]);

  useEffect(() => {
    saveMaxHueShiftDeg(maxHueShiftDeg);
  }, [maxHueShiftDeg]);

  useEffect(() => {
    saveAutoColorGrading(autoColorGrading);
  }, [autoColorGrading]);

  const resolveWithOptions = useCallback(
    (
      nextSwatches: ExtractedSwatch[],
      nextGuardrails?: {
        skinToneProtection?: boolean;
        strength?: number;
        maxHueShiftDeg?: number;
      },
      nextOptions?: Partial<HarmonySolveOptions>
    ) => {
      const guardrails = {
        skinToneProtection:
          nextGuardrails?.skinToneProtection ?? skinToneProtection,
        strength: nextGuardrails?.strength ?? strength,
        maxHueShiftDeg: nextGuardrails?.maxHueShiftDeg ?? maxHueShiftDeg,
      };
      const options: HarmonySolveOptions = {
        wheelMode: nextOptions?.wheelMode ?? wheelMode,
        rotationOverrideDeg:
          nextOptions && "rotationOverrideDeg" in nextOptions
            ? nextOptions.rotationOverrideDeg
            : rotationOverrideDeg,
        swatchAnchorOverrides:
          nextOptions && "swatchAnchorOverrides" in nextOptions
            ? nextOptions.swatchAnchorOverrides
            : anchorOverridesRef.current,
      };
      resolve(nextSwatches, guardrails, options);
    },
    [
      resolve,
      skinToneProtection,
      strength,
      maxHueShiftDeg,
      wheelMode,
      rotationOverrideDeg,
    ]
  );

  const detectAndApplySkinDefault = useCallback(
    (buffer: ImageBufferData): boolean => {
      const res = detectSkinViaVectorscope(
        buffer.rgba,
        buffer.width,
        buffer.height
      );
      setSkinToneProtection(res.detected);
      setSkinAutoHint(
        res.detected
          ? `Auto-enabled: ${res.coveragePct}% on vectorscope skin line`
          : "Auto-disabled: no skin detected on vectorscope skin line"
      );
      return res.detected;
    },
    []
  );

  const activeImageSrc =
    session.mode === "lightroom" ? inputImageUrl : standaloneUrl;

  const displayFilename =
    imageLabel ??
    (session.mode === "lightroom"
      ? extractBaseFilename(session.inputPath)
      : null);

  const clearSeriesResources = useCallback(() => {
    for (const url of seriesObjectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    seriesObjectUrlsRef.current.clear();
    seriesBuffersRef.current.clear();
    modifiedFrameIdsRef.current.clear();
    seriesBaseFramesRef.current = [];
    activeFrameIdRef.current = null;
    setSeriesBaseFrames([]);
    setActiveFrameId(null);
    setLockedHeroPalette(null);
    setSeriesFilter("all");
  }, []);

  const syncActiveFrameEdits = useCallback(
    (nextSwatches: ExtractedSwatch[], forceTooLittleColor?: boolean) => {
      const fid = activeFrameIdRef.current;
      if (!fid) return;
      const currentFrames = seriesBaseFramesRef.current;
      if (!currentFrames.some((f) => f.id === fid)) return;

      if (forceTooLittleColor === undefined) {
        modifiedFrameIdsRef.current.add(fid);
      }
      const hasCustom = nextSwatches.some((s) => s.isCustom);
      const updatedBase = currentFrames.map((f) =>
        f.id === fid
          ? {
              ...f,
              swatches: nextSwatches,
              tooLittleColor:
                forceTooLittleColor !== undefined
                  ? forceTooLittleColor
                  : hasCustom
                    ? false
                    : f.tooLittleColor,
            }
          : f
      );
      seriesBaseFramesRef.current = updatedBase;
      setSeriesBaseFrames(updatedBase);
    },
    []
  );

  // Sync extracted swatches when worker returns a fresh analysis, preserving custom swatches
  useEffect(() => {
    if (!lastResult) return;
    if (skipNextLastResultRef.current) {
      skipNextLastResultRef.current = false;
      return;
    }
    const customs = customSwatchesRef.current;
    const customIds = new Set(customs.map((s) => s.id));
    const filteredOverrides = filterRecordByKeys(
      anchorOverridesRef.current,
      customIds
    );
    anchorOverridesRef.current = filteredOverrides;
    setAnchorOverrides(filteredOverrides);
    setSwatchAdjustments((prev) => filterRecordByKeys(prev, customIds));
    setRotationOverrideDeg(null);

    const merged = normalizeSwatchWeights(
      [...lastResult.swatches, ...customs].slice(0, MAX_TOTAL_SWATCHES)
    );
    swatchesRef.current = merged;
    setSwatches(merged);
    setFocusedSwatchId(null);
    setSwatchesModified(customs.length > 0);
    if (customs.length > 0) {
      pendingAutoSelectAfterResolveRef.current = false;
      skipHarmonyRef.current = null;
      resolveWithOptions(merged, undefined, {
        wheelMode,
        rotationOverrideDeg: null,
        swatchAnchorOverrides: filteredOverrides,
      });
    } else if (lastResult.harmonies.length > 0) {
      if (wheelMode !== "ryb") {
        skipHarmonyRef.current = lastResult.harmonies;
        pendingAutoSelectAfterResolveRef.current = true;
        resolveWithOptions(merged, undefined, {
          wheelMode,
          rotationOverrideDeg: null,
          swatchAnchorOverrides: {},
        });
      } else {
        pendingAutoSelectAfterResolveRef.current = false;
        skipHarmonyRef.current = null;
        setSelectedHarmonyType(lastResult.harmonies[0].type);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastResult]);

  // Apply deferred #1 harmony selection once an RGB resolve_result arrives
  useEffect(() => {
    if (
      !pendingAutoSelectAfterResolveRef.current ||
      !lastHarmonies ||
      lastHarmonies === skipHarmonyRef.current ||
      lastHarmonies.length === 0
    ) {
      return;
    }
    pendingAutoSelectAfterResolveRef.current = false;
    skipHarmonyRef.current = null;
    setSelectedHarmonyType(lastHarmonies[0].type);
  }, [lastHarmonies]);

  // Revoke any standalone / series / reference object URLs on unmount
  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
      }
      if (referenceObjectUrlRef.current) {
        URL.revokeObjectURL(referenceObjectUrlRef.current);
      }
      for (const url of seriesObjectUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      seriesObjectUrlsRef.current.clear();
    };
  }, []);

  // Load & analyze image when `inputImageUrl` arrives in Lightroom single-photo mode
  useEffect(() => {
    if (!isSessionReady || session.mode !== "lightroom" || !inputImageUrl) {
      return;
    }

    let cancelled = false;
    setImageLoadError(null);
    setImageLabel(extractBaseFilename(session.inputPath));
    setRotationOverrideDeg(null);
    anchorOverridesRef.current = {};
    setAnchorOverrides({});
    setSwatchAdjustments({});
    setSwatchesModified(false);
    customSwatchesRef.current = [];
    skipNextLastResultRef.current = false;

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      try {
        const buffer = extractImageDataForAnalysis(img, 256);
        imageBufferRef.current = buffer;
        setImageElement(img);
        const detectedSkin = detectAndApplySkinDefault(buffer);
        analyze(
          buffer,
          { k: swatchCountK },
          { skinToneProtection: detectedSkin, strength, maxHueShiftDeg }
        );
      } catch (err) {
        setImageLoadError(
          err instanceof Error ? err.message : "Cannot read photo pixels."
        );
      }
    };
    img.onerror = () => {
      if (cancelled) return;
      setImageLoadError(
        "Cannot read the preview photo from Lightroom."
      );
    };
    img.src = inputImageUrl;

    return () => {
      cancelled = true;
    };
    // Only re-load when inputImageUrl / session changes; k and guardrail changes reuse cached buffer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSessionReady, session.mode, session.inputPath, inputImageUrl]);

  // Load & analyze Lightroom Batch Bridge frames
  useEffect(() => {
    if (!isSessionReady || session.mode !== "batch" || batchItems.length === 0) {
      return;
    }

    let cancelled = false;
    setIsLoadingBatch(true);
    setImageLoadError(null);
    seriesBuffersRef.current.clear();

    async function loadBatch() {
      const loaded: SeriesFrameBase[] = [];
      let firstImage: HTMLImageElement | null = null;
      let firstBuffer: ImageBufferData | null = null;
      let firstUrl: string | null = null;
      let failedCount = 0;

      for (let i = 0; i < batchItems.length; i++) {
        if (cancelled) return;
        const item = batchItems[i];
        const url = batchAssetUrls[item.id];
        if (!url) {
          failedCount++;
          continue;
        }
        try {
          const img = await loadImageElement(url, "anonymous");
          if (cancelled) return;
          const buffer = extractImageDataForAnalysis(img, 256);
          const extraction = extractSwatches(
            buffer.rgba,
            buffer.width,
            buffer.height,
            { k: swatchCountK }
          );
          seriesBuffersRef.current.set(item.id, buffer);
          loaded.push({
            id: item.id,
            label: item.label || extractBaseFilename(item.path) || `Frame ${i + 1}`,
            thumbUrl: url,
            swatches: extraction.swatches,
            toneSamples: extraction.toneSamples,
            tooLittleColor: extraction.tooLittleColor,
            isHero: loaded.length === 0,
            includedForApply: true,
            filePath: item.path,
          });
          if (!firstImage) {
            firstImage = img;
            firstBuffer = buffer;
            firstUrl = url;
          }
        } catch {
          failedCount++;
        }
        await yieldToBrowser();
      }

      if (cancelled) return;
      setIsLoadingBatch(false);

      if (loaded.length === 0) {
        setImageLoadError(
          "Cannot load preview photos from the Lightroom batch manifest."
        );
        return;
      }

      if (failedCount > 0) {
        setImageLoadError(
          `Skipped ${failedCount} unreadable preview${failedCount === 1 ? "" : "s"}.`
        );
      }

      const hero = loaded[0];
      const defaultHarmony = resolveHarmonies(
        hero.swatches,
        { skinToneProtection, strength },
        { wheelMode }
      )[0];
      const palette = buildPaletteFromHero(hero.swatches, hero.toneSamples, {
        name: hero.label,
        wheelMode,
        anchorRybHues: defaultHarmony?.anchorRybHues ?? [],
        anchorStdHues:
          defaultHarmony?.anchorStdHues ??
          (defaultHarmony?.anchorRybHues ?? []).map((h) => fromRybHue(h)),
        sourceMode: "harmony",
        harmonyType: defaultHarmony?.type,
      });

      seriesBaseFramesRef.current = loaded;
      setSeriesBaseFrames(loaded);
      setActiveFrameId(hero.id);
      setLockedHeroPalette(palette);
      setSeriesFilter("all");

      if (firstImage && firstBuffer && firstUrl) {
        customSwatchesRef.current = [];
        skipNextLastResultRef.current = false;
        setRotationOverrideDeg(null);
        anchorOverridesRef.current = {};
        setAnchorOverrides({});
        setSwatchAdjustments({});
        setSwatchesModified(false);
        setStandaloneUrl(firstUrl);
        setImageLabel(hero.label);
        setImageElement(firstImage);
        imageBufferRef.current = firstBuffer;
        const detectedSkin = detectAndApplySkinDefault(firstBuffer);
        analyze(
          firstBuffer,
          { k: swatchCountK },
          { skinToneProtection: detectedSkin, strength, maxHueShiftDeg }
        );
      }
    }

    void loadBatch();

    return () => {
      cancelled = true;
    };
    // Run only when batch session manifest arrives
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSessionReady, session.mode, batchItems, batchAssetUrls]);

  // Handle standalone single file selection (resets series to single photo)
  const handleStandaloneFile = useCallback(
    (file: File) => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      clearSeriesResources();

      const url = URL.createObjectURL(file);
      objectUrlRef.current = url;
      setStandaloneUrl(url);
      setImageLabel(file.name);
      setImageLoadError(null);
      setIsPickingColor(false);
      setPickingTargetId(null);
      setRotationOverrideDeg(null);
      anchorOverridesRef.current = {};
      setAnchorOverrides({});
      setSwatchAdjustments({});
      setSwatchesModified(false);
      customSwatchesRef.current = [];
      skipNextLastResultRef.current = false;

      const img = new Image();
      img.onload = () => {
        if (objectUrlRef.current !== url) return;
        try {
          const buffer = extractImageDataForAnalysis(img, 256);
          imageBufferRef.current = buffer;
          setImageElement(img);
          const detectedSkin = detectAndApplySkinDefault(buffer);
          analyze(
            buffer,
            { k: swatchCountK },
            { skinToneProtection: detectedSkin, strength, maxHueShiftDeg }
          );
        } catch (err) {
          if (objectUrlRef.current !== url) return;
          setImageLoadError(
            err instanceof Error ? err.message : "Cannot analyze photo."
          );
        }
      };
      img.onerror = () => {
        if (objectUrlRef.current !== url) return;
        setImageLoadError("File format not supported or file is damaged.");
      };
      img.src = url;
    },
    [
      analyze,
      clearSeriesResources,
      detectAndApplySkinDefault,
      swatchCountK,
      strength,
      maxHueShiftDeg,
    ]
  );

  // Instant 1-click synthetic sample scene for standalone testing
  const handleLoadSampleScene = useCallback(() => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    clearSeriesResources();

    const canvas = createSampleSceneCanvas();
    const buffer = extractImageDataForAnalysis(canvas, 256);
    imageBufferRef.current = buffer;
    setStandaloneUrl("sample://sunset-valley");
    setImageLabel("Sample Scene · Sunset Valley");
    setImageLoadError(null);
    setIsPickingColor(false);
    setPickingTargetId(null);
    setRotationOverrideDeg(null);
    anchorOverridesRef.current = {};
    setAnchorOverrides({});
    setSwatchAdjustments({});
    setSwatchesModified(false);
    customSwatchesRef.current = [];
    skipNextLastResultRef.current = false;
    setImageElement(canvas);
    const detectedSkin = detectAndApplySkinDefault(buffer);
    analyze(
      buffer,
      { k: swatchCountK },
      { skinToneProtection: detectedSkin, strength, maxHueShiftDeg }
    );
  }, [analyze, clearSeriesResources, swatchCountK, skinToneProtection, strength, maxHueShiftDeg]);

  // Add multiple standalone files into Series Cohesion mode
  const handleAddStandaloneSeriesFiles = useCallback(
    async (files: File[], promoteCurrentIfEmpty: boolean) => {
      const imageFiles = files.filter(
        (f) =>
          f.type.startsWith("image/") ||
          /\.(avif|bmp|gif|jpe?g|png|tiff?|webp)$/i.test(f.name)
      );
      if (imageFiles.length === 0) return;

      setIsLoadingBatch(true);
      setImageLoadError(null);

      let workingBase = [...seriesBaseFramesRef.current];
      let shouldSelectFirstNew = false;
      let pendingPromotion: {
        id: string;
        url: string;
        buffer: ImageBufferData;
      } | null = null;
      const shouldRevokeSingleOnSuccess =
        workingBase.length === 0 && Boolean(objectUrlRef.current);

      // Optionally promote the currently opened standalone file as frame 0 when using "+ Batch"
      if (
        promoteCurrentIfEmpty &&
        workingBase.length === 0 &&
        objectUrlRef.current &&
        imageBufferRef.current &&
        lastResult
      ) {
        const promotedUrl = objectUrlRef.current;
        const promotedId = `series-${Date.now()}-0`;
        pendingPromotion = {
          id: promotedId,
          url: promotedUrl,
          buffer: imageBufferRef.current,
        };
        workingBase = [
          {
            id: promotedId,
            label: imageLabel ?? "Frame 1",
            thumbUrl: promotedUrl,
            swatches:
              swatchesRef.current.length > 0
                ? swatchesRef.current
                : lastResult.swatches,
            toneSamples: lastResult.toneSamples ?? [],
            tooLittleColor:
              lastResult.tooLittleColor &&
              !swatchesRef.current.some((s) => s.isCustom),
            isHero: true,
            includedForApply: true,
          },
        ];
      } else if (workingBase.length === 0) {
        // No real standalone blob URL (empty canvas / Sample Scene) or multi-file drop:
        // load the first newly added frame directly into the preview workspace.
        shouldSelectFirstNew = true;
      }

      const addedFrames: SeriesFrameBase[] = [];
      let firstAddedImage: HTMLImageElement | null = null;
      let firstAddedBuffer: ImageBufferData | null = null;
      let failedCount = 0;

      for (let i = 0; i < imageFiles.length; i++) {
        const file = imageFiles[i];
        const url = URL.createObjectURL(file);
        try {
          const img = await loadImageElement(url);
          const buffer = extractImageDataForAnalysis(img, 256);
          const extraction = extractSwatches(
            buffer.rgba,
            buffer.width,
            buffer.height,
            { k: swatchCountK }
          );
          const id = `series-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
          seriesObjectUrlsRef.current.add(url);
          seriesBuffersRef.current.set(id, buffer);
          addedFrames.push({
            id,
            label: file.name,
            thumbUrl: url,
            swatches: extraction.swatches,
            toneSamples: extraction.toneSamples,
            tooLittleColor: extraction.tooLittleColor,
            isHero: workingBase.length === 0 && addedFrames.length === 0,
            includedForApply: true,
          });
          if (!firstAddedImage) {
            firstAddedImage = img;
            firstAddedBuffer = buffer;
          }
        } catch {
          URL.revokeObjectURL(url);
          failedCount++;
        }
        await yieldToBrowser();
      }

      setIsLoadingBatch(false);

      if (addedFrames.length === 0) {
        if (failedCount > 0) {
          setImageLoadError("Cannot read the selected photo files.");
        }
        return;
      }

      if (pendingPromotion) {
        if (objectUrlRef.current === pendingPromotion.url) {
          objectUrlRef.current = null;
        }
        seriesObjectUrlsRef.current.add(pendingPromotion.url);
        seriesBuffersRef.current.set(
          pendingPromotion.id,
          pendingPromotion.buffer
        );
        if (swatchesModified) {
          modifiedFrameIdsRef.current.add(pendingPromotion.id);
        }
      } else if (shouldRevokeSingleOnSuccess && objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }

      if (failedCount > 0) {
        setImageLoadError(
          `Skipped ${failedCount} unreadable file${failedCount === 1 ? "" : "s"}.`
        );
      }

      const nextBase = [...workingBase, ...addedFrames];
      const ensuredHero = nextBase.some((f) => f.isHero)
        ? nextBase
        : nextBase.map((f, idx) => ({ ...f, isHero: idx === 0 }));
      seriesBaseFramesRef.current = ensuredHero;
      setSeriesBaseFrames(ensuredHero);

      const hero = ensuredHero.find((f) => f.isHero) ?? ensuredHero[0];
      if (!lockedHeroPalette || workingBase.length === 0) {
        const defaultHarmony = resolveHarmonies(
          hero.swatches,
          { skinToneProtection, strength },
          { wheelMode }
        )[0];
        setLockedHeroPalette(
          buildPaletteFromHero(hero.swatches, hero.toneSamples, {
            name: hero.label,
            wheelMode,
            anchorRybHues: defaultHarmony?.anchorRybHues ?? [],
            anchorStdHues:
              defaultHarmony?.anchorStdHues ??
              (defaultHarmony?.anchorRybHues ?? []).map((h) => fromRybHue(h)),
            sourceMode: "harmony",
            harmonyType: defaultHarmony?.type,
          })
        );
      }

      if (shouldSelectFirstNew && firstAddedImage && firstAddedBuffer) {
        const first = addedFrames[0];
        setActiveFrameId(first.id);
        setStandaloneUrl(first.thumbUrl);
        setImageLabel(first.label);
        setImageElement(firstAddedImage);
        imageBufferRef.current = firstAddedBuffer;
        setRotationOverrideDeg(null);
        anchorOverridesRef.current = {};
        setAnchorOverrides({});
        setSwatchAdjustments({});
        setSwatchesModified(false);
        customSwatchesRef.current = [];
        skipNextLastResultRef.current = false;
        const detectedSkin = detectAndApplySkinDefault(firstAddedBuffer);
        analyze(
          firstAddedBuffer,
          { k: swatchCountK },
          { skinToneProtection: detectedSkin, strength, maxHueShiftDeg }
        );
      } else if (!activeFrameId) {
        setActiveFrameId(hero.id);
      }
    },
    [
      activeFrameId,
      analyze,
      imageLabel,
      lastResult,
      lockedHeroPalette,
      skinToneProtection,
      strength,
      maxHueShiftDeg,
      swatchCountK,
      swatchesModified,
      wheelMode,
    ]
  );

  // Re-cluster when user changes k (3-6)
  const handleChangeSwatchCountK = useCallback(
    (nextK: number) => {
      if (nextK === swatchCountK) return;
      const customIds = new Set(customSwatchesRef.current.map((s) => s.id));
      const filteredOverrides = filterRecordByKeys(
        anchorOverridesRef.current,
        customIds
      );
      setSwatchCountK(nextK);
      setRotationOverrideDeg(null);
      anchorOverridesRef.current = filteredOverrides;
      setAnchorOverrides(filteredOverrides);
      setSwatchAdjustments((prev) => filterRecordByKeys(prev, customIds));
      if (imageBufferRef.current) {
        analyze(
          imageBufferRef.current,
          { k: nextK },
          { skinToneProtection, strength, maxHueShiftDeg }
        );
      }
    },
    [analyze, swatchCountK, skinToneProtection, strength, maxHueShiftDeg]
  );

  // Re-solve harmonies when toggling pin, mute, or skin-tone protection
  const handleTogglePin = useCallback(
    (id: string) => {
      const next = swatchesRef.current.map((sw) =>
        sw.id === id ? { ...sw, pinned: !sw.pinned } : sw
      );
      swatchesRef.current = next;
      setSwatches(next);
      setSwatchesModified(true);
      syncActiveFrameEdits(next);
      const toggledOn = next.find((sw) => sw.id === id)?.isSkinTone === true;
      const nextSkinProtect = toggledOn ? true : skinToneProtection;
      if (toggledOn && !skinToneProtection) {
        setSkinToneProtection(true);
        setSkinAutoHint("Enabled: swatch marked as skin tone");
      }
      resolveWithOptions(next, {
        skinToneProtection: nextSkinProtect,
        strength,
        maxHueShiftDeg,
      });
    },
    [resolveWithOptions, syncActiveFrameEdits, skinToneProtection, strength, maxHueShiftDeg]
  );

  const handleToggleMute = useCallback(
    (id: string) => {
      const next = swatchesRef.current.map((sw) =>
        sw.id === id ? { ...sw, muted: !sw.muted } : sw
      );
      swatchesRef.current = next;
      setSwatches(next);
      setSwatchesModified(true);
      syncActiveFrameEdits(next);
      const toggledOn = next.find((sw) => sw.id === id)?.isSkinTone === true;
      const nextSkinProtect = toggledOn ? true : skinToneProtection;
      if (toggledOn && !skinToneProtection) {
        setSkinToneProtection(true);
        setSkinAutoHint("Enabled: swatch marked as skin tone");
      }
      resolveWithOptions(next, {
        skinToneProtection: nextSkinProtect,
        strength,
        maxHueShiftDeg,
      });
    },
    [resolveWithOptions, syncActiveFrameEdits, skinToneProtection, strength, maxHueShiftDeg]
  );

  const handleToggleSkinTone = useCallback(
    (id: string) => {
      const next = swatchesRef.current.map((sw) => {
        if (sw.id !== id) return sw;
        let nextOverride: "skin" | "not_skin";
        if (sw.skinToneOverride === "skin") {
          nextOverride = "not_skin";
        } else {
          // Both auto-detected ("Skin?") and unmarked swatches become confirmed "skin"
          nextOverride = "skin";
        }
        return {
          ...sw,
          skinToneOverride: nextOverride,
          isSkinTone: nextOverride === "skin",
        };
      });

      customSwatchesRef.current = customSwatchesRef.current.map((sw) => {
        const match = next.find((n) => n.id === sw.id);
        return match
          ? {
              ...sw,
              skinToneOverride: match.skinToneOverride,
              isSkinTone: match.isSkinTone,
            }
          : sw;
      });

      swatchesRef.current = next;
      setSwatches(next);
      setSwatchesModified(true);
      syncActiveFrameEdits(next);
      const toggledOn = next.find((sw) => sw.id === id)?.isSkinTone === true;
      const nextSkinProtect = toggledOn ? true : skinToneProtection;
      if (toggledOn && !skinToneProtection) {
        setSkinToneProtection(true);
        setSkinAutoHint("Enabled: swatch marked as skin tone");
      }
      resolveWithOptions(next, {
        skinToneProtection: nextSkinProtect,
        strength,
        maxHueShiftDeg,
      });
    },
    [resolveWithOptions, syncActiveFrameEdits, skinToneProtection, strength, maxHueShiftDeg]
  );

  const handleSkinToneProtectionChange = useCallback(
    (enabled: boolean) => {
      setSkinToneProtection(enabled);
      const current = swatchesRef.current;
      if (current.length > 0) {
        resolveWithOptions(current, {
          skinToneProtection: enabled,
          strength,
          maxHueShiftDeg,
        });
      }
    },
    [resolveWithOptions, strength, maxHueShiftDeg]
  );

  const handleMaxHueShiftDegChange = useCallback(
    (deg: number) => {
      setMaxHueShiftDeg(deg);
      const current = swatchesRef.current;
      if (current.length > 0) {
        resolveWithOptions(current, {
          skinToneProtection,
          strength,
          maxHueShiftDeg: deg,
        });
      }
    },
    [resolveWithOptions, skinToneProtection, strength]
  );

  const handleWheelModeChange = useCallback(
    (nextMode: WheelMode) => {
      if (nextMode === wheelMode) return;
      pendingAutoSelectAfterResolveRef.current = false;
      skipHarmonyRef.current = null;
      setWheelMode(nextMode);
      setRotationOverrideDeg(null);
      const current = swatchesRef.current;
      if (current.length > 0) {
        resolveWithOptions(current, undefined, {
          wheelMode: nextMode,
          rotationOverrideDeg: null,
        });
      }
    },
    [wheelMode, resolveWithOptions]
  );

  const handleRotateHarmony = useCallback(
    (deg: number) => {
      pendingAutoSelectAfterResolveRef.current = false;
      skipHarmonyRef.current = null;
      setActiveLookId(null);
      setRotationOverrideDeg(deg);
      const current = swatchesRef.current;
      if (current.length > 0) {
        resolveWithOptions(current, undefined, { rotationOverrideDeg: deg });
      }
    },
    [resolveWithOptions]
  );

  const handleResetRotation = useCallback(() => {
    setRotationOverrideDeg(null);
    const current = swatchesRef.current;
    if (current.length > 0) {
      resolveWithOptions(current, undefined, { rotationOverrideDeg: null });
    }
  }, [resolveWithOptions]);

  const handleOverrideSwatchAnchor = useCallback(
    (swatchId: string, anchorIndex: number | null) => {
      pendingAutoSelectAfterResolveRef.current = false;
      skipHarmonyRef.current = null;
      setActiveLookId(null);
      const nextOverrides = { ...anchorOverridesRef.current };
      if (anchorIndex === null) {
        delete nextOverrides[swatchId];
      } else {
        nextOverrides[swatchId] = anchorIndex;
      }
      anchorOverridesRef.current = nextOverrides;
      setAnchorOverrides(nextOverrides);
      const current = swatchesRef.current;
      if (current.length > 0) {
        resolveWithOptions(current, undefined, {
          swatchAnchorOverrides: nextOverrides,
        });
      }
    },
    [resolveWithOptions]
  );

  const handleSwatchAdjustmentChange = useCallback(
    (swatchId: string, adj: SwatchAdjustment) => {
      setSwatchAdjustments((prev) => {
        if (isDefaultAdjustment(adj)) {
          if (!(swatchId in prev)) return prev;
          const next = { ...prev };
          delete next[swatchId];
          return next;
        }
        return { ...prev, [swatchId]: { deltaSat: adj.deltaSat, deltaLum: adj.deltaLum } };
      });
    },
    []
  );

  const handleSelectHarmonyType = useCallback(
    (nextType: HarmonyType) => {
      pendingAutoSelectAfterResolveRef.current = false;
      skipHarmonyRef.current = null;
      setActiveLookId(null);
      setSelectedHarmonyType(nextType);
      const hadOverrides =
        rotationOverrideDeg !== null ||
        Object.keys(anchorOverridesRef.current).length > 0;
      if (hadOverrides) {
        setRotationOverrideDeg(null);
        anchorOverridesRef.current = {};
        setAnchorOverrides({});
        const current = swatchesRef.current;
        if (current.length > 0) {
          resolveWithOptions(current, undefined, {
            rotationOverrideDeg: null,
            swatchAnchorOverrides: {},
          });
        }
      }
    },
    [rotationOverrideDeg, resolveWithOptions]
  );

  const handlePlannerModeChange = useCallback((nextMode: PlannerMode) => {
    setPlannerMode(nextMode);
    if (nextMode === "harmony") {
      setIsPeekingReference(false);
    }
  }, []);

  const handleAddCustomSwatch = useCallback(
    (rgb: [number, number, number], samplePos?: [number, number]) => {
      const prev = swatchesRef.current;
      if (prev.length >= MAX_TOTAL_SWATCHES) return;
      const custom = createCustomSwatch(rgb, samplePos);
      customSwatchesRef.current = [...customSwatchesRef.current, custom];
      const next = normalizeSwatchWeights([...prev, custom]);
      swatchesRef.current = next;
      setSwatches(next);
      setFocusedSwatchId(custom.id);
      setSwatchesModified(true);
      syncActiveFrameEdits(next);
      resolveWithOptions(next);
    },
    [resolveWithOptions, syncActiveFrameEdits]
  );

  const handleRemoveSwatch = useCallback(
    (id: string) => {
      customSwatchesRef.current = customSwatchesRef.current.filter(
        (s) => s.id !== id
      );
      const nextOverrides = { ...anchorOverridesRef.current };
      delete nextOverrides[id];
      anchorOverridesRef.current = nextOverrides;
      setAnchorOverrides(nextOverrides);
      setSwatchAdjustments((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
      const next = normalizeSwatchWeights(
        swatchesRef.current.filter((s) => s.id !== id)
      );
      swatchesRef.current = next;
      setSwatches(next);
      syncActiveFrameEdits(next);
      if (next.length > 0) {
        resolveWithOptions(next, undefined, {
          swatchAnchorOverrides: nextOverrides,
        });
      }
      setSwatchesModified(true);
      if (focusedSwatchId === id) {
        setFocusedSwatchId(null);
      }
      if (pickingTargetId === id) {
        setPickingTargetId(null);
        setIsPickingColor(false);
      }
    },
    [focusedSwatchId, pickingTargetId, resolveWithOptions, syncActiveFrameEdits]
  );

  const handleRenameSwatch = useCallback(
    (id: string, label: string) => {
      const trimmed = label.trim();
      const nextLabel = trimmed.length > 0 ? trimmed : undefined;
      customSwatchesRef.current = customSwatchesRef.current.map((s) =>
        s.id === id ? { ...s, label: nextLabel } : s
      );
      const next = swatchesRef.current.map((s) =>
        s.id === id ? { ...s, label: nextLabel } : s
      );
      swatchesRef.current = next;
      setSwatches(next);
      setSwatchesModified(true);
      syncActiveFrameEdits(next);
    },
    [syncActiveFrameEdits]
  );

  const handleEditSwatch = useCallback(
    (
      id: string,
      rgb: [number, number, number],
      samplePos?: [number, number]
    ) => {
      const oklab = rgbToOklab(rgb[0], rgb[1], rgb[2]);
      const oklch = rgbToOklch(rgb[0], rgb[1], rgb[2]);
      const [stdHue] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
      const rybHue = toRybHue(stdHue);
      const isNeutralTint = isNeutralTintColor(oklch);

      customSwatchesRef.current = customSwatchesRef.current.map((s) =>
        s.id === id
          ? {
              ...s,
              rgb,
              oklab,
              oklch,
              stdHue,
              rybHue,
              isSkinTone: resolveIsSkinTone({
                stdHue,
                oklch,
                rgb,
                skinToneOverride: s.skinToneOverride,
              }),
              isNeutralTint,
              isEdited: true,
              ...(samplePos ? { samplePos } : {}),
            }
          : s
      );

      const next = normalizeSwatchWeights(
        swatchesRef.current.map((s) =>
          s.id === id
            ? {
                ...s,
                rgb,
                oklab,
                oklch,
                stdHue,
                rybHue,
                isSkinTone: resolveIsSkinTone({
                  stdHue,
                  oklch,
                  rgb,
                  skinToneOverride: s.skinToneOverride,
                }),
                isNeutralTint,
                isEdited: true,
                ...(samplePos ? { samplePos } : {}),
              }
            : s
        )
      );
      swatchesRef.current = next;
      setSwatches(next);
      setSwatchesModified(true);
      syncActiveFrameEdits(next);
      const toggledOn = next.find((sw) => sw.id === id)?.isSkinTone === true;
      const nextSkinProtect = toggledOn ? true : skinToneProtection;
      if (toggledOn && !skinToneProtection) {
        setSkinToneProtection(true);
        setSkinAutoHint("Enabled: swatch marked as skin tone");
      }
      resolveWithOptions(next, {
        skinToneProtection: nextSkinProtect,
        strength,
        maxHueShiftDeg,
      });
    },
    [resolveWithOptions, syncActiveFrameEdits, skinToneProtection, strength, maxHueShiftDeg]
  );

  const handleToggleGlobalPick = useCallback(() => {
    setIsPickingColor((prev) => !prev);
    setPickingTargetId(null);
  }, []);

  const handleStartPickForSwatch = useCallback(
    (id: string) => {
      if (pickingTargetId === id) {
        setPickingTargetId(null);
        setIsPickingColor(false);
        return;
      }
      setPickingTargetId(id);
      setIsPickingColor(true);
    },
    [pickingTargetId]
  );

  const handlePickColorFromImage = useCallback(
    (rgb: [number, number, number], samplePos: [number, number]) => {
      if (pickingTargetId) {
        handleEditSwatch(pickingTargetId, rgb, samplePos);
        setPickingTargetId(null);
        setIsPickingColor(false);
        return;
      }
      handleAddCustomSwatch(rgb, samplePos);
    },
    [pickingTargetId, handleEditSwatch, handleAddCustomSwatch]
  );

  const handleCancelPick = useCallback(() => {
    setPickingTargetId(null);
    setIsPickingColor(false);
  }, []);

  const handleLoadReferenceFile = useCallback((file: File) => {
    if (referenceObjectUrlRef.current) {
      URL.revokeObjectURL(referenceObjectUrlRef.current);
      referenceObjectUrlRef.current = null;
    }
    const url = URL.createObjectURL(file);
    referenceObjectUrlRef.current = url;
    setReferenceThumbUrl(url);
    setIsPeekingReference(false);
    setActiveLookId(null);

    const img = new Image();
    img.onload = () => {
      if (referenceObjectUrlRef.current !== url) return;
      try {
        const buffer = extractImageDataForAnalysis(img, 256);
        const profile = extractReferenceProfile(
          buffer.rgba,
          buffer.width,
          buffer.height,
          file.name
        );
        if (referenceObjectUrlRef.current !== url) return;
        setReferenceProfile(profile);
        setMatchReferenceActive(true);
        setPlannerMode("reference");
      } catch (err) {
        if (referenceObjectUrlRef.current !== url) return;
        setImageLoadError(
          err instanceof Error
            ? err.message
            : "Cannot analyze reference photo."
        );
      }
    };
    img.onerror = () => {
      if (referenceObjectUrlRef.current !== url) return;
      setImageLoadError("Reference file format not supported or file is damaged.");
      URL.revokeObjectURL(url);
      referenceObjectUrlRef.current = null;
      setReferenceThumbUrl(null);
      setReferenceProfile(null);
      setMatchReferenceActive(false);
    };
    img.src = url;
  }, []);

  const handleToggleReferenceActive = useCallback((active: boolean) => {
    setMatchReferenceActive(active);
    if (active) {
      setActiveLookId(null);
    }
  }, []);

  const handleClearReference = useCallback(() => {
    if (referenceObjectUrlRef.current) {
      URL.revokeObjectURL(referenceObjectUrlRef.current);
      referenceObjectUrlRef.current = null;
    }
    setReferenceThumbUrl(null);
    setReferenceProfile(null);
    setMatchReferenceActive(false);
    setIsPeekingReference(false);
  }, []);

  const handleResetSwatches = useCallback(() => {
    customSwatchesRef.current = [];
    setSwatchesModified(false);
    setFocusedSwatchId(null);
    setRotationOverrideDeg(null);
    anchorOverridesRef.current = {};
    setAnchorOverrides({});
    setSwatchAdjustments({});
    const fid = activeFrameIdRef.current;
    if (fid && modifiedFrameIdsRef.current.has(fid) && imageBufferRef.current) {
      modifiedFrameIdsRef.current.delete(fid);
      const buffer = imageBufferRef.current;
      const fresh = extractSwatches(buffer.rgba, buffer.width, buffer.height, {
        k: swatchCountK,
      });
      syncActiveFrameEdits(fresh.swatches, fresh.tooLittleColor);
      swatchesRef.current = fresh.swatches;
      setSwatches(fresh.swatches);
      analyze(
      buffer,
      { k: swatchCountK },
      { skinToneProtection, strength, maxHueShiftDeg }
    );
      return;
    }

    if (lastResult) {
      if (fid) {
        modifiedFrameIdsRef.current.delete(fid);
        syncActiveFrameEdits(lastResult.swatches, lastResult.tooLittleColor);
      }
      swatchesRef.current = lastResult.swatches;
      setSwatches(lastResult.swatches);
      if (wheelMode !== "ryb") {
        skipHarmonyRef.current = lastHarmonies;
        pendingAutoSelectAfterResolveRef.current = true;
      } else {
        pendingAutoSelectAfterResolveRef.current = false;
        skipHarmonyRef.current = null;
        if (lastResult.harmonies.length > 0) {
          setSelectedHarmonyType(lastResult.harmonies[0].type);
        }
      }
      resolveWithOptions(lastResult.swatches, undefined, {
        wheelMode,
        rotationOverrideDeg: null,
        swatchAnchorOverrides: {},
      });
    }
  }, [
    analyze,
    lastResult,
    lastHarmonies,
    resolveWithOptions,
    skinToneProtection,
    strength,
    maxHueShiftDeg,
    swatchCountK,
    syncActiveFrameEdits,
    wheelMode,
  ]);

  const harmonies = swatches.length > 0 ? (lastHarmonies ?? []) : [];
  const hasCustomSwatches = swatches.some((s) => s.isCustom);
  const activeSeriesBase = activeFrameId
    ? (seriesBaseFrames.find((f) => f.id === activeFrameId) ?? null)
    : null;
  const baseTooLittleColor =
    activeFrameId &&
    activeSeriesBase &&
    modifiedFrameIdsRef.current.has(activeFrameId)
      ? activeSeriesBase.tooLittleColor
      : (lastResult?.tooLittleColor ?? false);
  const tooLittleColor =
    baseTooLittleColor &&
    !hasCustomSwatches &&
    !(swatchesModified && swatches.length > 0);

  const hasTintedNeutralSwatch = useMemo(
    () =>
      swatches.some(
        (s) =>
          s.isNeutralTint ||
          s.oklch[1] < 0.05 ||
          s.oklch[0] < 0.15 ||
          s.oklch[0] > 0.88
      ),
    [swatches]
  );

  const activeHarmony = useMemo(() => {
    if (harmonies.length === 0) return null;
    return (
      harmonies.find((h) => h.type === selectedHarmonyType) ?? harmonies[0]
    );
  }, [harmonies, selectedHarmonyType]);

  const activeLook = useMemo(
    () => savedLooks.find((l) => l.id === activeLookId) ?? null,
    [savedLooks, activeLookId]
  );

  const isSavedLookMatchActive = Boolean(
    plannerMode === "reference" &&
      activeLook &&
      hasLookAnchors(activeLook) &&
      swatches.length > 0
  );

  const activeReferenceThumbUrl = isSavedLookMatchActive
    ? null
    : referenceThumbUrl;

  const isImageReferenceActive = Boolean(
    plannerMode === "reference" &&
      !isSavedLookMatchActive &&
      matchReferenceActive &&
      referenceProfile &&
      swatches.length > 0
  );

  const referenceMatch = useMemo(() => {
    if (!isImageReferenceActive || !referenceProfile) return null;
    return matchSwatchesToReference(
      swatches,
      referenceProfile,
      {
        skinToneProtection,
        maxHueShiftDeg,
        maxSkinHueShiftDeg: DEFAULT_GUARDRAIL_CONFIG.maxSkinHueShiftDeg,
      },
      strength,
      toneSamples,
      wheelMode
    );
  }, [
    isImageReferenceActive,
    referenceProfile,
    swatches,
    skinToneProtection,
    maxHueShiftDeg,
    strength,
    toneSamples,
    wheelMode,
  ]);

  const savedLookMatch = useMemo(() => {
    if (!isSavedLookMatchActive || !activeLook) return null;
    return matchSwatchesToAnchors(
      swatches,
      activeLook.lockedAnchorsRyb ?? [],
      activeLook.lockedAnchorsStd ?? [],
      wheelMode,
      {
        skinToneProtection,
        maxHueShiftDeg,
        maxSkinHueShiftDeg: DEFAULT_GUARDRAIL_CONFIG.maxSkinHueShiftDeg,
      },
      strength
    );
  }, [
    isSavedLookMatchActive,
    activeLook,
    swatches,
    wheelMode,
    skinToneProtection,
    maxHueShiftDeg,
    strength,
  ]);

  const savedLookZoneGaps = useMemo(() => {
    if (!isSavedLookMatchActive || !activeLook?.toneTargets) return [];
    return computeZoneTintGaps(toneSamples, activeLook.toneTargets);
  }, [isSavedLookMatchActive, activeLook, toneSamples]);

  const isCustomAnchorMode = isImageReferenceActive || isSavedLookMatchActive;

  // Layer per-swatch Sat/Lum micro-adjustments onto active harmony / reference / locked look
  const effectiveHarmony = useMemo<HarmonySuggestion | null>(() => {
    const baseHarmony: HarmonySuggestion | null =
      isImageReferenceActive && referenceMatch
        ? {
            type: activeHarmony?.type ?? selectedHarmonyType,
            baseRotationRyb: 0,
            anchorRybHues: referenceMatch.anchorRybHues,
            anchorStdHues: referenceMatch.anchorStdHues,
            score: 0,
            matchPct: referenceMatch.matchPct,
            missingAnchors: [],
            shifts: referenceMatch.shifts,
          }
        : isSavedLookMatchActive && savedLookMatch && activeLook
          ? {
              type: activeLook.harmonyType,
              baseRotationRyb: 0,
              anchorRybHues: activeLook.lockedAnchorsRyb ?? [],
              anchorStdHues: activeLook.lockedAnchorsStd ?? [],
              score: 0,
              matchPct: savedLookMatch.matchPct,
              missingAnchors: [],
              shifts: savedLookMatch.shifts,
            }
          : activeHarmony;

    if (!baseHarmony) return null;
    if (Object.keys(swatchAdjustments).length === 0) return baseHarmony;
    const swatchMap = new Map(swatches.map((s) => [s.id, s]));
    return {
      ...baseHarmony,
      shifts: baseHarmony.shifts.map((sh) => {
        const adj = swatchAdjustments[sh.swatchId];
        const sw = swatchMap.get(sh.swatchId);
        if (!adj || !sw || sw.pinned || sw.muted) return sh;
        return {
          ...sh,
          deltaSat: sh.deltaSat + adj.deltaSat,
          deltaLum: sh.deltaLum + adj.deltaLum,
        };
      }),
    };
  }, [
    isImageReferenceActive,
    referenceMatch,
    isSavedLookMatchActive,
    savedLookMatch,
    activeLook,
    activeHarmony,
    selectedHarmonyType,
    swatchAdjustments,
    swatches,
  ]);

  const collisions = useMemo(() => {
    if (!effectiveHarmony || tooLittleColor || swatches.length === 0) {
      return [];
    }
    return detectHueCollisions(swatches, effectiveHarmony, strength);
  }, [effectiveHarmony, tooLittleColor, swatches, strength]);

  const lrMergePairs = useMemo(() => {
    if (!effectiveHarmony || tooLittleColor || swatches.length === 0) {
      return [];
    }
    return detectLrMergeClusters(swatches, effectiveHarmony, strength);
  }, [effectiveHarmony, tooLittleColor, swatches, strength]);

  const bleedRiskPairs = useMemo(() => {
    if (!effectiveHarmony || tooLittleColor || swatches.length === 0) {
      return [];
    }
    return detectBleedRiskPairs(swatches, effectiveHarmony.shifts, strength);
  }, [effectiveHarmony, tooLittleColor, swatches, strength]);

  // StrictMode-safe LR duplicate merge (compute next outside state updater)
  const handleMergeLrDuplicates = useCallback(() => {
    if (lrMergePairs.length === 0) return;
    const idsToMute = new Set(lrMergePairs.map((pair) => pair.swatchId));
    const next = swatchesRef.current.map((sw) =>
      idsToMute.has(sw.id) ? { ...sw, muted: true } : sw
    );
    swatchesRef.current = next;
    setSwatches(next);
    setSwatchesModified(true);
    syncActiveFrameEdits(next);
    if (plannerMode === "harmony") {
      resolveWithOptions(next);
    }
  }, [lrMergePairs, plannerMode, resolveWithOptions, syncActiveFrameEdits]);

  const recipeSteps = useMemo(() => {
    if (!effectiveHarmony || tooLittleColor || swatches.length === 0) {
      return [];
    }
    if (isImageReferenceActive && referenceMatch) {
      const effectiveRefMatch: ReferenceMatchResult = {
        ...referenceMatch,
        shifts: effectiveHarmony.shifts,
      };
      return buildReferenceRecipe(
        swatches,
        effectiveRefMatch,
        strength,
        collisions,
        lrMergePairs,
        bleedRiskPairs
      );
    }
    if (isSavedLookMatchActive && savedLookMatch && activeLook) {
      const syntheticRefMatch: ReferenceMatchResult = {
        shifts: effectiveHarmony.shifts,
        anchorRybHues: activeLook.lockedAnchorsRyb ?? [],
        anchorStdHues: activeLook.lockedAnchorsStd ?? [],
        targetHexBySwatchId: {},
        zoneTintGaps: savedLookZoneGaps,
        missingRefHues: [],
        matchPct: savedLookMatch.matchPct,
      };
      return buildReferenceRecipe(
        swatches,
        syntheticRefMatch,
        strength,
        collisions,
        lrMergePairs,
        bleedRiskPairs
      );
    }
    return buildLightroomRecipe(
      swatches,
      effectiveHarmony,
      strength,
      collisions,
      toneSamples,
      lrMergePairs,
      bleedRiskPairs
    );
  }, [
    effectiveHarmony,
    tooLittleColor,
    swatches,
    isImageReferenceActive,
    referenceMatch,
    isSavedLookMatchActive,
    savedLookMatch,
    activeLook,
    savedLookZoneGaps,
    strength,
    collisions,
    toneSamples,
    lrMergePairs,
    bleedRiskPairs,
  ]);

  // Saved Looks handlers
  const handleSaveLook = useCallback(
    (name: string) => {
      const anchorRyb = isCustomAnchorMode
        ? effectiveHarmony?.anchorRybHues
        : activeHarmony?.anchorRybHues;
      const anchorStd = isCustomAnchorMode
        ? effectiveHarmony?.anchorStdHues
        : activeHarmony?.anchorStdHues ??
          activeHarmony?.anchorRybHues.map((h) => fromRybHue(h));

      const look = createSavedLookFromState({
        name,
        mode: plannerMode,
        wheelMode,
        harmonyType: activeHarmony?.type ?? selectedHarmonyType,
        rotationOverrideDeg,
        strength,
        skinToneProtection,
        lockedAnchorsRyb: anchorRyb,
        lockedAnchorsStd: anchorStd,
        toneTargets: toneSamples.length > 0 ? toneSamples : undefined,
        referenceLabel:
          plannerMode === "reference" ? referenceProfile?.label : undefined,
      });

      const nextLooks = [...savedLooks, look];
      setSavedLooks(nextLooks);
      setActiveLookId(look.id);
      setLookError(null);
    },
    [
      isCustomAnchorMode,
      effectiveHarmony,
      activeHarmony,
      plannerMode,
      wheelMode,
      selectedHarmonyType,
      rotationOverrideDeg,
      strength,
      skinToneProtection,
      toneSamples,
      referenceProfile,
      savedLooks,
    ]
  );

  const handleApplyLook = useCallback(
    (look: SavedLook) => {
      pendingAutoSelectAfterResolveRef.current = false;
      skipHarmonyRef.current = null;
      setLookError(null);
      setWheelMode(look.wheelMode);
      setSelectedHarmonyType(look.harmonyType);
      setRotationOverrideDeg(look.rotationOverrideDeg);
      anchorOverridesRef.current = {};
      setAnchorOverrides({});
      setStrength(look.strength);
      setSkinToneProtection(look.skinToneProtection);
      setPlannerMode(look.mode);
      setActiveLookId(look.id);
      setIsPeekingReference(false);

      if (look.mode === "reference" && hasLookAnchors(look)) {
        setMatchReferenceActive(false);
      }

      const current = swatchesRef.current;
      if (current.length > 0 && look.mode === "harmony") {
        resolveWithOptions(
          current,
          {
            skinToneProtection: look.skinToneProtection,
            strength: look.strength,
          },
          {
            wheelMode: look.wheelMode,
            rotationOverrideDeg: look.rotationOverrideDeg,
            swatchAnchorOverrides: {},
          }
        );
      }
    },
    [resolveWithOptions]
  );

  const handleDeleteLook = useCallback((id: string) => {
    setSavedLooks((prev) => prev.filter((l) => l.id !== id));
    setActiveLookId((cur) => (cur === id ? null : cur));
  }, []);

  const handleExportLooks = useCallback(() => {
    if (activeLook) {
      const json = exportLookJson(activeLook);
      const filename = `${sanitizeDownloadName(activeLook.name, "look")}.colorcode.json`;
      triggerBlobDownload(
        new Blob([json], { type: "application/json;charset=utf-8" }),
        filename
      );
      return;
    }
    if (savedLooks.length === 0) return;
    const json = JSON.stringify({ looks: savedLooks }, null, 2);
    triggerBlobDownload(
      new Blob([json], { type: "application/json;charset=utf-8" }),
      "colorcode-looks.colorcode.json"
    );
  }, [activeLook, savedLooks]);

  const handleImportLookFile = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        let imported: SavedLook[] = [];
        try {
          const parsed: unknown = JSON.parse(text);
          if (
            parsed &&
            typeof parsed === "object" &&
            !Array.isArray(parsed) &&
            Array.isArray((parsed as { looks?: unknown }).looks)
          ) {
            for (const entry of (parsed as { looks: unknown[] }).looks) {
              const valid = validateSavedLook(entry);
              if (valid) imported.push(valid);
            }
          }
        } catch {
          // Fall through to parseLookJson error handling
        }

        if (imported.length === 0) {
          const single = parseLookJson(text);
          if (single) {
            imported = [single];
          }
        }

        if (imported.length === 0) {
          setLookError("Invalid .colorcode.json look file.");
          return;
        }

        const existingById = new Map(savedLooks.map((l) => [l.id, l]));
        for (const look of imported) {
          existingById.set(look.id, look);
        }
        const merged = Array.from(existingById.values());
        setSavedLooks(merged);
        setLookError(null);
      } catch {
        setLookError("Could not read look file.");
      }
    },
    [savedLooks]
  );

  // Compute reactive LockedPalette and SeriesFrame[] scores
  const heroFrameBase = useMemo(
    () => seriesBaseFrames.find((f) => f.isHero) ?? seriesBaseFrames[0] ?? null,
    [seriesBaseFrames]
  );

  const activePalette = useMemo<LockedPalette | null>(() => {
    if (!heroFrameBase) return null;

    if (
      activeFrameId === heroFrameBase.id &&
      effectiveHarmony &&
      effectiveHarmony.anchorRybHues.length > 0 &&
      !tooLittleColor
    ) {
      const anchorStd =
        effectiveHarmony.anchorStdHues &&
        effectiveHarmony.anchorStdHues.length > 0
          ? effectiveHarmony.anchorStdHues
          : effectiveHarmony.anchorRybHues.map((h) => fromRybHue(h));
      return buildPaletteFromHero(
        swatches.length > 0 ? swatches : heroFrameBase.swatches,
        toneSamples.length > 0 ? toneSamples : heroFrameBase.toneSamples,
        {
          name:
            isSavedLookMatchActive && activeLook
              ? activeLook.name
              : isImageReferenceActive && referenceProfile
                ? referenceProfile.label
                : heroFrameBase.label,
          wheelMode,
          anchorRybHues: effectiveHarmony.anchorRybHues,
          anchorStdHues: anchorStd,
          sourceMode: plannerMode,
          harmonyType: activeHarmony?.type ?? selectedHarmonyType,
        }
      );
    }

    if (lockedHeroPalette) return lockedHeroPalette;

    const fallbackHarmony = resolveHarmonies(
      heroFrameBase.swatches,
      { skinToneProtection, strength },
      { wheelMode }
    )[0];
    return buildPaletteFromHero(
      heroFrameBase.swatches,
      heroFrameBase.toneSamples,
      {
        name: heroFrameBase.label,
        wheelMode,
        anchorRybHues: fallbackHarmony?.anchorRybHues ?? [],
        anchorStdHues:
          fallbackHarmony?.anchorStdHues ??
          (fallbackHarmony?.anchorRybHues ?? []).map((h) => fromRybHue(h)),
        sourceMode: "harmony",
        harmonyType: fallbackHarmony?.type,
      }
    );
  }, [
    heroFrameBase,
    activeFrameId,
    effectiveHarmony,
    tooLittleColor,
    swatches,
    toneSamples,
    isSavedLookMatchActive,
    activeLook,
    isImageReferenceActive,
    referenceProfile,
    wheelMode,
    plannerMode,
    activeHarmony,
    selectedHarmonyType,
    lockedHeroPalette,
    skinToneProtection,
    strength,
  ]);

  const seriesFrames = useMemo<SeriesFrame[]>(() => {
    if (seriesBaseFrames.length === 0 || !activePalette) return [];
    const guardrails = {
      skinToneProtection,
      maxHueShiftDeg,
      maxSkinHueShiftDeg: DEFAULT_GUARDRAIL_CONFIG.maxSkinHueShiftDeg,
    };
    return seriesBaseFrames.map((base) => {
      const scored = scoreFrameAgainstPalette(
        base,
        activePalette,
        guardrails,
        strength
      );
      // Preserve live per-frame edits when editing the Hero frame only.
      // For non-Hero frames, keep palette-matched `scored.shifts` so exports never
      // substitute a frame's self-harmony shifts.
      if (
        base.id === activeFrameId &&
        base.isHero &&
        effectiveHarmony &&
        swatches.length > 0 &&
        !tooLittleColor
      ) {
        return {
          ...scored,
          swatches,
          shifts: effectiveHarmony.shifts,
        };
      }
      return scored;
    });
  }, [
    seriesBaseFrames,
    activePalette,
    skinToneProtection,
    strength,
    maxHueShiftDeg,
    activeFrameId,
    effectiveHarmony,
    swatches,
    tooLittleColor,
  ]);

  // SeriesStrip interactions
  const handleSelectSeriesFrame = useCallback(
    async (frameId: string) => {
      const currentFrames = seriesBaseFramesRef.current;
      const target = currentFrames.find((f) => f.id === frameId);
      if (!target) return;

      // Snapshot Hero palette before leaving Hero so outliers keep Hero's tweaked anchors
      if (activeFrameId === heroFrameBase?.id && activePalette) {
        setLockedHeroPalette(activePalette);
      }

      // Persist live swatch edits of the departing frame
      if (activeFrameId && swatchesModified && swatchesRef.current.length > 0) {
        modifiedFrameIdsRef.current.add(activeFrameId);
        const hasCustom = swatchesRef.current.some((s) => s.isCustom);
        const updatedBase = currentFrames.map((f) =>
          f.id === activeFrameId
            ? {
                ...f,
                swatches: swatchesRef.current,
                tooLittleColor: hasCustom ? false : f.tooLittleColor,
                toneSamples:
                  toneSamples.length > 0 ? toneSamples : f.toneSamples,
              }
            : f
        );
        seriesBaseFramesRef.current = updatedBase;
        setSeriesBaseFrames(updatedBase);
      }

      const hasSavedEdits = modifiedFrameIdsRef.current.has(target.id);
      const savedTarget = seriesBaseFramesRef.current.find(
        (f) => f.id === target.id
      ) ?? target;

      setActiveFrameId(target.id);
      activeFrameIdRef.current = target.id;
      setStandaloneUrl(target.thumbUrl);
      setImageLabel(target.label);
      setImageLoadError(null);
      setIsPickingColor(false);
      setPickingTargetId(null);
      setFocusedSwatchId(null);
      setRotationOverrideDeg(null);
      anchorOverridesRef.current = {};
      setAnchorOverrides({});
      setSwatchAdjustments({});
      setSwatchesModified(hasSavedEdits);
      customSwatchesRef.current = hasSavedEdits
        ? savedTarget.swatches.filter((s) => s.isCustom)
        : [];

      const seq = ++frameLoadSeqRef.current;
      try {
        const img = await loadImageElement(
          target.thumbUrl,
          session.mode === "batch" ? "anonymous" : undefined
        );
        if (frameLoadSeqRef.current !== seq) return;
        let buffer = seriesBuffersRef.current.get(target.id);
        if (!buffer) {
          buffer = extractImageDataForAnalysis(img, 256);
          seriesBuffersRef.current.set(target.id, buffer);
        }
        imageBufferRef.current = buffer;
        setImageElement(img);
        skipNextLastResultRef.current = false;
        if (hasSavedEdits) {
          swatchesRef.current = savedTarget.swatches;
          setSwatches(savedTarget.swatches);
          resolveWithOptions(savedTarget.swatches, undefined, {
            wheelMode,
            rotationOverrideDeg: null,
            swatchAnchorOverrides: {},
          });
        } else {
          const detectedSkin = detectAndApplySkinDefault(buffer);
          analyze(
            buffer,
            { k: swatchCountK },
            { skinToneProtection: detectedSkin, strength, maxHueShiftDeg }
          );
        }
      } catch (err) {
        if (frameLoadSeqRef.current !== seq) return;
        setImageLoadError(
          err instanceof Error ? err.message : "Cannot load selected frame."
        );
      }
    },
    [
      activeFrameId,
      heroFrameBase,
      activePalette,
      swatchesModified,
      toneSamples,
      session.mode,
      analyze,
      resolveWithOptions,
      detectAndApplySkinDefault,
      swatchCountK,
      strength,
      maxHueShiftDeg,
      wheelMode,
    ]
  );

  const handleSetHero = useCallback(
    (frameId: string) => {
      const currentFrames = seriesBaseFramesRef.current;
      const target = currentFrames.find((f) => f.id === frameId);
      if (!target) return;
      const nextBase = currentFrames.map((f) => ({
        ...f,
        isHero: f.id === frameId,
      }));
      seriesBaseFramesRef.current = nextBase;
      setSeriesBaseFrames(nextBase);

      if (frameId === activeFrameId && effectiveHarmony && swatches.length > 0 && !tooLittleColor) {
        const anchorStd =
          effectiveHarmony.anchorStdHues &&
          effectiveHarmony.anchorStdHues.length > 0
            ? effectiveHarmony.anchorStdHues
            : effectiveHarmony.anchorRybHues.map((h) => fromRybHue(h));
        setLockedHeroPalette(
          buildPaletteFromHero(
            swatches,
            toneSamples.length > 0 ? toneSamples : target.toneSamples,
            {
              name: target.label,
              wheelMode,
              anchorRybHues: effectiveHarmony.anchorRybHues,
              anchorStdHues: anchorStd,
              sourceMode: plannerMode,
              harmonyType: activeHarmony?.type ?? selectedHarmonyType,
            }
          )
        );
      } else {
        const defaultHarmony = resolveHarmonies(
          target.swatches,
          { skinToneProtection, strength },
          { wheelMode }
        )[0];
        setLockedHeroPalette(
          buildPaletteFromHero(target.swatches, target.toneSamples, {
            name: target.label,
            wheelMode,
            anchorRybHues: defaultHarmony?.anchorRybHues ?? [],
            anchorStdHues:
              defaultHarmony?.anchorStdHues ??
              (defaultHarmony?.anchorRybHues ?? []).map((h) => fromRybHue(h)),
            sourceMode: "harmony",
            harmonyType: defaultHarmony?.type,
          })
        );
      }
    },
    [
      activeFrameId,
      effectiveHarmony,
      swatches,
      tooLittleColor,
      toneSamples,
      wheelMode,
      plannerMode,
      activeHarmony,
      selectedHarmonyType,
      skinToneProtection,
      strength,
    ]
  );

  const handleToggleIncludeFrame = useCallback((frameId: string) => {
    const nextBase = seriesBaseFramesRef.current.map((f) =>
      f.id === frameId ? { ...f, includedForApply: !f.includedForApply } : f
    );
    seriesBaseFramesRef.current = nextBase;
    setSeriesBaseFrames(nextBase);
  }, []);

  const handleRemoveSeriesFrame = useCallback(
    (frameId: string) => {
      const currentFrames = seriesBaseFramesRef.current;
      const target = currentFrames.find((f) => f.id === frameId);
      if (!target) return;

      const remainingRaw = currentFrames.filter((f) => f.id !== frameId);
      if (seriesObjectUrlsRef.current.has(target.thumbUrl)) {
        URL.revokeObjectURL(target.thumbUrl);
        seriesObjectUrlsRef.current.delete(target.thumbUrl);
      }
      seriesBuffersRef.current.delete(frameId);

      if (remainingRaw.length === 0) {
        seriesBaseFramesRef.current = [];
        setSeriesBaseFrames([]);
        setActiveFrameId(null);
        setLockedHeroPalette(null);
        setStandaloneUrl(null);
        setImageLabel(null);
        setImageElement(null);
        setSwatches([]);
        swatchesRef.current = [];
        imageBufferRef.current = null;
        return;
      }

      const nextBase = remainingRaw.some((f) => f.isHero)
        ? remainingRaw
        : remainingRaw.map((f, idx) => ({ ...f, isHero: idx === 0 }));
      seriesBaseFramesRef.current = nextBase;
      setSeriesBaseFrames(nextBase);

      if (target.isHero) {
        const newHero = nextBase.find((f) => f.isHero) ?? nextBase[0];
        const defaultHarmony = resolveHarmonies(
          newHero.swatches,
          { skinToneProtection, strength },
          { wheelMode }
        )[0];
        setLockedHeroPalette(
          buildPaletteFromHero(newHero.swatches, newHero.toneSamples, {
            name: newHero.label,
            wheelMode,
            anchorRybHues: defaultHarmony?.anchorRybHues ?? [],
            anchorStdHues:
              defaultHarmony?.anchorStdHues ??
              (defaultHarmony?.anchorRybHues ?? []).map((h) => fromRybHue(h)),
            sourceMode: "harmony",
            harmonyType: defaultHarmony?.type,
          })
        );
      }

      if (activeFrameId === frameId) {
        const fallback = nextBase[0];
        void handleSelectSeriesFrame(fallback.id);
      }
    },
    [
      activeFrameId,
      handleSelectSeriesFrame,
      skinToneProtection,
      strength,
      wheelMode,
    ]
  );

  // Persist hue-scale calibration across sessions
  useEffect(() => {
    saveHueScaleCalibration(hueCalibration);
  }, [hueCalibration]);

  // Compute aggregated 8-band Color Mixer HSL settings (used by both preview & Lightroom payload)
  const colorMixerResult = useMemo(() => {
    if (!effectiveHarmony || tooLittleColor || swatches.length === 0) {
      return null;
    }
    return buildColorMixerSettings(
      swatches,
      effectiveHarmony.shifts,
      strength,
      hueCalibration.mixerHueScaleDeg,
      {
        skinToneProtection,
        maxSkinHueShiftDeg: DEFAULT_GUARDRAIL_CONFIG.maxSkinHueShiftDeg,
        maxHueShiftDeg,
      }
    );
  }, [
    effectiveHarmony,
    tooLittleColor,
    swatches,
    strength,
    hueCalibration.mixerHueScaleDeg,
    skinToneProtection,
    maxHueShiftDeg,
  ]);

  // Precompute WebGL2 preview uniforms (strength already applied to deltas).
  // In Color Mixer mode, drive the shader directly from the 8 aggregated HSL
  // band adjustments (reflecting band averaging, skin caps, and mixer calibration);
  // in Point Color mode, drive the shader from per-swatch shifts.
  const swatchUniforms = useMemo<PreviewSwatchUniform[]>(() => {
    if (!effectiveHarmony || tooLittleColor || swatches.length === 0) {
      return [];
    }

    if (applyTarget === "color_mixer") {
      const settings = colorMixerResult?.settings;
      if (!settings) return [];
      // Emit ALL 8 fixed HSL bands in exact COLOR_MIXER_BANDS order (including 0-delta
      // inactive bands) so the shader's piecewise-linear interpolation anchors untouched
      // neighboring bands at 0 exactly like Lightroom Classic's Color Mixer.
      return COLOR_MIXER_BANDS.map(({ band, centerHueDeg }) => {
        const lrHue = settings[`HueAdjustment${band}`] ?? 0;
        const lrSat = settings[`SaturationAdjustment${band}`] ?? 0;
        const lrLum = settings[`LuminanceAdjustment${band}`] ?? 0;
        return {
          stdHue: centerHueDeg,
          sat: 0.5,
          lum: 0.5,
          // Pass exact Lightroom slider value (-100..+100) so the shader applies
          // Lightroom Classic's calibrated per-band ProPhoto HSV throw directly.
          deltaHueDeg: lrHue,
          deltaSat: lrSat / 100,
          deltaLum: lrLum / 100,
          weight: 1,
        };
      });
    }

    const shiftById = new Map(
      effectiveHarmony.shifts.map((s) => [s.swatchId, s])
    );
    return swatches.map((sw) => {
      const [, sat, lum] = rgbToHslNormalized(sw.rgb);
      const shift = shiftById.get(sw.id);
      const active = !sw.muted && !sw.pinned && shift !== undefined;
      return {
        stdHue: sw.stdHue,
        sat,
        lum,
        deltaHueDeg: active ? shift.deltaHueDeg * strength : 0,
        deltaSat: active ? shift.deltaSat * strength : 0,
        deltaLum: active ? shift.deltaLum * strength : 0,
        weight: active ? 1 : 0,
      };
    });
  }, [
    effectiveHarmony,
    tooLittleColor,
    swatches,
    strength,
    applyTarget,
    colorMixerResult,
  ]);

  // Build single-photo bridge output payload for Apply, JSON copy, and XMP export
  const skinShieldRanges = useMemo(
    () => computeSkinShieldRanges(swatches, skinToneProtection),
    [swatches, skinToneProtection]
  );

  const calibratedPointColorSpec = useMemo(
    () => ({
      ...POINT_COLOR_SPEC,
      hueShiftScaleDeg: hueCalibration.pointColorHueScaleDeg,
    }),
    [hueCalibration.pointColorHueScaleDeg]
  );

  // Opt-in subtle 3-way Lightroom Color Grading split tone (OFF by default)
  const autoColorGradingSettings = useMemo(() => {
    if (!autoColorGrading || tooLittleColor || swatches.length === 0) {
      return null;
    }
    if (isImageReferenceActive && referenceProfile?.splitTone) {
      return buildReferenceColorGrading(
        referenceProfile.splitTone,
        strength,
        skinToneProtection
      );
    }
    if (!effectiveHarmony) return null;
    return buildHarmonyColorGrading(
      effectiveHarmony,
      swatches,
      strength,
      skinToneProtection
    );
  }, [
    autoColorGrading,
    tooLittleColor,
    swatches,
    isImageReferenceActive,
    referenceProfile,
    effectiveHarmony,
    strength,
    skinToneProtection,
  ]);

  const hasAutoGradeActive = hasActiveColorGrading(autoColorGradingSettings);

  const appliedExistingDefaultsRef = useRef(false);
  useEffect(() => {
    if (appliedExistingDefaultsRef.current || !existingState) return;
    const hasAny =
      existingState.hasExistingMixer ||
      existingState.hasExistingPointColors ||
      existingState.hasExistingColorGrading;
    if (hasAny) {
      appliedExistingDefaultsRef.current = true;
      setApplyMode("replace");
    }
  }, [existingState]);

  const existingGradeBanner = useMemo<string | null>(() => {
    if (!existingState) return null;
    const parts: string[] = [];
    if (existingState.hasExistingMixer) parts.push("Mixer");
    if (existingState.hasExistingPointColors) {
      parts.push(`Point Color (${existingState.pointColorCount})`);
    }
    if (existingState.hasExistingColorGrading) parts.push("Color Grading");
    if (parts.length === 0) return null;
    const prefix = existingState.openedFromCleanBase
      ? "Clean base loaded"
      : "Already graded";
    const last = existingState.lastApplied?.harmony
      ? ` · last: ${existingState.lastApplied.harmony.replace("_", " ")}`
      : "";
    return `${prefix} (${parts.join(" + ")}${last}) — Replace selected to avoid double-grading.`;
  }, [existingState]);

  const bridgePayload = useMemo<BridgeOutputPayload | null>(() => {
    if (!effectiveHarmony || tooLittleColor || swatches.length === 0) {
      return null;
    }
    const cgExtra =
      autoColorGradingSettings && hasAutoGradeActive
        ? { colorGrading: autoColorGradingSettings }
        : {};
    if (applyTarget === "color_mixer") {
      return {
        version: 1,
        applied: true,
        applyMode,
        applyTarget: "color_mixer",
        harmony: activeHarmony?.type ?? selectedHarmonyType,
        strength,
        pointColors: [],
        pointColorTables: [],
        colorMixer: colorMixerResult?.settings ?? {},
        ...cgExtra,
      };
    }
    if (isCustomAnchorMode) {
      return {
        version: 1,
        applied: true,
        applyMode,
        applyTarget: "point_color",
        harmony: activeHarmony?.type ?? selectedHarmonyType,
        strength,
        pointColors: serializeShiftsToPointColors(
          swatches,
          effectiveHarmony.shifts,
          strength,
          calibratedPointColorSpec
        ),
        pointColorTables: serializeShiftsToPointColorTables(
          swatches,
          effectiveHarmony.shifts,
          strength,
          calibratedPointColorSpec,
          skinShieldRanges
        ),
        ...cgExtra,
      };
    }
    return buildBridgePayload(
      swatches,
      effectiveHarmony,
      strength,
      applyMode,
      true,
      skinShieldRanges,
      calibratedPointColorSpec,
      { applyTarget: "point_color", ...cgExtra }
    );
  }, [
    effectiveHarmony,
    tooLittleColor,
    swatches,
    applyTarget,
    colorMixerResult,
    isCustomAnchorMode,
    activeHarmony,
    selectedHarmonyType,
    strength,
    applyMode,
    calibratedPointColorSpec,
    skinShieldRanges,
    autoColorGradingSettings,
    hasAutoGradeActive,
  ]);

  const activePointColorCount =
    applyTarget === "color_mixer"
      ? (colorMixerResult?.activeBandCount ?? 0)
      : (bridgePayload?.pointColors.length ?? 0);

  const activeSummaryLabel = useMemo<string | null>(() => {
    const cgLabel = formatColorGradingSummary(autoColorGradingSettings);
    if (applyTarget === "color_mixer" && colorMixerResult) {
      const n = colorMixerResult.activeBandCount;
      const base = `${n} Mixer ${n === 1 ? "band" : "bands"} ready`;
      const withSkin =
        colorMixerResult.skinCappedBands.length > 0
          ? `${base} · ${colorMixerResult.skinCappedBands.join(", ")} capped (skin)`
          : base;
      return cgLabel ? `${withSkin} · ${cgLabel}` : withSkin;
    }
    if (cgLabel) {
      const base = `${activePointColorCount} Point Color ${activePointColorCount === 1 ? "shift" : "shifts"}`;
      return `${base} · ${cgLabel}`;
    }
    return null;
  }, [applyTarget, colorMixerResult, autoColorGradingSettings, activePointColorCount]);
  const hasAnyUnblockedSwatch = swatches.some((sw) => !sw.muted && !sw.pinned);

  const includedBatchFrames = useMemo(
    () => seriesFrames.filter((f) => f.includedForApply && !f.tooLittleColor),
    [seriesFrames]
  );

  const disabledReason = useMemo(() => {
    if (session.mode === "batch") {
      if (isLoadingBatch) return "Loading batch previews...";
      if (seriesFrames.length === 0) return "No batch frames available";
      if (includedBatchFrames.length === 0)
        return "Select at least one frame to apply";
      return null;
    }
    if (!imageElement) return "Open a photo to start";
    if (isAnalyzing) return "Analyzing palette...";
    if (tooLittleColor) return "Not enough color detected";
    if (swatches.length === 0) return "No swatches extracted";
    if (!hasAnyUnblockedSwatch && !hasAutoGradeActive)
      return "No active swatches to shift";
    if (activePointColorCount === 0 && !hasAutoGradeActive)
      return "No active swatches to shift";
    return null;
  }, [
    session.mode,
    isLoadingBatch,
    seriesFrames.length,
    includedBatchFrames.length,
    imageElement,
    isAnalyzing,
    tooLittleColor,
    swatches.length,
    hasAnyUnblockedSwatch,
    activePointColorCount,
    hasAutoGradeActive,
  ]);

  const canApply =
    session.mode === "batch"
      ? Boolean(
          seriesFrames.length > 0 &&
            includedBatchFrames.length > 0 &&
            !isLoadingBatch &&
            !isExportingSeries
        )
      : Boolean(
          imageElement &&
            bridgePayload &&
            (activePointColorCount > 0 || hasAutoGradeActive) &&
            !isAnalyzing
        );

  const handleApplyLightroom = useCallback(async (): Promise<boolean> => {
    if (!bridgePayload) return false;
    setActionError(null);
    try {
      await finishSession(JSON.stringify(bridgePayload, null, 2));
      return true;
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Cannot apply settings to Lightroom."
      );
      return false;
    }
  }, [bridgePayload, finishSession]);

  const handleApplyBatchAll = useCallback(async (): Promise<boolean> => {
    if (seriesFrames.length === 0) return false;
    setActionError(null);
    setIsExportingSeries(true);
    try {
      const payload = buildBatchOutputPayload(
        seriesFrames,
        strength,
        applyMode,
        true,
        skinToneProtection,
        {
          applyTarget,
          pointColorHueScaleDeg: hueCalibration.pointColorHueScaleDeg,
          mixerHueScaleDeg: hueCalibration.mixerHueScaleDeg,
          ...(autoColorGradingSettings && hasAutoGradeActive
            ? { colorGrading: autoColorGradingSettings }
            : {}),
        }
      );
      await finishSession(JSON.stringify(payload, null, 2));
      return true;
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Cannot apply batch settings to Lightroom."
      );
      return false;
    } finally {
      setIsExportingSeries(false);
    }
  }, [
    seriesFrames,
    strength,
    applyMode,
    skinToneProtection,
    applyTarget,
    hueCalibration,
    autoColorGradingSettings,
    hasAutoGradeActive,
    finishSession,
  ]);

  const handleApplyBatchOutliers = useCallback(async (): Promise<boolean> => {
    if (seriesFrames.length === 0) return false;
    const outlierIds = new Set(
      seriesFrames
        .filter(
          (f) =>
            f.includedForApply &&
            f.isOutlier &&
            !f.isHero &&
            !f.tooLittleColor
        )
        .map((f) => f.id)
    );
    if (outlierIds.size === 0) return false;

    setActionError(null);
    setIsExportingSeries(true);
    try {
      const outlierFrames = seriesFrames.map((f) => ({
        ...f,
        includedForApply: outlierIds.has(f.id),
      }));
      const payload = buildBatchOutputPayload(
        outlierFrames,
        strength,
        applyMode,
        true,
        skinToneProtection,
        {
          applyTarget,
          pointColorHueScaleDeg: hueCalibration.pointColorHueScaleDeg,
          mixerHueScaleDeg: hueCalibration.mixerHueScaleDeg,
          ...(autoColorGradingSettings && hasAutoGradeActive
            ? { colorGrading: autoColorGradingSettings }
            : {}),
        }
      );
      await finishSession(JSON.stringify(payload, null, 2));
      return true;
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : "Cannot apply outlier settings to Lightroom."
      );
      return false;
    } finally {
      setIsExportingSeries(false);
    }
  }, [
    seriesFrames,
    strength,
    applyMode,
    skinToneProtection,
    applyTarget,
    hueCalibration,
    autoColorGradingSettings,
    hasAutoGradeActive,
    finishSession,
  ]);

  const handleCancelLightroom = useCallback(async (): Promise<boolean> => {
    setActionError(null);
    try {
      await cancelSession();
      return true;
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Cannot cancel Lightroom session."
      );
      return false;
    }
  }, [cancelSession]);

  const handleCopyJson = useCallback(async (): Promise<boolean> => {
    if (!bridgePayload) return false;
    const json = JSON.stringify(bridgePayload, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      return true;
    } catch {
      return false;
    }
  }, [bridgePayload]);

  const handleExportXmp = useCallback(() => {
    if (!bridgePayload) return;
    const baseName = displayFilename
      ? displayFilename.replace(/\.[^.]+$/, "")
      : "ColorCode";
    const presetName = `ColorCode - ${baseName}`;
    const xmp = generateXmpPreset(bridgePayload, presetName);
    triggerBlobDownload(
      new Blob([xmp], { type: "application/rdf+xml;charset=utf-8" }),
      `${sanitizeDownloadName(presetName)}.xmp`
    );
  }, [bridgePayload, displayFilename]);

  const handleExportXmpSet = useCallback(() => {
    if (seriesFrames.length === 0) return;
    setIsExportingSeries(true);
    try {
      const harmonyType = activePalette?.harmonyType ?? selectedHarmonyType;
      seriesFrames.forEach((frame, idx) => {
        if (!frame.includedForApply || frame.tooLittleColor) return;
        const baseName = frame.label.replace(/\.[^.]+$/, "") || `Frame ${idx + 1}`;
        const presetName = `ColorCode - ${baseName}`;
        let payload: BridgeOutputPayload;
        if (applyTarget === "color_mixer") {
          const mixer = buildColorMixerSettings(
            frame.swatches,
            frame.shifts,
            strength,
            hueCalibration.mixerHueScaleDeg,
            { skinToneProtection }
          );
          if (mixer.activeBandCount === 0) return;
          payload = {
            version: 1,
            applied: true,
            applyMode,
            applyTarget: "color_mixer",
            harmony: harmonyType,
            strength,
            pointColors: [],
            colorMixer: mixer.settings,
          };
        } else {
          const pointColors = serializeShiftsToPointColors(
            frame.swatches,
            frame.shifts,
            strength,
            calibratedPointColorSpec
          );
          if (pointColors.length === 0) return;
          payload = {
            version: 1,
            applied: true,
            applyMode,
            applyTarget: "point_color",
            harmony: harmonyType,
            strength,
            pointColors,
          };
        }
        const xmp = generateXmpPreset(payload, presetName);
        triggerBlobDownload(
          new Blob([xmp], { type: "application/rdf+xml;charset=utf-8" }),
          `${sanitizeDownloadName(presetName)}.xmp`,
          1500
        );
      });
    } finally {
      window.setTimeout(() => setIsExportingSeries(false), 300);
    }
  }, [
    seriesFrames,
    activePalette,
    selectedHarmonyType,
    strength,
    applyMode,
    applyTarget,
    hueCalibration.mixerHueScaleDeg,
    skinToneProtection,
    calibratedPointColorSpec,
  ]);

  const handlePeekRefStart = useCallback(() => {
    if (activeReferenceThumbUrl) setIsPeekingReference(true);
  }, [activeReferenceThumbUrl]);

  const handlePeekRefEnd = useCallback(() => {
    setIsPeekingReference(false);
  }, []);

  const handleTogglePeekReference = useCallback(() => {
    if (!activeReferenceThumbUrl) return;
    setIsPeekingReference((cur) => !cur);
  }, [activeReferenceThumbUrl]);

  // Global keyboard shortcuts: Space (original peek), R (reference peek), Enter (apply), Esc (cancel)
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable
      );
    };

    const isSpaceInteractiveTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      return Boolean(
        target.closest(
          'button, a, summary, [role="button"], [role="option"], [role="switch"], [role="checkbox"], [role="tab"], [role="radio"], [role="listbox"]'
        )
      );
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableTarget(e.target)) return;

      if (e.code === "Space") {
        if (isSpaceInteractiveTarget(e.target)) return;
        if (imageElement) {
          e.preventDefault();
          setIsPeekingOriginal(true);
        }
        return;
      }

      if (
        (e.key === "r" || e.key === "R") &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        if (activeReferenceThumbUrl) {
          e.preventDefault();
          setIsPeekingReference(true);
        }
        return;
      }

      if (e.key === "Escape") {
        if (isPeekingReference) {
          e.preventDefault();
          setIsPeekingReference(false);
          return;
        }
        if (isPickingColor) {
          e.preventDefault();
          setIsPickingColor(false);
          setPickingTargetId(null);
          return;
        }
        if (isBridgeMode) {
          e.preventDefault();
          void handleCancelLightroom();
          return;
        }
      }

      if (
        e.key === "Enter" &&
        isBridgeMode &&
        canApply &&
        !(e.target instanceof HTMLButtonElement)
      ) {
        e.preventDefault();
        if (session.mode === "batch") {
          void handleApplyBatchAll();
        } else {
          void handleApplyLightroom();
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        setIsPeekingOriginal(false);
      } else if (e.key === "r" || e.key === "R") {
        setIsPeekingReference(false);
      }
    };

    const handleBlur = () => {
      setIsPeekingOriginal(false);
      setIsPeekingReference(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
    };
  }, [
    imageElement,
    activeReferenceThumbUrl,
    isPeekingReference,
    isPickingColor,
    isBridgeMode,
    session.mode,
    canApply,
    handleApplyLightroom,
    handleApplyBatchAll,
    handleCancelLightroom,
  ]);

  const activeError = workerError ?? sessionError ?? actionError ?? lookError;
  const modeBadgeLabel =
    session.mode === "batch"
      ? "Batch Bridge"
      : session.mode === "lightroom"
        ? "LR Bridge"
        : "Standalone";

  const activeZoneTintGaps = isImageReferenceActive
    ? referenceMatch?.zoneTintGaps
    : isSavedLookMatchActive
      ? savedLookZoneGaps
      : undefined;

  const activeMissingRefHues = isImageReferenceActive
    ? referenceMatch?.missingRefHues
    : undefined;

  const wheelRefAnchorsRyb = isImageReferenceActive
    ? referenceMatch?.anchorRybHues
    : isSavedLookMatchActive
      ? activeLook?.lockedAnchorsRyb
      : undefined;

  const wheelRefAnchorsStd = isImageReferenceActive
    ? referenceMatch?.anchorStdHues
    : isSavedLookMatchActive
      ? activeLook?.lockedAnchorsStd
      : undefined;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#1e1e1e] text-[#e5e5e5]">
      {/* Minimal color-neutral header bar */}
      <header className="flex h-9 shrink-0 items-center justify-between border-b border-white/[0.08] bg-[#1a1a1a] px-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#e5e5e5]">
            ColorCode
          </span>
          {displayFilename && (
            <>
              <span className="h-3 w-px bg-white/[0.12]" aria-hidden="true" />
              <span
                className="truncate text-[11px] text-[#8a8a8a]"
                title={displayFilename}
              >
                {displayFilename}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-2">
          {durationMs !== null && !isAnalyzing && (
            <span className="hidden md:inline-block font-mono text-[10px] text-[#5a5a5a] tabular-nums-data">
              {durationMs < 1 ? "<1ms" : `${Math.round(durationMs)}ms`}
            </span>
          )}

          {session.mode === "standalone" && (
            <>
              <input
                ref={standaloneFileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/tiff,image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleStandaloneFile(file);
                  e.target.value = "";
                }}
              />
              <input
                ref={batchFileInputRef}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp,image/tiff,image/*"
                className="hidden"
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length > 0) {
                    void handleAddStandaloneSeriesFiles(files, true);
                  }
                  e.target.value = "";
                }}
              />
              {imageElement && (
                <button
                  type="button"
                  onClick={() => standaloneFileInputRef.current?.click()}
                  className="inline-flex h-6 items-center gap-1.5 rounded-[6px] border border-white/[0.1] bg-[#262626] px-2 text-[10px] font-medium text-[#d4d4d4] transition-colors duration-150 hover:bg-[#303030] hover:text-[#f0f0f0] active:scale-95"
                >
                  <FolderOpen className="h-3 w-3" strokeWidth={1.7} />
                  Open
                </button>
              )}
              <button
                type="button"
                onClick={() => batchFileInputRef.current?.click()}
                title="Start a series or add photos to it"
                className="inline-flex h-6 items-center gap-1 rounded-[6px] border border-white/[0.1] bg-[#262626] px-2 text-[10px] font-medium text-[#d4d4d4] transition-colors duration-150 hover:bg-[#303030] hover:text-[#f0f0f0] active:scale-95"
              >
                <Images className="h-3 w-3" strokeWidth={1.7} />
                + Batch
              </button>
            </>
          )}

          <span className="rounded-[5px] border border-white/[0.1] bg-[#242424] px-2 py-[2px] text-[9px] font-medium uppercase tracking-[0.09em] text-[#a3a3a3]">
            {modeBadgeLabel}
          </span>
        </div>
      </header>

      {/* Main Two-Pane Workspace (~65% preview left, ~35% controls right) */}
      <main className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left: Live WebGL2 Preview Canvas + Collapsible Series Filmstrip */}
        <section
          aria-label="Image Preview"
          className="flex min-w-0 flex-1 flex-col overflow-hidden"
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PreviewCanvas
              mode={isBridgeMode ? "lightroom" : "standalone"}
              imageSrc={activeImageSrc}
              imageElement={imageElement}
              swatchUniforms={swatchUniforms}
              swatches={swatches}
              isPeekingOriginal={isPeekingOriginal}
              isPickingColor={isPickingColor}
              pickingTargetLabel={
                pickingTargetId
                  ? (() => {
                      const idx = swatches.findIndex(
                        (s) => s.id === pickingTargetId
                      );
                      if (idx < 0) return "swatch";
                      const name = swatches[idx].label?.trim();
                      return name
                        ? `${name} (#${idx + 1})`
                        : `swatch #${idx + 1}`;
                    })()
                  : null
              }
              onTogglePickingColor={handleToggleGlobalPick}
              onPickColorFromImage={handlePickColorFromImage}
              focusedSwatchId={focusedSwatchId}
              onFocusSwatch={setFocusedSwatchId}
              onImageFileSelected={handleStandaloneFile}
              onMultipleFilesSelected={(files) =>
                void handleAddStandaloneSeriesFiles(files, false)
              }
              onLoadSampleScene={handleLoadSampleScene}
              loadError={imageLoadError}
              maxCustomReached={swatches.length >= MAX_TOTAL_SWATCHES}
              backdropTone={backdropTone}
              onBackdropToneChange={setBackdropTone}
              bypassToneGates={bypassToneGates}
              broadMixerMode={applyTarget === "color_mixer"}
              colorGrading={autoColorGradingSettings}
              referenceThumbUrl={activeReferenceThumbUrl}
              isPeekingReference={isPeekingReference}
              onTogglePeekReference={handleTogglePeekReference}
            />
          </div>

          <SeriesStrip
            frames={seriesFrames}
            activeFrameId={activeFrameId}
            filter={seriesFilter}
            onFilterChange={setSeriesFilter}
            onSelectFrame={(id) => void handleSelectSeriesFrame(id)}
            onSetHero={handleSetHero}
            onToggleInclude={handleToggleIncludeFrame}
            onRemoveFrame={
              session.mode === "standalone"
                ? handleRemoveSeriesFrame
                : undefined
            }
            onAddPhotos={
              session.mode === "standalone"
                ? () => batchFileInputRef.current?.click()
                : undefined
            }
            onApplyOutliers={
              session.mode === "batch"
                ? () => void handleApplyBatchOutliers()
                : undefined
            }
            onApplyAll={
              session.mode === "batch"
                ? () => void handleApplyBatchAll()
                : handleExportXmpSet
            }
            isBatchMode={session.mode === "batch"}
            isExporting={isExportingSeries || isLoadingBatch}
          />
        </section>

        {/* Right: Focused 3-Pillar Controls + Pinned Footer */}
        <aside
          aria-label="Color Controls"
          className="flex w-[348px] xl:w-[380px] shrink-0 min-h-0 flex-col border-l border-white/[0.08] bg-[#1e1e1e]"
        >
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
            <div className="flex flex-col gap-4">
              {activeError && (
                <div className="rounded-[9px] border border-white/[0.16] bg-[#2a2a2a] px-3 py-2 text-[11px] text-[#e5e5e5]">
                  {activeError}
                </div>
              )}

              {/* Top bar: [ Harmony | Reference ] + LooksPopover */}
              <div className="flex items-center justify-between gap-2">
                <div
                  role="group"
                  aria-label="Planner mode"
                  className="inline-flex items-center rounded-[8px] border border-white/[0.08] bg-[#141414] p-0.5"
                >
                  {(
                    [
                      { id: "harmony", label: "Harmony" },
                      { id: "reference", label: "Reference" },
                    ] as const
                  ).map((item) => {
                    const active = plannerMode === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handlePlannerModeChange(item.id)}
                        aria-pressed={active}
                        className={`h-[24px] rounded-[6px] px-2.5 text-[10.5px] font-medium transition-colors duration-150 active:scale-95 ${
                          active
                            ? "bg-[#303030] text-[#f0f0f0] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                            : "text-[#7a7a7a] hover:text-[#c8c8c8]"
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                <LooksPopover
                  looks={savedLooks}
                  activeLookId={activeLookId}
                  canSave={Boolean(imageElement && swatches.length > 0)}
                  onSaveLook={handleSaveLook}
                  onApplyLook={handleApplyLook}
                  onDeleteLook={handleDeleteLook}
                  onExportLooks={handleExportLooks}
                  onImportLookFile={(file) => void handleImportLookFile(file)}
                />
              </div>

              {/* 1. Interactive Color Wheel */}
              <section
                aria-label="Color Wheel"
                className="flex flex-col items-center rounded-[12px] border border-white/[0.07] bg-[#1a1a1a] px-3 py-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]"
              >
                <ColorWheel
                  swatches={tooLittleColor ? [] : swatches}
                  harmony={tooLittleColor ? null : effectiveHarmony}
                  strength={strength}
                  isAnalyzing={isAnalyzing}
                  isDraggingStrength={isDraggingStrength}
                  focusedSwatchId={focusedSwatchId}
                  onFocusSwatch={setFocusedSwatchId}
                  wheelMode={wheelMode}
                  onWheelModeChange={handleWheelModeChange}
                  pureHue={pureHue}
                  onPureHueChange={setPureHue}
                  onRotateHarmony={handleRotateHarmony}
                  isRotationOverridden={rotationOverrideDeg !== null}
                  onResetRotation={handleResetRotation}
                  toneSamples={toneSamples}
                  showToneTints={showToneTints}
                  onShowToneTintsChange={setShowToneTints}
                  referenceSwatches={
                    isImageReferenceActive
                      ? referenceProfile?.swatches
                      : undefined
                  }
                  referenceActive={isImageReferenceActive}
                  referenceLabel={referenceProfile?.label}
                  referenceAnchorsRyb={wheelRefAnchorsRyb}
                  referenceAnchorsStd={wheelRefAnchorsStd}
                  referenceModeActive={isCustomAnchorMode}
                  lockedPaletteLabel={
                    isSavedLookMatchActive ? (activeLook?.name ?? null) : null
                  }
                  missingRefHues={activeMissingRefHues}
                />

                {imageElement && (hasTintedNeutralSwatch || bypassToneGates) && (
                  <div className="mt-2 flex w-full items-center justify-between border-t border-white/[0.06] pt-2">
                    <span className="text-[10px] text-[#7a7a7a]">
                      Preview tone gate
                    </span>
                    <button
                      type="button"
                      onClick={() => setBypassToneGates((cur) => !cur)}
                      aria-pressed={bypassToneGates}
                      title="Let low-saturation, shadow, and highlight tints shift in the live preview"
                      className={`inline-flex h-5 items-center rounded-full border px-2 text-[9.5px] font-medium transition-colors duration-150 active:scale-95 ${
                        bypassToneGates
                          ? "border-white/[0.3] bg-[#e5e5e5] text-[#141414]"
                          : "border-white/[0.1] bg-[#222222] text-[#a3a3a3] hover:border-white/[0.2] hover:text-[#e5e5e5]"
                      }`}
                    >
                      Soft tone gate
                    </button>
                  </div>
                )}
              </section>

              {/* 2. Context Card (HarmonyPicker or ReferenceMatchCard) */}
              {plannerMode === "harmony" ? (
                <HarmonyPicker
                  harmonies={harmonies}
                  selectedType={activeHarmony?.type ?? selectedHarmonyType}
                  onSelect={handleSelectHarmonyType}
                  isAnalyzing={isAnalyzing}
                  disabled={tooLittleColor}
                />
              ) : (
                <ReferenceMatchCard
                  reference={isSavedLookMatchActive ? null : referenceProfile}
                  referenceThumbUrl={activeReferenceThumbUrl}
                  isActive={matchReferenceActive}
                  onToggleActive={handleToggleReferenceActive}
                  onLoadFile={handleLoadReferenceFile}
                  onClear={handleClearReference}
                  disabled={!imageElement || isAnalyzing}
                  onPeekRefStart={handlePeekRefStart}
                  onPeekRefEnd={handlePeekRefEnd}
                  zoneTintGaps={activeZoneTintGaps}
                  missingRefHues={activeMissingRefHues}
                />
              )}

              {/* 3. Extracted & Custom Swatches List */}
              <SwatchList
                swatches={swatches}
                harmony={effectiveHarmony}
                strength={strength}
                swatchCountK={swatchCountK}
                onChangeSwatchCountK={handleChangeSwatchCountK}
                tooLittleColor={tooLittleColor}
                isAnalyzing={isAnalyzing}
                showLabourLabel={showLabourLabel}
                isDraggingStrength={isDraggingStrength}
                focusedSwatchId={focusedSwatchId}
                onFocusSwatch={setFocusedSwatchId}
                onTogglePin={handleTogglePin}
                onToggleMute={handleToggleMute}
                onToggleSkinTone={handleToggleSkinTone}
                onRemoveSwatch={handleRemoveSwatch}
                onEditSwatch={handleEditSwatch}
                onRenameSwatch={handleRenameSwatch}
                onResetSwatches={handleResetSwatches}
                canResetSwatches={swatchesModified && Boolean(lastResult)}
                onAddManualSwatch={(rgb) => handleAddCustomSwatch(rgb)}
                isPickingColor={isPickingColor}
                onTogglePickingColor={handleToggleGlobalPick}
                onStartPickForSwatch={handleStartPickForSwatch}
                onCancelPick={handleCancelPick}
                pickingTargetId={pickingTargetId}
                canPickFromImage={Boolean(imageElement)}
                maxCustomReached={swatches.length >= MAX_TOTAL_SWATCHES}
                plannerMode={plannerMode}
                collisions={collisions}
                lrMergePairs={lrMergePairs}
                onMergeLrDuplicates={handleMergeLrDuplicates}
                bleedRiskPairs={bleedRiskPairs}
                anchorOverrides={anchorOverrides}
                onOverrideSwatchAnchor={handleOverrideSwatchAnchor}
                swatchAdjustments={swatchAdjustments}
                onSwatchAdjustmentChange={handleSwatchAdjustmentChange}
                toneSamples={toneSamples}
              />
            </div>
          </div>

          {/* 4. Pinned Action Footer */}
          <ActionBar
            mode={isBridgeMode ? "lightroom" : "standalone"}
            plannerMode={plannerMode}
            strength={strength}
            onStrengthChange={setStrength}
            onStrengthDragStateChange={setIsDraggingStrength}
            skinToneProtection={skinToneProtection}
            onSkinToneProtectionChange={handleSkinToneProtectionChange}
            skinAutoHint={skinAutoHint}
            autoColorGrading={autoColorGrading}
            onAutoColorGradingChange={setAutoColorGrading}
            applyMode={applyMode}
            onApplyModeChange={setApplyMode}
            applyTarget={applyTarget}
            onApplyTargetChange={setApplyTarget}
            hueCalibration={hueCalibration}
            onHueCalibrationChange={setHueCalibration}
            maxHueShiftDeg={maxHueShiftDeg}
            onMaxHueShiftDegChange={handleMaxHueShiftDegChange}
            canApply={canApply}
            disabledReason={disabledReason}
            activePointColorCount={activePointColorCount}
            lrMergeCount={applyTarget === "color_mixer" ? 0 : lrMergePairs.length}
            activeSummaryLabel={activeSummaryLabel}
            existingGradeBanner={existingGradeBanner}
            batchMode={session.mode === "batch"}
            onApplyBatch={
              session.mode === "batch" ? handleApplyBatchAll : undefined
            }
            batchApplyLabel={
              session.mode === "batch"
                ? `Apply (${includedBatchFrames.length})`
                : undefined
            }
            onApplyLightroom={handleApplyLightroom}
            onCancelLightroom={handleCancelLightroom}
            onExportXmp={handleExportXmp}
            onCopyJson={handleCopyJson}
            recipeSteps={recipeSteps}
          />
        </aside>
      </main>
    </div>
  );
}
