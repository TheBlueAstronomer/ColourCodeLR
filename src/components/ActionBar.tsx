import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ListChecks, SlidersHorizontal, X } from "lucide-react";
import type {
  ApplyMode,
  ApplyTarget,
  PlannerMode,
  RecipeStep,
} from "../types/contract";
import type { HueScaleCalibration } from "../engine/colorMixerSerializer";
import { MAX_HUE_SHIFT_PRESETS } from "../engine/guardrails";
import { MorphIcon } from "./MorphIcon";
import { RollingNumber } from "./RollingNumber";

export interface ActionBarProps {
  mode: "lightroom" | "standalone";
  plannerMode?: PlannerMode;
  strength: number;
  onStrengthChange: (value: number) => void;
  onStrengthDragStateChange: (dragging: boolean) => void;
  skinToneProtection: boolean;
  onSkinToneProtectionChange: (enabled: boolean) => void;
  skinAutoHint?: string | null;
  autoColorGrading?: boolean;
  onAutoColorGradingChange?: (enabled: boolean) => void;
  applyMode: ApplyMode;
  onApplyModeChange: (mode: ApplyMode) => void;
  applyTarget?: ApplyTarget;
  onApplyTargetChange?: (target: ApplyTarget) => void;
  hueCalibration?: HueScaleCalibration;
  onHueCalibrationChange?: (cal: HueScaleCalibration) => void;
  maxHueShiftDeg?: number;
  onMaxHueShiftDegChange?: (deg: number) => void;
  canApply: boolean;
  disabledReason: string | null;
  activePointColorCount: number;
  lrMergeCount?: number;
  batchMode?: boolean;
  onApplyBatch?: () => Promise<boolean | void>;
  batchApplyLabel?: string;
  onApplyLightroom: () => Promise<boolean | void>;
  onCancelLightroom: () => Promise<boolean | void>;
  onExportXmp: () => void;
  onCopyJson: () => Promise<boolean>;
  recipeSteps?: RecipeStep[];
  activeSummaryLabel?: string | null;
  existingGradeBanner?: string | null;
}

function formatRecipePlainText(steps: RecipeStep[]): string {
  const lines: string[] = ["ColorCode Lightroom Recipe", ""];
  steps.forEach((step, idx) => {
    lines.push(`${idx + 1}. ${step.title} [${step.tool}]`);
    lines.push(`   ${step.detail}`);
  });
  return lines.join("\n");
}

export function ActionBar({
  mode,
  plannerMode = "harmony",
  strength,
  onStrengthChange,
  onStrengthDragStateChange,
  skinToneProtection,
  onSkinToneProtectionChange,
  skinAutoHint,
  autoColorGrading = false,
  onAutoColorGradingChange,
  applyMode,
  onApplyModeChange,
  applyTarget = "color_mixer",
  onApplyTargetChange,
  hueCalibration,
  onHueCalibrationChange,
  maxHueShiftDeg = 25,
  onMaxHueShiftDegChange,
  canApply,
  disabledReason,
  activePointColorCount,
  lrMergeCount = 0,
  batchMode = false,
  onApplyBatch,
  batchApplyLabel,
  onApplyLightroom,
  onCancelLightroom,
  onExportXmp,
  onCopyJson,
  recipeSteps,
  activeSummaryLabel,
  existingGradeBanner,
}: ActionBarProps) {
  const [applyState, setApplyState] = useState<"idle" | "applying" | "applied">("idle");
  const [copyState, setCopyState] = useState<"idle" | "copied">("idle");
  const [recipeCopyState, setRecipeCopyState] = useState<"idle" | "copied">("idle");
  const [exportState, setExportState] = useState<"idle" | "saved">("idle");
  const [showRecipe, setShowRecipe] = useState(false);
  const [showCalibration, setShowCalibration] = useState(false);
  const [showMaxShift, setShowMaxShift] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const timersRef = useRef<number[]>([]);
  const mountedRef = useRef(true);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const hasRecipe = !!recipeSteps && recipeSteps.length > 0;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const id of timersRef.current) {
        window.clearTimeout(id);
      }
      timersRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (!hasRecipe && showRecipe) {
      setShowRecipe(false);
    }
  }, [hasRecipe, showRecipe]);

  // Close Recipe / Calibration / Max Shift popovers on outside click or Escape (stopping propagation so Escape won't exit LR session)
  useEffect(() => {
    if (!showRecipe && !showCalibration && !showMaxShift) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setShowRecipe(false);
        setShowCalibration(false);
        setShowMaxShift(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        setShowRecipe(false);
        setShowCalibration(false);
        setShowMaxShift(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [showRecipe, showCalibration, showMaxShift]);

  const schedule = (fn: () => void, ms: number) => {
    if (!mountedRef.current) return;
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      if (!mountedRef.current) return;
      fn();
    }, ms);
    timersRef.current.push(id);
  };

  const strengthPct = Math.round(strength * 100);
  const strengthLabel =
    plannerMode === "reference" ? "Match Strength" : "Strength";
  const showLightroomActions = mode === "lightroom" || batchMode;
  const applyButtonLabel = batchMode
    ? (batchApplyLabel ?? "Apply Batch")
    : "Apply to Lightroom";
  const isMixerTarget = applyTarget === "color_mixer";
  const activeScaleDeg = hueCalibration
    ? isMixerTarget
      ? hueCalibration.mixerHueScaleDeg
      : hueCalibration.pointColorHueScaleDeg
    : isMixerTarget
      ? 30
      : 35;
  const isUnclampedShift = maxHueShiftDeg >= 180;
  const capChipLabel = isUnclampedShift
    ? "Unclamped"
    : `Cap ±${Math.round(maxHueShiftDeg)}°`;
  const scaleMin = isMixerTarget ? 15 : 20;
  const scaleMax = isMixerTarget ? 60 : 90;
  const safeMergeCount = Math.max(0, lrMergeCount);
  const uniquePointColorCount = Math.max(0, activePointColorCount - safeMergeCount);
  const defaultSummaryLabel = isMixerTarget
    ? `${activePointColorCount} Mixer ${activePointColorCount === 1 ? "band" : "bands"} ready`
    : safeMergeCount > 0
      ? `${uniquePointColorCount} unique · ${safeMergeCount} LR merge${safeMergeCount === 1 ? "" : "s"}`
      : hasRecipe && mode === "lightroom"
        ? `${activePointColorCount} ${activePointColorCount === 1 ? "shift" : "shifts"} ready`
        : `${activePointColorCount} Point Color ${activePointColorCount === 1 ? "shift" : "shifts"} ready`;
  const summaryLabel = activeSummaryLabel ?? defaultSummaryLabel;

  const handleApplyClick = async () => {
    if (!canApply || applyState === "applying" || applyState === "applied") return;
    setApplyState("applying");
    try {
      const result =
        batchMode && onApplyBatch
          ? await onApplyBatch()
          : await onApplyLightroom();
      if (!mountedRef.current) return;
      if (result === false) {
        setApplyState("idle");
        return;
      }
      setApplyState("applied");
      schedule(() => setApplyState("idle"), 1200);
    } catch {
      if (mountedRef.current) {
        setApplyState("idle");
      }
    }
  };

  const handleCopyClick = async () => {
    if (!canApply) return;
    const ok = await onCopyJson();
    if (!mountedRef.current) return;
    if (ok) {
      setCopyState("copied");
      schedule(() => setCopyState("idle"), 1400);
    }
  };

  const handleCopyRecipe = async () => {
    if (!recipeSteps || recipeSteps.length === 0) return;
    if (!navigator.clipboard?.writeText) return;
    const text = formatRecipePlainText(recipeSteps);
    try {
      await navigator.clipboard.writeText(text);
      setRecipeCopyState("copied");
      schedule(() => setRecipeCopyState("idle"), 1400);
    } catch {
      // Clipboard unavailable — ignore silently
    }
  };

  const handleExportClick = () => {
    if (!canApply) return;
    onExportXmp();
    setExportState("saved");
    schedule(() => setExportState("idle"), 1400);
  };

  const setDragging = (next: boolean) => {
    setIsDragging(next);
    onStrengthDragStateChange(next);
  };

  return (
    <div
      ref={rootRef}
      className="relative shrink-0 border-t border-white/[0.08] bg-[#1b1b1b] px-4 py-3.5 flex flex-col gap-3"
    >
      {/* Lightroom Recipe popover anchored above footer */}
      <AnimatePresence>
        {showRecipe && hasRecipe && recipeSteps && (
          <motion.div
            role="dialog"
            aria-label="Lightroom Recipe"
            initial={{ opacity: 0, y: 8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 5, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            style={{ transformOrigin: "bottom center" }}
            className="absolute bottom-full left-3 right-3 z-40 mb-2 flex max-h-[340px] flex-col overflow-hidden rounded-[12px] border border-white/[0.14] bg-[#202020] shadow-[0_18px_42px_rgba(0,0,0,0.68)]"
          >
            <div className="flex items-center justify-between gap-2 border-b border-white/[0.08] bg-[#242424] px-3 py-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <ListChecks
                  className="h-3.5 w-3.5 shrink-0 text-[#c8c8c8]"
                  strokeWidth={1.8}
                  aria-hidden="true"
                />
                <span className="truncate text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[#e5e5e5]">
                  Lightroom Recipe
                </span>
                <span className="rounded-[4px] bg-white/[0.07] px-1 py-[1px] font-mono text-[9px] text-[#9a9a9a] tabular-nums-data">
                  {recipeSteps.length}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => void handleCopyRecipe()}
                  className="inline-flex h-6 items-center gap-1 rounded-[6px] border border-white/[0.12] bg-[#2d2d2d] px-2 text-[10px] font-medium text-[#e5e5e5] transition-colors duration-150 hover:bg-[#383838] active:scale-95"
                >
                  <MorphIcon
                    variant={recipeCopyState === "copied" ? "check" : "copy"}
                    size={11}
                    strokeWidth={1.8}
                  />
                  {recipeCopyState === "copied" ? "Copied" : "Copy recipe"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowRecipe(false)}
                  aria-label="Close recipe"
                  className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[#8a8a8a] transition-colors hover:bg-white/[0.07] hover:text-[#e5e5e5]"
                >
                  <X className="h-3 w-3" strokeWidth={2} />
                </button>
              </div>
            </div>

            <ol className="flex flex-1 flex-col gap-2 overflow-y-auto px-3 py-2.5">
              {recipeSteps.map((step, idx) => (
                <li
                  key={step.id}
                  className="flex flex-col gap-1 rounded-[8px] border border-white/[0.06] bg-[#1a1a1a] px-2.5 py-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-start gap-1.5">
                      <span className="mt-[1px] w-3.5 shrink-0 font-mono text-[9.5px] font-semibold text-[#737373] tabular-nums-data">
                        {idx + 1}.
                      </span>
                      <span className="text-[11px] font-medium leading-tight text-[#e5e5e5]">
                        {step.title}
                      </span>
                    </div>
                    <span className="shrink-0 whitespace-nowrap rounded-[4px] border border-white/[0.1] bg-[#2a2a2a] px-1.5 py-[1px] text-[8.5px] font-medium tracking-[0.02em] text-[#c8c8c8]">
                      {step.tool}
                    </span>
                  </div>
                  <p className="pl-5 text-[10px] leading-[1.42] text-[#9a9a9a]">
                    {step.detail}
                  </p>
                </li>
              ))}
            </ol>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Hue-Shift Calibration popover anchored above footer */}
      <AnimatePresence>
        {showCalibration && hueCalibration && onHueCalibrationChange && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            style={{ transformOrigin: "bottom right" }}
            role="dialog"
            aria-label="Hue shift calibration"
            className="absolute inset-x-3 bottom-full z-40 mb-2 flex flex-col gap-2.5 rounded-[12px] border border-white/[0.14] bg-[#202020] p-3 shadow-[0_16px_42px_rgba(0,0,0,0.62)]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#e5e5e5]">
                {isMixerTarget ? "Mixer" : "Point Color"} Hue Scale
              </span>
              <button
                type="button"
                onClick={() => setShowCalibration(false)}
                aria-label="Close calibration"
                className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[#8a8a8a] hover:bg-white/[0.08] hover:text-[#f0f0f0]"
              >
                <X className="h-3 w-3" strokeWidth={2} />
              </button>
            </div>

            <p className="text-[10px] leading-relaxed text-[#9a9a9a]">
              Degrees that equal ±100 in Lightroom. Lower values give stronger shifts. Higher values give smaller shifts.
            </p>

            <div className="flex items-center gap-1.5">
              {(isMixerTarget
                ? ([
                    { label: "Subtle 45°", deg: 45 },
                    { label: "Calibrated 30°", deg: 30 },
                    { label: "Bold 20°", deg: 20 },
                  ] as const)
                : ([
                    { label: "Subtle 50°", deg: 50 },
                    { label: "Calibrated 35°", deg: 35 },
                    { label: "Punchy 25°", deg: 25 },
                  ] as const)
              ).map((preset) => {
                const active = Math.round(activeScaleDeg) === preset.deg;
                return (
                  <button
                    key={preset.deg}
                    type="button"
                    onClick={() =>
                      onHueCalibrationChange(
                        isMixerTarget
                          ? { ...hueCalibration, mixerHueScaleDeg: preset.deg }
                          : { ...hueCalibration, pointColorHueScaleDeg: preset.deg }
                      )
                    }
                    className={`flex-1 rounded-[6px] border py-1 text-[9.5px] font-medium transition-colors active:scale-95 ${
                      active
                        ? "border-white/[0.3] bg-[#e5e5e5] text-[#141414]"
                        : "border-white/[0.1] bg-[#282828] text-[#c8c8c8] hover:bg-[#323232]"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[10px]">
                <span className="text-[#9a9a9a]">±100 slider equals</span>
                <span className="font-mono font-medium text-[#e5e5e5] tabular-nums-data">
                  ±{Math.round(activeScaleDeg)}°
                </span>
              </div>
              <input
                type="range"
                min={scaleMin}
                max={scaleMax}
                step={1}
                value={Math.round(activeScaleDeg)}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  onHueCalibrationChange(
                    isMixerTarget
                      ? { ...hueCalibration, mixerHueScaleDeg: val }
                      : { ...hueCalibration, pointColorHueScaleDeg: val }
                  );
                }}
                aria-label="Degrees per ±100 Lightroom hue shift"
                className="cc-slider"
                style={{
                  ["--slider-pct" as string]: `${((activeScaleDeg - scaleMin) / (scaleMax - scaleMin)) * 100}%`,
                }}
              />
            </div>

            <div className="rounded-[7px] border border-white/[0.08] bg-[#181818] px-2.5 py-1.5 font-mono text-[9.5px] text-[#b5b5b5] tabular-nums-data">
              10° shift → {Math.round((10 / activeScaleDeg) * 100) >= 0 ? "+" : ""}
              {Math.min(100, Math.round((10 / activeScaleDeg) * 100))} in Lightroom
            </div>
          </motion.div>
        )}

        {showMaxShift && onMaxHueShiftDegChange && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.14, ease: [0.22, 1, 0.36, 1] }}
            style={{ transformOrigin: "bottom right" }}
            role="dialog"
            aria-label="Max hue shift cap"
            className="absolute inset-x-3 bottom-full z-40 mb-2 flex flex-col gap-2.5 rounded-[12px] border border-white/[0.14] bg-[#202020] p-3 shadow-[0_16px_42px_rgba(0,0,0,0.62)]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#e5e5e5]">
                Max Hue Shift
              </span>
              <button
                type="button"
                onClick={() => setShowMaxShift(false)}
                aria-label="Close max hue shift"
                className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[#8a8a8a] hover:bg-white/[0.08] hover:text-[#f0f0f0]"
              >
                <X className="h-3 w-3" strokeWidth={2} />
              </button>
            </div>

            <p className="text-[10px] leading-relaxed text-[#9a9a9a]">
              Limits harmony shifts for non-skin colors (for example, foliage, skies, or water). Skin protection still applies when on.
            </p>

            <div className="grid grid-cols-2 gap-1.5">
              {MAX_HUE_SHIFT_PRESETS.map((preset) => {
                const active = Math.round(maxHueShiftDeg) === preset.deg;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onMaxHueShiftDegChange(preset.deg)}
                    className={`rounded-[6px] border py-1.5 text-[10px] font-medium transition-colors active:scale-95 ${
                      active
                        ? "border-white/[0.3] bg-[#e5e5e5] text-[#141414]"
                        : "border-white/[0.1] bg-[#282828] text-[#c8c8c8] hover:bg-[#323232]"
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Existing-grade notice when reopening an already-graded photo */}
      {existingGradeBanner && (
        <div
          role="status"
          className="rounded-[7px] border border-amber-400/25 bg-amber-400/[0.08] px-2.5 py-1.5 text-[10px] leading-snug text-amber-200/95"
        >
          {existingGradeBanner}
        </div>
      )}

      {/* Strength Slider */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <label
            htmlFor="strength-slider"
            className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#a3a3a3]"
          >
            {strengthLabel}
          </label>
          <RollingNumber
            value={strengthPct}
            suffix="%"
            instant={isDragging}
            className="text-[12px] font-medium text-[#e5e5e5]"
          />
        </div>
        <input
          id="strength-slider"
          type="range"
          min={0}
          max={100}
          step={1}
          value={strengthPct}
          onChange={(e) => onStrengthChange(Number(e.target.value) / 100)}
          onPointerDown={() => setDragging(true)}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          onBlur={() => setDragging(false)}
          className="cc-slider"
          style={{ ["--slider-pct" as string]: `${strengthPct}%` }}
        />
      </div>

      {/* Skin-Tone Protection, Auto Color Grading & Apply Mode row */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          {/* Skin-tone switch */}
          <button
            type="button"
            role="switch"
            aria-checked={skinToneProtection}
            onClick={() => onSkinToneProtectionChange(!skinToneProtection)}
            title={skinAutoHint ?? "Automatically enabled when skin tones are detected on the vectorscope skin line"}
            className="hit-expand flex min-h-[32px] items-center gap-1.5 rounded-[8px] pr-1 text-left transition-opacity duration-150 hover:opacity-95 active:scale-[0.98]"
          >
            <span
              className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full border transition-colors duration-150 ${
                skinToneProtection
                  ? "border-white/[0.28] bg-[#e5e5e5]"
                  : "border-white/[0.12] bg-[#2a2a2a]"
              }`}
            >
              <motion.span
                layout
                transition={{ type: "spring", stiffness: 520, damping: 34 }}
                className={`h-3 w-3 rounded-full shadow-[0_1px_2px_rgba(0,0,0,0.45)] ${
                  skinToneProtection ? "ml-[16px] bg-[#141414]" : "ml-[2px] bg-[#a3a3a3]"
                }`}
              />
            </span>
            <span className="text-[10.5px] font-medium text-[#d4d4d4] whitespace-nowrap">
              Protect skin
            </span>
          </button>

          {onAutoColorGradingChange && (
            <button
              type="button"
              role="switch"
              aria-checked={autoColorGrading}
              onClick={() => onAutoColorGradingChange(!autoColorGrading)}
              title="Opt-in: auto-apply subtle industry-standard 3-way split toning to Lightroom's Color Grading tab"
              className="hit-expand flex min-h-[32px] items-center gap-1.5 rounded-[8px] pr-1 text-left transition-opacity duration-150 hover:opacity-95 active:scale-[0.98]"
            >
              <span
                className={`relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full border transition-colors duration-150 ${
                  autoColorGrading
                    ? "border-white/[0.28] bg-[#e5e5e5]"
                    : "border-white/[0.12] bg-[#2a2a2a]"
                }`}
              >
                <motion.span
                  layout
                  transition={{ type: "spring", stiffness: 520, damping: 34 }}
                  className={`h-3 w-3 rounded-full shadow-[0_1px_2px_rgba(0,0,0,0.45)] ${
                    autoColorGrading ? "ml-[16px] bg-[#141414]" : "ml-[2px] bg-[#a3a3a3]"
                  }`}
                />
              </span>
              <span className="text-[10.5px] font-medium text-[#d4d4d4] whitespace-nowrap">
                Auto grade
              </span>
            </button>
          )}
        </div>

        {/* Apply Mode segmented pill */}
        <div
          className="inline-flex items-center rounded-[8px] border border-white/[0.08] bg-[#141414] p-0.5"
          role="group"
          aria-label="Apply mode"
        >
          {(["append", "replace"] as const).map((m) => {
            const active = applyMode === m;
            return (
              <button
                key={m}
                type="button"
                onClick={() => onApplyModeChange(m)}
                aria-pressed={active}
                className={`relative min-h-[26px] rounded-[6px] px-2.5 text-[10px] font-medium capitalize transition-colors duration-150 active:scale-95 ${
                  active ? "text-[#e5e5e5]" : "text-[#737373] hover:text-[#a3a3a3]"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="apply-mode-pill"
                    transition={{ type: "spring", stiffness: 480, damping: 36 }}
                    className="pointer-events-none absolute inset-0 rounded-[6px] bg-[#303030] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                    aria-hidden="true"
                  />
                )}
                <span className="relative z-10">{m}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Target (Point Color vs Color Mixer) & Hue-Scale Calibration row */}
      {(onApplyTargetChange || (hueCalibration && onHueCalibrationChange)) && (
        <div className="flex items-center justify-between gap-2">
          {onApplyTargetChange ? (
            <div
              className="inline-flex items-center rounded-[8px] border border-white/[0.08] bg-[#141414] p-0.5"
              role="group"
              aria-label="Apply target"
            >
              {(
                [
                  { id: "point_color", label: "Point Color" },
                  { id: "color_mixer", label: "Color Mixer" },
                ] as const
              ).map((opt) => {
                const active = applyTarget === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onApplyTargetChange(opt.id)}
                    aria-pressed={active}
                    className={`relative min-h-[24px] rounded-[6px] px-2 text-[9.5px] font-medium transition-colors duration-150 active:scale-95 ${
                      active ? "text-[#e5e5e5]" : "text-[#737373] hover:text-[#a3a3a3]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="apply-target-pill"
                        transition={{ type: "spring", stiffness: 480, damping: 36 }}
                        className="pointer-events-none absolute inset-0 rounded-[6px] bg-[#303030] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
                        aria-hidden="true"
                      />
                    )}
                    <span className="relative z-10 whitespace-nowrap">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-1">
            {onMaxHueShiftDegChange && (
              <button
                type="button"
                onClick={() => {
                  setShowRecipe(false);
                  setShowCalibration(false);
                  setShowMaxShift((v) => !v);
                }}
                aria-expanded={showMaxShift}
                title="Set max hue shift for non-skin colors"
                className={`hit-expand inline-flex h-[24px] items-center gap-1 rounded-[6px] border px-2 text-[9.5px] font-medium tabular-nums-data transition-colors duration-150 active:scale-95 ${
                  showMaxShift
                    ? "border-white/[0.28] bg-[#333333] text-[#f5f5f5]"
                    : isUnclampedShift || Math.round(maxHueShiftDeg) > 25
                      ? "border-white/[0.22] bg-[#2c2c2c] text-[#e5e5e5] hover:border-white/[0.3]"
                      : "border-white/[0.08] bg-[#242424] text-[#a3a3a3] hover:border-white/[0.18] hover:text-[#e5e5e5]"
                }`}
              >
                <span>{capChipLabel}</span>
              </button>
            )}

            {hueCalibration && onHueCalibrationChange && (
              <button
                type="button"
                onClick={() => {
                  setShowRecipe(false);
                  setShowMaxShift(false);
                  setShowCalibration((v) => !v);
                }}
                aria-expanded={showCalibration}
                title="Set degrees per ±100 Lightroom hue shift"
                className={`hit-expand inline-flex h-[24px] items-center gap-1 rounded-[6px] border px-2 text-[9.5px] font-medium tabular-nums-data transition-colors duration-150 active:scale-95 ${
                  showCalibration
                    ? "border-white/[0.28] bg-[#333333] text-[#f5f5f5]"
                    : "border-white/[0.08] bg-[#242424] text-[#a3a3a3] hover:border-white/[0.18] hover:text-[#e5e5e5]"
                }`}
              >
                <SlidersHorizontal className="h-2.5 w-2.5" strokeWidth={1.9} />
                <span>Scale ±{Math.round(activeScaleDeg)}°</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Disabled hint, active swatch count summary, and Recipe popover toggle */}
      <div className="min-h-[20px] flex items-center justify-between gap-2 text-[10px]">
        {disabledReason ? (
          <span className="min-w-0 truncate text-[#a3a3a3]" title={disabledReason}>
            {disabledReason}
          </span>
        ) : (
          <span
            className="min-w-0 truncate text-[#737373] tabular-nums-data"
            title={summaryLabel}
          >
            {summaryLabel}
          </span>
        )}

        <div className="flex shrink-0 items-center gap-2">
          {hasRecipe && recipeSteps && (
            <button
              type="button"
              onClick={() => {
                setShowCalibration(false);
                setShowMaxShift(false);
                setShowRecipe((v) => !v);
              }}
              aria-expanded={showRecipe}
              className={`hit-expand inline-flex h-[20px] items-center gap-1 rounded-[5px] border px-1.5 text-[9.5px] font-medium transition-colors duration-150 active:scale-95 ${
                showRecipe
                  ? "border-white/[0.28] bg-[#333333] text-[#f5f5f5]"
                  : "border-white/[0.1] bg-[#242424] text-[#b5b5b5] hover:border-white/[0.2] hover:text-[#f0f0f0]"
              }`}
            >
              <ListChecks className="h-2.5 w-2.5" strokeWidth={1.9} />
              <span>Recipe</span>
              <span className="font-mono text-[9px] text-[#8a8a8a] tabular-nums-data">
                {recipeSteps.length}
              </span>
            </button>
          )}

          {mode === "lightroom" && !hasRecipe && (
            <span className="text-[#5a5a5a]">Enter · Esc</span>
          )}
        </div>
      </div>

      {/* Action buttons */}
      {showLightroomActions ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            title="Cancel (Esc)"
            onClick={() => {
              void onCancelLightroom().catch(() => {
                // IPC error surfaced by parent state
              });
            }}
            className="btn-surface flex h-9 flex-1 items-center justify-center rounded-[9px] bg-[#262626] px-3 text-[12px] font-medium text-[#d4d4d4] transition-all duration-150 hover:bg-[#2f2f2f] hover:text-[#f0f0f0] active:scale-[0.97]"
          >
            Cancel
          </button>

          <motion.button
            type="button"
            disabled={!canApply || applyState === "applying"}
            title={batchMode ? applyButtonLabel : "Apply to Lightroom (Enter)"}
            onClick={() => void handleApplyClick()}
            animate={
              applyState === "applied"
                ? { scale: [1, 1.03, 1] }
                : { scale: 1 }
            }
            transition={{ duration: 0.2 }}
            className="btn-primary-neutral flex h-9 flex-[1.7] items-center justify-center gap-1.5 rounded-[9px] px-4 text-[12px] font-semibold transition-all duration-150 hover:bg-[#f2f2f2] active:scale-[0.97]"
          >
            <AnimatePresence mode="wait" initial={false}>
              {applyState === "applied" ? (
                <motion.span
                  key="applied"
                  initial={{ opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.12 }}
                  className="inline-flex items-center gap-1.5"
                >
                  <MorphIcon variant="check" size={14} strokeWidth={2} />
                  Applied
                </motion.span>
              ) : (
                <motion.span
                  key="idle"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.12 }}
                >
                  {applyButtonLabel}
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={!canApply}
            onClick={() => void handleCopyClick()}
            className={`btn-surface flex h-9 flex-1 items-center justify-center gap-1.5 rounded-[9px] bg-[#262626] px-3 text-[12px] font-medium transition-all duration-150 active:scale-[0.97] ${
              !canApply
                ? "cursor-not-allowed opacity-45 text-[#737373]"
                : "text-[#d4d4d4] hover:bg-[#2f2f2f] hover:text-[#f0f0f0]"
            }`}
          >
            <MorphIcon
              variant={copyState === "copied" ? "check" : "copy"}
              size={13}
              strokeWidth={1.7}
            />
            {copyState === "copied" ? "Copied" : "Copy JSON"}
          </button>

          <button
            type="button"
            disabled={!canApply}
            onClick={handleExportClick}
            className="btn-primary-neutral flex h-9 flex-[1.45] items-center justify-center gap-1.5 rounded-[9px] px-4 text-[12px] font-semibold transition-all duration-150 hover:bg-[#f2f2f2] active:scale-[0.97]"
          >
            {exportState === "saved" && (
              <MorphIcon variant="check" size={14} strokeWidth={2} />
            )}
            {exportState === "saved" ? "Saved .XMP" : "Export .XMP"}
          </button>
        </div>
      )}
    </div>
  );
}
